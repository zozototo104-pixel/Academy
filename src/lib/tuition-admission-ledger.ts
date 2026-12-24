import type { Prisma } from '@prisma/client'
import { TUITION_PAYMENT_SELECT, TUITION_PURPOSES, type TuitionPayment } from '@/lib/tuition-ledger'

export const TUITION_ORIGIN_CONFLICT = 'TUITION_ORIGIN_CONFLICT'
export const TUITION_ORIGIN_ERROR = 'تعذر تأكيد ربط الفاتورة بطلب الالتحاق والتسجيل المطابق. راجع الإدارة قبل أي دفع أو اعتماد.'
export class TuitionCollectionOriginConflict extends Error {
  constructor() { super(TUITION_ORIGIN_ERROR) }
}

const relevant = (purpose: string) => purpose === 'APPLICATION_FEE' || TUITION_PURPOSES.includes(purpose)
export const LINKED_PAYMENT_SELECT = { ...TUITION_PAYMENT_SELECT, admissionId: true, enrollmentId: true, userId: true, invoiceNo: true, receiptNo: true, paidAt: true, currency: true } as const
export const LINKED_ADMISSION_PAYMENT_SELECT = {
  id: true, userId: true, programId: true, scholarshipFull: true, status: true, reference: true, program: true,
  programRef: { select: { price: true } },
  payments: { select: LINKED_PAYMENT_SELECT },
  enrollment: { select: { id: true, admissionId: true, userId: true, programId: true, status: true, createdAt: true, academicStartedAt: true, studyMode: true, payments: { select: LINKED_PAYMENT_SELECT } } },
} as const

type LinkedRow = TuitionPayment & { admissionId?: string | null; enrollmentId?: string | null; userId?: string | null }
type LinkedAdmission<T extends LinkedRow = LinkedRow> = {
  id?: string; userId?: string | null; programId?: string | null; payments: T[];
  enrollment?: { id: string; admissionId: string | null; userId: string; programId: string; payments: T[] } | null;
}

// The new unique FK is the only added source of evidence. Never infer a
// link for legacy enrollments from matching names/program or the latest app.
export function mergeExplicitAdmissionPayments<T extends LinkedRow>(app: LinkedAdmission<T>): T[] {
  const linked = app.enrollment
  if (!linked) {
    // No verified enrollment relation: an admission invoice naming any
    // enrollment does not prove that enrollment belongs to this admission.
    // The explicitly scoped legacy member reader may prove that origin
    // separately; the canonical admission ledger must never guess a FK.
    if (app.payments.some(row => relevant(row.purpose) && (row.enrollmentId ||
      (row.admissionId && app.id && row.admissionId !== app.id) ||
      (row.userId && app.userId && row.userId !== app.userId)))) throw new TuitionCollectionOriginConflict()
    return app.payments
  }
  if (!app.id || linked.admissionId !== app.id || !app.userId || linked.userId !== app.userId || !app.programId || linked.programId !== app.programId) throw new TuitionCollectionOriginConflict()
  for (const row of app.payments) {
    if (relevant(row.purpose) && ((row.admissionId && row.admissionId !== app.id) || (row.enrollmentId && row.enrollmentId !== linked.id) || (row.userId && row.userId !== app.userId))) throw new TuitionCollectionOriginConflict()
  }
  for (const row of linked.payments) {
    if (relevant(row.purpose) && ((row.admissionId && row.admissionId !== app.id) || (row.enrollmentId && row.enrollmentId !== linked.id) || (row.userId && row.userId !== app.userId))) throw new TuitionCollectionOriginConflict()
  }
  // Only additional financial rows; other purposes remain scoped as before.
  const rows = [...app.payments, ...linked.payments.filter(p => relevant(p.purpose))]
  const unique = new Map<string, T>()
  for (const row of rows) {
    if (!row.id) throw new TuitionCollectionOriginConflict()
    if (!unique.has(row.id)) unique.set(row.id, row)
  }
  return [...unique.values()]
}

export async function readExplicitAdmissionLedger(
  client: Pick<Prisma.TransactionClient, 'admissionApplication'> & Partial<Pick<Prisma.TransactionClient, 'enrollment'>>,
  admissionId: string,
  scope?: { userId: string; programId: string; expectedEnrollmentId: string | null },
) {
  const app = await client.admissionApplication.findUnique({ where: { id: admissionId }, select: LINKED_ADMISSION_PAYMENT_SELECT })
  if (!app) return null
  // A switch has already locked and verified the exact enrollment (or its
  // absence). Revalidate that evidence in the canonical read, never use a
  // caller-provided enrollment ID as an OR query which might bind a stranger.
  if (scope && (app.userId !== scope.userId || app.programId !== scope.programId ||
      (app.enrollment?.id ?? null) !== scope.expectedEnrollmentId ||
      app.payments.some(row => relevant(row.purpose) && ((row.userId && row.userId !== scope.userId) ||
        (row.admissionId && row.admissionId !== admissionId) || (row.enrollmentId && row.enrollmentId !== scope.expectedEnrollmentId))))) {
    throw new TuitionCollectionOriginConflict()
  }
  if (!scope && !app.enrollment) {
    const boundRows = app.payments.filter(row => relevant(row.purpose) && row.enrollmentId)
    if (boundRows.length) {
      // Pre-FK historical invoices may name BOTH the admission and a real
      // enrollment. This is explicit evidence, not a user/program guess.
      // Preserve only those original admission-side rows after proving the
      // actual enrollment and that its other receipts name no foreign app.
      const ids = new Set(boundRows.map(row => row.enrollmentId!))
      if (ids.size !== 1 || !client.enrollment) throw new TuitionCollectionOriginConflict()
      const id = [...ids][0]
      const legacy = await client.enrollment.findUnique({ where: { id }, select: {
        id: true, admissionId: true, userId: true, programId: true, payments: { select: LINKED_PAYMENT_SELECT },
      } })
      if (!legacy || legacy.admissionId !== null || legacy.userId !== app.userId || legacy.programId !== app.programId ||
          boundRows.some(row => row.admissionId !== app.id) ||
          [...app.payments, ...legacy.payments].some(row => relevant(row.purpose) && (
            (row.admissionId && row.admissionId !== app.id) || (row.enrollmentId && row.enrollmentId !== id) ||
            (row.userId && row.userId !== app.userId)))) throw new TuitionCollectionOriginConflict()
      return { app, payments: [...new Map(app.payments.map(row => [row.id, row])).values()] }
    }
  }
  return { app, payments: mergeExplicitAdmissionPayments(app) }
}

export async function resolveCollectionAdmissionId(client: Pick<Prisma.TransactionClient, 'enrollment'>, payment: {
  purpose: string; admissionId?: string | null; enrollmentId?: string | null; userId?: string | null
}): Promise<string | null> {
  const direct = payment.admissionId ?? null
  if (!TUITION_PURPOSES.includes(payment.purpose) || !payment.enrollmentId) return direct
  const enrollment = await client.enrollment.findUnique({
    where: { id: payment.enrollmentId },
    select: { admissionId: true, userId: true, programId: true, admission: { select: { id: true, userId: true, programId: true } } },
  })
  if (!enrollment?.admissionId) return direct // legacy, no guesses
  if ((direct && direct !== enrollment.admissionId) || (payment.userId && payment.userId !== enrollment.userId) ||
    !enrollment.admission || enrollment.admission.id !== enrollment.admissionId || enrollment.admission.userId !== enrollment.userId || enrollment.admission.programId !== enrollment.programId) throw new TuitionCollectionOriginConflict()
  return enrollment.admissionId
}
