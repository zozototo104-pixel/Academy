import { Prisma } from '@prisma/client'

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
const blockingRefundStatuses = ['REQUESTED', 'APPROVED']

export async function cohortRefundBlockedUsers(
  tx: RefundRequestClient,
  programId: string,
  userIds: string[],
): Promise<Set<string>> {
  if (!userIds.length) return new Set()
  const rows = await tx.learningCohortRefundRequest.findMany({
    where: { programId, userId: { in: [...new Set(userIds)] }, status: { in: blockingRefundStatuses } },
    select: { userId: true },
  })
  return new Set(rows.map(row => row.userId))
}

// Read-only presentation of the same blocking states, once per viewer.
export async function cohortRefundBlockedPrograms(
  tx: RefundRequestClient, userId: string,
): Promise<Set<string>> {
  const rows = await tx.learningCohortRefundRequest.findMany({
    where: { userId, status: { in: blockingRefundStatuses } },
    select: { programId: true }, distinct: ['programId'],
  })
  return new Set(rows.map(row => row.programId))
}

// A settlement needs BOTH facts from the same PostgreSQL statement. A
// payout committed between separate reads could otherwise hide the pending
// block without excluding its now-refunded receipt. Paid claims follow the
// payment ID regardless of request owner; the pending block remains exactly
// the applicant/program scope. This is a snapshot, not a write-time lock.
export async function readRefundActivationSnapshot(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  payments: readonly RefundablePaymentLike[],
  programId: string | null | undefined,
  userId: string | null | undefined,
): Promise<{ refundedIds: Set<string>; refundBlocked: boolean }> {
  const paymentIds = [...new Set(payments.flatMap(p => p.id ? [p.id] : []))]
  const paidScope = paymentIds.length
    ? Prisma.sql`c."paymentId" IN (${Prisma.join(paymentIds)})`
    : Prisma.sql`FALSE`
  const pendingScope = programId && userId
    ? Prisma.sql`r."programId" = ${programId} AND r."userId" = ${userId}`
    : Prisma.sql`FALSE`
  if (!paymentIds.length && (!programId || !userId)) return { refundedIds: new Set(), refundBlocked: false }
  const rows = await tx.$queryRaw<{ kind: 'PAID' | 'BLOCKED'; id: string }[]>(Prisma.sql`
    /* refund-activation-snapshot */
    SELECT 'PAID' AS kind, c."paymentId" AS id
    FROM "LearningCohortRefundPaymentClaim" c
    JOIN "LearningCohortRefundRequest" r ON r.id = c."refundRequestId"
    WHERE r.status = 'PAID' AND (${paidScope})
    UNION ALL
    SELECT 'BLOCKED' AS kind, r."userId" AS id
    FROM "LearningCohortRefundRequest" r
    WHERE r.status IN ('REQUESTED', 'APPROVED') AND (${pendingScope})
  `)
  return {
    refundedIds: new Set(rows.filter(row => row.kind === 'PAID').map(row => row.id)),
    refundBlocked: rows.some(row => row.kind === 'BLOCKED'),
  }
}

const refundActivationKey = (programId: string, userId: string) => 'refund-activation:v1:' + JSON.stringify([programId, userId])

// Blocking scope acquisition is only safe with Read Committed. A Serializable
// transaction would retain a snapshot taken before waiting.
export async function lockRefundActivationScope(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  programId: string,
  userId: string,
): Promise<void> {
  const key = refundActivationKey(programId, userId)
  await tx.$queryRaw`SELECT 1 AS acquired FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`
}

