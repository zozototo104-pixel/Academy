import { paymentAmountCents } from './money'

type PaymentEvidence = {
  id: string
  purpose: string
  status: string
  currency: string
  amount?: number | null
  amountCents?: number | null
  receiptNo?: string | null
  paidAt?: Date | null
}
type Destination = { kind: 'REFUND' } | { kind: 'SAME_PROGRAM' } |
  { kind: 'OTHER_PROGRAM'; tuitionCents: number; currency: string }
type Input = {
  waitingRegistration: { activatedAt: Date | null } | null
  hasEnrollment: boolean
  payments: readonly PaymentEvidence[]
  // Required evidence, not assumed zero: prior refunds and allocations against
  // this admission, reconciled by the existing financial records.
  previouslyAppliedCents: number | null
  currency: string
  destination: Destination
}
type Blocker = 'WAITING_STATUS_UNKNOWN' | 'STUDY_ALREADY_STARTED' | 'UNVERIFIED_PAYMENT' |
  'UNVERIFIED_BALANCE' | 'CURRENCY_MISMATCH' | 'INVALID_TARGET_TUITION'

const validCents = (value: number | null): value is number => value !== null && Number.isSafeInteger(value) && value >= 0
const blocked = (reason: Blocker) => ({ ok: false as const, reason })

/** Cash-only quote preparation. This function neither approves nor executes a
 * transfer/refund. Its caller must verify record ownership and re-lock current
 * waiting and payment state before any future financial operation. */
export function quoteWaitingTuition(input: Input) {
  if (input.hasEnrollment || input.waitingRegistration?.activatedAt) return blocked('STUDY_ALREADY_STARTED')
  if (!input.waitingRegistration) return blocked('WAITING_STATUS_UNKNOWN')
  if (!validCents(input.previouslyAppliedCents)) return blocked('UNVERIFIED_BALANCE')
  if (!/^[A-Z]{3}$/.test(input.currency)) return blocked('CURRENCY_MISMATCH')
  const paidByInvoice = new Map<string, number>()

  for (const row of input.payments) {
    // PAID net amount is money received. Waiver credit, application fees,
    // pending installments and merely issued invoices are never cash.
    if (row.status !== 'PAID' || !['TUITION', 'TUITION_INSTALLMENT'].includes(row.purpose)) continue
    if (row.currency !== input.currency) return blocked('CURRENCY_MISMATCH')
    if (!row.id || !row.receiptNo?.trim() || !row.paidAt || !Number.isFinite(row.paidAt.getTime()) ||
        (row.amountCents == null && row.amount == null)) return blocked('UNVERIFIED_PAYMENT')
    // A missing cents field is normal on legacy invoices. A present but invalid
    // amount is conflicting evidence and cannot support a cash quote.
    if (row.amountCents != null && !validCents(row.amountCents)) return blocked('UNVERIFIED_PAYMENT')
    let cents: number
    try { cents = paymentAmountCents(row) } catch { return blocked('UNVERIFIED_PAYMENT') }
    if (!validCents(cents) || (paidByInvoice.has(row.id) && paidByInvoice.get(row.id) !== cents)) return blocked('UNVERIFIED_PAYMENT')
    paidByInvoice.set(row.id, cents)
  }
  const settled = [...paidByInvoice.values()].reduce((n, cents) => n + cents, 0)
  if (!validCents(settled) || input.previouslyAppliedCents > settled) return blocked('UNVERIFIED_BALANCE')
  const availablePaidTuitionCents = settled - input.previouslyAppliedCents
  const result = { ok: true as const, currency: input.currency, availablePaidTuitionCents }
  const target = input.destination
  if (target.kind === 'REFUND') {
    return { ...result, appliedCents: 0, refundCents: availablePaidTuitionCents, additionalDueCents: 0 }
  }
  if (target.kind === 'SAME_PROGRAM') {
    // The cohort changes, not the existing tuition contract or any unpaid
    // balance. Move the available tuition instead of repricing the program.
    return { ...result, appliedCents: availablePaidTuitionCents, refundCents: 0, additionalDueCents: null }
  }
  if (target.currency !== input.currency) return blocked('CURRENCY_MISMATCH')
  if (!validCents(target.tuitionCents)) return blocked('INVALID_TARGET_TUITION')
  return {
    ...result, appliedCents: Math.min(target.tuitionCents, availablePaidTuitionCents),
    refundCents: Math.max(0, availablePaidTuitionCents - target.tuitionCents),
    additionalDueCents: Math.max(0, target.tuitionCents - availablePaidTuitionCents),
  }
}
