import { BookKnowledgeSourceChanged } from '@/lib/book-knowledge-source-pin'
import { assertCurrentBookKnowledgeSources, currentBookChunkSource, currentBookKnowledgeForStudy, currentScopedUnitKnowledgeIds } from '@/lib/book-knowledge-source-scope'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { withQuestionBankJobLease } from '@/lib/question-bank-job-lease'
import { BOOK_READ_RETRY_MS, bookModelRetryAt } from '@/lib/book-read-job-control'
import { textAiCompleteJsonWithMetadata, textAiDiagnostics, type TextAiPreferredModel, type TextAiProvider, type TextAiRouterPolicy } from '@/lib/text-ai'
import { parseGeneratedQuestionCandidates } from '@/lib/question-bank-generation'
import { buildQuestionBankRecord, validateQuestionBatchAgainstKnowledge } from '@/lib/question-bank-evidence'
import { verifyQuestionsWithCrossProvider } from '@/lib/question-verifier'
import { withPipelineRun } from '@/lib/ai-pipeline-log'
import { describeQuestionBankReview } from '@/lib/question-bank-review'
import { prepareStageRun, runStageAttempt, type StageUsage } from '@/lib/ai-stage-runner'
import { questionDuplicateKey } from '@/lib/ai-generation-progress'
import { isDuplicateQuestionIdea } from '@/lib/question-bank-diversity'
import { isApprovedQuestion, selectUnitExamQuestionsApprovedFirst, unitExamRequiredQuestions } from '@/lib/unit-exam-policy'
import { resolveUnitQuestionBankJobStatus } from '@/lib/unit-question-bank-status'
import { isKnowledgeItemPendingReview } from '@/lib/knowledge-bank'

const TYPES = new Set(['MCQ', 'TF', 'SHORT', 'ESSAY'])
const DIFFICULTIES = new Set(['EASY', 'MEDIUM', 'ADVANCED'])
const JOB_FAILURE_PREFIX = 'QUESTION_BANK_JOB_FAILURES:'
const JOB_TRACE_PREFIX = 'QUESTION_BANK_JOB_TRACE:'
const JOB_CURSOR_PREFIX = 'QUESTION_BANK_JOB_CURSOR:'
export const QUESTION_BANK_STEP_MS = 50_000
const QUESTION_BANK_LOCK_GRACE_MS = 10_000
const QUESTION_BANK_GENERATION_PROVIDER_ORDER: TextAiProvider[] = ['ALBORIHI', 'GEMINI', 'OPENAI', 'ANTHROPIC', 'OPENROUTER', 'UNOROUTER', 'TOPTOOLS', 'ZAI', 'GROQ', 'DEEPINFRA', 'TOGETHER', 'RELAYROUTER', 'OPENAI_COMPAT']

type QuestionBankSource = {
  id: string
  title: string
  category: string | null
  summary: string | null
  excerpt: string | null
  sourceNote: string | null
  bookId: string | null
  semester: number | null
  pageStart: number | null
  pageEnd: number | null
  chunkId?: string | null
  originalChunkText?: string | null
  originalChunkIndex?: number | null
  originalChunkPageStart?: number | null
  originalChunkPageEnd?: number | null
}

export type QuestionBankJobTrace = {
  generated: number
  saved: number
  verifierRejected: number
  rejected: number
  rejectionReasons: Array<{ reason: string; count: number }>
  aiTrace?: {
    generatorProvider?: string | null
    generatorModel?: string | null
    verifierProvider?: string | null
    verifierModel?: string | null
    sameProviderVerifierFallback?: boolean
  }
  lastSuccess?: {
    generation?: { stage: 'generation'; provider: string; model: string; at: string }
    verification?: { stage: 'verification'; provider: string; model: string; at: string }
  }
  lastError?: { code: string; at: string }
}

type JobFailureState = { lastError: string; count: number }
type ExistingQuestionBankJobState = { status: string; requested: number; retryAt?: Date | string | null }

type GeneratedQuestionCandidate = {
  type?: string
  text?: string
  question?: string
  options?: unknown
  correctAnswer?: unknown
  modelAnswer?: string | null
  answer?: string | null
  sourceEvidence?: string | null
  sourceBookTitle?: string | null
  sourceLocator?: string | null
  cognitiveSkill?: string | null
  difficulty?: string | null
  correctRationale?: string | null
  rationale?: string | null
  distractorRationales?: unknown
  qualityFlags?: unknown
}

export function assertGeneratedBatchHasAcceptedCandidates(parsed: { accepted: unknown[] }) {
  if (!parsed.accepted.length) throw new Error('QUESTION_BATCH_ALL_STRUCTURALLY_REJECTED')
}

export function planQuestionBankJobManualReactivation(job: ExistingQuestionBankJobState, requested: number, manual: boolean) {
  const normalizedRequested = Math.max(job.requested || 0, requested)
  const reactivatesPausedOrFailed = manual && ['PAUSED', 'FAILED'].includes(job.status)
  return {
    shouldUpdate: reactivatesPausedOrFailed || job.requested < requested,
    resetFailureCounter: reactivatesPausedOrFailed,
    status: reactivatesPausedOrFailed ? 'QUEUED' : job.status === 'PAUSED' ? 'QUEUED' : job.status,
    requested: normalizedRequested,
    retryAt: reactivatesPausedOrFailed ? null : job.retryAt ?? null,
  }
}

export function planQuestionBankSourceWindow(total: number, cursor: number, windowSize: number) {
  const safeTotal = Math.max(0, Math.floor(total))
  if (safeTotal === 0) return { start: 0, indexes: [] as number[], nextCursor: 0 }
  const safeWindow = Math.max(1, Math.min(Math.floor(windowSize), safeTotal))
  const start = ((Math.floor(cursor) % safeTotal) + safeTotal) % safeTotal
  const indexes = Array.from({ length: safeWindow }, (_, offset) => (start + offset) % safeTotal)
  return { start, indexes, nextCursor: (start + safeWindow) % safeTotal }
}

