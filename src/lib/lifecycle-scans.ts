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

// Re-verify enrollment status/academic start/deadline under lock before
// enqueueing, so a recovery or launch racing the scan cannot receive a
// stale deadline warning. Falls back to a plain re-read on fake clients.
async function enqueueIfStillCurrent(client: AnyClient, state: any, enrollment: any, payload: any): Promise<any> {
  const verify = async (c: AnyClient) => {
    const current = await c.enrollment.findUnique({
      where: { id: enrollment.id },
      select: { status: true, academicStartedAt: true, renewedUntil: true, extensionDays: true },
    })
    // Missing or reset rows are no longer eligible for this captured
    // warning. A database read error must propagate to the bounded scan's
    // quarantine/retry rather than being interpreted as permission to send.
    const currentState = await c.enrollmentSemesterState.findUnique({
      where: { id: state.id }, select: { status: true, submissionDeadline: true },
    })
    if (!current || current.status !== enrollment.status
      || String(current.academicStartedAt ?? '') !== String(enrollment.academicStartedAt ?? '')
      || String(current.renewedUntil ?? '') !== String(enrollment.renewedUntil ?? '')
      || (current.extensionDays ?? 0) !== (enrollment.extensionDays ?? 0)) return null
    if (!currentState || currentState.status !== 'OPEN'
      || String(currentState.submissionDeadline ?? '') !== String(state.submissionDeadline ?? '')) return null
    return enqueueOutbox(c, payload)
  }
  if (typeof client.$transaction === 'function') {
    return client.$transaction(async (tx: AnyClient) => {
      await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollment.id} FOR UPDATE`
      await tx.$queryRaw`SELECT id FROM "EnrollmentSemesterState" WHERE id = ${state.id} FOR UPDATE`
      return verify(tx)
    })
  }
  return verify(client)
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
        const row = await enqueueIfStillCurrent(client, state, enrollment, {
          key: `deadline:${enrollment.id}:semester:${state.semester}:${dateKey(semesterEnd as Date)}`,
          kind: 'DEADLINE_WARNING',
          recipientUserId: enrollment.userId,
          title: `اقتراب نهاية الفصل ${state.semester}`,
          body: `تنتهي فترة الفصل ${state.semester} بتاريخ ${(semesterEnd as Date).toISOString().slice(0, 10)} — أكمل محاولاتك وتسليماتك قبل انتهائها؛ بعد الإغلاق لا تُقبل محاولات عادية.`,
          link: '/dashboard',
        })
        if (row) warned++ // null = enrollment changed under us; stale warning suppressed
      }

      // نهايات وحدات هذا الفصل.
      for (const unit of (units as any[]).filter((u) => u.semester === state.semester)) {
        const w = unitWindowFor(createdAt, program, units, unit.id, ext)
        if (inHorizon(w?.endAt)) {
          const row = await enqueueIfStillCurrent(client, state, enrollment, {
            key: `deadline:${enrollment.id}:unit:${unit.id}:${dateKey(w!.endAt)}`,
            kind: 'DEADLINE_WARNING',
            recipientUserId: enrollment.userId,
            title: 'اقتراب نهاية نافذة وحدة',
            body: `تنتهي نافذة الوحدة «${unit.title || ''}» بتاريخ ${w!.endAt.toISOString().slice(0, 10)} — أكمل محاولاتك فيها قبل انتهائها.`,
            link: '/dashboard',
          })
          if (row) warned++
        }
      }
    },
  })
  return { warned, ...progress }
}
