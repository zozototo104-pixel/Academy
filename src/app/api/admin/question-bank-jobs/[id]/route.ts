import { after, NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { questionBankJobCanRunStep, questionBankJobHasActiveLock, readQuestionBankJobTrace, readUnitQuestionGenerationReadiness, runQuestionBankGenerationJobStep } from '@/lib/question-bank-job'
import { selectUnitExamQuestionsApprovedFirst, unitExamRequiredQuestions } from '@/lib/unit-exam-policy'

export const runtime = 'nodejs'
export const maxDuration = 300
export const dynamic = 'force-dynamic'

function clean(value: unknown, max = 120) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin()
    const readOnly = req.nextUrl.searchParams.get('readOnly') === '1'
    const { id } = await ctx.params
    const jobId = clean(id, 120)
    if (!jobId) return NextResponse.json({ error: 'معرف وظيفة بنك الأسئلة مطلوب' }, { status: 400 })
    const foundJob = await db.questionBankGenerationJob.findUnique({ where: { id: jobId } })
    if (!foundJob) return NextResponse.json({ error: 'وظيفة بنك الأسئلة غير موجودة' }, { status: 404 })
    let job = foundJob
    const candidates = job.unitId
      ? await db.questionBankItem.findMany({
          where: { programId: job.programId, unitId: job.unitId, qualityFlags: { contains: 'SOURCE_GROUNDED' }, status: { in: ['APPROVED', 'PENDING_REVIEW'] } },
          select: { id: true, status: true, qualityFlags: true },
          orderBy: [{ status: 'asc' }, { usageCount: 'asc' }, { createdAt: 'desc' }],
        })
      : []
    const requiredQuestions = unitExamRequiredQuestions(job.requested)
    const selection = selectUnitExamQuestionsApprovedFirst(candidates, requiredQuestions)
    const activeLock = questionBankJobHasActiveLock(job)
    if (!readOnly && job.unitId && selection.readyToBuild && !activeLock && job.status !== 'COMPLETED') {
      await db.questionBankGenerationJob.updateMany({
        // Readiness was calculated from a snapshot; don't overwrite a new
        // lease or complete a job whose requested target has since changed.
        where: { id: job.id, status: job.status, lockedUntil: job.lockedUntil, requested: job.requested, saved: job.saved },
        data: { status: 'COMPLETED', lockedUntil: null, retryAt: null, lastError: null, finishedAt: new Date(), saved: Math.max(job.saved, selection.currentEligibleCount) },
      })
      const updatedJob = await db.questionBankGenerationJob.findUnique({ where: { id: jobId } })
      if (updatedJob) job = updatedJob
    } else if (!readOnly && !selection.readyToBuild && questionBankJobCanRunStep(job)) {
      const runnableJobId = job.id
      after(() => runQuestionBankGenerationJobStep(runnableJobId).catch((error) => console.error('question bank job status after() step failed:', error)))
    }
    const trace = await readQuestionBankJobTrace(job.id)
    const generationReadiness = readOnly && job.unitId
      ? await readUnitQuestionGenerationReadiness(job.programId, job.unitId)
      : null
    const approvedQuestions = candidates.filter((row) => row.status === 'APPROVED').length
    const pendingReviewQuestions = candidates.filter((row) => row.status === 'PENDING_REVIEW').length
    return NextResponse.json({
      job: {
        id: job.id,
        programId: job.programId,
        unitId: job.unitId,
        status: job.status,
        requested: requiredQuestions,
        saved: job.saved,
        currentQuestions: selection.currentEligibleCount,
        readyToBuild: selection.readyToBuild,
        approvedQuestions,
        pendingReviewQuestions,
        lastError: job.lastError,
        retryAt: job.retryAt,
        lockedUntil: job.lockedUntil,
        updatedAt: job.updatedAt,
        trace,
        ...(readOnly ? { generationReadiness } : {}),
      },
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error: unknown) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('question bank job GET error:', error)
    return NextResponse.json({ error: 'تعذر تحميل حالة وظيفة بنك الأسئلة' }, { status: 500 })
  }
}
