import type { Prisma } from '@prisma/client'
import { thesisGate } from '@/lib/progression'
import { enqueueOutbox } from '@/lib/outbox'
import { runCursorScan, type ScanOptions } from '@/lib/cron-scan'
import { getServiceFlow } from '@/lib/service-flows'
import type { db } from '@/lib/db'

type Client = typeof db
type Tx = Prisma.TransactionClient
const entryStatuses = ['SUPERVISOR_ASSIGNED', 'THESIS']

// Never infer eligibility from a submitted plan or the student's current
// average. Reuse the same frozen-rules gate as the submission endpoint.
// Old event keys are retained so this catch-up cannot resend old notices.
export async function reconcileThesisEligibilityForEnrollment(client: Client, enrollmentId: string, gate: typeof thesisGate = thesisGate) {
  return client.$transaction(async (tx: Tx) => {
    const enrollment = await tx.enrollment.findUnique({
      where: { id: enrollmentId },
      select: { id: true, userId: true, programId: true, status: true,
        user: { select: { name: true } },
        program: { select: { slug: true, titleAr: true, category: true, semestersCount: true } } },
    })
    if (!enrollment || enrollment.status !== 'ACTIVE' || !enrollment.program) return false
    const flow = getServiceFlow(enrollment.program.slug)
    if (flow ? !flow.isStudyProgram : enrollment.program.category === 'SERVICE') return false
    const admissions = await tx.admissionApplication.findMany({
      where: { userId: enrollment.userId, programId: enrollment.programId, status: { not: 'REJECTED' } },
      select: { id: true, status: true }, take: 2,
    })
    if (admissions.length !== 1 || !entryStatuses.includes(admissions[0].status)) return false
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AdmissionApplication" WHERE "id" = ${admissions[0].id} AND "userId" = ${enrollment.userId} AND "programId" = ${enrollment.programId} FOR UPDATE`
    if (locked.length !== 1) return false
    const admission = await tx.admissionApplication.findUnique({
      where: { id: admissions[0].id }, select: { status: true, supervisorId: true, reference: true },
    })
    if (!admission || !entryStatuses.includes(admission.status)) return false
    // Past or already-scheduled results do not need a new invitation to start.
    const finished = await tx.thesisSubmission.findFirst({
      where: { admissionId: admissions[0].id, userId: enrollment.userId, status: { in: ['SCHEDULED', 'RESULT_APPROVED'] } },
      select: { id: true },
    })
    if (finished) return false
    const verdict = await gate(tx, enrollment, enrollment.program, { forSubmission: true })
    if (!verdict.required || !verdict.open) return false
    // Recheck the enrollment before saving an event; no academic state is changed.
    const current = await tx.enrollment.findUnique({ where: { id: enrollment.id }, select: { status: true } })
    if (current?.status !== 'ACTIVE') return false
    const key = 'thesis-eligible:' + enrollment.id
    const studentLabel = enrollment.user?.name ? `الطالب ${enrollment.user.name}` : 'طالب'
    const notice = {
      kind: 'THESIS_ELIGIBLE',
      title: 'تأهل لبدء مسار بحث التخرج',
      body: 'اكتملت شروط فتح بحث التخرج في برنامج «' + enrollment.program.titleAr + '» (طلب ' + admission.reference + '). راجع مسار البحث في الأكاديمية.',
    }
    const adminBody = `تأهل ${studentLabel} لبدء مسار بحث التخرج في برنامج «${enrollment.program.titleAr}» (طلب ${admission.reference}).`
    const student = await enqueueOutbox(tx, { ...notice, key: key + ':student', recipientUserId: enrollment.userId, link: '/dashboard?tab=thesis' })
    const admins = await enqueueOutbox(tx, { ...notice, body: adminBody, key: key + ':admins', recipientRole: 'ADMINS', title: 'طالب تأهل لبحث التخرج', link: '/admin?tab=thesis' })
    if (!student || !admins) throw new Error('THESIS_ELIGIBILITY_NOTICE_NOT_SAVED')
    if (admission.supervisorId) {
      const supervisor = await enqueueOutbox(tx, { ...notice, key: key + ':supervisor', recipientUserId: admission.supervisorId,
        body: 'تحدّثت أهلية أحد التسجيلات لمسار بحث التخرج. راجع لوحة الإشراف للتحقق من التعيينات النافذة.', link: '/supervisor' })
      if (!supervisor) throw new Error('THESIS_ELIGIBILITY_NOTICE_NOT_SAVED')
    }
    return true
  })
}

export async function reconcileThesisEligibilityNotices(client: Client, options: ScanOptions = {}) {
  let eligible = 0
  const progress = await runCursorScan<{ id: string }>(client, {
    key: 'thesis-eligibility', batchSize: 40, ...options,
    load: (after, take) => client.enrollment.findMany({
      where: { status: 'ACTIVE', ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: 'asc' }, take, select: { id: true },
    }),
    process: async row => { if (await reconcileThesisEligibilityForEnrollment(client, row.id)) eligible++ },
  })
  return { eligible, ...progress }
}
