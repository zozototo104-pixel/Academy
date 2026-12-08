import type { Prisma } from '@prisma/client'

type RefundClaimClient = Pick<Prisma.TransactionClient, 'learningCohortRefundPaymentClaim'>
type RefundRequestClient = Pick<Prisma.TransactionClient, 'learningCohortRefundRequest'>

type RefundablePaymentLike = {
  id?: string
}

export async function paidRefundClaimPaymentIds(
  tx: RefundClaimClient,
  payments: readonly { id?: string }[],
): Promise<Set<string>> {
  const ids = payments.flatMap(row => (row.id ? [row.id] : []))
  if (!ids.length) return new Set()
  const claims = await tx.learningCohortRefundPaymentClaim.findMany({
    where: { paymentId: { in: ids }, refundRequest: { status: 'PAID' } },
    select: { paymentId: true },
  })
  return new Set(claims.map(row => row.paymentId))
}

// Pure projection over a pre-fetched set of PAID-refunded payment IDs.
// Owner final policy (Section 13): once a refund claim is actually disbursed (PAID),
// the entire claimed Payment row (refunded cash AND any partial waiver attached to that
// receipt) is excluded from net coverage so remaining coverage drops to 0. Pending
// (REQUESTED/APPROVED) or REJECTED requests do NOT exclude the receipt, historical
// Payment rows are never mutated, and independent un-claimed grants remain intact.
export function projectWithoutPaidRefundClaims<T extends RefundablePaymentLike>(
  payments: readonly T[],
  refundedIds: ReadonlySet<string>,
): T[] {
  if (!refundedIds.size) return [...payments]
  return payments.filter(row => !row.id || !refundedIds.has(row.id))
}

// Refund claims remain linked to the original receipt after actual payout.
// Never change a historical Payment from PAID or count refunded receipts as spendable again.
// Fail closed: any database read error propagates instead of granting eligibility.
export async function withoutPaidRefundClaims<T extends RefundablePaymentLike>(
  tx: RefundClaimClient,
  payments: readonly T[],
): Promise<T[]> {
  const refunded = await paidRefundClaimPaymentIds(tx, payments)
  return projectWithoutPaidRefundClaims(payments, refunded)
}

// A pending settlement must not reuse the same program's reserved seat or trigger activation.
// Keep payment receipts unchanged: a refund request is not a payment reversal.
// Fail closed: any database read error propagates instead of clearing the guard.
export async function cohortRefundBlockedUsers(
  tx: RefundRequestClient,
  programId: string,
  userIds: string[],
): Promise<Set<string>> {
  if (!userIds.length) return new Set()
  const rows = await tx.learningCohortRefundRequest.findMany({
    where: { programId, userId: { in: [...new Set(userIds)] }, status: { in: ['REQUESTED', 'APPROVED'] } },
    select: { userId: true },
  })
  return new Set(rows.map(row => row.userId))
}
