import { researchEnrollmentLinkConflict } from './thesis-enrollment-link'
import type { Prisma } from '@prisma/client'
import { getServiceFlow } from '@/lib/service-flows'
import { enqueueOutbox } from '@/lib/outbox'

type Client = Prisma.TransactionClient
type Admission = { id: string; thesisDeadline?: Date | null }
const DAY = 24 * 60 * 60 * 1000
const eligibleStatuses = ['SUPERVISOR_ASSIGNED', 'THESIS']

// The stored admission deadline is the original academic rule. Do not
// invent a deadline for legacy records or rewrite the admission date.
export async function readThesisDeadline(client: Client, admission: Admission, enrollmentId: string, now = new Date()) {
  const original = admission.thesisDeadline ?? null
  if (!original) return { original: null, effective: null, expired: false, remainingDays: null }
  const approved = await client.thesisExtensionRequest.findFirst({
    where: { admissionId: admission.id, enrollmentId, status: 'APPROVED', validUntil: { not: null } },
    orderBy: [{ validUntil: 'desc' }, { id: 'desc' }],
    select: { validUntil: true },
  })
  const effective = approved?.validUntil && approved.validUntil > original ? approved.validUntil : original
  return {
    original, effective, expired: now > effective,
    remainingDays: Math.max(0, Math.ceil((effective.getTime() - now.getTime()) / DAY)),
  }
}

export function extendedThesisDeadline(current: Date, days: number, now = new Date()) {
  return new Date(Math.max(current.getTime(), now.getTime()) + days * DAY)
}

export const thesisDeadlineError = 'انتهت مهلة تسليم بحث التخرج. قدّم طلب تمديد وانتظر قرار الإدارة.'

// Serialize requests, decisions and final submissions on the admission row.
// This is independent of semester/program renewals and never changes grades.
export async function lockThesisExtensionScope(tx: Client, admissionId: string, ownerId?: string) {
  const rows = ownerId
    ? await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} AND "userId" = ${ownerId} FOR UPDATE`
    : await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE`
  if (rows.length !== 1) return null
  const admission = await tx.admissionApplication.findUnique({
    where: { id: admissionId }, select: {
      id: true, userId: true, programId: true, status: true, thesisDeadline: true,
      reference: true, supervisorId: true, programRef: { select: { slug: true, category: true } },
    },
  })
  if (!admission?.userId || !admission.programId || !admission.programRef || !eligibleStatuses.includes(admission.status)) return null
  const flow = getServiceFlow(admission.programRef.slug)
  if (flow ? !flow.isStudyProgram : admission.programRef.category === 'SERVICE') return null
  await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${admission.userId} AND "programId" = ${admission.programId} FOR UPDATE`
  const enrollment = await tx.enrollment.findUnique({
    where: { userId_programId: { userId: admission.userId, programId: admission.programId } },
    select: { id: true, status: true, certificateNo: true, admissionId: true },
  })
  if (enrollment?.status !== 'ACTIVE' || researchEnrollmentLinkConflict(enrollment, admission.id) || enrollment.certificateNo) return null
  const final = await tx.thesisSubmission.findFirst({
    where: { admissionId, userId: admission.userId, status: { in: ['SCHEDULED', 'RESULT_APPROVED'] } },
    select: { id: true },
  })
  if (final) return null
  return { admission, enrollment, userId: admission.userId, programId: admission.programId }
}

export async function enqueueThesisExtensionNotice(tx: Client, event: Parameters<typeof enqueueOutbox>[1]) {
  const saved = await enqueueOutbox(tx, event)
  if (!saved) throw new Error('THESIS_EXTENSION_NOTICE_NOT_SAVED')
}