function cleanText(value: unknown, max = 2000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function rawRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function stableMcqPositionSeed(value: string) {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function distributeCorrectMcqPosition(options: string[], correctIndex: number, seed: string) {
  if (options.length <= 1) return { options, correctAnswer: String(correctIndex) }
  const correct = options[correctIndex]
  const wrong = options.filter((_, index) => index !== correctIndex)
  let target = stableMcqPositionSeed(seed || options.join('|')) % options.length
  if (correctIndex === 0 && target === 0) target = Math.min(1, options.length - 1)
  const distributed = [...wrong]
  distributed.splice(target, 0, correct)
  return { options: distributed, correctAnswer: String(target) }
}

export function prepareMcqOptionsForStorage(value: unknown, correctAnswer: unknown, seed = '') {
  const arr = Array.isArray(value) ? value : []
  const options = arr.map((x) => cleanText(x, 520)).filter(Boolean).slice(0, 6)
  if (options.length < 3) return { options: [] as string[], correctAnswer: null as string | null, reason: 'MCQ_REQUIRES_AT_LEAST_3_OPTIONS' }
  const answerText = cleanText(correctAnswer, 520)
  const answerIndex = /^\d+$/.test(answerText) ? Number(answerText) : options.findIndex((option) => option === answerText)
  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) return { options: [] as string[], correctAnswer: null as string | null, reason: 'MCQ_ANSWER_NOT_IN_OPTIONS' }
  if (options.length <= 4) {
    const distributed = distributeCorrectMcqPosition(options, answerIndex, seed || `${answerText}|${options.join('|')}`)
    return { ...distributed, reason: null as string | null }
  }
  const wrongIndexes = options.map((_, index) => index).filter((index) => index !== answerIndex).slice(0, 3)
  const selectedIndexes = [...wrongIndexes, answerIndex]
  const selectedOptions = selectedIndexes.map((index) => options[index])
  const selectedAnswerIndex = selectedIndexes.indexOf(answerIndex)
  const distributed = distributeCorrectMcqPosition(selectedOptions, selectedAnswerIndex, seed || `${answerText}|${options.join('|')}`)
  return { ...distributed, reason: null as string | null }
}

function safeOptions(value: unknown, type: string) {
  const arr = Array.isArray(value) ? value : []
  const options = arr.map((x) => cleanText(x, 520)).filter(Boolean).slice(0, 6)
  if (type === 'TF') return ['صح', 'خطأ']
  if (type === 'MCQ') return options.length >= 3 ? options.slice(0, 4) : []
  return []
}

// D3.3: حدود القص هنا تطابق الحدود الصلبة في question-bank-generation
// (ضعف الحدود الشكلية) — أي سؤال قبله المحلّل لا يُقصّ هنا بصمت أبدًا.
function sanitizeQuestion(raw: GeneratedQuestionCandidate, fallback: Partial<QuestionBankSource> = {}) {
  const type = TYPES.has(String(raw.type || '').toUpperCase()) ? String(raw.type).toUpperCase() : 'MCQ'
  const rawDifficulty = String(raw.difficulty || '').toUpperCase()
  const difficulty = DIFFICULTIES.has(rawDifficulty) ? rawDifficulty : ''
  const sourceEvidence = cleanText(raw.sourceEvidence, 3600)
  const cognitiveSkill = cleanText(raw.cognitiveSkill, 40)
  const text = cleanText(raw.text || raw.question || fallback.title, 2400)
  const mcq = type === 'MCQ' ? prepareMcqOptionsForStorage(raw.options, raw.correctAnswer, text) : null
  const options = mcq ? mcq.options : safeOptions(raw.options, type)
  let correctAnswer = mcq ? mcq.correctAnswer : raw.correctAnswer != null ? String(raw.correctAnswer).trim() : null
  if (type === 'TF' && correctAnswer != null && !['0', '1'].includes(correctAnswer)) correctAnswer = /^(?:صح|صحيح|true)$/iu.test(correctAnswer) ? '0' : /^(?:خطأ|خطا|خاطئ|false)$/iu.test(correctAnswer) ? '1' : null
  if (correctAnswer != null && Number.isNaN(Number(correctAnswer))) correctAnswer = null
  return {
    type,
    text,
    options: options.length ? JSON.stringify(options) : null,
    correctAnswer: type === 'MCQ' || type === 'TF' ? correctAnswer : null,
    modelAnswer: type === 'SHORT' || type === 'ESSAY' ? cleanText(raw.modelAnswer || raw.answer || fallback.summary, 3600) : cleanText(raw.modelAnswer || '', 3600) || null,
    sourceEvidence: sourceEvidence || null,
    sourceBookTitle: cleanText(raw.sourceBookTitle || fallback.sourceNote, 440) || null,
    sourceLocator: cleanText(raw.sourceLocator || fallback.title, 440) || null,
    cognitiveSkill: cognitiveSkill || null,
    difficulty,
    correctRationale: cleanText(raw.correctRationale || raw.rationale, 2000) || null,
    distractorRationales: raw.distractorRationales ? JSON.stringify(raw.distractorRationales).slice(0, 1800) : null,
    qualityFlags: Array.isArray(raw.qualityFlags) ? raw.qualityFlags.map(String).filter(Boolean) : [],
  }
}

function evidenceText(item: { excerpt?: string | null; summary?: string | null }) {
  return cleanText(item.excerpt || item.summary, 2200)
}

function hasOriginalBookChunk(item: QuestionBankSource) {
  return cleanText(item.originalChunkText, 40).length >= 40
}

function verifierSourceText(item: QuestionBankSource) {
  const original = cleanText(item.originalChunkText, 12000)
  if (!original) return ''
  const page = item.originalChunkPageStart == null ? '؟' : `${item.originalChunkPageStart}${item.originalChunkPageEnd != null && item.originalChunkPageEnd !== item.originalChunkPageStart ? `–${item.originalChunkPageEnd}` : ''}`
  return `BookChunk #${item.originalChunkIndex ?? '؟'} — الصفحة ${page}\n${original}`
}

function safeJsonRecord(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function failureKey(jobId: string) { return `${JOB_FAILURE_PREFIX}${jobId}` }
function traceKey(jobId: string) { return `${JOB_TRACE_PREFIX}${jobId}` }
function cursorKey(jobId: string) { return `${JOB_CURSOR_PREFIX}${jobId}` }

function reasonCounts(reasons: string[]): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>()
  for (const reason of reasons.map((item) => cleanText(item, 220)).filter(Boolean)) counts.set(reason, (counts.get(reason) || 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([reason, count]) => ({ reason, count }))
}

export function buildQuestionBankJobSuccessTrace(args: {
  generated: number
  saved: number
  verifierRejected: number
  rejected: number
  rejectionReasons: Array<{ reason: string; count: number }>
  generatorProvider: string
  generatorModel: string
  verifierProvider?: string | null
  verifierModel?: string | null
  sameProviderVerifierFallback?: boolean
  at?: string
}): QuestionBankJobTrace {
  const at = args.at || new Date().toISOString()
  const lastSuccess: NonNullable<QuestionBankJobTrace['lastSuccess']> = {
    generation: { stage: 'generation', provider: args.generatorProvider, model: args.generatorModel, at },
  }
  if (args.verifierProvider && args.verifierModel) {
    lastSuccess.verification = { stage: 'verification', provider: args.verifierProvider, model: args.verifierModel, at }
  }
  return {
    generated: args.generated,
    saved: args.saved,
    verifierRejected: args.verifierRejected,
    rejected: args.rejected,
    rejectionReasons: args.rejectionReasons,
    aiTrace: {
      generatorProvider: args.generatorProvider,
      generatorModel: args.generatorModel,
      verifierProvider: args.verifierProvider || null,
      verifierModel: args.verifierModel || null,
      sameProviderVerifierFallback: args.sameProviderVerifierFallback === true,
    },
    lastSuccess,
  }
}

async function saveJobTrace(client: Prisma.TransactionClient, jobId: string, trace: QuestionBankJobTrace) {
  await client.setting.upsert({ where: { key: traceKey(jobId) }, update: { value: JSON.stringify(trace) }, create: { key: traceKey(jobId), value: JSON.stringify(trace) } })
}

export async function readQuestionBankJobTrace(jobId: string, client: Prisma.TransactionClient = db): Promise<QuestionBankJobTrace | null> {
  const row = await client.setting.findUnique({ where: { key: traceKey(jobId) } }).catch(() => null)
  if (!row?.value) return null
  const parsed = safeJsonRecord(row.value)
  const rawReasons = Array.isArray(parsed.rejectionReasons) ? parsed.rejectionReasons : []
  return {
    generated: Number(parsed.generated || 0),
    saved: Number(parsed.saved || 0),
    verifierRejected: Number(parsed.verifierRejected || 0),
    rejected: Number(parsed.rejected || 0),
    rejectionReasons: rawReasons.map((item) => {
      const entry = rawRecord(item)
      return { reason: cleanText(entry.reason, 220) || 'UNKNOWN', count: Number(entry.count || 0) }
    }).filter((item) => item.count > 0).slice(0, 3),
    aiTrace: parsed.aiTrace && typeof parsed.aiTrace === 'object' ? parsed.aiTrace as QuestionBankJobTrace['aiTrace'] : undefined,
    lastSuccess: parsed.lastSuccess && typeof parsed.lastSuccess === 'object' ? parsed.lastSuccess as QuestionBankJobTrace['lastSuccess'] : undefined,
    lastError: parsed.lastError && typeof parsed.lastError === 'object' ? parsed.lastError as QuestionBankJobTrace['lastError'] : undefined,
  }
}

async function readJobCursor(client: Prisma.TransactionClient, jobId: string) {
  const row = await client.setting.findUnique({ where: { key: cursorKey(jobId) } })
  return Math.max(0, Number(row?.value || 0) || 0)
}

async function saveJobCursor(client: Prisma.TransactionClient, jobId: string, cursor: number) {
  await client.setting.upsert({ where: { key: cursorKey(jobId) }, update: { value: String(Math.max(0, cursor)) }, create: { key: cursorKey(jobId), value: String(Math.max(0, cursor)) } })
}

async function resetJobFailureState(jobId: string, client: Prisma.TransactionClient = db) {
  await client.setting.deleteMany({ where: { key: { in: [failureKey(jobId)] } } })
}

async function recordJobFailure(client: Prisma.TransactionClient, jobId: string, message: string): Promise<JobFailureState> {
  const previous = await client.setting.findUnique({ where: { key: failureKey(jobId) } })
  const parsed = safeJsonRecord(previous?.value)
  const lastError = cleanText(parsed.lastError, 1000)
  const count = lastError && lastError === message ? Number(parsed.count || 0) + 1 : 1
  const state = { lastError: message, count }
  await client.setting.upsert({ where: { key: failureKey(jobId) }, update: { value: JSON.stringify(state) }, create: { key: failureKey(jobId), value: JSON.stringify(state) } })
  return state
}

export function isPausableQuestionBankError(message: string): boolean {
  // Step 5: TEXT_AI_RUN_TIMEOUT is explicitly pausable — a run timeout
  // preserves the job's progress and retryAt, never FAILED as exhausted.
  // BOOK_READ_TIME_BUDGET_EXHAUSTED is the same run-timeout family
  // (the worker budget ran out mid-run); it must pause, not fail.
  return /AI_ACADEMIC_PROVIDER_UNAVAILABLE|TEXT_AI_ROUTER|TEXT_AI_RUN_TIMEOUT|BOOK_READ_TIME_BUDGET_EXHAUSTED|DEADLINE|TIMEOUT|NO_PROVIDER|NOT_CONFIGURED|OPENAI_API_KEYS/i.test(message)
}

async function normalizeProviderError(message: string) {
  if (!/AI_ACADEMIC_PROVIDER_UNAVAILABLE|TEXT_AI_ROUTER|NO_PROVIDER|NOT_CONFIGURED|OPENAI_API_KEYS|OPENAI_API_KEY/i.test(message)) return message
  const diagnostics = await textAiDiagnostics().catch(() => null)
  if (!diagnostics?.openaiConfigured && /OPENAI|NO_PROVIDER|NOT_CONFIGURED/i.test(message)) return `${message} — OPENAI_API_KEYS غير موجود في هذه البيئة`
  return message
}

async function claimQuestionBankJob(id: string, stepDeadlineAt: number, now = new Date()) {
  const lockUntil = new Date(stepDeadlineAt + QUESTION_BANK_LOCK_GRACE_MS)
  const updated = await db.questionBankGenerationJob.updateMany({
    where: {
      id,
      status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] },
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      AND: [{ OR: [{ status: { not: 'PAUSED' } }, { retryAt: null }, { retryAt: { lte: now } }] }],
    },
    data: { status: 'RUNNING', startedAt: now, lockedUntil: lockUntil },
  })
  return updated.count === 1 ? lockUntil : null
}

