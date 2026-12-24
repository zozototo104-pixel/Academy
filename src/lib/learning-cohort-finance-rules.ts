// Cohort financial rules — approved by Haris 2026-12-07.
//
// Refund: no refund once the cohort has started (activatedAt set). Before the
// start, the paid tuition is refunded minus the non-refundable $30 seat
// reservation fee, and the refund is paid within 30 days of the request.
// Transfer: only before the target cohort opens, only when it still has
// seats, and only for a student with an active payment arrangement; $30 fee.
// Individual deferral: active arrangement required. First qualifying change per student is free; later changes cost $30.
//
// "دافع" (active payment arrangement) means the student paid the agreed
// amount to open the program. It does NOT mean paid in full: an active
// installment plan and a full grant both count. The check reuses the
// existing waiting-registration eligibility (waitingFinanceReady) plus the
// explicit full-grant cases, so the definition cannot drift from the
// finance gate the platform already enforces at launch.
import type { Prisma } from '@prisma/client'
import { paymentAmountCents } from './money'
import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, waitingFinanceReady } from './learning-waiting-registration'
import { eligibleCohortRegistration } from './learning-cohort-policy'
import { inferTotalTuition, CohortFinanceOriginError, resolveEnrollmentTuitionOrigin, findEnrollmentFinanceActivationOrigins } from './tuition-installments'
import { LINKED_ADMISSION_PAYMENT_SELECT, mergeExplicitAdmissionPayments, TuitionCollectionOriginConflict } from './tuition-admission-ledger'
export { CohortFinanceOriginError } from './tuition-installments'
import { nextInvoiceNo } from './settings'

export const SEAT_RESERVATION_FEE_CENTS = 3000
export const COHORT_TRANSFER_FEE_CENTS = 3000
export const COHORT_DEFERRAL_FEE_CENTS = 3000
export const REFUND_WINDOW_DAYS = 30

const DAY_MS = 86_400_000

export type CohortFinancePaymentRow = {
  id?: string
  purpose: string
  status: string
  amount: number
  amountCents?: number | null
  currency?: string | null
  receiptNo?: string | null
  paidAt?: Date | null
  waiverType?: string | null
  waiverStatus?: string | null
  waivedAmount?: number | null
  waivedAmountCents?: number | null
  originalAmount?: number | null
  originalAmountCents?: number | null
}

export type CohortInstallmentAppealRef = {
  status: string
  approvedInitialAmount: number | null
} | null

const validCents = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined && Number.isSafeInteger(value) && value >= 0

// Cash-only verified paid tuition, mirroring quoteWaitingTuition: only PAID
// TUITION / TUITION_INSTALLMENT rows with a receipt and a payment date count
// as cash. Waiver credit, application fees, pending installments and merely
// issued invoices are never cash. An unverified paid row blocks the quote
// instead of silently understating it.
export type VerifiedPaidTuitionRow = {
  id: string
  amountCents: number
  currency: string
}

export function verifiedPaidTuitionCents(
  payments: readonly CohortFinancePaymentRow[],
): { ok: true; cents: number; currency: string; paidRows: VerifiedPaidTuitionRow[] } | { ok: false; reason: 'UNVERIFIED_PAYMENT' | 'CURRENCY_MISMATCH' } {
  let cents = 0
  let currency: string | null = null
  const paidRows: VerifiedPaidTuitionRow[] = []
  for (const row of payments) {
    if (!['TUITION', 'TUITION_INSTALLMENT'].includes(row.purpose) || row.status !== 'PAID') continue
    const rowCurrency = row.currency ?? 'USD'
    if (!/^[A-Z]{3}$/.test(rowCurrency)) return { ok: false, reason: 'CURRENCY_MISMATCH' }
    if (currency === null) currency = rowCurrency
    if (currency !== rowCurrency) return { ok: false, reason: 'CURRENCY_MISMATCH' }
    if (!row.id || !row.receiptNo?.trim() || !row.paidAt || !Number.isFinite(row.paidAt.getTime())) {
      return { ok: false, reason: 'UNVERIFIED_PAYMENT' }
    }
    let rowCents: number
    try {
      rowCents = paymentAmountCents(row)
    } catch {
      return { ok: false, reason: 'UNVERIFIED_PAYMENT' }
    }
    if (!validCents(rowCents)) return { ok: false, reason: 'UNVERIFIED_PAYMENT' }
    cents += rowCents
    paidRows.push({ id: row.id, amountCents: rowCents, currency: rowCurrency })
  }
  if (!validCents(cents)) return { ok: false, reason: 'UNVERIFIED_PAYMENT' }
  return { ok: true, cents, currency: currency ?? 'USD', paidRows }
}

