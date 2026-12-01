import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { currentDefenseSession, defenseStartWindow } from '@/lib/defense-sessions'
import { closeDefenseConnections } from '@/lib/defense-connection-evidence'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'no-store, private' }
const reply = (body: unknown) => NextResponse.json(body, { headers })
const thesisSelect = { id: true, admissionId: true, fileVersion: true, planVersion: true, title: true, status: true,
  defenseDate: true, defenseMode: true, defenseMeetingUrl: true, defenseLocation: true, extractionCoverage: true,
  userId: true, defenseStatus: true, defenseCompletedAt: true, defenseSessions: { orderBy: { attempt: 'desc' }, take: 1, select: { id: true } }, admission: { select: { userId: true } } } as const
const memberSelect = { userId: true, nameSnapshot: true } as const
const sessionSelect = { id: true, thesisId: true, admissionId: true, fileVersion: true, planVersion: true, attempt: true, title: true,
  state: true, scheduledAt: true, mode: true, meetingUrl: true, location: true, reportGeneration: true, committeeRevision: true, chairUserId: true, quorum: true,
  configuredAt: true, startedAt: true, endedAt: true, closedAt: true, lifecycleRevision: true, members: { select: memberSelect, orderBy: { userId: 'asc' as const } }, thesis: { select: thesisSelect } } as const
