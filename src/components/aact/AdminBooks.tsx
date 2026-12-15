'use client'

import { api } from '@/lib/store'
import { QuestionBankEvidenceDetails } from '@/components/aact/QuestionBankEvidenceDetails'
import { runBookRepairScanFlow } from '@/lib/book-repair-scan-flow'
import { aiProgressLabel, aiProgressPercent, arabicAiStatusMessage } from '@/lib/ai-error-messages'
import { buildAcademicProgramProfile } from '@/lib/program-tracks'
import { cleanAcademicOutput, looksLikeBrokenGeneratedArabic, sanitizeAcademicList, sanitizeAcademicLabelList, conciseAcademicLabel } from '@/lib/academic-output-quality'
import { normalizeDistractorRationaleEntries } from '@/lib/distractor-rationale-consistency'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast, useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  BookMarked, Loader2, Plus, Sparkles, Trash2, FileText, Bot,
  Hourglass, RefreshCw, Upload, CheckCircle2, AlertTriangle, XCircle, ClipboardList,
  Layers, FileCheck2, Link2, StopCircle, Info, ChevronDown,
} from 'lucide-react'
import { QuestionReviewDialog, AdminAppealsSection } from '@/components/aact/AdminExamReview'
import { AdminPager, pageItems, safePage } from '@/components/aact/AdminListTools'
import { useAdminActionDialog } from './AdminActionDialog'
import { TEXT_PROVIDER_CHOICES } from './AdminSystemTab'

const FULL_EXAM_TARGET = 80
const MAX_BOOK_FILE_SIZE = 10 * 1024 * 1024
// أي ملف أكبر من هذا الحد يرفع مجزأ حتى لا يصطدم بحد Vercel 4.5MB لطلبات Functions.
const DIRECT_BOOK_UPLOAD_LIMIT = 850 * 1024
const BOOK_UPLOAD_CHUNK_SIZE = 384 * 1024
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

function makeUploadId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `upload-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result || '')
      resolve(value.includes(',') ? value.split(',').pop() || '' : value)
    }
    reader.onerror = () => reject(reader.error || new Error('تعذر قراءة جزء الملف'))
    reader.readAsDataURL(blob)
  })
}

async function uploadBookFileInChunks(bookId: string, file: File, onProgress?: (progress: number) => void): Promise<BookRow> {
  if (file.size > MAX_BOOK_FILE_SIZE) throw new Error('حجم الملف يتجاوز 10 ميجابايت')
  const uploadId = makeUploadId()
  const total = Math.max(1, Math.ceil(file.size / BOOK_UPLOAD_CHUNK_SIZE))
  try {
    for (let index = 0; index < total; index++) {
      const start = index * BOOK_UPLOAD_CHUNK_SIZE
      const end = Math.min(file.size, start + BOOK_UPLOAD_CHUNK_SIZE)
      const chunk = await blobToBase64(file.slice(start, end))
      await api('/api/admin/books/upload-chunk', {
        method: 'POST',
        body: JSON.stringify({
          bookId,
          uploadId,
          index,
          total,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          chunk,
        }),
      })
      onProgress?.(Math.max(1, Math.min(95, Math.round(((index + 1) / total) * 95))))
    }

    const done = await api<{ book: BookRow }>('/api/admin/books/upload-chunk', {
      method: 'POST',
      body: JSON.stringify({ action: 'complete', bookId, uploadId }),
    })
    onProgress?.(100)
    return done.book
  } catch (e) {
    await api('/api/admin/books/upload-chunk', {
      method: 'POST',
      body: JSON.stringify({ action: 'abort', bookId, uploadId }),
    }).catch(() => {})
    throw e
  }
}

interface ProgramOption {
  id: string
  titleAr: string
  titleEn?: string | null
  category: string
  categoryLabel?: string
  specialty?: string
}

interface BookRow {
  id: string
  title: string
  titleEn?: string | null
  author?: string | null
  year?: string | null
  description?: string | null
  fileName?: string | null
  size?: number | null
  link?: string | null
  source: string
  semester?: number | null
  levelPolicy?: string | null
  readingDepth?: string | null
  assessmentOrientation?: string | null
  linkReadStatus?: string | null
  linkReadNote?: string | null
  hasFile: boolean
}

interface BookOutlineDebugChunk {
  index: number
  pageStart: number
  pageEnd: number
  headingPath: string | null
  preview: string
  matches: {
    lineNumber: number
    charOffset: number
    rawLine: string
    normalizedLine: string
    contextBefore: string
    contextAfter: string
  }[]
}

function formatBookOutlineDebug(chunks: BookOutlineDebugChunk[]) {
  return chunks.map((chunk) => {
    const header = `مقطع ${chunk.index} · صفحات ${chunk.pageStart}–${chunk.pageEnd} · ${chunk.headingPath || 'بدون مسار عنوان'}\nأول 150 حرفاً: ${chunk.preview}`
    const rows = chunk.matches.length
      ? chunk.matches.map((line) => `  سطر ${line.lineNumber} · charOffset ${line.charOffset}\n  النص: ${line.rawLine}\n  بعد التطبيع: ${line.normalizedLine}\n  السياق: ${line.contextBefore}⟦${line.rawLine}⟧${line.contextAfter}`).join('\n')
      : '  لا توجد أسطر فصل/باب في هذا المقطع.'
    return `${header}\n${rows}`
  }).join('\n\n')
}

interface Suggestion {
  title: string
  titleEn: string
  author: string
  year: string
  reason: string
  /** رابط قراءة مباشر فقط؛ أما Google Books فيظهر كمرجع ولا يُرسل كبنك معرفة */
  link: string
  referenceLink?: string
  linkType?: 'DIRECT_READABLE' | 'CATALOG_SEARCH' | 'UNKNOWN' | 'MISSING_DIRECT_LINK'
  linkReadHint?: string
  semester?: number | null
  levelPolicy?: string
  readingDepth?: string
  assessmentOrientation?: string
  added?: boolean
}

interface ExamRow {
  id: string
  title: string
  status: string
  semester: number
  errorNote?: string | null
  durationMin: number
  passScore: number
  booksUsed?: string | null
  questionCount: number
  byType: Record<string, number>
  totalPoints: number
  pendingReview: number
  rejectedCount: number
  bankApproved?: number
  bankPendingReview?: number
  attemptsCount: number
  createdAt: string
}

function examErrorMessage(errorNote?: string | null): string {
  if (!errorNote) return ''
  try {
    const parsed = JSON.parse(errorNote) as { reason?: string; error?: string; message?: string }
    return parsed.reason || parsed.error || parsed.message || errorNote
  } catch {
    return errorNote
  }
}

interface AssignmentSubmissionRow {
  id: string
  userId: string
  studentName?: string
  studentEmail?: string
  answerText?: string | null
  fileName?: string | null
  fileUrl?: string | null
  downloadUrl?: string | null
  mimeType?: string | null
  size?: number | null
  status: string
  score?: number | null
  feedback?: string | null
  submittedAt: string
  gradedAt?: string | null
}

interface AssignmentRow {
  id: string
  programId: string
  unitId?: string | null
  sourceKnowledgeIds?: string[] | null
  title: string
  description: string
  semester: number
  type: string
  points: number
  weight: number
  dueDays?: number | null
  dueAt?: string | null
  rubric?: string | null
  status: string
  submissionsCount: number
  submissions: AssignmentSubmissionRow[]
}

interface AssignmentSuggestion {
  unitId?: string | null
  sourceKnowledgeIds?: string[]
  title: string
  description: string
  type: string
  semester: number
  points: number
  weight: number
  dueDays: number | null
  dueAt?: string | null
  rubric: string
  sourceKnowledgeTitles: string[]
  added?: boolean
}

interface KnowledgeItemRow {
  id: string
  bookId?: string | null
  bookTitle?: string | null
  semester?: number | null
  category: string
  title: string
  summary: string
  excerpt?: string | null
  keywords?: string[]
  importance: number
  sourceNote?: string | null
  pageStart?: number | null
  pageEnd?: number | null
  textProvenance?: string | null
  kbVersion?: number
  createdAt: string
}

interface ManualReviewItem {
  id: string
  programId: string
  title: string
  summary: string
  excerpt: string
  bookTitle: string | null
  pageStart: number | null
  pageEnd: number | null
  updatedAt: string
  reason: 'SOURCE_UNVERIFIED' | 'TEXT_UNRESOLVED'
  sourceValid: boolean
  sourceTextPreview: string | null
}

type SourceRecoveryEvidence = {
  bookTitle?: string
  reason: string | null
  examinedChunks: number
  truncated: boolean
  candidates: Array<{
    chunkId: string
    chunkIndex: number
    pageStart: number
    pageEnd: number
    matchLevel: 'FULL_EXCERPT' | 'PREFIX_ONLY'
    sourceTextPreview: string
  }>
}

type BookReadJobRow = {
  id: string
  bookId: string
  phase: string
  status: string
  totalPages: number
  pagesDone: number
  totalChunks: number
  chunksAnalyzed: number
  chunksFailed: number
  enrichmentTarget?: number | null
  lastError?: string | null
  retryAt?: string | null
  lockedUntil?: string | null
}

// Enrichment completion kind (PR #212): the read-job/read-step responses
// carry `completionKind` ('BASE_COMPLETE' = base enrichment done at 10,
// 'FINAL_SATURATED' = final saturation at 20), but the local `api<...>`
// response types below predate it. Carry it through without rewriting
// those call expressions (their exact text is pinned by the workspace
// organization guard).
type EnrichmentCompletionKind = 'BASE_COMPLETE' | 'FINAL_SATURATED'
function withEnrichmentCompletion<T extends { totalChunks: number; saturatedChunks: number; addedItems: number }>(enrichment: T): T & { completionKind?: EnrichmentCompletionKind } {
  return enrichment as T & { completionKind?: EnrichmentCompletionKind }
}

type BookRepairJobRow = {
  id: string
  bookId: string
  status: string
  mode: string
  chunksTotal: number
  chunksHealthy: number
  chunksCorrected: number
  chunksRemaining: number
  chunksNeedsReview: number
  itemsTotal: number
  itemsHealthy: number
  itemsCorrected: number
  itemsRemaining: number
  itemsNeedsReview: number
  lastError?: string | null
}

type KnowledgeStats = Record<string, { count: number; avgImportance: number }>

type QuestionBankStats = {
  total: number
  pending: number
  approved: number
  rejected: number
  byDifficulty?: Record<string, number>
  byType?: Record<string, number>
}

type QuestionBankAiTrace = {
  generatorProvider?: string | null
  generatorModel?: string | null
  verifierProvider?: string | null
  verifierModel?: string | null
  sameProviderVerifierFallback?: boolean
}

type QuestionBankTrace = {
  generated?: number
  saved?: number
  verifierRejected?: number
  rejected?: number
  rejectionReasons?: { reason: string; count: number }[]
  aiTrace?: QuestionBankAiTrace | null
  lastSuccess?: {
    generation?: { stage: 'generation'; provider: string; model: string; at: string }
    verification?: { stage: 'verification'; provider: string; model: string; at: string }
  }
  lastError?: { code: string; at: string }
}

type AiGenerationProgressRow = {
  jobId?: string
  status?: 'QUEUED' | 'RUNNING' | 'PAUSED' | 'PARTIAL' | 'COMPLETED' | 'FAILED'
  requested: number
  saved: number
  failedBatches: number
  lastError?: string | null
  updatedAt?: string
  trace?: QuestionBankTrace | null
} | null

type QuestionBankJobRow = { id: string; status: string; requested?: number; saved?: number; failedBatches?: number; lastError?: string | null; updatedAt?: string; trace?: QuestionBankTrace | null }

function questionBankProgressFromJob(job?: QuestionBankJobRow | null): AiGenerationProgressRow {
  if (!job) return null
  return {
    jobId: job.id,
    status: job.status as NonNullable<AiGenerationProgressRow>['status'],
    requested: Number(job.requested || 0),
    saved: Number(job.saved || 0),
    failedBatches: Number(job.failedBatches || 0),
    lastError: job.lastError || null,
    updatedAt: job.updatedAt,
    trace: job.trace || null,
  }
}

function mergeQuestionBankProgress(progress?: AiGenerationProgressRow, job?: QuestionBankJobRow | null): AiGenerationProgressRow {
  if (!progress) return questionBankProgressFromJob(job)
  return {
    ...progress,
    status: (job?.status as NonNullable<AiGenerationProgressRow>['status'] | undefined) || progress.status,
    requested: Number(job?.requested ?? progress.requested ?? 0),
    saved: Number(job?.saved ?? progress.saved ?? 0),
    lastError: job?.lastError || progress.lastError || null,
    updatedAt: job?.updatedAt || progress.updatedAt,
    trace: progress.trace || job?.trace || null,
  }
}

interface QuestionBankItemRow {
  id: string
  type: string
  text: string
  options?: string | null
  correctAnswer?: string | null
  modelAnswer?: string | null
  sourceBookTitle?: string | null
  sourceEvidence?: string | null
  sourceLocator?: string | null
  knowledgeItemId?: string | null
  knowledgeTitle?: string | null
  pageStart?: number | null
  pageEnd?: number | null
  cognitiveSkill?: string | null
  difficulty?: string | null
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'ARCHIVED'
  qualityFlags?: string | null
  verifierReason?: string | null
  verifierModel?: string | null
  verifierProvider?: string | null
  provider?: string | null
  model?: string | null
  generatorModel?: string | null
  rejectedReason?: string | null
  distractorRationales?: string | null
  distractorRationaleIssues?: string[]
  createdAt?: string | null
}

const TF_ANSWER_FIX_DEPLOYED_AT = Date.parse('2026-10-09T10:31:00.000Z')

function tfCorrectAnswerLabel(question: QuestionBankItemRow) {
  return String(question.correctAnswer) === '1' ? 'خطأ' : 'صح'
}

function shouldReviewLegacyTfAnswer(question: QuestionBankItemRow) {
  if (String(question.type || '').toUpperCase() !== 'TF') return false
  const createdAt = Date.parse(question.createdAt || '')
  return !Number.isFinite(createdAt) || createdAt < TF_ANSWER_FIX_DEPLOYED_AT
}

function questionGroundingFlags(question: QuestionBankItemRow): string[] {
  try {
    const flags = JSON.parse(question.qualityFlags || '[]')
    return Array.isArray(flags) ? flags.filter((flag): flag is string => typeof flag === 'string') : []
  } catch { return [] }
}

function isSourceGroundedQuestion(question: QuestionBankItemRow): boolean {
  const flags = questionGroundingFlags(question)
  return flags.includes('SOURCE_GROUNDED') && !flags.includes('OCR_DERIVED_SOURCE') && !flags.includes('NEEDS_HUMAN_REVIEW')
}

function isDocumentedQuestion(question: QuestionBankItemRow): boolean {
  return Boolean(String(question.sourceBookTitle || '').trim() && String(question.sourceLocator || '').trim() && String(question.sourceEvidence || '').trim())
}

function bankQuestionOptions(question: QuestionBankItemRow): string[] {
  try {
    const parsed = JSON.parse(question.options || '[]')
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch { return [] }
}

function unitExamLabel(exam: CurriculumUnitReviewItem['exam'] | UnitQuestionReviewPayload['exam']) {
  if (!exam?.id) return 'ما انبنى'
  return exam.status === 'DRAFT' ? 'مسودة' : 'جاهز'
}

interface ExamImportQuestionRow {
  id: string
  order: number
  type: string
  text: string
  options?: string | null
  correctAnswer?: string | null
  modelAnswer?: string | null
  difficulty?: string | null
}

interface ExamImportRow {
  id: string
  title: string
  status: string
  semester: number
  questions: ExamImportQuestionRow[]
}

interface CurriculumUnitReviewItem {
  id: string
  title: string
  summary?: string | null
  objectives: string[]
  content: { heading: string; body: string; pageRefs?: string[]; sourceKnowledgeIds?: string[]; sourceChunkIndexes?: number[] }[]
  order: number
  semester: number
  status: 'DRAFT' | 'APPROVED' | 'NEEDS_REVISION'
  sourceBookId?: string | null
  outlineSectionId?: string | null
  chunkStartIndex?: number | null
  chunkEndIndex?: number | null
  generationVersion?: number | null
  source?: { bookTitle?: string | null; sectionTitle?: string | null; pageStart?: number | null; pageEnd?: number | null; chunkStartIndex?: number | null; chunkEndIndex?: number | null } | null
  studyGuide?: {
    id: string
    title: string
    overview: string
    objectives: string[]
    keyTerms: string[]
    sections: { title: string; summary: string; outcomes?: string[]; sourceTitles?: string[]; sourceKnowledgeIds?: string[]; pageRefs?: string[] }[]
    activities: string[]
    discussionQuestions: string[]
    sourceKnowledgeIds: string[]
    status: string
  } | null
  generationJob?: { id: string; status: string; phase: string; unitsDone: number; unitsTotal: number; lastError?: string | null; retryAt?: string | null } | null
  questionBankSummary?: { approved: number; pendingReview: number; rejected: number }
  questionBankJob?: {
    id: string
    status: string
    requested: number
    saved: number
    readyToBuild?: boolean
    approvedQuestions: number
    pendingReviewQuestions: number
    currentQuestions: number
    lastError?: string | null
    retryAt?: string | null
    updatedAt?: string | null
    trace?: QuestionBankTrace | null
  } | null
  exam?: {
    id: string
    title: string
    status?: 'READY' | 'DRAFT' | string
    passScore: number
    generationWarning?: string | null
    questionsCount: number
    attemptsCount: number
    reviewQuestionsCount?: number
  } | null
}

interface UnitRegenerationDraftView {
  id: string
  status: string
  createdAt?: string | null
  summary?: string | null
  objectives: string[]
  content: { heading: string; body: string; pageRefs?: string[]; sourceKnowledgeIds?: string[]; sourceChunkIndexes?: number[] }[]
  gaps?: { partial: boolean; skippedChunkIndexes: number[]; skippedKnowledgeIds: string[]; skippedChunkCount: number; skippedKnowledgeCount: number; healthyChunkCount: number; healthyKnowledgeCount: number } | null
  sourceKnowledgeIds: string[]
}

interface DamagedUnitRow {
  unitId: string
  title: string
  order: number
  semester: number
  status: string
  sourceBookId?: string | null
  totalChunkCount: number
  healthyChunkCount: number
  garbledChunkCount: number
  totalKnowledgeCount: number
  healthyKnowledgeCount: number
  pendingReviewKnowledgeCount: number
  badChunks: { id: string; index: number }[]
  badKnowledge: { id: string; title: string }[]
  gaps?: UnitRegenerationDraftView['gaps']
  draft?: UnitRegenerationDraftView | null
  // Repair-first auto-resume (PR #212): a pending intent means the unit's
  // regeneration is deferred until the book repair finishes; repairJob is
  // the latest repair job for the unit's source book.
  regenerationIntent?: { id: string; status: string; repairJobId?: string | null; createdAt?: string } | null
  repairJob?: { id: string; status: string; chunksRemaining: number; chunksCorrected: number; chunksNeedsReview: number; itemsRemaining: number; updatedAt?: string } | null
}

function questionBankProgressCounts(unit: CurriculumUnitReviewItem) {
  const approved = Number(unit.questionBankJob?.approvedQuestions ?? unit.questionBankSummary?.approved ?? 0) || 0
  const pendingReview = Number(unit.questionBankJob?.pendingReviewQuestions ?? unit.questionBankSummary?.pendingReview ?? 0) || 0
  const rejected = Number(unit.questionBankSummary?.rejected ?? unit.questionBankJob?.trace?.rejected ?? 0) || 0
  const generated = approved + pendingReview
  const requested = Math.max(0, Number(unit.questionBankJob?.requested || 0) || 0)
  const percent = aiProgressPercent(generated, requested) ?? 0
  return { approved, pendingReview, rejected, generated, requested, percent }
}

function questionBankTraceLabel(trace?: QuestionBankTrace | null): string {
  const generator = trace?.lastSuccess?.generation || (trace?.aiTrace?.generatorProvider && trace?.aiTrace?.generatorModel ? { provider: trace.aiTrace.generatorProvider, model: trace.aiTrace.generatorModel } : null)
  const verifier = trace?.lastSuccess?.verification || (trace?.aiTrace?.verifierProvider && trace?.aiTrace?.verifierModel ? { provider: trace.aiTrace.verifierProvider, model: trace.aiTrace.verifierModel } : null)
  const parts: string[] = []
  if (generator?.provider && generator?.model) parts.push(`ولّد: ${generator.provider} · ${generator.model}`)
  if (verifier?.provider && verifier?.model) parts.push(`دقّق: ${verifier.provider} · ${verifier.model}`)
  return parts.join(' — ')
}

function aiStatusHelp(status?: string | null, error?: string | null): string {
  if (!error || (status !== 'PAUSED' && status !== 'FAILED')) return ''
  return arabicAiStatusMessage(error)
}

function topRejectionReason(unit: CurriculumUnitReviewItem): string {
  const reasons = unit.questionBankJob?.trace?.rejectionReasons || []
  const top = [...reasons].sort((a, b) => Number(b.count || 0) - Number(a.count || 0))[0]
  return top?.reason ? `${top.reason} (${top.count})` : ''
}

interface UnitQuestionReviewPayload {
  unit: { id: string; title: string; programId: string }
  requiredQuestions: number
  readyToBuild: boolean
  currentEligibleCount: number
  publishable: boolean
  ungroundedApproved?: number
  counts: { APPROVED: number; PENDING_REVIEW: number; REJECTED: number; total: number }
  questions: { APPROVED: QuestionBankItemRow[]; PENDING_REVIEW: QuestionBankItemRow[]; REJECTED: QuestionBankItemRow[] }
  exam: { id: string; title: string; status: string; generationWarning?: string | null; questionsCount: number } | null
}

interface ProgramReadinessSnapshot {
  registrationStatus: 'OPEN' | 'CLOSED'
  academicReadinessStatus: 'NEEDS_PREPARATION' | 'IN_PREPARATION' | 'READY_FOR_REVIEW' | 'APPROVED'
  academicApproved: boolean
  semestersCount: number
  counts: { books: number; units: number; unitsWithObjectives: number; knowledgeItems: number; storedKnowledgeItems?: number; exams: number; readyExams: number; assignments: number; assessments: number }
  targets: { books: number; units: number; knowledgeItems: number; assessments: number }
  checks: Record<string, boolean>
  missing: string[]
  readyWithoutManualApproval: boolean
  isCurriculumReady: boolean
}

interface StudyGuideSection {
  title: string
  summary: string
  outcomes?: string[]
  sourceTitles?: string[]
}

interface StudyGuideRow {
  id: string
  programId: string
  unitId?: string | null
  semester: number
  title: string
  overview: string
  objectives: string[]
  keyTerms: string[]
  sections: StudyGuideSection[]
  activities: string[]
  discussionQuestions: string[]
  sourceKnowledgeIds?: string[]
  referenceCount?: number
  missingReferenceCount?: number
  sourceReviewRequiredCount?: number
  missingReferenceIds?: string[]
  missingReferenceSections?: Array<{ sectionIndex: number; title: string; sourceTitles: string[]; pageRefs: string[]; missingReferenceIds: string[] }>
  status: string
  updatedAt: string
}

const TYPE_AR: Record<string, string> = { MCQ: 'اختيار', TF: 'صح/خطأ', SHORT: 'إجابة قصيرة', ESSAY: 'مقالي' }
const KNOWLEDGE_CATEGORY_AR: Record<string, string> = {
  CONCEPT: 'مفاهيم',
  THEORY: 'نظريات وأطر',
  METHOD: 'منهجيات وأساليب',
  CASE: 'حالات تطبيقية',
  DEFINITION: 'تعريفات',
  QUESTION_SEED: 'بذور أسئلة',
  SUMMARY: 'ملخصات محورية',
}
const knowledgeCategoryLabel = (category: string) => KNOWLEDGE_CATEGORY_AR[String(category || '').toUpperCase()] || category
const ASSIGNMENT_TYPE_AR: Record<string, string> = {
  REPORT: 'تقرير تحليلي',
  CASE_STUDY: 'دراسة حالة',
  SUMMARY: 'تلخيص/خريطة مفاهيم',
  PROJECT: 'مشروع تطبيقي',
  REFLECTION: 'تأمل مهني',
}
const assignmentTypeLabel = (type: string) => ASSIGNMENT_TYPE_AR[String(type || '').toUpperCase()] || type
const CAT_AR: Record<string, string> = { DOCTORATE: 'الدكتوراه المهنية', MASTERS: 'الماجستير المهني', DIPLOMA: 'الدبلومات المهنية', INTL_CERT: 'الشهادات الدولية', ACCREDITATION: 'اعتماد' }
const CAT_ORDER = ['MASTERS', 'DOCTORATE', 'DIPLOMA', 'INTL_CERT', 'ACCREDITATION']
const LINK_READ_META: Record<string, { label: string; cls: string }> = {
  FILE_UPLOADED: { label: 'ملف محفوظ', cls: 'bg-blue-100 text-blue-700' },
  FILE_EXTRACTED: { label: 'مقروء من ملف', cls: 'bg-emerald-100 text-emerald-700' },
  TEXT_EXTRACTED: { label: 'مقروء من رابط مباشر', cls: 'bg-emerald-100 text-emerald-700' },
  SEARCH_LINK_ONLY: { label: 'رابط بحث فقط', cls: 'bg-amber-100 text-amber-700' },
  FAILED: { label: 'لم يُقرأ آلياً', cls: 'bg-red-100 text-red-700' },
  UNSUPPORTED: { label: 'نوع غير مدعوم', cls: 'bg-red-100 text-red-700' },
  NOT_ATTEMPTED: { label: 'لم تُجر قراءة', cls: 'bg-slate-100 text-slate-600' },
}
const SUGGESTION_LINK_META: Record<string, { label: string; cls: string }> = {
  DIRECT_READABLE: { label: 'رابط قراءة مباشر', cls: 'bg-emerald-100 text-emerald-700' },
  UNKNOWN: { label: 'سيُختبر عند الإضافة', cls: 'bg-blue-100 text-blue-700' },
  CATALOG_SEARCH: { label: 'رابط تحقق فقط', cls: 'bg-amber-100 text-amber-700' },
  MISSING_DIRECT_LINK: { label: 'بلا رابط مباشر', cls: 'bg-red-100 text-red-700' },
}

function isCatalogLikeUiLink(raw?: string | null): boolean {
  if (!raw) return false
  try {
    const u = new URL(raw)
    const host = u.hostname.toLowerCase()
    const path = u.pathname.toLowerCase()
    const query = u.search.toLowerCase()
    return host === 'books.google.com' || host.startsWith('books.google.') ||
      ((host === 'google.com' || host.endsWith('.google.com')) && (path.includes('/books') || path.includes('/search') || query.includes('q=') || query.includes('tbm=bks'))) ||
      host.includes('goodreads.com') || host.includes('worldcat.org') ||
      (host.includes('openlibrary.org') && (path.includes('/search') || query.includes('q=')))
  } catch {
    return false
  }
}

function bookNeedsReadableSource(book: BookRow): boolean {
  const status = book.linkReadStatus || 'NOT_ATTEMPTED'
  const alreadyReadable = status === 'FILE_UPLOADED' || status === 'FILE_EXTRACTED' || status === 'TEXT_EXTRACTED' || !!book.hasFile
  if (alreadyReadable) return false
  return status === 'SEARCH_LINK_ONLY' || status === 'FAILED' || status === 'UNSUPPORTED' || status === 'NOT_ATTEMPTED' || (!!book.link && isCatalogLikeUiLink(book.link))
}

export function AdminBooksTab() {
  const { toast } = useToast()
  const { promptAction, confirmAction, alertAction, dialog: actionDialog } = useAdminActionDialog()
  const [programs, setPrograms] = useState<ProgramOption[]>([])
  const [selectedCategory, setSelectedCategory] = useState<string>('')
  const [programId, setProgramId] = useState<string>('')
  const [workspaceTab, setWorkspaceTab] = useState('overview')
  const [booksSubTab, setBooksSubTab] = useState('current')
  const [readinessOpen, setReadinessOpen] = useState(true)
  const [expandedBookId, setExpandedBookId] = useState<string | null>(null)
  const [bookSearch, setBookSearch] = useState('')
  const [bookSemesterFilter, setBookSemesterFilter] = useState('ALL')
  const [bookSourceFilter, setBookSourceFilter] = useState('ALL')
  const [books, setBooks] = useState<BookRow[]>([])
  const [exams, setExams] = useState<ExamRow[]>([])
  const [assignments, setAssignments] = useState<AssignmentRow[]>([])
  const [adminRosterSemester, setAdminRosterSemester] = useState('1')
  const [adminRosterPage, setAdminRosterPage] = useState(1)
  const [adminRosterCursors, setAdminRosterCursors] = useState<(string | null)[]>([null])
  const [adminRoster, setAdminRoster] = useState<{ students: { userId: string; name: string; assignments: { id: string; title: string; status: string; score: number | null; points: number; submissionId: string | null }[] }[]; totalPages: number; total: number; nextCursor: string | null } | null>(null)
  const [adminRosterLoading, setAdminRosterLoading] = useState(false)
  const adminRosterRequestRef = useRef(0)
  const adminRosterSelectionRef = useRef({ programId: '', semester: '1' })
  adminRosterSelectionRef.current = { programId, semester: adminRosterSemester }
  const [assignmentSuggestions, setAssignmentSuggestions] = useState<AssignmentSuggestion[]>([])
  // رمز عملية توليد الاقتراحات: أي توليد جديد أو تغيير برنامج/فصل يُبطل
  // العملية السابقة، وتُفحص الصلاحية بعد كل await قبل لمس الحالة.
  const assignmentGenerationRef = useRef(0)
  const assignmentAbortRef = useRef<AbortController | null>(null)
  const invalidateAssignmentGeneration = useCallback(() => {
    assignmentGenerationRef.current += 1
    assignmentAbortRef.current?.abort()
    assignmentAbortRef.current = null
  }, [])
  const [knowledgeItems, setKnowledgeItems] = useState<KnowledgeItemRow[]>([])
  const [showLegacyKnowledge, setShowLegacyKnowledge] = useState(false)
  const [showAllKnowledge, setShowAllKnowledge] = useState(false)
  const [knowledgeTotalCount, setKnowledgeTotalCount] = useState(0)
  const [bookReadJobs, setBookReadJobs] = useState<Record<string, BookReadJobRow>>({})
  const [bookRepairJobs, setBookRepairJobs] = useState<Record<string, BookRepairJobRow | null>>({})
  // Complete-mode repair loop: the stop flag is read by the driver on every
  // step, and the running id keeps the STOP button enabled while the loop
  // holds the busy flag (see scanBookDistortion / controlBookRepairJob).
  const bookRepairCompleteStopRef = useRef<Record<string, boolean>>({})
  const [bookRepairCompleteRunningId, setBookRepairCompleteRunningId] = useState<string | null>(null)
  const [bookEnrichment, setBookEnrichment] = useState<Record<string, {
    totalChunks: number; saturatedChunks: number; addedItems: number
    capacitySaturatedChunks?: number; exhaustedChunks?: number
    storedChunks?: number; failedChunks?: number; knowledgeTotal?: number
    sourcePages?: number; pagesSaved?: number; corruptChunks?: number
    enrichmentTarget?: number | null
    completionKind?: EnrichmentCompletionKind
  }>>({})
  const [programKnowledgeV2States, setProgramKnowledgeV2States] = useState<Record<string, { state: 'READING' | 'ENRICHING' | 'COMPLETED' | 'PAUSED' | 'FAILED'; retryAt?: string | null }>>({})
  const [bookReadBusyId, setBookReadBusyId] = useState<string | null>(null)
  const bookReadInFlightRef = useRef<Set<string>>(new Set())
  const [knowledgeStats, setKnowledgeStats] = useState<KnowledgeStats>({})
  const [v2CountsByBook, setV2CountsByBook] = useState<Record<string, number>>({})
  const [bookOutlines, setBookOutlines] = useState<Record<string, { version: number; status: string; source: string; warnings?: string | null; sections: { id: string; title: string; order: number; semester: number | null; pageStart: number | null; pageEnd: number | null; itemsCount: number; startCharOffset?: number | null }[] } | null>>({})
  const [programOutlineDraft, setProgramOutlineDraft] = useState<{ id: string; bookId: string; bookTitle: string; title: string; semester: number | null; semesterNeedsReview: boolean; order: number; pageStart: number | null; pageEnd: number | null; itemsCount: number; startCharOffset?: number | null }[]>([])
  const [outlineBusyId, setOutlineBusyId] = useState<string | null>(null)
  const [outlineUnitBusyId, setOutlineUnitBusyId] = useState<string | null>(null)
  const outlineCoverageAcksRef = useRef<Record<string, string>>({})
  const [outlineApprovalDialog, setOutlineApprovalDialog] = useState<null | {
    bookId: string
    stage: 'warning' | 'reason'
    blocked: { title: string; pages: number }[]
    reason: string
    error: string
  }>(null)
  const [outlineDebugBusyId, setOutlineDebugBusyId] = useState<string | null>(null)
  const [outlineDebugByBook, setOutlineDebugByBook] = useState<Record<string, BookOutlineDebugChunk[] | undefined>>({})
  const [outlineEditingId, setOutlineEditingId] = useState<string | null>(null)
  const [outlineEditingTitle, setOutlineEditingTitle] = useState('')
  const [programReadiness, setProgramReadiness] = useState<ProgramReadinessSnapshot | null>(null)
  const [readinessLoading, setReadinessLoading] = useState(false)
  const [curriculumUnits, setCurriculumUnits] = useState<CurriculumUnitReviewItem[]>([])
  const [unitBusyId, setUnitBusyId] = useState<string | null>(null)
  const [unitRegenerateDrafts, setUnitRegenerateDrafts] = useState(false)
  const [damagedUnits, setDamagedUnits] = useState<DamagedUnitRow[]>([])
  const [damagedLoading, setDamagedLoading] = useState(false)
  const [damagedError, setDamagedError] = useState('')
  const [questionBankStats, setQuestionBankStats] = useState<QuestionBankStats | null>(null)
  const [questionBankProgress, setQuestionBankProgress] = useState<AiGenerationProgressRow>(null)
  const [questionBankItems, setQuestionBankItems] = useState<QuestionBankItemRow[]>([])
  const [questionBankActiveJob, setQuestionBankActiveJob] = useState<{ id: string; status: string } | null>(null)
  const questionBankProgressPollingKey = useMemo(() => {
    const status = questionBankActiveJob?.status
    if (!programId || !questionBankActiveJob?.id || !status || !['QUEUED', 'RUNNING', 'PAUSED'].includes(status)) return ''
    return `${programId}:${questionBankActiveJob.id}:${status}`
  }, [programId, questionBankActiveJob?.id, questionBankActiveJob?.status])
  const [questionBankBusy, setQuestionBankBusy] = useState<string | null>(null)
  const [questionBankDocumentationMessage, setQuestionBankDocumentationMessage] = useState('')
  const [questionBankOpen, setQuestionBankOpen] = useState(false)
  const [unitQuestionsOpen, setUnitQuestionsOpen] = useState(false)
  const [unitReverifyBusy, setUnitReverifyBusy] = useState(false)
  const [unitReverifyExhausted, setUnitReverifyExhausted] = useState(false)
  const [unitReverifyLast, setUnitReverifyLast] = useState<{ skippedNoSource: number; skippedNoProvenance: number; skippedOcr: number; alreadyRechecked: number } | null>(null)
  const [unitQuestionsUnit, setUnitQuestionsUnit] = useState<CurriculumUnitReviewItem | null>(null)
  const [unitQuestions, setUnitQuestions] = useState<UnitQuestionReviewPayload | null>(null)
  const [unitQuestionsLoading, setUnitQuestionsLoading] = useState(false)
  const [unitQuestionsTab, setUnitQuestionsTab] = useState<'PENDING_REVIEW' | 'APPROVED' | 'REJECTED'>('PENDING_REVIEW')
  const [selectedUnitQuestionIds, setSelectedUnitQuestionIds] = useState<string[]>([])
  const [questionBankFilter, setQuestionBankFilter] = useState({ search: '', status: 'ALL', type: 'ALL', difficulty: 'ALL', grounding: 'ALL' })
  const [editingBankQuestion, setEditingBankQuestion] = useState<QuestionBankItemRow | null>(null)
  const [editingBankQuestionForm, setEditingBankQuestionForm] = useState({ type: 'MCQ', text: '', options: '', correctAnswer: '0', modelAnswer: '', sourceEvidence: '', difficulty: 'MEDIUM', distractorRationales: '' })
  const [examImportOpen, setExamImportOpen] = useState(false)
  const [examImportItems, setExamImportItems] = useState<ExamImportRow[]>([])
  const [selectedImportExamId, setSelectedImportExamId] = useState('')
  const [selectedImportQuestionIds, setSelectedImportQuestionIds] = useState<string[]>([])
  const [examImportApproveNow, setExamImportApproveNow] = useState(false)
  const [manualQuestionOpen, setManualQuestionOpen] = useState(false)
  const [manualQuestion, setManualQuestion] = useState({ type: 'MCQ', text: '', options: 'خيار أول\nخيار ثان\nخيار ثالث\nخيار رابع', correctAnswer: '0', modelAnswer: '', difficulty: 'MEDIUM', sourceEvidence: '', approveNow: false })
  const [importQuestionsOpen, setImportQuestionsOpen] = useState(false)
  const [importQuestionsText, setImportQuestionsText] = useState('')
  const [importApproveNow, setImportApproveNow] = useState(false)
  const [bankExamDialogOpen, setBankExamDialogOpen] = useState(false)
  const [bankExamUnits, setBankExamUnits] = useState<{ id: string; title: string; order: number }[]>([])
  const [bankExamForm, setBankExamForm] = useState({
    semester: '1', count: '30', unitId: '', easy: '25', medium: '50', advanced: '25', mcq: '50', tf: '20', short: '20', essay: '10',
  })
  const [studyGuides, setStudyGuides] = useState<StudyGuideRow[]>([])
  const [generatingGuideSemester, setGeneratingGuideSemester] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingBooks, setLoadingBooks] = useState(false)
  const [adding, setAdding] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestingAssignments, setSuggestingAssignments] = useState(false)
  const [assignmentSuggestionProgress, setAssignmentSuggestionProgress] = useState('')
  const [generating, setGenerating] = useState(false)
  const [stoppingExamId, setStoppingExamId] = useState<string | null>(null)
  const [examKickFailures, setExamKickFailures] = useState<Record<string, { count: number; blocked: boolean; message: string }>>({})
  const examKickFailuresRef = useRef<Record<string, { count: number; blocked: boolean; message: string }>>({})
  const [form, setForm] = useState({ title: '', titleEn: '', author: '', year: '', description: '', semester: '', link: '' })
  const [assignmentForm, setAssignmentForm] = useState({ id: '', unitId: '', sourceKnowledgeIds: null as string[] | null, title: '', description: '', semester: '1', type: 'REPORT', points: '10', weight: '0', dueDays: '', dueAt: '', rubric: '', status: 'PUBLISHED' })
  const [savingAssignment, setSavingAssignment] = useState(false)
  const [gradingSubmissionId, setGradingSubmissionId] = useState<string | null>(null)
  const [gradingStatusFilter, setGradingStatusFilter] = useState('PENDING')
  const [gradingSemesterFilter, setGradingSemesterFilter] = useState('ALL')
  const [gradingSearch, setGradingSearch] = useState('')
  const [gradingPage, setGradingPage] = useState(1)
  const [gradingPageSize, setGradingPageSize] = useState(25)
  const [gradingDialog, setGradingDialog] = useState<null | { mode: 'GRADE' | 'REVISION'; submission: AssignmentSubmissionRow; assignment: AssignmentRow; score: string; feedback: string }>(null)
  const [gradingAiDraft, setGradingAiDraft] = useState<any | null>(null)
  const [gradingAiAnalyzing, setGradingAiAnalyzing] = useState(false)
  const [confirmDialog, setConfirmDialog] = useState<null | { title: string; description: string; confirmLabel?: string; secondaryLabel?: string; danger?: boolean }>(null)
  const confirmResolveRef = useRef<((ok: boolean) => void) | null>(null)
  const choiceResolveRef = useRef<((value: 'primary' | 'secondary' | null) => void) | null>(null)
  const [cognitiveOverrideDialog, setCognitiveOverrideDialog] = useState<null | { title: string; message: string; details: string[]; reason: string }>(null)
  const cognitiveOverrideResolveRef = useRef<((reason: string | null) => void) | null>(null)
  const [rebuildingKnowledge, setRebuildingKnowledge] = useState(false)
  const [sanitizingKnowledge, setSanitizingKnowledge] = useState(false)
  const [knowledgeRepairProgress, setKnowledgeRepairProgress] = useState<string | null>(null)
  const [manualReviewOpen, setManualReviewOpen] = useState(false)
  const [manualReviewItems, setManualReviewItems] = useState<ManualReviewItem[]>([])
  const [manualReviewCursor, setManualReviewCursor] = useState<string | null>(null)
  const [manualReviewHasMore, setManualReviewHasMore] = useState(false)
  const [manualReviewLoading, setManualReviewLoading] = useState(false)
  const [manualReviewError, setManualReviewError] = useState<string | null>(null)
  const [manualReviewEditingId, setManualReviewEditingId] = useState<string | null>(null)
  const [manualReviewForm, setManualReviewForm] = useState({ title: '', summary: '', excerpt: '' })
  const [manualReviewSaving, setManualReviewSaving] = useState(false)
  const [manualReviewAiFillBusyId, setManualReviewAiFillBusyId] = useState<string | null>(null)
  const [manualReviewBulkAiBusy, setManualReviewBulkAiBusy] = useState(false)
  const [sourceRecoveryEvidence, setSourceRecoveryEvidence] = useState<Record<string, SourceRecoveryEvidence>>({})
  const [sourceRecoveryBusyId, setSourceRecoveryBusyId] = useState<string | null>(null)
  type ChunkRepairPreview = {
    chunkId: string
    pageStart: number
    pageEnd: number
    replacements: number
    changes: Array<{ before: string; after: string; context: string }>
    originalLength: number
    repairedLength: number
    stillBroken: boolean
    chunkText: string
    chunkUpdatedAt: string
  }
  const [chunkRepairPreview, setChunkRepairPreview] = useState<Record<string, ChunkRepairPreview>>({})
  const [chunkRepairManualText, setChunkRepairManualText] = useState<Record<string, string>>({})
  const [chunkRepairBusyId, setChunkRepairBusyId] = useState<string | null>(null)
  const knowledgeRepairProgramRef = useRef(programId)
  useEffect(() => { knowledgeRepairProgramRef.current = programId }, [programId])
  // Review results are program-scoped. Never show another program's items
  // or reuse its pagination cursor after the administrator switches programs.
  useEffect(() => {
    setManualReviewOpen(false)
    setManualReviewItems([])
    setManualReviewCursor(null)
    setManualReviewHasMore(false)
    setManualReviewEditingId(null)
    setManualReviewError(null)
    setSourceRecoveryEvidence({})
    setSourceRecoveryBusyId(null)
    setChunkRepairPreview({})
    setChunkRepairManualText({})
    setChunkRepairBusyId(null)
  }, [programId])
  const [rebuildingBookId, setRebuildingBookId] = useState<string | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [bookUploadProgress, setBookUploadProgress] = useState<number | null>(null)
  const [sourceLinks, setSourceLinks] = useState<Record<string, string>>({})
  const [sourceFiles, setSourceFiles] = useState<Record<string, File | null>>({})
  const [updatingSourceBookId, setUpdatingSourceBookId] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const examPollDelayRef = useRef(5_000)
  const examProgressSignatureRef = useRef('')
  const examPollingActiveRef = useRef(false)
  const latestProgramLoadRef = useRef('')
  const advanceRef = useRef(false)
  const [genSemester, setGenSemester] = useState('1')
  const [reviewingExam, setReviewingExam] = useState<{ id: string; title: string } | null>(null)

  const askAdminConfirm = useCallback((dialog: { title: string; description: string; confirmLabel?: string; danger?: boolean }) => {
    return new Promise<boolean>((resolve) => {
      confirmResolveRef.current = resolve
      setConfirmDialog(dialog)
    })
  }, [])

  const closeAdminConfirm = (ok: boolean) => {
    confirmResolveRef.current?.(ok)
    confirmResolveRef.current = null
    setConfirmDialog(null)
  }

  // Same promise pattern as askAdminConfirm, with a second action button:
  // 'primary' = the dark confirm button, 'secondary' = the outline second
  // button, null = cancelled (إلغاء, X or escape). Used only by the repair
  // button; every other askAdminConfirm call site is unaffected.
  const askAdminChoice = useCallback((dialog: { title: string; description: string; confirmLabel?: string; secondaryLabel?: string; danger?: boolean }) => {
    return new Promise<'primary' | 'secondary' | null>((resolve) => {
      choiceResolveRef.current = resolve
      setConfirmDialog(dialog)
    })
  }, [])

  const closeAdminChoice = (value: 'primary' | 'secondary' | null) => {
    choiceResolveRef.current?.(value)
    choiceResolveRef.current = null
    setConfirmDialog(null)
  }

  const askCognitiveOverride = useCallback((input: { title: string; message: string; details?: string[] }) => {
    return new Promise<string | null>((resolve) => {
      cognitiveOverrideResolveRef.current = resolve
      setCognitiveOverrideDialog({ title: input.title, message: input.message, details: input.details || [], reason: '' })
    })
  }, [])

  const closeCognitiveOverride = (reason: string | null) => {
    cognitiveOverrideResolveRef.current?.(reason)
    cognitiveOverrideResolveRef.current = null
    setCognitiveOverrideDialog(null)
  }

  useEffect(() => {
    api<{ programs: ProgramOption[] }>('/api/programs?summary=1&public=1')
      .then((d) => setPrograms(d.programs))
      .catch(() => {})
      .finally(() => setLoading(false))
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [])

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<any>).detail
      if (!detail?.programId) return
      const target = programs.find((p) => p.id === detail.programId)
      if (target?.category) setSelectedCategory(target.category)
      invalidateAssignmentGeneration()
      setSuggestingAssignments(false)
      setAssignmentSuggestions([])
      setAssignmentSuggestionProgress('')
      setProgramId(detail.programId)
      const section = String(detail.section || 'overview')
      setWorkspaceTab(section === 'add' ? 'books' : section)
      if (section === 'books' || detail.subSection) setBooksSubTab(String(detail.subSection || 'current'))
      if (section === 'knowledge') setBooksSubTab('current')
      window.setTimeout(() => document.getElementById('admin-books-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120)
    }
    window.addEventListener('aact-admin-books-target', handler as EventListener)
    return () => window.removeEventListener('aact-admin-books-target', handler as EventListener)
  }, [programs, invalidateAssignmentGeneration])

  const availableCategories = useMemo(() => {
    const set = new Set(programs.map((p) => p.category).filter(Boolean))
    return CAT_ORDER.filter((c) => set.has(c)).concat([...set].filter((c) => !CAT_ORDER.includes(c)))
  }, [programs])

  const filteredPrograms = useMemo(
    () => selectedCategory ? programs.filter((p) => p.category === selectedCategory) : [],
    [programs, selectedCategory]
  )

  const selectedProgram = useMemo(
    () => programs.find((p) => p.id === programId) || null,
    [programs, programId]
  )

  const filteredBooks = useMemo(() => books.filter((b) => {
    const q = bookSearch.trim().toLowerCase()
    if (q && !`${b.title || ''} ${b.titleEn || ''} ${b.author || ''}`.toLowerCase().includes(q)) return false
    if (bookSemesterFilter === '1' && b.semester !== 1) return false
    if (bookSemesterFilter === '2' && b.semester !== 2) return false
    if (bookSemesterFilter === 'NONE' && b.semester) return false
    if (bookSourceFilter === 'NEEDS_SOURCE' && !bookNeedsReadableSource(b)) return false
    return true
  }), [books, bookSearch, bookSemesterFilter, bookSourceFilter])
  // تبديل البرنامج ينهي اختيار الكتاب المفتوح في نفس رسمة التبديل — قبل أي تحميل وبغض النظر عن نتيجته:
  // لو فشل تحميل البرنامج الجديد وبقيت كتب القديم محمّلة (سلوك سابق في التحميل)، لا يجوز أن تظهر تفاصيلها تحت الجديد.
  const [expandedBookProgramId, setExpandedBookProgramId] = useState(programId)
  if (expandedBookProgramId !== programId) {
    setExpandedBookProgramId(programId)
    setExpandedBookId(null)
  }
  // إنهاء فعلي لاختيار الكتاب المفتوح إذا خرج من النتائج المعروضة (فلترة تستبعده، أو حُذف، أو تغيّر البرنامج) —
  // مسح الفلاتر بعدها لا يعيد إظهار تفاصيله تلقائياً لأن المعرف نفسه صُفّر، لا مجرد إخفاء الاشتقاق.
  if (expandedBookId && !loadingBooks && !filteredBooks.some((b) => b.id === expandedBookId)) {
    setExpandedBookId(null)
  }

  useEffect(() => {
    if (selectedProgram?.category && selectedCategory !== selectedProgram.category) {
      setSelectedCategory(selectedProgram.category)
    }
  }, [selectedProgram, selectedCategory])

  const displayKnowledgeItems = useMemo(() => {
    return knowledgeItems
      .filter((item) => showLegacyKnowledge || item.category !== 'LEGACY')
      .map((item) => {
        const title = cleanAcademicOutput(item.title, 220)
        const summary = cleanAcademicOutput(item.summary, 1600)
        const excerpt = item.excerpt ? cleanAcademicOutput(item.excerpt, 1200) : null
        const keywords = sanitizeAcademicList(item.keywords || [], [], 10, 60)
        return { ...item, title, summary, excerpt, keywords }
      })
      .filter((item) => item.kbVersion === 2 || (item.title && item.summary && !looksLikeBrokenGeneratedArabic(`${item.title}. ${item.summary}`) && (!item.excerpt || !looksLikeBrokenGeneratedArabic(item.excerpt))))
  }, [knowledgeItems, showLegacyKnowledge])

  const displayKnowledgeStats = useMemo(() => {
    const stats: KnowledgeStats = {}
    for (const item of displayKnowledgeItems) {
      const cur = stats[item.category] || { count: 0, avgImportance: 0 }
      cur.count += 1
      cur.avgImportance += item.importance || 0
      stats[item.category] = cur
    }
    Object.keys(stats).forEach((key) => {
      stats[key].avgImportance = Math.round(stats[key].avgImportance / Math.max(1, stats[key].count))
    })
    return stats
  }, [displayKnowledgeItems])

  const selectedImportExam = useMemo(
    () => examImportItems.find((exam) => exam.id === selectedImportExamId) || null,
    [examImportItems, selectedImportExamId]
  )

  const filteredQuestionBankItems = useMemo(() => {
    const search = questionBankFilter.search.trim().toLowerCase()
    return questionBankItems.filter((q) => {
      const statusOk = questionBankFilter.status === 'ALL' || q.status === questionBankFilter.status
      const typeOk = questionBankFilter.type === 'ALL' || q.type === questionBankFilter.type
      const difficultyOk = questionBankFilter.difficulty === 'ALL' || (q.difficulty || 'MEDIUM') === questionBankFilter.difficulty
      const groundingOk = questionBankFilter.grounding === 'ALL' || (questionBankFilter.grounding === 'GROUNDED' ? isSourceGroundedQuestion(q) : !isSourceGroundedQuestion(q))
      const searchOk = !search || `${q.text} ${q.modelAnswer || ''} ${q.sourceEvidence || ''}`.toLowerCase().includes(search)
      return statusOk && typeOk && difficultyOk && groundingOk && searchOk
    })
  }, [questionBankItems, questionBankFilter])

  const rootStudyGuides = useMemo(() => studyGuides.filter((guide) => !guide.unitId), [studyGuides])
  const displayStudyGuides = useMemo(() => rootStudyGuides.map((guide) => ({
    ...guide,
    title: cleanAcademicOutput(guide.title, 220),
    overview: cleanAcademicOutput(guide.overview, 5000),
    objectives: sanitizeAcademicList(guide.objectives, ['فهم محاور البرنامج وربطها بالتطبيق المهني'], 10, 220),
    keyTerms: sanitizeAcademicLabelList(guide.keyTerms, [], 14, 72),
    activities: sanitizeAcademicList(guide.activities, ['اقرأ المحاور المحددة واكتب ملخصاً تطبيقياً قصيراً.'], 8, 300),
    discussionQuestions: sanitizeAcademicList(guide.discussionQuestions, ['كيف يمكن توظيف هذا المحور في حالة مهنية؟'], 10, 320),
    sections: (guide.sections || []).map((section, i) => ({
      ...section,
      title: conciseAcademicLabel(section.title || `محور دراسي ${i + 1}`, `محور دراسي ${i + 1}`, 120),
      summary: cleanAcademicOutput(section.summary || 'محور منظم من الكتب المقررة.', 1600),
      outcomes: sanitizeAcademicList(section.outcomes || [], ['شرح المحور وربطه بالتطبيق المهني'], 5, 180),
      sourceTitles: sanitizeAcademicList(section.sourceTitles || [], ['بنك المعرفة'], 5, 160),
    })).filter((section) => section.title && section.summary),
  })), [rootStudyGuides])

  const hiddenKnowledgeItemsCount = Math.max(0, knowledgeItems.length - displayKnowledgeItems.length)
  // Admins must see every stored guide, including drafts needing review.
  // Quality warnings must not silently hide a persisted, published guide.
  const flaggedStudyGuidesCount = rootStudyGuides.filter((guide) =>
    looksLikeBrokenGeneratedArabic(`${cleanAcademicOutput(guide.title, 220)}. ${cleanAcademicOutput(guide.overview, 5000)}`)
  ).length

  const academicPlanPreview = useMemo(() => {
    if (!selectedProgram) return null
    return buildAcademicProgramProfile({
      titleAr: selectedProgram.titleAr,
      titleEn: selectedProgram.titleEn,
      category: selectedProgram.category,
      books: books.map((b) => ({ title: b.title, titleEn: b.titleEn, semester: b.semester })),
      exams: exams.map((e) => ({ title: e.title, semester: e.semester, status: e.status, questionCount: e.questionCount })),
      assignments: assignments.map((a) => ({ title: a.title, semester: a.semester, points: a.points, status: a.status })),
    })
  }, [selectedProgram, books, exams, assignments])

  const gradingQueue = useMemo(() => assignments.flatMap((assignment) => assignment.submissions.map((submission) => ({ assignment, submission }))), [assignments])
  const pendingGradingCount = gradingQueue.filter(({ submission }) => submission.status !== 'GRADED').length
  const gradedCount = gradingQueue.filter(({ submission }) => submission.status === 'GRADED').length
  const revisionCount = gradingQueue.filter(({ submission }) => submission.status === 'NEEDS_REVISION').length
  const filteredGradingQueue = useMemo(() => {
    const q = gradingSearch.trim().toLowerCase()
    return gradingQueue.filter(({ assignment, submission }) => {
      const statusOk = gradingStatusFilter === 'ALL'
        || (gradingStatusFilter === 'PENDING' && submission.status !== 'GRADED')
        || submission.status === gradingStatusFilter
      const semesterOk = gradingSemesterFilter === 'ALL' || String(assignment.semester) === gradingSemesterFilter
      const text = `${assignment.title} ${submission.studentName || ''} ${submission.studentEmail || ''} ${submission.answerText || ''}`.toLowerCase()
      return statusOk && semesterOk && (!q || text.includes(q))
    })
  }, [gradingQueue, gradingSearch, gradingSemesterFilter, gradingStatusFilter])
  const groupedGradingQueue = useMemo(() => {
    const groups = new Map<string, { studentId: string; name: string; email: string; entries: typeof filteredGradingQueue }>()
    for (const entry of filteredGradingQueue) {
      const { submission } = entry
      const key = submission.userId || `submission:${submission.id}`
      if (!groups.has(key)) groups.set(key, { studentId: key, name: submission.studentName || 'طالب', email: submission.studentEmail || '', entries: [] })
      groups.get(key)!.entries.push(entry)
    }
    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ar'))
  }, [filteredGradingQueue])
  const pagedGradingGroups = pageItems(groupedGradingQueue, gradingPage, gradingPageSize)
  const currentGradingPage = safePage(groupedGradingQueue.length, gradingPageSize, gradingPage)

  useEffect(() => { adminRosterRequestRef.current += 1; setAdminRoster(null); setAdminRosterPage(1); setAdminRosterCursors([null]); setAdminRosterLoading(false) }, [programId, adminRosterSemester])

  const loadAdminRoster = async (page: number, semester = adminRosterSemester) => {
    if (!programId) return
    const cursor = page === 1 ? null : adminRosterCursors[page - 1]
    if (page > 1 && !cursor) return
    const requestId = ++adminRosterRequestRef.current
    const selectedProgramId = programId
    const isCurrent = () => requestId === adminRosterRequestRef.current && adminRosterSelectionRef.current.programId === selectedProgramId && adminRosterSelectionRef.current.semester === semester
    setAdminRosterLoading(true)
    try {
      const data = await api<NonNullable<typeof adminRoster>>(`/api/supervisor/assignments?mode=roster&programId=${encodeURIComponent(programId)}&semester=${semester}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      if (!isCurrent()) return
      setAdminRoster(data)
      setAdminRosterPage(page)
      setAdminRosterCursors(previous => {
        const next = previous.slice(0, page)
        if (data.nextCursor) next[page] = data.nextCursor
        return next
      })
    } catch {
      if (!isCurrent()) return
      setAdminRoster(null)
      toast({ title: 'تعذر تحميل طلاب الفصل', variant: 'destructive' })
    } finally { if (isCurrent()) setAdminRosterLoading(false) }
  }

  const loadProgramData = useCallback(async (pid: string, silent = false) => {
    if (!pid) return
    const loadToken = `${pid}:${Date.now()}`
    latestProgramLoadRef.current = loadToken
    if (!silent) setLoadingBooks(true)
    try {
      const [b, e, a] = await Promise.all([
        api<{ books: BookRow[] }>(`/api/admin/books?programId=${pid}`),
        api<{ exams: ExamRow[] }>(`/api/admin/program-exams?programId=${pid}`),
        api<{ assignments: AssignmentRow[] }>(`/api/admin/assignments?programId=${pid}`),
      ])
      if (latestProgramLoadRef.current !== loadToken) return
      setBooks(b.books)
      setBookReadJobs({})
      setBookEnrichment({})
      setExams(e.exams)
      setAssignments(a.assignments)
      setKnowledgeItems([])
      setKnowledgeStats({})
      setV2CountsByBook({})
      setProgramReadiness(null)
      setCurriculumUnits([])
      setQuestionBankItems([])
      setQuestionBankStats(null)
      setQuestionBankProgress(null)
      setStudyGuides([])

      void api<{ items: KnowledgeItemRow[]; stats: KnowledgeStats; count: number; total: number; v2CountsByBook: Record<string, number> }>(`/api/admin/knowledge-bank?programId=${pid}`)
        .then((k) => {
          if (latestProgramLoadRef.current !== loadToken) return
          setKnowledgeItems(k.items || [])
          setKnowledgeTotalCount(k.total ?? k.count ?? 0)
          setShowAllKnowledge(false)
          setKnowledgeStats(k.stats || {})
          setV2CountsByBook(k.v2CountsByBook || {})
        })
        .catch(() => null)
      void api<{ item: ProgramReadinessSnapshot }>(`/api/admin/program-readiness?programId=${pid}`)
        .then((readiness) => {
          if (latestProgramLoadRef.current !== loadToken) return
          setProgramReadiness(readiness.item || null)
        })
        .catch(() => null)
      void api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${pid}`)
        .then((units) => {
          if (latestProgramLoadRef.current !== loadToken) return
          setCurriculumUnits(units.units || [])
        })
        .catch(() => null)
      void api<{ items: QuestionBankItemRow[]; stats: QuestionBankStats; progress?: AiGenerationProgressRow; jobs?: QuestionBankJobRow[] }>(`/api/admin/question-bank?programId=${pid}`)
        .then((qb) => {
          if (latestProgramLoadRef.current !== loadToken) return
          setQuestionBankItems(qb.items || [])
          setQuestionBankStats(qb.stats || null)
          const job = Array.isArray(qb.jobs) ? qb.jobs.find((item) => ['QUEUED', 'RUNNING', 'PAUSED'].includes(item.status)) || qb.jobs[0] : null
          setQuestionBankProgress(mergeQuestionBankProgress(qb.progress || null, job))
        })
        .catch(() => null)
      void api<{ guides: StudyGuideRow[] }>(`/api/admin/study-guides?programId=${pid}`)
        .then((g) => {
          if (latestProgramLoadRef.current !== loadToken) return
          setStudyGuides(g.guides || [])
        })
        .catch(() => null)
    } catch (err: any) {
      if (!silent) toast({ title: 'خطأ', description: err.message, variant: 'destructive' })
    } finally {
      if (!silent) setLoadingBooks(false)
    }
  }, [toast])

  useEffect(() => {
    examKickFailuresRef.current = examKickFailures
  }, [examKickFailures])

  const hasActiveExamGenerationJob = useMemo(() => {
    const activeStatuses = new Set(['GENERATING', 'RUNNING', 'QUEUED', 'PENDING'])
    return exams.some((e) => activeStatuses.has(e.status))
  }, [exams])

  const loadExamProgress = useCallback(async (pid: string) => {
    const progress = await api<{ active?: boolean; exams: Partial<ExamRow>[] }>(`/api/admin/program-exams/progress?programId=${pid}`)
    setExams((prev) => prev.map((exam) => {
      const next = progress.exams.find((item) => item.id === exam.id)
      return next ? { ...exam, ...next } : exam
    }))
    return progress
  }, [])

  // استطلاع خفيف أثناء وجود job فعلاً؛ كان سابقاً في هذا الملف يستدعي loadProgramData كل 5 ثوانٍ فيعيد طلب حزم الإدارة الثقيلة.
  useEffect(() => {
    const hasActiveJob = hasActiveExamGenerationJob

    const clearPollTimer = () => {
      if (pollRef.current) clearTimeout(pollRef.current)
      pollRef.current = null
    }
    const stopPolling = () => {
      clearPollTimer()
      examPollingActiveRef.current = false
      examPollDelayRef.current = 5_000
      examProgressSignatureRef.current = ''
    }

    if (!programId || !hasActiveJob) {
      stopPolling()
      return stopPolling
    }

    examPollingActiveRef.current = true
    let cancelled = false

    const tick = async () => {
      if (cancelled || !programId || document.visibilityState === 'hidden') return
      try {
        const progress = await loadExamProgress(programId)
        const signature = JSON.stringify((progress.exams || []).map((exam) => [exam.id, exam.status, exam.questionCount, exam.pendingReview, exam.rejectedCount]))
        const changed = signature !== examProgressSignatureRef.current
        examProgressSignatureRef.current = signature
        examPollDelayRef.current = changed ? 5_000 : Math.min(30_000, examPollDelayRef.current + 5_000)
        if (!progress.active) {
          stopPolling()
          await loadProgramData(programId, true)
          return
        }
      } catch (err) {
        console.error('program exam progress polling failed:', err)
        examPollDelayRef.current = Math.min(30_000, examPollDelayRef.current + 5_000)
      }
      if (!cancelled) pollRef.current = setTimeout(tick, examPollDelayRef.current)
    }

    if (document.visibilityState !== 'hidden') pollRef.current = setTimeout(tick, examPollDelayRef.current)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') clearPollTimer()
      else if (!pollRef.current && examPollingActiveRef.current) pollRef.current = setTimeout(tick, 5_000)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      stopPolling()
    }
  }, [hasActiveExamGenerationJob, programId, loadExamProgress, loadProgramData])

  // تحريك التوليد تلقائياً دفعة بعد دفعة طالما الإدارة فاتحة الصفحة.
  // هذا يلغي الاعتماد على خلفية Vercel التي كانت تسبب بقاء الامتحان على 20 سؤالاً فقط.
  useEffect(() => {
    if (!programId || advanceRef.current || stoppingExamId || document.visibilityState === 'hidden') return
    const generatingExam = exams.find((e) => e.status === 'GENERATING' && !examKickFailuresRef.current[e.id]?.blocked)
    if (!generatingExam) return

    const timer = setTimeout(async () => {
      if (advanceRef.current) return
      advanceRef.current = true
      try {
        const d = await api<{ ok?: boolean; error?: string; status?: string; questionCount?: number; inserted?: number; done?: boolean }>('/api/admin/program-exams/generate', {
          method: 'POST',
          body: JSON.stringify({ examId: generatingExam.id, action: 'kick' }),
        })
        if (d.ok === false) throw new Error(d.error || 'تعذر استكمال توليد الامتحان')
        setExamKickFailures((prev) => {
          if (!prev[generatingExam.id]) return prev
          const next = { ...prev }
          delete next[generatingExam.id]
          return next
        })
        if (d.done || d.status === 'REVIEW') {
          await loadProgramData(programId, true)
          toast({ title: 'اكتمل توليد الامتحان', description: `تم إنشاء ${d.questionCount || generatingExam.questionCount} سؤالاً وتحويلها إلى مراجعة الإدارة` })
        } else {
          await loadExamProgress(programId)
        }
      } catch (err: any) {
        await loadExamProgress(programId).catch(() => null)
        const message = err?.message || 'تعذر استكمال توليد الامتحان تلقائياً'
        setExamKickFailures((prev) => {
          const current = prev[generatingExam.id]?.count || 0
          const count = current + 1
          return { ...prev, [generatingExam.id]: { count, blocked: count >= 5, message } }
        })
        // لا نزعج الإدارة بتوست كل عدة ثوانٍ؛ تظهر التفاصيل داخل بطاقة الامتحان.
        console.error('auto exam generation step failed:', err)
      } finally {
        advanceRef.current = false
      }
    // يجب أن يكون أقل من فترة الاستطلاع 5 ثوانٍ؛ وإلا كان الاستطلاع يلغي المؤقت قبل تنفيذ دفعة جديدة فيتوقف الامتحان عند 40 سؤالاً.
    }, generatingExam.questionCount === 0 ? 1200 : 2200)

    return () => clearTimeout(timer)
  }, [exams, programId, stoppingExamId, loadProgramData, loadExamProgress, toast])

  const addBook = async (payload?: Partial<Suggestion>) => {
    if (!programId) return
    const title = payload?.title ?? form.title
    if (!title.trim()) {
      toast({ title: 'تنبيه', description: 'اكتب اسم الكتاب أولاً', variant: 'destructive' })
      return
    }
    const selectedFile = !payload ? file : null
    if (selectedFile && selectedFile.size > MAX_BOOK_FILE_SIZE) {
      toast({ title: 'حجم الملف كبير', description: 'الحد الحالي لملف الكتاب 10 ميجابايت.', variant: 'destructive' })
      return
    }
    const shouldChunkUpload = !!selectedFile && selectedFile.size > DIRECT_BOOK_UPLOAD_LIMIT
    setAdding(true)
    setBookUploadProgress(shouldChunkUpload ? 1 : null)
    try {
      const fd = new FormData()
      fd.append('programId', programId)
      fd.append('title', title)
      fd.append('titleEn', payload?.titleEn ?? form.titleEn)
      fd.append('author', payload?.author ?? form.author)
      fd.append('year', payload?.year ?? form.year)
      fd.append('description', payload?.reason ?? form.description)
      fd.append('semester', payload ? String(payload.semester || '') : form.semester)
      fd.append('link', payload ? payload.link || '' : form.link)
      fd.append('levelPolicy', payload?.levelPolicy || '')
      fd.append('readingDepth', payload?.readingDepth || '')
      fd.append('assessmentOrientation', payload?.assessmentOrientation || '')
      fd.append('source', payload ? 'AI' : 'ADMIN')
      if (selectedFile && !shouldChunkUpload) fd.append('file', selectedFile)
      const d = await api<{ book: BookRow; textExtracted: boolean; linkReadStatus?: string; linkNote?: string | null; knowledgeItemsInserted?: number }>('/api/admin/books', { method: 'POST', body: fd })

      let finalBook: BookRow = d.book
      let finalStatus = d.linkReadStatus
      if (selectedFile && shouldChunkUpload) {
        finalBook = await uploadBookFileInChunks(d.book.id, selectedFile, setBookUploadProgress)
        finalStatus = finalBook.linkReadStatus || 'FILE_UPLOADED'
      }

      setBooks((prev) => [...prev, { ...finalBook, hasFile: !!finalBook.fileName, source: finalBook.source || 'ADMIN' }])
      if (!payload) {
        setForm({ title: '', titleEn: '', author: '', year: '', description: '', semester: '', link: '' })
        setFile(null)
        if (fileRef.current) fileRef.current.value = ''
      }
      await loadProgramData(programId, true)
      toast({
        title: 'تمت إضافة الكتاب',
        description: payload && !payload.link
          ? 'أُضيف الكتاب المقترح كمرجع مقرر دون رابط قراءة مباشر. لن يدخل بنك المعرفة أو الامتحانات حتى ترفع ملفه أو تضيف رابط PDF/TXT/HTML مفتوح.'
          : finalStatus === 'SEARCH_LINK_ONLY'
          ? 'أُضيف الرابط كفهرس/بحث فقط. لكي يقرأه المشرف والامتحانات فعلياً ارفع ملف الكتاب أو ضع رابط PDF/نص مباشر.'
          : finalStatus === 'FILE_UPLOADED'
          ? 'تم حفظ ملف الكتاب. اضغط بناء/تحديث بنك المعرفة ليبدأ التحليل والاستخراج.'
          : d.knowledgeItemsInserted && (finalStatus === 'FILE_EXTRACTED' || finalStatus === 'TEXT_EXTRACTED')
            ? `تمت قراءة الكتاب وبناء ${d.knowledgeItemsInserted} عنصر معرفة للامتحانات والمشرف الذكي`
            : d.textExtracted
              ? 'تمت قراءة محتوى الملف/الرابط — ويمكنك تحديث بنك المعرفة عند الحاجة'
              : d.linkNote || 'أُضيف إلى الكتب المقررة للتخصص',
      })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setAdding(false)
      setBookUploadProgress(null)
    }
  }

  const updateBookSource = async (book: BookRow) => {
    const link = (sourceLinks[book.id] || '').trim()
    const selectedFile = sourceFiles[book.id]
    if (!link && !selectedFile) {
      toast({ title: 'مصدر القراءة مطلوب', description: 'ارفع ملف الكتاب أو أدخل رابط PDF/TXT/HTML رسمي مفتوح.', variant: 'destructive' })
      return
    }
    if (selectedFile && selectedFile.size > MAX_BOOK_FILE_SIZE) {
      toast({ title: 'حجم الملف كبير', description: 'الحد الحالي لملف الكتاب 10 ميجابايت.', variant: 'destructive' })
      return
    }
    const shouldChunkUpload = !!selectedFile && selectedFile.size > DIRECT_BOOK_UPLOAD_LIMIT
    setUpdatingSourceBookId(book.id)
    setBookUploadProgress(shouldChunkUpload ? 1 : null)
    try {
      let d: { book: BookRow; textExtracted: boolean; linkReadStatus?: string; linkNote?: string | null; knowledgeItemsInserted?: number } = {
        book,
        textExtracted: false,
        linkReadStatus: book.linkReadStatus || 'NOT_ATTEMPTED',
        linkNote: book.linkReadNote || null,
        knowledgeItemsInserted: 0,
      }

      if (link || (selectedFile && !shouldChunkUpload)) {
        const fd = new FormData()
        fd.append('bookId', book.id)
        if (link) fd.append('link', link)
        if (selectedFile && !shouldChunkUpload) fd.append('file', selectedFile)
        d = await api<{ book: BookRow; textExtracted: boolean; linkReadStatus?: string; linkNote?: string | null; knowledgeItemsInserted?: number }>('/api/admin/books', { method: 'PATCH', body: fd })
      }

      if (selectedFile && shouldChunkUpload) {
        const uploadedBook = await uploadBookFileInChunks(book.id, selectedFile, setBookUploadProgress)
        d = { ...d, book: { ...d.book, ...uploadedBook }, linkReadStatus: uploadedBook.linkReadStatus || 'FILE_UPLOADED', linkNote: uploadedBook.linkReadNote || d.linkNote }
      }

      setBooks((prev) => prev.map((b) => b.id === book.id ? { ...b, ...d.book, hasFile: !!d.book.fileName } : b))
      setSourceLinks((prev) => ({ ...prev, [book.id]: '' }))
      setSourceFiles((prev) => ({ ...prev, [book.id]: null }))
      await loadProgramData(programId, true)
      toast({
        title: d.linkReadStatus === 'FILE_UPLOADED' ? 'تم حفظ ملف الكتاب' : d.textExtracted ? 'تمت قراءة الكتاب وتحديث بنك المعرفة' : 'تم تحديث مصدر الكتاب',
        description: d.knowledgeItemsInserted
          ? `استخرج النظام النص وبنى ${d.knowledgeItemsInserted} عنصر معرفة جديداً.`
          : d.linkReadStatus === 'FILE_UPLOADED'
            ? 'تم حفظ الملف. اضغط بناء/تحديث بنك المعرفة ليتم التحليل والاستخراج دون تعطيل الرفع.'
            : d.linkReadStatus === 'SEARCH_LINK_ONLY'
              ? 'الرابط المضاف ما زال رابط معاينة/فهرس، ولن يستخدمه بنك المعرفة حتى ترفع ملفاً أو رابطاً مباشراً.'
              : d.linkNote || 'تم حفظ المصدر، ويمكنك مراجعة حالة القراءة داخل بطاقة الكتاب.',
      })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setUpdatingSourceBookId(null)
      setBookUploadProgress(null)
    }
  }

  const deleteBook = async (id: string) => {
    if (!(await askAdminConfirm({ title: 'حذف كتاب مقرر', description: 'سيتم حذف هذا الكتاب من الكتب المقررة وإزالة عناصر المعرفة المرتبطة به من واجهة البرنامج.', confirmLabel: 'حذف الكتاب', danger: true }))) return
    try {
      await api(`/api/admin/books?bookId=${id}`, { method: 'DELETE' })
      setBooks((prev) => prev.filter((b) => b.id !== id))
      setKnowledgeItems((prev) => prev.filter((k) => k.bookId !== id))
      if (programId) await loadProgramData(programId, true)
      toast({ title: 'تم الحذف' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    }
  }

  const rebuildKnowledge = async () => {
    if (!programId) return
    setRebuildingKnowledge(true)
    try {
      const d = await api<{ count: number; items: KnowledgeItemRow[]; stats: KnowledgeStats; result?: { results?: { bookId: string; state: 'READING' | 'ENRICHING' | 'COMPLETED' | 'PAUSED'; retryAt?: string | null }[] } }>('/api/admin/knowledge-bank', {
        method: 'POST',
        body: JSON.stringify({ programId, action: 'rebuild' }),
      })
      setKnowledgeItems(d.items || [])
      setKnowledgeStats(d.stats || {})
      const states = d.result?.results || []
      setProgramKnowledgeV2States(Object.fromEntries(states.map((item) => [item.bookId, { state: item.state, retryAt: item.retryAt }])))
      toast({ title: 'تمت جدولة/استكمال بنك المعرفة v2', description: `الكتب: ${states.length} · مكتمل ${states.filter((item) => item.state === 'COMPLETED').length} · قيد العمل ${states.filter((item) => item.state !== 'COMPLETED').length}` })
    } catch (e: any) {
      toast({ title: 'تعذر بناء بنك المعرفة', description: e.message, variant: 'destructive' })
    } finally {
      setRebuildingKnowledge(false)
    }
  }

  const sanitizeKnowledge = async () => {
    if (!programId || sanitizingKnowledge) return
    const targetProgramId = programId
    setSanitizingKnowledge(true)
    setKnowledgeRepairProgress('جارٍ تصحيح أخطاء OCR بالقواعد فقط؛ لا يُحذف إلا الفارغ فعلياً…')
    try {
      const rules = await api<{ count: number; items: KnowledgeItemRow[]; stats: KnowledgeStats; deleted?: number; updated?: number; needsReview?: number }>('/api/admin/knowledge-bank', {
        method: 'POST',
        body: JSON.stringify({ programId: targetProgramId, action: 'sanitize' }),
      })
      if (knowledgeRepairProgramRef.current === targetProgramId) {
        setKnowledgeItems(rules.items || [])
        setKnowledgeStats(rules.stats || {})
      }
      toast({ title: 'انتهى التصحيح بالقواعد', description: `صُحّح ${rules.updated || 0} عنصر، وحُذف ${rules.deleted || 0} فارغ بالكامل فقط. بقي ${rules.needsReview || 0} عنصر للمراجعة دون تعديل جزئي.` })
    } catch (e: any) {
      toast({ title: 'تعذر التصحيح بالقواعد', description: e.message || 'حاول مجدداً؛ لم تُحذف العناصر المشوّهة.', variant: 'destructive' })
    } finally {
      setKnowledgeRepairProgress(null)
      setSanitizingKnowledge(false)
    }
  }

  const loadManualReview = async (cursor?: string | null) => {
    if (!programId || manualReviewLoading) return
    const targetProgramId = programId
    setManualReviewLoading(true)
    setManualReviewError(null)
    try {
      const res = await api<{ items: ManualReviewItem[]; nextCursor: string | null; hasMore: boolean }>(`/api/admin/knowledge-bank?programId=${targetProgramId}&review=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      if (knowledgeRepairProgramRef.current !== targetProgramId) return
      setManualReviewItems((prev) => (cursor ? [...prev, ...(res.items || [])] : res.items || []))
      setManualReviewCursor(res.nextCursor || null)
      setManualReviewHasMore(!!res.hasMore)
    } catch (e: any) {
      setManualReviewError(e.message || 'تعذر تحميل قائمة المراجعة')
    } finally {
      setManualReviewLoading(false)
    }
  }

  const inspectSourceCandidates = async (item: ManualReviewItem) => {
    if (!programId || sourceRecoveryBusyId) return
    const selectedProgramId = programId
    setSourceRecoveryBusyId(item.id)
    try {
      const evidence = await api<SourceRecoveryEvidence>(
        `/api/admin/knowledge-bank?programId=${encodeURIComponent(selectedProgramId)}&sourceCandidates=1&itemId=${encodeURIComponent(item.id)}`)
      if (knowledgeRepairProgramRef.current !== selectedProgramId) return
      setSourceRecoveryEvidence((previous) => ({ ...previous, [item.id]: evidence }))
    } catch (error: any) {
      if (knowledgeRepairProgramRef.current === selectedProgramId) {
        toast({ title: 'تعذر البحث عن المصدر الأصلي', description: error.message || 'لم يتغير عنصر المعرفة.', variant: 'destructive' })
      }
    } finally {
      setSourceRecoveryBusyId(null)
    }
  }

  const restoreOriginalSource = async (item: ManualReviewItem, match: SourceRecoveryEvidence['candidates'][number]) => {
    const evidence = sourceRecoveryEvidence[item.id]
    if (!programId || sourceRecoveryBusyId || match.matchLevel !== 'FULL_EXCERPT' ||
        evidence?.candidates.filter((candidate) => candidate.matchLevel === 'FULL_EXCERPT').length !== 1) return
    const ok = await askAdminConfirm({
      title: 'تأكيد استعادة المصدر الأصلي',
      description: `المقتطف محفوظ حرفيًا في مقطع وحيد من الكتاب المرتبط بالعنصر. سيتم ربط العنصر نفسه بالمقطع ونطاق صفحاته ${match.pageStart}–${match.pageEnd}، دون تغيير النص أو المعرّف أو أي دليل دراسة. هل تعتمد هذا المصدر؟`,
      confirmLabel: 'اعتماد المصدر الموثق',
    })
    if (!ok) return
    const selectedProgramId = programId
    setSourceRecoveryBusyId(item.id)
    try {
      const result = await api<{ id: string; chunkId: string; pageStart: number; pageEnd: number; updatedAt: string | null }>('/api/admin/knowledge-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'restore-source', programId: selectedProgramId, id: item.id, chunkId: match.chunkId,
          confirmSource: true, expectedUpdatedAt: item.updatedAt,
        }),
      })
      if (knowledgeRepairProgramRef.current !== selectedProgramId) return
      setManualReviewItems((previous) => previous.map((row) => row.id === item.id
        ? { ...row, sourceValid: true, sourceTextPreview: match.sourceTextPreview, pageStart: result.pageStart,
          pageEnd: result.pageEnd, updatedAt: result.updatedAt || row.updatedAt, reason: 'TEXT_UNRESOLVED' as const }
        : row))
      toast({ title: 'تم استعادة ربط المصدر', description: 'حُفظ المقطع ونطاق صفحاته على العنصر الأصلي؛ المحتوى والأدلة لم تتغير.' })
    } catch (error: any) {
      if (knowledgeRepairProgramRef.current === selectedProgramId) {
        toast({ title: 'تعذر اعتماد المصدر', description: error.message || 'لم يتغير عنصر المعرفة.', variant: 'destructive' })
      }
    } finally {
      setSourceRecoveryBusyId(null)
    }
  }

  const saveManualReview = async (item: ManualReviewItem) => {
    if (!programId || manualReviewSaving) return
    const targetProgramId = programId
    setManualReviewSaving(true)
    try {
      await api('/api/admin/knowledge-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          programId: targetProgramId, id: item.id,
          title: manualReviewForm.title, summary: manualReviewForm.summary, excerpt: manualReviewForm.excerpt,
          expectedUpdatedAt: item.updatedAt,
        }),
      })
      if (knowledgeRepairProgramRef.current !== targetProgramId) return
      setManualReviewItems((prev) => prev.filter((row) => row.id !== item.id))
      setManualReviewEditingId(null)
      toast({ title: 'تم اعتماد التصحيح اليدوي', description: 'حُفظ النص المصحح على نفس العنصر دون تغيير مرجعه.' })
    } catch (e: any) {
      toast({ title: 'تعذر حفظ المراجعة اليدوية', description: e.message || 'حاول مجدداً؛ لم يُحفظ أي تعديل جزئي.', variant: 'destructive' })
    } finally {
      setManualReviewSaving(false)
    }
  }

  // Server reason codes for the per-item AI fill, in the admin's words.
  const aiFillReasonText: Record<string, string> = {
    AI_UNAVAILABLE: 'لم يُضبط مزوّد تصحيح المعرفة في لوحة النظام؛ اختر المزوّد والنموذج ثم أعد المحاولة.',
    AI_CALL_FAILED: 'تعذّر الوصول إلى نموذج الذكاء؛ لم يتغيّر العنصر. أعد المحاولة لاحقاً.',
    INVALID_JSON: 'أعاد الذكاء إجابة غير صالحة؛ لم يتغيّر العنصر.',
    FIELD_LENGTH: 'أعاد الذكاء حقلاً أقصر أو أطول من المسموح؛ لم يتغيّر العنصر.',
    FIELD_BROKEN: 'ما زالت إجابة الذكاء مشوّهة؛ لم يتغيّر العنصر.',
    EXCERPT_NOT_VERBATIM: 'لم يثبت الذكاء المقتطف حرفياً من نص المقطع؛ لم يتغيّر العنصر. صحّحه يدويًا.',
    SOURCE_GARBLED: 'نص المقطع نفسه مشوّه؛ أصلح كلمات المقطع أولًا ثم كلّف الذكاء.',
    SOURCE_UNLOCATABLE: 'تعذّر تحديد موضع العنصر في نص المقطع؛ لم يتغيّر العنصر.',
    SOURCE_TOO_SHORT: 'نص المقطع أقصر من أن يُبنى عليه تصحيح؛ لم يتغيّر العنصر.',
    SOURCE_MISSING: 'مصدر العنصر أو صفحات الكتاب مفقودة؛ يلزم استعادة المصدر قبل التكليف بالذكاء.',
    SOURCE_UNVERIFIED: 'الكتاب أو المقطع أو نطاق الصفحات غير قابل للتحقق؛ لم يتغيّر العنصر.',
    SAVE_CONFLICT: 'تغيّر العنصر بالتزامن؛ لم يُحفظ. أعد المحاولة.',
  }

  // Per-item "تكليف الذكاء": ONE AI call drafts the three fields from the
  // item's own chunk text. It only FILLS the form — nothing is saved
  // until the admin reviews the draft and presses «اعتماد التصحيح».
  const aiFillManualReview = async (item: ManualReviewItem) => {
    if (!programId || manualReviewAiFillBusyId || !item.sourceValid) return
    const targetProgramId = programId
    setManualReviewAiFillBusyId(item.id)
    try {
      const result = await api<{ ok: boolean; fields?: { title: string; summary: string; excerpt: string }; reason?: string }>('/api/admin/knowledge-bank', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'ai-fill-review', programId: targetProgramId, id: item.id, expectedUpdatedAt: item.updatedAt }),
      })
      if (knowledgeRepairProgramRef.current !== targetProgramId) return
      if (result.ok && result.fields) {
        setManualReviewForm({ title: result.fields.title, summary: result.fields.summary, excerpt: result.fields.excerpt })
        toast({ title: 'عبّأ الذكاء الحقول الثلاثة', description: 'راجع العنوان والشرح والمقتطف ثم اضغط «اعتماد التصحيح». لم يُحفظ أي تعديل بعد.' })
      } else {
        toast({ title: 'تعذّر تكليف الذكاء بهذا العنصر', description: aiFillReasonText[result.reason || ''] || 'لم يتغيّر العنصر.', variant: 'destructive' })
      }
    } catch (e: any) {
      if (knowledgeRepairProgramRef.current === targetProgramId) {
        toast({ title: 'تعذّر تكليف الذكاء بهذا العنصر', description: e.message || 'لم يتغيّر العنصر.', variant: 'destructive' })
        if (String(e.message || '').includes('تغيّر')) await loadManualReview(null)
      }
    } finally { setManualReviewAiFillBusyId(null) }
  }

  // "تكليف الذكاء للكل": scoped to the manual-review queue ONLY — it
  // fills + saves review items in place (one AI call each, same
  // calls-per-run budget), never the whole knowledge bank. It does NOT
  // enqueue the background smart-repair job («بدء التصحيح الذكي» stays
  // its own button). Each press runs one budgeted batch server-side,
  // then stops; items the AI cannot prove stay in the queue. The list
  // reloads so saved items disappear.
  const aiFillAllManualReview = async () => {
    if (!programId || manualReviewBulkAiBusy) return
    const targetProgramId = programId
    setManualReviewBulkAiBusy(true)
    try {
      const result = await api<{ ok: boolean; reason?: string; saved: number; stillReview: number; scanned: number; reasons: Record<string, number>; hasMore: boolean }>('/api/admin/knowledge-bank', {
        method: 'POST',
        body: JSON.stringify({ programId: targetProgramId, action: 'ai-fill-review-all' }),
      })
      if (knowledgeRepairProgramRef.current !== targetProgramId) return
      if (!result.ok) {
        toast({ title: 'تعذّر تكليف الذكاء لقائمة المراجعة', description: aiFillReasonText[result.reason || ''] || 'لم يتغيّر أي عنصر.', variant: 'destructive' })
        return
      }
      const topReason = Object.entries(result.reasons || {}).sort((a, b) => b[1] - a[1])[0]
      toast({
        title: 'تمت تعبئة عناصر المراجعة بالذكاء',
        description: `حُفظ ${result.saved} عنصر من قائمة المراجعة اليدوية بعد إثباتها حرفياً، وبقي ${result.stillReview} عنصر بحاجة للمراجعة.${topReason ? ` أكثر سبب للبقاء: ${aiFillReasonText[topReason[0]] || topReason[0]} (${topReason[1]})` : ''}${result.hasMore ? ' كرّر الزر للدفعة التالية.' : ''}`,
      })
      await loadManualReview(null)
    } catch (e: any) {
      if (knowledgeRepairProgramRef.current === targetProgramId) {
        toast({ title: 'تعذّر تكليف الذكاء لقائمة المراجعة', description: e.message || 'لم يتغيّر أي عنصر.', variant: 'destructive' })
      }
    } finally { setManualReviewBulkAiBusy(false) }
  }

  const previewChunkRepair = async (item: ManualReviewItem) => {
    if (!programId || chunkRepairBusyId || !item.sourceValid) return
    const selectedProgramId = programId
    setChunkRepairBusyId(item.id)
    try {
      const preview = await api<ChunkRepairPreview>(`/api/admin/knowledge-bank?programId=${encodeURIComponent(selectedProgramId)}&chunkRepairPreview=1&itemId=${encodeURIComponent(item.id)}`)
      if (knowledgeRepairProgramRef.current !== selectedProgramId) return
      setChunkRepairPreview((prev) => ({ ...prev, [item.id]: preview }))
      setChunkRepairManualText((prev) => ({ ...prev, [item.id]: preview.chunkText }))
      if (preview.replacements === 0) {
        toast({ title: 'لا توجد كلمات مشوّهة بالقواعد', description: 'القواعد لم تجد كلمة مشوّهة في هذا المقطع؛ عدّل النص يدويًا إن بقي فيه تشوه.' })
      }
    } catch (e: any) {
      if (knowledgeRepairProgramRef.current === selectedProgramId) {
        toast({ title: 'تعذر فحص كلمات المقطع', description: e.message || 'لم يتغير أي نص.', variant: 'destructive' })
      }
    } finally {
      setChunkRepairBusyId(null)
    }
  }

  const confirmChunkRepair = async (item: ManualReviewItem) => {
    const preview = chunkRepairPreview[item.id]
    if (!programId || chunkRepairBusyId || !preview || preview.replacements === 0) return
    const ok = await askAdminConfirm({
      title: 'اعتماد إصلاح كلمات المقطع',
      description: `ستُصلح القواعد ${preview.replacements} كلمة مشوّهة في نص المقطع (صفحات ${preview.pageStart}–${preview.pageEnd})، دون تغيير الكتاب أو الصفحات أو مراجع العناصر. بعدها انسخ المقطع الصحيح في حقل المقتطف واحفظ مراجعتك.`,
      confirmLabel: 'اعتماد إصلاح القواعد',
    })
    if (!ok) return
    const selectedProgramId = programId
    setChunkRepairBusyId(item.id)
    try {
      const result = await api<{ ok: boolean; replacements: number; chunkUpdatedAt: string | null }>('/api/admin/knowledge-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'repair-chunk', programId: selectedProgramId, id: item.id,
          expectedUpdatedAt: preview.chunkUpdatedAt,
        }),
      })
      if (knowledgeRepairProgramRef.current !== selectedProgramId) return
      setChunkRepairPreview((prev) => { const next = { ...prev }; delete next[item.id]; return next })
      setChunkRepairManualText((prev) => { const next = { ...prev }; delete next[item.id]; return next })
      toast({ title: 'تم إصلاح كلمات المقطع', description: `صُحّحت ${result.replacements} كلمة؛ أُعيد تحميل قائمة المراجعة، انسخ المقطع الصحيح في حقل المقتطف ثم احفظ مراجعتك.` })
      await loadManualReview(null)
    } catch (e: any) {
      if (knowledgeRepairProgramRef.current === selectedProgramId) {
        toast({ title: 'تعذر إصلاح كلمات المقطع', description: e.message || 'لم يتغير أي نص.', variant: 'destructive' })
      }
    } finally {
      setChunkRepairBusyId(null)
    }
  }

  const saveChunkManualEdit = async (item: ManualReviewItem) => {
    const preview = chunkRepairPreview[item.id]
    const text = chunkRepairManualText[item.id] || ''
    if (!programId || chunkRepairBusyId || !preview) return
    const selectedProgramId = programId
    setChunkRepairBusyId(item.id)
    try {
      await api('/api/admin/knowledge-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          action: 'edit-chunk', programId: selectedProgramId, id: item.id,
          text, expectedUpdatedAt: preview.chunkUpdatedAt,
        }),
      })
      if (knowledgeRepairProgramRef.current !== selectedProgramId) return
      setChunkRepairPreview((prev) => { const next = { ...prev }; delete next[item.id]; return next })
      setChunkRepairManualText((prev) => { const next = { ...prev }; delete next[item.id]; return next })
      toast({ title: 'تم حفظ نص المقطع المعدّل', description: 'أُعيد تحميل قائمة المراجعة، انسخ المقطع الصحيح في حقل المقتطف ثم احفظ مراجعتك.' })
      await loadManualReview(null)
    } catch (e: any) {
      if (knowledgeRepairProgramRef.current === selectedProgramId) {
        toast({ title: 'تعذر حفظ تعديل المقطع', description: e.message || 'لم يتغير أي نص.', variant: 'destructive' })
      }
    } finally {
      setChunkRepairBusyId(null)
    }
  }

  const refreshCurriculumUnits = useCallback(async (pid = programId) => {
    if (!pid) return
    const res = await api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${pid}`)
    if (Array.isArray(res.units)) setCurriculumUnits(res.units)
  }, [programId])

  const activeQuestionBankJobIdsKey = useMemo(() => curriculumUnits
    .map((unit) => unit.questionBankJob)
    .filter((job): job is NonNullable<CurriculumUnitReviewItem['questionBankJob']> => Boolean(job && ['QUEUED', 'RUNNING', 'PAUSED'].includes(job.status)))
    .map((job) => job.id)
    .sort()
    .join(','), [curriculumUnits])

  useEffect(() => {
    if (workspaceTab !== 'units' || !programId || !activeQuestionBankJobIdsKey) return
    const pollJobs = async () => {
      if (document.visibilityState !== 'visible') return
      const res = await api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${programId}`)
      if (Array.isArray(res.units)) setCurriculumUnits(res.units)
    }
    const timer = setInterval(() => { void pollJobs().catch(() => null) }, 10_000)
    return () => clearInterval(timer)
  }, [workspaceTab, programId, activeQuestionBankJobIdsKey])

  const loadDamagedUnits = useCallback(async (pid: string) => {
    setDamagedLoading(true)
    setDamagedError('')
    try {
      const res = await api<{ damagedUnits: DamagedUnitRow[] }>(`/api/admin/program-units?programId=${pid}&damaged=true`)
      setDamagedUnits(Array.isArray(res.damagedUnits) ? res.damagedUnits : [])
    } catch (e: any) {
      setDamagedError(String(e?.message || e))
    } finally {
      setDamagedLoading(false)
    }
  }, [])

  useEffect(() => {
    if (workspaceTab !== 'units' || !programId) return
    void loadDamagedUnits(programId)
  }, [workspaceTab, programId, loadDamagedUnits])

  // Damaged-unit regeneration (Part 3): regenerate ONE unit into a draft
  // preview — the published content is never overwritten here. Approve and
  // reject only decide the preview; approve applies content fields only.
  const regenerateDamagedUnit = async (unitId: string) => {
    if (!programId) return
    if (!(await askAdminConfirm({ title: 'إعادة توليد الوحدة المتضررة', description: 'سيُعاد توليد محتوى هذه الوحدة فقط من مصادرها السليمة، وتُحفظ النتيجة كمسودة معاينة دون المساس بالمحتوى المنشور.', confirmLabel: 'إعادة التوليد' }))) return
    setUnitBusyId(unitId)
    try {
      const res = await api<{ ok?: boolean; error?: string; deferred?: boolean; repairJobId?: string; repairStatus?: string; intentId?: string; message?: string; draft?: UnitRegenerationDraftView; gaps?: DamagedUnitRow['gaps'] }>(`/api/admin/program-units/${unitId}/regenerate`, { method: 'POST', body: JSON.stringify({}) })
      if (res.deferred) {
        await loadDamagedUnits(programId)
        toast({ title: 'جارٍ إصلاح مصادر الكتاب', description: 'سيستكمل التوليد تلقائياً دون الحاجة لضغطة جديدة — تابع حالة الإصلاح من صفحة الكتاب.' })
        return
      }
      if (res.error === 'UNIT_SOURCE_REQUIRES_REPAIR') {
        toast({ title: 'لا توجد مصادر سليمة كافية', description: 'أصلح مصادر الكتاب أولاً — لن يُخترع محتوى من دون مصدر سليم.', variant: 'destructive' })
        return
      }
      await loadDamagedUnits(programId)
      toast({ title: 'تمت إعادة التوليد كمسودة معاينة', description: res.gaps?.partial ? `تولّد المحتوى من المصادر السليمة — مقاطع متخطاة: ${res.gaps.skippedChunkCount} · عناصر متخطاة: ${res.gaps.skippedKnowledgeCount}. راجع المعاينة قبل الاعتماد.` : 'تولّد المحتوى من كل المصادر. راجع المعاينة قبل الاعتماد.' })
    } catch (e: any) {
      toast({ title: 'تعذرت إعادة توليد الوحدة', description: String(e?.message || e), variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const approveDamagedUnitRegeneration = async (unitId: string) => {
    if (!programId) return
    if (!(await askAdminConfirm({ title: 'اعتماد معاينة إعادة التوليد', description: 'سيُستبدل محتوى الوحدة المنشور (الملخص والأهداف والمحاور) بالمعاينة فقط. يبقى معرّف الوحدة وترتيبها وروابطها وسجلات الطلاب ودرجاتهم ومحاولاتهم وواجباتهم كما هي.', confirmLabel: 'اعتماد المعاينة' }))) return
    setUnitBusyId(unitId)
    try {
      await api(`/api/admin/program-units/${unitId}/regenerate/approve`, { method: 'POST', body: JSON.stringify({}) })
      await loadDamagedUnits(programId)
      await refreshCurriculumUnits(programId)
      toast({ title: 'تم اعتماد المعاينة', description: 'استُبدل محتوى الوحدة بالمحتوى المُعاد توليده؛ بقيت هوية الوحدة وسجلات الطلاب كما هي.' })
    } catch (e: any) {
      toast({ title: 'تعذر اعتماد المعاينة', description: String(e?.message || e), variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const rejectDamagedUnitRegeneration = async (unitId: string) => {
    if (!programId) return
    if (!(await askAdminConfirm({ title: 'رفض معاينة إعادة التوليد', description: 'سيُرفض المحتوى المُعاد توليده ويبقى المحتوى المنشور كما هو دون أي تغيير.', confirmLabel: 'رفض المعاينة', danger: true }))) return
    setUnitBusyId(unitId)
    try {
      await api(`/api/admin/program-units/${unitId}/regenerate/reject`, { method: 'POST', body: JSON.stringify({}) })
      await loadDamagedUnits(programId)
      toast({ title: 'تم رفض المعاينة', description: 'بقي المحتوى المنشور كما هو.' })
    } catch (e: any) {
      toast({ title: 'تعذر رفض المعاينة', description: String(e?.message || e), variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  // Cancel a pending auto-resume intent (PR #212): the unit will NOT
  // regenerate automatically after the book repair. No draft or published
  // content is touched; retry is just regenerate again.
  const cancelDamagedUnitRegeneration = async (unitId: string) => {
    if (!programId) return
    if (!(await askAdminConfirm({ title: 'إلغاء الاستكمال التلقائي', description: 'سيُلغى الاستكمال التلقائي لإعادة توليد هذه الوحدة بعد إصلاح الكتاب. لن تُحذف أي مسودة ولن يُمس المحتوى المنشور، ويمكنك إعادة التوليد يدوياً متى شئت.', confirmLabel: 'إلغاء الاستكمال', danger: true }))) return
    setUnitBusyId(unitId)
    try {
      await api(`/api/admin/program-units/${unitId}/regenerate`, { method: 'POST', body: JSON.stringify({ action: 'CANCEL' }) })
      await loadDamagedUnits(programId)
      toast({ title: 'تم إلغاء الاستكمال التلقائي', description: 'لن تُستكمل إعادة توليد هذه الوحدة تلقائياً بعد الإصلاح.' })
    } catch (e: any) {
      toast({ title: 'تعذر إلغاء الاستكمال التلقائي', description: String(e?.message || e), variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const generateCurriculumUnits = async () => {
    if (!programId) return
    setUnitBusyId('__generate_units__')
    try {
      const run = (legacyConfirmed = false) => api<{ count: number; mode: string; warnings?: string[]; summary?: { created: number; updatedDrafts: number; skippedApproved: number; skippedDrafts: number; skippedIntro: number } }>('/api/admin/program-units/suggest', {
        method: 'POST',
        body: JSON.stringify({ programId, regenerateDrafts: unitRegenerateDrafts, legacyConfirmed, append: legacyConfirmed }),
      })
      let result: Awaited<ReturnType<typeof run>> | null = null
      try {
        result = await run(false)
      } catch (error: any) {
        if (String(error?.data?.code || '').includes('LEGACY_UNIT_GENERATION_CONFIRMATION_REQUIRED')) {
          const skipped = Array.isArray(error?.data?.skippedBooks) ? error.data.skippedBooks.map((book: any) => book?.reason).filter(Boolean).join('\n') : String(error?.message || '')
          const ok = await askAdminConfirm({ title: 'تأكيد التوليد القديم للوحدات', description: `${skipped || 'لا يوجد أي كتاب له فهرس معتمد.'}\n\nسيُستخدم التوليد القديم من نص الكتاب وبنك المعرفة.`, confirmLabel: 'استخدم التوليد القديم' })
          if (!ok) return
          result = await run(true)
        } else {
          throw error
        }
      }
      if (!result) return
      await refreshCurriculumUnits(programId)
      await refreshProgramReadiness()
      if (result.warnings?.length) toast({ title: 'تم تخطي بعض الكتب', description: result.warnings.join(' | ') })
      const summary = result.summary ? `جديد: ${result.summary.created} · محدّث: ${result.summary.updatedDrafts} · معتمد محفوظ: ${result.summary.skippedApproved}` : `${result.count || 0} وحدة`
      toast({ title: 'تم توليد الوحدات', description: summary })
    } catch (error: any) {
      toast({ title: 'تعذر توليد الوحدات', description: String(error?.message || error), variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const patchCurriculumUnit = async (unit: CurriculumUnitReviewItem, data: Partial<CurriculumUnitReviewItem>) => {
    if (!programId) return
    setUnitBusyId(unit.id)
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>('/api/admin/program-units', {
        method: 'PATCH',
        body: JSON.stringify({ programId, unitId: unit.id, ...data }),
      })
      setCurriculumUnits(res.units || [])
      await refreshProgramReadiness()
    } catch (e: any) {
      toast({ title: 'تعذر تعديل الوحدة', description: e.message, variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const addCurriculumUnit = async () => {
    if (!programId) return
    setUnitBusyId('new')
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>('/api/admin/program-units', {
        method: 'POST',
        body: JSON.stringify({
          programId,
          semester: 1,
          status: 'DRAFT',
          title: 'وحدة جديدة قابلة للمراجعة',
          summary: 'أضف ملخص الوحدة هنا.',
          objectives: ['هدف تعلم قابل للقياس'],
          content: [{ heading: 'محتوى الوحدة', body: 'أضف محاور ومحتوى الوحدة هنا.' }],
        }),
      })
      setCurriculumUnits(res.units || [])
      await refreshProgramReadiness()
    } catch (e: any) {
      toast({ title: 'تعذر إضافة الوحدة', description: e.message, variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const deleteCurriculumUnit = async (unitId: string) => {
    if (!programId || !(await askAdminConfirm({ title: 'حذف وحدة من المنهج', description: 'سيتم حذف هذه الوحدة من خطة المنهج لهذا التخصص. يمكن إعادة توليد الوحدات لاحقاً من الكتب.', confirmLabel: 'حذف الوحدة', danger: true }))) return
    setUnitBusyId(unitId)
    try {
      const res = await api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${programId}&unitId=${unitId}`, { method: 'DELETE' })
      setCurriculumUnits(res.units || [])
      await refreshProgramReadiness()
    } catch (e: any) {
      if (String(e?.message || '').includes('الحذف الإجباري')) {
        const force = await askAdminConfirm({ title: 'تأكيد حذف إجباري للوحدة', description: `${e.message}\n\nهذا قد يحذف بيانات مرتبطة بالوحدة. اكتب التأكيد الإداري بالضغط على الزر فقط إذا كنت تقصد ذلك.`, confirmLabel: 'حذف إجباري', danger: true })
        if (force) {
          const res = await api<{ units: CurriculumUnitReviewItem[] }>(`/api/admin/program-units?programId=${programId}&unitId=${unitId}&force=true`, { method: 'DELETE' })
          setCurriculumUnits(res.units || [])
          await refreshProgramReadiness()
          toast({ title: 'تم الحذف الإجباري للوحدة' })
          return
        }
      }
      toast({ title: 'تعذر حذف الوحدة', description: e.message, variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const generateOutlineUnitContent = async (unit: CurriculumUnitReviewItem, regenerate = false) => {
    if (!programId) return
    if (unit.status === 'APPROVED') {
      toast({ title: 'الوحدة معتمدة', description: 'لا يتم تعديل وحدة APPROVED عند إعادة التوليد.' })
      return
    }
    if (regenerate && !(await askAdminConfirm({ title: 'إعادة توليد محتوى الوحدة ودليلها', description: `سيتم استبدال محتوى ودليل مسودة «${unit.title}» من نطاق الفهرس فقط.`, confirmLabel: 'إعادة التوليد' }))) return
    setUnitBusyId(unit.id)
    try {
      await api(`/api/admin/program-units/${unit.id}/generate`, { method: 'POST', body: JSON.stringify({ regenerate }) })
      await refreshCurriculumUnits(programId)
      const guides = await api<{ guides: StudyGuideRow[] }>(`/api/admin/study-guides?programId=${programId}`).catch(() => ({ guides: [] }))
      setStudyGuides(guides.guides || [])
      toast({ title: regenerate ? 'تمت إعادة توليد محتوى الوحدة' : 'تم توليد محتوى الوحدة', description: 'تم توليد المحتوى ودليل الدراسة كمراجعة DRAFT من مصادر الوحدة فقط.' })
    } catch (e: any) {
      const message = String(e?.message || e)
      toast({ title: message.includes('PAUSED') ? 'توقف التوليد مؤقتاً' : 'تعذر توليد محتوى الوحدة', description: message, variant: 'destructive' })
      await refreshCurriculumUnits(programId).catch(() => null)
    } finally {
      setUnitBusyId(null)
    }
  }

  const generateUnitExam = async (unit: CurriculumUnitReviewItem, countOverride?: number) => {
    if (!programId) return
    const requestedCount = Math.max(3, Math.min(20, Math.floor(Number(countOverride || 10))))
    const partialDraft = Boolean(countOverride && requestedCount < 10)
    const hasExam = Boolean(unit.exam?.id)
    const attemptsCount = unit.exam?.attemptsCount || 0
    if (attemptsCount > 0) {
      toast({ title: 'لا يمكن إعادة التوليد', description: 'هذا الاختبار لديه محاولات طلابية محفوظة. أنشئ وحدة/اختباراً جديداً بدلاً من مسح سجل الطلاب.', variant: 'destructive' })
      return
    }
    const confirmed = await askAdminConfirm({
      title: hasExam ? 'إعادة توليد اختبار الوحدة' : 'توليد اختبار الوحدة',
      description: hasExam
        ? `سيتم استبدال أسئلة اختبار «${unit.title}» الحالية (${unit.exam?.questionsCount || 0} سؤال).`
        : partialDraft
          ? `سيتم إنشاء مسودة اختبار وحدة «${unit.title}» من ${requestedCount} أسئلة جاهزة حالياً، ويمكنك استكمال التوليد لاحقاً.`
          : `سيتم إنشاء اختبار وحدة «${unit.title}» من بنك الأسئلة الموثق الخاص بهذه الوحدة.`,
      confirmLabel: hasExam ? 'إعادة التوليد' : 'توليد الاختبار',
      danger: hasExam,
    })
    if (!confirmed) return
    setUnitBusyId(unit.id)
    try {
      const runGenerate = (overrideReason?: string) => api<{ ok?: boolean; status?: string; error?: string; message?: string; reviewRequired?: boolean; jobId?: string; saved?: number; requested?: number; currentQuestions?: number; approvedQuestions?: number; pendingReviewQuestions?: number; requiredQuestions?: number }>('/api/admin/unit-exams/generate', {
        method: 'POST',
        body: JSON.stringify({ programId, unitId: unit.id, count: requestedCount, replace: true, ...(overrideReason ? { overrideCognitivePolicy: true, overrideReason } : {}) }),
      })
      let result: Awaited<ReturnType<typeof runGenerate>>
      try {
        result = await runGenerate()
      } catch (e: any) {
        const code = e?.code || e?.data?.code
        if (e?.status === 409 && code === 'COGNITIVE_DISTRIBUTION_FAILED') {
          const reason = await askCognitiveOverride({ title: 'تجاوز توزيع المهارات المعرفية', message: e.message || 'توزيع المستويات المعرفية غير مناسب للنشر.', details: Array.isArray(e?.data?.details) ? e.data.details : [] })
          if (!reason || reason.trim().length < 8) throw new Error('يجب كتابة سبب واضح لا يقل عن 8 أحرف لتجاوز توزيع المهارات المعرفية.')
          result = await runGenerate(reason.trim())
        } else {
          throw e
        }
      }
      if (result?.ok === false && result.jobId) {
        setCurriculumUnits((prev) => prev.map((item) => item.id === unit.id ? {
          ...item,
          questionBankJob: {
            id: result.jobId!,
            status: result.status || 'QUEUED',
            requested: Number(result.requested || result.requiredQuestions || 10),
            saved: Number(result.saved || 0),
            approvedQuestions: Number(result.approvedQuestions || 0),
            pendingReviewQuestions: Number(result.pendingReviewQuestions || 0),
            currentQuestions: Number(result.currentQuestions || 0),
            lastError: result.error || null,
          },
        } : item))
      }
      await refreshCurriculumUnits(programId)
      await refreshProgramReadiness()
      if (result?.ok === false) {
        toast({ title: result.status === 'PAUSED' ? 'توقف توليد بنك الأسئلة مؤقتاً' : 'بنك الأسئلة قيد التوليد', description: result.error || result.message || 'تم تشغيل وظيفة بنك الأسئلة للوحدة. أعد المحاولة بعد اكتمالها.' })
      } else {
        toast({ title: hasExam ? 'تمت إعادة توليد اختبار الوحدة' : 'تم توليد اختبار الوحدة', description: result.message || (result.reviewRequired ? 'حُفظ الاختبار كمسودة ولن يظهر للطلاب حتى اعتماد الأسئلة.' : 'سيظهر الاختبار للطالب داخل صفحة الوحدة.') })
      }
    } catch (e: any) {
      toast({ title: 'تعذر توليد اختبار الوحدة', description: e.message, variant: 'destructive' })
    } finally {
      setUnitBusyId(null)
    }
  }

  const loadUnitQuestions = async (unitId: string) => {
    setUnitQuestionsLoading(true)
    try {
      const res = await api<UnitQuestionReviewPayload>(`/api/admin/units/${unitId}/questions`)
      setUnitQuestions(res)
      return res
    } catch (e: any) {
      toast({ title: 'تعذر تحميل أسئلة الوحدة', description: e.message, variant: 'destructive' })
      return null
    } finally {
      setUnitQuestionsLoading(false)
    }
  }

  const reverifyUnitQuestions = async () => {
    if (!unitQuestionsUnit || unitReverifyBusy) return
    setUnitReverifyBusy(true)
    try {
      const res = await api<{ ok?: boolean; error?: string; stamped?: number; rejected?: number; pending?: number; skipped?: number; skippedNoSource?: number; skippedNoProvenance?: number; skippedOcr?: number; alreadyRechecked?: number; remaining?: number; verifiableRemaining?: number }>(`/api/admin/units/${unitQuestionsUnit.id}/questions/reverify-grounding`, { method: 'POST' })
      const breakdown = { skippedNoSource: res.skippedNoSource || 0, skippedNoProvenance: res.skippedNoProvenance || 0, skippedOcr: res.skippedOcr || 0, alreadyRechecked: res.alreadyRechecked || 0 }
      toast({ title: `تم ختم ${res.stamped || 0} سؤال من أسئلة الوحدة المعتمدة`, description: `مرفوض: ${res.rejected || 0} · معلق: ${res.pending || 0} · متخطى: ${res.skipped || 0} (بلا مصدر: ${breakdown.skippedNoSource} · بلا مولّد: ${breakdown.skippedNoProvenance} · OCR: ${breakdown.skippedOcr} · سبق رفضه: ${breakdown.alreadyRechecked}) · باقي قابل للتحقق: ${res.verifiableRemaining ?? res.remaining ?? 0}` })
      setUnitReverifyLast(breakdown)
      if ((res.verifiableRemaining ?? res.remaining ?? 0) === 0) setUnitReverifyExhausted(true)
      await loadUnitQuestions(unitQuestionsUnit.id)
      if (programId) await refreshCurriculumUnits(programId)
    } catch (e: any) {
      toast({ title: 'تعذر إعادة التحقق', description: e.message, variant: 'destructive' })
    } finally {
      setUnitReverifyBusy(false)
    }
  }

  const openUnitQuestionReview = async (unit: CurriculumUnitReviewItem) => {
    setUnitReverifyExhausted(false)
    setUnitReverifyLast(null)
    setUnitQuestionsUnit(unit)
    setUnitQuestionsTab('PENDING_REVIEW')
    setSelectedUnitQuestionIds([])
    setUnitQuestionsOpen(true)
    await loadUnitQuestions(unit.id)
  }

  const patchUnitQuestion = async (questionId: string, status: 'APPROVED' | 'REJECTED', rejectedReason?: string) => {
    setQuestionBankBusy(questionId)
    try {
      const send = (overrideReason?: string) => api('/api/admin/question-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          id: questionId,
          status,
          rejectedReason,
          ...(overrideReason ? { overrideDistractorRationale: true, overrideReason } : {}),
        }),
      })
      try {
        await send()
      } catch (e: any) {
        const code = e?.code || e?.data?.code
        if (status === 'APPROVED' && e?.status === 409 && code === 'DISTRACTOR_RATIONALE_CONTRADICTION') {
          const reason = await askCognitiveOverride({
            title: 'اعتماد سؤال بتعليل — تناقض تبرير المشتتات',
            message: e.message || 'يوجد تناقض بين تبرير الخيارات الخاطئة والإجابة الصحيحة.',
            details: Array.isArray(e?.data?.details) ? e.data.details : [],
          })
          if (!reason || reason.trim().length < 8) throw new Error('يجب كتابة تعليل واضح لا يقل عن 8 أحرف لاعتماد السؤال.')
          await send(reason.trim())
        } else {
          throw e
        }
      }
      if (unitQuestionsUnit) await loadUnitQuestions(unitQuestionsUnit.id)
      if (programId) await refreshCurriculumUnits(programId)
    } catch (e: any) {
      toast({ title: 'تعذر تحديث السؤال', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const approveSelectedUnitQuestions = async () => {
    if (!selectedUnitQuestionIds.length) return
    if (!(await askAdminConfirm({ title: 'اعتماد الأسئلة المحددة', description: `سيتم اعتماد ${selectedUnitQuestionIds.length} سؤال من أسئلة الوحدة.`, confirmLabel: 'اعتماد الكل' }))) return
    setQuestionBankBusy('unit-approve-selected')
    try {
      await Promise.all(selectedUnitQuestionIds.map((id) => api('/api/admin/question-bank', { method: 'PATCH', body: JSON.stringify({ id, status: 'APPROVED' }) })))
      setSelectedUnitQuestionIds([])
      if (unitQuestionsUnit) await loadUnitQuestions(unitQuestionsUnit.id)
      if (programId) await refreshCurriculumUnits(programId)
      toast({ title: 'تم اعتماد الأسئلة المحددة' })
    } catch (e: any) {
      toast({ title: 'تعذر اعتماد الأسئلة', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const runUnitQuestionPanelAction = async (countOverride?: number) => {
    if (!unitQuestionsUnit || !unitQuestions) return
    await generateUnitExam(unitQuestionsUnit, countOverride)
    await loadUnitQuestions(unitQuestionsUnit.id)
  }

  const refreshQuestionBank = useCallback(async (pid = programId) => {
    if (!pid) return
    const res = await api<{ items?: QuestionBankItemRow[]; stats?: QuestionBankStats; progress?: AiGenerationProgressRow; jobs?: QuestionBankJobRow[] }>(`/api/admin/question-bank?programId=${pid}`)
    if (Array.isArray(res.items)) setQuestionBankItems(res.items)
    if (res.stats) setQuestionBankStats(res.stats)
    const job = Array.isArray(res.jobs) ? res.jobs.find((item) => ['QUEUED', 'RUNNING', 'PAUSED'].includes(item.status)) || res.jobs[0] : null
    if ('progress' in res) setQuestionBankProgress(mergeQuestionBankProgress(res.progress || null, job))
    if (Array.isArray(res.jobs)) {
      setQuestionBankActiveJob(job ? { id: job.id, status: job.status } : null)
      if (!res.progress && job) setQuestionBankProgress(questionBankProgressFromJob(job))
    }
  }, [programId])

  useEffect(() => {
    if (workspaceTab !== 'exams' || !programId || !questionBankProgressPollingKey) return
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      void refreshQuestionBank(programId).catch(() => null)
    }, 10_000)
    return () => clearInterval(timer)
  }, [workspaceTab, programId, questionBankProgressPollingKey, refreshQuestionBank])

  const refreshProgramReadiness = async () => {
    if (!programId) return
    setReadinessLoading(true)
    try {
      const res = await api<{ item: ProgramReadinessSnapshot }>(`/api/admin/program-readiness?programId=${programId}`)
      setProgramReadiness(res.item || null)
    } catch (e: any) {
      toast({ title: 'تعذر تحديث جاهزية البرنامج', description: e.message, variant: 'destructive' })
    } finally {
      setReadinessLoading(false)
    }
  }

  const generateQuestionsForBank = async (mode: 'new' | 'resume' = 'new') => {
    if (!programId) return
    setQuestionBankBusy('generate')
    try {
      const res = await api<{ items: QuestionBankItemRow[]; stats: QuestionBankStats; progress?: AiGenerationProgressRow; job?: QuestionBankJobRow; message?: string }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({ programId, count: 60, resume: mode === 'resume', startNew: mode === 'new' }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setQuestionBankProgress(res.progress || questionBankProgressFromJob(res.job))
      if (res.job) setQuestionBankActiveJob({ id: res.job.id, status: res.job.status })
      await refreshCurriculumUnits(programId)
      toast({ title: 'تم توليد أسئلة للبنك', description: res.message || 'تمت إضافة أسئلة بانتظار المراجعة من بنك المعرفة.' })
    } catch (e: any) {
      toast({ title: 'تعذر توليد أسئلة للبنك', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const runQuestionBankDocumentationBackfill = async () => {
    if (!programId) return
    setQuestionBankBusy('documentation')
    setQuestionBankDocumentationMessage('المتبقي: ...')
    try {
      let previousRemaining: number | null = null
      let stagnant = 0
      for (let attempt = 0; attempt < 40; attempt++) {
        const res = await api<{ filled: number; remaining: number; locked?: boolean; done?: boolean }>('/api/admin/question-bank/documentation-backfill', { method: 'POST', body: JSON.stringify({ programId }) })
        if (res.locked) throw new Error('استكمال توثيق البنك قيد التشغيل حالياً')
        if (previousRemaining !== null && res.remaining >= previousRemaining) stagnant += 1
        else stagnant = 0
        previousRemaining = res.remaining
        setQuestionBankDocumentationMessage(res.remaining <= 0 || res.done ? 'اكتمل التوثيق' : `المتبقي: ${res.remaining}`)
        if (res.remaining <= 0 || res.done || stagnant >= 2) break
        await wait(2000)
      }
      await refreshQuestionBank(programId)
    } catch (e: any) {
      setQuestionBankDocumentationMessage(e.message || 'تعذر استكمال توثيق البنك')
      toast({ title: 'تعذر استكمال توثيق البنك', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const markLegacyQuestionGroundingForReview = async () => {
    if (!programId) return
    setQuestionBankBusy('legacy-review')
    try {
      const res = await api<{ items: QuestionBankItemRow[]; stats: QuestionBankStats; marked: number }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({ programId, source: 'REVIEW_LEGACY_GROUNDING' }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      toast({ title: 'تم تعليم الأسئلة القديمة للمراجعة', description: `تم تعليم ${res.marked || 0} سؤال دون حذفها.` })
    } catch (e: any) {
      toast({ title: 'تعذر تعليم الأسئلة القديمة', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const addManualQuestionToBank = async () => {
    if (!programId) return
    setQuestionBankBusy('manual')
    try {
      const res = await api<{ items: QuestionBankItemRow[]; stats: QuestionBankStats }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({
          programId,
          source: 'MANUAL',
          approveNow: manualQuestion.approveNow,
          question: {
            type: manualQuestion.type,
            text: manualQuestion.text,
            options: manualQuestion.options.split('\n').map((x) => x.trim()).filter(Boolean),
            correctAnswer: manualQuestion.correctAnswer,
            modelAnswer: manualQuestion.modelAnswer,
            difficulty: manualQuestion.difficulty,
            sourceEvidence: manualQuestion.sourceEvidence,
          },
        }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setManualQuestionOpen(false)
      setManualQuestion((prev) => ({ ...prev, text: '', modelAnswer: '', sourceEvidence: '' }))
      toast({ title: 'تم حفظ السؤال في بنك الأسئلة' })
    } catch (e: any) {
      toast({ title: 'تعذر حفظ السؤال', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const importQuestionsToBank = async () => {
    if (!programId) return
    setQuestionBankBusy('import')
    try {
      const res = await api<{ items: QuestionBankItemRow[]; stats: QuestionBankStats }>('/api/admin/question-bank', {
        method: 'POST',
        body: JSON.stringify({ programId, source: 'IMPORT', text: importQuestionsText, approveNow: importApproveNow }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setImportQuestionsOpen(false)
      setImportQuestionsText('')
      toast({ title: 'تم استيراد الأسئلة إلى البنك' })
    } catch (e: any) {
      toast({ title: 'تعذر استيراد الأسئلة', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const openExamImport = async () => {
    if (!programId) return
    setExamImportOpen(true)
    setQuestionBankBusy('exam-load')
    try {
      const res = await api<{ exams: ExamImportRow[] }>(`/api/admin/question-bank/from-exam?programId=${programId}`)
      setExamImportItems(res.exams || [])
      const first = (res.exams || []).find((exam) => exam.questions?.length)
      setSelectedImportExamId(first?.id || '')
      setSelectedImportQuestionIds(first?.questions?.map((q) => q.id) || [])
    } catch (e: any) {
      toast({ title: 'تعذر تحميل أسئلة الاختبارات', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const copyExamQuestionsToBank = async () => {
    if (!programId || !selectedImportExamId || selectedImportQuestionIds.length === 0) return
    setQuestionBankBusy('exam-copy')
    try {
      const res = await api<{ items: QuestionBankItemRow[]; stats: QuestionBankStats }>('/api/admin/question-bank/from-exam', {
        method: 'POST',
        body: JSON.stringify({ programId, examId: selectedImportExamId, questionIds: selectedImportQuestionIds, approveNow: examImportApproveNow }),
      })
      setQuestionBankItems(res.items || [])
      setQuestionBankStats(res.stats || null)
      setExamImportOpen(false)
      toast({ title: 'تم نسخ أسئلة الاختبار إلى بنك الأسئلة' })
    } catch (e: any) {
      toast({ title: 'تعذر نسخ الأسئلة', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const updateQuestionBankStatus = async (id: string, status: QuestionBankItemRow['status']) => {
    setQuestionBankBusy(id)
    try {
      const send = (overrideReason?: string) => api<{ item: QuestionBankItemRow }>('/api/admin/question-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          id,
          status,
          ...(overrideReason ? { overrideDistractorRationale: true, overrideReason } : {}),
        }),
      })
      let res: { item: QuestionBankItemRow }
      try {
        res = await send()
      } catch (e: any) {
        const code = e?.code || e?.data?.code
        if (status === 'APPROVED' && e?.status === 409 && code === 'DISTRACTOR_RATIONALE_CONTRADICTION') {
          const reason = await askCognitiveOverride({
            title: 'اعتماد سؤال بتعليل — تناقض تبرير المشتتات',
            message: e.message || 'يوجد تناقض بين تبرير الخيارات الخاطئة والإجابة الصحيحة.',
            details: Array.isArray(e?.data?.details) ? e.data.details : [],
          })
          if (!reason || reason.trim().length < 8) throw new Error('يجب كتابة تعليل واضح لا يقل عن 8 أحرف لاعتماد السؤال.')
          res = await send(reason.trim())
        } else {
          throw e
        }
      }
      setQuestionBankItems((prev) => prev.map((q) => q.id === id ? res.item : q))
      if (programId) await refreshQuestionBank(programId)
    } catch (e: any) {
      toast({ title: 'تعذر تحديث حالة السؤال', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const openEditBankQuestion = async (q: QuestionBankItemRow) => {
    setQuestionBankBusy(q.id)
    try {
      const detail = await api<{ item: QuestionBankItemRow }>(`/api/admin/question-bank/${q.id}`)
      const fullQuestion = detail.item || q
      let options: string[] = []
      try { options = fullQuestion.options ? JSON.parse(fullQuestion.options) : [] } catch (error) { console.warn('Failed to parse question bank options before editing.', error) }
      setEditingBankQuestion(fullQuestion)
      setEditingBankQuestionForm({
        type: fullQuestion.type || 'MCQ',
        text: fullQuestion.text || '',
        options: options.join('\n'),
        correctAnswer: fullQuestion.correctAnswer || '',
        modelAnswer: fullQuestion.modelAnswer || '',
        sourceEvidence: fullQuestion.sourceEvidence || '',
        difficulty: fullQuestion.difficulty || 'MEDIUM',
        distractorRationales: normalizeDistractorRationaleEntries(fullQuestion.distractorRationales).map((entry) => entry.reason).join('\n'),
      })
    } catch (e: any) {
      toast({ title: 'تعذر تحميل تفاصيل السؤال', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const saveEditedBankQuestion = async () => {
    if (!editingBankQuestion) return
    setQuestionBankBusy(editingBankQuestion.id)
    try {
      const res = await api<{ item: QuestionBankItemRow }>('/api/admin/question-bank', {
        method: 'PATCH',
        body: JSON.stringify({
          id: editingBankQuestion.id,
          type: editingBankQuestionForm.type,
          text: editingBankQuestionForm.text,
          options: editingBankQuestionForm.options.split('\n').map((x) => x.trim()).filter(Boolean),
          correctAnswer: editingBankQuestionForm.correctAnswer,
          modelAnswer: editingBankQuestionForm.modelAnswer,
          sourceEvidence: editingBankQuestionForm.sourceEvidence,
          difficulty: editingBankQuestionForm.difficulty,
          ...(editingBankQuestionForm.type === 'MCQ' || editingBankQuestionForm.type === 'TF'
            ? { distractorRationales: editingBankQuestionForm.distractorRationales.split('\n').map((x) => x.trim()).filter(Boolean) }
            : {}),
        }),
      })
      setQuestionBankItems((prev) => prev.map((q) => q.id === editingBankQuestion.id ? res.item : q))
      setEditingBankQuestion(null)
      toast({ title: 'تم تعديل السؤال' })
      if (unitQuestionsUnit) await loadUnitQuestions(unitQuestionsUnit.id)
      if (programId) await refreshQuestionBank(programId)
    } catch (e: any) {
      toast({ title: 'تعذر تعديل السؤال', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const openBankExamDialog = async (semester: number) => {
    if (!programId) return
    setBankExamForm((prev) => ({ ...prev, semester: String(semester), unitId: '' }))
    setBankExamDialogOpen(true)
    setQuestionBankBusy('units-load')
    try {
      const res = await api<{ units: { id: string; title: string; order: number }[] }>(`/api/admin/program-units?programId=${programId}`)
      setBankExamUnits(res.units || [])
    } catch {
      setBankExamUnits([])
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const generateExamFromQuestionBank = async () => {
    if (!programId) return
    const semester = Number(bankExamForm.semester || 1) === 2 ? 2 : 1
    const count = Math.max(5, Math.min(80, Number(bankExamForm.count || 30)))
    const payloadBase = {
      programId,
      semester,
      count,
      unitId: bankExamForm.unitId || null,
      difficultyPlan: {
        EASY: Number(bankExamForm.easy || 25),
        MEDIUM: Number(bankExamForm.medium || 50),
        ADVANCED: Number(bankExamForm.advanced || 25),
      },
      typePlan: {
        MCQ: Number(bankExamForm.mcq || 50),
        TF: Number(bankExamForm.tf || 20),
        SHORT: Number(bankExamForm.short || 20),
        ESSAY: Number(bankExamForm.essay || 10),
      },
    }
    const createExam = (replaceExistingReview = false) => api<{ cognitiveWarning?: { lowPercent: number; highPercent: number } | null }>('/api/admin/program-exams/from-question-bank', { method: 'POST', body: JSON.stringify({ ...payloadBase, replaceExistingReview }) })
    setQuestionBankBusy(`exam-${semester}`)
    try {
      let created: { cognitiveWarning?: { lowPercent: number; highPercent: number } | null } | null = null
      try {
        created = await createExam(false)
      } catch (e: any) {
        if (String(e?.message || '').includes('بانتظار المراجعة') && await askAdminConfirm({ title: 'استبدال اختبار قيد المراجعة', description: 'يوجد امتحان بانتظار المراجعة لهذا الفصل. هل تريد استبداله وإنشاء نسخة جديدة من بنك الأسئلة؟', confirmLabel: 'استبدال الاختبار', danger: true })) {
          created = await createExam(true)
        } else {
          throw e
        }
      }
      setBankExamDialogOpen(false)
      setWorkspaceTab('exams')
      await loadProgramData(programId, true)
      if (created?.cognitiveWarning) toast({ title: 'تنبيه توزيع المهارات', description: `البنك لا يحتوي أسئلة تحليل/تقييم كافية. نسبة الحفظ/الفهم ${created.cognitiveWarning.lowPercent}% ونسبة التحليل/التقييم ${created.cognitiveWarning.highPercent}%. أضف أسئلة تحليل وتقييم للبنك أو ستحتاج سبب تجاوز عند النشر.`, duration: 12000 })
      else toast({ title: 'تم إنشاء امتحان من بنك الأسئلة', description: 'الامتحان الآن بانتظار المراجعة قبل النشر.' })
    } catch (e: any) {
      toast({ title: 'تعذر إنشاء امتحان من البنك', description: e.message, variant: 'destructive' })
    } finally {
      setQuestionBankBusy(null)
    }
  }

  const fetchBookReadJob = useCallback(async (bookId: string) => {
    const response = await api<{ job: BookReadJobRow | null; enrichment?: { totalChunks: number; saturatedChunks: number; addedItems: number } }>(`/api/admin/books/${bookId}/read-job`)
    if (response.enrichment) {
      setBookEnrichment((previous) => ({ ...previous, [bookId]: withEnrichmentCompletion(response.enrichment!) }))
      const total = (response.enrichment as typeof response.enrichment & { knowledgeTotal?: number }).knowledgeTotal
      if (total !== undefined) setV2CountsByBook((previous) => previous[bookId] === total ? previous : { ...previous, [bookId]: total })
    }
    if (response.job) {
      setBookReadJobs((previous) => ({ ...previous, [bookId]: response.job! }))
      setProgramKnowledgeV2States((previous) => ({ ...previous, [bookId]: {
        state: response.job!.status === 'FAILED' ? 'FAILED' : response.job!.status === 'PAUSED' ? 'PAUSED' : response.job!.status === 'COMPLETED' ? 'COMPLETED' : response.job!.phase === 'ENRICH' ? 'ENRICHING' : 'READING',
        retryAt: response.job!.retryAt,
      } }))
    }
    return response.job
  }, [])

  const [bookReadRetryCounts, setBookReadRetryCounts] = useState<Record<string, number>>({})
  const bookReadRetryRef = useRef<Record<string, { count: number; nextAt: number }>>({})

  const advanceBookReadJob = useCallback(async (bookId: string) => {
    if (bookReadInFlightRef.current.has(bookId)) return
    const retry = bookReadRetryRef.current[bookId]
    if (retry && (retry.count >= 5 || Date.now() < retry.nextAt)) return
    bookReadInFlightRef.current.add(bookId)
    try {
      const response = await api<{ job?: BookReadJobRow; skipped?: string; enrichment?: { totalChunks: number; saturatedChunks: number; addedItems: number } }>(`/api/admin/books/${bookId}/read-step`, { method: 'POST' })
      delete bookReadRetryRef.current[bookId]
      setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: 0 }))
      if (response.enrichment) setBookEnrichment((previous) => ({ ...previous, [bookId]: withEnrichmentCompletion(response.enrichment!) }))
      if (response.job) {
        setBookReadJobs((previous) => ({ ...previous, [bookId]: response.job! }))
        setProgramKnowledgeV2States((previous) => ({ ...previous, [bookId]: {
          state: response.job!.status === 'FAILED' ? 'FAILED' : response.job!.status === 'PAUSED' ? 'PAUSED' : response.job!.status === 'COMPLETED' ? 'COMPLETED' : response.job!.phase === 'ENRICH' ? 'ENRICHING' : 'READING',
          retryAt: response.job!.retryAt,
        } }))
      } else await fetchBookReadJob(bookId)
      if (response.job?.status === 'COMPLETED' && programId) {
        const data = await api<{ items: KnowledgeItemRow[]; stats: KnowledgeStats; v2CountsByBook: Record<string, number> }>(`/api/admin/knowledge-bank?programId=${programId}`)
        setKnowledgeItems(data.items || [])
        setKnowledgeStats(data.stats || {})
        setV2CountsByBook(data.v2CountsByBook || {})
      }
    } catch (error: any) {
      const message = String(error?.message || error)
      if (message.includes('BOOK_REPAIR_JOB_ACTIVE')) {
        // Repair owns this book until it finishes; retry quietly later
        // instead of showing the same red toast every five seconds.
        bookReadRetryRef.current[bookId] = { count: 0, nextAt: Date.now() + 30_000 }
        return
      }
      if (/\b(502|504)\b|bad gateway|gateway timeout|failed to fetch|networkerror|network error|load failed/i.test(message)) {
        const count = (bookReadRetryRef.current[bookId]?.count || 0) + 1
        bookReadRetryRef.current[bookId] = { count, nextAt: Date.now() + 5000 }
        setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: count }))
        if (count < 5) return
      }
      await fetchBookReadJob(bookId).catch(() => {})
      toast({ title: 'تعذر متابعة قراءة الكتاب', description: message, variant: 'destructive' })
    } finally {
      bookReadInFlightRef.current.delete(bookId)
    }
  }, [fetchBookReadJob, programId, toast])

  useEffect(() => {
    if (workspaceTab !== 'knowledge' || !books.length) return
    let active = true
    Promise.all(books.map(async (book) => {
      try {
        const response = await api<{ job: BookReadJobRow | null; enrichment?: { totalChunks: number; saturatedChunks: number; addedItems: number } }>(`/api/admin/books/${book.id}/read-job`)
        if (active && response.enrichment) {
          setBookEnrichment((previous) => ({ ...previous, [book.id]: withEnrichmentCompletion(response.enrichment!) }))
          const total = (response.enrichment as typeof response.enrichment & { knowledgeTotal?: number }).knowledgeTotal
          if (total !== undefined) setV2CountsByBook((previous) => previous[book.id] === total ? previous : { ...previous, [book.id]: total })
        }
        if (active && response.job) {
          setBookReadJobs((previous) => ({ ...previous, [book.id]: response.job! }))
          setProgramKnowledgeV2States((previous) => ({ ...previous, [book.id]: {
            state: response.job!.status === 'FAILED' ? 'FAILED' : response.job!.status === 'PAUSED' ? 'PAUSED' : response.job!.status === 'COMPLETED' ? 'COMPLETED' : response.job!.phase === 'ENRICH' ? 'ENRICHING' : 'READING',
            retryAt: response.job!.retryAt,
          } }))
        }
        if (active) void fetchBookRepairJob(book.id)
      } catch { /* A book without a job is expected. */ }
    })).catch(() => {})
    return () => { active = false }
  }, [workspaceTab, books])

  useEffect(() => {
    if (workspaceTab !== 'knowledge') return
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      for (const book of books) {
        void fetchBookReadJob(book.id).catch(() => {})
        const job = bookReadJobs[book.id]
        // FAILED is terminal: never silently restart reading/enrichment merely
        // because an admin opened this page. The manual retry button below
        // controls recovery; PAUSED retries remain scheduled in the background.
        if (job?.status === 'FAILED') continue
        if (job && ['QUEUED', 'RUNNING', 'PAUSED'].includes(job.status)) {
          if (job.status === 'PAUSED' && job.retryAt && new Date(job.retryAt).getTime() > Date.now()) continue
          void advanceBookReadJob(book.id)
        }
      }
    }, 5000)
    return () => clearInterval(timer)
  }, [workspaceTab, books, bookReadJobs, advanceBookReadJob, fetchBookReadJob])

  const loadBookOutline = useCallback(async (bookId: string) => {
    const result = await api<{ outline: NonNullable<typeof bookOutlines[string]> | null; programDraft: typeof programOutlineDraft }>(`/api/admin/books/${bookId}/outline`)
    setBookOutlines((previous) => ({ ...previous, [bookId]: result.outline }))
    setProgramOutlineDraft(result.programDraft || [])
  }, [])

  const renameOutlineSection = async (bookId: string, sectionId: string) => {
    const title = outlineEditingTitle.trim()
    if (!title || title.length > 180) return
    try {
      await api(`/api/admin/books/${bookId}/outline/sections/${sectionId}`, { method: 'PATCH', body: JSON.stringify({ title }) })
      setBookOutlines((previous) => {
        const outline = previous[bookId]
        return outline ? { ...previous, [bookId]: { ...outline, sections: outline.sections.map((section) => section.id === sectionId ? { ...section, title } : section) } } : previous
      })
      setProgramOutlineDraft((previous) => previous.map((section) => section.id === sectionId ? { ...section, title } : section))
      setOutlineEditingId(null)
      toast({ title: 'تم تعديل عنوان القسم' })
    } catch (error: any) {
      toast({ title: 'تعذر تعديل عنوان القسم', description: String(error?.message || error), variant: 'destructive' })
    }
  }

  const rejectOutlineSection = async (bookId: string, sectionId: string, mergeInto: 'previous' | 'next') => {
    const direction = mergeInto === 'previous' ? 'السابق' : 'التالي'
    if (!await confirmAction({ title: `ضم القسم إلى القسم ${direction}`, description: `سيتم دمج صفحات القسم ومقاطع المعرفة في القسم ${direction}، مع الاحتفاظ بمحتوى الكتاب والعناوين الأصلية للمراجعة.\nتأكد من مناسبة الموضوعين قبل المتابعة.`, confirmLabel: 'تأكيد الضم', cancelLabel: 'إلغاء', tone: 'info' })) return
    try {
      await api(`/api/admin/books/${bookId}/outline/sections/${sectionId}?mergeInto=${mergeInto}`, { method: 'DELETE' })
      await loadBookOutline(bookId)
      toast({ title: `تم ضم القسم إلى ${direction} مع الحفاظ على نطاق المصدر` })
    } catch (error: any) {
      toast({ title: 'تعذر ضم القسم بأمان', description: String(error?.message || error), variant: 'destructive' })
    }
  }

  const buildOutlineForBook = async (bookId: string) => {
    setOutlineBusyId(bookId)
    try {
      const result = await api<{ outline: NonNullable<typeof bookOutlines[string]>; programDraft: typeof programOutlineDraft }>(`/api/admin/books/${bookId}/outline`, { method: 'POST' })
      const reusedExisting = (result as typeof result & { reusedExisting?: boolean }).reusedExisting
      setBookOutlines((previous) => ({ ...previous, [bookId]: result.outline }))
      setProgramOutlineDraft(result.programDraft || [])
      toast({
        title: reusedExisting ? 'لم يُنشأ فهرس جديد — المسودة السابقة محفوظة' : 'تم إنشاء مسودة فهرس الكتاب',
        description: reusedExisting
          ? `النسخة ${result.outline.version} فيها ${result.outline.sections.length} أقسام. راجعها، وافحص الصفحات الناقصة قبل الاعتماد.`
          : `الإصدار ${result.outline.version} — ${result.outline.sections.length} أقسام`,
      })
    } catch (error: any) {
      toast({ title: 'تعذر بناء فهرس الكتاب', description: String(error?.message || error), variant: 'destructive' })
    } finally { setOutlineBusyId(null) }
  }

  const approveBookOutline = async (bookId: string, overrideReason?: string) => {
    setOutlineUnitBusyId(`approve-${bookId}`)
    try {
      // Preserve the single guarded API call for normal and documented approval.
      const attempt = (body: Record<string, unknown>) => api<{ outline: NonNullable<typeof bookOutlines[string]> }>(`/api/admin/books/${bookId}/outline/approve`, { method: 'POST', body: JSON.stringify(body) })
      const acknowledgmentKey = outlineCoverageAcksRef.current[bookId]
      const result = await attempt({
        ...(overrideReason ? { overrideOversized: true, overrideReason } : {}),
        ...(acknowledgmentKey ? { acknowledgeCoverage: true, acknowledgmentKey } : {}),
      })
      delete outlineCoverageAcksRef.current[bookId]
      setBookOutlines((previous) => ({ ...previous, [bookId]: result.outline }))
      if (overrideReason) setOutlineApprovalDialog(null)
      toast({ title: overrideReason ? 'تم اعتماد الفهرس بتجاوز موثّق' : 'تم اعتماد الفهرس', description: `نسخة ${result.outline.version}` })
    } catch (error: any) {
      if (error?.code === 'OUTLINE_REVIEW_REQUIRED') {
        const issues = Array.isArray(error?.data?.issues)
          ? error.data.issues.filter((issue: unknown): issue is string => typeof issue === 'string')
          : []
        const key = String(error?.data?.acknowledgmentKey || '')
        if (!key || !issues.length) {
          toast({ title: 'تعذر عرض تقرير النواقص', description: String(error?.message || error), variant: 'destructive' })
        } else {
          const confirmed = await confirmAction({
            title: 'تقرير قراءة الكتاب قبل اعتماد الفهرس',
            description: 'القراءة استمرت رغم المشكلات التالية، لكن الصفحات غير المقروءة ليست مصدرًا للمحتوى.\n\n' +
              issues.map((item: string, index: number) => `${index + 1}. ${item}`).join('\n') +
              '\n\nهل تقرّ باعتماد الفهرس مع حفظ هذه النواقص في سجل الاعتماد؟',
            confirmLabel: 'اعتماد مع الإقرار بالنواقص',
            cancelLabel: 'رفض الاعتماد والعودة للتصحيح',
            tone: 'warning',
          })
          if (confirmed) {
            outlineCoverageAcksRef.current[bookId] = key
            await approveBookOutline(bookId, overrideReason)
          } else delete outlineCoverageAcksRef.current[bookId]
        }
      } else if (error?.code === 'OUTLINE_OVERSIZED_SECTIONS' && !overrideReason) {
        // Oversized sections retain their independent documented approval gate.
        const blocked = Array.isArray(error?.data?.blocked) ? error.data.blocked : []
        setOutlineApprovalDialog({
          bookId,
          stage: 'warning',
          blocked: blocked.filter((section: any) => typeof section?.title === 'string' && Number.isFinite(section?.pages)).map((section: any) => ({ title: section.title, pages: section.pages })),
          reason: '',
          error: '',
        })
      } else if (overrideReason) {
        setOutlineApprovalDialog((previous) => previous ? { ...previous, error: String(error?.message || error) } : previous)
      } else {
        toast({ title: 'تعذر اعتماد الفهرس', description: String(error?.message || error), variant: 'destructive' })
      }
    } finally { setOutlineUnitBusyId(null) }
  }

  const submitDocumentedOutlineOverride = async () => {
    const dialog = outlineApprovalDialog
    if (!dialog || dialog.stage !== 'reason' || outlineUnitBusyId) return
    const reason = dialog.reason.replace(/\s+/g, ' ').trim()
    if (reason.length < 3) {
      setOutlineApprovalDialog((previous) => previous ? { ...previous, error: 'يجب كتابة سبب موثّق لا يقل عن 3 أحرف.' } : previous)
      return
    }
    await approveBookOutline(dialog.bookId, reason.slice(0, 300))
  }

  const loadOutlineDebug = async (bookId: string) => {
    setOutlineDebugBusyId(bookId)
    try {
      const result = await api<{ chunks: BookOutlineDebugChunk[] }>(`/api/admin/books/${bookId}/outline/debug`)
      setOutlineDebugByBook((previous) => ({ ...previous, [bookId]: result.chunks || [] }))
      const lineCount = (result.chunks || []).reduce((sum, chunk) => sum + chunk.matches.length, 0)
      toast({ title: 'تم تحميل تشخيص الفهرس', description: `${lineCount} سطر يحتوي فصل/باب` })
    } catch (error: any) {
      toast({ title: 'تعذر تحميل تشخيص الفهرس', description: String(error?.message || error), variant: 'destructive' })
    } finally { setOutlineDebugBusyId(null) }
  }

  useEffect(() => {
    if (workspaceTab !== 'knowledge') return
    for (const book of books) if (v2CountsByBook[book.id] > 0 && bookOutlines[book.id] === undefined) void loadBookOutline(book.id).catch(() => {})
  }, [workspaceTab, books, v2CountsByBook, bookOutlines, loadBookOutline])

  const startBookReadJob = async (bookId: string) => {
    setBookReadBusyId(bookId)
    delete bookReadRetryRef.current[bookId]
    setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: 0 }))
    try {
      const response = await api<{ job: BookReadJobRow }>(`/api/admin/books/${bookId}/read-job`, { method: 'POST', body: JSON.stringify({}) })
      setBookReadJobs((previous) => ({ ...previous, [bookId]: response.job }))
      if (response.job.status !== 'COMPLETED' && response.job.status !== 'FAILED') void advanceBookReadJob(bookId)
    } catch (error: any) {
      toast({ title: 'تعذر بدء قراءة الكتاب', description: String(error?.message || error), variant: 'destructive' })
    } finally {
      setBookReadBusyId(null)
    }
  }

  const rebuildBookFromZero = async (book: BookRow) => {
    const confirmed = await askAdminConfirm({
      title: `إعادة بناء الكتاب من الصفر: ${book.title}`,
      description: 'إجراء مختلف عن الاستكمال: ستُزال المقاطع وعناصر المعرفة الآلية v2 ومسودات فهرس هذا الكتاب، وتُعاد قراءة ملف PDF الأصلي من الصفحة الأولى. لن يُحذف الكتاب أو ملفه أو سجلات القراءة التاريخية أو المعرفة القديمة. يُرفض الطلب إذا كانت أي بيانات ستُحذف مرتبطة بوحدات أو أسئلة أو واجبات أو أدلة أو فهرس معتمد. أوقف مهمة هذا الكتاب أولاً إن كانت تعمل. لا يمكن التراجع عن حذف البيانات المولّدة.',
      confirmLabel: 'أؤكد إعادة البناء من الصفر',
      danger: true,
    })
    if (!confirmed) return
    setBookReadBusyId(book.id)
    try {
      const result = await api<{ job: BookReadJobRow; removed: { chunks: number; knowledge: number; outlines: number } }>(
        `/api/admin/books/${book.id}/read-job`,
        { method: 'POST', body: JSON.stringify({
          action: 'REBUILD', confirmation: 'REBUILD_FROM_ZERO', confirmBookTitle: book.title,
        }) },
      )
      delete bookReadRetryRef.current[book.id]
      setBookReadRetryCounts((previous) => ({ ...previous, [book.id]: 0 }))
      setBookReadJobs((previous) => ({ ...previous, [book.id]: result.job }))
      setBookEnrichment((previous) => ({ ...previous, [book.id]: {
        totalChunks: 0, saturatedChunks: 0, addedItems: 0,
        storedChunks: 0, failedChunks: 0, knowledgeTotal: 0, sourcePages: 0, pagesSaved: 0,
      } }))
      setV2CountsByBook((previous) => ({ ...previous, [book.id]: 0 }))
      setKnowledgeItems((previous) => previous.filter((item) => item.bookId !== book.id || item.kbVersion !== 2))
      setProgramKnowledgeV2States((previous) => ({ ...previous, [book.id]: { state: 'READING', retryAt: null } }))
      await loadBookOutline(book.id).catch(() => {
        setBookOutlines((previous) => ({ ...previous, [book.id]: null }))
      })
      toast({
        title: 'بدأت إعادة بناء الكتاب من الصفحة الأولى',
        description: `المقاطع المُعاد بناؤها: ${result.removed.chunks} · عناصر المعرفة السابقة: ${result.removed.knowledge} · مسودات الفهرس: ${result.removed.outlines}. الجدولة تواصل العمل لبقية الكتب.`,
      })
      void advanceBookReadJob(book.id)
    } catch (error: any) {
      toast({
        title: 'لم تبدأ إعادة بناء الكتاب',
        description: String(error?.data?.message || error?.message || error),
        variant: 'destructive',
      })
    } finally { setBookReadBusyId(null) }
  }

  const fixBookArabicText = async (bookId: string) => {
    const ok = await askAdminConfirm({
      title: 'تصحيح النص العربي',
      description: 'سيتم تصحيح نص المقاطع وعناصر المعرفة وأسئلة بنك الأسئلة والوحدات والأدلة وأسئلة الاختبارات المبنية المرتبطة بهذا الكتاب فقط. لا يتم حذف المقاطع ولا إعادة تحليل AI ولا لمس إجابات الطلاب.',
      confirmLabel: 'تصحيح النص',
    })
    if (!ok) return
    setBookReadBusyId(bookId)
    try {
      const result = await api<{ chunksUpdated: number; knowledgeItemsUpdated: number; questionsUpdated: number; examQuestionsUpdated: number; unitsUpdated: number; studyGuidesUpdated: number }>(`/api/admin/books/${bookId}/fix-text`, { method: 'POST', body: JSON.stringify({}) })
      toast({ title: 'تم تصحيح النص العربي', description: `المقاطع: ${result.chunksUpdated} · عناصر المعرفة: ${result.knowledgeItemsUpdated} · بنك الأسئلة: ${result.questionsUpdated} · أسئلة الاختبارات: ${result.examQuestionsUpdated} · الوحدات: ${result.unitsUpdated} · الأدلة: ${result.studyGuidesUpdated}` })
    } catch (error: any) {
      toast({ title: 'تعذر تصحيح النص العربي', description: String(error?.message || error), variant: 'destructive' })
    } finally {
      setBookReadBusyId(null)
    }
  }

  const retryFailedBookChunks = async (bookId: string) => {
    setBookReadBusyId(bookId)
    try {
      const response = await api<{ jobId: string | null; chunksReset: number }>(`/api/admin/books/${bookId}/retry-failed-chunks`, { method: 'POST' })
      toast({ title: 'تمت إعادة محاولة المقاطع الفاشلة', description: `أعيد ${response.chunksReset} مقطع إلى الانتظار.` })
      await fetchBookReadJob(bookId)
      void advanceBookReadJob(bookId)
    } catch (error: any) {
      toast({ title: 'تعذر إعادة محاولة المقاطع الفاشلة', description: String(error?.message || error), variant: 'destructive' })
    } finally {
      setBookReadBusyId(null)
    }
  }

  const repairCorruptBookPages = async (bookId: string) => {
    const ok = await askAdminConfirm({
      title: 'إعادة قراءة الصفحات التالفة',
      description: 'سيعيد النظام قراءة المقاطع ذات النص المكسّر من ملف PDF الأصلي عبر OCR، ويعيد تحليلها فقط. لا يُحذف أي مقطع سليم ولا أي عنصر معرفة مرتبط بوحدة أو سؤال أو دليل — المقاطع المرتبطة تُترك للمراجعة.',
      confirmLabel: 'إعادة القراءة',
    })
    if (!ok) return
    setBookReadBusyId(bookId)
    try {
      const response = await api<{ repairedChunks: { index: number }[]; stillUnreadable: { index: number }[]; skippedLinked: { index: number }[]; remainingCorruptChunks: number; jobRequeued: boolean }>(`/api/admin/books/${bookId}/repair-corrupt-pages`, { method: 'POST' })
      toast({ title: 'تمت إعادة قراءة الصفحات التالفة', description: `أُصلح ${response.repairedChunks.length} مقطع · بقي غير مقروء ${response.stillUnreadable.length} · تُخطّى لارتباط ${response.skippedLinked.length} · بقي ${response.remainingCorruptChunks} مقطع تالف${response.jobRequeued ? ' · أعيد التحليل إلى الانتظار' : ''}` })
      await fetchBookReadJob(bookId)
      if (response.jobRequeued) void advanceBookReadJob(bookId)
    } catch (error: any) {
      toast({ title: 'تعذر إصلاح الصفحات التالفة', description: String(error?.message || error), variant: 'destructive' })
    } finally {
      setBookReadBusyId(null)
    }
  }

  const startBookEnrichment = async (bookId: string) => {
    setBookReadBusyId(bookId)
    delete bookReadRetryRef.current[bookId]
    setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: 0 }))
    try {
      const response = await api<{ job: BookReadJobRow }>(`/api/admin/books/${bookId}/read-job`, { method: 'POST', body: JSON.stringify({ mode: 'ENRICH' }) })
      setBookReadJobs((previous) => ({ ...previous, [bookId]: response.job }))
      toast({
        title: response.job.phase === 'ENRICH' ? 'بدأ استخراج المزيد' : 'هناك مهمة قراءة أو تحليل جارية',
        description: 'تظهر الحالة والتقدم أدناه. يمكنك إيقاف المهمة أو استكمالها دون مسح العمل المحفوظ.',
      })
      if (['QUEUED', 'RUNNING'].includes(response.job.status)) void advanceBookReadJob(bookId)
    } catch (error: any) {
      toast({ title: 'تعذر بدء استخراج المزيد', description: String(error?.message || error), variant: 'destructive' })
    } finally { setBookReadBusyId(null) }
  }

  // Extra enrichment to 20 items per chunk: continues the EXISTING items —
  // nothing is re-extracted and nothing is deleted, even for chunks that
  // already hold more than 10. The target lives on the job row and survives
  // stop/resume/retry.
  const startExtraBookEnrichment = async (bookId: string) => {
    const ok = await askAdminConfirm({
      title: 'إثراء إضافي حتى 20 عنصراً لكل مقطع',
      description: 'يكمل النظام العناصر الموجودة لكل مقطع حتى 20 عنصراً كحد أقصى. لا يُحذف أي عنصر ولا يُعاد استخراج أي مقطع من الصفر؛ المقاطع التي لم تجد عناصر جديدة تتوقف بصدق عند عددها الحقيقي.',
      confirmLabel: 'بدء الإثراء الإضافي',
    })
    if (!ok) return
    setBookReadBusyId(bookId)
    delete bookReadRetryRef.current[bookId]
    setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: 0 }))
    try {
      const response = await api<{ job: BookReadJobRow }>(`/api/admin/books/${bookId}/read-job`, { method: 'POST', body: JSON.stringify({ mode: 'ENRICH', enrichmentTarget: 20 }) })
      setBookReadJobs((previous) => ({ ...previous, [bookId]: response.job }))
      toast({
        title: response.job.phase === 'ENRICH' ? 'بدأ الإثراء الإضافي حتى 20' : 'هناك مهمة قراءة أو تحليل جارية',
        description: 'تظهر الحالة والتقدم أدناه. يمكنك إيقاف المهمة أو استكمالها دون مسح العمل المحفوظ.',
      })
      if (['QUEUED', 'RUNNING'].includes(response.job.status)) void advanceBookReadJob(bookId)
    } catch (error: any) {
      toast({ title: 'تعذر بدء الإثراء الإضافي', description: String(error?.message || error), variant: 'destructive' })
    } finally { setBookReadBusyId(null) }
  }

  const fetchBookRepairJob = async (bookId: string) => {
    try {
      const response = await api<{ job: BookRepairJobRow | null }>(`/api/admin/books/${bookId}/repair-corrupt-pages`)
      setBookRepairJobs((previous) => ({ ...previous, [bookId]: response.job }))
    } catch { /* A missing job is not an error — the scan button creates it. */ }
  }

  // Book-wide selective repair: scans every chunk and knowledge item, re-reads
  // ONLY the distorted pages from the original PDF, corrects items in place
  // (same IDs), and sends unprovable items to review. Available for EVERY
  // book — nothing here names a book. Runs as a background job in bounded
  // steps; press again while work remains to continue from last progress.
  const scanBookDistortion = async (bookId: string) => {
    const choice = await askAdminChoice({
      title: 'فحص وإصلاح تشوهات الكتاب',
      description: '«إكمال المهمة كاملة» يتابع النظام وحده خطوة بعد خطوة حتى ينتهي الكتاب كله، ويمكنك إيقافه في أي وقت من زر «إيقاف فحص الإصلاح» دون أن يضيع التقدم. «أربعة أربعة» يصلح دفعة واحدة فقط (4 مقاطع) وتضغط الزر مجدداً لكل دفعة تالية.',
      confirmLabel: 'إكمال المهمة كاملة',
      secondaryLabel: 'أربعة أربعة',
    })
    if (!choice) return
    if (choice === 'secondary') {
      // Four-by-four: one bounded step, today's behaviour verbatim.
      setBookReadBusyId(bookId)
      try {
        const response = await api<{ job: BookRepairJobRow; counters: { chunksCorrected: number; chunksNeedsReview: number; chunksRemaining: number; itemsCorrected: number; itemsNeedsReview: number; itemsRemaining: number }; done: boolean; processedChunks: number }>(`/api/admin/books/${bookId}/repair-corrupt-pages`, { method: 'POST', body: JSON.stringify({ mode: 'SCAN' }) })
        setBookRepairJobs((previous) => ({ ...previous, [bookId]: response.job }))
        const c = response.counters
        toast({
          title: response.done ? 'اكتمل فحص وإصلاح تشوهات الكتاب' : 'فحص وإصلاح التشوهات — بقي عمل',
          description: `مقاطع مصلحة ${c.chunksCorrected} · تحتاج مراجعة ${c.chunksNeedsReview} · متبقية ${c.chunksRemaining} · عناصر مصلحة ${c.itemsCorrected} · تحتاج مراجعة ${c.itemsNeedsReview}${response.done ? '' : ' — اضغط الزر مجدداً للمتابعة من حيث توقف.'}`,
        })
      } catch (error: any) {
        toast({ title: 'تعذر فحص وإصلاح التشوهات', description: String(error?.message || error), variant: 'destructive' })
      } finally { setBookReadBusyId(null) }
      return
    }
    // Complete mode: the driver keeps stepping until the server says done.
    // The loop ends on the server's `done` (including via the Task-1
    // reconciliation), on STOP, on a read-job conflict (409), or on error.
    bookRepairCompleteStopRef.current[bookId] = false
    setBookRepairCompleteRunningId(bookId)
    setBookReadBusyId(bookId)
    const liveToast = toast({ title: 'جارٍ إكمال فحص وإصلاح التشوهات', description: 'بدأ الإكمال التلقائي — تُحدَّث الأرقام بعد كل دفعة.' })
    try {
      const outcome = await runBookRepairScanFlow({
        mode: 'complete',
        bookId,
        shouldStop: () => bookRepairCompleteStopRef.current[bookId] === true,
        onStep: (step) => {
          setBookRepairJobs((prev) => ({ ...prev, [bookId]: step.job as BookRepairJobRow }))
          const c = step.counters
          liveToast.update({ id: liveToast.id, title: 'جارٍ إكمال فحص وإصلاح التشوهات', description: `مقاطع مصلحة ${c.chunksCorrected} · تحتاج مراجعة ${c.chunksNeedsReview} · متبقية ${c.chunksRemaining} · عناصر مصلحة ${c.itemsCorrected} · تحتاج مراجعة ${c.itemsNeedsReview}` })
        },
        reassertStop: () => api(`/api/admin/books/${bookId}/repair-corrupt-pages`, { method: 'POST', body: JSON.stringify({ action: 'STOP' }) }),
      })
      if (outcome.outcome === 'done') {
        const c = outcome.lastStep!.counters
        liveToast.update({ id: liveToast.id, title: 'اكتمل فحص وإصلاح تشوهات الكتاب', description: `مقاطع مصلحة ${c.chunksCorrected} · تحتاج مراجعة ${c.chunksNeedsReview} · متبقية ${c.chunksRemaining} · عناصر مصلحة ${c.itemsCorrected} · تحتاج مراجعة ${c.itemsNeedsReview}` })
      } else if (outcome.outcome === 'error') {
        liveToast.dismiss()
        toast({ title: 'تعذر فحص وإصلاح التشوهات', description: String((outcome.error as any)?.message || outcome.error), variant: 'destructive' })
      } else if (outcome.outcome === 'stopped') {
        // STOP already toasted by controlBookRepairJob; refresh the row so the
        // card shows the server truth (PAUSED), not a stale RUNNING snapshot.
        liveToast.dismiss()
        await fetchBookRepairJob(bookId).catch(() => {})
      } else {
        // 'conflict': a read job owns the book now — stop quietly, same as the
        // existing RESUME handling in advanceBookReadJob.
        liveToast.dismiss()
      }
    } finally {
      setBookRepairCompleteRunningId(null)
      setBookReadBusyId(null)
    }
  }

  const controlBookRepairJob = async (bookId: string, action: 'STOP' | 'RESUME') => {
    // A STOP during a complete-mode loop must also halt the driver, which
    // reads this flag before every step (its finally re-asserts STOP after
    // a mid-step status overwrite, so PAUSED stays durable).
    if (action === 'STOP') bookRepairCompleteStopRef.current[bookId] = true
    setBookReadBusyId(bookId)
    try {
      const response = await api<{ job: BookRepairJobRow }>(`/api/admin/books/${bookId}/repair-corrupt-pages`, { method: 'POST', body: JSON.stringify({ action }) })
      setBookRepairJobs((previous) => ({ ...previous, [bookId]: response.job }))
      toast({ title: action === 'STOP' ? 'تم إيقاف فحص الإصلاح' : 'تم استكمال فحص الإصلاح', description: action === 'STOP' ? 'التقدم محفوظ؛ يمكنك الاستكمال لاحقاً من حيث توقف.' : 'اضغط «فحص وإصلاح تشوهات الكتاب» للمتابعة.' })
    } catch (error: any) {
      toast({ title: action === 'STOP' ? 'تعذر إيقاف فحص الإصلاح' : 'تعذر استكمال فحص الإصلاح', description: String(error?.message || error), variant: 'destructive' })
    } finally { if (bookRepairCompleteRunningId !== bookId) setBookReadBusyId(null) }
  }

  const controlBookReadJob = async (bookId: string, action: 'STOP' | 'RESUME', force = false) => {
    setBookReadBusyId(bookId)
    try {
      const response = await api<{ job: BookReadJobRow; manuallyStopped?: boolean }>(`/api/admin/books/${bookId}/read-job`, {
        method: 'POST', body: JSON.stringify(force ? { action, force: true } : { action }),
      })
      setBookReadJobs((previous) => ({ ...previous, [bookId]: response.job }))
      await fetchBookReadJob(bookId)
      if (action === 'STOP') {
        delete bookReadRetryRef.current[bookId]
        setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: 0 }))
        toast({ title: 'تم طلب إيقاف المهمة', description: 'لن تبدأ خطوات جديدة بعد انتهاء الطلب الجاري. التقدم والمعرفة المحفوظان لن يُحذفا.' })
      } else if (response.job.status === 'PAUSED') {
        const retry = response.job.retryAt && new Date(response.job.retryAt)
        toast(response.manuallyStopped || !retry
          ? { title: 'المهمة ما زالت موقوفة', description: 'حدّث حالة الكتاب قبل الاستكمال.' }
          : { title: 'لم يحن موعد الاستكمال بعد', description: `ستستأنف القراءة تلقائيًا من آخر موضع محفوظ بعد ${retry.toLocaleString('ar')}.` })
      } else {
        delete bookReadRetryRef.current[bookId]
        setBookReadRetryCounts((previous) => ({ ...previous, [bookId]: 0 }))
        toast({ title: 'تم استكمال المهمة', description: 'ستتابع من المقاطع والصفحات المتبقية دون إعادة المعالجة الناجحة.' })
        void advanceBookReadJob(bookId)
      }
    } catch (error: any) {
      toast({ title: action === 'STOP' ? 'تعذر إيقاف المهمة' : 'تعذر استكمال المهمة', description: String(error?.message || error), variant: 'destructive' })
    } finally { setBookReadBusyId(null) }
  }

  const rebuildBookKnowledge = async (bookId: string) => {
    if (!programId) return
    setRebuildingBookId(bookId)
    try {
      const d = await api<{ count: number; items: KnowledgeItemRow[]; stats: KnowledgeStats; strictFullRead?: boolean; result?: { inserted?: number; sourceNote?: string } }>('/api/admin/knowledge-bank', {
        method: 'POST',
        body: JSON.stringify({ bookId, action: 'read-book-full', strictFullRead: true }),
      })
      setKnowledgeItems(d.items || [])
      setKnowledgeStats(d.stats || {})
      toast({ title: 'تمت قراءة وتحليل الكتاب بالكامل', description: d.result?.sourceNote || `تم استخراج ${d.result?.inserted || 0} عنصر معرفة من هذا الكتاب` })
    } catch (e: any) {
      toast({ title: 'تعذر قراءة وتحليل الكتاب بالكامل', description: e.message, variant: 'destructive' })
    } finally {
      setRebuildingBookId(null)
    }
  }

  const generateStudyGuide = async (semester: number) => {
    if (!programId) return
    setGeneratingGuideSemester(String(semester))
    try {
      const d = await api<{ guide: StudyGuideRow }>('/api/admin/study-guides', {
        method: 'POST',
        body: JSON.stringify({ programId, semester, status: 'PUBLISHED' }),
      })
      const autoCreatedUnitGuides = (d as typeof d & { autoCreatedUnitGuides?: number }).autoCreatedUnitGuides
      if (knowledgeRepairProgramRef.current !== programId) return
      // Preserve unit guides; the standard list refresh loads auto-created drafts
      // on the next visit without adding an extra API call to this action.
      setStudyGuides((prev) =>
        [d.guide, ...prev.filter((g) => g.id !== d.guide.id && !(g.programId === d.guide.programId && g.semester === d.guide.semester && !g.unitId))]
          .sort((a, b) => a.semester - b.semester))
      toast({
        title: 'تم توليد دليل الدراسة',
        description: `${d.guide.title}${autoCreatedUnitGuides ? ` · أُنشئ ${autoCreatedUnitGuides} دليل وحدة ناقص تلقائياً` : ''}`,
      })
    } catch (e: any) {
      toast({ title: 'تعذر توليد دليل الدراسة', description: e.message, variant: 'destructive' })
    } finally {
      setGeneratingGuideSemester(null)
    }
  }

  const updateStudyGuideStatus = async (guide: StudyGuideRow, status: string) => {
    if (!programId) return
    try {
      const d = await api<{ guide: StudyGuideRow }>('/api/admin/study-guides', {
        method: 'PATCH',
        body: JSON.stringify({ id: guide.id, status }),
      })
      setStudyGuides((prev) => prev.map((g) => g.id === guide.id ? d.guide : g))
      toast({ title: status === 'PUBLISHED' ? 'تم نشر دليل الدراسة' : 'تم تحديث حالة الدليل' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    }
  }

  const deleteStudyGuide = async (id: string) => {
    if (!programId || !(await askAdminConfirm({ title: 'حذف دليل الدراسة', description: 'سيتم حذف دليل الدراسة من هذا التخصص. يمكن توليده من جديد لاحقاً من بنك المعرفة.', confirmLabel: 'حذف الدليل', danger: true }))) return
    try {
      await api(`/api/admin/study-guides?id=${id}`, { method: 'DELETE' })
      setStudyGuides((prev) => prev.filter((g) => g.id !== id))
      toast({ title: 'تم حذف دليل الدراسة' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    }
  }

  const resetAssignmentForm = () => setAssignmentForm({ id: '', unitId: '', sourceKnowledgeIds: null, title: '', description: '', semester: '1', type: 'REPORT', points: '10', weight: '0', dueDays: '', dueAt: '', rubric: '', status: 'PUBLISHED' })

  const suggestAssignments = async () => {
    if (!programId) return
    const semester = Number(assignmentForm.semester || genSemester || 1) || 1
    assignmentAbortRef.current?.abort()
    const controller = new AbortController()
    assignmentAbortRef.current = controller
    const generation = ++assignmentGenerationRef.current
    const isCurrent = () => assignmentGenerationRef.current === generation && !controller.signal.aborted
    setSuggestingAssignments(true)
    setAssignmentSuggestions([])
    setAssignmentSuggestionProgress('')
    const successes: AssignmentSuggestion[] = []
    const failures: string[] = []
    try {
      const catalog = await api<{ units: { unitId: string; title: string; hasSourceRange: boolean }[] }>(
        `/api/admin/assignments/suggest?programId=${encodeURIComponent(programId)}&semester=${semester}`,
        { signal: controller.signal }
      )
      if (!isCurrent()) return
      const units = catalog.units || []
      if (!units.length) {
        await alertAction({ title: 'لا توجد وحدات', description: 'لم يتم العثور على وحدات في الفصل المحدد.', tone: 'warning' })
        return
      }
      // One request per unit: no semester-wide request can exceed the server deadline.
      for (let index = 0; index < units.length; index++) {
        const unit = units[index]
        setAssignmentSuggestionProgress(`جاري معالجة الوحدة ${index + 1} من ${units.length}: ${unit.title} — نجح ${successes.length}`)
        if (!unit.hasSourceRange) {
          failures.push(`${unit.title}: لا يوجد نطاق مصادر مرتبط بالوحدة`)
          continue
        }
        try {
          const result = await api<{ suggestions: AssignmentSuggestion[] }>(
            '/api/admin/assignments/suggest',
            { method: 'POST', body: JSON.stringify({ programId, semester, unitId: unit.unitId }), signal: controller.signal }
          )
          if (!isCurrent()) return
          const suggestion = (result.suggestions || []).find((item) => item.unitId === unit.unitId)
          if (suggestion) {
            successes.push(suggestion)
            setAssignmentSuggestions([...successes])
          } else {
            failures.push(`${unit.title}: لم ينتج واجب موثق لهذه الوحدة`)
          }
        } catch (error: any) {
          if (!isCurrent()) return
          failures.push(`${unit.title}: ${String(error?.message || 'فشل التوليد').slice(0, 140)}`)
        }
      }
      if (!isCurrent()) return
      setAssignmentSuggestionProgress(`اكتملت المعالجة: ${successes.length} من ${units.length} وحدة`)
      toast({
        title: failures.length ? 'اكتملت اقتراحات الواجبات جزئياً' : 'اكتملت اقتراحات الواجبات',
        description: `تم اقتراح ${successes.length} واجب موثق من أصل ${units.length} وحدة`,
      })
      if (failures.length) {
        await alertAction({
          title: 'تقرير تغطية الوحدات',
          description: `تم الاحتفاظ بالواجبات الناجحة. الوحدات غير المغطاة:\n${failures.join('\n')}`,
          confirmLabel: 'فهمت', tone: 'warning',
        })
      }
    } catch (error: any) {
      if (!isCurrent()) return
      await alertAction({ title: 'تعذر قراءة وحدات الفصل', description: String(error?.message || error), tone: 'warning' })
    } finally {
      if (assignmentGenerationRef.current === generation) setSuggestingAssignments(false)
    }
  }

  const applyAssignmentSuggestionToForm = (s: AssignmentSuggestion) => {
    setAssignmentForm({
      id: '',
      unitId: s.unitId || '',
      sourceKnowledgeIds: s.sourceKnowledgeIds || null,
      title: s.title,
      description: s.description,
      semester: String(s.semester || 1),
      type: s.type || 'CASE_STUDY',
      points: String(s.points || 15),
      weight: String(s.weight || 0),
      dueDays: s.semester === 3 || !s.unitId ? '14' : '',
      dueAt: '',
      rubric: s.rubric || '',
      status: 'PUBLISHED',
    })
  }

  const addAssignmentSuggestion = async (s: AssignmentSuggestion): Promise<boolean> => {
    if (!programId) return false
    setSavingAssignment(true)
    try {
      await api('/api/admin/assignments', {
        method: 'POST',
        body: JSON.stringify({
          programId,
          unitId: s.unitId || null,
          sourceKnowledgeIds: s.sourceKnowledgeIds || null,
          title: s.title,
          description: s.description,
          semester: s.semester,
          type: s.type,
          points: s.points,
          weight: s.weight,
          dueDays: s.semester === 3 || !s.unitId ? 14 : null,
          dueAt: null,
          rubric: s.rubric,
          status: 'PUBLISHED',
        }),
      })
      // هوية الاقتراح مستقرة: الوحدة + العنوان معًا. عنوان مكرر لوحدة أخرى
      // لا يُعلَّم مضافًا ولا يُتخطى عند «إضافة الكل».
      setAssignmentSuggestions((prev) => prev.map((x) => (x.unitId || '') === (s.unitId || '') && x.title === s.title ? { ...x, added: true } : x))
      await loadProgramData(programId, true)
      toast({ title: 'تم إضافة الواجب المقترح', description: s.title })
      return true
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
      return false
    } finally {
      setSavingAssignment(false)
    }
  }

  const addAllAssignmentSuggestions = async () => {
    const list = assignmentSuggestions.filter((s) => !s.added)
    if (!list.length) return
    let saved = 0
    const failedTitles: string[] = []
    for (const s of list) {
      if (await addAssignmentSuggestion(s)) saved++
      else failedTitles.push(s.title)
    }
    if (!failedTitles.length) {
      toast({ title: 'تمت إضافة الواجبات المقترحة', description: `أُضيف ${saved} واجب بنجاح` })
    } else {
      await alertAction({
        title: 'اكتملت الإضافة جزئياً',
        description: `أُضيف ${saved} من ${list.length} واجب. لم يُحفظ: ${failedTitles.join('، ')}.\nالواجبات الناجحة لن تُضاف من جديد؛ أعد الضغط على «إضافة الكل» لمحاولة الفاشلة فقط.`,
        confirmLabel: 'فهمت', tone: 'warning',
      })
    }
  }

  const editAssignment = (a: AssignmentRow) => {
    setAssignmentForm({
      id: a.id,
      unitId: a.unitId || '',
      sourceKnowledgeIds: a.sourceKnowledgeIds || null,
      title: a.title,
      description: a.description,
      semester: String(a.semester || 1),
      type: a.type || 'REPORT',
      points: String(a.points || 10),
      weight: String(a.weight || 0),
      dueDays: a.dueDays ? String(a.dueDays) : '',
      dueAt: a.dueAt ? String(a.dueAt).slice(0, 10) : '',
      rubric: a.rubric || '',
      status: a.status || 'PUBLISHED',
    })
  }

  const saveAssignment = async () => {
    if (!programId) return
    if (!assignmentForm.title.trim() || !assignmentForm.description.trim()) {
      toast({ title: 'تنبيه', description: 'اكتب عنوان الواجب ووصفه قبل الحفظ', variant: 'destructive' })
      return
    }
    setSavingAssignment(true)
    try {
      await api('/api/admin/assignments', {
        method: 'POST',
        body: JSON.stringify({ ...assignmentForm, programId }),
      })
      resetAssignmentForm()
      await loadProgramData(programId, true)
      toast({ title: 'تم حفظ الواجب', description: 'ظهر الواجب ضمن خطة الطالب الفصلية ويمكن للطلاب تسليمه من بوابتهم' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setSavingAssignment(false)
    }
  }

  const deleteAssignment = async (id: string) => {
    if (!programId || !(await askAdminConfirm({ title: 'حذف واجب وتسليماته', description: 'سيتم حذف هذا الواجب وكل تسليمات الطلاب المرتبطة به. هذا الإجراء نهائي.', confirmLabel: 'حذف الواجب', danger: true }))) return
    try {
      await api(`/api/admin/assignments?id=${id}`, { method: 'DELETE' })
      await loadProgramData(programId, true)
      toast({ title: 'تم حذف الواجب' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    }
  }

  const gradeSubmission = (submission: AssignmentSubmissionRow, assignment: AssignmentRow) => {
    setGradingAiDraft(null)
    setGradingDialog({
      mode: 'GRADE',
      submission,
      assignment,
      score: submission.score != null ? String(submission.score) : '',
      feedback: submission.feedback || '',
    })
  }

  const requestAssignmentRevision = (submission: AssignmentSubmissionRow, assignment?: AssignmentRow) => {
    const ownerAssignment = assignment || assignments.find((a) => a.submissions.some((s) => s.id === submission.id))
    if (!ownerAssignment) return
    setGradingAiDraft(null)
    setGradingDialog({
      mode: 'REVISION',
      submission,
      assignment: ownerAssignment,
      score: submission.score != null ? String(submission.score) : '',
      feedback: submission.feedback || '',
    })
  }

  // تحليل الذكاء للأدمن: نفس نقطة التحليل التي يستخدمها المشرف البشري
  // (مسودة فقط، لا حفظ ولا إرسال قبل اعتماد الأدمن عبر submitGradingDialog الحالي).
  const analyzeGradingDialog = async () => {
    if (!gradingDialog) return
    setGradingAiAnalyzing(true)
    try {
      const data = await api('/api/supervisor/assignments', {
        method: 'POST',
        body: JSON.stringify({ action: 'analyze', submissionId: gradingDialog.submission.id }),
      })
      setGradingAiDraft(data)
      setGradingDialog((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          score: prev.mode === 'GRADE' && data?.draft?.score != null ? String(data.draft.score) : prev.score,
          feedback: data?.draft?.feedback || prev.feedback,
        }
      })
      toast({ title: 'عُبئت المسودة بالذكاء', description: 'راجع الدرجة والملاحظة وعدّلهما قبل الاعتماد — لم يُحفظ شيء ولم يُرسل للطالب بعد.' })
    } catch (error) {
      toast({ title: 'تعذر التحليل بالذكاء', description: error instanceof Error ? error.message : 'حاول لاحقاً أو صحّح يدوياً.', variant: 'destructive' })
    } finally {
      setGradingAiAnalyzing(false)
    }
  }

  const submitGradingDialog = async () => {
    if (!programId || !gradingDialog) return
    const { mode, submission, assignment } = gradingDialog
    const parsedScore = Number(gradingDialog.score)
    const feedback = gradingDialog.feedback.trim()
    if (mode === 'GRADE' && (gradingDialog.score.trim() === '' || !Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > assignment.points)) {
      toast({ title: 'درجة غير صالحة', description: `أدخل درجة بين 0 و ${assignment.points}.`, variant: 'destructive' })
      return
    }
    if (mode === 'REVISION' && feedback.length < 8) {
      toast({ title: 'ملاحظة التعديل مطلوبة', description: 'اكتب سبباً واضحاً للطالب قبل طلب التعديل.', variant: 'destructive' })
      return
    }
    setGradingSubmissionId(submission.id)
    try {
      const saved = await api<{ submission: { score: number | null } }>('/api/admin/assignments', {
        method: 'PATCH',
        body: JSON.stringify({
          submissionId: submission.id,
          expectedSubmittedAt: submission.submittedAt,
          score: mode === 'GRADE' ? String(parsedScore) : undefined,
          feedback,
          status: mode === 'GRADE' ? 'GRADED' : 'NEEDS_REVISION',
        }),
      })
      if (mode === 'GRADE' && saved.submission?.score !== parsedScore) throw new Error('الدرجة المحفوظة لا تطابق الدرجة المدخلة')
      toast({ title: mode === 'GRADE' ? 'تم حفظ درجة الواجب' : 'تم طلب تعديل الواجب', description: mode === 'GRADE' ? `${submission.studentName || 'الطالب'} — ${parsedScore}/${assignment.points}` : undefined })
      setGradingDialog(null)
      try {
        await loadProgramData(programId, true)
        if (adminRoster && adminRoster.students.some(student => student.assignments.some(item => item.submissionId === submission.id))) {
          await loadAdminRoster(adminRosterPage)
        }
      } catch {
        toast({ title: 'حُفظت الدرجة لكن تعذر تحديث القائمة', description: 'حدّث الصفحة لرؤية النتيجة الجديدة.', variant: 'destructive' })
      }
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setGradingSubmissionId(null)
    }
  }

  const suggest = async () => {
    if (!programId) return
    setSuggesting(true)
    setSuggestions([])
    try {
      const d = await api<{ suggestions: Suggestion[] }>('/api/admin/books/suggest', {
        method: 'POST',
        body: JSON.stringify({ programId }),
      })
      setSuggestions(d.suggestions)
      const directCount = d.suggestions.filter((s) => s.linkType === 'DIRECT_READABLE' || (s.link && s.linkType !== 'CATALOG_SEARCH')).length
      toast({
        title: 'اقتراحات خبير الذكاء الاصطناعي جاهزة',
        description: `${d.suggestions.length} كتاباً مقترحاً وفق واقع التخصص — ${directCount} منها تحمل رابط قراءة مباشر قابل للاختبار`,
      })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setSuggesting(false)
    }
  }

  const suggestAll = async () => {
    const pending = suggestions.filter((x) => !x.added)
    const withoutDirect = pending.filter((x) => !x.link || x.linkType === 'CATALOG_SEARCH' || x.linkType === 'MISSING_DIRECT_LINK')
    if (withoutDirect.length > 0) {
      const ok = await askAdminConfirm({
        title: 'كتب بلا رابط قراءة مباشر',
        description: `يوجد ${withoutDirect.length} كتاباً بلا رابط قراءة مباشر. ستُضاف كمراجع مقررة فقط ولن تدخل بنك المعرفة أو الامتحانات حتى ترفع ملفاتها أو تضيف روابط PDF/TXT/HTML مفتوحة.`,
        confirmLabel: 'إضافة كمراجع فقط',
      })
      if (!ok) return
    }
    for (const s of pending) {
      await addBook(s)
      setSuggestions((prev) => prev.map((x) => (x.title === s.title ? { ...x, added: true } : x)))
    }
    toast({ title: 'تمت إضافة كل الكتب المقترحة' })
  }

  const generateExam = async () => {
    if (!programId) return
    if (books.length === 0) {
      toast({ title: 'لا يمكن التوليد', description: 'أضف كتباً مقررة للتخصص أولاً — يدوياً أو من اقتراحات خبير الذكاء الاصطناعي', variant: 'destructive' })
      return
    }
    const sem = genSemester === '2' ? 2 : 1
    const semLabel = sem === 2 ? 'الفصل الثاني' : 'الفصل الأول'
    const generatingExam = exams.find((e) => e.semester === sem && e.status === 'GENERATING') || exams.find((e) => e.status === 'GENERATING')
    const failedExam = exams.find((e) => e.semester === sem && (e.status === 'FAILED' || e.status === 'PAUSED'))
    const confirmText = generatingExam
      ? `يوجد امتحان عالق حالياً وفيه ${generatingExam.questionCount} سؤالاً. سأحرك التوليد الآن، وإذا كان صفر أسئلة سيتم إنشاء دفعة أولية فوراً ثم يكمل من حيث توقف. متابعة؟`
      : failedExam
        ? `يوجد امتحان فاشل سابقاً لهذا الفصل وفيه ${failedExam.questionCount} سؤالاً محفوظاً. سيستكمل خبير الذكاء الاصطناعي التوليد من حيث توقف دون حذف الأسئلة السابقة. متابعة؟`
        : `سيولّد خبير الذكاء الاصطناعي امتحان ${semLabel} (${books.length} كتاب مقرر متاح) بعدد كبير من الأسئلة المتنوعة ومدة لا تقل عن ساعتين، ثم تمرّ الأسئلة على مراجعتك قبل النشر. التوليد يستغرق عدة دقائق. متابعة؟`
    if (!(await askAdminConfirm({ title: `توليد امتحان ${semLabel}`, description: confirmText, confirmLabel: 'بدء التوليد' }))) return
    setGenerating(true)
    try {
      const d = await api<{ ok?: boolean; error?: string; examId: string; booksCount: number; resumed?: boolean; existingQuestions?: number }>('/api/admin/program-exams/generate', {
        method: 'POST',
        body: JSON.stringify({ programId, semester: sem }),
      })
      if (d.ok === false) throw new Error(d.error || 'تعذر توليد الامتحان')
      toast({
        title: d.resumed ? 'تم استكمال التوليد' : 'بدأ التوليد',
        description: d.resumed
          ? `سيكمل من السؤال ${(d.existingQuestions || failedExam?.questionCount || 0) + 1} دون حذف الأسئلة السابقة — تابع الحالة بالأسفل`
          : `بدأ تجميع ${semLabel} من بنك الأسئلة الموثق وبنك المعرفة V2 حتى 80 سؤالًا؛ سيجري توليد النقص بالدفعات والتحقق من الأدلة — تابع العدد والحالة بالأسفل`,
      })
      await loadProgramData(programId, true)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setGenerating(false)
    }
  }

  const resumeExam = async (exam: ExamRow) => {
    if (!programId) return
    setExamKickFailures((prev) => {
      if (!prev[exam.id]) return prev
      const next = { ...prev }
      delete next[exam.id]
      return next
    })
    const semLabel = exam.semester === 2 ? 'الفصل الثاني' : 'الفصل الأول'
    if (!(await askAdminConfirm({ title: `استكمال توليد ${semLabel}`, description: `سيستكمل خبير الذكاء الاصطناعي التوليد من حيث توقف، وسيحافظ على ${exam.questionCount} سؤالاً موجوداً حالياً.`, confirmLabel: 'استكمال التوليد' }))) return
    setGenerating(true)
    try {
      const d = await api<{ ok?: boolean; error?: string; examId: string; booksCount: number; existingQuestions?: number; requiredQuestions?: number; resumed?: boolean }>('/api/admin/program-exams/generate', {
        method: 'POST',
        body: JSON.stringify({ examId: exam.id }),
      })
      if (d.ok === false) throw new Error(d.error || 'تعذر استكمال توليد الامتحان')
      toast({
        title: d.resumed ? 'تم استكمال التوليد' : 'بدأ التوليد',
        description: `سيكمل من السؤال ${(d.existingQuestions || exam.questionCount) + 1} دون حذف الأسئلة السابقة — تابع الحالة بالأسفل`,
      })
      await loadProgramData(programId, true)
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setGenerating(false)
    }
  }

  const stopExam = async (exam: ExamRow) => {
    if (!programId) return
    const msg = exam.questionCount > 0
      ? `سيتم إيقاف التوليد الآن، وستبقى ${exam.questionCount} سؤالاً محفوظة وتتحول مباشرة إلى مراجعة الإدارة للتعديل/الاعتماد/الحذف. متابعة؟`
      : 'سيتم إيقاف التوليد الآن. لم تُحفظ أي أسئلة بعد، ويمكنك استكماله لاحقاً من زر الاستكمال. متابعة؟'
    if (!(await askAdminConfirm({ title: 'إيقاف توليد الامتحان', description: msg, confirmLabel: 'إيقاف التوليد', danger: exam.questionCount === 0 }))) return
    setStoppingExamId(exam.id)
    try {
      const d = await api<{ ok: boolean; status: string; questionCount: number; totalPoints: number }>('/api/admin/program-exams/generate', {
        method: 'POST',
        body: JSON.stringify({ examId: exam.id, action: 'stop' }),
      })
      toast({
        title: 'تم إيقاف التوليد',
        description: d.questionCount > 0
          ? `تم حفظ ${d.questionCount} سؤالاً وتحويل الامتحان إلى مراجعة الإدارة`
          : 'تم إيقاف التوليد قبل حفظ أي سؤال',
      })
      await loadProgramData(programId, true)
      if (d.questionCount > 0) setReviewingExam({ id: exam.id, title: exam.title })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message || 'تعذر إيقاف التوليد', variant: 'destructive' })
    } finally {
      setStoppingExamId(null)
    }
  }

  const deleteExam = async (id: string) => {
    if (!(await askAdminConfirm({ title: 'حذف اختبار شامل', description: 'سيتم حذف هذا الاختبار وكل أسئلته ومحاولات الطلاب المرتبطة به. هذا الحذف نهائي.', confirmLabel: 'حذف الاختبار', danger: true }))) return
    try {
      await api(`/api/admin/program-exams?id=${id}`, { method: 'DELETE' })
      setExams((prev) => prev.filter((e) => e.id !== id))
      toast({ title: 'تم حذف الاختبار' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    }
  }

  const hasGeneratingExam = exams.some((e) => e.status === 'GENERATING')
  const activeUnitQuestionRows = unitQuestions ? unitQuestions.questions[unitQuestionsTab] || [] : []
  const draftPendingCount = unitQuestions?.exam?.status === 'DRAFT' ? unitQuestions.counts.PENDING_REVIEW : 0

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" />
      </div>
    )
  }

  return (
    <div className="mt-4 space-y-5">
      {/* اختيار البرنامج */}
      <Card className="border-[#0f2b46]/10">
        <CardContent className="p-5">
          <Label className="mb-3 block text-xs font-black text-[#0f2b46]">اختر الدرجة ثم التخصص لإدارة الكتب والاختبارات</Label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="curriculum-program-degree" className="text-[10px] font-black text-slate-500">نوع البرنامج / الدرجة</Label>
              <Select
                value={selectedCategory}
                onValueChange={(v) => {
                  invalidateAssignmentGeneration()
                  setSuggestingAssignments(false)
                  setAssignmentSuggestionProgress('')
                  setSelectedCategory(v)
                  setProgramId('')
                  setBooks([])
                  setExams([])
                  setAssignments([])
                  setAssignmentSuggestions([])
                  setKnowledgeItems([])
                  setKnowledgeStats({})
                  setProgramReadiness(null)
                  setCurriculumUnits([])
                  setQuestionBankStats(null)
                  setQuestionBankItems([])
                  setStudyGuides([])
                  setSuggestions([])
                }}
              >
                <SelectTrigger id="curriculum-program-degree" className="h-11 min-w-0 w-full max-w-full text-sm font-bold">
                  <SelectValue placeholder="اختر: ماجستير / دكتوراه / دبلوم" />
                </SelectTrigger>
                <SelectContent>
                  {availableCategories.map((c) => (
                    <SelectItem key={c} value={c}>{CAT_AR[c] || c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="curriculum-program-specialty" className="text-[10px] font-black text-slate-500">
                {selectedCategory === 'MASTERS' || selectedCategory === 'DOCTORATE' ? 'التخصص' : 'البرنامج / الدبلوم'}
              </Label>
              <Select
                value={programId}
                disabled={!selectedCategory}
                onValueChange={(v) => { invalidateAssignmentGeneration(); setSuggestingAssignments(false); setAssignmentSuggestions([]); setAssignmentSuggestionProgress(''); setProgramId(v); setSuggestions([]); loadProgramData(v) }}
              >
                <SelectTrigger id="curriculum-program-specialty" className="h-11 min-w-0 w-full max-w-full text-sm font-bold">
                  <SelectValue placeholder={selectedCategory ? 'اختر التخصص...' : 'اختر الدرجة أولاً'} />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {filteredPrograms.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {(p.category === 'MASTERS' || p.category === 'DOCTORATE') ? (p.specialty || p.titleAr) : p.titleAr}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {selectedProgram && (
            <div className="mt-3 rounded-xl border border-[#c9a227]/30 bg-[#f7edd0]/40 p-3 text-[11px] font-bold leading-relaxed text-[#0f2b46]">
              الكتب والامتحانات ستُربط تحديداً بـ «{selectedProgram.titleAr}». عند اقتراح الكتب سيستخدم الذكاء هذا التخصص، وليس برنامجاً عاماً باسم كافة التخصصات.
            </div>
          )}
        </CardContent>
      </Card>

      {programId && (
        <>
        {programReadiness && (
          <Card className="border-emerald-100 bg-emerald-50/40">
            <CardContent className="p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-black text-[#0f2b46]">جاهزية البرنامج الأكاديمية</h2>
                  <p className="mt-1 text-xs font-bold text-slate-500">بطاقة دائمة للبرنامج المحدد، سواء ظهر في مركز الجودة أم كان معتمداً وجاهزاً.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge className={programReadiness.isCurriculumReady ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                    {programReadiness.isCurriculumReady ? 'جاهز ومعتمد' : 'يحتاج متابعة'}
                  </Badge>
                  <Badge className={programReadiness.registrationStatus === 'OPEN' ? 'bg-blue-100 text-blue-700 hover:bg-blue-100' : 'bg-slate-100 text-slate-700 hover:bg-slate-100'}>
                    التسجيل: {programReadiness.registrationStatus === 'OPEN' ? 'مفتوح' : 'مغلق'}
                  </Badge>
                  <Button size="sm" variant="outline" disabled={readinessLoading} onClick={refreshProgramReadiness} className="bg-white text-xs font-black">
                    {readinessLoading ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                    تحديث الجاهزية
                  </Button>
                  <Button type="button" size="sm" variant="ghost" aria-expanded={readinessOpen} aria-controls="program-readiness-details" onClick={() => setReadinessOpen((v) => !v)} className="text-xs font-black text-[#0f2b46]">
                    <ChevronDown className={`ml-1 h-3.5 w-3.5 transition-transform ${readinessOpen ? 'rotate-180' : ''}`} />
                    {readinessOpen ? 'طي التفاصيل' : 'عرض التفاصيل'}
                  </Button>
                </div>
              </div>
              <div id="program-readiness-details" hidden={!readinessOpen}>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600 ring-1 ring-emerald-100">الكتب<br /><span className="text-lg text-[#0f2b46]">{programReadiness.counts.books}/{programReadiness.targets.books}</span></div>
                <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600 ring-1 ring-emerald-100">الوحدات<br /><span className="text-lg text-[#0f2b46]">{programReadiness.counts.units}/{programReadiness.targets.units}</span></div>
                <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600 ring-1 ring-emerald-100">أهداف الوحدات<br /><span className="text-lg text-[#0f2b46]">{programReadiness.counts.unitsWithObjectives}/{programReadiness.counts.units || 0}</span></div>
                <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600 ring-1 ring-emerald-100">بنك المعرفة القابل للاستخدام<br /><span className="text-lg text-[#0f2b46]">{programReadiness.counts.knowledgeItems}</span>{programReadiness.counts.storedKnowledgeItems != null && <span className="text-slate-500"> من {programReadiness.counts.storedKnowledgeItems} محفوظ</span>}</div>
                <div className="rounded-xl bg-white p-3 text-xs font-black text-slate-600 ring-1 ring-emerald-100">الاختبارات/الواجبات<br /><span className="text-lg text-[#0f2b46]">{programReadiness.counts.assessments}/{programReadiness.targets.assessments}</span></div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {Object.entries(programReadiness.checks).map(([key, ok]) => (
                  <span key={key} className={`rounded-full px-2 py-1 text-[10px] font-black ${ok ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                    {ok ? '✓' : '×'} {key === 'description' ? 'الوصف الأكاديمي' : key === 'admissionRules' ? 'قواعد القبول' : key === 'semesters' ? 'عدد الفصول' : key === 'booksPerSemester' ? 'كتاب لكل فصل' : key === 'units' ? 'الوحدات' : key === 'unitObjectives' ? 'أهداف الوحدات' : key === 'knowledge' ? 'بنك المعرفة' : key === 'assessments' ? 'اختبار/واجب' : key === 'manualApproval' ? 'اعتماد الإدارة' : key}
                  </span>
                ))}
              </div>
              </div>
            </CardContent>
          </Card>
        )}
        <Tabs id="admin-books-workspace" value={workspaceTab} onValueChange={setWorkspaceTab} dir="rtl" className="space-y-4">
          <div className="sticky top-2 z-20 rounded-2xl border border-[#0f2b46]/10 bg-white/95 p-3 shadow-sm backdrop-blur">
            <p className="mb-2 text-[10px] font-black text-slate-500">مساحة العمل الأكاديمية — اختر الباب المطلوب بدل التمرير الطويل</p>
            <TabsList className="flex h-auto w-full flex-wrap gap-1 bg-transparent p-0">
              <TabsTrigger value="overview" className="text-[10px] font-black sm:text-xs"><ClipboardList className="ml-1 h-3.5 w-3.5" /> نظرة عامة</TabsTrigger>
              <TabsTrigger value="books" className="text-[10px] font-black sm:text-xs"><BookMarked className="ml-1 h-3.5 w-3.5" /> الكتب/الإضافة/AI ({books.length})</TabsTrigger>
              <TabsTrigger value="knowledge" className="text-[10px] font-black sm:text-xs"><Layers className="ml-1 h-3.5 w-3.5" /> بنك المعرفة ({displayKnowledgeItems.length})</TabsTrigger>
              <TabsTrigger value="units" className="text-[10px] font-black sm:text-xs"><Layers className="ml-1 h-3.5 w-3.5" /> الوحدات ({curriculumUnits.length})</TabsTrigger>
              <TabsTrigger value="guides" className="text-[10px] font-black sm:text-xs"><FileText className="ml-1 h-3.5 w-3.5" /> أدلة الدراسة ({displayStudyGuides.length})</TabsTrigger>
              <TabsTrigger value="assignments" className="text-[10px] font-black sm:text-xs"><FileCheck2 className="ml-1 h-3.5 w-3.5" /> الواجبات ({assignments.length})</TabsTrigger>
              <TabsTrigger value="grading" className="text-[10px] font-black sm:text-xs"><CheckCircle2 className="ml-1 h-3.5 w-3.5" /> مركز التصحيح ({pendingGradingCount})</TabsTrigger>
              <TabsTrigger value="exams" className="text-[10px] font-black sm:text-xs"><ClipboardList className="ml-1 h-3.5 w-3.5" /> الامتحانات ({exams.length})</TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="overview" className="mt-0 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center"><BookMarked className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{books.length}</p><p className="text-[10px] font-bold text-slate-500">كتب مقررة</p></CardContent></Card>
              <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center"><Layers className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{displayKnowledgeItems.length}</p><p className="text-[10px] font-bold text-slate-500">عناصر معرفة نظيفة</p></CardContent></Card>
              <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center"><FileText className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{displayStudyGuides.length}</p><p className="text-[10px] font-bold text-slate-500">أدلة دراسة نظيفة</p></CardContent></Card>
              <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center"><FileCheck2 className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{assignments.length}</p><p className="text-[10px] font-bold text-slate-500">واجبات</p></CardContent></Card>
              <Card className="border-[#0f2b46]/10"><CardContent className="p-4 text-center"><ClipboardList className="mx-auto mb-2 h-5 w-5 text-[#a8841a]" /><p className="text-2xl font-black text-[#0f2b46]">{exams.length}</p><p className="text-[10px] font-bold text-slate-500">امتحانات</p></CardContent></Card>
            </div>

          {academicPlanPreview && (
            <Card className="border-[#c9a227]/35 bg-[#fffaf0]">
              <CardContent className="p-5 sm:p-6">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <ClipboardList className="h-4.5 w-4.5 text-[#a8841a]" />
                    مصفوفة الخطة الدراسية لهذا التخصص
                  </h2>
                  <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{academicPlanPreview.academicTitle}</Badge>
                </div>
                <div className="grid gap-3 lg:grid-cols-3">
                  {academicPlanPreview.termPlans.map((term) => (
                    <div key={term.id} className="rounded-2xl bg-white p-3 text-[11px] font-bold leading-5 text-slate-600 shadow-sm ring-1 ring-[#0f2b46]/10">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="font-black text-[#0f2b46]">{term.title}</p>
                        <span className="rounded-full bg-[#f7edd0] px-2 py-0.5 font-black text-[#a8841a]">{term.weight}%</span>
                      </div>
                      <p className="mb-2">{term.description}</p>
                      <div className="rounded-xl bg-slate-50 p-2">
                        <p className="font-black text-[#0f2b46]">كتب الفصل</p>
                        {term.requiredBooks.length ? term.requiredBooks.slice(0, 3).map((b) => <p key={`${term.id}-${b.title}`}>• {b.title}</p>) : <p>لم تُربط كتب لهذا الفصل بعد.</p>}
                      </div>
                      <div className="mt-2 rounded-xl bg-slate-50 p-2">
                        <p className="font-black text-[#0f2b46]">مخرجات/مهارات/واجبات</p>
                        <p>{term.learningOutcomes.slice(0, 2).join(' ')}</p>
                        <p className="text-[#a8841a]">{term.requiredSkills.slice(0, 4).join(' · ')}</p>
                        <p>{term.assignments.slice(0, 2).join(' · ')}</p>
                      </div>
                      <div className="mt-2 rounded-xl bg-slate-50 p-2">
                        <p className="font-black text-[#0f2b46]">امتحانات وتقييم</p>
                        {term.exams.length ? term.exams.map((e) => <p key={`${term.id}-${e.title}`} className="text-emerald-700">• {e.title} {e.questionCount ? `(${e.questionCount} سؤال)` : ''}</p>) : <p className="text-amber-700">لا يوجد امتحان لهذا الفصل بعد.</p>}
                        <p className="mt-1 text-[#0f2b46]">{term.finalEvaluation}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
          </TabsContent>

          <TabsContent value="knowledge" className="mt-0 space-y-4">
          {/* بنك المعرفة الأكاديمي */}
          <Card className="border-[#c9a227]/35 bg-gradient-to-br from-white to-[#fffaf0]">
            <CardContent className="p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <Layers className="h-4.5 w-4.5 text-[#a8841a]" />
                    بنك المعرفة الأكاديمي ({displayKnowledgeItems.length})
                  </h2>
                  <p className="mt-1 max-w-3xl text-[11px] font-bold leading-5 text-slate-500">
                    هذه هي المرحلة الثانية: تحويل الكتب إلى مفاهيم ونظريات وحالات ومنهجيات وبذور أسئلة. الامتحانات والمشرف الذكي يستخدمون هذه المعرفة بدلاً من الاعتماد على نص خام أو أسئلة عامة.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={sanitizeKnowledge} disabled={sanitizingKnowledge || knowledgeItems.length === 0} variant="outline" className="border-amber-300 text-xs font-black text-amber-700">
                    {sanitizingKnowledge ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <AlertTriangle className="ml-2 h-4 w-4" />}
                    تصحيح بالقواعد (حذف الفارغ فقط)
                  </Button>
                  {knowledgeRepairProgress && <p role="status" aria-live="polite" className="max-w-sm rounded-xl bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900">{knowledgeRepairProgress}</p>}
                  <Button onClick={rebuildKnowledge} disabled={rebuildingKnowledge || books.length === 0} className="bg-[#0f2b46] text-xs font-black text-[#e0b83a] hover:bg-[#12365c]">
                    {rebuildingKnowledge ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <RefreshCw className="ml-2 h-4 w-4" />}
                    بناء/تحديث بنك المعرفة
                  </Button>
                </div>
              </div>

              {hiddenKnowledgeItemsCount > 0 && (
                <div className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[11px] font-bold leading-5 text-amber-800">
                  تم إخفاء {hiddenKnowledgeItemsCount} عنصر يبدو مشوّهًا أو مختلط اللغة من العرض فقط، دون حذفه من القاعدة. «تصحيح بالقواعد» يصلح الأخطاء البسيطة ويحذف الفارغ بالكامل فقط؛ و«تصحيح بالذكاء» مهمة خلفية اختيارية تعتمد على نص الكتاب وتترك ما لا يمكن إثباته للمراجعة.
                </div>
              )}

              <div className="mb-3 rounded-2xl border border-slate-200 bg-white p-3 ring-1 ring-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-black text-[#0f2b46]">المراجعة اليدوية للعناصر المشوّهة</p>
                    <p className="mt-1 max-w-3xl text-[11px] font-bold leading-5 text-slate-500">عناصر تركها «تصحيح بالقواعد» والتصحيح الذكي دون تعديل جزئي. صحّح النصوص الثلاثة كاملة من نص الكتاب، ويُحفظ التصحيح على نفس العنصر دون تغيير مرجعه.</p>
                  </div>
                  <Button size="sm" variant="outline" className="h-8 text-[11px]" disabled={manualReviewBulkAiBusy || manualReviewLoading || !programId} onClick={() => aiFillAllManualReview()}>
                    {manualReviewBulkAiBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                    تكليف الذكاء للكل
                  </Button>
                  <Button size="sm" variant="outline" className="h-8 text-[11px]" disabled={manualReviewLoading || !programId} onClick={async () => { setManualReviewOpen(true); if (manualReviewItems.length === 0) await loadManualReview(null) }}>
                    {manualReviewLoading && <Loader2 className="ml-2 h-4 w-4 animate-spin" />}
                    عرض عناصر المراجعة
                  </Button>
                </div>
                {manualReviewOpen && (
                  <div className="mt-3 space-y-3">
                    {manualReviewError && <p className="rounded-xl bg-red-50 p-2 text-[11px] font-bold text-red-700">{manualReviewError}</p>}
                    {manualReviewItems.length === 0 && !manualReviewLoading && <p className="text-[11px] font-bold text-slate-500">لا توجد عناصر بانتظار المراجعة اليدوية لهذا البرنامج.</p>}
                    {manualReviewItems.map((item) => (
                      <div key={item.id} className="rounded-xl border border-slate-100 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className={item.reason === 'SOURCE_UNVERIFIED' ? 'border-red-300 text-xs text-red-700' : 'border-amber-300 text-xs text-amber-700'}>
                            {item.reason === 'SOURCE_UNVERIFIED' ? 'المصدر غير موثّق' : 'النص يحتاج تصحيحاً'}
                          </Badge>
                          {item.bookTitle && <span className="text-[11px] font-bold text-slate-500">{item.bookTitle}</span>}
                          {item.pageStart != null && item.pageEnd != null && <span className="text-[11px] text-slate-500">صفحات {item.pageStart}–{item.pageEnd}</span>}
                        </div>
                        {manualReviewEditingId === item.id ? (
                          <div className="mt-2 space-y-2">
                            <div>
                              <Label className="text-[11px]">العنوان</Label>
                              <Input value={manualReviewForm.title} onChange={(e) => setManualReviewForm((f) => ({ ...f, title: e.target.value }))} dir="rtl" className="bg-white" />
                            </div>
                            <div>
                              <Label className="text-[11px]">الشرح</Label>
                              <Textarea value={manualReviewForm.summary} onChange={(e) => setManualReviewForm((f) => ({ ...f, summary: e.target.value }))} rows={3} dir="rtl" className="bg-white" />
                            </div>
                            <div>
                              <Label className="text-[11px]">المقتطف (يجب أن يكون جزءًا حرفيًا من مقطع الكتاب)</Label>
                              <Textarea value={manualReviewForm.excerpt} onChange={(e) => setManualReviewForm((f) => ({ ...f, excerpt: e.target.value }))} rows={3} dir="rtl" className="bg-white" />
                            </div>
                            {item.sourceValid && item.sourceTextPreview && (
                              <details className="rounded-lg bg-slate-50 p-2">
                                <summary className="cursor-pointer text-[11px] font-black text-slate-600">عرض نص المقطع الأصلي</summary>
                                <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-5 text-slate-600">{item.sourceTextPreview}</p>
                              </details>
                            )}
                            {item.sourceValid && (
                              <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-2">
                                <p className="text-[11px] font-black text-slate-700">إصلاح كلمات المقطع الأصلي</p>
                                <p className="mt-1 text-[11px] leading-5 text-slate-500">إذا كان نص المقطع نفسه مشوّهًا، لا يمكن حفظ تصحيح العنصر. أصلح كلمات المقطع أولًا — بالقواعد أو يدويًا — ثم انسخ المقطع الصحيح في حقل المقتطف.</p>
                                {!chunkRepairPreview[item.id] ? (
                                  <Button size="sm" variant="outline" className="mt-2 h-8 text-[11px]" disabled={chunkRepairBusyId !== null || manualReviewSaving} onClick={() => previewChunkRepair(item)}>
                                    {chunkRepairBusyId === item.id && <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" />}
                                    إصلاح كلمات المقطع
                                  </Button>
                                ) : (
                                  <div className="mt-2 space-y-2">
                                    {chunkRepairPreview[item.id].replacements > 0 ? (
                                      <div>
                                        <p className="text-[11px] font-bold text-slate-700">القواعد وجدت {chunkRepairPreview[item.id].replacements} كلمة مشوّهة:</p>
                                        <ul className="mt-1 space-y-1">
                                          {chunkRepairPreview[item.id].changes.slice(0, 8).map((change, i) => (
                                            <li key={i} className="break-words text-[11px] leading-5 text-slate-600">
                                              <span className="font-black text-red-700">{change.before}</span>
                                              {' → '}
                                              <span className="font-black text-emerald-700">{change.after}</span>
                                              <span className="text-slate-500"> — {change.context}</span>
                                            </li>
                                          ))}
                                        </ul>
                                        {chunkRepairPreview[item.id].replacements > 8 && <p className="text-[11px] text-slate-500">…و{chunkRepairPreview[item.id].replacements - 8} كلمة أخرى.</p>}
                                        {chunkRepairPreview[item.id].stillBroken && <p className="font-bold text-amber-800">ما زالت في المقطع كلمات مشوّهة لا تصلحها القواعد؛ عدّلها يدويًا في الأسفل.</p>}
                                        <Button size="sm" className="mt-2 h-8 text-[11px]" disabled={chunkRepairBusyId !== null} onClick={() => confirmChunkRepair(item)}>
                                          اعتماد إصلاح القواعد
                                        </Button>
                                      </div>
                                    ) : (
                                      <p className="text-[11px] font-bold text-slate-600">القواعد لم تجد كلمة مشوّهة في هذا المقطع؛ عدّل النص يدويًا إن بقي فيه تشوه.</p>
                                    )}
                                    <div>
                                      <Label className="text-[11px]">تعديل نص المقطع يدويًا</Label>
                                      <Textarea value={chunkRepairManualText[item.id] || ''} onChange={(e) => setChunkRepairManualText((prev) => ({ ...prev, [item.id]: e.target.value }))} rows={6} dir="rtl" className="bg-white" />
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                      <Button size="sm" variant="outline" className="h-8 text-[11px]" disabled={chunkRepairBusyId !== null} onClick={() => saveChunkManualEdit(item)}>
                                        حفظ التعديل اليدوي للمقطع
                                      </Button>
                                      <Button size="sm" variant="ghost" className="h-8 text-[11px]" onClick={() => { setChunkRepairPreview((prev) => { const next = { ...prev }; delete next[item.id]; return next }) }}>
                                        إغلاق
                                      </Button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" variant="outline" disabled={manualReviewAiFillBusyId !== null || manualReviewSaving || !item.sourceValid} onClick={() => aiFillManualReview(item)}>
                                {manualReviewAiFillBusyId === item.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                                تكليف الذكاء
                              </Button>
                              <Button size="sm" disabled={manualReviewSaving || !item.sourceValid} onClick={() => saveManualReview(item)}>اعتماد التصحيح</Button>
                              <Button size="sm" variant="outline" onClick={() => setManualReviewEditingId(null)}>إلغاء</Button>
                            </div>
                            {!item.sourceValid && <p className="text-[11px] font-bold text-red-700">مصدر العنصر أو صفحاته غير موثقة؛ يلزم استعادة المصدر قبل اعتماد أي تصحيح.</p>}
                          </div>
                        ) : (
                          <div className="mt-2">
                            <p className="text-xs font-black text-[#0f2b46]">{item.title}</p>
                            <p className="mt-1 break-words text-[11px] leading-5 text-slate-600">{item.summary}</p>
                            <p className="mt-1 break-words text-[11px] leading-5 text-slate-500">{item.excerpt}</p>
                            <Button size="sm" variant="outline" className="mt-2 h-7 text-[11px]" onClick={() => { setManualReviewEditingId(item.id); setManualReviewForm({ title: item.title, summary: item.summary, excerpt: item.excerpt }) }}>تصحيح يدويًا</Button>
                          </div>
                        )}
                        {!item.sourceValid && (
                          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/40 p-2">
                            <Button size="sm" variant="outline" className="h-8 text-[11px]" disabled={sourceRecoveryBusyId !== null} onClick={() => inspectSourceCandidates(item)}>
                              {sourceRecoveryBusyId === item.id && <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" />}
                              البحث في الكتاب الأصلي عن المقتطف
                            </Button>
                            {sourceRecoveryEvidence[item.id] && (
                              <div className="mt-2 space-y-2 text-[11px] text-slate-700">
                                <p>تم فحص {sourceRecoveryEvidence[item.id].examinedChunks} مقطعًا محللًا من الكتاب نفسه.
                                  {sourceRecoveryEvidence[item.id].truncated ? ' البحث محدود بأول 500 مقطع؛ النتيجة غير شاملة.' : ''}</p>
                                {!sourceRecoveryEvidence[item.id].candidates.length && <p className="font-bold text-amber-800">لم تثبت مطابقة حرفية للمقتطف؛ العنصر محفوظ دون تغيير.</p>}
                                {sourceRecoveryEvidence[item.id].candidates.map((candidate) => (
                                  <details key={candidate.chunkId} className="rounded-lg border border-amber-200 bg-white p-2">
                                    <summary className="cursor-pointer font-bold">
                                      {candidate.matchLevel === 'FULL_EXCERPT' ? 'تطابق المقتطف كاملًا' : 'تطابق بداية المقتطف فقط — غير مؤكد'}
                                      {' '}· مقطع {candidate.chunkIndex} · صفحات {candidate.pageStart}–{candidate.pageEnd}
                                    </summary>
                                    <p className="mt-2 whitespace-pre-wrap break-words leading-6">{candidate.sourceTextPreview}</p>
                                    {candidate.matchLevel === 'FULL_EXCERPT' &&
                                      !sourceRecoveryEvidence[item.id].truncated &&
                                      sourceRecoveryEvidence[item.id].candidates.filter((match) => match.matchLevel === 'FULL_EXCERPT').length === 1 ? (
                                      <Button size="sm" variant="outline" className="mt-2 border-emerald-300 text-[11px] text-emerald-800"
                                        disabled={sourceRecoveryBusyId !== null} onClick={() => restoreOriginalSource(item, candidate)}>
                                        اعتماد ربط المصدر بعد مراجعة النص
                                      </Button>
                                    ) : (
                                      <p className="mt-2 font-bold text-red-700">تطابق غير كافٍ لاعتماد المصدر؛ لم نعدّل العنصر ولا نخمّن صفحاته.</p>
                                    )}
                                  </details>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                    {manualReviewHasMore && <Button size="sm" variant="outline" className="h-8 text-[11px]" disabled={manualReviewLoading} onClick={() => loadManualReview(manualReviewCursor)}>عرض المزيد</Button>}
                  </div>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-4">
                {Object.entries(displayKnowledgeStats).length ? Object.entries(displayKnowledgeStats).slice(0, 8).map(([cat, stat]) => (
                  <div key={cat} className="rounded-2xl bg-white p-3 text-center ring-1 ring-[#c9a227]/20">
                    <p className="text-[10px] font-black text-[#a8841a]">{knowledgeCategoryLabel(cat)}</p>
                    <p className="text-lg font-black text-[#0f2b46]">{stat.count}</p>
                    <p className="text-[10px] font-bold text-slate-400">أهمية {stat.avgImportance}%</p>
                  </div>
                )) : (
                  <div className="rounded-2xl bg-white p-4 text-center text-xs font-bold text-slate-500 ring-1 ring-[#c9a227]/20 sm:col-span-4">
                    لم يتم بناء بنك معرفة لهذا البرنامج بعد. أضف كتاباً ثم اضغط بناء/تحديث بنك المعرفة.
                  </div>
                )}
              </div>

              <div className="mt-4 grid gap-3 lg:grid-cols-[1fr_1.2fr]">
                <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-100">
                  <p className="mb-2 text-xs font-black text-[#0f2b46]">تحليل الكتب فردياً</p>
                  {programOutlineDraft.length > 0 && <div className="mb-3 rounded-lg border border-blue-200 bg-blue-50 p-2" dir="rtl"><p className="font-black text-[#0f2b46]">مسودة خطة وحدات البرنامج (عرض فقط — لا تنشئ وحدات)</p>{programOutlineDraft.map((section) => <p key={section.id} dir="rtl" className="mt-1 break-words text-[11px]">الفصل {section.semester ?? 'غير محدد — يحتاج مراجعة'} · <bdi dir="rtl">{section.bookTitle}</bdi> · <bdi dir="rtl">{section.title}</bdi> · صفحات <bdi dir="ltr">{section.pageStart ?? '؟'}–{section.pageEnd ?? '؟'}</bdi> · {section.itemsCount} عنصر{section.semesterNeedsReview ? ' · الفصل مقترح للمراجعة' : ''}</p>)}</div>}
                  <div className="max-h-72 space-y-2 overflow-auto pr-1">
                    {books.length === 0 ? <p className="text-[11px] font-bold text-slate-500">لا توجد كتب بعد.</p> : books.map((b) => {
                      const countForBook = v2CountsByBook[b.id] ?? 0
                      const activeJob = bookReadJobs[b.id]
                      const isEnriching = activeJob?.phase === 'ENRICH' && ['QUEUED', 'RUNNING', 'PAUSED'].includes(activeJob.status)
                      // A manually stopped ENRICH job with no live lease is
                      // safe to repair; the server explicitly permits it.
                      const stoppedEnrichmentReleased = activeJob?.phase === 'ENRICH' && activeJob.status === 'PAUSED' &&
                        activeJob.retryAt && new Date(activeJob.retryAt).getUTCFullYear() === 9999 &&
                        (!activeJob.lockedUntil || new Date(activeJob.lockedUntil).getTime() <= Date.now())
                      const unfinishedRead = !!activeJob && ['EXTRACT', 'ANALYZE'].includes(activeJob.phase) && ['QUEUED', 'RUNNING', 'PAUSED', 'FAILED'].includes(activeJob.status)
                      const failedAnalysisChunks = bookEnrichment[b.id]?.failedChunks ?? activeJob?.chunksFailed ?? 0
                      const canRebuild = !activeJob || ['COMPLETED', 'FAILED'].includes(activeJob.status) ||
                        (activeJob.status === 'PAUSED' && !!activeJob.retryAt &&
                          new Date(activeJob.retryAt).getUTCFullYear() === 9999 &&
                          (!activeJob.lockedUntil || new Date(activeJob.lockedUntil).getTime() <= Date.now()))
                      return (
                        <div key={b.id} className="rounded-xl bg-[#f8fafc] p-2 text-[11px] font-bold text-slate-600">
                          <div className="flex flex-col gap-2">
                            <div className="min-w-0">
                              <p className="truncate font-black text-[#0f2b46]">{b.title}</p>
                              <p className="text-slate-400">{countForBook ? `${countForBook} عنصر معرفة` : 'غير محلل بعد'}</p>
                            </div>
                            <div className="flex w-full flex-col flex-wrap gap-2 sm:flex-row">
                              <Button size="sm" variant="outline" onClick={() => activeJob?.status === 'FAILED' && activeJob.phase === 'ENRICH' ? startBookEnrichment(b.id) : activeJob?.status === 'FAILED' && activeJob.phase === 'ANALYZE' && failedAnalysisChunks > 0 ? retryFailedBookChunks(b.id) : startBookReadJob(b.id)} disabled={bookReadBusyId === b.id} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">{activeJob?.status !== 'FAILED' ? 'قراءة وتحليل كامل' : activeJob.phase === 'ENRICH' ? 'استكمال استخراج المزيد' : activeJob.phase === 'ANALYZE' ? 'استكمال التحليل' : 'استكمال قراءة الكتاب'}</Button>
                              <Button size="sm" variant="outline" onClick={() => fixBookArabicText(b.id)} disabled={bookReadBusyId === b.id} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">تصحيح النص العربي</Button>
                              <Button size="sm" variant="outline" onClick={() => rebuildBookFromZero(b)} disabled={bookReadBusyId === b.id || !canRebuild} title={!canRebuild ? 'أوقف معالجة هذا الكتاب وانتظر تحرير القفل أولاً' : 'إعادة القراءة والتحليل من البداية بعد تأكيد المشرف وفحص العلاقات الأكاديمية'} className="h-8 w-full border-red-300 px-2 text-[10px] font-black text-red-700 hover:bg-red-50 sm:w-auto">إعادة بناء الكتاب من الصفر</Button>
                              {!canRebuild && <span className="self-center text-[10px] text-amber-700">أوقف مهمة هذا الكتاب أولاً، وانتظر انتهاء الخطوة الجارية.</span>}
                              {countForBook > 0 && <Button size="sm" variant="outline" disabled={outlineBusyId === b.id} onClick={() => buildOutlineForBook(b.id)} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">{outlineBusyId === b.id ? 'جارٍ بناء الفهرس...' : 'بناء فهرس الكتاب'}</Button>}
                              <Button size="sm" variant="outline" disabled={outlineDebugBusyId === b.id} onClick={() => loadOutlineDebug(b.id)} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">{outlineDebugBusyId === b.id ? 'جارٍ التشخيص...' : 'تشخيص الفهرس'}</Button>
                              {countForBook > 0 && <Button size="sm" variant="outline" onClick={() => startBookEnrichment(b.id)} disabled={bookReadBusyId === b.id || unfinishedRead || isEnriching || (bookEnrichment[b.id]?.totalChunks > 0 && (bookEnrichment[b.id]?.capacitySaturatedChunks ?? 0) >= (bookEnrichment[b.id]?.totalChunks ?? Infinity))} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">{activeJob?.phase === 'ENRICH' && activeJob.status === 'PAUSED' ? 'الإثراء متوقف — اضغط استكمال' : bookReadBusyId === b.id || isEnriching ? 'جارٍ استخراج المزيد...' : 'استخراج المزيد'}</Button>}
                              {countForBook > 0 && (bookEnrichment[b.id]?.totalChunks ?? 0) > 0 && (bookEnrichment[b.id]?.capacitySaturatedChunks ?? 0) >= (bookEnrichment[b.id]?.totalChunks ?? Infinity) && (bookEnrichment[b.id]?.enrichmentTarget ?? activeJob?.enrichmentTarget ?? 10) === 10 && <Button size="sm" variant="outline" onClick={() => startExtraBookEnrichment(b.id)} disabled={bookReadBusyId === b.id || unfinishedRead || isEnriching} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">إثراء إضافي حتى 20 عنصراً لكل مقطع</Button>}
                              {(bookEnrichment[b.id]?.enrichmentTarget ?? activeJob?.enrichmentTarget ?? 10) === 20 && <p className="self-center text-[10px] font-bold text-slate-500">الهدف الحالي للإثراء: 20 عنصراً لكل مقطع</p>}
                              <Button size="sm" variant="outline" onClick={() => scanBookDistortion(b.id)} disabled={bookReadBusyId === b.id || bookRepairCompleteRunningId === b.id || unfinishedRead || (isEnriching && !stoppedEnrichmentReleased)} className="h-8 w-full px-2 text-[10px] font-black sm:w-auto">فحص وإصلاح تشوهات الكتاب</Button>
                            </div>
                          </div>
                          {bookOutlines[b.id] && (() => {
                            const outline = bookOutlines[b.id]!
                            const outlineBusy = outlineUnitBusyId?.endsWith(`-${b.id}`)
                            const inferredTitles = new Map<number, string>()
                            try {
                              for (const warning of JSON.parse(outline.warnings || '[]') as string[]) {
                                if (!warning.startsWith('OUTLINE_INFERRED_TITLE:')) continue
                                const marker = JSON.parse(warning.slice('OUTLINE_INFERRED_TITLE:'.length))
                                if (Number.isInteger(marker?.sectionOrder) && typeof marker?.title === 'string') {
                                  inferredTitles.set(marker.sectionOrder, marker.title)
                                }
                              }
                            } catch { /* Broken historical warning metadata does not break the outline UI. */ }
                            return <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="font-black text-[#0f2b46]">فهرس الكتاب — نسخة {outline.version} · {outline.source === 'HEADINGS' ? 'من العناوين' : outline.source === 'TOC' ? 'من فهرس الكتاب' : outline.source === 'SOURCE_HEADINGS' ? 'عناوين مقترحة من النص المقروء' : outline.source === 'CHUNK_SEGMENTED' ? 'تقسيم حتمي من المقاطع — للمراجعة' : 'تقسيم ذكي مقترح'} · {outline.status === 'APPROVED' ? 'معتمد' : 'مسودة'}</p>
                                <div className="flex flex-wrap gap-1">
                                  {outline.status !== 'APPROVED' && <Button size="sm" variant="outline" disabled={outlineBusy} onClick={() => approveBookOutline(b.id)} className="h-7 text-[10px] font-black text-emerald-700">اعتماد الفهرس</Button>}
                                </div>
                              </div>
                              {outline.warnings && (() => { try { return (JSON.parse(outline.warnings || '[]') as string[]).flatMap((warning) => {
                                  if (warning.startsWith('OUTLINE_OVERSIZED_OVERRIDE:')) {
                                    try {
                                      const override = JSON.parse(warning.slice('OUTLINE_OVERSIZED_OVERRIDE:'.length)) as { reason?: string; sections?: { title: string; pages: number }[] }
                                      const reason = String(override.reason || '').trim()
                                      return reason ? [`تم اعتماد استثناء موثّق للأقسام الطويلة. سبب المشرف: ${reason}`] : []
                                    } catch { return [] }
                                  }
                                  // Internal structured metadata is consumed by the approval
                                  // guard and section markers, never rendered as raw JSON.
                                  if (warning.startsWith('OUTLINE_')) return []
                                  return [warning]
                                }).map((warning, index) => <p key={index} role="alert" className="mt-1 break-words text-amber-700">⚠ {warning}</p>) } catch { return null } })()}
                              {outline.sections.map((section, sectionIndex) => <div key={section.id} dir="rtl" className="mt-1 break-words">{outlineEditingId === section.id ? <div className="flex flex-wrap gap-2"><input aria-label="عنوان القسم" dir="rtl" className="min-w-0 flex-1 rounded border p-2" value={outlineEditingTitle} maxLength={180} onChange={(event) => setOutlineEditingTitle(event.target.value)} /><Button size="sm" onClick={() => void renameOutlineSection(b.id, section.id)}>حفظ</Button><Button size="sm" variant="outline" onClick={() => setOutlineEditingId(null)}>إلغاء</Button></div> : <div dir="rtl"><bdi dir="rtl">{section.order}. {section.title}</bdi> {inferredTitles.has(section.order) && section.title.endsWith(inferredTitles.get(section.order)!) && <span className="mx-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">عنوان مقترح من المحتوى — يحتاج مراجعة</span>} · {section.pageEnd === null ? <>بداية الصفحة <bdi dir="ltr">{section.pageStart ?? '؟'}</bdi></> : <>صفحات <bdi dir="ltr">{section.pageStart ?? '؟'}–{section.pageEnd}</bdi></>} · {section.itemsCount} عنصر {section.startCharOffset != null ? <>· موضع البداية <bdi dir="ltr">{section.startCharOffset}</bdi></> : ''} {outline.status === 'DRAFT' && <Button size="sm" variant="outline" onClick={() => { setOutlineEditingId(section.id); setOutlineEditingTitle(section.title) }}>تعديل العنوان</Button>} {outline.status === 'DRAFT' && <>
                                {sectionIndex > 0 && <Button size="sm" variant="outline" className="text-amber-700" onClick={() => void rejectOutlineSection(b.id, section.id, 'previous')}>ضم للسابق</Button>}
                                {sectionIndex < outline.sections.length - 1 && <Button size="sm" variant="outline" className="text-amber-700" onClick={() => void rejectOutlineSection(b.id, section.id, 'next')}>ضم للتالي</Button>}
                              </>}</div>}{outline.warnings && (() => { try { return (JSON.parse(outline.warnings || '[]') as string[]).filter((w) => w.startsWith('OUTLINE_SUBHEADING:')).map((w) => { try { return JSON.parse(w.slice('OUTLINE_SUBHEADING:'.length)) as { sectionOrder: number; title: string; page: number; charOffset: number | null } } catch { return null } }).filter((m) => m?.sectionOrder === section.order).map((m, i) => <p key={i} dir="rtl" className="ms-4 text-[10px] text-slate-500">↳ <bdi dir="rtl">{m!.title}</bdi> · صفحة <bdi dir="ltr">{m!.page}</bdi>{m!.charOffset === null ? ' · الموضع يحتاج مراجعة' : ''}</p>) } catch { return null } })()}</div>)}
                            </div>
                          })()}
                          {outlineDebugByBook[b.id] && (() => {
                            const chunks = outlineDebugByBook[b.id] || []
                            const lines = chunks.flatMap((chunk) => chunk.matches.map((match) => ({ chunk, match })))
                            const formatted = formatBookOutlineDebug(chunks)
                            return <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2">
                              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <p className="font-black text-[#0f2b46]">تشخيص الفهرس — {chunks.length} مقطع · {lines.length} سطر</p>
                                <Button size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => { void navigator.clipboard?.writeText(formatted); toast({ title: 'تم نسخ تشخيص الفهرس' }) }}>نسخ التشخيص</Button>
                              </div>
                              <textarea aria-label="تشخيص الفهرس قابل للنسخ" readOnly dir="rtl" value={formatted} className="h-28 w-full rounded border border-amber-200 bg-white p-2 text-[10px] font-bold leading-5 text-slate-700" />
                              <ul className="mt-2 max-h-40 space-y-1 overflow-auto">
                                {lines.length === 0 ? <li className="rounded bg-white p-2 text-[10px] text-slate-500">لا توجد أسطر تحتوي فصل/باب بعد التطبيع.</li> : lines.map(({ chunk, match }, index) => <li key={`${chunk.index}-${match.charOffset}-${index}`} className="break-words rounded bg-white p-2 text-[10px] leading-5 text-slate-700"><span className="font-black text-[#0f2b46]">مقطع {chunk.index} · صفحة {chunk.pageStart}–{chunk.pageEnd} · charOffset {match.charOffset}</span><br />{match.rawLine}<br /><span className="break-words text-slate-400">{match.contextBefore}⟦{match.rawLine}⟧{match.contextAfter}</span></li>)}
                              </ul>
                            </div>
                          })()}
                          {programKnowledgeV2States[b.id] && <p className="mt-1 text-[11px] font-bold text-slate-600">{programKnowledgeV2States[b.id].state === 'READING' ? 'يُقرأ' : programKnowledgeV2States[b.id].state === 'ENRICHING' ? 'يُستخرج المزيد' : programKnowledgeV2States[b.id].state === 'COMPLETED' ? 'مكتمل' : programKnowledgeV2States[b.id].state === 'FAILED' ? 'فشل — إعادة المحاولة يدوياً' : (bookReadJobs[b.id]?.retryAt && new Date(bookReadJobs[b.id].retryAt!).getUTCFullYear() === 9999) ? 'أوقفته الإدارة مؤقتاً — الجدولة تعمل لبقية الكتب' : `متوقف مؤقتاً${programKnowledgeV2States[b.id].retryAt ? ` · إعادة المحاولة ${new Date(programKnowledgeV2States[b.id].retryAt!).toLocaleString('ar')}` : ''}`}</p>}
                          {!!bookReadRetryCounts[b.id] && bookReadRetryCounts[b.id] < 5 && <p className="mt-1 text-[11px] font-bold text-amber-700">إعادة محاولة تلقائية ({bookReadRetryCounts[b.id]}/5)</p>}
                          {bookReadRetryCounts[b.id] >= 5 && <div className="mt-1 flex items-center gap-2"><p className="text-[11px] font-bold text-red-700">فشلت 5 محاولات متتالية</p><Button size="sm" variant="outline" className="h-7 text-[10px]" onClick={() => { delete bookReadRetryRef.current[b.id]; setBookReadRetryCounts((previous) => ({ ...previous, [b.id]: 0 })); void advanceBookReadJob(b.id) }}>استكمال</Button></div>}
                          {bookEnrichment[b.id]?.totalChunks > 0 && <p className="mt-1 text-[11px] text-slate-600">{`مشبع فعلياً ${bookEnrichment[b.id].capacitySaturatedChunks ?? 0} مقطع · استنفد الجولات ${bookEnrichment[b.id].exhaustedChunks ?? 0} من ${bookEnrichment[b.id].totalChunks} · أضيف ${bookEnrichment[b.id].addedItems} عنصر`}</p>}
                          {bookEnrichment[b.id]?.completionKind === 'BASE_COMPLETE' && <p className="mt-1 text-[11px] font-bold text-slate-600">اكتمل الإثراء الأساسي (10 عناصر لكل مقطع) — يمكن الإثراء الإضافي حتى 20</p>}
                          {bookEnrichment[b.id]?.completionKind === 'FINAL_SATURATED' && <p className="mt-1 text-[11px] font-bold text-slate-600">تشبع نهائي (20 عنصراً لكل مقطع)</p>}
                          {bookReadJobs[b.id] && (() => {
                            const job = bookReadJobs[b.id]
                            const manuallyStopped = job.status === 'PAUSED' && !!job.retryAt && new Date(job.retryAt).getUTCFullYear() === 9999
                            const phase = manuallyStopped ? 'موقوف بأمر الإدارة' : job.status === 'FAILED' ? 'فشل' : job.status === 'PAUSED' ? 'متوقف مؤقتاً' : job.status === 'COMPLETED' ? (job.chunksFailed > 0 ? 'مكتمل مع نواقص موثقة' : 'مكتمل') : job.phase === 'EXTRACT' ? 'قراءة' : job.phase === 'ANALYZE' ? 'تحليل' : job.phase === 'ENRICH' ? 'استخراج المزيد' : 'بانتظار المعالجة'
                            const saved = bookEnrichment[b.id]
                            const pagesTotal = saved?.sourcePages || job.totalPages
                            const pagesDone = saved?.pagesSaved ?? job.pagesDone
                            const chunksTotal = saved?.storedChunks || job.totalChunks
                            const chunksDone = saved?.totalChunks ?? job.chunksAnalyzed
                            const chunksFailed = saved?.failedChunks ?? job.chunksFailed
                            return <div className="mt-2 space-y-1 rounded-lg border border-slate-200 bg-white p-2">
                              <p className="text-[#0f2b46]">المرحلة: {phase}</p>
                              {manuallyStopped && <p className="text-amber-700">إيقاف هذا الكتاب فقط؛ مهمة الجدولة لم تُلغَ ولا تتوقف عن معالجة الكتب الأخرى.</p>}
                              <p>الصفحات المحفوظة {pagesTotal > 0 ? `${Math.min(pagesDone, pagesTotal)} من ${pagesTotal}` : 'لا توجد قراءة صفحات جديدة في هذه المهمة'}</p>
                              <div role="progressbar" aria-label="تقدم قراءة الصفحات" aria-valuenow={pagesDone} aria-valuemin={0} aria-valuemax={Math.max(1, pagesTotal)} className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-emerald-500" style={{ width: `${aiProgressPercent(pagesDone, pagesTotal) ?? 0}%` }} /></div>
                              <p>المقاطع المحللة والمحفوظة {chunksTotal > 0 ? `${Math.min(chunksDone, chunksTotal)} من ${chunksTotal}` : 'لا توجد مقاطع محفوظة'} · عناصر المعرفة v2: {saved?.knowledgeTotal ?? v2CountsByBook[b.id] ?? 0}</p>
                              <div role="progressbar" aria-label="تقدم تحليل المقاطع" aria-valuenow={chunksDone} aria-valuemin={0} aria-valuemax={Math.max(1, chunksTotal)} className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-blue-500" style={{ width: `${aiProgressPercent(chunksDone, chunksTotal) ?? 0}%` }} /></div>
                              {job.phase === 'ENRICH' && <p>استخراج المزيد: أضيف {saved?.addedItems ?? 0} عنصر في المهمة الحالية · مشبع فعلياً {saved?.capacitySaturatedChunks ?? 0} مقطع · استنفد الجولات {saved?.exhaustedChunks ?? 0} مقطع</p>}
                              <p>المقاطع الفاشلة المحفوظة: {chunksFailed}</p>
                              {aiStatusHelp(job.status, job.lastError) ? <p className="break-words text-red-700">{aiStatusHelp(job.status, job.lastError)}</p> : null}
                              {job.lastError && ['PAUSED', 'FAILED'].includes(String(job.status || '')) ? <p className="break-words text-[10px] text-slate-500">الكود الأصلي: {job.lastError}</p> : null}
                              {job.status === 'PAUSED' && !manuallyStopped && job.retryAt && <p>موعد الاستئناف التلقائي: {new Date(job.retryAt).toLocaleString('ar')}</p>}
                              {(['QUEUED', 'RUNNING'].includes(job.status) || (job.status === 'PAUSED' && !manuallyStopped)) && <Button size="sm" variant="outline" disabled={bookReadBusyId === b.id} onClick={() => void controlBookReadJob(b.id, 'STOP')}>إيقاف هذا الكتاب</Button>}
                              {job.status === 'PAUSED' && <Button size="sm" variant="outline" disabled={bookReadBusyId === b.id} onClick={() => void controlBookReadJob(b.id, 'RESUME')}>استكمال الآن</Button>}
                              {job.status === 'PAUSED' && !manuallyStopped && job.retryAt && new Date(job.retryAt).getTime() > Date.now() && (
                                <Button size="sm" variant="outline" className="border-amber-300 text-amber-800" disabled={bookReadBusyId === b.id} onClick={() => void controlBookReadJob(b.id, 'RESUME', true)}>
                                  تجاوز الانتظار والاستئناف فوراً
                                </Button>
                              )}
                              {(job.status === 'FAILED' || (job.status === 'COMPLETED' && chunksFailed > 0)) && <Button size="sm" variant="outline" disabled={bookReadBusyId === b.id} onClick={() => job.phase === 'ENRICH' ? startBookEnrichment(b.id) : (job.phase === 'ANALYZE' || job.status === 'COMPLETED') && chunksFailed > 0 ? retryFailedBookChunks(b.id) : startBookReadJob(b.id)}>{job.phase === 'ENRICH' ? 'إعادة محاولة استخراج المزيد' : (job.phase === 'ANALYZE' || job.status === 'COMPLETED') && chunksFailed > 0 ? 'إعادة المحاولة للمقاطع الفاشلة' : 'إعادة محاولة قراءة الكتاب'}</Button>}
                              {(saved?.corruptChunks ?? 0) > 0 && <p className="text-amber-700">مقاطع بنص مكسّر تحتاج إعادة قراءة: {saved?.corruptChunks}</p>}
                              {(saved?.corruptChunks ?? 0) > 0 && <Button size="sm" variant="outline" disabled={bookReadBusyId === b.id} onClick={() => void repairCorruptBookPages(b.id)}>إعادة قراءة الصفحات التالفة</Button>}
                              {bookRepairJobs[b.id] && (() => {
                                const repair = bookRepairJobs[b.id]!
                                const repairActive = ['QUEUED', 'RUNNING', 'PAUSED'].includes(repair.status)
                                return <div className="mt-1 space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-2">
                                  <p className="text-[#0f2b46]">فحص وإصلاح التشوهات: {repair.status === 'COMPLETED' ? 'مكتمل' : repair.status === 'PAUSED' ? 'متوقف مؤقتاً' : repair.status === 'FAILED' ? 'فشل' : 'جارٍ'}</p>
                                  <p>المقاطع: سليم {repair.chunksHealthy} · مصلح {repair.chunksCorrected} · متبقٍ {repair.chunksRemaining} · يحتاج مراجعة {repair.chunksNeedsReview} من {repair.chunksTotal}</p>
                                  <p>العناصر: سليم {repair.itemsHealthy} · مصلح {repair.itemsCorrected} · متبقٍ {repair.itemsRemaining} · يحتاج مراجعة {repair.itemsNeedsReview} من {repair.itemsTotal}</p>
                                  {repairActive && <div className="flex flex-wrap gap-2">
                                    {repair.status !== 'PAUSED' && <Button size="sm" variant="outline" disabled={bookReadBusyId === b.id && bookRepairCompleteRunningId !== b.id} onClick={() => void controlBookRepairJob(b.id, 'STOP')}>إيقاف فحص الإصلاح</Button>}
                                    {repair.status === 'PAUSED' && <Button size="sm" variant="outline" disabled={bookReadBusyId === b.id} onClick={() => void controlBookRepairJob(b.id, 'RESUME')}>استكمال فحص الإصلاح</Button>}
                                  </div>}
                                </div>
                              })()}
                            </div>
                          })()}
                        </div>
                      )
                    })}
                  </div>
                </div>

                <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-100">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2"><p className="text-xs font-black text-[#0f2b46]">أهم عناصر المعرفة المستخرجة</p><span className="text-[10px] text-slate-500">يُعرض {displayKnowledgeItems.length} من {Math.max(knowledgeTotalCount, displayKnowledgeItems.length)}</span>{!showAllKnowledge && knowledgeTotalCount > knowledgeItems.length && <Button size="sm" variant="outline" className="h-7 text-[10px]" onClick={async () => { if (!programId) return; try { const result = await api<{ items: KnowledgeItemRow[]; count: number }>(`/api/admin/knowledge-bank?programId=${programId}&all=1`); setKnowledgeItems(result.items || []); setKnowledgeTotalCount(result.count || 0); setShowAllKnowledge(true) } catch (error: any) { toast({ title: 'تعذر عرض كل العناصر', description: String(error?.message || error), variant: 'destructive' }) } }}>عرض الكل</Button>}</div>
                    <div className="flex items-center gap-2">
                      <label className="flex cursor-pointer items-center gap-1 text-[10px] font-bold text-slate-500">
                        <input type="checkbox" checked={showLegacyKnowledge} onChange={(event) => setShowLegacyKnowledge(event.target.checked)} /> عرض القديمة
                      </label>
                      {displayKnowledgeItems.length > 0 && <Badge variant="outline" className="text-[9px] font-black text-slate-500">مرتبة بالأهمية</Badge>}
                    </div>
                  </div>
                  <div className="max-h-[34rem] space-y-2 overflow-auto pr-1">
                    {displayKnowledgeItems.length === 0 ? <p className="text-[11px] font-bold text-slate-500">سيظهر هنا ملخص المفاهيم والحالات بعد التحليل. إن كانت العناصر القديمة مشوهة فلن تُعرض؛ اضغط بناء/تحديث بنك المعرفة لإعادة استخراجها.</p> : displayKnowledgeItems.map((item) => (
                      <article key={item.id} className="rounded-xl bg-[#f8fafc] p-3 text-[11px] font-bold leading-5 text-slate-600">
                        <div className="mb-1 flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="text-[9px] font-black">{knowledgeCategoryLabel(item.category)}</Badge>
                          <Badge className="bg-[#f7edd0] text-[9px] font-black text-[#a8841a] hover:bg-[#f7edd0]">أهمية {item.importance}%</Badge>
                          {item.bookTitle && <span className="text-[10px] text-slate-400">{item.bookTitle}</span>}
                          {item.pageStart != null && <Badge variant="outline" className="text-[9px]">صفحة {item.pageStart}{item.pageEnd != null && item.pageEnd !== item.pageStart ? `–${item.pageEnd}` : ''}</Badge>}
                          {item.textProvenance === 'NATIVE_TEXT' && <Badge variant="outline" className="text-[9px] text-emerald-700">نص أصلي</Badge>}
                          {item.textProvenance === 'VISION_OCR' && <Badge variant="outline" className="text-[9px] text-amber-700">OCR – يحتاج مراجعة</Badge>}
                        </div>
                        <p className="font-black text-[#0f2b46]">{item.title}</p>
                        <p className="mt-1">{item.summary}</p>
                        {item.keywords?.length ? <p className="mt-1 text-[#a8841a]">{item.keywords.slice(0, 6).join(' · ')}</p> : null}
                      </article>
                    ))}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
          </TabsContent>

          <TabsContent value="units" className="mt-0 space-y-4">
            <Card className="border-[#0f2b46]/10 bg-white">
              <CardContent className="p-5 sm:p-6">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Layers className="h-4.5 w-4.5 text-[#a8841a]" /> مراجعة وحدات المنهج</h2>
                    <p className="mt-1 text-xs font-bold text-slate-500">تعديل العناوين، الأهداف، المحتوى والترتيب مباشرة من مساحة العمل الدائمة للبرنامج.</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" disabled={unitBusyId === '__generate_units__'} onClick={generateCurriculumUnits} className="border-[#c9a227] bg-white text-xs font-black text-[#a8841a]">
                      {unitBusyId === '__generate_units__' ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                      توليد الوحدات
                    </Button>
                    <label className="flex cursor-pointer items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-bold text-slate-600">
                      <input type="checkbox" checked={unitRegenerateDrafts} onChange={(event) => setUnitRegenerateDrafts(event.target.checked)} />
                      إعادة توليد المسودات
                    </label>
                    <Button size="sm" variant="outline" disabled={unitBusyId === 'new'} onClick={addCurriculumUnit} className="border-[#c9a227] bg-white text-xs font-black text-[#a8841a]">
                      {unitBusyId === 'new' ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : null}
                      إضافة وحدة
                    </Button>
                  </div>
                </div>
                <div className="mb-4 rounded-2xl border border-red-100 bg-red-50/60 p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-black text-red-900">الوحدات المتضررة من مصادر مشوهة</h3>
                    <Button size="sm" variant="outline" disabled={damagedLoading} onClick={() => programId && loadDamagedUnits(programId)} className="h-7 bg-white text-[10px] font-black text-red-800">
                      {damagedLoading ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : null}
                      تحديث القائمة
                    </Button>
                  </div>
                  <p className="text-[11px] font-bold leading-5 text-red-800/80">وحدة متضررة = أي مقطع مصدر مشوّه أو عنصر معرفة بانتظار المراجعة ضمن نطاقها. إعادة التوليد تبني المحتوى من المصادر السليمة فقط وتُحفظ كمسودة معاينة — المحتوى المنشور لا يتغيّر إلا باعتمادك الصريح.</p>
                  {damagedError && <p className="mt-2 text-[11px] font-bold text-red-700">تعذر تحميل القائمة: {damagedError}</p>}
                  {damagedLoading ? (
                    <p className="mt-2 text-[11px] font-bold text-slate-500">جارٍ فحص مصادر الوحدات…</p>
                  ) : damagedUnits.length === 0 ? (
                    <p className="mt-2 text-[11px] font-bold text-emerald-700">لا توجد وحدات متضررة في هذا البرنامج — كل مصادر الوحدات سليمة.</p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {damagedUnits.map((damaged) => (
                        <article key={damaged.unitId} className="rounded-xl border border-red-200 bg-white p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-black text-[#0f2b46]">{damaged.title} <span className="font-bold text-slate-500">· الفصل {damaged.semester} · ترتيب {damaged.order} · {damaged.status === 'APPROVED' ? 'معتمدة' : damaged.status === 'NEEDS_REVISION' ? 'تحتاج تعديل' : 'مسودة'}</span></p>
                              <p className="mt-1 text-[11px] font-bold leading-5 text-slate-600">
                                مقاطع مشوهة: {damaged.garbledChunkCount} من {damaged.totalChunkCount} (سليمة: {damaged.healthyChunkCount})
                                {damaged.badChunks.length > 0 ? ` · فهارس المقاطع: ${damaged.badChunks.map((c) => c.index).join('، ')}` : ''}
                                {' · '}عناصر بانتظار المراجعة: {damaged.pendingReviewKnowledgeCount} من {damaged.totalKnowledgeCount} (سليمة: {damaged.healthyKnowledgeCount})
                              </p>
                              {damaged.regenerationIntent && (
                                <p className="mt-1 text-[11px] font-bold leading-5 text-sky-700">
                                  إعادة التوليد مؤجلة: جارٍ إصلاح مصادر الكتاب
                                  {damaged.repairJob ? ` — حالة الإصلاح: ${damaged.repairJob.status === 'PAUSED' ? 'متوقف مؤقتاً (استكمل الإصلاح من صفحة الكتاب)' : damaged.repairJob.status === 'COMPLETED' ? 'مكتمل' : damaged.repairJob.status === 'FAILED' ? 'فشل' : damaged.repairJob.status === 'QUEUED' ? 'في الانتظار' : 'قيد العمل'} · مقاطع مصلحة: ${damaged.repairJob.chunksCorrected} · متبقية: ${damaged.repairJob.chunksRemaining}` : ''}
                                  {' — '}سيستكمل التوليد تلقائياً دون ضغطة جديدة.
                                </p>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" variant="outline" disabled={unitBusyId === damaged.unitId} onClick={() => regenerateDamagedUnit(damaged.unitId)} className="border-[#c9a227] bg-white text-xs font-bold text-[#a8841a]">
                                {unitBusyId === damaged.unitId ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                                {damaged.draft ? 'إعادة توليد المعاينة' : 'إعادة توليد كمعاينة'}
                              </Button>
                              {damaged.regenerationIntent && (
                                <Button size="sm" variant="outline" disabled={unitBusyId === damaged.unitId} onClick={() => cancelDamagedUnitRegeneration(damaged.unitId)} className="border-red-200 bg-white text-xs font-bold text-red-700">
                                  إلغاء الاستكمال التلقائي
                                </Button>
                              )}
                            </div>
                          </div>
                          {damaged.draft && (
                            <div className="mt-3 rounded-xl bg-amber-50/70 p-3 ring-1 ring-amber-100">
                              <p className="text-[11px] font-black text-amber-900">معاينة المحتوى المُعاد توليده — لم تُعتمد بعد، والمحتوى المنشور لم يتغيّر</p>
                              {damaged.draft.gaps?.partial && (
                                <p className="mt-1 text-[11px] font-bold leading-5 text-amber-800">النواقص: استُبعدت {damaged.draft.gaps.skippedChunkCount} مقاطع مشوهة (فهارس: {damaged.draft.gaps.skippedChunkIndexes.join('، ') || '—'}) و{damaged.draft.gaps.skippedKnowledgeCount} عناصر بانتظار المراجعة — التوليد من المصادر السليمة فقط ({damaged.draft.gaps.healthyChunkCount} مقاطع · {damaged.draft.gaps.healthyKnowledgeCount} عناصر).</p>
                              )}
                              {damaged.draft.summary && <p className="mt-2 text-[11px] font-bold leading-5 text-slate-700">الملخص: {damaged.draft.summary}</p>}
                              {damaged.draft.objectives.length > 0 && <p className="mt-1 text-[11px] font-bold leading-5 text-slate-700">الأهداف: {damaged.draft.objectives.join(' · ')}</p>}
                              {damaged.draft.content.map((section, sectionIndex) => (
                                <p key={`${damaged.draft!.id}-preview-${sectionIndex}`} className="mt-1 text-[11px] font-bold leading-5 text-slate-700">• {section.heading}: {section.body.slice(0, 220)}{section.body.length > 220 ? '…' : ''}</p>
                              ))}
                              <div className="mt-3 flex flex-wrap gap-2">
                                <Button size="sm" disabled={unitBusyId === damaged.unitId} onClick={() => approveDamagedUnitRegeneration(damaged.unitId)} className="bg-emerald-600 text-xs font-black text-white hover:bg-emerald-700">اعتماد المعاينة</Button>
                                <Button size="sm" variant="outline" disabled={unitBusyId === damaged.unitId} onClick={() => rejectDamagedUnitRegeneration(damaged.unitId)} className="border-red-200 bg-white text-xs font-bold text-red-700">رفض المعاينة</Button>
                              </div>
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </div>
                {curriculumUnits.length === 0 ? (
                  <div className="rounded-2xl bg-slate-50 p-6 text-center text-xs font-bold text-slate-500">لا توجد وحدات بعد. استخدم زر توليد الوحدات أعلاه أو أضف وحدة يدوياً.</div>
                ) : (
                  <div className="space-y-4">
                    {curriculumUnits.map((unit, index) => (
                      <article key={unit.id} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">وحدة {index + 1}</Badge>
                            <Badge className={unit.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : unit.status === 'NEEDS_REVISION' ? 'bg-red-100 text-red-700 hover:bg-red-100' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                              {unit.status === 'APPROVED' ? 'معتمدة' : unit.status === 'NEEDS_REVISION' ? 'تحتاج تعديل' : 'مسودة'}
                            </Badge>
                            <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">الفصل {unit.semester || 1}</Badge>
                            {unit.source && <Badge className="bg-blue-50 text-blue-700 hover:bg-blue-50">{unit.source.sectionTitle || 'من الفهرس'}{unit.source.pageStart != null ? ` · صفحات ${unit.source.pageStart}–${unit.source.pageEnd ?? unit.source.pageStart}` : ''}</Badge>}
                            {unit.generationJob && <Badge className={unit.generationJob.status === 'PAUSED' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : unit.generationJob.status === 'COMPLETED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : unit.generationJob.status === 'FAILED' ? 'bg-red-100 text-red-700 hover:bg-red-100' : 'bg-slate-100 text-slate-600 hover:bg-slate-100'}>توليد المحتوى: {unit.generationJob.status === 'PAUSED' ? 'متوقف' : unit.generationJob.status === 'COMPLETED' ? 'مكتمل' : unit.generationJob.status === 'FAILED' ? 'فشل' : 'قيد العمل'}</Badge>}
                            {unit.studyGuide && <Badge className="bg-purple-50 text-purple-700 hover:bg-purple-50">دليل وحدة: {unit.studyGuide.status === 'PUBLISHED' ? 'منشور' : 'مسودة'}</Badge>}
                            {unit.questionBankJob && questionBankProgressCounts(unit).generated < questionBankProgressCounts(unit).requested && <Badge className="bg-sky-100 text-sky-700 hover:bg-sky-100">جارٍ تجهيز بنك الأسئلة: {questionBankProgressCounts(unit).generated} من {questionBankProgressCounts(unit).requested} · معتمد {questionBankProgressCounts(unit).approved} · مراجعة {questionBankProgressCounts(unit).pendingReview} · مرفوض {questionBankProgressCounts(unit).rejected}</Badge>}
                            <Badge className={unit.exam?.id ? unit.exam.status === 'DRAFT' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-indigo-100 text-indigo-700 hover:bg-indigo-100' : 'bg-slate-100 text-slate-500 hover:bg-slate-100'}>
                              {unit.exam?.id ? `اختبار وحدة: ${unit.exam.questionsCount} سؤال${unit.exam.status === 'DRAFT' ? ` · بانتظار اعتماد ${unit.exam.reviewQuestionsCount || 0} سؤال` : ''}` : 'لا يوجد اختبار وحدة'}
                            </Badge>
                            {unit.exam?.status === 'DRAFT' && <Button size="sm" variant="link" className="h-6 px-1 text-[10px] font-black text-amber-700" onClick={() => openUnitQuestionReview(unit)}>انحفظ الاختبار كمسودة: {unit.exam.reviewQuestionsCount || unit.questionBankSummary?.pendingReview || 0} سؤال بانتظار مراجعتك. مراجعة أسئلة الوحدة</Button>}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {unit.outlineSectionId && <Button size="sm" variant="outline" disabled={unitBusyId === unit.id || unit.status === 'APPROVED'} onClick={() => generateOutlineUnitContent(unit, Boolean(unit.content?.length || unit.studyGuide?.id))} className="border-[#c9a227] bg-white text-xs font-bold text-[#a8841a]">
                              {unitBusyId === unit.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                              {unit.content?.length || unit.studyGuide?.id ? 'إعادة توليد المحتوى' : 'توليد المحتوى'}
                            </Button>}
                            <Button size="sm" variant="outline" disabled={unitBusyId === unit.id} onClick={() => generateUnitExam(unit)} className="border-indigo-200 bg-white text-xs font-bold text-indigo-700">
                              {unitBusyId === unit.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <ClipboardList className="ml-1 h-3.5 w-3.5" />}
                              {unit.questionBankJob?.status === 'FAILED' ? 'إعادة المحاولة' : unit.questionBankJob?.readyToBuild && !unit.exam?.id ? 'بناء الاختبار الآن' : unit.exam?.id ? 'إعادة توليد اختبار' : 'توليد اختبار'}
                            </Button>
                            <Button size="sm" variant="outline" disabled={unitBusyId === unit.id} onClick={() => patchCurriculumUnit(unit, { status: 'APPROVED' })} className="border-emerald-200 bg-white text-xs font-bold text-emerald-700">اعتماد</Button>
                            <Button size="sm" variant="outline" disabled={unitBusyId === unit.id} onClick={() => patchCurriculumUnit(unit, { status: 'NEEDS_REVISION' })} className="border-amber-200 bg-white text-xs font-bold text-amber-700">بحاجة تعديل</Button>
                            <Button size="sm" variant="outline" disabled={unitBusyId === unit.id} onClick={() => patchCurriculumUnit(unit, { order: Math.max(1, unit.order - 1) })} className="bg-white text-xs font-bold">رفع الترتيب</Button>
                            <Button size="sm" variant="outline" disabled={unitBusyId === unit.id} onClick={() => patchCurriculumUnit(unit, { order: unit.order + 1 })} className="bg-white text-xs font-bold">خفض الترتيب</Button>
                            <Button size="sm" variant="outline" disabled={unitBusyId === unit.id} onClick={() => deleteCurriculumUnit(unit.id)} className="border-red-200 bg-white text-xs font-bold text-red-700">حذف</Button>
                          </div>
                        </div>
                        <div className="grid gap-3 md:grid-cols-3">
                          <div className="space-y-2">
                            <label className="text-xs font-black text-slate-500">الفصل</label>
                            <select defaultValue={String(unit.semester || 1)} onChange={(e) => patchCurriculumUnit(unit, { semester: Number(e.target.value) } as any)} className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-bold outline-none focus:border-[#c9a227]">
                              {Array.from({ length: programReadiness?.semestersCount || 2 }, (_, i) => i + 1).map((s) => <option key={s} value={s}>الفصل {s}</option>)}
                            </select>
                          </div>
                          <div className="space-y-2 md:col-span-1">
                            <label className="text-xs font-black text-slate-500">عنوان الوحدة</label>
                            <Input defaultValue={unit.title} onBlur={(e) => e.target.value !== unit.title && patchCurriculumUnit(unit, { title: e.target.value })} className="bg-white font-bold" />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-black text-slate-500">أهداف التعلم — هدف في كل سطر</label>
                            <Textarea defaultValue={(unit.objectives || []).join('\n')} onBlur={(e) => patchCurriculumUnit(unit, { objectives: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) as any })} className="min-h-24 bg-white text-xs leading-6" />
                          </div>
                        </div>
                        {unit.source && <div className="mt-3 rounded-xl border border-blue-100 bg-blue-50/50 p-3 text-[11px] font-bold leading-5 text-blue-900">
                          <p className="font-black">مصدر الوحدة من الفهرس</p>
                          <p>{unit.source.bookTitle ? `الكتاب: ${unit.source.bookTitle} · ` : ''}{unit.source.sectionTitle || 'قسم من الفهرس'}{unit.source.pageStart != null ? ` · صفحات ${unit.source.pageStart}–${unit.source.pageEnd ?? unit.source.pageStart}` : ''}{unit.source.chunkStartIndex != null ? ` · مقاطع ${unit.source.chunkStartIndex}–${unit.source.chunkEndIndex ?? unit.source.chunkStartIndex}` : ''}</p>
                          {unit.generationVersion != null && <p>إصدار توليد الوحدة: {unit.generationVersion}</p>}
                          {unit.generationJob && <div className="mt-2 space-y-1">
                            <p>تقدم توليد الوحدة: {unit.generationJob.unitsTotal > 0 ? `${Math.min(unit.generationJob.unitsDone, unit.generationJob.unitsTotal)} من ${unit.generationJob.unitsTotal}` : aiProgressLabel(unit.generationJob.unitsDone, unit.generationJob.unitsTotal)}</p>
                            <div role="progressbar" aria-label="تقدم توليد الوحدة" aria-valuenow={unit.generationJob.unitsDone} aria-valuemin={0} aria-valuemax={Math.max(1, unit.generationJob.unitsTotal)} className="h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-indigo-500" style={{ width: `${aiProgressPercent(unit.generationJob.unitsDone, unit.generationJob.unitsTotal) ?? 0}%` }} /></div>
                            {aiStatusHelp(unit.generationJob.status, unit.generationJob.lastError) ? <p className="text-red-700">{aiStatusHelp(unit.generationJob.status, unit.generationJob.lastError)}</p> : null}
                            {unit.generationJob.lastError && ['PAUSED', 'FAILED'].includes(String(unit.generationJob.status || '')) ? <p className="break-words text-[10px] text-slate-500">الكود الأصلي: {unit.generationJob.lastError}</p> : null}
                          </div>}
                        </div>}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3 text-[11px] font-bold text-indigo-900">
                          <span>بنك أسئلة الوحدة: {unit.questionBankSummary?.approved || 0} معتمد · {unit.questionBankSummary?.pendingReview || 0} بانتظار المراجعة · {unit.questionBankSummary?.rejected || 0} مرفوض — الاختبار: {unit.exam?.id ? unit.exam.status === 'DRAFT' ? 'مسودة' : 'جاهز' : 'ما انبنى'}</span>
                          <Button size="sm" variant="outline" className="h-7 rounded-full text-[10px] font-black" onClick={() => openUnitQuestionReview(unit)}>مراجعة أسئلة الوحدة</Button>
                        </div>
                        {unit.questionBankJob && <div className="mt-3 rounded-xl border border-sky-100 bg-sky-50/70 p-3 text-[11px] font-bold leading-5 text-sky-900">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="font-black">حالة بنك أسئلة الوحدة: {unit.questionBankJob.status}</p>
                            <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-black text-sky-700">{aiProgressLabel(questionBankProgressCounts(unit).generated, questionBankProgressCounts(unit).requested)}</span>
                          </div>
                          <div className="mt-2 h-2 overflow-hidden rounded-full bg-sky-100">
                            <div className="h-full rounded-full bg-sky-500 transition-all" style={{ width: `${questionBankProgressCounts(unit).percent}%` }} />
                          </div>
                          <p className="mt-2">الأسئلة المؤهلة: {questionBankProgressCounts(unit).generated} من {questionBankProgressCounts(unit).requested} · محفوظة job: {unit.questionBankJob.saved} · معتمدة: {questionBankProgressCounts(unit).approved} · مراجعة: {questionBankProgressCounts(unit).pendingReview} · مرفوض: {questionBankProgressCounts(unit).rejected}</p>
                          {questionBankProgressCounts(unit).pendingReview > 0 && questionBankProgressCounts(unit).approved === 0 ? <p className="mt-1 text-sky-700">تولّدت أسئلة وتنتظر التحقق أو المراجعة</p> : null}
                          {topRejectionReason(unit) ? <p className="mt-1 text-sky-700">أكثر سبب رفض: {topRejectionReason(unit)}</p> : null}
                          {unit.questionBankJob.trace && <p>آخر دفعة: مولّدة {unit.questionBankJob.trace.generated} · محفوظة {unit.questionBankJob.trace.saved} · رفض verifier {unit.questionBankJob.trace.verifierRejected} · رفض إجمالي {unit.questionBankJob.trace.rejected}</p>}
                          {unit.questionBankJob.trace?.rejectionReasons?.length ? <p>أسباب الرفض: {unit.questionBankJob.trace.rejectionReasons.map((reason) => `${reason.reason} (${reason.count})`).join(' · ')}</p> : null}
                          {questionBankTraceLabel(unit.questionBankJob.trace) ? <p className="mt-1 text-sky-700">{questionBankTraceLabel(unit.questionBankJob.trace)}</p> : null}
                          {unit.questionBankJob.retryAt && <p>موعد إعادة المحاولة: {new Date(unit.questionBankJob.retryAt).toLocaleString('ar-SA')}</p>}
                          {aiStatusHelp(unit.questionBankJob.status, unit.questionBankJob.lastError) ? <p className="whitespace-pre-wrap text-red-700">{aiStatusHelp(unit.questionBankJob.status, unit.questionBankJob.lastError)}</p> : null}
                          {unit.questionBankJob.lastError && ['PAUSED', 'FAILED'].includes(String(unit.questionBankJob.status || '')) ? <p className="break-words text-[10px] text-slate-500">الكود الأصلي: {unit.questionBankJob.lastError}</p> : null}
                        </div>}
                        <div className="mt-3 space-y-2">
                          <label className="text-xs font-black text-slate-500">ملخص الوحدة</label>
                          <Textarea defaultValue={unit.summary || ''} onBlur={(e) => e.target.value !== (unit.summary || '') && patchCurriculumUnit(unit, { summary: e.target.value })} className="min-h-20 bg-white text-sm leading-7" />
                        </div>
                        <div className="mt-3 space-y-2">
                          <label className="text-xs font-black text-slate-500">محاور المحتوى — صيغة مبسطة: العنوان: الشرح</label>
                          <Textarea
                            defaultValue={(unit.content || []).map((c) => `${c.heading}: ${c.body}`).join('\n')}
                            onBlur={(e) => {
                              const content = e.target.value.split('\n').map((line) => {
                                const [heading, ...rest] = line.split(':')
                                return { heading: heading?.trim() || 'محور', body: rest.join(':').trim() || line.trim() }
                              }).filter((x) => x.body)
                              patchCurriculumUnit(unit, { content: content as any })
                            }}
                            className="min-h-28 bg-white text-xs leading-6"
                          />
                        </div>
                        {(unit.content || []).some((section) => section.pageRefs?.length || section.sourceKnowledgeIds?.length || section.sourceChunkIndexes?.length) && <div className="mt-3 rounded-xl bg-white p-3 text-[11px] font-bold leading-5 text-slate-600 ring-1 ring-slate-100"><p className="mb-1 font-black text-[#0f2b46]">معاينة المحتوى المرجعي قبل الاعتماد</p>{(unit.content || []).map((section, sectionIndex) => <p key={`${unit.id}-content-ref-${sectionIndex}`}>• {section.heading}: {section.pageRefs?.join(' · ') || 'بلا صفحات'}{section.sourceKnowledgeIds?.length ? ` · مصادر معرفة ${section.sourceKnowledgeIds.length}` : ''}{section.sourceChunkIndexes?.length ? ` · مقاطع ${section.sourceChunkIndexes.join(', ')}` : ''}</p>)}</div>}
                        {unit.studyGuide && <div className="mt-3 rounded-xl border border-purple-100 bg-purple-50/40 p-3 text-[11px] font-bold leading-5 text-slate-600"><p className="font-black text-[#0f2b46]">معاينة دليل الدراسة للوحدة — {unit.studyGuide.title}</p><p>{unit.studyGuide.overview}</p><p className="mt-1 text-purple-700">مصادر معرفة: {unit.studyGuide.sourceKnowledgeIds?.length || 0}</p>{(unit.studyGuide.keyTerms || []).slice(0, 6).map((term, termIndex) => <p key={`${unit.id}-term-${termIndex}`}>• {term}</p>)}</div>}
                        {unitBusyId === unit.id && <p className="mt-2 text-xs font-bold text-amber-700">جاري حفظ تعديلات الوحدة...</p>}
                      </article>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="guides" className="mt-0 space-y-4">
          {/* أدلة الدراسة والمحاضرات */}
          <Card className="border-[#0f2b46]/10 bg-white">
            <CardContent className="p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <BookMarked className="h-4.5 w-4.5 text-[#a8841a]" />
                    أدلة الفصل الدراسي العام والمحاضرات ({displayStudyGuides.length})
                  </h2>
                  <p className="mt-1 max-w-3xl text-[11px] font-bold leading-5 text-slate-500">
                    يولد النظام دليلاً دراسياً من بنك المعرفة: محاور مذاكرة، أهداف تعلم، مصطلحات، أنشطة قراءة، وأسئلة نقاش يستخدمها الطالب والمشرف الذكي.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[1, 2, 3].map((semester) => (
                    <Button key={semester} size="sm" variant="outline" onClick={() => generateStudyGuide(semester)} disabled={!!generatingGuideSemester || books.length === 0} className="border-[#c9a227] text-[10px] font-black text-[#a8841a]">
                      {generatingGuideSemester === String(semester) ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                      {semester === 3 ? 'دليل الفصل الدراسي العام للبحث/المشروع' : `دليل الفصل الدراسي العام ${semester === 2 ? 'الثاني' : 'الأول'}`}
                    </Button>
                  ))}
                </div>
              </div>

              {flaggedStudyGuidesCount > 0 && (
                <div className="mb-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[11px] font-bold leading-5 text-amber-800">
                  يوجد {flaggedStudyGuidesCount} دليل يحتاج مراجعة النص العربي. لا نخفي الأدلة المحفوظة عن الإدارة ولا نحذفها أو نعيد توليدها تلقائياً.
                </div>
              )}

              {displayStudyGuides.length === 0 ? (
                <div className="rounded-2xl bg-[#f8fafc] p-6 text-center text-xs font-bold leading-6 text-slate-500">
                  لا توجد أدلة دراسة بعد. ابنِ بنك المعرفة ثم ولّد دليل الفصل المطلوب ليظهر للطالب داخل بوابته.
                </div>
              ) : (
                <div className="space-y-3">
                  {displayStudyGuides.map((guide) => (
                    <article key={guide.id} className="rounded-2xl border border-slate-100 bg-[#f8fafc] p-4 shadow-sm">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="mb-1 flex flex-wrap items-center gap-2">
                            <Badge className="bg-[#0f2b46] text-[10px] font-black text-[#e0b83a] hover:bg-[#0f2b46]">
                              {guide.semester === 2 ? 'الفصل الثاني' : guide.semester === 3 ? 'بحث/مشروع' : 'الفصل الأول'}
                            </Badge>
                            <Badge variant="outline" className={`text-[10px] font-black ${guide.status === 'PUBLISHED' ? 'border-emerald-200 text-emerald-700' : guide.status === 'DRAFT' ? 'border-amber-200 text-amber-700' : 'border-slate-200 text-slate-500'}`}>
                              {guide.status === 'PUBLISHED' ? 'منشور للطلاب' : guide.status === 'DRAFT' ? 'مسودة' : 'مؤرشف'}
                            </Badge>
                            {typeof guide.missingReferenceCount === 'number' && guide.missingReferenceCount > 0 && (
                              <Badge variant="outline" className="border-red-300 text-[10px] font-black text-red-700">
                                يحتاج إصلاح مراجع ({guide.missingReferenceCount} مفقودة)
                              </Badge>
                            )}
                            {guide.referenceCount === 0 && (
                              <Badge variant="outline" className="border-amber-300 text-[10px] font-black text-amber-700">
                                بلا مراجع معرفة موثقة
                              </Badge>
                            )}
                            {(guide.sourceReviewRequiredCount || 0) > 0 && (
                              <Badge variant="outline" className="border-red-300 text-[10px] font-black text-red-700">
                                محاور تنتظر توثيق المصدر ({guide.sourceReviewRequiredCount})
                              </Badge>
                            )}
                          </div>
                          <h3 className="text-sm font-black leading-6 text-[#0f2b46]">{guide.title}</h3>
                          <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{guide.overview}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap gap-1">
                          {guide.status !== 'PUBLISHED' && (
                            <Button size="sm" onClick={() => updateStudyGuideStatus(guide, 'PUBLISHED')} className="h-8 bg-emerald-600 px-3 text-[10px] font-black text-white hover:bg-emerald-700">
                              نشر
                            </Button>
                          )}
                          {guide.status === 'PUBLISHED' && (
                            <Button size="sm" variant="outline" onClick={() => updateStudyGuideStatus(guide, 'DRAFT')} className="h-8 px-3 text-[10px] font-black">
                              إخفاء مؤقت
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => generateStudyGuide(guide.semester)} disabled={!!generatingGuideSemester} className="h-8 px-3 text-[10px] font-black text-[#a8841a]">
                            {generatingGuideSemester === String(guide.semester) ? <Loader2 className="h-3 w-3 animate-spin" /> : 'إعادة توليد'}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => deleteStudyGuide(guide.id)} className="h-8 px-2 text-red-500 hover:bg-red-50"><Trash2 className="h-3.5 w-3.5" /></Button>
                        </div>
                      </div>

                      {(guide.missingReferenceCount || 0) > 0 && (
                        <details className="mt-3 rounded-xl border border-red-200 bg-red-50/60 p-3">
                          <summary className="cursor-pointer text-[11px] font-black text-red-800">
                            فحص الاستشهادات المفقودة ({guide.missingReferenceCount}) — موضعها في الدليل
                          </summary>
                          <p className="mt-2 text-[11px] leading-5 text-red-800">
                            هذه المعرّفات غير موجودة في بنك معرفة البرنامج. المعلومات أدناه من الدليل الأصلي للمراجعة فقط؛ لا يجوز ربطها بعنصر بديل دون إثبات المصدر.
                          </p>
                          {(guide.missingReferenceSections || []).map((section) => (
                            <div key={section.sectionIndex} className="mt-2 rounded-lg border border-red-100 bg-white p-2 text-[11px]">
                              <p className="font-black text-slate-800">{section.sectionIndex + 1}. {section.title}</p>
                              {section.sourceTitles.length > 0 && <p className="mt-1 text-slate-700">المراجع المحفوظة: {section.sourceTitles.join('، ')}</p>}
                              {section.pageRefs.length > 0 && <p className="mt-1 text-slate-700">الصفحات المحفوظة: {section.pageRefs.join('، ')}</p>}
                              <p className="mt-1 break-all font-mono text-[10px] text-red-700" dir="ltr">{section.missingReferenceIds.join(' · ')}</p>
                            </div>
                          ))}
                          <p className="mt-2 break-all font-mono text-[10px] text-red-700" dir="ltr">
                            {(guide.missingReferenceIds || []).join(' · ')}
                          </p>
                        </details>
                      )}

                      <div className="mt-3 grid gap-3 lg:grid-cols-3">
                        <div className="rounded-xl bg-white p-3 ring-1 ring-slate-100">
                          <p className="mb-2 text-[11px] font-black text-[#0f2b46]">أهداف التعلم ({guide.objectives.length})</p>
                          {guide.objectives.map((x, i) => <p key={i} className="text-[11px] font-bold leading-5 text-slate-600">• {x}</p>)}
                        </div>
                        <div className="rounded-xl bg-white p-3 ring-1 ring-slate-100">
                          <p className="mb-2 text-[11px] font-black text-[#0f2b46]">مصطلحات ومحاور ({guide.keyTerms.length})</p>
                          <div className="flex flex-wrap gap-1">
                            {guide.keyTerms.map((x, i) => <span key={i} className="rounded-full bg-[#f7edd0] px-2 py-1 text-[10px] font-black text-[#a8841a]">{x}</span>)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white p-3 ring-1 ring-slate-100">
                          <p className="mb-2 text-[11px] font-black text-[#0f2b46]">أسئلة نقاش للمشرف ({guide.discussionQuestions.length})</p>
                          {guide.discussionQuestions.map((x, i) => <p key={i} className="text-[11px] font-bold leading-5 text-slate-600">• {x}</p>)}
                        </div>
                      </div>

                      <div className="mt-3 rounded-xl bg-white p-3 ring-1 ring-slate-100">
                        <p className="mb-2 text-[11px] font-black text-[#0f2b46]">محاور الدليل</p>
                        <div className="grid gap-2 lg:grid-cols-2">
                          {guide.sections.map((section, i) => (
                            <div key={i} className="rounded-lg bg-slate-50 p-2 text-[11px] font-bold leading-5 text-slate-600">
                              <p className="font-black text-[#0f2b46]">{section.title}</p>
                              <p>{section.summary}</p>
                              {section.outcomes?.length ? <p className="mt-1 text-emerald-700">{section.outcomes.slice(0, 2).join(' · ')}</p> : null}
                            </div>
                          ))}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          </TabsContent>

          <TabsContent value="assignments" className="mt-0 space-y-4">
          <Card className="border-[#0f2b46]/10">
            <CardContent className="space-y-3 p-5">
              <h3 className="text-sm font-black text-[#0f2b46]">طلاب الفصل وواجباتهم</h3>
              <p className="text-xs text-slate-500">اختر الفصل، ثم افتح اسم الطالب لعرض جميع واجباته، بما فيها غير المسلّمة والمتأخرة.</p>
              <div className="flex flex-wrap items-center gap-2">
                <Select value={adminRosterSemester} onValueChange={(value) => { setAdminRosterSemester(value); setAdminRoster(null); setAdminRosterPage(1) }}>
                  <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">الفصل الأول</SelectItem>
                    <SelectItem value="2">الفصل الثاني</SelectItem>
                    <SelectItem value="3">الفصل الثالث</SelectItem>
                  </SelectContent>
                </Select>
                <Button type="button" disabled={!programId || adminRosterLoading} onClick={() => loadAdminRoster(1)}>
                  {adminRosterLoading ? 'جارٍ التحميل...' : 'عرض طلاب الفصل'}
                </Button>
              </div>
              {adminRoster && <div className="space-y-2">
                <p className="text-xs font-bold text-slate-500">عدد الطلاب: {adminRoster.total}</p>
                {adminRoster.students.map(student => <details key={student.userId} className="rounded-xl border border-slate-200 p-3">
                  <summary className="cursor-pointer text-sm font-black text-[#0f2b46]">{student.name} — {student.assignments.length} واجب</summary>
                  <div className="mt-3 space-y-2">
                    {student.assignments.map(assignment => <div key={assignment.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3 text-xs">
                      <span className="font-bold">{assignment.title}</span>
                      <span>{assignment.status === 'GRADED' ? 'مصحح' : assignment.status === 'OVERDUE' ? 'متأخر' : assignment.status === 'NOT_SUBMITTED' ? 'لم يسلّم' : assignment.status === 'NEEDS_REVISION' ? 'يحتاج تعديل' : 'بانتظار التصحيح'}{assignment.score != null ? ` — ${assignment.score}/${assignment.points}` : ''}</span>
                      {(() => {
                        const record = assignments.find(item => item.id === assignment.id)
                        const submission = record?.submissions.find(item => item.id === assignment.submissionId && item.userId === student.userId)
                        if (!record || !submission) return null
                        return <div className="w-full space-y-2 border-t border-slate-200 pt-2">
                          {submission.answerText && <p className="whitespace-pre-wrap text-slate-700">{submission.answerText}</p>}
                          {submission.fileName && <a className="text-blue-700 underline" href={submission.fileUrl || submission.downloadUrl || `/api/admin/assignments/file?id=${submission.id}`} target="_blank" rel="noreferrer">المرفق: {submission.fileName}</a>}
                          {submission.feedback && <p className="text-emerald-700">ملاحظة التصحيح: {submission.feedback}</p>}
                          <Button size="sm" type="button" onClick={() => gradeSubmission(submission, record)}>فتح التصحيح</Button>
                        </div>
                      })()}
                    </div>)}
                  </div>
                </details>)}
                <div className="flex items-center gap-3">
                  <Button variant="outline" disabled={adminRosterLoading || adminRosterPage <= 1} onClick={() => loadAdminRoster(adminRosterPage - 1)}>السابق</Button>
                  <span className="text-xs">صفحة {adminRosterPage} من {Math.max(1, adminRoster.totalPages)}</span>
                  <Button variant="outline" disabled={adminRosterLoading || !adminRoster.nextCursor} onClick={() => loadAdminRoster(adminRosterPage + 1)}>التالي</Button>
                </div>
              </div>}
            </CardContent>
          </Card>
          {/* الواجبات والتكليفات */}
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <FileCheck2 className="h-4.5 w-4.5 text-[#a8841a]" />
                    الواجبات والتكليفات الأكاديمية ({assignments.length})
                  </h2>
                  <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">هذه الواجبات تظهر للطالب، ويسلّمها نصاً أو ملفاً. تصحّحها الإدارة أو المشرف المكلّف، وتدخل في المسار الأكاديمي.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={suggestAssignments} disabled={suggestingAssignments || books.length === 0} className="border-[#c9a227] text-xs font-bold text-[#a8841a]">
                    {suggestingAssignments ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                    اقترح واجبات من بنك المعرفة
                  </Button>
                  {assignmentSuggestionProgress && <span role="status" aria-live="polite" className="text-xs text-slate-600">{assignmentSuggestionProgress}</span>}
                  {assignmentForm.id && (
                    <Button size="sm" variant="outline" onClick={resetAssignmentForm} className="text-xs font-bold">إلغاء التعديل</Button>
                  )}
                </div>
              </div>

              <div className="grid gap-3 rounded-2xl bg-[#f8fafc] p-4 lg:grid-cols-6">
                <div className="lg:col-span-2">
                  <Label className="text-[10px] font-black text-slate-500">عنوان الواجب</Label>
                  <Input value={assignmentForm.title} onChange={(e) => setAssignmentForm({ ...assignmentForm, title: e.target.value })} placeholder="مثال: تحليل حالة تطبيقية" className="mt-1 text-xs" />
                </div>
                <div>
                  <Label className="text-[10px] font-black text-slate-500">الفصل</Label>
                  <Select value={assignmentForm.semester} onValueChange={(v) => { invalidateAssignmentGeneration(); setSuggestingAssignments(false); setAssignmentSuggestions([]); setAssignmentSuggestionProgress(''); setAssignmentForm({ ...assignmentForm, semester: v, unitId: '', sourceKnowledgeIds: null }) }}>
                    <SelectTrigger className="mt-1 h-10 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">الفصل الأول</SelectItem>
                      <SelectItem value="2">الفصل الثاني</SelectItem>
                      <SelectItem value="3">بحث/مشروع</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 lg:col-span-2">
                  <Label htmlFor="assignment-reference-unit" className="text-[10px] font-black text-slate-500">الوحدة المرجعية للواجب</Label>
                  <Select value={assignmentForm.unitId || 'NONE'} onValueChange={(v) => setAssignmentForm({ ...assignmentForm, unitId: v === 'NONE' ? '' : v, sourceKnowledgeIds: null })}>
                    <SelectTrigger id="assignment-reference-unit" className="mt-1 min-h-10 w-full whitespace-normal text-xs data-[size=default]:h-auto *:data-[slot=select-value]:line-clamp-none *:data-[slot=select-value]:block *:data-[slot=select-value]:whitespace-normal [overflow-wrap:anywhere]"><SelectValue placeholder="حدد وحدة المنهج" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="NONE">غير مربوط بوحدة — تصحيح بشري دون مرجع وحدة</SelectItem>
                      {curriculumUnits.filter((unit) => Number(assignmentForm.semester) === 3 || Number(unit.semester || 1) === Number(assignmentForm.semester)).map((unit) => (
                        <SelectItem key={unit.id} value={unit.id}>{unit.title}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-[10px] font-black text-slate-500">نوع التكليف</Label>
                  <Select value={assignmentForm.type} onValueChange={(v) => setAssignmentForm({ ...assignmentForm, type: v })}>
                    <SelectTrigger className="mt-1 h-10 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="REPORT">تقرير</SelectItem>
                      <SelectItem value="CASE_STUDY">دراسة حالة</SelectItem>
                      <SelectItem value="SUMMARY">تلخيص كتاب</SelectItem>
                      <SelectItem value="PROJECT">مشروع تطبيقي</SelectItem>
                      <SelectItem value="REFLECTION">تأمل مهني</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-[10px] font-black text-slate-500">النقاط</Label>
                  <Input type="number" value={assignmentForm.points} onChange={(e) => setAssignmentForm({ ...assignmentForm, points: e.target.value })} className="mt-1 text-xs" />
                </div>
                <div>
                  <Label className="text-[10px] font-black text-slate-500">وزنه %</Label>
                  <Input type="number" value={assignmentForm.weight} onChange={(e) => setAssignmentForm({ ...assignmentForm, weight: e.target.value })} className="mt-1 text-xs" />
                </div>
                <div className="lg:col-span-4">
                  <Label className="text-[10px] font-black text-slate-500">وصف الواجب وتعليمات التسليم</Label>
                  <Textarea rows={3} value={assignmentForm.description} onChange={(e) => setAssignmentForm({ ...assignmentForm, description: e.target.value })} placeholder="اكتب المطلوب من الطالب، طريقة التحليل، وعدد الكلمات أو شكل الملف المطلوب" className="mt-1 text-xs" />
                </div>
                <div>
                  <Label className="text-[10px] font-black text-slate-500">مدة تسليم الواجب بالأيام (اختياري للواجب المرتبط بوحدة)</Label>
                  <Input type="number" min={1} max={365} step={1} value={assignmentForm.dueDays} onChange={(e) => setAssignmentForm({ ...assignmentForm, dueDays: e.target.value, dueAt: '' })} placeholder="مثال: 14" className="mt-1 text-xs" />
                  {assignmentForm.unitId && curriculumUnits.some((u) => u.id === assignmentForm.unitId && Number(u.semester) === Number(assignmentForm.semester)) ? (
                    <p className="mt-1 text-[11px] font-bold text-emerald-800">مرتبط بوحدة دراسية: يبدأ احتساب مهلة الواجب مع موعد الوحدة لكل طالب، وتنتهي افتراضياً عند نهايتها. يمكن للطالب التسليم مبكرًا ما دام الفصل متاحًا. {assignmentForm.dueAt ? 'هذا واجب قديم: تُستخدم مدة الوحدة كاملة إلى أن تعدّل حقل الأيام.' : assignmentForm.dueDays ? 'المدة المحددة تبدأ من فتح الوحدة ولا تتجاوز نهاية الوحدة.' : 'اترك عدد الأيام فارغاً لاستخدام مدة الوحدة كاملة.'}</p>
                  ) : (
                    <p className="mt-1 text-[11px] font-bold text-slate-600">غير مرتبط بوحدة في هذا الفصل: أدخل مدة بالأيام تُحسب من تاريخ تسجيل كل طالب في البرنامج.</p>
                  )}
                  {assignmentForm.id && assignmentForm.dueAt ? (
                    <p className="mt-1 text-[10px] font-bold text-amber-700">هذا الواجب له تاريخ ثابت قديم. {assignmentForm.unitId ? 'ستُستخدم نافذة الوحدة للواجب المرتبط بها.' : 'سيبقى التاريخ القديم حتى تختار مدة جديدة بالأيام.'} تغيير حقل الأيام يستبدل التاريخ القديم.</p>
                  ) : null}
                </div>
                <div>
                  <Label className="text-[10px] font-black text-slate-500">الحالة</Label>
                  <Select value={assignmentForm.status} onValueChange={(v) => setAssignmentForm({ ...assignmentForm, status: v })}>
                    <SelectTrigger className="mt-1 h-10 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PUBLISHED">منشور</SelectItem>
                      <SelectItem value="DRAFT">مسودة</SelectItem>
                      <SelectItem value="ARCHIVED">مؤرشف</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="lg:col-span-6">
                  <Label className="text-[10px] font-black text-slate-500">معايير التصحيح Rubric</Label>
                  <Textarea rows={2} value={assignmentForm.rubric} onChange={(e) => setAssignmentForm({ ...assignmentForm, rubric: e.target.value })} placeholder="مثال: وضوح المشكلة 20%، التحليل 40%، الأدلة 20%، جودة العرض 20%" className="mt-1 text-xs" />
                </div>
                <div className="lg:col-span-6">
                  <Button onClick={saveAssignment} disabled={savingAssignment} className="w-full bg-[#0f2b46] font-black text-[#e0b83a] hover:bg-[#12365c]">
                    {savingAssignment ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Plus className="ml-2 h-4 w-4" />}
                    {assignmentForm.id ? 'حفظ تعديل الواجب' : 'إضافة واجب للبرنامج'}
                  </Button>
                </div>
              </div>

              {assignmentSuggestions.length > 0 && (
                <div className="mt-4 rounded-2xl border border-[#c9a227]/35 bg-[#fffaf0] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
                      <Bot className="h-4 w-4 text-[#a8841a]" /> واجبات مقترحة من بنك المعرفة
                    </h3>
                    <Button size="sm" onClick={addAllAssignmentSuggestions} disabled={savingAssignment} className="bg-[#0f2b46] text-[10px] font-black text-[#e0b83a] hover:bg-[#12365c]">
                      <Plus className="ml-1 h-3 w-3" /> إضافة كل الواجبات
                    </Button>
                  </div>
                  <div className="grid gap-3 lg:grid-cols-2">
                    {assignmentSuggestions.map((s, i) => (
                      <article key={`${s.title}-${i}`} className={`rounded-xl border bg-white p-3 shadow-sm ${s.added ? 'border-emerald-200 opacity-70' : 'border-[#c9a227]/20'}`}>
                        <div className="mb-2 flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="text-[9px] font-black">{assignmentTypeLabel(s.type)}</Badge>
                          <Badge variant="outline" className="text-[9px] font-black">{s.semester === 2 ? 'الفصل الثاني' : s.semester === 3 ? 'بحث/مشروع' : 'الفصل الأول'}</Badge>
                          <Badge className="bg-[#f7edd0] text-[9px] font-black text-[#a8841a] hover:bg-[#f7edd0]">{s.points} نقاط</Badge>
                          {s.weight > 0 && <Badge className="bg-emerald-50 text-[9px] font-black text-emerald-700 hover:bg-emerald-50">وزن {s.weight}%</Badge>}
                        </div>
                        <h4 className="text-xs font-black leading-5 text-[#0f2b46]">{s.title}</h4>
                        <p className="mt-1 line-clamp-4 text-[11px] font-bold leading-5 text-slate-600">{s.description}</p>
                        {s.sourceKnowledgeTitles?.length ? (
                          <p className="mt-2 rounded-lg bg-slate-50 p-2 text-[10px] font-bold leading-5 text-slate-500">مصادر معرفية: {s.sourceKnowledgeTitles.slice(0, 4).join('، ')}</p>
                        ) : null}
                        <p className="mt-2 rounded-lg bg-emerald-50 p-2 text-[10px] font-bold leading-5 text-emerald-900">سيُتحقق عند الحفظ من وحدة الواجب وعناصر المعرفة المشار إليها، وتُحفظ المراجع الأصلية لإعادة استخدامها في التصحيح.</p>
                        <p className="mt-2 text-[10px] font-bold leading-5 text-[#a8841a]">معايير التصحيح: {s.rubric}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {s.added ? (
                            <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100"><CheckCircle2 className="ml-1 h-3 w-3" /> أُضيف</Badge>
                          ) : (
                            <Button size="sm" onClick={() => addAssignmentSuggestion(s)} disabled={savingAssignment} className="h-8 bg-[#c9a227] px-3 text-[10px] font-black text-[#0f2b46] hover:bg-[#e0b83a]">
                              <Plus className="ml-1 h-3 w-3" /> إضافة مباشرة
                            </Button>
                          )}
                          <Button size="sm" variant="outline" onClick={() => applyAssignmentSuggestionToForm(s)} className="h-8 px-3 text-[10px] font-black">
                            فتح للتعديل قبل الإضافة
                          </Button>
                        </div>
                      </article>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-3">
                {assignments.length === 0 ? (
                  <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">لا توجد واجبات حقيقية لهذا البرنامج بعد.</div>
                ) : assignments.map((a) => (
                  <div key={a.id} className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-black text-[#0f2b46]">{a.title}</h3>
                          <Badge variant="outline" className="text-[10px]">{a.semester === 2 ? 'الفصل الثاني' : a.semester === 3 ? 'بحث/مشروع' : 'الفصل الأول'}</Badge>
                          <Badge className="bg-[#f7edd0] text-[10px] text-[#a8841a] hover:bg-[#f7edd0]">{a.points} نقاط</Badge>
                          {a.weight > 0 && <Badge className="bg-emerald-50 text-[10px] text-emerald-700 hover:bg-emerald-50">وزن {a.weight}%</Badge>}
                          <Badge variant="outline" className={`text-[10px] ${a.status === 'PUBLISHED' ? 'border-emerald-200 text-emerald-700' : a.status === 'DRAFT' ? 'border-amber-200 text-amber-700' : 'border-slate-200 text-slate-500'}`}>{a.status === 'PUBLISHED' ? 'منشور' : a.status === 'DRAFT' ? 'مسودة' : 'مؤرشف'}</Badge>
                        </div>
                        <p className="mt-1 text-[11px] font-bold text-indigo-700">
                          {a.unitId && curriculumUnits.some((u) => u.id === a.unitId && Number(u.semester) === Number(a.semester))
                            ? `تبدأ مهلة الواجب عند موعد الوحدة لكل طالب (والتسليم المبكر متاح)، وتنتهي ${a.dueAt ? 'مع نهاية الوحدة تلقائياً (تاريخ ثابت قديم محفوظ)' : a.dueDays ? `بعد ${a.dueDays} يوم من بداية الوحدة (أو نهايتها، أيهما أقرب)` : 'مع نهاية الوحدة تلقائياً'}`
                            : a.dueAt ? `موعد ثابت قديم: ${new Date(a.dueAt).toLocaleDateString('ar-EG')} — عدّله إلى أيام لكل طالب`
                            : a.dueDays ? `المدة: ${a.dueDays} يوم من ${Number(a.semester) > 1 ? 'اعتماد الفصل السابق' : 'تسجيل الطالب'}` : 'لا توجد مهلة محددة'}
                        </p>
                        <p className="mt-1 text-xs font-bold leading-6 text-slate-600">{a.description}</p>
                        {a.rubric && <p className="mt-1 rounded-lg bg-slate-50 p-2 text-[11px] font-bold leading-5 text-slate-500">معايير التصحيح: {a.rubric}</p>}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button size="sm" variant="outline" onClick={() => editAssignment(a)} className="text-xs font-bold">تعديل</Button>
                        <Button size="sm" variant="ghost" onClick={() => deleteAssignment(a.id)} className="text-red-500 hover:bg-red-50"><Trash2 className="h-4 w-4" /></Button>
                      </div>
                    </div>
                    <div className="mt-3 rounded-xl bg-[#f8fafc] p-3">
                      <p className="mb-2 text-xs font-black text-[#0f2b46]">تسليمات الطلاب ({a.submissionsCount})</p>
                      {a.submissions.length === 0 ? (
                        <p className="text-[11px] font-bold text-slate-500">لا توجد تسليمات بعد.</p>
                      ) : (
                        <div className="space-y-2">
                          {a.submissions.slice(0, 3).map((s) => (
                            <div key={s.id} className="rounded-xl bg-white p-3 text-[11px] font-bold leading-5 text-slate-600 ring-1 ring-slate-100">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="font-black text-[#0f2b46]">{s.studentName} <span className="font-bold text-slate-400">{s.studentEmail}</span></p>
                                <div className="flex flex-wrap items-center gap-1">
                                  <Badge variant="outline" className="text-[9px]">{s.status === 'GRADED' ? 'مصحح' : s.status === 'NEEDS_REVISION' ? 'يحتاج تعديل' : 'بانتظار التصحيح'}</Badge>
                                  {s.score != null && <Badge className="bg-emerald-50 text-[9px] text-emerald-700 hover:bg-emerald-50">{s.score}/{a.points}</Badge>}
                                </div>
                              </div>
                              {s.answerText && <p className="mt-2 rounded-lg bg-slate-50 p-2">{s.answerText.slice(0, 600)}{s.answerText.length > 600 ? '…' : ''}</p>}
                              {s.fileName && (
                                <a href={s.fileUrl || s.downloadUrl || `/api/admin/assignments/file?id=${s.id}`} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[#1d4ed8] hover:bg-blue-100">
                                  <FileText className="h-3 w-3" /> ملف مرفق: {s.fileName} {s.size ? `(${Math.ceil(s.size / 1024)} ك.ب)` : ''}
                                </a>
                              )}
                              {s.feedback && <p className="mt-1 text-emerald-700">ملاحظة التصحيح: {s.feedback}</p>}
                              <div className="mt-2 flex flex-wrap gap-2">
                                <Button size="sm" onClick={() => gradeSubmission(s, a)} disabled={gradingSubmissionId === s.id} className="h-8 bg-emerald-600 px-3 text-[10px] font-black text-white hover:bg-emerald-700">
                                  {gradingSubmissionId === s.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'تصحيح'}
                                </Button>
                                <Button size="sm" variant="outline" onClick={() => requestAssignmentRevision(s)} disabled={gradingSubmissionId === s.id} className="h-8 px-3 text-[10px] font-black text-amber-700">
                                  طلب تعديل
                                </Button>
                              </div>
                            </div>
                          ))}
                          {a.submissions.length > 3 && (
                            <div className="rounded-xl border border-[#c9a227]/20 bg-[#fffaf0] p-3 text-[11px] font-bold leading-5 text-[#7a5b13]">
                              تظهر آخر 3 تسليمات فقط هنا حتى لا تتكدس الصفحة. افتح مركز التصحيح لعرض كل التسليمات وفرزها حسب الطالب والحالة.
                              <Button size="sm" variant="outline" onClick={() => { setWorkspaceTab('grading'); setGradingSearch(a.title) }} className="mt-2 h-8 border-[#c9a227] px-3 text-[10px] font-black text-[#a8841a]">
                                فتح كل التسليمات في مركز التصحيح
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
          </TabsContent>

          <TabsContent value="grading" className="mt-0 space-y-4">
            <Card className="border-[#0f2b46]/10 bg-white">
              <CardContent className="p-5 sm:p-6">
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-base font-black text-[#0f2b46]">
                      <CheckCircle2 className="h-5 w-5 text-[#a8841a]" /> مركز التصحيح والمراجعة
                    </h2>
                    <p className="mt-1 text-xs font-bold leading-6 text-slate-500">
                      تخصص: {selectedProgram?.titleAr || 'اختر تخصصاً'} — هنا تُصحح تسليمات الواجبات بدل تكدسها داخل بطاقة كل واجب. الامتحانات الآلية تظهر ملخصاتها واعتراضاتها في الأسفل.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-center text-[10px] font-black sm:grid-cols-4">
                    <div className="rounded-2xl bg-amber-50 px-3 py-2 text-amber-700"><p className="text-lg">{pendingGradingCount}</p><p>بانتظار</p></div>
                    <div className="rounded-2xl bg-emerald-50 px-3 py-2 text-emerald-700"><p className="text-lg">{gradedCount}</p><p>مصحح</p></div>
                    <div className="rounded-2xl bg-orange-50 px-3 py-2 text-orange-700"><p className="text-lg">{revisionCount}</p><p>تعديل</p></div>
                    <div className="rounded-2xl bg-blue-50 px-3 py-2 text-blue-700"><p className="text-lg">{exams.reduce((sum, e) => sum + (e.attemptsCount || 0), 0)}</p><p>محاولات امتحان</p></div>
                  </div>
                </div>

                <div className="grid gap-2 rounded-2xl border border-slate-100 bg-slate-50 p-3 sm:grid-cols-[1fr_160px_160px_140px]">
                  <Input value={gradingSearch} onChange={(e) => { setGradingSearch(e.target.value); setGradingPage(1) }} placeholder="ابحث باسم الطالب أو عنوان الواجب" className="bg-white" />
                  <Select value={gradingStatusFilter} onValueChange={(v) => { setGradingStatusFilter(v); setGradingPage(1) }}>
                    <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PENDING">بانتظار التصحيح</SelectItem>
                      <SelectItem value="SUBMITTED">مسلم فقط</SelectItem>
                      <SelectItem value="NEEDS_REVISION">يحتاج تعديل</SelectItem>
                      <SelectItem value="GRADED">مصحح</SelectItem>
                      <SelectItem value="ALL">كل الحالات</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={gradingSemesterFilter} onValueChange={(v) => { setGradingSemesterFilter(v); setGradingPage(1) }}>
                    <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">كل الفصول</SelectItem>
                      <SelectItem value="1">الفصل الأول</SelectItem>
                      <SelectItem value="2">الفصل الثاني</SelectItem>
                      <SelectItem value="3">بحث/مشروع</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={String(gradingPageSize)} onValueChange={(v) => { setGradingPageSize(Number(v)); setGradingPage(1) }}>
                    <SelectTrigger className="bg-white"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="10">عرض 10</SelectItem>
                      <SelectItem value="25">عرض 25</SelectItem>
                      <SelectItem value="50">عرض 50</SelectItem>
                      <SelectItem value="100">عرض 100</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="mt-4 space-y-3">
                  {filteredGradingQueue.length === 0 ? (
                    <div className="rounded-2xl bg-slate-50 p-8 text-center text-sm font-bold text-slate-500">لا توجد تسليمات مطابقة للفلتر الحالي.</div>
                  ) : pagedGradingGroups.map((student) => (
                    <details key={student.studentId} className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
                      <summary className="cursor-pointer select-none text-sm font-black text-[#0f2b46]">
                        {student.name} <span className="text-xs font-bold text-slate-500">{student.email} — {student.entries.length} تسليم — {student.entries.filter(({ submission }) => submission.status !== 'GRADED').length} بانتظار التصحيح</span>
                      </summary>
                      <div className="mt-3 space-y-3">
                      {student.entries.map(({ assignment, submission }) => (
                    <article key={submission.id} className="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className="text-[10px]">{assignment.semester === 2 ? 'الفصل الثاني' : assignment.semester === 3 ? 'بحث/مشروع' : 'الفصل الأول'}</Badge>
                            <Badge className={`text-[10px] ${submission.status === 'GRADED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : submission.status === 'NEEDS_REVISION' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-red-100 text-red-700 hover:bg-red-100'}`}>{submission.status === 'GRADED' ? 'مصحح' : submission.status === 'NEEDS_REVISION' ? 'يحتاج تعديل' : 'بانتظار التصحيح'}</Badge>
                            {submission.score != null && <Badge className="bg-emerald-50 text-[10px] text-emerald-700 hover:bg-emerald-50">{submission.score}/{assignment.points}</Badge>}
                          </div>
                          <h3 className="mt-2 text-sm font-black text-[#0f2b46]">{assignment.title}</h3>
                          <p className="mt-1 text-xs font-bold text-slate-500">{submission.studentName || 'طالب'} — {submission.studentEmail || 'بريد غير متوفر'}</p>
                          {submission.answerText && <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs font-bold leading-6 text-slate-600">{submission.answerText.slice(0, 900)}{submission.answerText.length > 900 ? '…' : ''}</p>}
                          {submission.fileName && (
                            <a href={submission.fileUrl || submission.downloadUrl || `/api/admin/assignments/file?id=${submission.id}`} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-xs font-bold text-[#1d4ed8] hover:bg-blue-100">
                              <FileText className="h-3.5 w-3.5" /> ملف مرفق: {submission.fileName} {submission.size ? `(${Math.ceil(submission.size / 1024)} ك.ب)` : ''}
                            </a>
                          )}
                          {submission.feedback && <p className="mt-2 rounded-xl bg-emerald-50 p-2 text-xs font-bold leading-5 text-emerald-700">ملاحظة التصحيح: {submission.feedback}</p>}
                        </div>
                        <div className="flex shrink-0 flex-col gap-2 sm:w-36">
                          <Button size="sm" onClick={() => gradeSubmission(submission, assignment)} disabled={gradingSubmissionId === submission.id} className="h-9 bg-emerald-600 px-3 text-[11px] font-black text-white hover:bg-emerald-700">
                            {gradingSubmissionId === submission.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'تصحيح'}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => requestAssignmentRevision(submission, assignment)} disabled={gradingSubmissionId === submission.id} className="h-9 px-3 text-[11px] font-black text-amber-700">
                            طلب تعديل
                          </Button>
                        </div>
                      </div>
                    </article>
                      ))}
                      </div>
                    </details>
                  ))}
                </div>
                <div className="mt-3">
                  <AdminPager page={currentGradingPage} pageSize={gradingPageSize} total={groupedGradingQueue.length} onPageChange={setGradingPage} label="طالب" />
                </div>
              </CardContent>
            </Card>

            <Card className="border-[#0f2b46]/10 bg-white">
              <CardContent className="p-5 sm:p-6">
                <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><ClipboardList className="h-4 w-4 text-[#a8841a]" /> متابعة الامتحانات لهذا التخصص</h3>
                <p className="mt-1 text-xs font-bold leading-6 text-slate-500">الامتحانات الموضوعية تُصحح آلياً. راجع عدد المحاولات وحالات الأسئلة، واعتراضات النتائج من هنا.</p>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {exams.length === 0 ? <div className="rounded-2xl bg-slate-50 p-5 text-center text-xs font-bold text-slate-500">لا توجد امتحانات لهذا التخصص بعد.</div> : exams.map((exam) => (
                    <div key={exam.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-black text-[#0f2b46]">{exam.title}</p>
                          <p className="mt-1 text-[11px] font-bold text-slate-500">{exam.semester === 2 ? 'الفصل الثاني' : 'الفصل الأول'} — {exam.questionCount} سؤال — {exam.attemptsCount} محاولة</p>
                        </div>
                        <Badge className={exam.status === 'READY' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : exam.status === 'REVIEW' ? 'bg-amber-100 text-amber-700 hover:bg-amber-100' : 'bg-slate-100 text-slate-700 hover:bg-slate-100'}>{exam.status}</Badge>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {exam.pendingReview > 0 && <Button size="sm" onClick={() => setReviewingExam({ id: exam.id, title: exam.title })} className="h-8 bg-[#0f2b46] px-3 text-[10px] font-black text-[#f5f0e1]">مراجعة الأسئلة ({exam.pendingReview})</Button>}
                        <Button size="sm" variant="outline" onClick={() => setWorkspaceTab('exams')} className="h-8 px-3 text-[10px] font-black">فتح تبويب الامتحانات</Button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 rounded-2xl border border-blue-100 bg-blue-50 p-3">
                  <AdminAppealsSection />
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="books" className="mt-0 space-y-4">
          {/* الكتب المقررة */}
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                  <BookMarked className="h-4.5 w-4.5 text-[#a8841a]" />
                  الكتب المقررة التي يجب على الطالب قراءتها ({books.length})
                </h2>
                <Button size="sm" variant="outline" onClick={suggest} disabled={suggesting} className="border-[#c9a227] font-bold text-[#a8841a]">
                  {suggesting ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                  اقترح كتباً بالذكاء الاصطناعي
                </Button>
              </div>

              <Tabs value={booksSubTab} onValueChange={setBooksSubTab} dir="rtl" className="space-y-4">
                <TabsList className="flex h-auto w-full flex-wrap gap-1 bg-slate-50 p-1">
                  <TabsTrigger value="current" className="text-[10px] font-black sm:text-xs">الكتب الحالية ({books.length})</TabsTrigger>
                  <TabsTrigger value="add" className="text-[10px] font-black sm:text-xs">إضافة كتاب</TabsTrigger>
                  <TabsTrigger value="ai" className="text-[10px] font-black sm:text-xs">توليد/اقتراح كتب AI ({suggestions.length})</TabsTrigger>
                </TabsList>

                <TabsContent value="current" className="mt-0">
              {/* أدوات عرض محلية فقط — بحث وفلاتر على البيانات المحمّلة أصلاً، بلا أي طلب شبكة */}
              <div className="mb-3 flex flex-wrap items-end gap-2">
                <div className="min-w-44 flex-1 space-y-1">
                  <Label className="text-[10px] font-black text-slate-500">بحث بعنوان الكتاب أو المؤلف</Label>
                  <Input value={bookSearch} onChange={(e) => setBookSearch(e.target.value)} placeholder="ابحث بالعربية أو الإنجليزية أو اسم المؤلف..." className="h-9 text-xs" />
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] font-black text-slate-500">الفصل الدراسي</Label>
                  <Select value={bookSemesterFilter} onValueChange={setBookSemesterFilter}>
                    <SelectTrigger className="h-9 w-36 text-xs font-bold"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">كل الفصول</SelectItem>
                      <SelectItem value="1">الفصل الأول</SelectItem>
                      <SelectItem value="2">الفصل الثاني</SelectItem>
                      <SelectItem value="NONE">عام للبرنامج</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-[10px] font-black text-slate-500">مصدر القراءة</Label>
                  <Select value={bookSourceFilter} onValueChange={setBookSourceFilter}>
                    <SelectTrigger className="h-9 w-40 text-xs font-bold"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">كل الكتب</SelectItem>
                      <SelectItem value="NEEDS_SOURCE">يحتاج مصدر قراءة</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {(bookSearch.trim() || bookSemesterFilter !== 'ALL' || bookSourceFilter !== 'ALL') && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => { setBookSearch(''); setBookSemesterFilter('ALL'); setBookSourceFilter('ALL') }} className="h-9 text-xs font-black text-slate-500">
                    مسح الفلاتر
                  </Button>
                )}
              </div>
              <p className="mb-2 text-[10px] font-bold text-slate-400">عرض {filteredBooks.length} من أصل {books.length} كتاب</p>
              {loadingBooks ? (
                <div className="flex h-24 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#c9a227]" /></div>
              ) : books.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">
                  لا توجد كتب مقررة لهذا التخصص بعد — أضفها يدوياً بالأسفل أو اطلب اقتراحات خبير الذكاء الاصطناعي
                </div>
              ) : filteredBooks.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-6 text-center text-xs text-slate-500">
                  لا توجد نتائج مطابقة لعوامل العرض الحالية — جرّب تعديل البحث أو مسح الفلاتر
                </div>
              ) : (
                <div className="aact-scroll max-h-80 space-y-2.5 overflow-y-auto">
                  {filteredBooks.map((b, i) => (
                    <div key={b.id} className="rounded-xl border border-slate-100 bg-white p-3.5">
                      <div className="flex items-start gap-3">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#0f2b46] text-[10px] font-black text-[#e0b83a]">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="text-xs font-extrabold text-[#0f2b46]">{b.title}</h3>
                          {b.source === 'AI' ? (
                            <Badge className="bg-[#f7edd0] text-[9px] text-[#a8841a] hover:bg-[#f7edd0]">اقتراح خبير AI</Badge>
                          ) : (
                            <Badge variant="outline" className="border-slate-200 px-1.5 py-0 text-[9px] text-slate-500">إدارة</Badge>
                          )}
                          {b.semester ? (
                            <Badge variant="outline" className="border-[#c9a227]/40 text-[9px] text-[#a8841a]">
                              <Layers className="ml-0.5 h-2.5 w-2.5" /> {b.semester === 2 ? 'الفصل الثاني' : 'الفصل الأول'}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="border-slate-200 text-[9px] text-slate-400">عام للبرنامج</Badge>
                          )}
                        </div>
                        {(b.author || b.year) && (
                          <p className="mt-0.5 text-[10px] font-bold text-slate-500">{b.author}{b.year ? ` — ${b.year}` : ''}{b.titleEn ? ` · ${b.titleEn}` : ''}</p>
                        )}
                        {(b.linkReadStatus || b.hasFile || bookNeedsReadableSource(b)) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {b.linkReadStatus && (
                            <Badge className={`${LINK_READ_META[b.linkReadStatus]?.cls || 'bg-slate-100 text-slate-600'} text-[9px] hover:bg-inherit`}>
                              {LINK_READ_META[b.linkReadStatus]?.label || b.linkReadStatus}
                            </Badge>
                          )}
                          {b.hasFile && (
                            <Badge className="bg-emerald-100 text-[9px] text-emerald-700 hover:bg-emerald-100">
                              <FileText className="ml-0.5 h-2.5 w-2.5" /> ملف مرفوع
                            </Badge>
                          )}
                          {bookNeedsReadableSource(b) && (
                            <Badge className="bg-amber-100 text-[9px] text-amber-700 hover:bg-amber-100">يحتاج مصدر قراءة</Badge>
                          )}
                        </div>
                        )}
                      </div>
                      <Button type="button" size="sm" variant="outline" id={`book-toggle-${b.id}`} aria-expanded={expandedBookId === b.id} aria-controls={`book-details-${b.id}`} onClick={() => setExpandedBookId((cur) => (cur === b.id ? null : b.id))} className="shrink-0 text-[10px] font-black">
                        <ChevronDown className={`ml-1 h-3 w-3 transition-transform ${expandedBookId === b.id ? 'rotate-180' : ''}`} />
                        {expandedBookId === b.id ? 'إخفاء التفاصيل' : 'عرض التفاصيل'}
                      </Button>
                      </div>
                      <div id={`book-details-${b.id}`} role="region" aria-labelledby={`book-toggle-${b.id}`} hidden={expandedBookId !== b.id} className="mt-3 border-t border-slate-100 pt-3">
                        {b.description && <p className="mt-1 text-[10px] leading-relaxed text-slate-500">{b.description}</p>}
                        {(b.levelPolicy || b.readingDepth || b.assessmentOrientation) && (
                          <div className="mt-2 rounded-xl bg-[#f8fafc] p-2 text-[10px] font-bold leading-5 text-slate-600">
                            {b.levelPolicy && <p><strong className="text-[#0f2b46]">سياسة المستوى:</strong> {b.levelPolicy}</p>}
                            {b.readingDepth && <p><strong className="text-[#0f2b46]">عمق القراءة:</strong> {b.readingDepth}</p>}
                            {b.assessmentOrientation && <p><strong className="text-[#0f2b46]">طبيعة التقييم:</strong> {b.assessmentOrientation}</p>}
                          </div>
                        )}
                        {b.linkReadStatus && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <Badge className={`${LINK_READ_META[b.linkReadStatus]?.cls || 'bg-slate-100 text-slate-600'} text-[9px] hover:bg-inherit`}>
                              {LINK_READ_META[b.linkReadStatus]?.label || b.linkReadStatus}
                            </Badge>
                            {b.linkReadNote && <span className="text-[10px] font-bold text-slate-400">{b.linkReadNote}</span>}
                          </div>
                        )}
                        {b.hasFile && (
                          <a href={`/api/books/${b.id}/download`} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-0.5 text-[10px] font-black text-emerald-700 hover:bg-emerald-100">
                            <FileText className="h-3 w-3" /> {b.fileName} ({Math.ceil((b.size || 0) / 1024)} ك.ب)
                          </a>
                        )}
                        {b.link && (
                          <a href={b.link} target="_blank" rel="noreferrer" className={`ml-1.5 mt-1.5 inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-black ${isCatalogLikeUiLink(b.link) || b.linkReadStatus === 'SEARCH_LINK_ONLY' ? 'bg-amber-50 text-amber-700 hover:bg-amber-100' : 'bg-blue-50 text-blue-700 hover:bg-blue-100'}`}>
                            <Link2 className="h-3 w-3" /> {isCatalogLikeUiLink(b.link) || b.linkReadStatus === 'SEARCH_LINK_ONLY' ? 'فتح رابط تحقق فقط' : 'فتح رابط القراءة'}
                          </a>
                        )}
                        {bookNeedsReadableSource(b) && (
                          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                            <p className="text-[10px] font-black leading-5 text-amber-800">
                              هذا الكتاب يحتاج مصدر قراءة فعلي حتى يقرأه المشرف الذكي ويدخله بنك المعرفة والامتحانات. ارفع ملف الكتاب أو ضع رابطه الرسمي المباشر.
                            </p>
                            <div className="mt-2 grid gap-2 lg:grid-cols-[1fr_auto]">
                              <Input
                                value={sourceLinks[b.id] || ''}
                                onChange={(e) => setSourceLinks((prev) => ({ ...prev, [b.id]: e.target.value }))}
                                placeholder="رابط PDF/TXT/HTML رسمي مفتوح — وليس Google Books"
                                className="h-8 bg-white text-[10px]"
                                dir="ltr"
                              />
                              <Button
                                size="sm"
                                onClick={() => updateBookSource(b)}
                                disabled={updatingSourceBookId === b.id}
                                className="h-8 bg-[#0f2b46] text-[10px] font-black text-[#e0b83a] hover:bg-[#12365c]"
                              >
                                {updatingSourceBookId === b.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                                {updatingSourceBookId === b.id && bookUploadProgress !== null ? `رفع ${bookUploadProgress}%` : 'تحديث وقراءة الكتاب'}
                              </Button>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <input
                                type="file"
                                accept=".pdf,.docx,.xlsx,.xls,.txt,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv"
                                onChange={(e) => {
                                  const picked = e.target.files?.[0] || null
                                  if (picked && picked.size > MAX_BOOK_FILE_SIZE) {
                                    toast({ title: 'حجم الملف كبير', description: 'الحد الحالي لملف الكتاب 10 ميجابايت.', variant: 'destructive' })
                                    e.target.value = ''
                                    setSourceFiles((prev) => ({ ...prev, [b.id]: null }))
                                    return
                                  }
                                  setSourceFiles((prev) => ({ ...prev, [b.id]: picked }))
                                }}
                                className="block w-full max-w-md text-[10px] text-slate-600 file:mr-2 file:rounded-lg file:border-0 file:bg-[#0f2b46] file:px-3 file:py-1.5 file:text-[10px] file:font-black file:text-[#e0b83a]"
                              />
                              {sourceFiles[b.id] && (
                                <Badge className="bg-emerald-100 text-[9px] text-emerald-700 hover:bg-emerald-100">
                                  <Upload className="ml-1 h-3 w-3" /> {sourceFiles[b.id]?.name}
                                </Badge>
                              )}
                            </div>
                            <p className="mt-2 text-[10px] font-bold leading-5 text-amber-700">
                              عند نجاح القراءة سيعيد النظام بناء بنك المعرفة تلقائياً، ثم تصبح أسئلة الامتحان والمشرف الذكي مبنية على نص الكتاب لا على عنوانه فقط.
                            </p>
                          </div>
                        )}
                        <div className="mt-3 flex justify-end">
                          <Button size="sm" variant="ghost" onClick={() => deleteBook(b.id)} className="shrink-0 text-red-400 hover:bg-red-50 hover:text-red-600">
                            <Trash2 className="ml-1 h-3.5 w-3.5" /> حذف الكتاب
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
                </TabsContent>

                <TabsContent value="ai" className="mt-0 space-y-4">
                  <div className="rounded-2xl border border-[#c9a227]/30 bg-[#fffaf0] p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <h3 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]"><Sparkles className="h-4 w-4 text-[#a8841a]" /> توليد/اقتراح كتب بالذكاء الاصطناعي</h3>
                        <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">يقترح كتباً بحسب الدرجة والتخصص، ثم تضيف الإدارة ما يناسب المنهج. الروابط غير المباشرة تبقى مراجع فقط حتى ترفع ملف الكتاب أو رابط قراءة مباشر.</p>
                      </div>
                      <Button size="sm" variant="outline" onClick={suggest} disabled={suggesting} className="border-[#c9a227] font-bold text-[#a8841a]">
                        {suggesting ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                        اقترح كتباً بالذكاء الاصطناعي
                      </Button>
                    </div>
                  </div>

              {/* اقتراحات خبير الذكاء الاصطناعي */}
              {suggestions.length > 0 ? (
                <div className="rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/40 p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
                      <Bot className="h-4 w-4 text-[#a8841a]" /> اقتراحات خبير الذكاء الاصطناعي وفق واقع التخصص عالمياً
                    </h3>
                    <Button size="sm" onClick={suggestAll} className="bg-[#0f2b46] text-[10px] font-black text-[#e0b83a] hover:bg-[#12365c]">
                      <Plus className="ml-1 h-3 w-3" /> إضافة الكل
                    </Button>
                  </div>
                  <div className="aact-scroll max-h-72 space-y-2 overflow-y-auto">
                    {suggestions.map((s, i) => (
                      <div key={i} className={`rounded-lg border bg-white p-3 ${s.added ? 'border-emerald-200 opacity-70' : 'border-[#c9a227]/20'}`}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h4 className="text-xs font-extrabold text-[#0f2b46]">{s.title}</h4>
                            <p className="mt-0.5 text-[10px] font-bold text-slate-500" dir="auto">{s.titleEn} — {s.author} {s.year && `(${s.year})`}</p>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {s.semester && <Badge variant="outline" className="border-[#c9a227]/40 text-[9px] text-[#a8841a]">الفصل {s.semester}</Badge>}
                              {s.levelPolicy && <Badge className="bg-[#0f2b46] text-[9px] text-[#e0b83a] hover:bg-[#0f2b46]">مخصص للدرجة</Badge>}
                              {s.assessmentOrientation && <Badge className="bg-blue-100 text-[9px] text-blue-700 hover:bg-blue-100">تقييم متخصص</Badge>}
                              {s.linkType && (
                                <Badge className={`${SUGGESTION_LINK_META[s.linkType]?.cls || 'bg-slate-100 text-slate-600'} text-[9px] hover:bg-inherit`}>
                                  {SUGGESTION_LINK_META[s.linkType]?.label || s.linkType}
                                </Badge>
                              )}
                            </div>
                            <p className="mt-1 text-[10px] leading-relaxed text-slate-600">{s.reason}</p>
                            {(s.levelPolicy || s.readingDepth || s.assessmentOrientation) && (
                              <div className="mt-1.5 rounded-lg bg-[#f8fafc] p-2 text-[10px] font-bold leading-5 text-slate-600">
                                {s.levelPolicy && <p><strong className="text-[#0f2b46]">سياسة المستوى:</strong> {s.levelPolicy}</p>}
                                {s.readingDepth && <p><strong className="text-[#0f2b46]">عمق القراءة:</strong> {s.readingDepth}</p>}
                                {s.assessmentOrientation && <p><strong className="text-[#0f2b46]">طبيعة الامتحان:</strong> {s.assessmentOrientation}</p>}
                              </div>
                            )}
                            {s.linkReadHint && (
                              <p className={`mt-1.5 rounded-lg p-2 text-[10px] font-bold leading-5 ${s.linkType === 'DIRECT_READABLE' ? 'bg-emerald-50 text-emerald-700' : s.linkType === 'UNKNOWN' ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>
                                {s.linkReadHint}
                              </p>
                            )}
                            {s.link && (
                              <a href={s.link} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2 py-0.5 text-[10px] font-black text-emerald-700 hover:bg-emerald-100">
                                <Link2 className="h-3 w-3" /> فتح رابط القراءة المباشر
                              </a>
                            )}
                            {!s.link && s.referenceLink && (
                              <a href={s.referenceLink} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-0.5 text-[10px] font-black text-amber-700 hover:bg-amber-100">
                                <Link2 className="h-3 w-3" /> رابط تحقق فقط — لا يقرأه النظام ككتاب
                              </a>
                            )}
                          </div>
                          {s.added ? (
                            <Badge className="shrink-0 bg-emerald-100 text-emerald-700 hover:bg-emerald-100"><CheckCircle2 className="ml-1 h-3 w-3" /> أُضيف</Badge>
                          ) : (
                            <Button size="sm" onClick={() => addBook(s)} disabled={adding} className="shrink-0 bg-[#c9a227] text-[10px] font-black text-[#0f2b46] hover:bg-[#e0b83a]">
                              <Plus className="ml-1 h-3 w-3" /> إضافة
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl bg-slate-50 p-6 text-center text-xs font-bold leading-6 text-slate-500">
                  اضغط زر «اقترح كتباً بالذكاء الاصطناعي» لتظهر هنا الكتب المقترحة حسب الدرجة والتخصص، ثم أضف المناسب منها للمنهج.
                </div>
              )}
                </TabsContent>

                <TabsContent value="add" className="mt-0">
              {/* نموذج إضافة كتاب */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                <h3 className="mb-3 flex items-center gap-1.5 text-xs font-black text-[#0f2b46]">
                  <Plus className="h-4 w-4 text-[#a8841a]" /> إضافة كتاب مقرر جديد
                </h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="text-[10px] font-black text-slate-600">اسم الكتاب (عربي) *</Label>
                    <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="مثال: إدارة الموارد البشرية الحديثة" className="mt-1 h-9 text-xs" />
                  </div>
                  <div>
                    <Label className="text-[10px] font-black text-slate-600">العنوان بالإنجليزية</Label>
                    <Input value={form.titleEn} onChange={(e) => setForm({ ...form, titleEn: e.target.value })} placeholder="Original title" className="mt-1 h-9 text-xs" dir="ltr" />
                  </div>
                  <div>
                    <Label className="text-[10px] font-black text-slate-600">المؤلف</Label>
                    <Input value={form.author} onChange={(e) => setForm({ ...form, author: e.target.value })} className="mt-1 h-9 text-xs" />
                  </div>
                  <div className="sm:col-span-2">
                    <Label className="text-[10px] font-black text-slate-600">رابط قراءة مباشر للكتاب (PDF / TXT / HTML نصي مفتوح)</Label>
                    <Input value={form.link} onChange={(e) => setForm({ ...form, link: e.target.value })} placeholder="https://example.com/book.pdf — وليس رابط Google Books أو صفحة بحث" className="mt-1 h-9 text-xs" dir="ltr" />
                    <p className="mt-1 text-[10px] font-bold leading-5 text-amber-700">
                      تنبيه: روابط Google Books وGoodreads وWorldCat وروابط البحث تُحفظ كمرجع فقط ولا يقرأها المشرف ككتاب. لبناء بنك المعرفة ارفع الملف أو ضع رابطاً مباشراً مفتوحاً.
                    </p>
                  </div>
                  <div>
                    <Label className="text-[10px] font-black text-slate-600">سنة النشر</Label>
                    <Input value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} className="mt-1 h-9 text-xs" />
                  </div>
                  <div className="sm:col-span-2">
                    <Label className="text-[10px] font-black text-slate-600">لماذا هذا الكتاب مطلوب في التخصص</Label>
                    <Textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="نبذة عن قيمة الكتاب ودوره في المنهج..." className="mt-1 min-h-16 text-xs" />
                  </div>
                  <div className="sm:col-span-2">
                    <Label className="text-[10px] font-black text-slate-600">الفصل الدراسي المعتمد عليه</Label>
                    <Select value={form.semester || 'any'} onValueChange={(v) => setForm({ ...form, semester: v === 'any' ? '' : v })}>
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">عام — يدخل في الفصلين</SelectItem>
                        <SelectItem value="1">الفصل الدراسي الأول</SelectItem>
                        <SelectItem value="2">الفصل الدراسي الثاني</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <Label className="text-[10px] font-black text-slate-600">ملف الكتاب (PDF / Word / Excel / TXT — رفع آمن مجزأ حتى 10 ميجابايت)</Label>
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        ref={fileRef}
                        type="file"
                        accept=".pdf,.docx,.xlsx,.xls,.txt,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain,text/csv"
                        onChange={(e) => {
                          const picked = e.target.files?.[0] || null
                          if (picked && picked.size > MAX_BOOK_FILE_SIZE) {
                            toast({ title: 'حجم الملف كبير', description: 'الحد الحالي لملف الكتاب 10 ميجابايت.', variant: 'destructive' })
                            e.target.value = ''
                            setFile(null)
                            return
                          }
                          setFile(picked)
                        }}
                        className="block w-full max-w-sm text-xs text-slate-600 file:mr-2 file:rounded-lg file:border-0 file:bg-[#0f2b46] file:px-3 file:py-1.5 file:text-[10px] file:font-black file:text-[#e0b83a]"
                      />
                      {file && <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100"><Upload className="ml-1 h-3 w-3" /> {file.name}</Badge>}
                    </div>
                    {bookUploadProgress !== null && adding && (
                      <div className="mt-2 text-[10px] font-black text-[#0f2b46]">جاري رفع الملف: {bookUploadProgress}%</div>
                    )}
                  </div>
                </div>
                <Button onClick={() => addBook()} disabled={adding} className="mt-4 bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                  {adding ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <Plus className="ml-1 h-4 w-4" />}
                  {bookUploadProgress !== null ? `رفع الملف ${bookUploadProgress}%` : 'إضافة الكتاب للكتب المقررة'}
                </Button>
              </div>
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>
          </TabsContent>

          <TabsContent value="exams" className="mt-0 space-y-4">
          <Card className="border-[#c9a227]/25 bg-[#fffaf0]">
            <CardContent className="p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                    <ClipboardList className="h-4.5 w-4.5 text-[#a8841a]" /> بنك الأسئلة المركزي لهذا البرنامج
                  </h2>
                  <p className="mt-1 text-xs font-bold text-slate-500">إدارة دائمة لبنك الأسئلة حتى بعد اعتماد المنهج وخروجه من مركز الجودة.</p>
                </div>
                <div className="grid grid-cols-4 gap-2 text-center text-[10px] font-black">
                  <div className="rounded-xl bg-white px-3 py-2 text-slate-600 ring-1 ring-[#c9a227]/20">الإجمالي<br /><span className="text-base text-[#0f2b46]">{questionBankStats?.total || 0}</span></div>
                  <div className="rounded-xl bg-white px-3 py-2 text-amber-700 ring-1 ring-[#c9a227]/20">مراجعة<br /><span className="text-base">{questionBankStats?.pending || 0}</span></div>
                  <div className="rounded-xl bg-white px-3 py-2 text-emerald-700 ring-1 ring-[#c9a227]/20">معتمد<br /><span className="text-base">{questionBankStats?.approved || 0}</span></div>
                  <div className="rounded-xl bg-white px-3 py-2 text-red-700 ring-1 ring-[#c9a227]/20">مرفوض<br /><span className="text-base">{questionBankStats?.rejected || 0}</span></div>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" className="bg-white text-xs font-black" onClick={() => setQuestionBankOpen(true)}>مراجعة بنك الأسئلة</Button>
                {questionBankProgress?.status === 'PARTIAL' && questionBankProgress.saved < questionBankProgress.requested ? (
                  <>
                    <Button size="sm" variant="outline" disabled={questionBankBusy === 'generate'} onClick={() => generateQuestionsForBank('resume')} className="bg-white text-xs font-black">
                      {questionBankBusy === 'generate' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                      إكمال الباقي ({questionBankProgress.saved} من {questionBankProgress.requested})
                    </Button>
                    <Button size="sm" variant="outline" disabled={questionBankBusy === 'generate'} onClick={() => generateQuestionsForBank('new')} className="bg-white text-xs font-black">بدء توليد جديد</Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" disabled={questionBankBusy === 'generate'} onClick={() => generateQuestionsForBank('new')} className="bg-white text-xs font-black">
                    {questionBankBusy === 'generate' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                    توليد أسئلة من بنك المعرفة
                  </Button>
                )}
                <Button size="sm" variant="outline" disabled={questionBankBusy === 'legacy-review'} onClick={markLegacyQuestionGroundingForReview} className="bg-white text-xs font-black">
                  {questionBankBusy === 'legacy-review' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  تعليم الأسئلة القديمة للمراجعة
                </Button>
                <Button size="sm" variant="outline" disabled={questionBankBusy === 'documentation'} onClick={runQuestionBankDocumentationBackfill} className="bg-white text-xs font-black">
                  {questionBankBusy === 'documentation' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  استكمال توثيق البنك
                </Button>
                <Button size="sm" variant="outline" className="bg-white text-xs font-black" onClick={() => setManualQuestionOpen(true)}>إضافة سؤال يدوي</Button>
                <Button size="sm" variant="outline" className="bg-white text-xs font-black" onClick={() => setImportQuestionsOpen(true)}>استيراد أسئلة</Button>
                <Button size="sm" variant="outline" className="bg-white text-xs font-black" disabled={questionBankBusy === 'exam-load'} onClick={openExamImport}>
                  {questionBankBusy === 'exam-load' ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : null}
                  نسخ من اختبار موجود
                </Button>
                <Button size="sm" variant="outline" disabled={questionBankBusy === 'units-load' || questionBankBusy === 'exam-1'} onClick={() => openBankExamDialog(1)} className="bg-white text-xs font-black">امتحان فصل 1 من البنك</Button>
                <Button size="sm" variant="outline" disabled={questionBankBusy === 'units-load' || questionBankBusy === 'exam-2'} onClick={() => openBankExamDialog(2)} className="bg-white text-xs font-black">امتحان فصل 2 من البنك</Button>
              </div>
              {questionBankDocumentationMessage && <p className="mt-2 text-[11px] font-black text-blue-700">{questionBankDocumentationMessage}</p>}
              {questionBankProgress ? (
                <div className="mt-4 rounded-2xl border border-[#c9a227]/20 bg-white p-3">
                  <div className="mb-2 flex items-center justify-between text-[11px] font-black text-slate-600">
                    <span>تقدم توليد بنك الأسئلة</span>
                    <span>{questionBankProgress.requested > 0 ? `${Math.min(questionBankProgress.saved, questionBankProgress.requested)} من ${questionBankProgress.requested}` : aiProgressLabel(questionBankProgress.saved, questionBankProgress.requested)}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-[#c9a227]" style={{ width: `${aiProgressPercent(questionBankProgress.saved, questionBankProgress.requested) ?? 0}%` }} />
                  </div>
                  {questionBankTraceLabel(questionBankProgress.trace) ? <p className="mt-2 text-[10px] font-bold text-slate-600">{questionBankTraceLabel(questionBankProgress.trace)}</p> : null}
                  {aiStatusHelp(questionBankProgress.status, questionBankProgress.lastError) ? <p className="mt-2 text-[10px] font-bold text-amber-700">{aiStatusHelp(questionBankProgress.status, questionBankProgress.lastError)}</p> : null}
                  {questionBankProgress.lastError && ['PAUSED', 'FAILED'].includes(String(questionBankProgress.status || '')) ? <p className="mt-1 break-words text-[9px] font-bold text-slate-500">الكود الأصلي: {questionBankProgress.lastError}</p> : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          {/* الاختبارات الشاملة المولدة */}
          <Card className="border-[#0f2b46]/10">
            <CardContent className="p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-black text-[#0f2b46]">
                  <ClipboardList className="h-4.5 w-4.5 text-[#a8841a]" />
                  امتحانات الفصول الدراسية المولدة من الكتب ({exams.length})
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={genSemester} onValueChange={(v) => { invalidateAssignmentGeneration(); setGenSemester(v) }}>
                    <SelectTrigger className="h-9 w-44 text-xs font-bold">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">امتحان الفصل الأول</SelectItem>
                      <SelectItem value="2">امتحان الفصل الثاني</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button size="sm" onClick={generateExam} disabled={generating} className="bg-emerald-600 font-black text-white hover:bg-emerald-700">
                    {generating ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : hasGeneratingExam ? <RefreshCw className="ml-1 h-3.5 w-3.5" /> : <Sparkles className="ml-1 h-3.5 w-3.5" />}
                    {hasGeneratingExam ? 'تحريك التوليد' : 'توليد بالذكاء الاصطناعي'}
                  </Button>
                  <p className="w-full text-[10px] leading-5 text-slate-500">ملاحظة للامتحان الشامل: يُفضّل إكمال قراءة الكتب وبناء بنك المعرفة قبل التوليد لضمان الاستناد إلى محتواها.</p>
                </div>
              </div>

              {exams.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-6 text-center text-xs leading-relaxed text-slate-500">
                  لم يولَّد امتحان لهذا التخصص بعد. كل برنامج له امتحانان: نهاية الفصل الأول ونهاية الفصل الثاني.<br />
                  عند التوليد يقرأ خبير الذكاء الاصطناعي كل الكتب المقررة ويحللها ثم يضع امتحاناً بمجموع كبير من الأسئلة المتنوعة
                  (اختيار من متعدد، صح/خطأ، إجابة قصيرة، مقالي، حالات عملية) بمدة لا تقل عن ساعتين — ثم تمرّ الأسئلة على مراجعتك واعتمادك قبل نشرها للطلاب.
                </div>
              ) : (
                <div className="space-y-3">
                  {exams.map((e) => {
                    const kickFailure = examKickFailures[e.id]
                    return (
                    <div key={e.id} className="rounded-xl border border-slate-100 bg-white p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-xs font-extrabold text-[#0f2b46]">{e.title}</h3>
                            <Badge variant="outline" className="border-[#0f2b46]/30 text-[9px] font-bold text-[#0f2b46]">
                              <Layers className="ml-0.5 h-2.5 w-2.5" /> {e.semester === 2 ? 'الفصل الثاني' : 'الفصل الأول'}
                            </Badge>
                            {e.status === 'GENERATING' && (
                              <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">
                                <Loader2 className="ml-1 h-3 w-3 animate-spin" /> جاري التوليد والتحليل ({e.questionCount} سؤالاً حتى الآن)...
                              </Badge>
                            )}
                            {['GENERATING', 'PAUSED'].includes(e.status) && <p className="w-full text-[10px] font-bold leading-5 text-slate-500">بنك الأسئلة: معتمد {e.bankApproved || 0} · بانتظار المراجعة {e.bankPendingReview || 0} (الامتحان يسحب المعتمد فقط)</p>}
                            {e.status === 'REVIEW' && (
                              <Badge className="bg-[#f7edd0] text-[#a8841a] hover:bg-[#f7edd0]">
                                <FileCheck2 className="ml-1 h-3 w-3" /> بانتظار مراجعتك واعتماد الأسئلة ({e.pendingReview} سؤالاً)
                              </Badge>
                            )}
                            {e.status === 'READY' && (
                              <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">
                                <CheckCircle2 className="ml-1 h-3 w-3" /> منشور للطلاب
                              </Badge>
                            )}
                            {e.status === 'FAILED' && (
                              <Badge className="bg-red-100 text-red-700 hover:bg-red-100"><XCircle className="ml-1 h-3 w-3" /> فشل</Badge>
                            )}
                            {e.status === 'PAUSED' && (
                              <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100"><AlertTriangle className="ml-1 h-3 w-3" /> متوقف: راجع سبب التوقف أدناه</Badge>
                            )}
                          </div>
                          {(e.status === 'FAILED' || e.status === 'PAUSED') && e.errorNote && (
                            <p className={`mt-1.5 flex items-center gap-1 text-[11px] font-bold ${e.status === 'PAUSED' ? 'text-amber-600' : 'text-red-500'}`}>
                              <AlertTriangle className="h-3 w-3" /> {examErrorMessage(e.errorNote)} — تم حفظ {e.questionCount} سؤالاً
                            </p>
                          )}
                          {e.status === 'REVIEW' && e.questionCount < FULL_EXAM_TARGET && (
                            <div className="mt-3 rounded-xl border border-orange-200 bg-orange-50/80 p-3">
                              <p className="text-[11px] font-bold leading-relaxed text-orange-800">
                                هذا امتحان غير مكتمل: {e.questionCount} من {FULL_EXAM_TARGET} سؤال. لا يمكن نشره قبل استكمال العدد والتحقق من التوثيق والتنوع والمراجعة البشرية.
                              </p>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => resumeExam(e)}
                                disabled={generating || hasGeneratingExam}
                                className="mt-2 h-8 border-orange-300 text-[10px] font-black text-orange-700 hover:bg-orange-100"
                              >
                                {generating ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                                استكمال بقية الامتحان من الكتب
                              </Button>
                            </div>
                          )}
                          {e.status === 'GENERATING' && (
                            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                              <p className="text-[11px] font-bold leading-relaxed text-amber-800">
                                التوليد يعمل على دفعات. إن بقي الرقم صفراً أو أردت إيقافه، استخدم الأزرار التالية: الإيقاف يحفظ ما تم توليده ويفتح المراجعة، والتحريك ينشئ دفعة أولية فوراً إذا كان عالقاً.
                              </p>
                              <div className="mt-2 flex flex-wrap gap-2">
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => stopExam(e)}
                                  disabled={stoppingExamId === e.id}
                                  className="h-8 text-[10px] font-black"
                                >
                                  {stoppingExamId === e.id ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <StopCircle className="ml-1 h-3.5 w-3.5" />}
                                  إيقاف التوليد وفتح المراجعة
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => resumeExam(e)}
                                  disabled={generating}
                                  className="h-8 border-amber-300 text-[10px] font-black text-amber-700 hover:bg-amber-100"
                                >
                                  {generating ? <Loader2 className="ml-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="ml-1 h-3.5 w-3.5" />}
                                  تحريك / استكمال الآن
                                </Button>
                                {(e.questionCount > 0 || e.rejectedCount > 0) && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setReviewingExam({ id: e.id, title: e.title })}
                                    className="h-8 border-[#c9a227]/40 text-[10px] font-black text-[#a8841a] hover:bg-[#f7edd0]"
                                  >
                                    <FileCheck2 className="ml-1 h-3 w-3" /> معاينة {e.questionCount} سؤال
                                  </Button>
                                )}
                              </div>
                            </div>
                          )}
                          {e.status === 'READY' && (
                            <>
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {Object.entries(e.byType).map(([t, n]) => (
                                  <Badge key={t} variant="outline" className="border-[#c9a227]/40 text-[10px] font-bold text-[#a8841a]">
                                    {n} {TYPE_AR[t] || t}
                                  </Badge>
                                ))}
                              </div>
                              <p className="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-black text-[#0f2b46]">
                                <span className="flex items-center gap-1"><ClipboardList className="h-3.5 w-3.5 text-[#a8841a]" /> {e.questionCount} سؤالاً</span>
                                <span className="flex items-center gap-1"><Hourglass className="h-3.5 w-3.5 text-[#a8841a]" /> {e.durationMin} دقيقة</span>
                                <span>{e.totalPoints} نقطة</span>
                                <span>· {e.attemptsCount} محاولة طلاب</span>
                              </p>
                              {e.booksUsed && (
                                <p className="mt-1.5 line-clamp-2 text-[10px] leading-relaxed text-slate-400">بُني على: {e.booksUsed}</p>
                              )}
                            </>
                          )}
                          {e.status === 'GENERATING' && kickFailure?.blocked && (
                            <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-2 text-[10px] font-bold text-amber-800">
                              <p>توقفت محاولات الاستكمال التلقائي بعد {kickFailure.count} محاولات فاشلة. آخر خطأ: {kickFailure.message}</p>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => resumeExam(e)}
                                disabled={generating || stoppingExamId === e.id}
                                className="mt-2 h-7 border-amber-300 bg-white text-[10px] font-black text-amber-700 hover:bg-amber-100"
                              >
                                {generating ? <Loader2 className="ml-1 h-3 w-3 animate-spin" /> : <RefreshCw className="ml-1 h-3 w-3" />}
                                استئناف
                              </Button>
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 gap-1">
                          {e.status === 'GENERATING' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => stopExam(e)}
                              disabled={stoppingExamId === e.id}
                              className="text-red-500 hover:bg-red-50 hover:text-red-700"
                              title="إيقاف التوليد والاحتفاظ بما تم توليده للمراجعة"
                            >
                              {stoppingExamId === e.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <StopCircle className="h-3.5 w-3.5" />}
                            </Button>
                          )}
                          {e.status === 'GENERATING' && (e.questionCount > 0 || e.rejectedCount > 0) && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => setReviewingExam({ id: e.id, title: e.title })}
                              className="h-8 border-[#c9a227]/40 text-[10px] font-black text-[#a8841a] hover:bg-[#f7edd0]"
                              title="معاينة الأسئلة التي تم توليدها حتى الآن"
                            >
                              <FileCheck2 className="ml-1 h-3 w-3" /> معاينة
                            </Button>
                          )}
                          {e.status === 'REVIEW' && e.questionCount < FULL_EXAM_TARGET && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => resumeExam(e)}
                              disabled={generating || hasGeneratingExam}
                              className="text-orange-600 hover:bg-orange-50 hover:text-orange-700"
                              title="استكمال بقية الامتحان من الكتب دون تكرار"
                            >
                              {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                            </Button>
                          )}
                          {(e.status === 'REVIEW' || e.status === 'READY' || (e.status === 'PAUSED' && (e.questionCount > 0 || e.rejectedCount > 0))) && (
                            <Button size="sm" onClick={() => setReviewingExam({ id: e.id, title: e.title })}
                              className={`h-8 text-[10px] font-black ${e.status === 'REVIEW' ? 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]' : 'border border-[#0f2b46]/20 bg-transparent text-[#0f2b46] hover:bg-slate-50'}`}>
                              <FileCheck2 className="ml-1 h-3 w-3" />
                              {e.status === 'REVIEW' ? 'مراجعة الأسئلة واعتمادها' : 'عرض الأسئلة المعتمدة'}
                            </Button>
                          )}
                          {(e.status === 'FAILED' || e.status === 'PAUSED') && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => resumeExam(e)}
                              disabled={generating || exams.some((x) => x.status === 'GENERATING')}
                              className="text-amber-600 hover:bg-amber-50 hover:text-amber-700"
                              title="استكمال التوليد من حيث توقف دون حذف الأسئلة السابقة"
                            >
                              {generating || exams.some((x) => x.status === 'GENERATING') ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                            </Button>
                          )}
                          {(e.status === 'FAILED' || e.status === 'PAUSED' || e.status === 'REVIEW' || e.status === 'READY') && (
                            <Button size="sm" variant="ghost" onClick={() => deleteExam(e.id)} className="text-red-400 hover:bg-red-50 hover:text-red-600" title="حذف الامتحان بالكامل">
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                    )
                  })}
                </div>
              )}
              <p className="mt-3 text-[10px] leading-relaxed text-slate-400">
                ملاحظة: التوليد يتم على مراحل (مفاهيم ← تطبيق ← تحليل ← مقالي ← حالات عملية) وتظهر الأسئلة تدريجياً بعد كل دفعة. يمكنك إيقاف التوليد من زر الإيقاف بجانب الامتحان، وما تم توليده ينتقل للمراجعة.
                بعد التوليد أو الإيقاف تمرّ الأسئلة على مراجعتك (تعديل/اعتماد/رفض/حذف سؤال) ولا يراها الطالب إلا بعد اعتمادها ونشرها — عندها يصل إشعار لكل الطلاب المسجلين.
              </p>
            </CardContent>
          </Card>

          {/* 12.2: الاعتراضات على النتائج */}
          <AdminAppealsSection />
          </TabsContent>
        </Tabs>
        </>
      )}

      <Dialog open={bankExamDialogOpen} onOpenChange={setBankExamDialogOpen}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">توليد امتحان من بنك الأسئلة</DialogTitle>
            <DialogDescription>اختر إعدادات الامتحان مرة واحدة بدل النوافذ المتتالية. سيتم استخدام الأسئلة المعتمدة فقط من نفس البرنامج.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">الفصل</label>
                <select value={bankExamForm.semester} onChange={(e) => setBankExamForm((p) => ({ ...p, semester: e.target.value }))} className="h-10 w-full rounded-xl border px-3 text-sm font-bold">
                  <option value="1">الفصل الأول</option>
                  <option value="2">الفصل الثاني</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">عدد الأسئلة</label>
                <Input value={bankExamForm.count} onChange={(e) => setBankExamForm((p) => ({ ...p, count: e.target.value }))} inputMode="numeric" />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-black text-slate-500">الوحدة / اختياري</label>
                <select value={bankExamForm.unitId} onChange={(e) => setBankExamForm((p) => ({ ...p, unitId: e.target.value }))} className="h-10 w-full rounded-xl border px-3 text-sm font-bold">
                  <option value="">كل أسئلة الفصل/البرنامج</option>
                  {bankExamUnits.map((u) => <option key={u.id} value={u.id}>{u.title}</option>)}
                </select>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <h4 className="mb-3 text-xs font-black text-[#0f2b46]">توزيع الصعوبة</h4>
              <div className="grid gap-3 md:grid-cols-3">
                <Input value={bankExamForm.easy} onChange={(e) => setBankExamForm((p) => ({ ...p, easy: e.target.value }))} placeholder="سهل" inputMode="numeric" />
                <Input value={bankExamForm.medium} onChange={(e) => setBankExamForm((p) => ({ ...p, medium: e.target.value }))} placeholder="متوسط" inputMode="numeric" />
                <Input value={bankExamForm.advanced} onChange={(e) => setBankExamForm((p) => ({ ...p, advanced: e.target.value }))} placeholder="متقدم" inputMode="numeric" />
              </div>
              <p className="mt-2 text-[11px] font-bold text-slate-500">الأرقام تُعامل كأوزان نسبية، مثل 25 / 50 / 25.</p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <h4 className="mb-3 text-xs font-black text-[#0f2b46]">توزيع أنواع الأسئلة</h4>
              <div className="grid gap-3 md:grid-cols-4">
                <Input value={bankExamForm.mcq} onChange={(e) => setBankExamForm((p) => ({ ...p, mcq: e.target.value }))} placeholder="اختيار متعدد" inputMode="numeric" />
                <Input value={bankExamForm.tf} onChange={(e) => setBankExamForm((p) => ({ ...p, tf: e.target.value }))} placeholder="صح/خطأ" inputMode="numeric" />
                <Input value={bankExamForm.short} onChange={(e) => setBankExamForm((p) => ({ ...p, short: e.target.value }))} placeholder="قصير" inputMode="numeric" />
                <Input value={bankExamForm.essay} onChange={(e) => setBankExamForm((p) => ({ ...p, essay: e.target.value }))} placeholder="مقالي" inputMode="numeric" />
              </div>
            </div>

            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setBankExamDialogOpen(false)}>إلغاء</Button>
              <Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]" disabled={questionBankBusy === `exam-${bankExamForm.semester}`} onClick={generateExamFromQuestionBank}>
                {questionBankBusy === `exam-${bankExamForm.semester}` ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                توليد الامتحان
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={questionBankOpen} onOpenChange={setQuestionBankOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">مراجعة بنك الأسئلة المركزي</DialogTitle>
            <DialogDescription>أسئلة البرنامج المحدد فقط. لا تُستخدم في توليد الامتحانات إلا الأسئلة المعتمدة.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-2 rounded-2xl bg-slate-50 p-3 md:grid-cols-4">
              <Input value={questionBankFilter.search} onChange={(e) => setQuestionBankFilter((p) => ({ ...p, search: e.target.value }))} placeholder="بحث في السؤال أو الإجابة" className="bg-white text-xs" />
              <select value={questionBankFilter.status} onChange={(e) => setQuestionBankFilter((p) => ({ ...p, status: e.target.value }))} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold">
                <option value="ALL">كل الحالات</option><option value="PENDING_REVIEW">بانتظار المراجعة</option><option value="APPROVED">معتمد</option><option value="REJECTED">مرفوض</option><option value="ARCHIVED">مؤرشف</option>
              </select>
              <select value={questionBankFilter.type} onChange={(e) => setQuestionBankFilter((p) => ({ ...p, type: e.target.value }))} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold">
                <option value="ALL">كل الأنواع</option><option value="MCQ">اختيار متعدد</option><option value="TF">صح/خطأ</option><option value="SHORT">قصير</option><option value="ESSAY">مقالي</option>
              </select>
              <select value={questionBankFilter.difficulty} onChange={(e) => setQuestionBankFilter((p) => ({ ...p, difficulty: e.target.value }))} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold">
                <option value="ALL">كل الصعوبات</option><option value="EASY">سهل</option><option value="MEDIUM">متوسط</option><option value="ADVANCED">متقدم</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-500">
              <p>المعروض: {filteredQuestionBankItems.length} من {questionBankItems.length} سؤال · مُثبت {questionBankItems.filter(isSourceGroundedQuestion).length} · يحتاج تدقيق {questionBankItems.filter((q) => !isSourceGroundedQuestion(q)).length}</p>
              <select aria-label="فلترة إثبات المصدر" value={questionBankFilter.grounding} onChange={(e) => setQuestionBankFilter((p) => ({ ...p, grounding: e.target.value }))} className="h-9 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold">
                <option value="ALL">الكل</option><option value="GROUNDED">مُثبت</option><option value="REVIEW">يحتاج تدقيق</option>
              </select>
            </div>
            {questionBankItems.length === 0 ? <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد أسئلة في البنك بعد.</p> : filteredQuestionBankItems.length === 0 ? <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد أسئلة مطابقة للفلترة.</p> : filteredQuestionBankItems.map((q) => {
              let options: string[] = []
              try { options = q.options ? JSON.parse(q.options) : [] } catch (error) { console.warn('Failed to parse question bank options for display.', error) }
              return (
                <article key={q.id} className="rounded-2xl border border-slate-200 bg-white p-4 text-xs">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-2">
                      <Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{q.type}</Badge>
                      <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">{q.difficulty || 'MEDIUM'}</Badge>
                      {isDocumentedQuestion(q) ? (
                        <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">موثق</Badge>
                      ) : q.status === 'PENDING_REVIEW' ? (
                        <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">بحاجة لمراجعة</Badge>
                      ) : null}
                      {q.verifierModel?.includes(':free') && <Badge className="bg-violet-100 text-violet-700 hover:bg-violet-100" title={q.verifierModel}>تحقق بموديل مجاني</Badge>}
                      <Badge className={q.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-100' : q.status === 'REJECTED' ? 'bg-red-100 text-red-700 hover:bg-red-100' : q.status === 'ARCHIVED' ? 'bg-slate-200 text-slate-700 hover:bg-slate-200' : 'bg-amber-100 text-amber-700 hover:bg-amber-100'}>
                        {q.status === 'APPROVED' ? 'معتمد' : q.status === 'REJECTED' ? 'مرفوض' : q.status === 'ARCHIVED' ? 'مؤرشف' : 'بانتظار المراجعة'}
                      </Badge>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" disabled={questionBankBusy === q.id} onClick={() => openEditBankQuestion(q)} className="text-xs font-black">تعديل</Button>
                      <Button size="sm" disabled={questionBankBusy === q.id} onClick={() => updateQuestionBankStatus(q.id, 'APPROVED')} className="bg-emerald-700 text-xs font-black text-white hover:bg-emerald-800">اعتماد</Button>
                      <Button size="sm" variant="outline" disabled={questionBankBusy === q.id} onClick={() => updateQuestionBankStatus(q.id, 'REJECTED')} className="border-red-200 text-xs font-black text-red-700">رفض</Button>
                      <Button size="sm" variant="outline" disabled={questionBankBusy === q.id} onClick={() => updateQuestionBankStatus(q.id, 'ARCHIVED')} className="text-xs font-black">أرشفة</Button>
                    </div>
                  </div>
                  <p className="rounded-xl bg-slate-50 p-3 text-sm font-bold leading-7 text-[#0f2b46]">{q.text}</p>
                  {options.length > 0 && <p className="mt-2 font-bold text-slate-500">الخيارات: {options.join(' — ')}</p>}
                  {q.modelAnswer && <p className="mt-2 rounded-xl bg-blue-50 p-3 font-bold leading-6 text-blue-700">الإجابة النموذجية: {q.modelAnswer}</p>}
                  {q.sourceEvidence && <p className="mt-2 rounded-xl bg-[#fffaf0] p-3 font-bold leading-6 text-[#8a6d16]">معاينة الدليل: {q.sourceEvidence}</p>}
                  <QuestionBankEvidenceDetails questionId={q.id} />
                </article>
              )
            })}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={unitQuestionsOpen} onOpenChange={(open) => { setUnitQuestionsOpen(open); if (!open) { setSelectedUnitQuestionIds([]); setUnitQuestions(null); setUnitQuestionsUnit(null) } }}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">مراجعة أسئلة الوحدة</DialogTitle>
            <DialogDescription>{unitQuestionsUnit?.title || unitQuestions?.unit.title || 'وحدة'} · بنك أسئلة الوحدة والاختبار في مكان واحد.</DialogDescription>
          </DialogHeader>
          {unitQuestionsLoading ? <div className="flex h-32 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-[#c9a227]" /></div> : unitQuestions ? <div className="space-y-4">
            <div className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs font-bold text-indigo-900">
              بنك أسئلة الوحدة: {unitQuestions.counts.APPROVED} معتمد · {unitQuestions.counts.PENDING_REVIEW} بانتظار المراجعة · {unitQuestions.counts.REJECTED} مرفوض — الاختبار: {unitExamLabel(unitQuestions.exam)}
              {unitQuestions.exam?.generationWarning === 'LIMITED_KNOWLEDGE' && <Badge className="mr-2 bg-amber-100 text-amber-700 hover:bg-amber-100">معرفة الوحدة محدودة</Badge>}
              {!unitQuestions.readyToBuild && unitQuestions.counts.total > 0 && <p className="mt-2 rounded-xl bg-white/70 p-2 text-indigo-800">جاهز للبناء {unitQuestions.currentEligibleCount} من {unitQuestions.requiredQuestions} سؤالًا معتمدًا وموثّقًا.</p>}
            </div>
            <Tabs value={unitQuestionsTab} onValueChange={(value) => { setUnitQuestionsTab(value as typeof unitQuestionsTab); setSelectedUnitQuestionIds([]) }} dir="rtl">
              <TabsList className="grid w-full grid-cols-3"><TabsTrigger value="PENDING_REVIEW">بانتظار المراجعة ({unitQuestions.counts.PENDING_REVIEW})</TabsTrigger><TabsTrigger value="APPROVED">معتمد ({unitQuestions.counts.APPROVED})</TabsTrigger><TabsTrigger value="REJECTED">مرفوض ({unitQuestions.counts.REJECTED})</TabsTrigger></TabsList>
              {(['PENDING_REVIEW', 'APPROVED', 'REJECTED'] as const).map((status) => <TabsContent key={status} value={status} className="space-y-3">
                {status === 'PENDING_REVIEW' && activeUnitQuestionRows.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2 text-xs font-bold"><Button size="sm" disabled={!selectedUnitQuestionIds.length || questionBankBusy === 'unit-approve-selected'} onClick={approveSelectedUnitQuestions} className="bg-emerald-700 text-white hover:bg-emerald-800">اعتماد الكل للمحددين ({selectedUnitQuestionIds.length})</Button></div>}
                {activeUnitQuestionRows.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">{unitQuestions.counts.total === 0 ? 'ما في أسئلة لهالوحدة بعد' : 'لا توجد أسئلة في هذا القسم'}{unitQuestions.counts.total === 0 && unitQuestionsUnit ? <div className="mt-3"><Button size="sm" onClick={() => generateUnitExam(unitQuestionsUnit)} className="bg-[#0f2b46] text-[#f5f0e1]">توليد أسئلة</Button></div> : null}</div> : activeUnitQuestionRows.map((q) => {
                  const options = bankQuestionOptions(q)
                  const sourceReference = q.pageStart != null ? (q.pageEnd != null && q.pageEnd !== q.pageStart ? `صفحات ${q.pageStart}–${q.pageEnd}` : `صفحة ${q.pageStart}`) : q.sourceLocator || ''
                  return <article key={q.id} className="rounded-2xl border border-slate-200 bg-white p-4 text-xs">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap gap-2"><Badge className="bg-[#0f2b46] text-[#e0b83a] hover:bg-[#0f2b46]">{q.type}</Badge><Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">{q.difficulty || 'MEDIUM'}</Badge><Badge className="bg-blue-50 text-blue-700 hover:bg-blue-50">{q.cognitiveSkill || 'UNDERSTAND'}</Badge>{q.verifierModel?.includes(':free') && <Badge className="bg-violet-100 text-violet-700 hover:bg-violet-100" title={q.verifierModel}>تحقق بموديل مجاني</Badge>}{shouldReviewLegacyTfAnswer(q) && <Badge className="bg-amber-100 text-amber-700 hover:bg-amber-100">راجع جواب صح/خطأ</Badge>}</div>
                      <div className="flex flex-wrap gap-2">{status === 'PENDING_REVIEW' && <label className="flex items-center gap-1 text-[11px] font-black text-slate-500"><input type="checkbox" checked={selectedUnitQuestionIds.includes(q.id)} onChange={(event) => setSelectedUnitQuestionIds((prev) => event.target.checked ? [...new Set([...prev, q.id])] : prev.filter((id) => id !== q.id))} /> تحديد</label>}<Button size="sm" variant="outline" onClick={() => openEditBankQuestion(q)} className="text-xs font-black">تعديل</Button><Button size="sm" disabled={questionBankBusy === q.id} onClick={() => patchUnitQuestion(q.id, 'APPROVED')} className="bg-emerald-700 text-xs font-black text-white hover:bg-emerald-800">اعتماد</Button><Button size="sm" variant="outline" disabled={questionBankBusy === q.id} onClick={async () => {
                        const reason = await promptAction({ title: 'سبب رفض السؤال', description: 'اكتب ملاحظة قصيرة تظهر في سجل مراجعة السؤال.', fieldLabel: 'سبب الرفض', defaultValue: '', confirmLabel: 'رفض السؤال', tone: 'warning' })
                        if (reason === null) return
                        await patchUnitQuestion(q.id, 'REJECTED', reason || undefined)
                      }} className="border-red-200 text-xs font-black text-red-700">رفض</Button></div>
                    </div>
                    <p className="rounded-xl bg-slate-50 p-3 text-sm font-bold leading-7 text-[#0f2b46]">{q.text}</p>
                    {options.length > 0 && <div className="mt-2 grid gap-1">{options.map((option, index) => <p key={index} className={String(index) === String(q.correctAnswer) ? 'rounded-lg bg-emerald-50 p-2 font-black text-emerald-700' : 'rounded-lg bg-slate-50 p-2 font-bold text-slate-600'}>{index}. {option}{String(index) === String(q.correctAnswer) ? ' ✓' : ''}</p>)}</div>}
                    {String(q.type || '').toUpperCase() === 'TF' && <p className="mt-2 rounded-lg bg-emerald-50 p-2 text-xs font-black text-emerald-700">الإجابة الصحيحة: {tfCorrectAnswerLabel(q)}</p>}
                    {q.sourceEvidence && <p className="mt-2 rounded-xl bg-[#fffaf0] p-3 font-bold leading-6 text-[#8a6d16]">الدليل من الكتاب: {q.sourceEvidence}{sourceReference ? ` · ${sourceReference}` : ''}</p>}
                    <p className="mt-2 text-[11px] font-bold text-slate-400">مولّد: {q.generatorModel || q.model || '؟'} · محقق: {q.verifierModel || '؟'}{q.verifierReason ? ` · سبب المحقق: ${q.verifierReason}` : ''}</p>
                  </article>
                })}
              </TabsContent>)}
            </Tabs>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-bold text-[#0f2b46]">
              {(unitQuestions.ungroundedApproved || 0) > 0 && !unitReverifyExhausted && (
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <Button disabled={!unitQuestionsUnit || unitReverifyBusy} variant="outline" onClick={() => void reverifyUnitQuestions()} className="border-amber-200 bg-white text-amber-800">
                    {unitReverifyBusy ? 'جارٍ التحقق...' : `إعادة تحقق من ${unitQuestions.ungroundedApproved} أسئلة معتمدة`}
                  </Button>
                  <span className="text-[11px] font-bold text-slate-500">يختم فقط الأسئلة المثبتة فعلًا من الكتاب عبر آلية التحقق بالذكاء؛ الباقي يبقى بدون ختم.</span>
                </div>
              )}
              {unitReverifyExhausted && unitReverifyLast && (
                <div className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-[12px] font-bold leading-6 text-amber-900">
                  لا يوجد سؤال قابل للتحقق بالذكاء من الباقي — الختم يتم فقط عبر آلية التحقق بالذكاء ولا يُمنح لأي سؤال بدونها.
                  <br />متخطى: بلا مصدر كتاب {unitReverifyLast.skippedNoSource} · بلا بيانات مولّد {unitReverifyLast.skippedNoProvenance} · سبق رفضه بالتحقق {unitReverifyLast.alreadyRechecked}.
                  <br />أسئلة OCR مشمولة بالتحقق عبر هذا الزر بعد اعتمادك؛ الباقي هنا بلا مصدر أو بلا مولّد أو مرفوض سابقًا فقط. وأي أسئلة معتمدة جديدة ستظهر عند إعادة فتح النافذة.
                </div>
              )}
              {!unitQuestions.readyToBuild ? <div className="flex flex-wrap items-center gap-2">
                <Button disabled={!unitQuestionsUnit || unitBusyId === unitQuestionsUnit?.id} onClick={() => runUnitQuestionPanelAction()} className="bg-[#0f2b46] text-[#f5f0e1]">استكمال توليد الأسئلة</Button>
                {unitQuestions.currentEligibleCount >= 3 && !unitQuestions.exam && <Button disabled={!unitQuestionsUnit || unitBusyId === unitQuestionsUnit?.id} variant="outline" onClick={() => runUnitQuestionPanelAction(unitQuestions.currentEligibleCount)} className="border-indigo-200 bg-white text-indigo-700">بناء مسودة من {unitQuestions.currentEligibleCount} أسئلة جاهزة</Button>}
              </div> : !unitQuestions.exam ? <Button disabled={!unitQuestionsUnit || unitBusyId === unitQuestionsUnit?.id} onClick={() => runUnitQuestionPanelAction()} className="bg-indigo-700 text-white hover:bg-indigo-800">بناء الاختبار الآن</Button> : unitQuestions.exam.status === 'DRAFT' && draftPendingCount === 0 ? <Button disabled={!unitQuestionsUnit || unitBusyId === unitQuestionsUnit?.id} onClick={() => runUnitQuestionPanelAction()} className="bg-emerald-700 text-white hover:bg-emerald-800">تحديث الاختبار ونشره</Button> : unitQuestions.exam.status === 'DRAFT' ? <span className="text-amber-700">باقي {draftPendingCount} سؤال بانتظار المراجعة</span> : <span className="text-emerald-700">الاختبار جاهز للنشر للطلاب.</span>}
            </div>
          </div> : <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">اختر وحدة لعرض أسئلتها.</p>}
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingBankQuestion} onOpenChange={(open) => !open && setEditingBankQuestion(null)}>
        <DialogContent className="max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">تعديل سؤال في بنك الأسئلة</DialogTitle>
            <DialogDescription>يمكن تعديل السؤال قبل اعتماده أو إعادة اعتماده. التعديل يبقى داخل نفس البرنامج.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <select value={editingBankQuestionForm.type} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, type: e.target.value }))} className="h-10 rounded-xl border px-3 text-sm font-bold"><option value="MCQ">اختيار متعدد</option><option value="TF">صح/خطأ</option><option value="SHORT">قصير</option><option value="ESSAY">مقالي</option></select>
              <select value={editingBankQuestionForm.difficulty} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, difficulty: e.target.value }))} className="h-10 rounded-xl border px-3 text-sm font-bold"><option value="EASY">سهل</option><option value="MEDIUM">متوسط</option><option value="ADVANCED">متقدم</option></select>
              <Input value={editingBankQuestionForm.correctAnswer} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, correctAnswer: e.target.value }))} placeholder="الإجابة الصحيحة 0" />
            </div>
            <Textarea value={editingBankQuestionForm.text} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, text: e.target.value }))} placeholder="نص السؤال" className="min-h-24" />
            {(editingBankQuestionForm.type === 'MCQ' || editingBankQuestionForm.type === 'TF') && <Textarea value={editingBankQuestionForm.options} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, options: e.target.value }))} placeholder="الخيارات — خيار في كل سطر" className="min-h-24" />}
            {(editingBankQuestionForm.type === 'MCQ' || editingBankQuestionForm.type === 'TF') && (
              <div className="space-y-1.5">
                <Label className="text-xs font-black text-slate-700">تبرير الخيارات الخاطئة (سطر لكل تبرير)</Label>
                {(editingBankQuestion?.distractorRationaleIssues?.length || 0) > 0 && (
                  <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-2 text-xs font-bold text-rose-800">
                    {editingBankQuestion!.distractorRationaleIssues!.map((issue, idx) => <p key={idx}>• {issue}</p>)}
                  </div>
                )}
                <Textarea
                  value={editingBankQuestionForm.distractorRationales}
                  onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, distractorRationales: e.target.value }))}
                  placeholder="تبرير الخيارات الخاطئة — سطر لكل خيار خاطئ (وفي صح/خطأ سبب واحد لعكس الإجابة دون مناقضة الإجابة الصحيحة)"
                  className="min-h-20"
                />
              </div>
            )}
            <Textarea value={editingBankQuestionForm.modelAnswer} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, modelAnswer: e.target.value }))} placeholder="الإجابة النموذجية / التعليل" className="min-h-20" />
            <Textarea value={editingBankQuestionForm.sourceEvidence} onChange={(e) => setEditingBankQuestionForm((p) => ({ ...p, sourceEvidence: e.target.value }))} placeholder="الدليل العلمي أو المصدر" className="min-h-16" />
            <div className="flex gap-2"><Button variant="outline" className="flex-1" onClick={() => setEditingBankQuestion(null)}>إلغاء</Button><Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={questionBankBusy === editingBankQuestion?.id || editingBankQuestionForm.text.trim().length < 8} onClick={saveEditedBankQuestion}>{questionBankBusy === editingBankQuestion?.id ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} حفظ التعديل</Button></div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={manualQuestionOpen} onOpenChange={setManualQuestionOpen}>
        <DialogContent className="max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="font-black text-[#0f2b46]">إضافة سؤال يدوي</DialogTitle>
            <DialogDescription>سيُحفظ السؤال في بنك الأسئلة المركزي للبرنامج الحالي.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-3">
              <select value={manualQuestion.type} onChange={(e) => setManualQuestion((p) => ({ ...p, type: e.target.value }))} className="h-10 rounded-xl border px-3 text-sm font-bold"><option value="MCQ">اختيار متعدد</option><option value="TF">صح/خطأ</option><option value="SHORT">قصير</option><option value="ESSAY">مقالي</option></select>
              <select value={manualQuestion.difficulty} onChange={(e) => setManualQuestion((p) => ({ ...p, difficulty: e.target.value }))} className="h-10 rounded-xl border px-3 text-sm font-bold"><option value="EASY">سهل</option><option value="MEDIUM">متوسط</option><option value="ADVANCED">متقدم</option></select>
              <Input value={manualQuestion.correctAnswer} onChange={(e) => setManualQuestion((p) => ({ ...p, correctAnswer: e.target.value }))} placeholder="الإجابة الصحيحة 0" />
            </div>
            <Textarea value={manualQuestion.text} onChange={(e) => setManualQuestion((p) => ({ ...p, text: e.target.value }))} placeholder="نص السؤال" className="min-h-20" />
            {(manualQuestion.type === 'MCQ' || manualQuestion.type === 'TF') && <Textarea value={manualQuestion.options} onChange={(e) => setManualQuestion((p) => ({ ...p, options: e.target.value }))} placeholder="الخيارات — خيار في كل سطر" className="min-h-24" />}
            <Textarea value={manualQuestion.modelAnswer} onChange={(e) => setManualQuestion((p) => ({ ...p, modelAnswer: e.target.value }))} placeholder="الإجابة النموذجية / التعليل" className="min-h-20" />
            <Textarea value={manualQuestion.sourceEvidence} onChange={(e) => setManualQuestion((p) => ({ ...p, sourceEvidence: e.target.value }))} placeholder="الدليل العلمي أو المصدر" className="min-h-16" />
            <label className="flex items-center gap-2 text-xs font-black text-slate-600"><input type="checkbox" checked={manualQuestion.approveNow} onChange={(e) => setManualQuestion((p) => ({ ...p, approveNow: e.target.checked }))} /> اعتماد السؤال مباشرة</label>
            <div className="flex gap-2"><Button variant="outline" className="flex-1" onClick={() => setManualQuestionOpen(false)}>إلغاء</Button><Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={questionBankBusy === 'manual' || manualQuestion.text.trim().length < 8} onClick={addManualQuestionToBank}>{questionBankBusy === 'manual' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} حفظ</Button></div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={importQuestionsOpen} onOpenChange={setImportQuestionsOpen}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto" dir="rtl">
          <DialogHeader><DialogTitle className="font-black text-[#0f2b46]">استيراد أسئلة</DialogTitle><DialogDescription>اختر ملف JSON أو CSV/TSV، أو الصق المحتوى يدويًا. الأعمدة: type, question, option1, option2, option3, option4, correctAnswer, modelAnswer, difficulty, sourceEvidence</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <div className="rounded-2xl border border-dashed border-[#c9a227]/50 bg-[#fffaf0] p-3">
              <label className="block text-xs font-black text-[#0f2b46]">اختيار ملف الأسئلة من الجهاز</label>
              <p className="mt-1 text-[11px] font-bold leading-5 text-slate-500">الأفضل اختيار الملف مباشرة من الجوال بدل لصق نص طويل. يدعم JSON و CSV و TSV.</p>
              <input
                type="file"
                accept=".json,.csv,.tsv,application/json,text/csv,text/tab-separated-values,text/plain"
                className="mt-3 w-full rounded-xl border border-slate-200 bg-white p-2 text-xs font-bold"
                onChange={async (e) => {
                  const file = e.currentTarget.files?.[0]
                  if (!file) return
                  setImportQuestionsText(await file.text())
                  e.currentTarget.value = ''
                }}
              />
            </div>
            <Textarea value={importQuestionsText} onChange={(e) => setImportQuestionsText(e.target.value)} dir="ltr" className="max-h-72 min-h-40 text-xs leading-6 sm:min-h-72" placeholder='[{"type":"MCQ","text":"نص السؤال","options":["أ","ب","ج","د"],"correctAnswer":"0"}]' />
            <label className="flex items-center gap-2 text-xs font-black text-slate-600"><input type="checkbox" checked={importApproveNow} onChange={(e) => setImportApproveNow(e.target.checked)} /> اعتماد الأسئلة المستوردة مباشرة</label>
            <div className="mt-3 flex gap-2"><Button variant="outline" className="flex-1" onClick={() => setImportQuestionsOpen(false)}>إلغاء</Button><Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={questionBankBusy === 'import' || importQuestionsText.trim().length < 10} onClick={importQuestionsToBank}>{questionBankBusy === 'import' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} استيراد</Button></div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={examImportOpen} onOpenChange={setExamImportOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto" dir="rtl">
          <DialogHeader><DialogTitle className="font-black text-[#0f2b46]">نسخ أسئلة من اختبار موجود</DialogTitle><DialogDescription>اختر أسئلة من اختبار في نفس البرنامج لنسخها إلى البنك المركزي.</DialogDescription></DialogHeader>
          {questionBankBusy === 'exam-load' ? <div className="flex h-40 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" /></div> : examImportItems.length === 0 ? <p className="rounded-xl bg-slate-50 p-5 text-center text-sm font-bold text-slate-500">لا توجد اختبارات بأسئلة لهذا البرنامج.</p> : (
            <div className="space-y-4">
              <select value={selectedImportExamId} onChange={(e) => { const id = e.target.value; const ex = examImportItems.find((x) => x.id === id); setSelectedImportExamId(id); setSelectedImportQuestionIds(ex?.questions?.map((q) => q.id) || []) }} className="h-11 w-full rounded-xl border px-3 text-sm font-bold">
                {examImportItems.map((exam) => <option key={exam.id} value={exam.id}>{exam.title} — فصل {exam.semester} — {exam.questions.length} سؤال</option>)}
              </select>
              <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => setSelectedImportQuestionIds(selectedImportExam?.questions?.map((q) => q.id) || [])}>تحديد الكل</Button><Button size="sm" variant="outline" onClick={() => setSelectedImportQuestionIds([])}>إلغاء التحديد</Button><label className="flex items-center gap-2 text-xs font-black text-slate-600"><input type="checkbox" checked={examImportApproveNow} onChange={(e) => setExamImportApproveNow(e.target.checked)} /> اعتماد مباشرة</label></div>
              <div className="space-y-2">{(selectedImportExam?.questions || []).map((q) => { const checked = selectedImportQuestionIds.includes(q.id); return <label key={q.id} className={`block cursor-pointer rounded-2xl border p-3 text-xs ${checked ? 'border-[#c9a227] bg-[#fffaf0]' : 'border-slate-200 bg-white'}`}><div className="flex gap-2"><input type="checkbox" checked={checked} onChange={(e) => setSelectedImportQuestionIds((prev) => e.target.checked ? Array.from(new Set([...prev, q.id])) : prev.filter((id) => id !== q.id))} /><p className="font-black leading-7 text-[#0f2b46]">{q.text}</p></div></label> })}</div>
              <div className="flex gap-2"><Button variant="outline" className="flex-1" onClick={() => setExamImportOpen(false)}>إلغاء</Button><Button className="flex-1 bg-[#0f2b46] font-black text-[#f5f0e1]" disabled={questionBankBusy === 'exam-copy' || selectedImportQuestionIds.length === 0} onClick={copyExamQuestionsToBank}>{questionBankBusy === 'exam-copy' ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null} نسخ {selectedImportQuestionIds.length} سؤال</Button></div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmDialog} onOpenChange={(open) => { if (!open) { if (confirmDialog?.secondaryLabel) closeAdminChoice(null); else closeAdminConfirm(false) } }}>
        <DialogContent className="max-w-lg rounded-3xl" dir="rtl">
          {confirmDialog && (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
                  {confirmDialog.danger ? <AlertTriangle className="h-5 w-5 text-red-500" /> : <Info className="h-5 w-5 text-[#a8841a]" />}
                  {confirmDialog.title}
                </DialogTitle>
                <DialogDescription className="text-sm font-bold leading-7 text-slate-600">
                  {confirmDialog.description}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="outline" onClick={() => { if (confirmDialog.secondaryLabel) closeAdminChoice(null); else closeAdminConfirm(false) }} className="flex-1 rounded-2xl font-black">إلغاء</Button>
                {confirmDialog.secondaryLabel && <Button variant="outline" onClick={() => closeAdminChoice('secondary')} className="flex-1 rounded-2xl font-black">{confirmDialog.secondaryLabel}</Button>}
                <Button onClick={() => { if (confirmDialog.secondaryLabel) closeAdminChoice('primary'); else closeAdminConfirm(true) }} className={confirmDialog.danger ? 'flex-1 rounded-2xl bg-red-600 font-black text-white hover:bg-red-700' : 'flex-1 rounded-2xl bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]'}>
                  {confirmDialog.confirmLabel || 'متابعة'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!cognitiveOverrideDialog} onOpenChange={(open) => { if (!open) closeCognitiveOverride(null) }}>
        <DialogContent className="max-w-xl rounded-3xl" dir="rtl">
          {cognitiveOverrideDialog && (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]"><AlertTriangle className="h-5 w-5 text-amber-500" />{cognitiveOverrideDialog.title}</DialogTitle>
                <DialogDescription className="text-sm font-bold leading-7 text-slate-600">{cognitiveOverrideDialog.message}</DialogDescription>
              </DialogHeader>
              {cognitiveOverrideDialog.details.length > 0 && <div className="rounded-2xl bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-800">{cognitiveOverrideDialog.details.map((detail, index) => <p key={index}>• {detail}</p>)}</div>}
              <div className="space-y-1.5">
                <Label className="text-xs font-black text-slate-700">سبب التجاوز الإداري</Label>
                <Textarea value={cognitiveOverrideDialog.reason} onChange={(e) => setCognitiveOverrideDialog((prev) => prev ? { ...prev, reason: e.target.value } : prev)} className="min-h-24 text-xs" placeholder="اكتب سبباً واضحاً لا يقل عن 8 أحرف..." />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="outline" onClick={() => closeCognitiveOverride(null)} className="flex-1 rounded-2xl font-black">إلغاء</Button>
                <Button onClick={() => closeCognitiveOverride(cognitiveOverrideDialog.reason.trim())} disabled={cognitiveOverrideDialog.reason.trim().length < 8} className="flex-1 rounded-2xl bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">تجاوز وتسجيل السبب</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!gradingDialog} onOpenChange={(open) => { if (!open) { setGradingDialog(null); setGradingAiDraft(null) } }}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto rounded-3xl" dir="rtl">
          {gradingDialog && (
            <div className="space-y-4">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]">
                  <CheckCircle2 className="h-5 w-5 text-[#a8841a]" />
                  {gradingDialog.mode === 'GRADE' ? 'تصحيح تسليم الواجب' : 'طلب تعديل الواجب'}
                </DialogTitle>
                <DialogDescription className="font-bold leading-6">
                  {gradingDialog.assignment.title} — {gradingDialog.submission.studentName || 'طالب'}
                </DialogDescription>
              </DialogHeader>
              <div className="rounded-2xl border border-slate-100 bg-slate-50 p-4 text-xs font-bold leading-6 text-slate-600">
                {gradingDialog.submission.answerText ? gradingDialog.submission.answerText.slice(0, 1200) : 'لا يوجد نص مكتوب، راجع الملف المرفق إن وجد.'}
                {gradingDialog.submission.answerText && gradingDialog.submission.answerText.length > 1200 ? '…' : ''}
                {gradingDialog.submission.fileName && (
                  <a href={gradingDialog.submission.fileUrl || gradingDialog.submission.downloadUrl || `/api/admin/assignments/file?id=${gradingDialog.submission.id}`} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2 py-1 text-[#1d4ed8] hover:bg-blue-100">
                    <FileText className="h-3 w-3" /> فتح الملف المرفق: {gradingDialog.submission.fileName}
                  </a>
                )}
              </div>
              {gradingDialog.assignment.rubric && (
                <div className="rounded-2xl border border-[#c9a227]/20 bg-[#fffaf0] p-3 text-xs font-bold leading-6 text-[#7a5b13]">
                  <b>معايير التصحيح:</b> {gradingDialog.assignment.rubric}
                </div>
              )}
              <div className="space-y-2">
                <Button onClick={analyzeGradingDialog} disabled={gradingAiAnalyzing} className="w-full rounded-2xl bg-violet-600 font-black text-white hover:bg-violet-700">
                  {gradingAiAnalyzing ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Bot className="ml-2 h-4 w-4" />}
                  {gradingAiAnalyzing ? 'جارٍ تحليل الإجابة…' : 'تحليل إجابة الطالب بالذكاء'}
                </Button>
                <p className="text-center text-[11px] font-bold leading-5 text-slate-500">التحليل يعبّئ الدرجة والملاحظة كمسودة فقط — لا يُحفظ ولا يُرسل للطالب إلا بعد تعديلك واعتمادك. ويعمل للأدمن مع كل الطلاب، وبخاصة طلاب المشرف الذكي الذين لا مشرف بشري لهم.</p>
              </div>
              {gradingAiDraft?.draft && (
                <div className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-6 text-amber-900">
                  <b>مسودة ذكاء اصطناعي — غير معتمدة</b>
                  <p>مصدر القراءة: {gradingAiDraft.provenance?.answerSourceLabel || 'نص مكتوب'}</p>
                  {gradingAiDraft.provenance?.ocrNote && <p>{gradingAiDraft.provenance.ocrNote}</p>}
                  <p>سياق الكتاب: {gradingAiDraft.provenance?.bookContextUsed ? `مستخدم (${(gradingAiDraft.provenance.bookTitles || []).join('، ') || 'كتاب الوحدة'})` : 'غير متوفر — اعتمد على نص الإجابة فقط'}</p>
                  {!gradingAiDraft.provenance?.bookContextUsed && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-800">تحذير: لا يوجد مرجع موثّق من وحدة هذا الواجب. لا تعتمد درجة الذكاء كمقارنة بالمنهج قبل مراجعة الطالب والملف الأصلي يدويًا.</p>}
                  {gradingAiDraft.provenance?.bookSourceStatus === 'EXACT' && <p className="rounded-lg bg-emerald-50 p-2 text-emerald-900">مصادر الواجب الأصلية موثّقة: {gradingAiDraft.provenance.sourceKnowledgeMatched} عناصر معرفة.</p>}
                  {gradingAiDraft.provenance?.bookSourceStatus === 'PARTIAL' && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-800">تحذير: المراجع الأصلية غير مكتملة أو مقتطعة ({gradingAiDraft.provenance.sourceKnowledgeMatched}/{gradingAiDraft.provenance.sourceKnowledgeCount})؛ الاستكمال من نفس الوحدة يحتاج مراجعة بشرية.</p>}
                  {gradingAiDraft.provenance?.bookSourceStatus === 'UNIT' && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">مرجع وحدة فقط، ولا توجد معرّفات مصادر السؤال الأصلية محفوظة لهذا الواجب.</p>}
                  {!Array.isArray(gradingAiDraft.draft.criteria) && <p role="alert" className="rounded-lg bg-red-50 p-2 text-red-800">تحذير: لم يمكن التحقق من توزيع الدرجة على المعايير؛ الرقم الإجمالي مجرد اقتراح يحتاج تصحيحًا بشريًا مفصّلًا.</p>}
                  {Array.isArray(gradingAiDraft.draft.criteria) && gradingAiDraft.draft.criteria.length > 0 && (
                    <ul className="list-disc pr-4">
                      {gradingAiDraft.draft.criteria.map((c: any, i: number) => (
                        <li key={i}>{c.label}: {c.points} — {c.justification}</li>
                      ))}
                    </ul>
                  )}
                  {(gradingAiDraft.draft.strengths?.length || gradingAiDraft.draft.gaps?.length || gradingAiDraft.draft.errors?.length || gradingAiDraft.draft.effortNote) && (
                    <div className="rounded-xl border border-amber-200 bg-white/70 p-2">
                      <b>تحليل للمراجع فقط — لا يُرسل للطالب كما هو:</b>
                      {gradingAiDraft.draft.strengths?.length ? <p>نقاط قوة: {gradingAiDraft.draft.strengths.join('؛ ')}</p> : null}
                      {gradingAiDraft.draft.gaps?.length ? <p>نواقص: {gradingAiDraft.draft.gaps.join('؛ ')}</p> : null}
                      {gradingAiDraft.draft.errors?.length ? <p>أخطاء: {gradingAiDraft.draft.errors.join('؛ ')}</p> : null}
                      {gradingAiDraft.draft.effortNote ? <p>الاجتهاد: {gradingAiDraft.draft.effortNote}</p> : null}
                    </div>
                  )}
                </div>
              )}
              {gradingDialog.mode === 'GRADE' && (
                <div className="space-y-2">
                  <Label className="text-xs font-black text-[#0f2b46]">الدرجة من {gradingDialog.assignment.points}</Label>
                  <Input
                    value={gradingDialog.score}
                    onChange={(e) => setGradingDialog((prev) => prev ? { ...prev, score: e.target.value } : prev)}
                    inputMode="decimal"
                    placeholder={`0 - ${gradingDialog.assignment.points}`}
                    className="h-12 rounded-2xl text-center text-lg font-black"
                  />
                </div>
              )}
              <div className="space-y-2">
                <Label className="text-xs font-black text-[#0f2b46]">ملاحظة للطالب</Label>
                <Textarea
                  value={gradingDialog.feedback}
                  onChange={(e) => setGradingDialog((prev) => prev ? { ...prev, feedback: e.target.value } : prev)}
                  placeholder={gradingDialog.mode === 'GRADE' ? 'اكتب تغذية راجعة مختصرة للطالب' : 'وضح المطلوب تعديله قبل إعادة التسليم'}
                  className="min-h-28 rounded-2xl text-sm font-bold leading-7"
                />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="outline" onClick={() => setGradingDialog(null)} className="flex-1 rounded-2xl font-black">إلغاء</Button>
                <Button onClick={submitGradingDialog} disabled={gradingSubmissionId === gradingDialog.submission.id} className={gradingDialog.mode === 'GRADE' ? 'flex-1 rounded-2xl bg-emerald-600 font-black text-white hover:bg-emerald-700' : 'flex-1 rounded-2xl bg-amber-600 font-black text-white hover:bg-amber-700'}>
                  {gradingSubmissionId === gradingDialog.submission.id ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : null}
                  {gradingDialog.mode === 'GRADE' ? 'اعتماد التصحيح' : 'إرسال طلب التعديل'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* حوار مراجعة الأسئلة قبل النشر */}
      {reviewingExam && (
        <QuestionReviewDialog
          examId={reviewingExam.id}
          examTitle={reviewingExam.title}
          open={!!reviewingExam}
          onClose={() => setReviewingExam(null)}
          onPublished={async (exam) => {
            if (exam) setExams((prev) => prev.map((item) => item.id === exam.id ? {
              ...item,
              status: exam.status,
              totalPoints: Number(exam.totalPoints ?? item.totalPoints),
              durationMin: Number(exam.durationMin ?? item.durationMin),
            } : item))
            if (programId) {
              await loadProgramData(programId, true)
              await loadExamProgress(programId).catch(() => null)
            }
          }}
        />
      )}
      {/* Branded mobile-safe outline approval workflow (never browser confirm/prompt). */}
      <Dialog
        open={!!outlineApprovalDialog}
        onOpenChange={(open) => { if (!open && !outlineUnitBusyId) setOutlineApprovalDialog(null) }}
      >
        <DialogContent
          dir="rtl"
          className="max-h-[min(88dvh,760px)] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto rounded-[1.75rem] border border-[#c9a227]/30 bg-white p-0 text-right shadow-2xl shadow-[#0f2b46]/25 sm:max-w-lg"
        >
          {outlineApprovalDialog && (
            <>
              <div className="relative overflow-hidden rounded-t-[1.75rem] bg-[#0f2b46] px-6 pb-5 pt-6 text-white">
                <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-l from-[#c9a227] via-[#f1d477] to-[#c9a227]" />
                <div className="mb-4 flex items-center gap-2 text-sm font-black tracking-wide text-[#f1d477]">
                  <BookMarked className="h-5 w-5" />
                  AACT Academy
                </div>
                <DialogHeader className="text-right">
                  <DialogTitle className="flex items-center gap-3 text-xl font-black leading-9 text-white sm:text-2xl">
                    <AlertTriangle className="h-7 w-7 shrink-0 text-[#e8bc4b]" />
                    {outlineApprovalDialog.stage === 'warning' ? 'تعذّر اعتماد الفهرس' : 'تجاوز موثّق'}
                  </DialogTitle>
                  <DialogDescription className="text-right text-sm font-bold leading-7 text-slate-200">
                    {outlineApprovalDialog.stage === 'warning'
                      ? 'توجد أقسام تتجاوز 80 صفحة، ولذلك لا يمكن اعتماد الفهرس مباشرة.'
                      : 'اكتب سببًا حقيقيًا يثبت أن القسم الأصلي يستدعي هذا الطول قبل اعتماد الفهرس.'}
                  </DialogDescription>
                </DialogHeader>
              </div>

              <div className="space-y-4 px-5 pb-6 pt-1 sm:px-6">
                {outlineApprovalDialog.blocked.length > 0 && (
                  <div className="space-y-2 rounded-2xl border border-[#c9a227]/35 bg-[#fff9ed] p-3">
                    <p className="text-xs font-black text-[#956c16]">الأقسام التي تحتاج مراجعة</p>
                    {outlineApprovalDialog.blocked.slice(0, 4).map((section, index) => (
                      <div key={index} className="flex items-start gap-2 text-sm font-bold leading-6 text-[#0f2b46]">
                        <BookMarked className="mt-1 h-4 w-4 shrink-0 text-[#b88924]" />
                        <span className="min-w-0 break-words">{section.title} — <strong className="text-[#956c16]">{section.pages} صفحة</strong></span>
                      </div>
                    ))}
                    {outlineApprovalDialog.blocked.length > 4 && <p className="text-xs text-slate-600">و{outlineApprovalDialog.blocked.length - 4} أقسام إضافية.</p>}
                  </div>
                )}

                {outlineApprovalDialog.stage === 'warning' ? (
                  <>
                    <p className="text-sm font-bold leading-7 text-slate-600">
                      قسّم النطاقات الكبيرة أو أعد بناء الفهرس. إذا كان هذا فصلًا أصليًا موثقًا، يمكنك تسجيل تجاوز بسبب واضح يُحفظ مع قرار الاعتماد.
                    </p>
                    <p className="text-center text-sm font-black text-[#0f2b46]">هل تريد المتابعة بتجاوز موثّق؟</p>
                    <div className="grid gap-2">
                      <Button
                        type="button"
                        disabled={!!outlineUnitBusyId}
                        onClick={() => setOutlineApprovalDialog((previous) => previous ? { ...previous, stage: 'reason', error: '' } : previous)}
                        className="h-12 w-full rounded-xl border border-[#c9a227] bg-[#0f2b46] font-black text-white hover:bg-[#163b60]"
                      >
                        <FileCheck2 className="ml-2 h-5 w-5 text-[#f1d477]" /> تسجيل تجاوز موثّق
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!!outlineUnitBusyId}
                        onClick={() => {
                          const bookId = outlineApprovalDialog.bookId
                          setOutlineApprovalDialog(null)
                          void buildOutlineForBook(bookId)
                        }}
                        className="h-12 w-full rounded-xl border-[#0f2b46] font-black text-[#0f2b46]"
                      >
                        <RefreshCw className="ml-2 h-4 w-4" /> إعادة بناء الفهرس
                      </Button>
                      <Button type="button" variant="ghost" disabled={!!outlineUnitBusyId} onClick={() => setOutlineApprovalDialog(null)} className="h-10 w-full rounded-xl font-black text-slate-600">إلغاء</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-2">
                      <Label htmlFor="outline-override-reason" className="text-sm font-black text-[#0f2b46]">سبب التجاوز الموثّق</Label>
                      <p className="text-xs font-bold leading-6 text-slate-500">مثال: فصل أصلي واحد موثّق بهذا الطول.</p>
                      <Textarea
                        id="outline-override-reason"
                        dir="rtl"
                        rows={4}
                        maxLength={300}
                        autoFocus
                        disabled={!!outlineUnitBusyId}
                        value={outlineApprovalDialog.reason}
                        onChange={(event) => setOutlineApprovalDialog((previous) => previous ? { ...previous, reason: event.target.value, error: '' } : previous)}
                        placeholder="اكتب سبب التجاوز هنا..."
                        aria-invalid={!!outlineApprovalDialog.error}
                        className="min-h-28 rounded-xl border-slate-300 bg-white text-sm font-bold leading-7 focus-visible:ring-[#c9a227]"
                      />
                      <p className="text-left text-[11px] text-slate-500">{outlineApprovalDialog.reason.length}/300</p>
                      {outlineApprovalDialog.error && <p role="alert" className="text-xs font-bold leading-6 text-red-700">{outlineApprovalDialog.error}</p>}
                    </div>
                    <p className="rounded-xl bg-[#fff8e9] p-3 text-xs font-bold leading-6 text-[#755510]">
                      <Info className="ml-1 inline h-4 w-4" />
                      سيتم حفظ السبب مع قرار الاعتماد في سجل مراجعة الفهرس.
                    </p>
                    <div className="flex flex-col-reverse gap-2 sm:flex-row">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!!outlineUnitBusyId}
                        onClick={() => setOutlineApprovalDialog((previous) => previous ? { ...previous, stage: 'warning', error: '' } : previous)}
                        className="h-12 flex-1 rounded-xl font-black"
                      >رجوع</Button>
                      <Button
                        type="button"
                        disabled={!!outlineUnitBusyId || outlineApprovalDialog.reason.trim().length < 3}
                        onClick={() => void submitDocumentedOutlineOverride()}
                        className="h-12 flex-1 rounded-xl border border-[#c9a227] bg-[#0f2b46] font-black text-white hover:bg-[#163b60]"
                      >
                        {outlineUnitBusyId ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <FileCheck2 className="ml-2 h-4 w-4 text-[#f1d477]" />}
                        {outlineUnitBusyId ? 'جارٍ التوثيق...' : 'تأكيد التوثيق'}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      {actionDialog}
    </div>
  )
}

// A dedicated main-administration workspace. The existing books tab retains
// only deterministic rules; no AI repair executes in this React component.
export function AdminKnowledgeAiRepairTab() {
  const { toast } = useToast()
  const [programs, setPrograms] = useState<ProgramOption[]>([])
  const [programId, setProgramId] = useState('')
  const selectedAiRepairProgramRef = useRef(programId)
  useEffect(() => { selectedAiRepairProgramRef.current = programId }, [programId])
  const [loadingPrograms, setLoadingPrograms] = useState(true)
  const [loadingStatus, setLoadingStatus] = useState(false)
  const [statusError, setStatusError] = useState('')
  const [busy, setBusy] = useState(false)
  const [repairConfigLoaded, setRepairConfigLoaded] = useState(false)
  const [repairProvider, setRepairProvider] = useState('AUTO')
  const [repairCustomProviders, setRepairCustomProviders] = useState<Array<{ id: string; name: string; enabled: boolean }>>([])
  const [repairModel, setRepairModel] = useState('')
  const [repairInterval, setRepairInterval] = useState('0')
  const [repairCallsPerRun, setRepairCallsPerRun] = useState('1')
  const [repairModels, setRepairModels] = useState<string[]>([])
  type RepairStatus = {
    status: 'QUEUED' | 'RUNNING' | 'PAUSED' | 'COMPLETED'
    scanned: number; repaired: number; needsReview: number; missingSource: number
    attempts: number; lastError: string | null
    // Real per-reason counters (PR #212): old responses omit them.
    garbledSource?: number; unlocatableSource?: number; rejectedCorrections?: number
    rejectionReasons?: Record<string, number>; ocrRereads?: number; ocrRereadFailed?: number
  }
  const [job, setJob] = useState<RepairStatus | null>(null)

  useEffect(() => {
    let active = true
    api<{ values: Record<string, string>; customProviders?: Array<{ id: string; name: string; enabled: boolean }> }>('/api/admin/system')
      .then((result) => {
        if (!active) return
        setRepairCustomProviders(result.customProviders || [])
        setRepairProvider(result.values.AI_KNOWLEDGE_REPAIR_PROVIDER || 'AUTO')
        setRepairModel(result.values.AI_KNOWLEDGE_REPAIR_MODEL || '')
        setRepairInterval(result.values.AI_KNOWLEDGE_REPAIR_INTERVAL_SECONDS || '0')
        setRepairCallsPerRun(result.values.AI_KNOWLEDGE_REPAIR_CALLS_PER_RUN || '1')
        setRepairConfigLoaded(true)
      })
      .catch((error: any) => { if (active) setStatusError(error.message || 'تعذر تحميل إعداد مزوّد التصحيح') })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (repairProvider === 'AUTO') return
    let active = true
    api<{ models: string[] }>('/api/admin/system', {
      method: 'POST', body: JSON.stringify({ action: 'text-ai-models', provider: repairProvider }),
    }).then((result) => { if (active) setRepairModels(result.models || []) })
      .catch(() => { if (active) setRepairModels([]) })
    return () => { active = false }
  }, [repairProvider])

  useEffect(() => {
    let active = true
    api<{ programs: ProgramOption[] }>('/api/programs?summary=1&public=1')
      .then((data) => { if (active) setPrograms(Array.isArray(data.programs) ? data.programs : []) })
      .catch((error: any) => { if (active) setStatusError(error.message || 'تعذر تحميل البرامج') })
      .finally(() => { if (active) setLoadingPrograms(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!programId) return
    let active = true
    const refreshStatus = async () => {
      try {
        const result = await api<{ job: RepairStatus | null }>(`/api/admin/knowledge-bank?programId=${encodeURIComponent(programId)}&repairStatus=1`)
        if (active) { setJob(result.job); setStatusError('') }
      } catch (error: any) {
        if (active) setStatusError(error.message || 'تعذر تحديث حالة مهمة التصحيح')
      } finally {
        if (active) setLoadingStatus(false)
      }
    }
    void refreshStatus()
    const timer = setInterval(() => { void refreshStatus() }, 15_000)
    return () => { active = false; clearInterval(timer) }
  }, [programId])

  const start = async () => {
    if (!repairConfigLoaded || !programId || busy || ['QUEUED', 'RUNNING'].includes(job?.status || '') ||
      (repairProvider !== 'AUTO' && !repairModel.trim())) return
    const selectedProgramId = programId
    setBusy(true)
    try {
      // Persist only the repair-specific choice before queuing the job. The
      // student's/global AI provider settings remain completely untouched.
      await api('/api/admin/system', {
        method: 'PATCH',
        body: JSON.stringify({
          AI_KNOWLEDGE_REPAIR_PROVIDER: repairProvider,
          AI_KNOWLEDGE_REPAIR_MODEL: repairProvider === 'AUTO' ? '' : repairModel.trim(),
          AI_KNOWLEDGE_REPAIR_INTERVAL_SECONDS: repairInterval || '0',
          AI_KNOWLEDGE_REPAIR_CALLS_PER_RUN: repairCallsPerRun || '1',
        }),
      })
      const result = await api<{ job: RepairStatus }>('/api/admin/knowledge-bank', {
        method: 'POST',
        body: JSON.stringify({ programId: selectedProgramId, action: 'repair-ai' }),
      })
      if (selectedAiRepairProgramRef.current === selectedProgramId) setJob(result.job)
      toast({ title: 'تمت جدولة التصحيح الذكي', description: 'يستمر من الخادم دون إبقاء الصفحة مفتوحة، ويستخدم المزوّد والنموذج المختارين في إعداد تصحيح المعرفة داخل لوحة النظام.' })
    } catch (error: any) {
      toast({ title: 'تعذر جدولة التصحيح الذكي', description: error.message || 'لم تتغير بيانات المعرفة.', variant: 'destructive' })
    } finally { setBusy(false) }
  }

  const statusLabel = !job ? 'لا توجد مهمة مسجلة' : job.status === 'RUNNING' ? 'قيد التنفيذ' :
    job.status === 'QUEUED' ? 'في قائمة الانتظار' : job.status === 'PAUSED' ? 'متوقفة، ويمكن استكمالها' : 'مكتملة'
  const running = job?.status === 'QUEUED' || job?.status === 'RUNNING'

  return (
    <div dir="rtl" className="mx-auto mt-4 w-full max-w-5xl space-y-4">
      <Card className="border-blue-200">
        <CardContent className="space-y-4 p-4 sm:p-6">
          <div>
            <h2 className="text-lg font-black text-[#0f2b46]">تصحيح عناصر المعرفة بالذكاء الاصطناعي</h2>
            <p className="mt-2 text-sm leading-7 text-slate-600">خيار مستقل لمعالجة العناصر المشوهة فقط بمصدر الكتاب المقروء. لا يعيد إنشاء العناصر أو حذفها، ويحافظ على معرّفاتها وروابط أدلة الدراسة.</p>
            <p className="mt-1 text-xs leading-6 text-slate-500">التصحيح بالقواعد ما زال متاحاً ضمن «الكتب والاختبارات»، ويعمل دون مزوّد ذكاء اصطناعي.</p>
          </div>
          <div className="grid gap-3 rounded-xl border border-blue-200 bg-blue-50/40 p-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>مزوّد الذكاء لهذا التصحيح فقط</Label>
              <Select value={repairProvider} onValueChange={(v) => { setRepairProvider(v); setRepairModel(''); setRepairModels([]) }}>
                <SelectTrigger className="w-full min-w-0 bg-white" dir="ltr"><SelectValue placeholder="اختر المزوّد" /></SelectTrigger>
                <SelectContent>
                  {[
                    ...TEXT_PROVIDER_CHOICES.filter((p) => p.value === 'AUTO'),
                    ...TEXT_PROVIDER_CHOICES.filter((p) => p.value !== 'AUTO'),
                    ...repairCustomProviders.filter((p) => p.enabled).map((p) => ({ value: p.id, label: `${p.name} — مزوّد مضاف من الإدارة` })),
                  ].map((p) => (
                    <SelectItem key={p.value} value={p.value} dir="ltr">{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {repairProvider === 'AUTO' ? (
              <div className="self-center text-xs font-bold text-blue-900">AUTO: يستخدم الراوتر العام بجميع المزوّدين المتاحين، دون حظر APINEX أو أي مزوّد آخر.</div>
            ) : (
              <div className="space-y-2">
                <Label>النموذج المخصص للتصحيح</Label>
                <Select value={repairModel} onValueChange={setRepairModel}>
                  <SelectTrigger className="w-full min-w-0 bg-white" dir="ltr"><SelectValue placeholder="اختر النموذج" /></SelectTrigger>
                  <SelectContent>
                    {repairModel && !repairModels.includes(repairModel) && <SelectItem value={repairModel} dir="ltr">{repairModel} — محفوظ/مخصص</SelectItem>}
                    {repairModels.map((model) => <SelectItem key={model} value={model} dir="ltr">{model}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Input value={repairModel} onChange={(e) => setRepairModel(e.target.value)} placeholder="أو اكتب اسم نموذج متاح بحسابك" dir="ltr" className="min-w-0 bg-white" />
              </div>
            )}
            <div className="space-y-2">
              <Label>الفاصل الاختياري بين طلبات التصحيح (ثوانٍ)</Label>
              <Input type="number" min={0} max={3600} value={repairInterval} onChange={(e) => setRepairInterval(e.target.value)} dir="ltr" className="bg-white" />
              <p className="text-[11px] text-slate-500">0 = لا تأخير إضافي؛ تبقى قيود المزوّد الفعلية نافذة.</p>
            </div>
            <div className="space-y-2">
              <Label>محاولات الذكاء في كل تشغيل خلفي</Label>
              <Input type="number" min={1} max={10} step={1} value={repairCallsPerRun} onChange={(e) => setRepairCallsPerRun(e.target.value)} dir="ltr" className="bg-white" />
              <p className="text-[11px] text-slate-500">من 1 إلى 10، حسب حصتك. كل تشغيل محدود بمهلة الخادم حتى لو اخترت 10.</p>
            </div>
            <p className="self-center text-xs font-bold text-blue-900">
              المزوّد والنموذج هنا مستقلان عن الطلاب والقراءة والتحليل، وسيُحفظان عند بدء التصحيح.
            </p>
          </div>
          <div className="max-w-xl space-y-2">
            <Label>اختر البرنامج المراد تصحيح معرفته</Label>
            <Select value={programId} onValueChange={(next) => { setProgramId(next); setJob(null); setLoadingStatus(true) }}>
              <SelectTrigger className="w-full text-right"><SelectValue placeholder={loadingPrograms ? 'جارٍ تحميل البرامج…' : 'اختر البرنامج'} /></SelectTrigger>
              <SelectContent>
                {programs.map((program) => (
                  <SelectItem key={program.id} value={program.id}>{program.titleAr}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p role="status" aria-live="polite" className="text-sm font-black text-[#0f2b46]">حالة المهمة: {loadingStatus ? 'جارٍ التحقق…' : statusLabel}</p>
            {job && (
              <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <p>المفحوصة: <b>{job.scanned}</b></p>
                <p>المصححة: <b>{job.repaired}</b></p>
                <p>للمراجعة: <b>{job.needsReview}</b></p>
                <p>دون مصدر كافٍ: <b>{job.missingSource}</b></p>
              </div>
            )}
            {job && (job.garbledSource || job.unlocatableSource || job.rejectedCorrections || job.ocrRereads || job.ocrRereadFailed) ? (
              <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <p>مصدر مشوّه: <b>{job.garbledSource ?? 0}</b></p>
                <p>مصدر غير قابل للتحديد: <b>{job.unlocatableSource ?? 0}</b></p>
                <p>تصحيحات مرفوضة: <b>{job.rejectedCorrections ?? 0}</b></p>
                <p>إعادة قراءة OCR: <b>{job.ocrRereads ?? 0}</b>{(job.ocrRereadFailed ?? 0) > 0 ? ` (فشل ${job.ocrRereadFailed})` : ''}</p>
              </div>
            ) : null}
            {job?.rejectionReasons && Object.keys(job.rejectionReasons).length > 0 && <p className="mt-2 text-xs text-slate-600">أسباب الرفض: {Object.entries(job.rejectionReasons).map(([reason, count]) => `${reason}: ${count}`).join(' · ')}</p>}
            {job?.lastError && <p className="mt-3 text-xs font-bold text-amber-800">{job.lastError}</p>}
            {statusError && <p role="alert" className="mt-3 text-xs font-bold text-red-700">{statusError}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={start} disabled={!repairConfigLoaded || !programId || busy || loadingStatus || running || (repairProvider !== 'AUTO' && !repairModel.trim())} className="bg-[#0f2b46] text-white">
              {busy && <Loader2 className="ml-2 h-4 w-4 animate-spin" />}
              {job?.status === 'PAUSED' ? 'استكمال مهمة التصحيح' : job?.status === 'COMPLETED' ? 'بدء فحص جديد' : 'بدء التصحيح الذكي'}
            </Button>
            <p className="text-xs leading-6 text-slate-500">المهمة تعمل في الخلفية؛ لا يوجد منع برمجي لـAPINEX أو غيره، ويمكنك ضبط الفاصل حسب حصتك. تنفّذها جدولة المنصة دون الحاجة لإبقاء الصفحة مفتوحة.</p>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
