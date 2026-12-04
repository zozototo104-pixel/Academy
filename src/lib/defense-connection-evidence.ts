import type { Prisma } from '@prisma/client'

export const DEFENSE_HEARTBEAT_WINDOW_MS = 15_000
type Evidence = { sessionId: string; peerId: string; userId: string | null; guestInviteId: string | null; role: string; nameSnapshot: string; committeeRevision: number }

// Call under the thesis lock. Consecutive observations extend a span; a gap
// starts a new span. Never count the unobserved interval as attendance.
export async function observeDefenseConnection(tx: Prisma.TransactionClient, evidence: Evidence, now: Date) {
  const prior = await tx.defenseConnectionSpan.findFirst({
    where: { sessionId: evidence.sessionId, peerId: evidence.peerId, endedAt: null },
    orderBy: [{ joinedAt: 'desc' }, { id: 'desc' }],
  })
  if (prior) {
    const gap = now.getTime() - prior.lastSeenAt.getTime() > DEFENSE_HEARTBEAT_WINDOW_MS
    const changed = prior.userId !== evidence.userId || prior.guestInviteId !== evidence.guestInviteId ||
      prior.role !== evidence.role || prior.committeeRevision !== evidence.committeeRevision
    if (!gap && !changed) {
      return tx.defenseConnectionSpan.update({ where: { id: prior.id }, data: { lastSeenAt: now } })
    }
    await tx.defenseConnectionSpan.update({ where: { id: prior.id }, data: {
      endedAt: prior.lastSeenAt, closeReason: changed ? 'IDENTITY_REVISION' : 'HEARTBEAT_GAP',
    } })
  }
  return tx.defenseConnectionSpan.create({ data: { ...evidence, joinedAt: now, lastSeenAt: now } })
}

// Sealing preserves the last observed heartbeat, even if the server was
// unavailable. There is no synthetic attendance at the time of closure.
export function closeDefenseConnections(tx: Prisma.TransactionClient, sessionId: string, reason: string,
  filter: { peerId?: string; userId?: string; guestInviteId?: string } = {}) {
  const peerId = filter.peerId ?? null, userId = filter.userId ?? null, guestInviteId = filter.guestInviteId ?? null
  return tx.$executeRaw`UPDATE "DefenseConnectionSpan"
    SET "endedAt" = "lastSeenAt", "closeReason" = ${reason}
    WHERE "sessionId" = ${sessionId} AND "endedAt" IS NULL
      AND (${peerId}::text IS NULL OR "peerId" = ${peerId})
      AND (${userId}::text IS NULL OR "userId" = ${userId})
      AND (${guestInviteId}::text IS NULL OR "guestInviteId" = ${guestInviteId})`
}

export function sealStaleDefenseConnections(tx: Prisma.TransactionClient, sessionId: string, now: Date) {
  const cutoff = new Date(now.getTime() - DEFENSE_HEARTBEAT_WINDOW_MS)
  return tx.$executeRaw`UPDATE "DefenseConnectionSpan"
    SET "endedAt" = "lastSeenAt", "closeReason" = 'HEARTBEAT_GAP'
    WHERE "sessionId" = ${sessionId} AND "endedAt" IS NULL
      AND "lastSeenAt" < (${cutoff}::timestamptz AT TIME ZONE 'UTC')`
}