async function scopedKnowledge(job: { programId: string; unitId: string | null }) {
  if (job.unitId) {
    const unit = await db.unit.findFirst({ where: { id: job.unitId, programId: job.programId }, select: { id: true, title: true, sourceBookId: true, chunkStartIndex: true, chunkEndIndex: true, semester: true } })
    if (!unit?.sourceBookId || unit.chunkStartIndex == null || unit.chunkEndIndex == null) throw new Error('UNIT_OUTLINE_SCOPE_REQUIRED')
    // A chunk whose (re-)analysis exhausted its attempts is FAILED: any
    // items still attached to it predate its current text and must not
    // ground new questions.
    const chunks = await db.bookChunk.findMany({ where: { bookId: unit.sourceBookId, book: currentBookChunkSource, status: { not: 'FAILED' }, index: { gte: unit.chunkStartIndex, lte: unit.chunkEndIndex } }, orderBy: { index: 'asc' }, select: { id: true } })
    const chunkIds = chunks.map((chunk) => chunk.id)
    const knowledge = await db.bookKnowledgeItem.findMany({ where: { programId: job.programId, kbVersion: 2, AND: [currentBookKnowledgeForStudy], chunkId: { in: chunkIds }, category: { notIn: ['QUESTION_SEED', 'LEGACY'] } }, orderBy: [{ importance: 'desc' }, { pageStart: 'asc' }], take: 120 })
    return { unit, knowledge, title: unit.title, scopeLabel: `الوحدة: ${unit.title}` }
  }
  const programKnowledge = await db.bookKnowledgeItem.findMany({ where: { programId: job.programId, kbVersion: 2, AND: [currentBookKnowledgeForStudy], category: { notIn: ['QUESTION_SEED', 'LEGACY'] } }, orderBy: [{ importance: 'desc' }, { updatedAt: 'desc' }], take: 400 })
  // Same FAILED-chunk exclusion as the unit scope above (this path does
  // not join chunks, so filter the fetched items by their chunk's state).
  const knowledgeChunkIds = [...new Set(programKnowledge.map((item) => item.chunkId).filter((id): id is string => Boolean(id)))]
  const failedChunks = knowledgeChunkIds.length
    ? await db.bookChunk.findMany({ where: { id: { in: knowledgeChunkIds }, status: 'FAILED' }, select: { id: true } })
    : []
  const failedChunkIds = new Set(failedChunks.map((chunk) => chunk.id))
  const knowledge = failedChunkIds.size
    ? programKnowledge.filter((item) => !item.chunkId || !failedChunkIds.has(item.chunkId))
    : programKnowledge
  return { unit: null, knowledge, title: 'بنك أسئلة البرنامج', scopeLabel: 'البرنامج كاملاً' }
}

function knowledgeToSource(item: { id: string; title: string; category: string; summary: string | null; excerpt: string | null; sourceNote: string | null; bookId: string | null; semester: number | null; pageStart: number | null; pageEnd: number | null; chunkId?: string | null }): QuestionBankSource {
  return { id: item.id, title: item.title, category: item.category, summary: item.summary, excerpt: item.excerpt, sourceNote: item.sourceNote, bookId: item.bookId, semester: item.semester, pageStart: item.pageStart, pageEnd: item.pageEnd, chunkId: item.chunkId || null }
}

function eligibleQuestionGenerationSources(items: Parameters<typeof knowledgeToSource>[0][]) {
  return items.map(knowledgeToSource)
    .filter((item) => evidenceText(item).length >= 40)
    .filter((item) => !isKnowledgeItemPendingReview(item))
}

// Read-only diagnostics must use exactly the same unit evidence scope as the worker.
export async function readUnitQuestionGenerationReadiness(programId: string, unitId: string) {
  try {
    const scope = await scopedKnowledge({ programId, unitId })
    const eligibleKnowledgeItems = eligibleQuestionGenerationSources(scope.knowledge).length
    return { eligibleKnowledgeItems, state: eligibleKnowledgeItems > 0 ? 'HAS_SOURCE' : 'NO_ELIGIBLE_SOURCE' }
  } catch (error) {
    if (error instanceof Error && error.message === 'UNIT_OUTLINE_SCOPE_REQUIRED') {
      return { eligibleKnowledgeItems: 0, state: 'OUTLINE_SCOPE_REQUIRED' }
    }
    throw error
  }
}

