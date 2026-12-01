import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireSupervisor, type SupervisorActor } from '@/lib/supervisor-scope'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { stripPostgresForbiddenChars } from '@/lib/postgres-text'

export const dynamic = 'force-dynamic'
class ScopeError extends Error { constructor(message: string, public status: number) { super(message) } }
const clean = (value: unknown) => typeof value === 'string' ? stripPostgresForbiddenChars(value).trim() : ''
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const safeNumber = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
function respond(error: unknown) {
  if (error instanceof ScopeError) return NextResponse.json({ error: error.message }, { status: error.status })
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإشراف مطلوبة' }, { status: 403 })
  console.error('thesis preparation action failed')
  return NextResponse.json({ error: 'تعذر تنفيذ إجراء إعداد المناقشة' }, { status: 500 })
}

// Until session identities are implemented, only administration and the
// assigned human supervisor may access the private preparation bank.
async function scopedThesis(tx: Prisma.TransactionClient, actor: SupervisorActor, thesisId: string, lock = false) {
  const anchor = await tx.thesisSubmission.findUnique({ where: { id: thesisId }, select: { admissionId: true, userId: true } })
  if (!anchor) throw new ScopeError('البحث غير متاح ضمن صلاحياتك', 404)
  if (lock) {
    if (anchor.admissionId) {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${anchor.admissionId} FOR UPDATE`
      if (rows.length !== 1) throw new ScopeError('تغيّر نطاق البحث', 409)
    }
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ThesisSubmission" WHERE id = ${thesisId} FOR UPDATE`
    if (rows.length !== 1) throw new ScopeError('تغيّر نطاق البحث', 409)
  }
  const thesis = await tx.thesisSubmission.findUnique({ where: { id: thesisId }, select: {
    id: true, userId: true, admissionId: true, title: true, status: true, fileVersion: true, fileStorageKey: true,
    extractionStatus: true, extractionError: true, extractionCoverage: true, extractionLockToken: true, extractionLockedUntil: true,
    extractionPagesDone: true, extractionTotalPages: true, pageCount: true, extractedAt: true,
    defenseStatus: true, defenseCompletedAt: true, digest: true,
    admission: { select: { supervisorId: true, userId: true } },
  } })
  if (!thesis || thesis.userId !== anchor.userId || thesis.admissionId !== anchor.admissionId ||
      (actor.role !== 'ADMIN' && !(actor.role === 'SUPERVISOR' && thesis.admission?.userId === thesis.userId && thesis.admission?.supervisorId === actor.id))) {
    throw new ScopeError('البحث غير متاح ضمن صلاحياتك', 404)
  }
  return thesis
}
type Scoped = Awaited<ReturnType<typeof scopedThesis>>
function activeCoverage(thesis: Scoped) {
  const coverage = record(thesis.extractionCoverage)
  return coverage.fileVersion === thesis.fileVersion ? coverage : {}
}
function editable(thesis: Scoped) {
  return Boolean(thesis.fileStorageKey && thesis.fileVersion > 0 && ['PLAN_APPROVED', 'SUBMITTED', 'FINAL_NEEDS_REVISION', 'SCHEDULED'].includes(thesis.status) &&
    !thesis.defenseStatus && !thesis.defenseCompletedAt)
}
function activeQuestion(question: { fileVersion: number; generation: string; origin: string }, thesis: Scoped) {
  return question.fileVersion === thesis.fileVersion && (question.origin === 'HUMAN' || question.generation === activeCoverage(thesis).reportGeneration)
}
const questionSelect = {
  id: true, fileVersion: true, generation: true, origin: true, question: true, focus: true, expectedDiscussion: true,
  evidence: true, status: true, authorName: true, reviewedByName: true, reviewedAt: true, reviewNote: true, createdAt: true,
} as const
function pageValue(params: URLSearchParams, name: string) {
  const page = Number(params.get(name) || '1')
  if (!Number.isSafeInteger(page) || page < 1) throw new ScopeError('رقم الصفحة غير صالح', 400)
  return page
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const params = req.nextUrl.searchParams
    const thesisId = clean(params.get('thesisId'))
    const questionPage = pageValue(params, 'questionPage')
    const attemptPage = pageValue(params, 'attemptPage')
    if (!thesisId || thesisId.length > 120) throw new ScopeError('حدد البحث', 400)
    const result = await db.$transaction(async tx => {
      const thesis = await scopedThesis(tx, actor, thesisId)
      const version = params.has('fileVersion') ? safeNumber(Number(params.get('fileVersion'))) : thesis.fileVersion
      if (version === null) throw new ScopeError('نسخة البحث غير صالحة', 400)
      const archived = await tx.thesisFileVersion.findMany({ where: { thesisId }, select: { version: true }, orderBy: { version: 'desc' } })
      const versions = [...new Set([thesis.fileVersion, ...archived.map(row => row.version)])].sort((a, b) => b - a)
      if (!versions.includes(version)) throw new ScopeError('نسخة البحث غير موجودة', 404)
      const where = { thesisId, fileVersion: version }
      const [questionCount, attemptCount, chunks] = await Promise.all([
        tx.thesisPreparationQuestion.count({ where }),
        tx.thesisAnalysisAttempt.count({ where }),
        version === thesis.fileVersion ? tx.thesisChunk.groupBy({ by: ['status'], where: { thesisId }, _count: { _all: true } }) : Promise.resolve([]),
      ])
      const qPage = Math.min(questionPage, Math.max(1, Math.ceil(questionCount / 10)))
      const aPage = Math.min(attemptPage, Math.max(1, Math.ceil(attemptCount / 15)))
      const [questions, attempts] = await Promise.all([
        tx.thesisPreparationQuestion.findMany({ where, select: questionSelect, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (qPage - 1) * 10, take: 10 }),
        tx.thesisAnalysisAttempt.findMany({ where, orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], skip: (aPage - 1) * 15, take: 15,
          select: { id: true, token: true, trigger: true, actorId: true, beforePhase: true, afterPhase: true, state: true,
            progress: true, failureCode: true, startedAt: true, finishedAt: true } }),
      ])
      const coverage = activeCoverage(thesis)
      const totalChunks = chunks.reduce((sum, row) => sum + row._count._all, 0)
      const analyzedChunks = chunks.find(row => row.status === 'ANALYZED')?._count._all ?? 0
      const questionGroups = array(coverage.questionGroups).map(record)
      const locked = Boolean(thesis.extractionLockToken && thesis.extractionLockedUntil && thesis.extractionLockedUntil > new Date())
      const current = version === thesis.fileVersion
      return {
        fileVersion: version, currentVersion: thesis.fileVersion, versions, title: thesis.title,
        canEdit: current && editable(thesis),
        progress: current ? {
          phase: thesis.extractionStatus, error: thesis.extractionError, unit: thesis.pageCount != null ? 'PDF_PAGES' : 'TEXT_SEGMENTS',
          pagesDone: thesis.extractionPagesDone, totalPages: thesis.extractionTotalPages,
          blankPages: array(coverage.blankPages).filter(v => safeNumber(v) !== null),
          missingPages: array(coverage.failures).map(record).map(item => ({ page: safeNumber(item.page), attempts: safeNumber(item.attempts) })).filter(item => item.page !== null),
          totalChunks, analyzedChunks, failedChunks: chunks.find(row => row.status === 'FAILED')?._count._all ?? 0,
          synthesisDone: array(coverage.synthesis).length, synthesisTotal: safeNumber(coverage.synthesisTotal),
          scientificGroupsDone: array(coverage.scientificGroups).length,
          scientificGroupsTotal: thesis.extractionStatus === 'ANALYZING' || thesis.extractionStatus === 'READY' || thesis.extractionStatus === 'FAILED' ? Math.ceil(totalChunks / 4) : null,
          questionGroupsDone: questionGroups.length, unavailableQuestionGroups: questionGroups.filter(item => item.status === 'UNAVAILABLE').length,
          discardedQuestions: questionGroups.reduce((sum, item) => sum + (safeNumber(item.discarded) ?? 0), 0),
          reportAvailable: Boolean(record(thesis.digest).scientificReport), locked, extractedAt: thesis.extractedAt,
        } : null,
        questions: questions.map(({ generation, ...row }) => ({ ...row, current: activeQuestion({ ...row, generation }, thesis) })),
        questionCount, questionPage: qPage, questionPageSize: 10,
        attempts: attempts.map(({ token, ...row }) => ({ ...row,
          state: row.state === 'STARTED' && (!locked || token !== thesis.extractionLockToken || !current) ? 'INTERRUPTED' : row.state })),
        attemptCount, attemptPage: aPage, attemptPageSize: 15,
      }
    }, { isolationLevel: 'RepeatableRead' })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch (error) { return respond(error) }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const limited = enforceApiRateLimit(req, 'thesis-preparation-question', 30, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const thesisId = clean(body?.thesisId)
    const version = safeNumber(body?.fileVersion)
    if (!thesisId || thesisId.length > 120 || version === null || !['ADD', 'REVIEW'].includes(body?.action)) throw new ScopeError('حدد البحث والنسخة والإجراء', 400)
    const result = await db.$transaction(async tx => {
      const thesis = await scopedThesis(tx, actor, thesisId, true)
      if (version !== thesis.fileVersion || !editable(thesis)) throw new ScopeError('تغيّرت النسخة أو أغلقت مرحلة إعداد الأسئلة', 409)
      if (body.action === 'ADD') {
        const question = clean(body.question), focus = clean(body.focus), expectedDiscussion = clean(body.expectedDiscussion)
        if (question.length < 10 || question.length > 600 || focus.length < 2 || focus.length > 120 || expectedDiscussion.length > 1000) throw new ScopeError('اكتب سؤالاً علمياً ومحوراً ضمن الحدود المسموحة', 400)
        const questionRow = await tx.thesisPreparationQuestion.create({ data: {
          thesisId, fileVersion: version, generation: 'MANUAL', sourceKey: randomUUID(), origin: 'HUMAN',
          question, focus, expectedDiscussion: expectedDiscussion || null, authorId: actor.id, authorName: actor.name || actor.role,
        }, select: questionSelect })
        await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role,
          action: 'ADD_THESIS_PREPARATION_QUESTION', entity: 'ThesisPreparationQuestion', entityId: questionRow.id,
          details: 'Manual preparation question for file version ' + version } })
        return questionRow.id
      }
      const questionId = clean(body.questionId), decision = body.status, note = clean(body.note)
      if (!questionId || questionId.length > 120 || !['APPROVED', 'RETIRED'].includes(decision) || note.length > 1500 || (decision === 'RETIRED' && note.length < 10)) throw new ScopeError('حدد القرار واكتب سبب الاستبعاد', 400)
      const row = await tx.thesisPreparationQuestion.findFirst({ where: { id: questionId, thesisId, fileVersion: version } })
      if (!row || !activeQuestion(row, thesis) || row.status === 'RETIRED' || (decision === 'APPROVED' && row.status !== 'DRAFT')) throw new ScopeError('السؤال غير متاح لهذا القرار أو يخص تحليلاً سابقاً', 409)
      await tx.thesisPreparationQuestion.update({ where: { id: row.id }, data: {
        status: decision, reviewedById: actor.id, reviewedByName: actor.name || actor.role, reviewedAt: new Date(), reviewNote: note || null,
      } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || actor.role,
        action: 'REVIEW_THESIS_PREPARATION_QUESTION', entity: 'ThesisPreparationQuestion', entityId: row.id,
        details: decision + ' for file version ' + version } })
      return row.id
    })
    return NextResponse.json({ ok: true, id: result }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch (error) { return respond(error) }
}