// A Serializable creator cannot wait on the scope lock. Fail immediately on
// contention; the caller must also lock existing enrollment rows, including
// PENDING_PAYMENT, to detect a direct activation committed after its snapshot.
// This does not serialize unparticipating writers or newly inserted rows.
export async function tryRefundActivationScope(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  programId: string,
  userId: string,
): Promise<boolean> {
  const key = refundActivationKey(programId, userId)
  const rows = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}::text, 0)) AS acquired`
  return rows.length === 1 && rows[0].acquired === true
}

// PAID writers take the program/user lock first, then this independent
// global reference lock. Trim only (the existing reference is case-sensitive).
export async function lockRefundPayoutReference(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  reference: string,
): Promise<void> {
  const key = 'refund-payout-reference:v1:' + reference.trim()
  await tx.$queryRaw`SELECT 1 AS acquired FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`
}

// The administrator's session may have been authorized before a long wait.
// Recheck and hold the actual authority row until the documentary write commits.
export async function refundSettlementAdminStillAuthorized(
  tx: Pick<Prisma.TransactionClient, '$queryRaw' | 'user'>,
  userId: string,
): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR SHARE NOWAIT`
  const actor = await tx.user.findUnique({ where: { id: userId }, select: { role: true, status: true } })
  return actor?.role === 'ADMIN' && actor.status === 'ACTIVE'
}

type RefundPayoutEvidence = { id: string; cohortId: string | null; programId: string; status: string; dueCents: number; currency: string }

export function readScopedLegacyPayout(details: string | null, refund: RefundPayoutEvidence): { reference: string; amountsMatch: boolean } | null {
  if (!details || refund.status !== 'PAID') return null
  try {
    const event = JSON.parse(details) as Record<string, unknown> | null
    if (!event || event.cohortId !== refund.cohortId || event.programId !== refund.programId ||
        event.previousStatus !== 'APPROVED' || event.nextStatus !== 'PAID') return null
    const reference = typeof event.payoutReference === 'string' ? event.payoutReference.trim() : ''
    return reference.length && reference.length <= 160
      ? { reference, amountsMatch: event.paidCents === refund.dueCents && event.dueCents === refund.dueCents && event.currency === refund.currency }
      : null
  } catch { return null }
}

export function readLegacyPayoutEvidence(details: string | null, refund: RefundPayoutEvidence): string | null {
  const evidence = readScopedLegacyPayout(details, refund)
  return evidence?.amountsMatch ? evidence.reference : null
}

type RefundPayoutClient = Pick<Prisma.TransactionClient, 'learningCohortRefundRequest' | 'auditLog'>

export async function refundPayoutReferenceConflict(
  tx: RefundPayoutClient,
  reference: string,
  refundId: string,
): Promise<'USED' | 'RECONCILE' | null> {
  // Both settlement routes claim the same unique database column in the same transaction.
  const owner = await tx.learningCohortRefundRequest.findUnique({ where: { payoutReference: reference }, select: { id: true } })
  if (owner) return 'USED'
  // The contains filter narrows candidates; only an exact trimmed field value
  // linked to a real, already-PAID refund can block the operation. Evidence
  // that disagrees about amount/currency requires reconciliation.
  const logs = await tx.auditLog.findMany({
    where: { entity: 'LearningCohortRefundRequest', action: 'LEARNING_COHORT_REFUND_PAID',
      entityId: { not: refundId }, details: { contains: JSON.stringify(reference).slice(1, -1) } },
    select: { entityId: true, details: true },
  })
  const ids = [...new Set(logs.flatMap(log => log.entityId ? [log.entityId] : []))]
  if (!ids.length) return null
  const refunds = await tx.learningCohortRefundRequest.findMany({
    where: { id: { in: ids }, status: 'PAID', payoutReference: null },
    select: { id: true, cohortId: true, programId: true, status: true, dueCents: true, currency: true },
  })
  const scoped = new Map(refunds.map(refund => [refund.id, refund]))
  let duplicate = false
  for (const log of logs) {
    const refund = log.entityId && scoped.get(log.entityId)
    const evidence = refund ? readScopedLegacyPayout(log.details, refund) : null
    if (evidence?.reference !== reference) continue
    if (!evidence.amountsMatch) return 'RECONCILE'
    duplicate = true
  }
  return duplicate ? 'USED' : null
}