export function hasSourceGroundedFlag(question: { qualityFlags?: string[] }) {
  return Array.isArray(question.qualityFlags) && question.qualityFlags.includes('SOURCE_GROUNDED')
}

export function nextQuestionBankRetryAt(now = Date.now(), retryMs = BOOK_READ_RETRY_MS) {
  return new Date(now + Math.min(retryMs, 60 * 60_000))
}

// Only explicit, typed router waits bypass the repeated-content failure
// counter. A missing model/configuration or a validation failure is not
// a provider wait. Use the router's actual retry time, never vary the
// error text just to evade the three-failure guard.
export function questionBankProviderRetryAt(error: unknown, now = Date.now()): Date | null {
  const routerWait = bookModelRetryAt(error, now)
  if (routerWait) return routerWait
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'AI_AUTO_DISCOVERY_FAILED' || code === 'AI_AUTO_BOOTSTRAP_IN_PROGRESS') {
    return nextQuestionBankRetryAt(now)
  }
  return null
}

export function questionBankJobHasActiveLock(job: { status: string; lockedUntil?: Date | string | null }, now = Date.now()) {
  return job.status === 'RUNNING' && Boolean(job.lockedUntil) && new Date(job.lockedUntil as Date | string).getTime() > now
}

export function questionBankJobCanRunStep(job: { status: string; lockedUntil?: Date | string | null; retryAt?: Date | string | null; saved: number; requested: number; unitId?: string | null }, now = Date.now()) {
  const required = job.unitId ? unitExamRequiredQuestions(job.requested) : job.requested
  if (job.saved >= required) return false
  if (['COMPLETED', 'FAILED'].includes(job.status)) return false
  if (questionBankJobHasActiveLock(job, now)) return false
  if (job.status === 'PAUSED' && job.retryAt && new Date(job.retryAt).getTime() > now) return false
  return ['QUEUED', 'RUNNING', 'PAUSED'].includes(job.status)
}

export function questionBankJobMatchesResumableRunner(job: { status: string; lockedUntil?: Date | string | null; retryAt?: Date | string | null; saved: number; requested: number; unitId?: string | null }, now = Date.now()) {
  if (!questionBankJobCanRunStep(job, now)) return false
  if (job.status === 'QUEUED') return true
  if (job.status === 'PAUSED') return !job.retryAt || new Date(job.retryAt).getTime() <= now
  if (job.status === 'RUNNING') return Boolean(job.lockedUntil) && new Date(job.lockedUntil as Date | string).getTime() < now
  return false
}

async function countApprovedUnitQuestionBankItems(client: Prisma.TransactionClient, job: { programId: string; unitId: string | null }, lock = false) {
  if (!job.unitId) return 0
  const sourceIds = await currentScopedUnitKnowledgeIds(client, job.programId, job.unitId, lock)
  const candidates = await client.questionBankItem.findMany({
    where: { programId: job.programId, unitId: job.unitId, status: 'APPROVED', qualityFlags: { contains: 'SOURCE_GROUNDED' },
      ...(sourceIds === null ? {} : { knowledgeItemId: { in: sourceIds } }) },
    select: { id: true, status: true, qualityFlags: true },
  })
  return candidates.filter(isApprovedQuestion).length
}

async function completeUnitQuestionBankJobIfReady(job: { id: string; programId: string; unitId: string | null; requested: number; saved?: number | null }, leaseUntil: Date) {
  if (!job.unitId) return false
  const required = unitExamRequiredQuestions(job.requested)
  const approved = await countApprovedUnitQuestionBankItems(db, job)
  if (resolveUnitQuestionBankJobStatus({ jobStatus: 'RUNNING', approved, required }) !== 'COMPLETED') return false
  return Boolean(await withQuestionBankJobLease(db, job.id, leaseUntil, async (tx) => {
    const current = await countApprovedUnitQuestionBankItems(tx, job, true)
    if (resolveUnitQuestionBankJobStatus({ jobStatus: 'RUNNING', approved: current, required }) !== 'COMPLETED') return false
    await tx.questionBankGenerationJob.update({
      where: { id: job.id },
      data: { status: 'COMPLETED', saved: Math.max(Number(job.saved || 0), current), lockedUntil: null, retryAt: null, lastError: null, finishedAt: new Date() },
    })
    await resetJobFailureState(job.id, tx)
    return true
  }))
}

