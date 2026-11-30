import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { dispatchOutboxBatch } from '@/lib/outbox'
import { escalateOverdueReopenAppeals } from '@/lib/reopen-appeals'
import { lapseOverdueMercy } from '@/lib/mercy'
import { scanDeadlineWarnings } from '@/lib/lifecycle-scans'
import { materializeDeadlineRaises, reconcileReadyGraduationNotices } from '@/lib/semester-decision'
import { runCronStage } from '@/lib/cron-stage'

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
  const stage = <T,>(name: string, work: () => Promise<T>, errorsOf?: (result: T) => number) =>
    runCronStage(db, `academic-lifecycle:${name}`, work, errorsOf)
  const dispatch = await stage('dispatch', () => dispatchOutboxBatch(db), (r) => r.errors + r.emailsFailed)
  const escalated = await stage('escalated', () => escalateOverdueReopenAppeals(db))
  const deadlineRaises = await stage('deadlineRaises', () => materializeDeadlineRaises(db, { budgetMs: 8_000 }))
  // A ready graduation record may predate the student's last-semester
  // raise; reconcile the official admin notice only AFTER that gate.
  const readyGraduationNotices = await stage('readyGraduationNotices', () => reconcileReadyGraduationNotices(db, { budgetMs: 8_000 }))
  const lapsed = await stage('lapsed', () => lapseOverdueMercy(db))
  const warnings = await stage('warnings', () => scanDeadlineWarnings(db, new Date(), { budgetMs: 8_000 }))
  // Dispatch newly queued deadline/graduation notices in this round.
  const finalDispatch = (warnings.result?.warned || deadlineRaises.result || readyGraduationNotices.result || escalated.result || lapsed.result)
    ? await stage('finalDispatch', () => dispatchOutboxBatch(db), (r) => r.errors + r.emailsFailed)
    : null
  const stages = { dispatch, escalated, deadlineRaises, readyGraduationNotices, lapsed, warnings, finalDispatch }
  const errors = Object.values(stages).reduce((sum, value) => sum + (value?.errors || 0), 0)
  return NextResponse.json({
    ok: errors === 0, status: errors ? 'PARTIAL_FAILURE' : 'OK', errors, stages,
    dispatch: dispatch.result, escalated: escalated.result, deadlineRaises: deadlineRaises.result,
    readyGraduationNotices: readyGraduationNotices.result, lapsed: lapsed.result, warnings: warnings.result,
  }, { status: errors ? 503 : 200 })
}

export async function GET(request: NextRequest) {
  return run(request)
}

export async function POST(request: NextRequest) {
  return run(request)
}
