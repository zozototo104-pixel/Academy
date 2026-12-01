import type { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { currentDefenseSession, defenseStartWindow, type SessionResearch } from '@/lib/defense-sessions'
import { defenseGuestInviteProblem, findInviteByToken, issueGuestSecret, verifyGuestSecret } from '@/lib/defense-invites'
import { lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { appendArchiveEntry, archiveHash } from '@/lib/defense-archive'
import { isManagedDefenseVoiceChair } from '@/lib/managed-defense-voice'
import { closeDefenseConnections, observeDefenseConnection, sealStaleDefenseConnections, DEFENSE_HEARTBEAT_WINDOW_MS } from '@/lib/defense-connection-evidence'

type Actor = { id: string; role: string; name: string | null }
type Session = { id: string; thesisId: string; admissionId: string | null; fileVersion: number; planVersion: number; state: string;
  scheduledAt: Date; reportGeneration: string | null; mode: string; configuredAt: Date | null; members: { userId: string }[] }
type Research = SessionResearch & { userId: string; admission: { userId: string | null } | null }
const headers = { 'Cache-Control': 'private, no-store' }
const respond = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
const deny = (message = 'لا تملك صلاحية الدخول لهذه المحاولة', status = 403) => { throw new ResearchError(message, status) }
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const scopeInclude = { admission: { select: { userId: true } }, defenseSessions: { orderBy: { attempt: 'desc' as const }, take: 1,
  include: { members: { select: { userId: true } } } } } as const

export function loadDefenseRoomResearch(client: Prisma.TransactionClient, thesisId: string) {
  return client.thesisSubmission.findUnique({ where: { id: thesisId }, include: scopeInclude })
}
function sameAttempt(thesis: Research, session: Session) {
  return thesis.admission?.userId === thesis.userId && session.mode === thesis.defenseMode && currentDefenseSession({ ...session, state: 'SCHEDULED' }, thesis)
}
function openAttempt(thesis: Research, session: Session) {
  return sameAttempt(thesis, session) && !!session.configuredAt && session.mode === 'ACADEMY' &&
    (session.state === 'IN_PROGRESS' || (session.state === 'SCHEDULED' && defenseStartWindow(session.scheduledAt)))
}
export function managedRoomUserAllowed(thesis: Research, session: Session, user: Actor) {
  return user.role === 'ADMIN' || (user.role === 'STUDENT' && user.id === thesis.userId) ||
    (user.role === 'SUPERVISOR' && session.members.some(m => m.userId === user.id))
}
export function managedRoomCanUseTurn(thesis: Research, session: Session, expectedId: string, user: Actor | null, invite: { sessionId?: string | null; thesisId: string; revokedAt?: Date | null; expiresAt: Date } | null) {
  return expectedId === session.id && openAttempt(thesis, session) &&
    (invite ? !defenseGuestInviteProblem(invite) && invite.sessionId === session.id && invite.thesisId === thesis.id
      : !!user && managedRoomUserAllowed(thesis, session, user))
}
// A legacy link cannot silently acquire access to a later attempt.
export function managedGuestLinkValid(thesis: Research, session: Session, invite: { sessionId?: string | null; thesisId: string }) {
  return sameAttempt(thesis, session) && ['SCHEDULED','IN_PROGRESS'].includes(session.state) &&
    invite.sessionId === session.id && invite.thesisId === thesis.id
}

export async function managedDefenseRoom(thesisId: string, user: Actor | null, body: Record<string, unknown>, reading = false) {
  try {
    const action = reading ? 'read' : text(body.action)
    const peerId = text(body.peerId), sessionId = text(body.sessionId), token = text(body.inviteToken), secret = text(body.guestSecret)
    if (peerId.length > 160 || sessionId.length > 120 || token.length > 200 || secret.length > 200) return respond({ error: 'معرف اتصال غير صالح' }, 400)
    const result = await db.$transaction(async tx => {
      // Same admission/thesis lock order as committee edits and lifecycle.
      const thesis = await lockedResearch(tx, thesisId)
      const session = await tx.defenseSession.findFirst({ where: { thesisId }, orderBy: { attempt: 'desc' }, include: { members: { select: { userId: true } } } })
      if (!session || !sameAttempt(thesis, session)) return deny('تغيّرت محاولة المناقشة', 409)
      if (action !== 'access' && sessionId !== session.id) return deny('معرف محاولة المناقشة مطلوب أو غير مطابق', 409)
      if (action === 'access' && sessionId && sessionId !== session.id) return deny('تغيّرت محاولة المناقشة', 409)
      const scope = { thesisId, sessionId: session.id }
      let guest: Awaited<ReturnType<typeof tx.defenseGuestInvite.findUnique>> = null
      let participant = peerId ? await tx.defenseParticipant.findFirst({ where: { ...scope, peerId } }) : null
      if (token) {
        if (!['access','join'].includes(action)) return deny()
        guest = await findInviteByToken(tx, token)
      } else if (secret || !user) {
        if (!participant?.guestInviteId || !verifyGuestSecret(participant.guestSecretHash, secret)) return deny()
        guest = await tx.defenseGuestInvite.findUnique({ where: { id: participant.guestInviteId } })
      }
      if (guest || token || secret || !user) {
        if (!guest || defenseGuestInviteProblem(guest) || guest.sessionId !== session.id || guest.thesisId !== thesisId) return deny('الدعوة لا تخص هذه المحاولة أو انتهت صلاحيتها')
      } else if (!user || !managedRoomUserAllowed(thesis, session, user)) return deny()
      const identity = guest ? { userId: null, guestInviteId: guest.id } : { userId: user!.id, guestInviteId: null }
      const meta = { managedSession: true, sessionId: session.id, managedState: session.state, defenseStatus: thesis.defenseStatus }
      if (action === 'access') {
        if (!openAttempt(thesis, session)) return deny('القاعة غير متاحة في هذه الحالة أو خارج نافذة الدخول', 409)
        return meta
      }
      if (!peerId) return deny('معرف الاتصال مطلوب', 400)
      if (action !== 'join' && (!participant || participant.userId !== identity.userId || participant.guestInviteId !== identity.guestInviteId)) return deny()
      // Allow a previously joined participant to receive the terminal status,
      // but never return room data or accept new media signals after completion.
      if (session.state === 'COMPLETED' && ['read','heartbeat','leave'].includes(action)) {
        await closeDefenseConnections(tx, session.id, 'SESSION_COMPLETED', { peerId })
        await tx.defenseParticipant.deleteMany({ where: { ...scope, peerId, ...identity } })
        return { ...meta, ok: true, participants: [], signals: [], messages: [] }
      }
      if (!openAttempt(thesis, session)) return deny('القاعة غير متاحة', 409)
      const now = new Date(), cutoff = new Date(now.getTime() - DEFENSE_HEARTBEAT_WINDOW_MS)
      if (action === 'join' || action === 'heartbeat') await sealStaleDefenseConnections(tx, session.id, now)
      const observe = (role: string, nameSnapshot: string) => observeDefenseConnection(tx, {
        sessionId: session.id, peerId, ...identity, role, nameSnapshot, committeeRevision: session.committeeRevision,
      }, now)
      if (action === 'join') {
        const existing = await tx.defenseParticipant.findUnique({ where: { peerId } })
        if (existing && (existing.sessionId !== session.id || existing.thesisId !== thesisId ||
            existing.userId !== identity.userId || existing.guestInviteId !== identity.guestInviteId)) return deny('معرف الاتصال مستخدم في محاولة أخرى', 409)
        const guestCredentials = guest ? issueGuestSecret() : null
        const name = (guest?.name || user?.name || 'مشارك').slice(0,80)
        const role = guest ? guest.role : user!.role === 'STUDENT' ? 'STUDENT' :
          session.members.some(m => m.userId === user!.id) ? 'COMMITTEE' : 'OBSERVER'
        const fields = { ...identity, name, role, tz: text(body.tz).slice(0,60) || null, guestSecretHash: guestCredentials?.secretHash ?? null, lastSeenAt: now }
        participant = await tx.defenseParticipant.upsert({ where: { peerId }, create: { ...scope, peerId, ...fields }, update: fields })
        await observe(role, name)
        if (guest) await tx.defenseGuestInvite.update({ where: { id: guest.id }, data: { lastJoinedAt: now } })
        return { ...meta, ok: true, peerId: participant.peerId, ...(guestCredentials ? { guestSecret: guestCredentials.secret } : {}) }
      }
      if (action === 'heartbeat' && participant) {
        const role = guest ? guest.role : user!.role === 'STUDENT' ? 'STUDENT' :
          session.members.some(m => m.userId === user!.id) ? 'COMMITTEE' : 'OBSERVER'
        const name = (guest?.name || user?.name || 'مشارك').slice(0,80)
        await tx.defenseParticipant.updateMany({ where: { ...scope, peerId, ...identity }, data: { lastSeenAt: now, role, name } })
        await observe(role, name)
        return { ...meta, ok: true }
      }
      // Recheck active membership and unrevoked invitation on every data exchange.
      const online = await tx.defenseParticipant.findMany({ where: { ...scope, lastSeenAt: { gte: cutoff } }, orderBy: { joinedAt: 'asc' } })
      const users = await tx.user.findMany({ where: { id: { in: online.flatMap(p => p.userId ? [p.userId] : []) }, status: 'ACTIVE' }, select: { id: true, role: true, name: true } })
      const invites = await tx.defenseGuestInvite.findMany({ where: { ...scope, id: { in: online.flatMap(p => p.guestInviteId ? [p.guestInviteId] : []) }, revokedAt: null, expiresAt: { gt: now } } })
      const valid = online.filter(p => p.userId ? users.some(u => u.id === p.userId && managedRoomUserAllowed(thesis, session, u)) : invites.some(i => i.id === p.guestInviteId))
      const peers = new Set(valid.map(p => p.peerId))
      if (action === 'read') {
        const rows = await tx.defenseSignal.findMany({ where: { ...scope, toPeer: peerId, consumed: false, fromPeer: { in: [...peers].filter(id => id !== peerId) } }, orderBy: { createdAt: 'asc' }, take: 60 })
        if (rows.length) await tx.defenseSignal.updateMany({ where: { ...scope, id: { in: rows.map(r => r.id) }, toPeer: peerId }, data: { consumed: true } })
        // Only public messages and explicitly human-approved public questions
        // are returned. Private suggestions and evaluations are never mixed in.
        const messages = peers.has(peerId) ? await tx.defenseSessionArchive.findMany({
          where: { sessionId: session.id, kind: { in: ['ROOM_MESSAGE','AI_QUESTION_PUBLIC'] } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 80,
          select: { id: true, kind: true, text: true, createdByName: true, createdAt: true },
        }) : []
        const advisorScope = !guest && peers.has(peerId) && isManagedDefenseVoiceChair(session, user) && thesis.extractionStatus === 'READY'
          ? { sessionId: session.id, peerId, committeeRevision: session.committeeRevision, lifecycleRevision: session.lifecycleRevision } : null
        return { ...meta, advisorScope, participants: valid.map(p => ({ peerId: p.peerId, name: p.name, role: p.role, tz: p.tz, joinedAt: p.joinedAt })),
          signals: rows.map(s => ({ id: s.id, from: s.fromPeer, to: s.toPeer, type: s.type, payload: JSON.parse(s.payload) })),
          messages: messages.reverse().map(m => ({ id: m.id, role: m.kind, content: m.text || '', senderName: m.createdByName, createdAt: m.createdAt })) }
      }
      if (action === 'publish-advisory') {
        // Only the connected chair may attest to the PUBLIC wording of a live
        // consultation. No private transcript or client audio is accepted.
        if (guest || !user || !participant || !peers.has(peerId) || !isManagedDefenseVoiceChair(session, user)) return deny()
        if (session.committeeRevision !== body.committeeRevision || session.lifecycleRevision !== body.lifecycleRevision ||
            thesis.admission?.status !== 'SCHEDULED' || thesis.defenseStatus !== 'IN_PROGRESS' ||
            thesis.extractionStatus !== 'READY' || thesis.supervisorReadyVersion !== thesis.fileVersion ||
            session.title !== thesis.title || session.meetingUrl !== thesis.defenseMeetingUrl || session.location !== thesis.defenseLocation) {
          return deny('تغيّرت محاولة المناقشة؛ أعد مراجعة السؤال', 409)
        }
        const content = text(body.content), key = text(body.requestId)
        if (body.confirmed !== true || !content || content.length > 1500 || !/^[a-zA-Z0-9_-]{16,80}$/.test(key)) {
          return deny('راجع النص العام وأكد نشره صراحة', 400)
        }
        const requestId = 'live-question:' + key
        const payloadHash = archiveHash(['CHAIR_LIVE_REVIEW', user.id, session.committeeRevision, session.lifecycleRevision, content])
        const prior = await tx.defenseSessionArchive.findUnique({ where: { sessionId_requestId: { sessionId: session.id, requestId } } })
        if (prior) {
          if (prior.kind !== 'AI_QUESTION_PUBLIC' || prior.createdById !== user.id || prior.payloadHash !== payloadHash) return deny('معرف السؤال مستخدم لمحتوى آخر', 409)
          return { ...meta, ok: true, messageId: prior.id, duplicate: true }
        }
        const recent = await tx.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'AI_QUESTION_PUBLIC',
          createdById: user.id, createdAt: { gte: new Date(now.getTime() - 60_000) } } })
        if (recent >= 5) return deny('تم بلوغ حد نشر الأسئلة في الدقيقة', 429)
        const saved = await appendArchiveEntry(tx, { sessionId: session.id, requestId,
          committeeRevision: session.committeeRevision, lifecycleRevision: session.lifecycleRevision }, user, {
          kind: 'AI_QUESTION_PUBLIC', payloadHash, text: content,
          metadata: { source: 'CHAIR_ATTESTED_LIVE_REVIEW', humanApproved: true, publicRoomMessage: true, advisoryOnly: true },
        })
        return { ...meta, ok: true, messageId: saved.id, duplicate: false }
      }
      if (action === 'message') {
        if (session.state !== 'IN_PROGRESS' || !peers.has(peerId) || !participant) return deny('المراسلة متاحة للمشاركين المتصلين أثناء المناقشة فقط', 409)
        const content = text(body.content), key = text(body.requestId)
        if (!content || content.length > 2000 || !/^[a-zA-Z0-9_-]{16,100}$/.test(key)) return deny('أدخل رسالة من 1 إلى 2000 حرف ومعرف طلب صالح', 400)
        // Prefix is reserved; the private archive API cannot accept this request key.
        const requestId = 'room-message:' + key
        const senderId = guest ? 'guest:' + guest.id : user!.id
        const payloadHash = archiveHash(['ROOM_MESSAGE', senderId, content])
        const previous = await tx.defenseSessionArchive.findUnique({ where: { sessionId_requestId: { sessionId: session.id, requestId } } })
        if (previous) {
          if (previous.kind !== 'ROOM_MESSAGE' || previous.createdById !== senderId || previous.payloadHash !== payloadHash) return deny('معرف الرسالة مستخدم لمحتوى آخر', 409)
          return { ...meta, ok: true, messageId: previous.id, duplicate: true }
        }
        const recent = await tx.defenseSessionArchive.count({ where: { sessionId: session.id, kind: 'ROOM_MESSAGE',
          createdById: senderId, createdAt: { gte: new Date(now.getTime() - 60_000) } } })
        if (recent >= 30) return deny('تم بلوغ حد الرسائل في الدقيقة', 429)
        const saved = await tx.defenseSessionArchive.create({ data: { sessionId: session.id, requestId, kind: 'ROOM_MESSAGE', payloadHash,
          text: content, createdById: senderId, createdByName: participant.name,
          metadata: { senderRole: participant.role, publicRoomMessage: true },
          committeeRevision: session.committeeRevision, lifecycleRevision: session.lifecycleRevision } })
        return { ...meta, ok: true, messageId: saved.id, duplicate: false }
      }
      if (action === 'leave') {
        await closeDefenseConnections(tx, session.id, 'LEFT', { peerId })
        await tx.defenseParticipant.deleteMany({ where: { ...scope, peerId, ...identity } })
        return { ...meta, ok: true }
      }
      if (action === 'signal') {
        const type = text(body.type), to = text(body.to), payload = JSON.stringify(body.payload ?? {})
        if (!['OFFER','ANSWER','ICE','BYE'].includes(type) || payload.length > 32000) return deny('إشارة اتصال غير صالحة', 400)
        if (!peers.has(peerId) || (to && (!peers.has(to) || to === peerId))) return deny('المشارك غير متصل بهذه المحاولة', 404)
        const recipients = to ? [to] : [...peers].filter(id => id !== peerId)
        if (recipients.length) await tx.defenseSignal.createMany({ data: recipients.map(toPeer => ({ ...scope, fromPeer: peerId, toPeer, type, payload })) })
        return { ...meta, ok: true, delivered: recipients.length }
      }
      return deny('إجراء غير معروف', 400)
    })
    return respond(result)
  } catch (error) {
    if (error instanceof ResearchError) return respond({ error: error.message }, error.status)
    console.error('managed defense room operation failed')
    return respond({ error: 'تعذر تنفيذ إجراء القاعة' }, 500)
  }
}