async function generateBatch(job: { id: string; programId: string; unitId: string | null; requested: number; saved: number; batchSize: number }, leaseUntil: Date, deadlineMs?: number, onCursorSelected?: (cursor: number) => void): Promise<{ rows: Prisma.QuestionBankItemCreateManyInput[]; trace?: QuestionBankJobTrace } | null> {
  const program = await db.program.findUnique({ where: { id: job.programId }, select: { id: true, titleAr: true, category: true, description: true } })
  if (!program) throw new Error('PROGRAM_NOT_FOUND')
  const scope = await scopedKnowledge(job)
  // Generation-time garble filter (criterion 3): an item awaiting review
  // (REVIEW / DELETE_EMPTY by the same predicate as the manual review queue)
  // never seeds a new question — it is skipped here, at the single selection
  // point both the unit and the program question jobs share. A job whose
  // every source is garbled fails honestly with *_KNOWLEDGE_REQUIRED below.
  const knowledge = eligibleQuestionGenerationSources(scope.knowledge)
  if (!knowledge.length) throw new Error(job.unitId ? 'UNIT_V2_KNOWLEDGE_REQUIRED' : 'PROGRAM_V2_KNOWLEDGE_REQUIRED')

  const window = await withQuestionBankJobLease(db, job.id, leaseUntil, async (tx) => {
    const cursor = await readJobCursor(tx, job.id)
    const selectedWindow = planQuestionBankSourceWindow(knowledge.length, cursor, Math.min(8, knowledge.length))
    await saveJobCursor(tx, job.id, selectedWindow.nextCursor)
    return { ...selectedWindow, previousCursor: cursor }
  })
  if (!window) return null
  onCursorSelected?.(window.previousCursor)
  let selected = window.indexes.map((index) => knowledge[index]).filter(Boolean)
  if (!selected.length) throw new Error('QUESTION_BANK_JOB_NO_SOURCE_WINDOW')
  const chunkRows = await db.bookChunk.findMany({
    where: { id: { in: [...new Set(selected.map((item) => item.chunkId).filter((id): id is string => Boolean(id)))] }, book: currentBookChunkSource },
    select: { id: true, index: true, pageStart: true, pageEnd: true, text: true },
  })
  const chunksById = new Map(chunkRows.map((chunk) => [chunk.id, chunk] as const))
  selected = selected.map((item) => {
    const chunk = item.chunkId ? chunksById.get(item.chunkId) : null
    return chunk ? { ...item, originalChunkText: chunk.text, originalChunkIndex: chunk.index, originalChunkPageStart: chunk.pageStart, originalChunkPageEnd: chunk.pageEnd } : item
  })

  const existing = await db.questionBankItem.findMany({
    where: { programId: job.programId, knowledgeItemId: { in: knowledge.map((item) => item.id) } },
    select: { text: true, knowledgeItemId: true, bookId: true, sourceLocator: true },
  })
  const seen = new Set(existing.map((q) => questionDuplicateKey(q.text, q.knowledgeItemId || q.bookId || q.sourceLocator || 'UNKNOWN')))
  const ideaHistory = existing.map((q) => ({ text: q.text, knowledgeItemId: q.knowledgeItemId }))
  const existingBySource = new Map<string, string[]>()
  for (const question of existing) {
    if (!question.knowledgeItemId) continue
    const list = existingBySource.get(question.knowledgeItemId) || []
    if (list.length < 5) list.push(cleanText(question.text, 220))
    existingBySource.set(question.knowledgeItemId, list)
  }

  const sourcesMissingOriginal = new Set(selected.filter((item) => !hasOriginalBookChunk(item)).map((item) => item.id))
  const evidenceSources = selected.map((item) => ({ text: verifierSourceText(item) }))
  const knowledgeText = selected.map((item, index) => {
    const existingQuestions = existingBySource.get(item.id) || []
    return `${index + 1}. [${item.category}] ${item.title}\nالصفحات: ${item.pageStart ?? '؟'}–${item.pageEnd ?? item.pageStart ?? '؟'}\nنص المصدر: ${evidenceText(item).slice(0, 1800)}\nأسئلة موجودة لنفس المصدر لا تكررها: ${existingQuestions.length ? existingQuestions.map((q) => `«${q}»`).join('؛ ') : 'لا يوجد'}`
  }).join('\n\n')
  const requiredForJob = job.unitId ? unitExamRequiredQuestions(job.requested) : job.requested
  const remainingForJob = Math.max(0, requiredForJob - job.saved)
  const rescueMode = remainingForJob <= 2 || job.saved >= Math.max(6, requiredForJob - 2)
  const count = rescueMode ? Math.min(2, remainingForJob) : Math.min(4, job.batchSize || 4, remainingForJob)
  if (count <= 0) return { rows: [] }
  const diversityInstruction = selected.length <= 3
    ? '\nعدد المصادر قليل؛ اختر جانباً مختلفاً من النص ونوع سؤال مختلفاً عن الأسئلة الموجودة قدر الإمكان، ولا تكرر زاوية السؤال أو نفس المهارة المعرفية.'
    : ''
  const rescueInstruction = rescueMode
    ? '\nوضع إنقاذ لإكمال آخر أسئلة فقط: أنتج سؤالاً أو سؤالين جديدين تماماً من زاوية غير مستخدمة. تجنب الأسئلة عن الغلاف، الناشر، أسماء المؤسسات، سنة الإصدار، وعنوان الدليل إلا إذا كان هذا هو موضوع الوحدة صراحة. غيّر نوع السؤال والمهارة المعرفية قدر الإمكان، ولا تقبل أي صياغة قريبة من الأسئلة الموجودة. استخدم تفصيلاً محدداً من المصدر لم يُسأل عنه بعد.'
    : ''
  const tfBalanceInstruction = '\nإذا اخترت نوع TF فلا تجعل كل عبارات الصح/الخطأ صحيحة. وازن بين "صح" و"خطأ" عبر الدفعات. العبارة الخاطئة يجب أن تكون قابلة للتحقق من المصدر عبر نفي أو تغيير معلومة محددة، مع correctRationale يشرح لماذا هي خطأ اعتماداً على الاقتباس. لا تجعل عبارة TF الخاطئة ملتبسة أو رأياً عاماً.'

  // D2.3: التوليد يعمل تحت بروفايل التوليد الفعّال إن وُجد — حصر صارم
  // بقائمته، ورجوع عالمي واحد موسوم لحظة قراره إن سمح البروفايل.
  // بدونه: نفس نداء اليوم حرفيًا. التدقيق بالأسفل لم يُلمس (D2.4).
  const genPlan = await prepareStageRun('GENERATION')
  const genUsage: StageUsage = { fallbackUsed: false }
  const raw = await withPipelineRun(
    { stage: 'GENERATION', batchId: job.id, unitId: job.unitId ?? null, bookId: selected[0]?.bookId ?? null, inputText: knowledgeText, promptText: 'أنت مصمم أسئلة جامعية موثقة بالمصدر. أرجع JSON فقط.', profileStamp: genPlan.profileStamp, fallbackUsed: !genPlan.isStage, liveState: genUsage, detail: genPlan.detail },
    () => runStageAttempt(genPlan, genUsage, (routing) => {
      const routingModels = routing ? routing.preferredModels.map((m) => ({ provider: m.provider as TextAiPreferredModel['provider'], model: m.model })) : []
      const routingProviders = routing ? [...new Set([...routing.preferredProviders, ...routing.preferredModels.map((m) => m.provider)])] as TextAiProvider[] : QUESTION_BANK_GENERATION_PROVIDER_ORDER
      return textAiCompleteJsonWithMetadata({
    system: 'أنت مصمم أسئلة جامعية موثقة بالمصدر. أرجع JSON فقط.',
    history: [{ role: 'user', text: `أنشئ ${count} سؤالاً موثقاً لبنك الأسئلة.\nالبرنامج: ${program.titleAr}\nالنطاق: ${scope.scopeLabel}\n\nمصادر المعرفة المسموحة فقط:\n${knowledgeText}\n\nأرجع {"questions":[...]} ويجب أن يحتوي كل سؤال على: type=MCQ|TF|SHORT|ESSAY, text, options, correctAnswer, modelAnswer, sourceEvidence اقتباس حرفي من نص المصدر, sourceIndex رقم المصدر, difficulty, cognitiveSkill, correctRationale, distractorRationales للأسئلة الموضوعية.\nاستخدم هالقيم بالإنجليزي بالضبط: cognitiveSkill واحدة من REMEMBER|UNDERSTAND|APPLY|ANALYZE|EVALUATE|CREATE، وdifficulty واحدة من EASY|MEDIUM|ADVANCED.\nلأسئلة TF استخدم correctAnswer كنص "صح" أو "خطأ" فقط، ولا تستخدم رقماً.\nلـ MCQ اكتب distractorRationales كمصفوفة أسباب قصيرة لكل خيار خاطئ، ولـ TF اكتب سبباً واحداً لعكس الإجابة.\nاجعل الدفعة متنوعة، واحرص على سؤال قصير أو صح/خطأ عند الإمكان. لا تكرر أي سؤال موجود أعلاه، ولا تستخدم أي مصدر خارج القائمة.${diversityInstruction}${rescueInstruction}${tfBalanceInstruction}` }],
    taskLevel: 'ACADEMIC_CRITICAL',
    purpose: 'GENERATION',
    routerPolicy: (routing?.policy ?? 'balanced') as TextAiRouterPolicy,
    preferredProviders: routingProviders,
    ...(routing ? { preferredModels: routingModels, restrictToModels: routingModels } : {}),
    temperature: rescueMode ? 0.35 : 0.2,
    maxOutputTokens: 5200,
    // Do not pin a previous fallback ahead of the configured generation priority.
    deadlineMs: Math.min(deadlineMs || Date.now() + QUESTION_BANK_STEP_MS, Date.now() + QUESTION_BANK_STEP_MS),
    validate: (text) => {
      const parsedForRouter = parseGeneratedQuestionCandidates(text)
      assertGeneratedBatchHasAcceptedCandidates(parsedForRouter)
      const validationForRouter = validateQuestionBatchAgainstKnowledge(parsedForRouter.accepted, evidenceSources, { provider: 'ROUTER_PRECHECK', model: 'ROUTER_PRECHECK' })
      const literalAccepted = new Set(validationForRouter.accepted)
      const hasFreshCandidate = parsedForRouter.accepted.some((item) => {
        const sourceIndex = Number(item.sourceIndex)
        if (!Number.isInteger(sourceIndex) || sourceIndex < 1 || sourceIndex > selected.length) return false
        const source = selected[sourceIndex - 1]
        const missingOriginal = sourcesMissingOriginal.has(source.id)
        if (!missingOriginal && !literalAccepted.has(item)) return false
        const q = sanitizeQuestion(item, { title: source.title, summary: source.summary, excerpt: source.excerpt, sourceNote: source.sourceNote })
        if (!q.text || q.text.length < 12 || !q.sourceEvidence || !q.cognitiveSkill || !q.difficulty) return false
        if (q.type === 'MCQ' && (!q.options || q.correctAnswer == null)) return false
        if (q.type === 'TF' && q.correctAnswer == null) return false
        const key = questionDuplicateKey(q.text, source.id)
        return !seen.has(key) && !isDuplicateQuestionIdea(q.text, source.id, ideaHistory)
      })
      if (!hasFreshCandidate) {
        const err: any = new Error('QUESTION_BANK_GENERATION_NO_FRESH_CANDIDATES')
        err.code = 'VALIDATION_REJECTED'
        throw err
      }
    },
  })
    }),
    (r) => ({ provider: r.provider, model: r.model, detail: { requestedCount: count, paidFallback: r.provider === 'OPENAI' } }),
  )
  if (raw.provider === 'OPENAI') console.warn('paid fallback used: OPENAI question bank generation')
  const parsed = parseGeneratedQuestionCandidates(raw.text)
  assertGeneratedBatchHasAcceptedCandidates(parsed)
  const validation = validateQuestionBatchAgainstKnowledge(parsed.accepted, evidenceSources, { provider: raw.provider, model: raw.model })
  const verifierBudgetMs = Math.max(18_000, Math.min(45_000, (deadlineMs || Date.now() + QUESTION_BANK_STEP_MS) - Date.now() - 3_000))
  // D2.4: التدقيق يعمل تحت بروفايل REVIEW (قائمة المدقق أولًا) بنفس
  // الدلالات الصارمة؛ المدقق نفسه يدير محاولة الرجوع داخليًا لأنه لا
  // يرمي عند فشل الموديلات بل يعلّم الأسئلة pending. قاعدة المدقق ≠
  // المولّد لم تتغير هنا — تُبنى في D3 فوق generatorProvider/Model
  // المسجلين أدناه كما كانوا منذ D0.
  const reviewPlan = await prepareStageRun('REVIEW')
  const reviewUsage: StageUsage = { fallbackUsed: false }
  const verified = await withPipelineRun(
    { stage: 'REVIEW', batchId: job.id, unitId: job.unitId ?? null, bookId: selected[0]?.bookId ?? null, inputText: validation.accepted.map((q) => q.text).join('\n'), profileStamp: reviewPlan.profileStamp, fallbackUsed: !reviewPlan.isStage, liveState: reviewUsage, detail: reviewPlan.detail },
    () => verifyQuestionsWithCrossProvider({ questions: validation.accepted, sources: evidenceSources, generatorProvider: raw.provider, generatorModel: raw.model, timeBudgetMs: verifierBudgetMs, routing: reviewPlan.routing, onFallbackAttempt: () => { reviewUsage.fallbackUsed = true; reviewUsage.fallbackReason = 'all-stage-models-failed' } }),
    (v) => describeQuestionBankReview(v, { generatorProvider: raw.provider, generatorModel: raw.model, inputCount: validation.accepted.length }),
  )
  const traceReasons: string[] = [...(parsed.rejectedReasons || []), ...validation.rejected.map((item) => item.reason)]
  const verifierRejected = verified.filter((item) => !hasSourceGroundedFlag(item))
  for (const item of verifierRejected) traceReasons.push(cleanText(item.verificationReason || item.verifierReason || 'VERIFIER_REJECTED', 220))
  const groundedQuestions = verified.filter(hasSourceGroundedFlag)

  const rows: Prisma.QuestionBankItemCreateManyInput[] = []
  for (const item of parsed.accepted) {
    const sourceIndex = Number(item.sourceIndex)
    if (!Number.isInteger(sourceIndex) || sourceIndex < 1 || sourceIndex > selected.length) continue
    const source = selected[sourceIndex - 1]
    if (!sourcesMissingOriginal.has(source.id)) continue
    const q = sanitizeQuestion(item, { title: source.title, summary: source.summary, excerpt: source.excerpt, sourceNote: source.sourceNote })
    if (!q.text || q.text.length < 12) { traceReasons.push('EMPTY_QUESTION_TEXT'); continue }
    if (!q.sourceEvidence) { traceReasons.push('SOURCE_EVIDENCE_REQUIRED'); continue }
    if (!q.cognitiveSkill) { traceReasons.push('COGNITIVE_SKILL_REQUIRED'); continue }
    if (!q.difficulty) { traceReasons.push('DIFFICULTY_REQUIRED'); continue }
    if (q.type === 'MCQ' && (!q.options || q.correctAnswer == null)) { traceReasons.push(prepareMcqOptionsForStorage(item.options, item.correctAnswer).reason || 'MCQ_ANSWER_NOT_IN_OPTIONS'); continue }
    if (q.type === 'TF' && q.correctAnswer == null) { traceReasons.push('TF_ANSWER_REQUIRED'); continue }
    const key = questionDuplicateKey(q.text, source.id)
    if (seen.has(key) || isDuplicateQuestionIdea(q.text, source.id, ideaHistory)) { traceReasons.push('DUPLICATE_QUESTION'); continue }
    seen.add(key)
    ideaHistory.push({ text: q.text, knowledgeItemId: source.id })
    traceReasons.push('لا يوجد مقطع أصلي')
    rows.push({
      ...buildQuestionBankRecord({
        ...q,
        // D3.3a: أعلام السؤال الأصلية محفوظة (مثل LENGTH_FORMAL) — لا تُستبدل.
        qualityFlags: [...new Set(['SOURCE_LINKED', 'NEEDS_HUMAN_REVIEW', 'ORIGINAL_CHUNK_MISSING', ...(Array.isArray(item.qualityFlags) ? item.qualityFlags : [])])],
        verificationPending: true,
        verificationReason: 'لا يوجد مقطع أصلي',
        verifierReason: 'لا يوجد مقطع أصلي',
        textProvenance: 'MISSING_ORIGINAL_BOOK_CHUNK',
      }, { programId: job.programId, knowledgeItemId: source.id, bookId: source.bookId || null, semester: source.semester || scope.unit?.semester || null, provider: raw.provider, model: raw.model }),
      unitId: job.unitId || null,
    } as Prisma.QuestionBankItemCreateManyInput)
    if (rows.length >= count) break
  }
  for (const item of groundedQuestions) {
    if (rows.length >= count) break
    const sourceIndex = Number(item.sourceIndex)
    if (!Number.isInteger(sourceIndex) || sourceIndex < 1 || sourceIndex > selected.length) { traceReasons.push('BAD_SOURCE_INDEX'); continue }
    const source = selected[sourceIndex - 1]
    const q = sanitizeQuestion(item, { title: source.title, summary: source.summary, excerpt: source.excerpt, sourceNote: source.sourceNote })
    if (!q.text || q.text.length < 12) { traceReasons.push('EMPTY_QUESTION_TEXT'); continue }
    if (!q.sourceEvidence) { traceReasons.push('SOURCE_EVIDENCE_REQUIRED'); continue }
    if (!q.cognitiveSkill) { traceReasons.push('COGNITIVE_SKILL_REQUIRED'); continue }
    if (!q.difficulty) { traceReasons.push('DIFFICULTY_REQUIRED'); continue }
    if (q.type === 'MCQ' && (!q.options || q.correctAnswer == null)) { traceReasons.push(prepareMcqOptionsForStorage(item.options, item.correctAnswer).reason || 'MCQ_ANSWER_NOT_IN_OPTIONS'); continue }
    if (q.type === 'TF' && q.correctAnswer == null) { traceReasons.push('TF_ANSWER_REQUIRED'); continue }
    const key = questionDuplicateKey(q.text, source.id)
    if (seen.has(key) || isDuplicateQuestionIdea(q.text, source.id, ideaHistory)) { traceReasons.push('DUPLICATE_QUESTION'); continue }
    seen.add(key)
    ideaHistory.push({ text: q.text, knowledgeItemId: source.id })
    rows.push({
      ...buildQuestionBankRecord({ ...q, qualityFlags: item.qualityFlags || [], verifierProvider: item.verifierProvider, verifierModel: item.verifierModel, verifiedAt: item.verifiedAt, verifierReason: item.verifierReason, verificationPending: item.verificationPending, verificationReason: item.verificationReason, textProvenance: item.textProvenance }, { programId: job.programId, knowledgeItemId: source.id, bookId: source.bookId || null, semester: source.semester || scope.unit?.semester || null, provider: raw.provider, model: raw.model }),
      unitId: job.unitId || null,
    } as Prisma.QuestionBankItemCreateManyInput)
    if (rows.length >= count) break
  }
  const verifierProvider = cleanText(verified.find((item) => item.verifierProvider)?.verifierProvider, 80) || null
  const verifierModel = cleanText(verified.find((item) => item.verifierModel)?.verifierModel, 160) || null
  const trace = buildQuestionBankJobSuccessTrace({
    generated: parsed.accepted.length + parsed.rejected,
    saved: rows.length,
    verifierRejected: verifierRejected.length,
    rejected: traceReasons.length,
    rejectionReasons: reasonCounts(traceReasons),
    generatorProvider: raw.provider,
    generatorModel: raw.model,
    verifierProvider,
    verifierModel,
    sameProviderVerifierFallback: raw.provider === 'OPENAI' && verified.some((item) => item.verifierProvider === 'OPENAI'),
  })
  return { rows, trace }
}

