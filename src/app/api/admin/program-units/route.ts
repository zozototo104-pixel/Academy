import { currentBookChunkSource, currentBookKnowledgeForStudy } from '@/lib/book-knowledge-source-scope'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { assessUnitSources, parseUnitRegenerationDraft } from '@/lib/outline-units'
import { selectUnitExamQuestionsApprovedFirst, unitExamRequiredQuestions, UNIT_EXAM_REVIEW_LABEL } from '@/lib/unit-exam-policy'
import { collectTimings, withServerTiming, withTiming } from '@/lib/timing'
import { resolveUnitQuestionBankJobStatus } from '@/lib/unit-question-bank-status'
import { notifyProgramNeedsQualityApproval } from '@/lib/notify'
import { lockUnitDeletion, deleteUnusedUnitPackage, UnitDeletionError, unitMutationConflict } from '@/lib/unit-deletion-protection'

const QUESTION_BANK_TRACE_PREFIX = 'QUESTION_BANK_JOB_TRACE:'

function cleanText(value: unknown, max = 2000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function parseObjectives(value: unknown) {
  if (Array.isArray(value)) return value.map((x) => cleanText(x, 240)).filter((x) => x.length > 3).slice(0, 12)
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (Array.isArray(parsed)) return parsed.map((x) => cleanText(x, 240)).filter((x) => x.length > 3).slice(0, 12)
    } catch (error) {
      console.warn('Failed to parse unit objectives JSON; falling back to delimited text.', error)
    }
    return value.split(/\n|،|,/).map((x) => cleanText(x, 240)).filter((x) => x.length > 3).slice(0, 12)
  }
  return []
}

function parseContent(value: unknown) {
  if (Array.isArray(value)) {
    return value.map((x: any) => ({
      heading: cleanText(x?.heading, 160) || 'محور',
      body: cleanText(x?.body, 1600),
      pageRefs: Array.isArray(x?.pageRefs) ? x.pageRefs.map((r: any) => cleanText(r, 80)).filter(Boolean) : [],
      sourceKnowledgeIds: Array.isArray(x?.sourceKnowledgeIds) ? x.sourceKnowledgeIds.map((id: any) => cleanText(id, 100)).filter(Boolean) : [],
      sourceChunkIndexes: Array.isArray(x?.sourceChunkIndexes) ? x.sourceChunkIndexes.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n)) : [],
    })).filter((x) => x.body).slice(0, 12)
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (Array.isArray(parsed)) return parseContent(parsed)
    } catch (error) {
      console.warn('Failed to parse unit content JSON; falling back to plain text.', error)
    }
    return [{ heading: 'محتوى الوحدة', body: cleanText(value, 1200), pageRefs: [], sourceKnowledgeIds: [], sourceChunkIndexes: [] }]
  }
  return []
}

function jsonArray(value: unknown) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : [] } catch { return [] }
  }
  return []
}

function mapStudyGuide(guide: any | null) {
  if (!guide) return null
  return {
    id: guide.id,
    unitId: guide.unitId,
    semester: guide.semester,
    title: guide.title,
    overview: guide.overview,
    objectives: jsonArray(guide.objectives),
    keyTerms: jsonArray(guide.keyTerms),
    sections: jsonArray(guide.sections),
    activities: jsonArray(guide.activities),
    discussionQuestions: jsonArray(guide.discussionQuestions),
    sourceKnowledgeIds: jsonArray(guide.sourceKnowledgeIds),
    status: guide.status,
    generatedBy: guide.generatedBy,
    updatedAt: guide.updatedAt,
  }
}

