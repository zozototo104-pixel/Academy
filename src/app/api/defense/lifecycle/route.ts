import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { currentDefenseSession, defenseStartWindow } from '@/lib/defense-sessions'
import { closeDefenseConnections } from '@/lib/defense-connection-evidence'
import { MEMBER_RUBRIC_VERSION } from '@/lib/defense-member-rubric'
import { enqueueOutbox } from '@/lib/outbox'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (!['ADMIN','SUPERVISOR'].includes(actor.role)) throw new ResearchError('الإجراء لرئيس اللجنة أو الإدارة فقط', 403)
    const limited = enforceApiRateLimit(req, 'defense-human-lifecycle', 30, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const sessionId = clean(body?.sessionId), phase = body?.action, reason = clean(body?.reason), minutes = clean(body?.minutes)
    const memberIds: string[] = Array.isArray(body?.memberIds) ? body.memberIds.map(clean) : []
    const revision = body?.lifecycleRevision, committeeRevision = body?.committeeRevision
    if (!sessionId || sessionId.length > 120 || !['START','END'].includes(phase) ||
        !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(committeeRevision) ||
        memberIds.length < 1 || memberIds.length > 6 || memberIds.some(id => !id || id.length > 120) ||
        new Set(memberIds).size !== memberIds.length || body?.studentPresent !== true ||
        reason.length < 10 || reason.length > 2000 || (phase === 'END' && (minutes.length < 10 || minutes.length > 12000))) {
      throw new ResearchError('حدد الحضور الفعلي للطالب والأعضاء وسبب التوثيق ومحضر الإنهاء', 400)
    }
    const result = await db.$transaction(async tx => {
      const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
      if (!anchor) throw new ResearchError('الجلسة غير موجودة', 404)
      const thesis = await lockedResearch(tx, anchor.thesisId)
      const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, include: {
        members: { include: { user: { select: { id: true, role: true, status: true } } } },
      } })
      if (!session || (actor.role !== 'ADMIN' && session.chairUserId !== actor.id)) throw new ResearchError('الإجراء لرئيس اللجنة أو الإدارة فقط', 403)
      const latest = await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' }, select: { id: true } })
      if (latest?.id !== session.id || !currentDefenseSession(session, thesis) || thesis.admission?.userId !== thesis.userId ||
          session.committeeRevision !== committeeRevision || session.lifecycleRevision !== revision ||
          !session.configuredAt || !session.chairUserId || session.quorum == null ||
          (phase === 'START' ? session.state !== 'SCHEDULED' || !!thesis.defenseStatus || !!thesis.defenseCompletedAt
            : session.state !== 'IN_PROGRESS' || !session.startedAt || thesis.defenseStatus !== 'IN_PROGRESS')) {
        throw new ResearchError('تغيّرت الجلسة أو حالة اللجنة؛ حدّث الصفحة', 409)
      }
      if (phase === 'START' && !defenseStartWindow(session.scheduledAt)) throw new ResearchError('خارج نافذة بدء المناقشة', 409)
      const activeMembers = new Set(session.members.filter(m => m.user.status === 'ACTIVE' && ['ADMIN','SUPERVISOR'].includes(m.user.role)).map(m => m.userId))
      if (!memberIds.includes(session.chairUserId) || memberIds.length < session.quorum || memberIds.some(id => !activeMembers.has(id))) {
        throw new ResearchError('حضور رئيس اللجنة والنصاب من الحسابات المعيّنة النشطة مطلوب', 409)
      }
      let evaluationRecipients: string[] = []
      if (phase === 'END' && session.evaluationPolicy === MEMBER_RUBRIC_VERSION) {
        const opening = await tx.defenseAttendanceEvent.findUnique({ where: { sessionId_phase: { sessionId, phase: 'START' } } })
        const openingIds = Array.isArray(opening?.memberUserIds) ? opening.memberUserIds : []
        if (!opening?.studentPresent || opening.committeeRevision !== committeeRevision ||
            memberIds.filter(id => openingIds.includes(id)).length < session.quorum || !openingIds.includes(session.chairUserId)) {
          throw new ResearchError('لا يتحقق نصاب الأعضاء الموثقين في البدء والإنهاء؛ وثق الواقعة أو أجّل الجلسة',409)
        }
        evaluationRecipients = memberIds.filter(id => openingIds.includes(id))
      }
      const now = new Date()
      const event = await tx.defenseAttendanceEvent.create({ data: { sessionId, phase, committeeRevision,
        memberUserIds: memberIds, studentPresent: true, recordedById: actor.id, reason, minutes: phase === 'END' ? minutes : null } })
      const updated = await tx.defenseSession.update({ where: { id: sessionId, lifecycleRevision: revision }, data: {
        state: phase === 'START' ? 'IN_PROGRESS' : 'COMPLETED', lifecycleRevision: { increment: 1 },
        ...(phase === 'START' ? { startedAt: now } : { endedAt: now }),
      }, select: { id: true, state: true, lifecycleRevision: true, startedAt: true, endedAt: true } })
      if (phase === 'END') await closeDefenseConnections(tx, sessionId, 'SESSION_COMPLETED')
      const attendance = session.members.filter(m => memberIds.includes(m.userId)).map(m => m.nameSnapshot).join('، ')
      await tx.thesisSubmission.update({ where: { id: thesis.id }, data: phase === 'START'
        ? { defenseStatus: 'IN_PROGRESS' }
        : { defenseStatus: 'COMPLETED', defenseCompletedAt: now, defenseMinutes: minutes, defenseAttendance: attendance + '، الطالب' } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'HUMAN_DEFENSE_' + phase,
        entity: 'DefenseSession', entityId: sessionId, details: JSON.stringify({ eventId: event.id, memberIds, committeeRevision, reason }) } })
      for (const id of evaluationRecipients) {
        const member = session.members.find(m => m.userId === id)!
        const notice = await enqueueOutbox(tx, { key: 'defense-evaluation-ready:' + sessionId + ':' + updated.lifecycleRevision + ':' + id,
          kind: 'DEFENSE', recipientUserId: id, title: 'تقييم المناقشة البشري',
          body: 'تم توثيق انتهاء مناقشة كنت ضمن أعضائها الحاضرين في البدء والإنهاء. راجع لوحة المناقشات لتسجيل تقييمك الفردي؛ لا يُطلب تقييم من الذكاء الاصطناعي.',
          link: member.user.role === 'ADMIN' ? '/?view=admin' : '/supervisor' })
        if (!notice) throw Error('DEFENSE_EVALUATION_NOTICE_NOT_SAVED')
      }
      if (phase === 'END' && session.evaluationPolicy === MEMBER_RUBRIC_VERSION) {
        const notice = await enqueueOutbox(tx, { key: 'defense-human-ended:' + sessionId + ':' + updated.lifecycleRevision + ':' + thesis.userId,
          kind: 'DEFENSE', recipientUserId: thesis.userId, title: 'انتهاء المناقشة البشرية',
          body: 'تم توثيق انتهاء المناقشة البشرية. النتيجة بانتظار تقييم اللجنة واعتمادها؛ لا تعني هذه الرسالة النجاح أو الرسوب أو إصدار شهادة.',
          link: '/dashboard' })
        if (!notice) throw Error('DEFENSE_END_NOTICE_NOT_SAVED')
      }
      return updated
    })
    return reply({ ok: true, ...result })
  } catch (error) {
    if (error instanceof ResearchError) return reply({ error: error.message }, error.status)
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'تسجيل الدخول مطلوب' }, 401)
    console.error('defense lifecycle operation failed')
    return reply({ error: 'تعذر تنفيذ إجراء المناقشة' }, 500)
  }
}
