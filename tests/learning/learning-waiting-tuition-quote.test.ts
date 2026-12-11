import { expect, test } from 'bun:test'
import { quoteWaitingTuition } from '@/lib/learning-waiting-tuition-quote'

const paidAt = new Date('2026-12-06T12:00:00Z')
const paid = { id: 'tuition', purpose: 'TUITION', status: 'PAID', currency: 'USD', amount: 100, amountCents: 7000,
  receiptNo: 'QA-receipt', paidAt, originalAmountCents: 10000, waivedAmountCents: 3000 }
const fee = { ...paid, id: 'application', purpose: 'APPLICATION_FEE', amountCents: 2000 }
const unpaid = { ...paid, id: 'installment', purpose: 'TUITION_INSTALLMENT', status: 'UNPAID', amountCents: 3000 }
const scholarship = { ...paid, id: 'scholarship', status: 'WAIVED', waivedAmountCents: 10000, amountCents: 0 }
const input = { waitingRegistration: { activatedAt: null }, hasEnrollment: false,
  payments: [paid, fee, unpaid, scholarship], previouslyAppliedCents: 0, currency: 'USD' }
const other = (tuitionCents: number) => ({ kind: 'OTHER_PROGRAM' as const, tuitionCents, currency: 'USD' })

test('a cheaper program refunds only the difference in paid tuition, excluding waivers and application fees', () => {
  expect(quoteWaitingTuition({ ...input, destination: other(6000) })).toMatchObject({
    availablePaidTuitionCents: 7000, appliedCents: 6000, refundCents: 1000, additionalDueCents: 0,
  })
  expect(quoteWaitingTuition({ ...input, payments: [scholarship, fee], destination: { kind: 'REFUND' } })).toMatchObject({ refundCents: 0 })
})

test('a more expensive transfer shows the cost difference and same-program transfer never reprices', () => {
  expect(quoteWaitingTuition({ ...input, destination: other(10000) })).toMatchObject({ refundCents: 0, additionalDueCents: 3000 })
  expect(quoteWaitingTuition({ ...input, destination: { kind: 'SAME_PROGRAM' } })).toMatchObject({
    appliedCents: 7000, refundCents: 0, additionalDueCents: null,
  })
})

test('refund preparation deducts earlier allocations and deduplicates receipts', () => {
  expect(quoteWaitingTuition({ ...input, payments: [paid, paid, fee], previouslyAppliedCents: 2000, destination: { kind: 'REFUND' } })).toMatchObject({ refundCents: 5000 })
  expect(quoteWaitingTuition({ ...input, previouslyAppliedCents: null, destination: { kind: 'REFUND' } })).toMatchObject({ reason: 'UNVERIFIED_BALANCE' })
  expect(quoteWaitingTuition({ ...input, previouslyAppliedCents: 7100, destination: { kind: 'REFUND' } })).toMatchObject({ reason: 'UNVERIFIED_BALANCE' })
})

test('never quotes an activated, already enrolled, or unverified reservation', () => {
  const destination = { kind: 'REFUND' as const }
  expect(quoteWaitingTuition({ ...input, destination, waitingRegistration: { activatedAt: paidAt } })).toMatchObject({ reason: 'STUDY_ALREADY_STARTED' })
  expect(quoteWaitingTuition({ ...input, destination, hasEnrollment: true })).toMatchObject({ reason: 'STUDY_ALREADY_STARTED' })
  expect(quoteWaitingTuition({ ...input, destination, waitingRegistration: null })).toMatchObject({ reason: 'WAITING_STATUS_UNKNOWN' })
  expect(quoteWaitingTuition({ ...input, destination, payments: [{ ...paid, receiptNo: null }] })).toMatchObject({ reason: 'UNVERIFIED_PAYMENT' })
  expect(quoteWaitingTuition({ ...input, destination, payments: [{ ...paid, currency: 'EUR' }] })).toMatchObject({ reason: 'CURRENCY_MISMATCH' })
})

test('invalid recorded cents block a quote while a legacy dollar-only receipt remains usable', () => {
  const destination = { kind: 'REFUND' as const }
  for (const amountCents of [-1, 7.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(quoteWaitingTuition({ ...input, destination, payments: [{ ...paid, amountCents }] }))
      .toEqual({ ok: false, reason: 'UNVERIFIED_PAYMENT' })
  }
  expect(quoteWaitingTuition({ ...input, destination, payments: [{ ...paid, amount: 7.25, amountCents: null }] }))
    .toMatchObject({ ok: true, refundCents: 725 })
})