function parseTrace(value: string | null | undefined) {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

async function listProgramUnits(programId: string) {
  const units = await withTiming('program_units_units_findMany', () => db.unit.findMany({
    where: { programId },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
    include: {
      exam: {
        select: {
          id: true,
          title: true,
          status: true,
          passScore: true,
          generationWarning: true,
          _count: { select: { questions: true, attempts: true } },
        },
      },
    },
  }))
  const unitIds = units.map((unit) => unit.id)
  const examIds = units.map((unit) => unit.exam?.id).filter((id): id is string => Boolean(id))
  const outlineSectionIds = [...new Set(units.map((unit) => unit.outlineSectionId).filter((id): id is string => Boolean(id)))]
  const bookIds = [...new Set(units.map((unit) => unit.sourceBookId).filter((id): id is string => Boolean(id)))]
  const [guides, jobs, questionBankJobs, questionBankCounts, questionBankCandidates, reviewQuestionCounts, sections, books] = await Promise.all([
    withTiming('program_units_guides_findMany', () => unitIds.length ? db.programStudyGuide.findMany({ where: { unitId: { in: unitIds } }, orderBy: { updatedAt: 'desc' } }) : []),
    withTiming('program_units_unitGenerationJobs_findMany', () => unitIds.length ? db.unitGenerationJob.findMany({ where: { unitId: { in: unitIds } }, orderBy: { updatedAt: 'desc' } }) : []),
    withTiming('program_units_questionBankJobs_findMany', () => unitIds.length ? db.questionBankGenerationJob.findMany({ where: { unitId: { in: unitIds } }, orderBy: { updatedAt: 'desc' } }) : []),
    withTiming('program_units_questionBankCounts_groupBy', () => unitIds.length ? db.questionBankItem.groupBy({ by: ['unitId', 'status'], where: { unitId: { in: unitIds }, status: { in: ['APPROVED', 'PENDING_REVIEW', 'REJECTED'] } }, _count: { _all: true } }) : []),
    withTiming('program_units_questionBankCandidates_findMany', () => unitIds.length ? db.questionBankItem.findMany({ where: { unitId: { in: unitIds }, qualityFlags: { contains: 'SOURCE_GROUNDED' }, status: { in: ['APPROVED', 'PENDING_REVIEW'] } }, select: { id: true, unitId: true, status: true, qualityFlags: true }, orderBy: [{ status: 'asc' }, { usageCount: 'asc' }, { createdAt: 'desc' }] }) : []),
    withTiming('program_units_reviewQuestionCounts_groupBy', () => examIds.length ? db.question.groupBy({ by: ['examId'], where: { examId: { in: examIds }, text: { contains: UNIT_EXAM_REVIEW_LABEL } }, _count: { _all: true } }) : []),
    withTiming('program_units_outlineSections_findMany', () => outlineSectionIds.length ? db.bookOutlineSection.findMany({ where: { id: { in: outlineSectionIds } }, select: { id: true, title: true, pageStart: true, pageEnd: true, chunkStartIndex: true, chunkEndIndex: true } }) : []),
    withTiming('program_units_books_findMany', () => bookIds.length ? db.book.findMany({ where: { id: { in: bookIds } }, select: { id: true, title: true } }) : []),
  ])
  const guideByUnit = new Map<string, any>()
  for (const guide of guides) if (guide.unitId && !guideByUnit.has(guide.unitId)) guideByUnit.set(guide.unitId, guide)
  const jobByUnit = new Map<string, any>()
  for (const job of jobs) if (!jobByUnit.has(job.unitId)) jobByUnit.set(job.unitId, job)
  const reviewQuestionsByExam = new Map<string, number>()
  for (const row of reviewQuestionCounts) reviewQuestionsByExam.set(row.examId, row._count._all)
  const questionBankJobByUnit = new Map<string, (typeof questionBankJobs)[number]>()
  for (const job of questionBankJobs) if (job.unitId && !questionBankJobByUnit.has(job.unitId)) questionBankJobByUnit.set(job.unitId, job)
  const questionBankCountsByUnit = new Map<string, { approved: number; pendingReview: number; rejected: number }>()
  for (const row of questionBankCounts) {
    if (!row.unitId) continue
    const current = questionBankCountsByUnit.get(row.unitId) || { approved: 0, pendingReview: 0, rejected: 0 }
    if (row.status === 'APPROVED') current.approved += row._count._all
    if (row.status === 'PENDING_REVIEW') current.pendingReview += row._count._all
    if (row.status === 'REJECTED') current.rejected += row._count._all
    questionBankCountsByUnit.set(row.unitId, current)
  }
  const questionBankCandidatesByUnit = new Map<string, { id: string; status: string; qualityFlags: string | null }[]>()
  for (const item of questionBankCandidates) {
    if (!item.unitId) continue
    const list = questionBankCandidatesByUnit.get(item.unitId) || []
    list.push({ id: item.id, status: item.status, qualityFlags: item.qualityFlags })
    questionBankCandidatesByUnit.set(item.unitId, list)
  }
  const traceKeys = [...questionBankJobByUnit.values()].map((job) => `${QUESTION_BANK_TRACE_PREFIX}${job.id}`)
  const traceRows = await withTiming('program_units_questionBankJobTraces_findMany', () => traceKeys.length ? db.setting.findMany({ where: { key: { in: traceKeys } }, select: { key: true, value: true } }) : [])
  const questionBankTraceByJob = new Map(traceRows.map((row) => [row.key.slice(QUESTION_BANK_TRACE_PREFIX.length), parseTrace(row.value)] as const))
  const sectionById = new Map(sections.map((section) => [section.id, section] as const))
  const bookById = new Map(books.map((book) => [book.id, book] as const))
  return units.map((u) => {
    const section = u.outlineSectionId ? sectionById.get(u.outlineSectionId) : null
    const book = u.sourceBookId ? bookById.get(u.sourceBookId) : null
    const qJob = questionBankJobByUnit.get(u.id)
    const requiredQuestions = unitExamRequiredQuestions(qJob?.requested)
    const qSelection = selectUnitExamQuestionsApprovedFirst(questionBankCandidatesByUnit.get(u.id) || [], requiredQuestions)
    const approvedQuestions = questionBankCountsByUnit.get(u.id)?.approved || 0
    const qJobStatus = qJob ? resolveUnitQuestionBankJobStatus({ jobStatus: qJob.status, approved: approvedQuestions, required: requiredQuestions }) : null
    return {
      id: u.id,
      title: u.title,
      summary: u.summary,
      objectives: parseObjectives(u.objectives),
      content: parseContent(u.content),
      order: u.order,
      semester: u.semester,
      status: u.status,
      sourceBookId: u.sourceBookId,
      outlineSectionId: u.outlineSectionId,
      chunkStartIndex: u.chunkStartIndex,
      chunkEndIndex: u.chunkEndIndex,
      generationVersion: u.generationVersion,
      source: section || book ? {
        bookTitle: book?.title || null,
        sectionTitle: section?.title || null,
        pageStart: section?.pageStart ?? null,
        pageEnd: section?.pageEnd ?? null,
        chunkStartIndex: section?.chunkStartIndex ?? u.chunkStartIndex,
        chunkEndIndex: section?.chunkEndIndex ?? u.chunkEndIndex,
      } : null,
      studyGuide: mapStudyGuide(guideByUnit.get(u.id) || null),
      generationJob: jobByUnit.get(u.id) ? {
        id: jobByUnit.get(u.id).id,
        status: jobByUnit.get(u.id).status,
        phase: jobByUnit.get(u.id).phase,
        unitsDone: jobByUnit.get(u.id).unitsDone,
        unitsTotal: jobByUnit.get(u.id).unitsTotal,
        lastError: jobByUnit.get(u.id).lastError,
        retryAt: jobByUnit.get(u.id).retryAt,
        updatedAt: jobByUnit.get(u.id).updatedAt,
      } : null,
      questionBankSummary: {
        approved: questionBankCountsByUnit.get(u.id)?.approved || 0,
        pendingReview: questionBankCountsByUnit.get(u.id)?.pendingReview || 0,
        rejected: questionBankCountsByUnit.get(u.id)?.rejected || 0,
      },
      questionBankJob: qJob ? {
        id: qJob.id,
        status: qJobStatus,
        requested: requiredQuestions,
        saved: qJob.saved,
        readyToBuild: qSelection.readyToBuild,
        approvedQuestions,
        pendingReviewQuestions: questionBankCountsByUnit.get(u.id)?.pendingReview || 0,
        currentQuestions: qSelection.currentEligibleCount,
        lastError: qJobStatus === 'COMPLETED' ? null : qJob.lastError,
        retryAt: qJob.retryAt,
        updatedAt: qJob.updatedAt,
        trace: questionBankTraceByJob.get(qJob.id) || null,
      } : null,
      exam: u.exam
        ? {
            id: u.exam.id,
            title: u.exam.title,
            status: u.exam.status,
            passScore: u.exam.passScore,
            generationWarning: u.exam.generationWarning,
            questionsCount: u.exam._count.questions,
            attemptsCount: u.exam._count.attempts,
            reviewQuestionsCount: reviewQuestionsByExam.get(u.exam.id) || 0,
          }
        : null,
    }
  })
}

// GET ?damaged=true — units affected by garbled sources or unsound
// knowledge items. A unit is affected when any in-range source chunk fails
// the garble gate or any in-range v2 knowledge item is pending review (the
// same gates generation applies). Healthy units are never listed. Sources
// are derived from the unit's chunk range + v2 items in those chunks — the
// unit stores no sourceKnowledgeIds of its own.
async function listDamagedUnits(programId: string) {
  const units = await db.unit.findMany({
    where: { programId, sourceBookId: { not: null }, chunkStartIndex: { not: null }, chunkEndIndex: { not: null } },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true, order: true, semester: true, status: true, sourceBookId: true, chunkStartIndex: true, chunkEndIndex: true },
  })
  const damaged: any[] = []
  for (const unit of units) {
    const chunks = await db.bookChunk.findMany({
      where: { bookId: unit.sourceBookId!, book: currentBookChunkSource, status: { not: 'FAILED' }, index: { gte: unit.chunkStartIndex!, lte: unit.chunkEndIndex! } },
      orderBy: { index: 'asc' },
      select: { id: true, index: true, pageStart: true, pageEnd: true, headingPath: true, text: true },
    })
    const chunkIds = chunks.map((chunk) => chunk.id)
    const knowledge = chunkIds.length ? await db.bookKnowledgeItem.findMany({
      where: { bookId: unit.sourceBookId!, kbVersion: 2, AND: [currentBookKnowledgeForStudy], chunkId: { in: chunkIds } },
      select: { id: true, category: true, title: true, summary: true, excerpt: true, pageStart: true, pageEnd: true, chunkId: true },
    }) : []
    const assessment = assessUnitSources(chunks, knowledge)
    if (!assessment.affected) continue
    const draft = await db.unitRegenerationDraft.findFirst({
      where: { unitId: unit.id, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    })
    // Repair-first intent + repair job status (PR #212): the admin sees
    // whether this unit's regeneration is waiting on a book repair, and
    // whether that repair is running, paused, or exhausted.
    const intent = await db.unitRegenerationIntent.findFirst({
      where: { unitId: unit.id, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    })
    const repairJob = unit.sourceBookId ? await db.bookRepairJob.findFirst({
      where: { bookId: unit.sourceBookId },
      orderBy: { createdAt: 'desc' },
    }) : null
    damaged.push({
      unitId: unit.id,
      title: unit.title,
      order: unit.order,
      semester: unit.semester,
      status: unit.status,
      sourceBookId: unit.sourceBookId,
      chunkStartIndex: unit.chunkStartIndex,
      chunkEndIndex: unit.chunkEndIndex,
      totalChunkCount: assessment.totalChunkCount,
      healthyChunkCount: assessment.healthyChunkCount,
      garbledChunkCount: assessment.garbledChunkCount,
      totalKnowledgeCount: assessment.totalKnowledgeCount,
      healthyKnowledgeCount: assessment.healthyKnowledgeCount,
      pendingReviewKnowledgeCount: assessment.pendingReviewKnowledgeCount,
      badChunks: assessment.badChunks,
      badKnowledge: assessment.badKnowledge,
      gaps: assessment.gaps,
      regenerationIntent: intent ? { id: intent.id, status: intent.status, repairJobId: intent.repairJobId, createdAt: intent.createdAt } : null,
      repairJob: repairJob ? { id: repairJob.id, status: repairJob.status, chunksRemaining: repairJob.chunksRemaining, chunksCorrected: repairJob.chunksCorrected, chunksNeedsReview: repairJob.chunksNeedsReview, itemsRemaining: repairJob.itemsRemaining, updatedAt: repairJob.updatedAt } : null,
      draft: draft ? { id: draft.id, status: draft.status, createdAt: draft.createdAt, ...parseUnitRegenerationDraft(draft) } : null,
    })
  }
  return damaged
}

// GET /api/admin/program-units?programId=...
export async function GET(req: NextRequest) {
  const { result, metrics } = await collectTimings(async () => {
    try {
      await requireAdmin()
      const programId = cleanText(req.nextUrl.searchParams.get('programId'), 80)
      if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })
      const program = await withTiming('program_units_program_findUnique', () => db.program.findUnique({
        where: { id: programId },
        select: { id: true, titleAr: true, semestersCount: true, academicReadinessStatus: true },
      }))
      if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
      if (req.nextUrl.searchParams.get('damaged') === 'true') {
        return NextResponse.json({ program, damagedUnits: await listDamagedUnits(programId) })
      }
      return NextResponse.json({ program, units: await listProgramUnits(programId) })
    } catch (e: any) {
      if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
      console.error('program units GET error:', e)
      return NextResponse.json({ error: 'تعذر تحميل وحدات البرنامج' }, { status: 500 })
    }
  })
  return withServerTiming(result, metrics)
}