export async function ensureQuestionBankGenerationJob(params: { programId: string; unitId?: string | null; requested?: number; startNew?: boolean; manual?: boolean }) {
  const requested = params.unitId ? unitExamRequiredQuestions(params.requested) : Math.max(1, Math.min(60, Number(params.requested || 12)))
  if (!params.startNew || params.manual) {
    const statuses = params.manual ? ['QUEUED', 'RUNNING', 'PAUSED', 'FAILED'] : ['QUEUED', 'RUNNING', 'PAUSED']
    const existing = await db.questionBankGenerationJob.findFirst({ where: { programId: params.programId, unitId: params.unitId || null, status: { in: statuses } }, orderBy: { createdAt: 'desc' } })
    if (existing) {
      // Keep the worker's target and lease unchanged until its current step
      // ends. A caller changing the target must not create a second runner.
      if (questionBankJobHasActiveLock(existing)) return existing
      const shouldReactivate = Boolean(params.manual) && ['PAUSED', 'FAILED'].includes(existing.status)
      if (params.unitId) {
        if (shouldReactivate || existing.requested !== requested) {
          const updated = await db.questionBankGenerationJob.updateMany({
            // Guard the snapshot: another runner may acquire the lease
            // after findFirst but before this write.
            where: { id: existing.id, status: existing.status, requested: existing.requested, lockedUntil: existing.lockedUntil },
            data: {
              requested,
              status: shouldReactivate ? 'QUEUED' : existing.status === 'PAUSED' ? 'QUEUED' : existing.status,
              retryAt: shouldReactivate ? null : existing.retryAt,
              lockedUntil: null,
              finishedAt: shouldReactivate ? null : existing.finishedAt,
            },
          })
          if (updated.count === 1 && shouldReactivate) await resetJobFailureState(existing.id)
          return db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: existing.id } })
        }
        return existing
      }
      const plan = planQuestionBankJobManualReactivation(existing, requested, Boolean(params.manual))
      if (plan.shouldUpdate) {
        const updated = await db.questionBankGenerationJob.updateMany({
          where: { id: existing.id, status: existing.status, requested: existing.requested, lockedUntil: existing.lockedUntil },
          data: { requested: plan.requested, status: plan.status, retryAt: plan.retryAt, lockedUntil: null, finishedAt: plan.resetFailureCounter ? null : existing.finishedAt },
        })
        if (updated.count === 1 && plan.resetFailureCounter) await resetJobFailureState(existing.id)
        return db.questionBankGenerationJob.findUniqueOrThrow({ where: { id: existing.id } })
      }
      return existing
    }
  }
  return db.questionBankGenerationJob.create({ data: { programId: params.programId, unitId: params.unitId || null, requested, batchSize: 4, sourceScope: params.unitId ? 'UNIT' : 'PROGRAM' } })
}

