import { enrollmentAcademicStart } from './program-duration'
import { getSemesterWindows, unitWindowFor } from './semester-lifecycle'
import { enrollmentArchiveMode, WAITING_HUMAN_ENROLLMENT_STATUS } from './enrollment-status'
import { enqueueOutbox } from './outbox'
import { runCursorScan, type ScanOptions, type ScanProgress } from './cron-scan'

// ===== مسح تحذيرات المواعيد النهائية (المرحلة 6) =====
// تحذير واحد لكل موعد: قبل يومين من نهاية نافذة وحدة أو فصل قائم
// (حالة مفتوحة في دورة الحياة) يُسجَّل حدث صادر للطالب بمفتاح عدم
// تكرار مربوط بالموعد نفسه — إعادة المسح لا تكرّر التحذير أبدًا.
// النوافذ من نفس تقسيم المدة القائم، بلا نظام مواعيد موازٍ.
type AnyClient = any

const WARNING_HORIZON_MS = 2 * 24 * 60 * 60 * 1000

function dateKey(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export async function scanDeadlineWarnings(
  client: AnyClient,
  now = new Date(),
  options: ScanOptions = {},
): Promise<{ warned: number } & ScanProgress> {
  const stateStore = client?.enrollmentSemesterState
  if (!stateStore?.findMany) throw new Error('DEADLINE_SCAN_UNAVAILABLE')
  let warned = 0
  const progress = await runCursorScan<any>(client, {
    key: 'deadline-warnings', batchSize: 200, ...options,
    load: (after, take) => stateStore.findMany({
      where: { status: 'OPEN', ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' }, take,
      select: { id: true, enrollmentId: true, semester: true, submissionDeadline: true },
    }),
    process: async (state) => {
      const enrollment = await client.enrollment.findUnique({
        where: { id: state.enrollmentId },
        select: { id: true, userId: true, programId: true, status: true, certificateNo: true, renewedUntil: true, createdAt: true, academicStartedAt: true, extensionDays: true },
      })
      if (!enrollment) return
      const program = await client.program.findUnique({
        where: { id: enrollment.programId },
        select: { category: true, maxStudyDays: true, semestersCount: true },
      })
      if (!program || enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS || enrollmentArchiveMode({ ...enrollment, program }, now)) return
      const units = await client.unit.findMany({
        where: { programId: enrollment.programId },
        select: { id: true, title: true, semester: true, order: true },
      })
      const createdAt = enrollmentAcademicStart(enrollment)
      const ext = enrollment.extensionDays || 0
      const inHorizon = (end: Date | null | undefined) =>
        !!end && end.getTime() > now.getTime() && end.getTime() - now.getTime() <= WARNING_HORIZON_MS

      // نهاية الفصل: الموعد المحفوظ عند الإنشاء، وإلا نهاية النافذة.
      const semesterWindow = getSemesterWindows(createdAt, program, units, ext).find((w) => w.semester === state.semester)
      const semesterEnd = state.submissionDeadline ? new Date(state.submissionDeadline) : semesterWindow?.endAt
      if (inHorizon(semesterEnd)) {
        const row = await enqueueOutbox(client, {
          key: `deadline:${enrollment.id}:semester:${state.semester}:${dateKey(semesterEnd as Date)}`,
          kind: 'DEADLINE_WARNING',
          recipientUserId: enrollment.userId,
          title: `اقتراب نهاية الفصل ${state.semester}`,
          body: `تنتهي فترة الفصل ${state.semester} بتاريخ ${(semesterEnd as Date).toISOString().slice(0, 10)} — أكمل محاولاتك وتسليماتك قبل انتهائها؛ بعد الإغلاق لا تُقبل محاولات عادية.`,
          link: '/dashboard',
        })
        if (!row) throw new Error('DEADLINE_WARNING_NOT_SAVED')
        // enqueue يعيد الصف القائم عند التكرار أيضًا؛ العدّ تقريبي تشغيلي.
        if (row) warned++
      }

      // نهايات وحدات هذا الفصل.
      for (const unit of (units as any[]).filter((u) => u.semester === state.semester)) {
        const w = unitWindowFor(createdAt, program, units, unit.id, ext)
        if (inHorizon(w?.endAt)) {
          const row = await enqueueOutbox(client, {
            key: `deadline:${enrollment.id}:unit:${unit.id}:${dateKey(w!.endAt)}`,
            kind: 'DEADLINE_WARNING',
            recipientUserId: enrollment.userId,
            title: 'اقتراب نهاية نافذة وحدة',
            body: `تنتهي نافذة الوحدة «${unit.title || ''}» بتاريخ ${w!.endAt.toISOString().slice(0, 10)} — أكمل محاولاتك فيها قبل انتهائها.`,
            link: '/dashboard',
          })
          if (!row) throw new Error('DEADLINE_WARNING_NOT_SAVED')
          if (row) warned++
        }
      }
    },
  })
  return { warned, ...progress }
}
