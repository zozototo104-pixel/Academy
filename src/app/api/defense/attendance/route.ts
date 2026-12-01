import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { currentDefenseSession } from '@/lib/defense-sessions'
import { DEFENSE_HEARTBEAT_WINDOW_MS } from '@/lib/defense-connection-evidence'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
const pageSize = 20
const sessionAccess = { members: { select: { userId: true } }, thesis: {
  select: { id: true, userId: true, admissionId: true, admission: { select: { userId: true } } },
} } as const
function canInspect(actor: { id: string; role: string }, session: {
  chairUserId: string | null; admissionId: string | null; members: { userId: string }[];
  thesis: { userId: string; admissionId: string | null; admission: { userId: string | null } | null }
}) {
  return actor.role === 'ADMIN' || (actor.role === 'SUPERVISOR' && session.chairUserId === actor.id &&
    session.members.some(m => m.userId === actor.id) && !!session.admissionId &&
    session.admissionId === session.thesis.admissionId && session.thesis.admission?.userId === session.thesis.userId)
}
function fail(error: unknown) {
  if (error instanceof ResearchError) return reply({ error: error.message }, error.status)
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'تسجيل الدخول مطلوب' }, 401)
  console.error('defense attendance operation failed')
  return reply({ error: 'تعذر تنفيذ إجراء سجل المناقشة' }, 500)
}
function page(req: NextRequest, key: string) {
  const n = Number(req.nextUrl.searchParams.get(key) || 1)
  if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw new ResearchError('رقم الصفحة غير صالح', 400)
  return n
}
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    const sessionId = clean(req.nextUrl.searchParams.get('sessionId'))
    if (!sessionId || sessionId.length > 120) throw new ResearchError('حدد الجلسة', 400)
    const requestedSpanPage = page(req, 'spanPage'), requestedIncidentPage = page(req, 'incidentPage')
    const data = await db.$transaction(async tx => {
      const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, include: sessionAccess })
      if (!session || !canInspect(actor, session)) throw new ResearchError('السجل غير متاح', 404)
      const latest = await tx.defenseSession.findFirst({ where: { thesisId: session.thesisId }, orderBy: { attempt: 'desc' }, select: { id: true } })
      const [spanCount, incidentCount] = await Promise.all([
        tx.defenseConnectionSpan.count({ where: { sessionId } }), tx.defenseIncident.count({ where: { sessionId } }),
      ])
      const spanPage = Math.min(requestedSpanPage, Math.max(1, Math.ceil(spanCount / pageSize)))
      const incidentPage = Math.min(requestedIncidentPage, Math.max(1, Math.ceil(incidentCount / pageSize)))
      const [spans, incidents] = await Promise.all([
        tx.defenseConnectionSpan.findMany({ where: { sessionId }, orderBy: [{ joinedAt: 'desc' }, { id: 'desc' }],
          skip: (spanPage - 1) * pageSize, take: pageSize, select: { id: true, nameSnapshot: true, role: true,
            committeeRevision: true, joinedAt: true, lastSeenAt: true, endedAt: true, closeReason: true } }),
        tx.defenseIncident.findMany({ where: { sessionId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (incidentPage - 1) * pageSize, take: pageSize, select: { id: true, kind: true, studentPresence: true,
            memberUserIds: true, reason: true, recordedByName: true, createdAt: true, committeeRevision: true, lifecycleRevision: true } }),
      ])
      const decisions = await tx.defenseScheduleDecision.findMany({ where: { sessionId, incidentId: { in: incidents.map(item => item.id) } }, select: { incidentId: true, action: true, incidentDisposition: true } })
      const open = latest?.id === session.id && ['SCHEDULED','IN_PROGRESS'].includes(session.state)
      const now = Date.now()
      return { sessionId, mode: session.mode, state: session.state, spanCount, spanPage, incidentCount, incidentPage, pageSize,
        spans: spans.map(span => ({ ...span, recentHeartbeat: open && !span.endedAt &&
          now - span.lastSeenAt.getTime() <= DEFENSE_HEARTBEAT_WINDOW_MS })), incidents: incidents.map(item => ({ ...item, decision: decisions.find(d => d.incidentId === item.id) || null })) }
    }, { isolationLevel: 'RepeatableRead' })
    return reply(data)
  } catch (error) { return fail(error) }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (!['ADMIN','SUPERVISOR'].includes(actor.role)) throw new ResearchError('الإجراء لرئيس اللجنة أو الإدارة فقط', 403)
    const limited = enforceApiRateLimit(req, 'defense-incident-report', 30, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const sessionId = clean(body?.sessionId), requestId = clean(body?.requestId), kind = body?.kind,
      studentPresence = body?.studentPresence, reason = clean(body?.reason)
    const memberIds: string[] = Array.isArray(body?.memberIds) ? body.memberIds.map(clean).sort() : []
    const committeeRevision = body?.committeeRevision, lifecycleRevision = body?.lifecycleRevision
    if (!sessionId || sessionId.length > 120 || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId) ||
        !['STUDENT_NOT_PRESENT','NO_QUORUM','TECHNICAL_INTERRUPTION'].includes(kind) ||
        !['PRESENT','NOT_PRESENT','UNKNOWN'].includes(studentPresence) || !Array.isArray(body?.memberIds) ||
        memberIds.length > 6 || memberIds.some(id => !id || id.length > 120) || new Set(memberIds).size !== memberIds.length ||
        !Number.isSafeInteger(committeeRevision) || !Number.isSafeInteger(lifecycleRevision) ||
        reason.length < 10 || reason.length > 2000 || body?.confirmedObservation !== true) {
      throw new ResearchError('حدد الواقعة والحضور المشاهد وسبب التوثيق وأكّد الملاحظة البشرية', 400)
    }
    const result = await db.$transaction(async tx => {
      const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
      if (!anchor) throw new ResearchError('السجل غير متاح', 404)
      const thesis = await lockedResearch(tx, anchor.thesisId)
      const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, include: sessionAccess })
      if (!session || !canInspect(actor, session)) throw new ResearchError('السجل غير متاح', 404)
      const prior = await tx.defenseIncident.findUnique({ where: { sessionId_requestId: { sessionId, requestId } } })
      if (prior) {
        if (prior.recordedById !== actor.id || prior.kind !== kind || prior.reason !== reason ||
            prior.studentPresence !== studentPresence || prior.committeeRevision !== committeeRevision ||
            prior.lifecycleRevision !== lifecycleRevision || JSON.stringify(prior.memberUserIds) !== JSON.stringify(memberIds)) {
          throw new ResearchError('معرف التوثيق مستخدم لواقعة مختلفة', 409)
        }
        return { id: prior.id, duplicate: true }
      }
      const latest = await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' }, select: { id: true } })
      if (latest?.id !== session.id || !currentDefenseSession(session, thesis) || thesis.admission?.userId !== thesis.userId ||
          !session.configuredAt || !session.chairUserId || session.quorum == null ||
          session.committeeRevision !== committeeRevision || session.lifecycleRevision !== lifecycleRevision) {
        throw new ResearchError('تغيّرت الجلسة؛ حدّث الصفحة', 409)
      }
      if (memberIds.some(id => !session.members.some(m => m.userId === id))) throw new ResearchError('الحضور لا يطابق اللجنة المعينة', 409)
      const elapsed = Date.now() - session.scheduledAt.getTime()
      if (elapsed < (kind === 'TECHNICAL_INTERRUPTION' ? -15 * 60_000 : 0)) throw new ResearchError('لا يمكن توثيق واقعة قبل وقتها', 409)
      if (kind === 'STUDENT_NOT_PRESENT' && (session.state !== 'SCHEDULED' || studentPresence !== 'NOT_PRESENT')) {
        throw new ResearchError('عدم حضور الطالب قبل بدء الجلسة يحتاج تأكيداً بشرياً؛ الانقطاع أثناء الجلسة واقعة مختلفة', 409)
      }
      if (kind === 'NO_QUORUM' && memberIds.includes(session.chairUserId) && memberIds.length >= session.quorum) {
        throw new ResearchError('الحضور المحدد يحقق النصاب', 409)
      }
      const incident = await tx.defenseIncident.create({ data: { sessionId, requestId, kind, studentPresence, memberUserIds: memberIds, reason,
        committeeRevision, lifecycleRevision, recordedById: actor.id, recordedByName: actor.name } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'REPORT_DEFENSE_INCIDENT',
        entity: 'DefenseSession', entityId: sessionId, details: JSON.stringify({ incidentId: incident.id, kind, committeeRevision, lifecycleRevision }) } })
      // This is a factual record for later review, not a fail/absence penalty,
      // a new charge, an attendance notice, or a decision to change the schedule.
      return { id: incident.id, duplicate: false }
    })
    return reply({ ok: true, ...result })
  } catch (error) { return fail(error) }
}
