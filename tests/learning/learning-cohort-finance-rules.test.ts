import { expect, test } from 'bun:test'
import {
  COHORT_DEFERRAL_FEE_CENTS,
  COHORT_TRANSFER_FEE_CENTS,
  REFUND_WINDOW_DAYS,
  SEAT_RESERVATION_FEE_CENTS,
  canDefer,
  canTransfer,
  hasActivePaymentArrangement,
  refundDueBy,
  refundDueCents,
  verifiedPaidTuitionCents,
  type CohortFinancePaymentRow,
} from '@/lib/learning-cohort-finance-rules'

const paidAt = new Date('2026-12-01T10:00:00Z')
const paidTuition = (cents: number, extra: Partial<CohortFinancePaymentRow> = {}): CohortFinancePaymentRow => ({
  id: 'pay-tuition', purpose: 'TUITION', status: 'PAID', amount: cents / 100, amountCents: cents,
  currency: 'USD', receiptNo: 'AACT-REC-2026-0001', paidAt, ...extra,
})
const paidInstallment = (cents: number): CohortFinancePaymentRow => ({
  id: 'pay-installment', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: cents / 100, amountCents: cents,
  currency: 'USD', receiptNo: 'AACT-REC-2026-0002', paidAt,
})
const settledAppFee: CohortFinancePaymentRow = {
  id: 'pay-fee', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30, amountCents: 3000,
  currency: 'USD', receiptNo: 'AACT-REC-2026-0003', paidAt,
}

test('financial rule constants are $30 fees and a 30-day refund window', () => {
  expect(SEAT_RESERVATION_FEE_CENTS).toBe(3000)
  expect(COHORT_TRANSFER_FEE_CENTS).toBe(3000)
  expect(COHORT_DEFERRAL_FEE_CENTS).toBe(3000)
  expect(REFUND_WINDOW_DAYS).toBe(30)
})

test('refund is zero once the cohort has started, otherwise the full paid tuition', () => {
  expect(refundDueCents({ cohortStarted: true, paidTuitionCents: 50000 })).toBe(0)
  expect(refundDueCents({ cohortStarted: false, paidTuitionCents: 50000 })).toBe(50000)
  expect(refundDueCents({ cohortStarted: false, paidTuitionCents: 3000 })).toBe(3000)
  expect(refundDueCents({ cohortStarted: false, paidTuitionCents: 2000 })).toBe(2000)
  expect(refundDueCents({ cohortStarted: false, paidTuitionCents: 0 })).toBe(0)
})

test('refund is due within 30 days of the request', () => {
  const requestedAt = new Date('2026-12-07T12:00:00Z')
  expect(refundDueBy(requestedAt)).toEqual(new Date('2027-01-06T12:00:00Z'))
})

test('verified paid tuition counts only verified cash tuition', () => {
  expect(verifiedPaidTuitionCents([paidTuition(50000), paidInstallment(10000)])).toEqual({
    ok: true,
    cents: 60000,
    currency: 'USD',
    paidRows: [
      { id: 'pay-tuition', amountCents: 50000, currency: 'USD' },
      { id: 'pay-installment', amountCents: 10000, currency: 'USD' },
    ],
  })
  expect(verifiedPaidTuitionCents([
    paidTuition(50000),
    { ...paidTuition(20000, { id: 'pay-unpaid', status: 'UNPAID' }) },
    { ...paidTuition(30000, { id: 'pay-waived', status: 'WAIVED', waiverType: 'FULL_SCHOLARSHIP', waiverStatus: 'APPROVED' }) },
    { ...paidTuition(3000, { id: 'pay-transfer', purpose: 'COHORT_TRANSFER_FEE' }) },
    { ...paidTuition(3000, { id: 'pay-defer', purpose: 'COHORT_DEFERRAL_FEE' }) },
    settledAppFee,
  ])).toEqual({
    ok: true,
    cents: 50000,
    currency: 'USD',
    paidRows: [{ id: 'pay-tuition', amountCents: 50000, currency: 'USD' }],
  })
  expect(verifiedPaidTuitionCents([])).toEqual({ ok: true, cents: 0, currency: 'USD', paidRows: [] })
  expect(verifiedPaidTuitionCents([paidTuition(50000, { receiptNo: null })])).toEqual({
    ok: false, reason: 'UNVERIFIED_PAYMENT',
  })
  expect(verifiedPaidTuitionCents([paidTuition(50000, { paidAt: null })])).toEqual({
    ok: false, reason: 'UNVERIFIED_PAYMENT',
  })
  expect(verifiedPaidTuitionCents([
    paidTuition(50000),
    paidTuition(10000, { id: 'pay-eur', currency: 'EUR' }),
  ])).toEqual({ ok: false, reason: 'CURRENCY_MISMATCH' })
})