export async function runQuestionBankGenerationJobStep(jobId: string, deadlineMs?: number) {
  const now = new Date()
  const stepDeadlineAt = Math.min(deadlineMs || Date.now() + QUESTION_BANK_STEP_MS, Date.now() + QUESTION_BANK_STEP_MS)
  const leaseUntil = await claimQuestionBankJob(jobId, stepDeadlineAt, now)
  const current = () => db.questionBankGenerationJob.findUnique({ where: { id: jobId } })
  if (!leaseUntil) return current()
  const job = await current()
  if (!job || job.status !== 'RUNNING' || job.lockedUntil?.getTime() !== leaseUntil.getTime()) return job
  let attemptTrace: QuestionBankJobTrace | undefined
  let previousCursor: number | undefined
  try {
    if (await completeUnitQuestionBankJobIfReady(job, leaseUntil)) return current()
    const batch = await generateBatch(job, leaseUntil, stepDeadlineAt - 2_000, cursor => { previousCursor = cursor })
    if (!batch) return current()
    attemptTrace = batch.trace
    if (batch.trace && !batch.rows.length) throw new Error('QUESTION_BANK_JOB_EMPTY_BATCH')
    await withQuestionBankJobLease(db, jobId, leaseUntil, async (tx) => {
      const sourceIds = job.unitId ? await currentScopedUnitKnowledgeIds(tx, job.programId, job.unitId, true) : null
      if (sourceIds !== null) {
        const allowed = new Set(sourceIds)
        if (batch.rows.some(row => !row.knowledgeItemId || !allowed.has(row.knowledgeItemId))) {
          throw new BookKnowledgeSourceChanged()
        }
      }
      await assertCurrentBookKnowledgeSources(tx, job.programId, batch.rows.flatMap(row => row.knowledgeItemId
        ? [{ knowledgeItemId: row.knowledgeItemId, bookId: row.bookId ?? null }] : []))
      const inserted = batch.rows.length ? (await tx.questionBankItem.createMany({ data: batch.rows })).count : 0
      if (batch.trace) await saveJobTrace(tx, jobId, batch.trace)
      await resetJobFailureState(jobId, tx)
      let readyToBuild = job.saved + inserted >= job.requested
      if (job.unitId) {
        const candidates = await tx.questionBankItem.findMany({
          where: { programId: job.programId, unitId: job.unitId, qualityFlags: { contains: 'SOURCE_GROUNDED' }, status: { in: ['APPROVED', 'PENDING_REVIEW'] },
            ...(sourceIds === null ? {} : { knowledgeItemId: { in: sourceIds } }) },
          select: { id: true, status: true, qualityFlags: true },
          orderBy: [{ status: 'asc' }, { usageCount: 'asc' }, { createdAt: 'desc' }],
        })
        const requiredQuestions = unitExamRequiredQuestions(job.requested)
        readyToBuild = selectUnitExamQuestionsApprovedFirst(candidates, requiredQuestions).readyToBuild
      }
      await tx.questionBankGenerationJob.update({
        where: { id: jobId },
        data: { saved: { increment: inserted }, status: readyToBuild ? 'COMPLETED' : 'QUEUED', lockedUntil: null, retryAt: null, lastError: null, finishedAt: readyToBuild ? new Date() : null },
      })
    })
    return current()
  } catch (error: unknown) {
    const providerRetryAt = questionBankProviderRetryAt(error)
    if (providerRetryAt) {
      // Waiting for the router is not a failed generation attempt. Restore
      // the source window under the same lease and leave saved rows, trace
      // and the genuine generation-failure counter untouched.
      const message = cleanText(error instanceof Error ? error.message : String(error), 1000)
      await withQuestionBankJobLease(db, jobId, leaseUntil, async (tx) => {
        if (previousCursor !== undefined) await saveJobCursor(tx, jobId, previousCursor)
        await tx.questionBankGenerationJob.update({
          where: { id: jobId },
          data: { status: 'PAUSED', retryAt: providerRetryAt, lockedUntil: null, lastError: message, finishedAt: null },
        })
      })
      return current()
    }
    const message = cleanText(await normalizeProviderError(error instanceof Error ? error.message : String(error)), 1000)
    if (message === 'QUESTION_BANK_JOB_EMPTY_BATCH' && job.unitId && await completeUnitQuestionBankJobIfReady(job, leaseUntil)) return current()
    await withQuestionBankJobLease(db, jobId, leaseUntil, async (tx) => {
      const failure = await recordJobFailure(tx, jobId, message)
      const previousTrace = attemptTrace ?? await readQuestionBankJobTrace(jobId, tx)
      await saveJobTrace(tx, jobId, {
        generated: previousTrace?.generated || 0,
        saved: previousTrace?.saved || 0,
        verifierRejected: previousTrace?.verifierRejected || 0,
        rejected: 1,
        rejectionReasons: reasonCounts([message]),
        aiTrace: previousTrace?.aiTrace,
        lastSuccess: previousTrace?.lastSuccess,
        lastError: { code: message, at: new Date().toISOString() },
      })
      const paused = isPausableQuestionBankError(message)
      const emptyBatch = message === 'QUESTION_BANK_JOB_EMPTY_BATCH'
      const repeatedLimitReached = failure.count >= 3
      await tx.questionBankGenerationJob.update({
        where: { id: jobId },
        data: repeatedLimitReached
          ? { status: 'FAILED', retryAt: null, lockedUntil: null, lastError: `فشلت وظيفة بنك الأسئلة بعد 3 محاولات متتالية بنفس الخطأ: ${message}`.slice(0, 1000), finishedAt: new Date() }
          : emptyBatch
            ? { status: 'QUEUED', retryAt: null, lockedUntil: null, lastError: `${message} — تمت جدولة محاولة إنقاذ بمصدر/نافذة مختلفة`.slice(0, 1000), finishedAt: null }
            : paused
              ? { status: 'PAUSED', retryAt: nextQuestionBankRetryAt(), lockedUntil: null, lastError: message }
              : { status: 'FAILED', retryAt: null, lockedUntil: null, lastError: message, finishedAt: new Date() },
      })
    })
    return current()
  }
}

