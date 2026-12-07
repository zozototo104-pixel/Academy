// Cohort financial rules — approved by Haris 2026-12-07.
//
// Refund: no refund once the cohort has started (activatedAt set). Before the
// start, the paid tuition is refunded minus the non-refundable $30 seat
// reservation fee, and the refund is paid within 30 days of the request.
// Transfer: only before the target cohort opens, only when it still has
// seats, and only for a student with an active payment arrangement; $30 fee.
// Deferral: only for a student with an active payment arrangement; $30 fee.
//
// "دافع" (active payment arrangement) means the student paid the agreed
// amount to open the program. It does NOT mean paid in full: an active
// installment plan and a full grant both count. The check reuses the
// existing waiting-registration eligibility (waitingFinanceReady) plus the
// explicit full-grant cases, so the definition cannot drift from the
// finance gate the platform already enforces at launch.
import type { Prisma } from '@prisma/client'
import { paymentAmountCents } from './money'
import { waitingFinanceReady } from './learning-waiting-registration'
import { TUITION_PAYMENT_SELECT } from './tuition-installments'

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
export function verifiedPaidTuitionCents(
  payments: readonly CohortFinancePaymentRow[],
): { ok: true; cents: number; currency: string } | { ok: false; reason: 'UNVERIFIED_PAYMENT' | 'CURRENCY_MISMATCH' } {
  let cents = 0
  let currency: string | null = null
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
  }
  if (!validCents(cents)) return { ok: false, reason: 'UNVERIFIED_PAYMENT' }
  return { ok: true, cents, currency: currency ?? 'USD' }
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
  price: number
  appeal: CohortInstallmentAppealRef
  scholarshipFull?: boolean
}): boolean {
  if (input.scholarshipFull === true) return true
  if (input.payments.some(p => p.waiverType === 'FULL_SCHOLARSHIP' && p.waiverStatus === 'APPROVED')) return true
  return waitingFinanceReady([...input.payments], input.price, input.appeal)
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
// Reads the financial evidence for one enrolled cohort member: the latest
// admission's payments, any direct enrollment payments, the latest open
// installment appeal, the full-scholarship flag, and the program price.
// Payments are deduplicated by id because the same invoice can be linked
// through both the admission and the enrollment. Returns the evidence even
// when empty — the pure rules above then decide (no arrangement, no refund).
const financePaymentSelect = {
  ...TUITION_PAYMENT_SELECT,
  currency: true,
  receiptNo: true,
  paidAt: true,
} as const

export type CohortMemberFinance = {
  payments: CohortFinancePaymentRow[]
  price: number
  appeal: CohortInstallmentAppealRef
  scholarshipFull: boolean
}

export async function readCohortMemberFinance(
  tx: Prisma.TransactionClient,
  input: { userId: string; programId: string; enrollmentId: string },
): Promise<CohortMemberFinance> {
  const admission = await tx.admissionApplication.findFirst({
    where: { userId: input.userId, programId: input.programId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      scholarshipFull: true,
      payments: { select: financePaymentSelect },
      programRef: { select: { price: true } },
    },
  })
  const enrollmentPayments = await tx.payment.findMany({
    where: { enrollmentId: input.enrollmentId },
    select: financePaymentSelect,
  })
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
  return {
    payments: [...byId.values()],
    price: admission?.programRef?.price ?? 0,
    appeal: appeal ? { status: appeal.status, approvedInitialAmount: appeal.approvedInitialAmount } : null,
    scholarshipFull: admission?.scholarshipFull === true,
  }
}