test('active payment arrangement: paid in full, approved installment, or grant — never unpaid', () => {
  const price = 500
  // Paid in full: settled application fee + tuition covered.
  expect(hasActivePaymentArrangement({
    payments: [settledAppFee, paidTuition(50000)], price, appeal: null,
  })).toBe(true)
  // Approved installment whose agreed initial amount is covered.
  expect(hasActivePaymentArrangement({
    payments: [settledAppFee, paidInstallment(10000)], price,
    appeal: { status: 'APPROVED', approvedInitialAmount: 100 },
  })).toBe(true)
  // Approved installment but the agreed initial amount is not covered.
  expect(hasActivePaymentArrangement({
    payments: [settledAppFee, paidInstallment(5000)], price,
    appeal: { status: 'APPROVED', approvedInitialAmount: 100 },
  })).toBe(false)
  // Pending installment appeal is not an arrangement.
  expect(hasActivePaymentArrangement({
    payments: [settledAppFee, paidInstallment(10000)], price,
    appeal: { status: 'PENDING', approvedInitialAmount: 100 },
  })).toBe(false)
  // A full grant counts as paid even with no cash payments.
  expect(hasActivePaymentArrangement({
    payments: [], price, appeal: null, scholarshipFull: true,
  })).toBe(true)
  expect(hasActivePaymentArrangement({
    payments: [{ ...paidTuition(50000, { status: 'WAIVED', waiverType: 'FULL_SCHOLARSHIP', waiverStatus: 'APPROVED' }) }],
    price, appeal: null,
  })).toBe(true)
  // Nothing paid and no arrangement.
  expect(hasActivePaymentArrangement({ payments: [], price, appeal: null })).toBe(false)
  expect(hasActivePaymentArrangement({
    payments: [{ ...paidTuition(50000, { status: 'UNPAID' }) }], price, appeal: null,
  })).toBe(false)
  // Unpaid $30 cohort transfer/deferral fee invoices must never invalidate an active tuition arrangement.
  expect(hasActivePaymentArrangement({
    payments: [
      settledAppFee,
      paidTuition(50000),
      { id: 'pay-xfer-unpaid', purpose: 'COHORT_TRANSFER_FEE', status: 'UNPAID', amount: 30, amountCents: 3000, currency: 'USD' },
      { id: 'pay-defer-unpaid', purpose: 'COHORT_DEFERRAL_FEE', status: 'UNPAID', amount: 30, amountCents: 3000, currency: 'USD' },
    ],
    price, appeal: null,
  })).toBe(true)
  // Unsettled application fee blocks the arrangement.
  expect(hasActivePaymentArrangement({
    payments: [{ ...settledAppFee, status: 'UNPAID' }, paidTuition(50000)], price, appeal: null,
  })).toBe(false)
})

test('transfer gate: target must not have opened, must not be cancelled or full, student must have paid', () => {
  const open = { activatedAt: null, status: 'COLLECTING', maximumStudents: 10, memberCount: 9 }
  expect(canTransfer({ target: open, hasArrangement: true })).toEqual({ ok: true })
  expect(canTransfer({ target: { ...open, activatedAt: new Date() }, hasArrangement: true })).toEqual({
    ok: false, reason: 'TARGET_ALREADY_STARTED',
  })
  expect(canTransfer({ target: { ...open, status: 'CANCELLED' }, hasArrangement: true })).toEqual({
    ok: false, reason: 'TARGET_CANCELLED',
  })
  expect(canTransfer({ target: { ...open, memberCount: 10 }, hasArrangement: true })).toEqual({
    ok: false, reason: 'TARGET_FULL',
  })
  expect(canTransfer({ target: open, hasArrangement: false })).toEqual({
    ok: false, reason: 'NO_PAYMENT_ARRANGEMENT',
  })
  // Unlimited seats never block on capacity.
  expect(canTransfer({ target: { ...open, maximumStudents: null, memberCount: 500 }, hasArrangement: true })).toEqual({ ok: true })
})

test('deferral gate: only an active payment arrangement is required', () => {
  expect(canDefer({ hasArrangement: true })).toEqual({ ok: true })
  expect(canDefer({ hasArrangement: false })).toEqual({ ok: false, reason: 'NO_PAYMENT_ARRANGEMENT' })
})