export async function runQuestionBankGenerationJobStepsUntil(jobId: string, options: { budgetMs?: number; maxSteps?: number } = {}) {
  const endAt = Date.now() + Math.max(5_000, Math.min(options.budgetMs || 260_000, 260_000))
  const maxSteps = Math.max(1, Math.min(options.maxSteps || 20, 20))
  let steps = 0
  let current = await db.questionBankGenerationJob.findUnique({ where: { id: jobId } })
  while (current && steps < maxSteps && Date.now() < endAt - 8_000 && questionBankJobCanRunStep(current)) {
    current = await runQuestionBankGenerationJobStep(jobId, Math.min(endAt - 5_000, Date.now() + QUESTION_BANK_STEP_MS))
    steps++
    if (!current || current.saved >= current.requested || ['COMPLETED', 'FAILED'].includes(current.status)) break
    if (questionBankJobHasActiveLock(current)) break
    if (current.status === 'PAUSED' && current.retryAt && new Date(current.retryAt).getTime() > Date.now()) break
  }
  return current
}

function questionBankJobRequestedTarget(job: { requested: number; unitId?: string | null }) {
  return job.unitId ? unitExamRequiredQuestions(job.requested) : Math.max(1, Number(job.requested || 1))
}

export async function runNextQuestionBankGenerationJobStep(programId?: string, options: { queuedOnly?: boolean; resumable?: boolean } = {}) {
  const now = new Date()
  const runnableRetry = [{ retryAt: null }, { retryAt: { lte: now } }]
  const statusFilter: any[] = options.resumable ? [
    { status: 'QUEUED' },
    { status: 'PAUSED', OR: runnableRetry },
    { status: 'RUNNING', lockedUntil: { lt: now } },
  ] : options.queuedOnly ? [
    { status: 'QUEUED', OR: runnableRetry },
    { status: 'RUNNING', OR: runnableRetry },
    { status: 'PAUSED', retryAt: { lte: now } },
  ] : [
    { status: 'QUEUED', OR: runnableRetry },
    { status: 'RUNNING', OR: runnableRetry },
    { status: 'PAUSED', OR: runnableRetry },
  ]
  const scanWhere: Prisma.QuestionBankGenerationJobWhereInput = {
    ...(programId ? { programId } : {}),
    AND: [
      { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      { OR: statusFilter },
    ],
  }
  const query = {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    take: 8,
  }
  async function* scanJobs() {
    const firstPage = await db.questionBankGenerationJob.findMany({ ...query, where: scanWhere })
    yield* firstPage
    if (firstPage.length < query.take) return

    // Review-blocked jobs can remain on the oldest page until a person
    // approves them. Give unsaturated jobs their own bounded scan when that
    // page could not dispatch anything. Match the same target normalization
    // as questionBankJobRequestedTarget, including historical raw targets.
    const requested = db.questionBankGenerationJob.fields.requested
    const nextPage = await db.questionBankGenerationJob.findMany({
      ...query,
      where: {
        AND: [
          scanWhere,
          { id: { notIn: firstPage.map((job) => job.id) } },
          { OR: [
            { unitId: null, requested: { lt: 1 }, saved: { lt: 1 } },
            { unitId: null, requested: { gte: 1 }, saved: { lt: requested } },
            { unitId: { not: null }, requested: { lt: 3 }, saved: { lt: 3 } },
            { unitId: { not: null }, requested: { gte: 3, lte: 20 }, saved: { lt: requested } },
            { unitId: { not: null }, requested: { gt: 20 }, saved: { lt: 20 } },
          ] },
        ],
      },
    })
    yield* nextPage
  }
  for await (const job of scanJobs()) {
    const requested = questionBankJobRequestedTarget(job)
    if (job.saved >= requested) {
      const complete = (client: Pick<Prisma.TransactionClient, 'questionBankGenerationJob'>) => client.questionBankGenerationJob.updateMany({
        // A worker may have claimed or resized this row since the scan.
        where: { id: job.id, status: job.status, lockedUntil: job.lockedUntil, requested: job.requested, saved: job.saved },
        data: { requested, status: 'COMPLETED', lockedUntil: null, retryAt: null, lastError: null, finishedAt: new Date() },
      })
      if (job.unitId) {
        // Saved candidates can still be awaiting review. Only the same approved,
        // grounded candidates counted by the unit-exam selection may finish it.
        try {
          await db.$transaction(async (tx) => {
            if (await countApprovedUnitQuestionBankItems(tx, job) >= requested) await complete(tx)
          }, { isolationLevel: 'Serializable' })
        } catch (error) {
          // The next scan can reconsider a concurrently changed job or review.
          if ((error as { code?: string } | null)?.code !== 'P2034') throw error
        }
      } else {
        await complete(db)
      }
      continue
    }
    if (options.resumable && !questionBankJobMatchesResumableRunner(job, now.getTime())) continue
    const result = await runQuestionBankGenerationJobStep(job.id)
    if (result?.id === job.id && (questionBankJobHasActiveLock(result) || new Date(result.updatedAt).getTime() === new Date(job.updatedAt).getTime())) continue
    return result
  }
  return null
}