type Session = Prisma.DefenseSessionGetPayload<{ select: typeof sessionSelect }>
function current(session: Session) {
  return session.thesis.defenseSessions[0]?.id === session.id && currentDefenseSession(session, session.thesis) && session.thesis.admission?.userId === session.thesis.userId
}
function publicSession(session: Session, actor: { id: string; role: string }) {
  return { id: session.id, thesisId: session.thesisId, title: session.title, attempt: session.attempt, fileVersion: session.fileVersion,
    planVersion: session.planVersion, state: session.state, scheduledAt: session.scheduledAt, mode: session.mode,
    meetingUrl: current(session) && session.configuredAt && (session.state === 'IN_PROGRESS' || defenseStartWindow(session.scheduledAt)) ? session.meetingUrl : null,
    location: current(session) && session.mode === 'ONSITE' ? session.location : null,
    committeeRevision: session.committeeRevision, chairUserId: session.chairUserId, quorum: session.quorum, members: session.members,
    configuredAt: session.configuredAt, startedAt: session.startedAt, endedAt: session.endedAt, lifecycleRevision: session.lifecycleRevision,
    current: current(session), canOperate: current(session) && !!session.configuredAt && (actor.role === 'ADMIN' || actor.id === session.chairUserId),
    canManageSchedule: actor.role === 'ADMIN' && session.thesis.defenseSessions[0]?.id === session.id && session.thesis.status === 'SCHEDULED' && ['SCHEDULED','IN_PROGRESS','CANCELLED','POSTPONED'].includes(session.state),
    canConfigure: actor.role === 'ADMIN' && current(session) && session.state === 'SCHEDULED' && !session.thesis.defenseStatus && !session.thesis.defenseCompletedAt }
}
function fail(error: unknown) {
  if (error instanceof ResearchError) return NextResponse.json({ error: error.message }, { status: error.status, headers })
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401, headers })
  console.error('defense session operation failed')
  return NextResponse.json({ error: 'تعذر تنفيذ إجراء جلسة المناقشة' }, { status: 500, headers })
}
function pageParam(req: NextRequest) {
  const page = Number(req.nextUrl.searchParams.get('page') || 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new ResearchError('رقم الصفحة غير صالح', 400)
  return page
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (!['ADMIN','SUPERVISOR'].includes(actor.role)) throw new ResearchError('جلسة المناقشة غير متاحة', 404)
    const thesisId = clean(req.nextUrl.searchParams.get('thesisId')), sessionId = clean(req.nextUrl.searchParams.get('sessionId'))
    const search = clean(req.nextUrl.searchParams.get('search')).slice(0, 100), page = pageParam(req)
    if (thesisId.length > 120 || sessionId.length > 120 || (thesisId && sessionId)) throw new ResearchError('حدد جلسة صالحة', 400)
    const result = await db.$transaction(async tx => {
      if (thesisId) {
        if (actor.role !== 'ADMIN') throw new ResearchError('جلسة المناقشة غير متاحة', 404)
        if (req.nextUrl.searchParams.get('legacy') === '1') {
          // Historical evidence remains attached to the original research, not
          // retroactively attributed to a managed attempt or committee.
          const row = await tx.thesisSubmission.findUnique({ where: { id: thesisId }, select: {
            id: true, title: true, status: true, defenseDate: true, defenseStatus: true,
            defenseCompletedAt: true, committee: true, defenseAttendance: true, defenseMinutes: true,
            resultScore: true, writtenScore: true, passed: true,
            defenseSessions: { take: 1, select: { id: true } },
          } })
          if (!row) throw new ResearchError('البحث غير موجود', 404)
          const where = { thesisId: row.id }
          const count = await tx.defenseMessage.count({ where })
          const actualPage = Math.min(page, Math.max(1, Math.ceil(count / 20)))
          const messages = await tx.defenseMessage.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            skip: (actualPage - 1) * 20, take: 20, select: { id: true, role: true, content: true, createdAt: true, score: true } })
          const hasManaged = row.defenseSessions.length > 0
          const hasRecording = !hasManaged && !!(await tx.thesisSubmission.findFirst({ where: { id: row.id,
            OR: [{ recordingStorageKey: { not: null } }, { recordingData: { not: null } }, { recordingUrl: { not: null } }] }, select: { id: true } }))
          const { defenseSessions: _sessions, ...metadata } = row
          return { messages, count, page: actualPage, pageSize: 20, hasManaged, hasRecording,
            // Thesis-level fields may have been updated for a later attempt.
            // Never present those fields as historical facts in that case.
            metadata: hasManaged ? null : metadata }
        }
        const session = await tx.defenseSession.findFirst({ where: { thesisId }, orderBy: { attempt: 'desc' }, select: sessionSelect })
        if (!session) return { session: null, candidates: [] }
        const candidates = current(session) ? await tx.user.findMany({ where: { role: { in: ['SUPERVISOR','ADMIN'] }, status: 'ACTIVE',
          id: { not: session.thesis.userId }, ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }] } : {}) },
          orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true, email: true }, take: 50 }) : []
        return { session: publicSession(session, actor), candidates }
      }
      if (sessionId) {
        const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: sessionSelect })
        // Check membership, not names, generic supervision, guest tokens or user-supplied role.
        if (!session || !current(session) || !session.configuredAt || (actor.role !== 'ADMIN' && !session.members.some(member => member.userId === actor.id))) {
          throw new ResearchError('جلسة المناقشة غير متاحة', 404)
        }
        const generation = session.reportGeneration
        const where: Prisma.ThesisPreparationQuestionWhereInput = { thesisId: session.thesisId, fileVersion: session.fileVersion, status: 'APPROVED',
          OR: [{ origin: 'HUMAN' }, ...(generation ? [{ origin: 'AI', generation }] : [])] }
        const count = await tx.thesisPreparationQuestion.count({ where })
        const actualPage = Math.min(page, Math.max(1, Math.ceil(count / 10)))
        const questions = await tx.thesisPreparationQuestion.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          skip: (actualPage - 1) * 10, take: 10, select: { id: true, question: true, focus: true, expectedDiscussion: true, evidence: true } })
        return { session: publicSession(session, actor), questions, count, page: actualPage, pageSize: 10 }
      }
      // A supervisor has a separate committee queue; this is not a general student assignment.
      if (actor.role !== 'SUPERVISOR') throw new ResearchError('حدد البحث أو الجلسة', 400)
      const rows = await tx.defenseSession.findMany({ where: { state: { in: ['SCHEDULED','IN_PROGRESS','COMPLETED'] }, configuredAt: { not: null }, members: { some: { userId: actor.id } }, thesis: { status: 'SCHEDULED' } },
        select: sessionSelect, orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }] })
      const valid = rows.filter(session => current(session) || (session.state === 'COMPLETED' && session.thesis.defenseSessions[0]?.id === session.id && session.admissionId === session.thesis.admissionId && session.fileVersion === session.thesis.fileVersion && session.planVersion === session.thesis.planVersion && session.thesis.admission?.userId === session.thesis.userId))
      const actualPage = Math.min(page, Math.max(1, Math.ceil(valid.length / 20)))
      return { sessions: valid.slice((actualPage - 1) * 20, actualPage * 20).map(session => publicSession(session, actor)), count: valid.length, page: actualPage, pageSize: 20 }
    }, { isolationLevel: 'RepeatableRead' })
    return reply(result)
  } catch (error) { return fail(error) }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN') throw new ResearchError('صلاحيات الإدارة مطلوبة', 403)
    const limited = enforceApiRateLimit(req, 'defense-committee-configuration', 30, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const sessionId = clean(body?.sessionId), chairUserId = clean(body?.chairUserId), reason = clean(body?.reason)
    const memberIds: string[] = Array.isArray(body?.memberIds) ? body.memberIds.map(clean) : []
    const revision = body?.committeeRevision, quorum = body?.quorum
    if (!sessionId || sessionId.length > 120 || !Number.isSafeInteger(revision) || revision < 0 ||
        memberIds.length < 1 || memberIds.length > 6 || memberIds.some(id => !id || id.length > 120) ||
        new Set(memberIds).size !== memberIds.length || !memberIds.includes(chairUserId) ||
        !Number.isSafeInteger(quorum) || quorum < 1 || quorum > memberIds.length || reason.length < 10 || reason.length > 2000) {
      throw new ResearchError('حدد حسابات اللجنة ورئيسها والنصاب وسبب القرار', 400)
    }
    const result = await db.$transaction(async tx => {
      const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
      if (!anchor) throw new ResearchError('الجلسة غير موجودة', 404)
      const thesis = await lockedResearch(tx, anchor.thesisId)
      const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: sessionSelect })
      if (!session || !current(session) || thesis.defenseStatus || thesis.defenseCompletedAt ||
          session.committeeRevision !== revision) throw new ResearchError('تغيّرت الجلسة أو اللجنة أو بدأت المناقشة', 409)
      // A name alone is never an authorization grant.
      const users = await tx.user.findMany({ where: { id: { in: memberIds, not: thesis.userId }, role: { in: ['ADMIN','SUPERVISOR'] }, status: 'ACTIVE' },
        select: { id: true, name: true } })
      if (users.length !== memberIds.length) throw new ResearchError('أحد حسابات اللجنة غير صالح أو غير نشط', 409)
      for (const removed of session.members.filter(m => !memberIds.includes(m.userId))) {
        await closeDefenseConnections(tx, sessionId, 'MEMBERSHIP_REVOKED', { userId: removed.userId })
        await tx.defenseParticipant.deleteMany({ where: { sessionId, userId: removed.userId } })
      }
      await tx.defenseCommitteeMember.deleteMany({ where: { sessionId } })
      await tx.defenseCommitteeMember.createMany({ data: users.map(user => ({ sessionId, userId: user.id, nameSnapshot: user.name })) })
      const updated = await tx.defenseSession.update({ where: { id: sessionId, committeeRevision: revision }, data: {
        chairUserId, quorum, committeeRevision: { increment: 1 }, configuredAt: new Date(),
      }, select: { id: true, committeeRevision: true } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'CONFIGURE_DEFENSE_COMMITTEE',
        entity: 'DefenseSession', entityId: sessionId, details: JSON.stringify({ previous: session.members.map(m => m.userId),
          members: memberIds, previousChair: session.chairUserId, chair: chairUserId, previousQuorum: session.quorum, quorum, reason }) } })
      return updated
    })
    return reply({ ok: true, ...result })
  } catch (error) { return fail(error) }
}