// POST /api/admin/program-units — إضافة وحدة بشرية أثناء المراجعة
export async function POST(req: NextRequest) {
  try {
    await requireAdmin()
    const body = await req.json()
    const programId = cleanText(body?.programId, 80)
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })
    const count = await db.unit.count({ where: { programId } })
    const unit = await db.unit.create({
      data: {
        programId,
        order: Number(body?.order || count + 1),
        semester: Math.max(1, Math.min(12, Number(body?.semester || 1))),
        status: ['DRAFT', 'APPROVED', 'NEEDS_REVISION'].includes(String(body?.status || '').toUpperCase()) ? String(body.status).toUpperCase() : 'DRAFT',
        title: cleanText(body?.title, 220) || 'وحدة جديدة',
        summary: cleanText(body?.summary, 2000) || 'ملخص الوحدة',
        objectives: JSON.stringify(parseObjectives(body?.objectives).length ? parseObjectives(body?.objectives) : ['هدف تعلم قابل للقياس']),
        content: JSON.stringify(parseContent(body?.content).length ? parseContent(body?.content) : [{ heading: 'محتوى الوحدة', body: cleanText(body?.summary, 1000) || 'محتوى قابل للمراجعة البشرية.' }]),
      },
    })
    await db.program.update({ where: { id: programId }, data: { academicReadinessStatus: 'READY_FOR_REVIEW', academicApproved: false, academicApprovedAt: null, academicApprovedById: null } })
    await notifyProgramNeedsQualityApproval(programId, 'إضافة وحدة منهج')
    return NextResponse.json({ ok: true, unit, units: await listProgramUnits(programId) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('program units POST error:', e)
    return NextResponse.json({ error: 'تعذر إضافة الوحدة' }, { status: 500 })
  }
}

