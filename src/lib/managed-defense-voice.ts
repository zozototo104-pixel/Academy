import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { lockedResearch } from '@/lib/thesis-supervision'
import { currentDefenseSession } from '@/lib/defense-sessions'
import { DEFENSE_HEARTBEAT_WINDOW_MS } from '@/lib/defense-connection-evidence'
import { buildThesisDefenseContextFromParts } from '@/lib/thesis-context'
import { archiveHash } from '@/lib/defense-archive'

export type ManagedDefenseVoiceScope = { sessionId: string; peerId: string; committeeRevision: number; lifecycleRevision: number }
export function parseManagedDefenseVoiceScope(value: unknown): ManagedDefenseVoiceScope | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (typeof v.sessionId !== 'string' || !v.sessionId || v.sessionId.length > 120 ||
      typeof v.peerId !== 'string' || !v.peerId || v.peerId.length > 160 ||
      typeof v.committeeRevision !== 'number' || !Number.isSafeInteger(v.committeeRevision) || v.committeeRevision < 1 ||
      typeof v.lifecycleRevision !== 'number' || !Number.isSafeInteger(v.lifecycleRevision) || v.lifecycleRevision < 1) return null
  return { sessionId: v.sessionId, peerId: v.peerId, committeeRevision: v.committeeRevision, lifecycleRevision: v.lifecycleRevision }
}
export function isManagedDefenseVoiceChair(session: { chairUserId: string | null; members: { userId: string }[]; state: string; mode: string },
  actor: { id: string; role: string } | null) {
  return !!actor && ['ADMIN','SUPERVISOR'].includes(actor.role) && session.chairUserId === actor.id &&
    session.members.some(m => m.userId === actor.id) && session.mode === 'ACADEMY' && session.state === 'IN_PROGRESS'
}
export async function loadManagedDefenseVoiceContext(actor: { id: string; role: string }, thesisId: string, scope: ManagedDefenseVoiceScope,
  client: Pick<typeof db, '$transaction'> = db) {
  if (!['ADMIN','SUPERVISOR'].includes(actor.role) || !thesisId || thesisId.length > 120) return null
  return client.$transaction(async (tx: Prisma.TransactionClient) => {
    const anchor = await tx.defenseSession.findUnique({ where: { id: scope.sessionId }, select: { thesisId: true } })
    if (anchor?.thesisId !== thesisId) return null
    const thesis = await lockedResearch(tx, thesisId)
    const session = await tx.defenseSession.findFirst({ where: { thesisId }, orderBy: { attempt: 'desc' },
      include: { members: { select: { userId: true } } } })
    if (!session || session.id !== scope.sessionId || !session.configuredAt || !session.startedAt ||
        !isManagedDefenseVoiceChair(session, actor) || session.committeeRevision !== scope.committeeRevision ||
        session.lifecycleRevision !== scope.lifecycleRevision || !currentDefenseSession(session, thesis) ||
        thesis.admission?.userId !== thesis.userId || thesis.admission?.status !== 'SCHEDULED' ||
        thesis.defenseStatus !== 'IN_PROGRESS' || thesis.extractionStatus !== 'READY' || thesis.supervisorReadyVersion !== thesis.fileVersion ||
        session.title !== thesis.title || session.mode !== thesis.defenseMode || session.meetingUrl !== thesis.defenseMeetingUrl ||
        session.location !== thesis.defenseLocation) return null
    const [account, peer] = await Promise.all([
      tx.user.findFirst({ where: { id: actor.id, status: 'ACTIVE', role: actor.role }, select: { id: true } }),
      tx.defenseParticipant.findFirst({ where: { thesisId, sessionId: session.id, peerId: scope.peerId, userId: actor.id,
        guestInviteId: null, lastSeenAt: { gte: new Date(Date.now() - DEFENSE_HEARTBEAT_WINDOW_MS) } }, select: { peerId: true } }),
    ])
    if (!account || !peer) return null
    const chunks = await tx.thesisChunk.findMany({ where: { thesisId, status: { not: 'FAILED' } }, orderBy: { index: 'asc' },
      select: { index: true, text: true, summary: true, pageStart: true, pageEnd: true } })
    if (!thesis.digest && !chunks.length) return null
    const context = buildThesisDefenseContextFromParts({ thesisTitle: thesis.title, digest: thesis.digest, chunks, maxChars: 14000 })
    return { context, revision: archiveHash([scope, thesisId, session.fileVersion, session.planVersion, session.reportGeneration, context]) }
  })
}
