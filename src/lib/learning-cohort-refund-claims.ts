import type { Prisma } from '@prisma/client'

type RefundClaimClient = Pick<Prisma.TransactionClient, 'learningCohortRefundPaymentClaim'>
type RefundRequestClient = Pick<Prisma.TransactionClient, 'learningCohortRefundRequest'>

type RefundablePaymentLike = {
  id?: string
  status?: string
  waiverType?: string | null
  waiverStatus?: string | null
  waivedAmount?: number | null
  waivedAmountCents?: number | null
}

function preservesApprovedTuitionWaiver(row: RefundablePaymentLike): boolean {
  if (row.waiverStatus !== 'APPROVED') return false
  if (row.waiverType !== 'PARTIAL_TUITION' && row.waiverType !== 'FULL_SCHOLARSHIP') return false
  const waivedCents = Number(row.waivedAmountCents || 0)
  const waived = Number(row.waivedAmount || 0)
  return waivedCents > 0 || waived > 0 || row.waiverType === 'FULL_SCHOLARSHIP'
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
// Cash-only refunded receipts are dropped completely. If the same Payment row also
// carries an independently APPROVED tuition waiver (e.g. $30 PARTIAL_TUITION + $70 cash
// paid then refunded), project `status: 'UNPAID'` in memory so ONLY the refunded cash
// is excluded while the approved waiver credit stays intact and cannot be re-refunded.
export function projectWithoutPaidRefundClaims<T extends RefundablePaymentLike>(
  payments: readonly T[],
  refundedIds: ReadonlySet<string>,
): T[] {
  if (!refundedIds.size) return [...payments]
  const out: T[] = []
  for (const row of payments) {
    if (!row.id || !refundedIds.has(row.id)) {
      out.push(row)
    } else if (preservesApprovedTuitionWaiver(row)) {
      out.push({ ...row, status: 'UNPAID' })
    }
  }
  return out
}

// Refund claims remain linked to the original receipt after actual payout.
// Never change a historical Payment from PAID or count refunded cash as spendable again.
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