// PATCH /api/admin/program-units — تعديل وحدة أو إعادة ترتيب الوحدات
export async function PATCH(req: NextRequest) {
  try {
    await requireAdmin()
    const body = await req.json()
    const unitId = cleanText(body?.unitId, 80)
    const programId = cleanText(body?.programId, 80)
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    if (Array.isArray(body?.orders)) {
      for (const item of body.orders) {
        const id = cleanText(item?.id, 80)
        if (!id) continue
        await db.unit.updateMany({ where: { id, programId }, data: { order: Number(item.order || 0) } })
      }
    } else {
      if (!unitId) return NextResponse.json({ error: 'معرف الوحدة مطلوب' }, { status: 400 })
      const data: any = {}
      if (body?.title !== undefined) data.title = cleanText(body.title, 220) || 'وحدة بلا عنوان'
      if (body?.summary !== undefined) data.summary = cleanText(body.summary, 2500) || null
      if (body?.objectives !== undefined) data.objectives = JSON.stringify(parseObjectives(body.objectives))
      if (body?.content !== undefined) data.content = JSON.stringify(parseContent(body.content))
      if (body?.order !== undefined) data.order = Number(body.order || 0)
      if (body?.semester !== undefined) data.semester = Math.max(1, Math.min(12, Number(body.semester || 1)))
      if (body?.status !== undefined) {
        const status = String(body.status || '').toUpperCase()
        if (['DRAFT', 'APPROVED', 'NEEDS_REVISION'].includes(status)) data.status = status
      }
      await db.unit.updateMany({ where: { id: unitId, programId }, data })
    }

    await db.program.update({ where: { id: programId }, data: { academicReadinessStatus: 'READY_FOR_REVIEW', academicApproved: false, academicApprovedAt: null, academicApprovedById: null } })
    await notifyProgramNeedsQualityApproval(programId, Array.isArray(body?.orders) ? 'إعادة ترتيب وحدات المنهج' : 'تعديل وحدة منهج')
    return NextResponse.json({ ok: true, units: await listProgramUnits(programId) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('program units PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تعديل وحدات البرنامج' }, { status: 500 })
  }
}

// DELETE /api/admin/program-units?programId=...&unitId=...
export async function DELETE(req: NextRequest) {
  try {
    await requireAdmin()
    const programId = cleanText(req.nextUrl.searchParams.get('programId'), 80)
    const unitId = cleanText(req.nextUrl.searchParams.get('unitId'), 80)
    const force = req.nextUrl.searchParams.get('force') === 'true'
    if (!programId || !unitId) return NextResponse.json({ error: 'معرف البرنامج والوحدة مطلوبان' }, { status: 400 })
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Program" WHERE "id" = ${programId} FOR UPDATE`
      const unit = await lockUnitDeletion(tx, programId, unitId)
      if (unit.status === 'APPROVED' && !force) {
        throw new UnitDeletionError('لا يمكن حذف هذه الوحدة لأنها معتمدة. يلزم تأكيد إداري صريح.')
      }
      // Force confirms deletion of approved, unused content only. It never
      // bypasses academic history or a started examination.
      await deleteUnusedUnitPackage(tx, programId, unit)
      await tx.program.update({ where: { id: programId }, data: { academicReadinessStatus: 'READY_FOR_REVIEW', academicApproved: false, academicApprovedAt: null, academicApprovedById: null } })
    }, { isolationLevel: 'ReadCommitted', timeout: 30000 })
    await notifyProgramNeedsQualityApproval(programId, 'حذف وحدة منهج')
    return NextResponse.json({ ok: true, units: await listProgramUnits(programId) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    if (e instanceof UnitDeletionError) return NextResponse.json({ error: e.message }, { status: e.status })
    if (unitMutationConflict(e)) return NextResponse.json({ error: 'تغيّرت حالة الوحدة أو بدأت محاولة؛ لا يمكن حذفها الآن.' }, { status: 409 })
    console.error('program units DELETE error:', e)
    return NextResponse.json({ error: 'تعذر حذف الوحدة' }, { status: 500 })
  }
}
