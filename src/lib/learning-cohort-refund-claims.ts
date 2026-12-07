import type { Prisma } from '@prisma/client'

type RefundClaimClient = Pick<Prisma.TransactionClient, 'learningCohortRefundPaymentClaim'>
type RefundRequestClient = Pick<Prisma.TransactionClient, 'learningCohortRefundRequest'>

// Refund claims remain linked to the original receipt after actual payout.
// Never change a historical Payment from PAID or count it as spendable again.
// Fail closed: any database read error propagates instead of granting eligibility.
export async function withoutPaidRefundClaims<T extends { id?: string }>(
  tx: RefundClaimClient,
  payments: readonly T[],
): Promise<T[]> {
  const ids = payments.flatMap(row => (row.id ? [row.id] : []))
  if (!ids.length) return [...payments]
  const claims = await tx.learningCohortRefundPaymentClaim.findMany({
    where: { paymentId: { in: ids }, refundRequest: { status: 'PAID' } },
    select: { paymentId: true },
  })
  const refunded = new Set(claims.map(row => row.paymentId))
  return payments.filter(row => !row.id || !refunded.has(row.id))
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