// Refund due when a member leaves a cohort. A started cohort refunds
// nothing. Before the start, the paid tuition refunds in full. The $30
// seat reservation fee is a separate APPLICATION_FEE invoice, already
// excluded from paid tuition by verifiedPaidTuitionCents, so it is NOT
// deducted again here — deducting it from the tuition would double-count
// it (a $500 tuition would wrongly refund $470 instead of $500).
export function refundDueCents(input: { cohortStarted: boolean; paidTuitionCents: number }): number {
  if (input.cohortStarted) return 0
  return Math.max(0, input.paidTuitionCents)
}

// The refund is paid within 30 days of the refund request.
export function refundDueBy(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + REFUND_WINDOW_DAYS * DAY_MS)
}

// Active payment arrangement ("دافع"): a settled tuition arrangement — paid
// in full, an approved installment whose agreed initial amount is covered,
// or a full grant. Reuses waitingFinanceReady for the paid/installment
// branches and adds the explicit full-grant branches.
export function hasActivePaymentArrangement(input: {
  payments: readonly CohortFinancePaymentRow[]
  availablePayments?: readonly CohortFinancePaymentRow[]
  price: number
  appeal: CohortInstallmentAppealRef
  scholarshipFull?: boolean
}): boolean {
  if (input.scholarshipFull === true) return true
  const available = input.availablePayments ?? input.payments
  if (available.some(p => p.waiverType === 'FULL_SCHOLARSHIP' && p.waiverStatus === 'APPROVED')) return true
  const tuitionAndAdmissionPayments = available.filter(
    p => p.purpose !== 'COHORT_TRANSFER_FEE' && p.purpose !== 'COHORT_DEFERRAL_FEE',
  )
  return waitingFinanceReady(tuitionAndAdmissionPayments, inferTotalTuition([...input.payments], input.price), input.appeal)
}

export type TransferTarget = {
  activatedAt: Date | null
  status: string
  maximumStudents: number | null
  memberCount: number
}

export type TransferBlockReason =
  | 'TARGET_ALREADY_STARTED'
  | 'TARGET_CANCELLED'
  | 'TARGET_FULL'
  | 'NO_PAYMENT_ARRANGEMENT'

// Transfer gate, checked in this order: the target must not have opened,
// must not be cancelled, must still have seats, and the student must have
// an active payment arrangement.
export function canTransfer(input: { target: TransferTarget; hasArrangement: boolean }):
  | { ok: true }
  | { ok: false; reason: TransferBlockReason } {
  if (input.target.activatedAt) return { ok: false, reason: 'TARGET_ALREADY_STARTED' }
  if (input.target.status === 'CANCELLED') return { ok: false, reason: 'TARGET_CANCELLED' }
  if (input.target.maximumStudents !== null && input.target.memberCount >= input.target.maximumStudents) {
    return { ok: false, reason: 'TARGET_FULL' }
  }
  if (!input.hasArrangement) return { ok: false, reason: 'NO_PAYMENT_ARRANGEMENT' }
  return { ok: true }
}

// Deferral gate: only an active payment arrangement is required.
export function canDefer(input: { hasArrangement: boolean }):
  | { ok: true }
  | { ok: false; reason: 'NO_PAYMENT_ARRANGEMENT' } {
  return input.hasArrangement ? { ok: true } : { ok: false, reason: 'NO_PAYMENT_ARRANGEMENT' }
}

