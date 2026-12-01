import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { currentDefenseSession } from '@/lib/defense-sessions'
import { lockedResearch, ResearchError } from '@/lib/thesis-supervision'

export const MAX_SESSION_RECORDING_BYTES = 20 * 1024 * 1024
export const archiveInclude = {
  members: { select: { userId: true } },
  thesis: { select: { id: true, admissionId: true, userId: true, admission: { select: { userId: true } } } },
} as const
export type ArchiveScope = Prisma.DefenseSessionGetPayload<{ include: typeof archiveInclude }>
export type ArchiveActor = { id: string; role: string; name: string | null }
export type ArchiveRequest = { sessionId: string; requestId: string; committeeRevision: number; lifecycleRevision: number }
export function archiveAllowed(session: ArchiveScope, actor: ArchiveActor) {
  return actor.role === 'ADMIN' || (actor.role === 'SUPERVISOR' && session.chairUserId === actor.id &&
    session.members.some(m => m.userId === actor.id) && !!session.admissionId &&
    session.admissionId === session.thesis.admissionId && session.thesis.admission?.userId === session.thesis.userId)
}
export function validArchiveRequest(input: ArchiveRequest) {
  return !!input.sessionId && input.sessionId.length <= 120 && /^[a-zA-Z0-9_-]{16,100}$/.test(input.requestId) &&
    Number.isSafeInteger(input.committeeRevision) && input.committeeRevision >= 0 &&
    Number.isSafeInteger(input.lifecycleRevision) && input.lifecycleRevision >= 0
}
export function archiveHash(value: unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
export async function readArchiveScope(tx: Prisma.TransactionClient, sessionId: string, actor: ArchiveActor) {
  const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, include: archiveInclude })
  if (!session || !archiveAllowed(session, actor)) throw new ResearchError('أرشيف الجلسة غير متاح', 404)
  return session
}
export async function lockArchiveScope(tx: Prisma.TransactionClient, input: ArchiveRequest, actor: ArchiveActor) {
  const anchor = await tx.defenseSession.findUnique({ where: { id: input.sessionId }, select: { thesisId: true } })
  if (!anchor) throw new ResearchError('أرشيف الجلسة غير متاح', 404)
  const thesis = await lockedResearch(tx, anchor.thesisId)
  const session = await readArchiveScope(tx, input.sessionId, actor)
  if (!session.admissionId || session.admissionId !== thesis.admissionId || thesis.admission?.userId !== thesis.userId) {
    throw new ResearchError('تحتاج المحاولة التاريخية إلى مراجعة نطاقها أولاً', 409)
  }
  return { session, thesis }
}
export function requireArchiveRevision(session: ArchiveScope, input: ArchiveRequest) {
  if (session.committeeRevision !== input.committeeRevision || session.lifecycleRevision !== input.lifecycleRevision) {
    throw new ResearchError('تغيّرت الجلسة؛ حدّث لوحة اللجنة', 409)
  }
}
export function mayAttachMaterial(session: ArchiveScope) {
  return !!session.startedAt && ['IN_PROGRESS','COMPLETED','CANCELLED','POSTPONED','RESCHEDULED'].includes(session.state)
}
export async function requireCurrentArchiveSession(tx: Prisma.TransactionClient, session: ArchiveScope, thesis: Awaited<ReturnType<typeof lockedResearch>>) {
  const latest = await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' }, select: { id: true } })
  if (latest?.id !== session.id || !currentDefenseSession(session, thesis) || !session.configuredAt ||
      session.mode !== thesis.defenseMode || session.meetingUrl !== thesis.defenseMeetingUrl || session.location !== thesis.defenseLocation) {
    throw new ResearchError('الجلسة الحالية غير مطابقة أو غير معتمدة', 409)
  }
}
export async function priorArchiveEntry(tx: Prisma.TransactionClient, input: ArchiveRequest, actor: ArchiveActor, hash: string) {
  const prior = await tx.defenseSessionArchive.findUnique({ where: { sessionId_requestId: { sessionId: input.sessionId, requestId: input.requestId } } })
  if (prior && (prior.createdById !== actor.id || prior.payloadHash !== hash)) throw new ResearchError('معرف الطلب مستخدم لمحتوى مختلف', 409)
  return prior
}
export async function appendArchiveEntry(tx: Prisma.TransactionClient, input: ArchiveRequest, actor: ArchiveActor, data: {
  kind: string; payloadHash: string; text?: string; metadata?: Prisma.InputJsonValue;
  storageKey?: string; storageProvider?: string; mimeType?: string; size?: number
}) {
  const entry = await tx.defenseSessionArchive.create({ data: { ...data, ...input, createdById: actor.id, createdByName: actor.name || 'الإدارة' } })
  await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || 'الإدارة', action: 'DEFENSE_ARCHIVE_' + data.kind,
    entity: 'DefenseSession', entityId: input.sessionId, details: JSON.stringify({ entryId: entry.id, committeeRevision: input.committeeRevision, lifecycleRevision: input.lifecycleRevision }) } })
  return entry
}
export function recordingMimeValid(bytes: Buffer, mime: string) {
  if (bytes.length < 12) return false
  if (mime === 'video/webm') return bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))
  if (mime === 'video/mp4') return bytes.subarray(4,8).toString('ascii') === 'ftyp'
  return false
}
