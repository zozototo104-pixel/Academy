import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { dispatchOutboxBatch } from '@/lib/outbox'
import { escalateOverdueReopenAppeals } from '@/lib/reopen-appeals'
import { lapseOverdueMercy } from '@/lib/mercy'
import { scanDeadlineWarnings } from '@/lib/lifecycle-scans'
import { materializeDeadlineRaises, reconcileReadyGraduationNotices } from '@/lib/semester-decision'
import { runCronStage } from '@/lib/cron-stage'
import { scanDefenseCommitteeReminders } from '@/lib/defense-reminders'
import { scanOverdueLearningMaterials } from '@/lib/learning-material-alerts'
import { scanLearningMonitorReports } from '@/lib/learning-monitor-report-scan'
import { scanLectureEvidenceReviews } from '@/lib/learning-lecture-evidence-alerts'
import { scanOverdueResultRecommendations, scanUnnotifiedResultRecommendations } from '@/lib/learning-result-recommendation-notices'
import { assignmentGradingCutoff, scanAssignmentGradingNotices } from '@/lib/learning-assignment-grading-notices'
import { scanProgramExamGradingNotices, scanUnitExamGradingNotices } from '@/lib/learning-exam-grading-notices'
import { scanLateAssignmentNotices } from '@/lib/learning-late-assignment-notices'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// GET|POST /api/cron/academic-lifecycle — موزّع دورة الحياة الأكاديمية
// (المرحلة 6): يرسل أحداث الصادر المعلّقة (منصة بلا تكرار مضمون +
// بريد بمحاولات موثّقة)، يصعّد التماسات إعادة الفتح المتأخرة (دون
// رفض تلقائي أبدًا)، يُسقط أنشطة الاسترحام المنتهية مهلتها، ويسجّل
// تحذيرات المواعيد النهائية قبل يومين من نهاية النوافذ.
async function run(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 })
  }
  const deadline = Date.now() + 48_000
  const remainingBudget = (cap: number) => Math.max(0, Math.min(cap, deadline - Date.now()))
  const stage = <T,>(name: string, work: () => Promise<T>, errorsOf?: (result: T) => number) =>
    runCronStage(db, `academic-lifecycle:${name}`, work, errorsOf)
  const dispatch = await stage('dispatch', () => dispatchOutboxBatch(db, 50, undefined, deadline), (r) => r.errors + r.emailsFailed)
  // Checkpointed scans share the route's 60s budget with dispatch and
  // database overhead. Each resumes at its durable cursor on the next tick.
  const scanBudget = () => ({ budgetMs: Math.max(1, remainingBudget(4_000)) })
  const escalated = await stage('escalated', () => escalateOverdueReopenAppeals(db, new Date(), scanBudget()))
  const deadlineRaises = await stage('deadlineRaises', () => materializeDeadlineRaises(db, scanBudget()))
  // A ready graduation record may predate the student's last-semester
  // raise; reconcile the official admin notice only AFTER that gate.
  const readyGraduationNotices = await stage('readyGraduationNotices', () => reconcileReadyGraduationNotices(db, scanBudget()))
  const lapsed = await stage('lapsed', () => lapseOverdueMercy(db, new Date(), scanBudget()))
  const warnings = await stage('warnings', () => scanDeadlineWarnings(db, new Date(), scanBudget()))
  const defenseReminders = await stage('defenseReminders', () => scanDefenseCommitteeReminders(db, new Date(), scanBudget()))
  const overdueLearningMaterials = await stage('overdueLearningMaterials', () => scanOverdueLearningMaterials(db, new Date(), scanBudget()))
  // Purge only expired temporary recording bytes, never finalized archives.
  // Bound each pass to avoid a large deletion monopolizing the cron budget.
  const recordingCleanup = await stage('recordingCleanup', async () => {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const expired = await db.defenseRecordingUploadChunk.findMany({
      where: { createdAt: { lt: cutoff } }, orderBy: { createdAt: 'asc' }, take: 25,
      select: { sessionId: true, requestId: true, index: true },
    })
    if (!expired.length) return { count: 0 }
    return db.defenseRecordingUploadChunk.deleteMany({
      where: { createdAt: { lt: cutoff }, OR: expired },
    })
  })
  // Dispatch newly queued deadline/graduation notices in this round.
  const finalDispatch = (Date.now() < deadline && (warnings.result?.warned || deadlineRaises.result || readyGraduationNotices.result || escalated.result || lapsed.result || defenseReminders.result?.added))
    ? await stage('finalDispatch', () => dispatchOutboxBatch(db, 50, undefined, deadline), (r) => r.errors + r.emailsFailed)
    : null
  const learningMonitorReports = await stage('learningMonitorReports', () => scanLearningMonitorReports(db, new Date(), { budgetMs: Math.max(1, remainingBudget(2_000)) }))
  const lectureEvidenceReviews = await stage('lectureEvidenceReviews', () => scanLectureEvidenceReviews(db, new Date(), { budgetMs: Math.max(1, remainingBudget(2_000)) }))
  const resultRecommendationNotices = await stage('resultRecommendationNotices', () => scanUnnotifiedResultRecommendations(db, new Date(), { budgetMs: Math.max(1, remainingBudget(2_000)) }))
  const gradingNow = new Date()
  // Result recommendation follow-up has no approved default interval.
  const recommendationCutoff = assignmentGradingCutoff(process.env.AACT_RESULT_RECOMMENDATION_FOLLOWUP_DAYS, gradingNow)
  const overdueResultRecommendationNotices = recommendationCutoff
    ? await stage('overdueResultRecommendationNotices', () => scanOverdueResultRecommendations(db, gradingNow, recommendationCutoff, { budgetMs: Math.max(1, remainingBudget(1_500)) }))
    : null
  // Approved policy (2026-12-07): the 7-day grading alert is on by default.
  // The environment setting only overrides the number of days.
  const gradingCutoff = assignmentGradingCutoff(process.env.AACT_ASSIGNMENT_GRADING_ALERT_DAYS ?? '7', gradingNow)
  const assignmentGradingNotices = gradingCutoff
    ? await stage('assignmentGradingNotices', () => scanAssignmentGradingNotices(db, gradingNow, gradingCutoff, { budgetMs: Math.max(1, remainingBudget(2_000)) }))
    : null
  const unitExamGradingNotices = gradingCutoff
    ? await stage('unitExamGradingNotices', () => scanUnitExamGradingNotices(db, gradingNow, gradingCutoff, { budgetMs: Math.max(1, remainingBudget(1_500)) }))
    : null
  const programExamGradingNotices = gradingCutoff
    ? await stage('programExamGradingNotices', () => scanProgramExamGradingNotices(db, gradingNow, gradingCutoff, { budgetMs: Math.max(1, remainingBudget(1_500)) }))
    : null
  const lateAssignmentNotices = await stage('lateAssignmentNotices', () => scanLateAssignmentNotices(db, new Date(), { budgetMs: Math.max(1, remainingBudget(2_000)) }))
  const stages = { dispatch, escalated, deadlineRaises, readyGraduationNotices, lapsed, warnings, defenseReminders, overdueLearningMaterials, recordingCleanup, finalDispatch, learningMonitorReports, lectureEvidenceReviews, resultRecommendationNotices, overdueResultRecommendationNotices, assignmentGradingNotices, unitExamGradingNotices, programExamGradingNotices, lateAssignmentNotices }
  const errors = Object.values(stages).reduce((sum, value) => sum + (value?.errors || 0), 0)
  const busy = Object.values(stages).some((value) => value?.busy)
  return NextResponse.json({
    ok: errors === 0 && !busy, status: errors ? 'PARTIAL_FAILURE' : busy ? 'BUSY' : 'OK', errors, busy, stages,
    dispatch: dispatch.result, escalated: escalated.result, deadlineRaises: deadlineRaises.result,
    readyGraduationNotices: readyGraduationNotices.result, lapsed: lapsed.result, warnings: warnings.result, defenseReminders: defenseReminders.result, overdueLearningMaterials: overdueLearningMaterials.result,
    learningMonitorReports: learningMonitorReports.result, lectureEvidenceReviews: lectureEvidenceReviews.result,
    resultRecommendationNotices: resultRecommendationNotices.result,
    overdueResultRecommendationNotices: overdueResultRecommendationNotices?.result ?? null,
    assignmentGradingNotices: assignmentGradingNotices?.result ?? null,
    unitExamGradingNotices: unitExamGradingNotices?.result ?? null,
    programExamGradingNotices: programExamGradingNotices?.result ?? null,
    lateAssignmentNotices: lateAssignmentNotices.result,
  }, { status: errors ? 503 : busy ? 202 : 200 })
}

export async function GET(request: NextRequest) {
  return run(request)
}

export async function POST(request: NextRequest) {
  return run(request)
}