// ---- Database read (mirrors the cohort finance route) ---------------------
// Reads the financial evidence for one enrolled cohort member: the evidenced
// admission's payments, any direct enrollment payments, the latest open
// installment appeal, the full-scholarship flag, and the program price.
// Payments are deduplicated by id because the same invoice can be linked
// through both the admission and the enrollment. Returns the evidence even
// when empty — the pure rules above then decide (no arrangement, no refund).
export type CohortMemberFinance = {
  admissionId: string | null
  payments: CohortFinancePaymentRow[]
  availablePayments: CohortFinancePaymentRow[]
  hasPaidRefundClaims: boolean
  price: number
  appeal: CohortInstallmentAppealRef
  scholarshipFull: boolean
}

export async function readCohortMemberFinance(
  tx: Prisma.TransactionClient,
  input: { userId: string; programId: string; enrollmentId: string; allowReleasedWaiting?: boolean },
): Promise<CohortMemberFinance> {
  const { admission, enrollmentPayments } = await resolveEnrollmentTuitionOrigin(tx, input)
  const byId = new Map<string, CohortFinancePaymentRow>()
  for (const row of [...(admission?.payments ?? []), ...enrollmentPayments]) {
    const payment = row as unknown as CohortFinancePaymentRow
    if (payment.id && !byId.has(payment.id)) byId.set(payment.id, payment)
  }
  const appeal = admission
    ? await tx.tuitionInstallmentAppeal.findFirst({
        where: { admissionId: admission.id, status: { in: ['PENDING', 'APPROVED'] } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { status: true, approvedInitialAmount: true },
      })
    : null
  const payments = [...byId.values()]
  const refundedIds = await paidRefundClaimPaymentIds(tx, payments)
  return {
    admissionId: admission?.id ?? null,
    payments,
    availablePayments: projectWithoutPaidRefundClaims(payments, refundedIds),
    hasPaidRefundClaims: refundedIds.size > 0,
    price: admission?.programRef?.price ?? 0,
    appeal: appeal ? { status: appeal.status, approvedInitialAmount: appeal.approvedInitialAmount } : null,
    scholarshipFull: admission?.scholarshipFull === true,
  }
}

// Reads financial evidence directly from a pre-launch waiting student's
// AdmissionApplication without requiring an Enrollment row.
export async function readAdmissionFinance(
  tx: Prisma.TransactionClient,
  input: { admissionId: string; userId: string; programId: string; allowReleasedWaiting?: boolean; expectedEnrollmentId?: string },
): Promise<CohortMemberFinance | null> {
  const admission = await tx.admissionApplication.findFirst({
    where: { id: input.admissionId, userId: input.userId, programId: input.programId },
    select: LINKED_ADMISSION_PAYMENT_SELECT,
  })
  if (!admission) return null
  if (input.expectedEnrollmentId && admission.enrollment?.id !== input.expectedEnrollmentId) throw new CohortFinanceOriginError()
  if (admission.enrollment) {
    const enrollment = admission.enrollment
    const origins = await findEnrollmentFinanceActivationOrigins(tx, {
      userId: input.userId, programId: input.programId, enrollmentId: enrollment.id, admissionId: enrollment.admissionId,
      createdAt: enrollment.createdAt, academicStartedAt: enrollment.academicStartedAt, status: enrollment.status,
      studyMode: enrollment.studyMode, allowReleasedWaiting: input.allowReleasedWaiting,
    })
    if (origins.length !== 1 || origins[0].admissionId !== admission.id) throw new CohortFinanceOriginError()
  }
  let merged
  try { merged = mergeExplicitAdmissionPayments(admission) }
  catch (error) { if (error instanceof TuitionCollectionOriginConflict) throw new CohortFinanceOriginError(); throw error }
  const byId = new Map<string, CohortFinancePaymentRow>()
  for (const row of merged) {
    const payment = row as unknown as CohortFinancePaymentRow
    if (payment.id && !byId.has(payment.id)) byId.set(payment.id, payment)
  }
  const appeal = await tx.tuitionInstallmentAppeal.findFirst({
    where: { admissionId: admission.id, status: { in: ['PENDING', 'APPROVED'] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { status: true, approvedInitialAmount: true },
  })
  const payments = [...byId.values()]
  const refundedIds = await paidRefundClaimPaymentIds(tx, payments)
  return {
    admissionId: admission.id,
    payments,
    availablePayments: projectWithoutPaidRefundClaims(payments, refundedIds),
    hasPaidRefundClaims: refundedIds.size > 0,
    price: admission.programRef?.price ?? 0,
    appeal: appeal ? { status: appeal.status, approvedInitialAmount: appeal.approvedInitialAmount } : null,
    scholarshipFull: admission.scholarshipFull === true,
  }
}

// Ordinary active registrations keep the established academic gate.
// Only registrations affected by a positive payout need fresh financial proof.
export async function cohortPaidRefundBlockedEnrollments(tx: Prisma.TransactionClient, programId: string, enrollments: readonly { id: string; userId: string }[]): Promise<Set<string>> {
  if (!enrollments.length) return new Set()
  const paid = await tx.learningCohortRefundRequest.findMany({
    where: { programId, userId: { in: [...new Set(enrollments.map(row => row.userId))] }, status: 'PAID', dueCents: { gt: 0 } },
    select: { userId: true },
  })
  const affected = new Set(paid.map(row => row.userId))
  const blocked = new Set<string>()
  for (const enrollment of enrollments) {
    if (!affected.has(enrollment.userId) || blocked.has(enrollment.id)) continue
    try {
      const finance = await readCohortMemberFinance(tx, { userId: enrollment.userId, programId, enrollmentId: enrollment.id })
      if (!hasActivePaymentArrangement(finance)) blocked.add(enrollment.id)
    } catch (error) {
      if (!(error instanceof CohortFinanceOriginError)) throw error
      blocked.add(enrollment.id)
    }
  }
  return blocked
}

type CohortEligibilityEnrollment = Parameters<typeof eligibleCohortRegistration>[0] & { id: string; userId: string }

// Keep scheduling decisions and read-only counts on the same operational and
// financial guards. A roster link may remain in history without being eligible.
export async function eligibleCohortEnrollmentIds(
  tx: Prisma.TransactionClient, programId: string, enrollments: readonly CohortEligibilityEnrollment[], now: Date,
) {
  const active = enrollments.filter(row => eligibleCohortRegistration(row, programId, now))
  if (!active.length) return new Set<string>()
  const blocked = await cohortRefundBlockedUsers(tx, programId, active.map(row => row.userId))
  const paidBlocked = await cohortPaidRefundBlockedEnrollments(tx, programId, active)
  return new Set(active.filter(row => !blocked.has(row.userId) && !paidBlocked.has(row.id)).map(row => row.id))
}

// The old deferral route wrote its specific audit entry and fee invoice in the
// same transaction. The invoice alone is not proof of a completed change.
// Cohort-to-cohort transfers stay in the same program and do not consume this right.
export class CohortChangeHistoryError extends Error {}

async function priorIndividualDeferral(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const [enrollments, admissions, fees] = await Promise.all([
    tx.enrollment.findMany({ where: { userId }, select: { id: true } }),
    tx.admissionApplication.findMany({ where: { userId }, select: { id: true } }),
    tx.payment.findMany({ where: { userId, purpose: 'COHORT_DEFERRAL_FEE' }, select: { id: true } }),
  ])
  const ownerKeys = {
    enrollmentId: new Set(enrollments.map(row => row.id)),
    admissionId: new Set(admissions.map(row => row.id)),
    feePaymentId: new Set(fees.map(row => row.id)),
  }
  // Narrow the SQL search first, then parse the legacy JSON and check exact
  // property values. A reason mentioning a student's ID is not ownership.
  const needles = Object.entries(ownerKeys).flatMap(([key, ids]) =>
    Array.from(ids, id => JSON.stringify({ [key]: id }).slice(1, -1)))
  for (let i = 0; i < needles.length; i += 50) {
    const rows = await tx.auditLog.findMany({ where: {
      action: 'LEARNING_COHORT_MEMBER_DEFERRED', entity: 'LearningCohort',
      OR: needles.slice(i, i + 50).map(needle => ({ details: { contains: needle } })),
    }, select: { details: true } })
    for (const row of rows) {
      let parsed: unknown
      try { parsed = JSON.parse(row.details ?? '') } catch { throw new CohortChangeHistoryError() }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const event = parsed as Record<string, unknown>
      const matches = (key: keyof typeof ownerKeys) => typeof event[key] === 'string' && ownerKeys[key].has(event[key] as string)
      if (!matches('enrollmentId') && !matches('admissionId') && !matches('feePaymentId')) continue
      // Require the student's specific origin AND matching fee (unless the
      // event explicitly records a free change). Conflicting evidence must
      // not transfer one person's fee history to another.
      const origins = (['enrollmentId', 'admissionId'] as const).filter(key => event[key] != null)
      const free = event.feeCents === 0 && event.feePaymentId === null && event.feeInvoiceNo === null
      if (origins.length !== 1 || !matches(origins[0]) || (event.userId != null && event.userId !== userId) ||
          (!free && (event.feeCents !== COHORT_DEFERRAL_FEE_CENTS || !matches('feePaymentId')))) throw new CohortChangeHistoryError()
      return true
    }
  }
  if (fees.length) throw new CohortChangeHistoryError()
  return false
}

// Call only in the same transaction as the authorized, successful change.
// A unique primary key is shared across all programs/admissions of this user.
// Concurrent first changes cannot both commit as free: a conflicting request
// rolls back (409), and re-evaluates history on a fresh transaction on retry.
export async function reserveFirstIndividualChange(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  if (await tx.learningIndividualChangeUsage.findUnique({ where: { userId }, select: { userId: true } })) return false
  const prior = await priorIndividualDeferral(tx, userId)
  await tx.learningIndividualChangeUsage.create({ data: {
    userId, basis: prior ? 'PRIOR_COMPLETED_DEFERRAL' : 'FIRST_INDIVIDUAL_DEFERRAL',
  } })
  return !prior
}

export type CohortFeePurpose = 'COHORT_TRANSFER_FEE' | 'COHORT_DEFERRAL_FEE'

// Issues a real UNPAID $30 fee invoice in Payment for a cohort transfer or
// deferral so the fee appears in both Admin and Student billing screens.
// Populates payerName + normalized payerEmail (required by studentPaymentOwnershipWhere)
// and leaves admissionId null so it never interferes with AdmissionApplication
// settlement checks or tuition refund calculations.
export async function issueCohortFeeInvoice(
  tx: Prisma.TransactionClient,
  input: {
    userId: string
    enrollmentId?: string | null
    purpose: CohortFeePurpose
    description: string
    amountCents?: number
  },
): Promise<{ id: string; invoiceNo: string; amountCents: number; currency: string }> {
  const amountCents = input.amountCents ?? (input.purpose === 'COHORT_TRANSFER_FEE' ? COHORT_TRANSFER_FEE_CENTS : COHORT_DEFERRAL_FEE_CENTS)
  const [invoiceNo, payer] = await Promise.all([
    nextInvoiceNo(tx),
    tx.user.findUnique({ where: { id: input.userId }, select: { name: true, email: true } }),
  ])
  const created = await tx.payment.create({
    data: {
      userId: input.userId,
      enrollmentId: input.enrollmentId ?? null,
      invoiceNo,
      purpose: input.purpose,
      description: input.description,
      amount: amountCents / 100,
      amountCents,
      currency: 'USD',
      status: 'UNPAID',
      payerName: payer?.name ?? null,
      payerEmail: payer?.email ? payer.email.trim().toLowerCase() : null,
    },
    select: { id: true, invoiceNo: true },
  })
  return { id: created.id, invoiceNo: created.invoiceNo, amountCents, currency: 'USD' }
}
