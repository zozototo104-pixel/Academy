import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { currentDefenseSession, defenseStartWindow, createScheduledDefenseSession } from '@/lib/defense-sessions'
import { defenseModes, externalDefense } from '@/lib/thesis-meeting'
import { getServiceFlow } from '@/lib/service-flows'
import { archiveHash } from '@/lib/defense-archive'
import { researchScopeRevision } from '@/lib/thesis-supervision'
import { closeDefenseConnections } from '@/lib/defense-connection-evidence'
import { enqueueOutbox } from '@/lib/outbox'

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
function reminderWindow(session: Session, now = Date.now()) {
  const remaining = session.scheduledAt.getTime() - now
  return current(session) && session.state === 'SCHEDULED' && !!session.configuredAt && !session.thesis.defenseStatus &&
    remaining > 0 && remaining <= 24 * 60 * 60_000
}
function committeeNoticeLink(role: string) { return role === 'ADMIN' ? '/?view=admin' : '/supervisor' }
function publicSession(session: Session, actor: { id: string; role: string }) {
  return { id: session.id, thesisId: session.thesisId, title: session.title, attempt: session.attempt, fileVersion: session.fileVersion,
    planVersion: session.planVersion, state: session.state, scheduledAt: session.scheduledAt, mode: session.mode,
    meetingUrl: current(session) && session.configuredAt && (session.state === 'IN_PROGRESS' || defenseStartWindow(session.scheduledAt)) ? session.meetingUrl : null,
    location: current(session) && session.mode === 'ONSITE' ? session.location : null,
    committeeRevision: session.committeeRevision, chairUserId: session.chairUserId, quorum: session.quorum, members: session.members,
    configuredAt: session.configuredAt, startedAt: session.startedAt, endedAt: session.endedAt, lifecycleRevision: session.lifecycleRevision,
    current: current(session), canRemindCommittee: actor.role === 'ADMIN' && reminderWindow(session), canOperate: current(session) && !!session.configuredAt && (actor.role === 'ADMIN' || actor.id === session.chairUserId),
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

type LegacyResearch = Awaited<ReturnType<typeof lockedResearch>>
async function legacyAdoptionCheck(tx: Prisma.TransactionClient, thesis: LegacyResearch) {
  const reasons: string[] = []
  const admission = thesis.admission
  const date = thesis.defenseDate
  if (thesis.status !== 'SCHEDULED' || !date || date.getTime() <= Date.now() + 15 * 60_000) reasons.push('الموعد ليس مستقبلياً قبل نافذة الدخول')
  if (!admission?.programId || admission.userId !== thesis.userId || admission.status !== 'SCHEDULED') {
    reasons.push('التسجيل الدراسي غير محدد أو غير مجدول')
  } else {
    const program = await tx.program.findUnique({ where: { id: admission.programId }, select: { slug: true, category: true } })
    const registrations = await tx.admissionApplication.count({ where: { userId: thesis.userId, programId: admission.programId, status: { not: 'REJECTED' } } })
    const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: thesis.userId, programId: admission.programId } },
      select: { status: true, certificateNo: true, finalScore: true } })
    if (!program || program.category === 'SERVICE' || getServiceFlow(program.slug)?.isStudyProgram === false ||
        registrations !== 1 || enrollment?.status !== 'ACTIVE' || enrollment.certificateNo || enrollment.finalScore != null) reasons.push('التسجيل ملتبس أو مكتمل أو غير نشط')
  }
  if (!thesis.fileStorageKey || thesis.fileVersion < 1 || thesis.extractionStatus !== 'READY' || thesis.supervisorReadyVersion !== thesis.fileVersion) {
    reasons.push('النسخة الحالية ليست معالجة ومعتمدة الجاهزية')
  }
  if (!Object.hasOwn(defenseModes, thesis.defenseMode)) reasons.push('طريقة المناقشة غير معروفة')
  if (externalDefense(thesis.defenseMode) || thesis.defenseMeetingUrl) {
    try { const link = new URL(thesis.defenseMeetingUrl || ''); if (link.protocol !== 'https:' || link.username || link.password) throw Error('invalid') }
    catch { reasons.push('رابط الاجتماع غير آمن أو مفقود') }
  }
  if (thesis.defenseMode === 'ONSITE' && !thesis.defenseLocation?.trim()) reasons.push('مكان المناقشة الحضورية غير محدد')
  if (thesis.defenseStatus || thesis.defenseCompletedAt || thesis.defenseMinutes || thesis.defenseAttendance ||
      thesis.recordingData || thesis.recordingStorageKey || thesis.recordingUrl || thesis.recordingSize != null ||
      thesis.aiScore != null || thesis.aiRecommendation || thesis.defenseBreakdown != null || thesis.resultScore != null ||
      thesis.passed != null || thesis.writtenScore != null || thesis.writtenScoreCommitteeRecorded) reasons.push('توجد آثار مناقشة أو تقييم تاريخي؛ يلزم التحقق الفردي')
  const scope = { thesisId: thesis.id }
  const [sessions, messages, peers, signals, invites, fees, pending] = await Promise.all([
    tx.defenseSession.count({ where: scope }), tx.defenseMessage.count({ where: scope }),
    tx.defenseParticipant.count({ where: scope }), tx.defenseSignal.count({ where: scope }),
    tx.defenseGuestInvite.count({ where: scope }), tx.revenueShareTransaction.count({ where: { defenseThesisId: thesis.id } }),
    tx.thesisTopicRequest.count({ where: { changeFromThesisId: thesis.id, status: 'PENDING' } }),
  ])
  if (sessions) reasons.push('توجد محاولة مستقلة بالفعل')
  if (messages || peers || signals || invites) reasons.push('توجد رسائل أو اتصالات أو دعوات تاريخية؛ لا تُنقل تلقائياً')
  if (fees || thesis.agentMember) reasons.push('توجد مستحقات أو تمثيل وكالة يحتاج تسوية موثقة؛ لا تُنشأ رسوم جديدة')
  if (pending) reasons.push('يوجد طلب تغيير عنوان معلق')
  return { eligible: reasons.length === 0, reasons, revision: archiveHash([researchScopeRevision(thesis), date?.toISOString(),
    thesis.fileVersion, thesis.planVersion, thesis.defenseMode, thesis.defenseMeetingUrl, thesis.defenseLocation, sessions, messages, peers, signals, invites, fees, pending]),
    scheduledAt: date, fileVersion: thesis.fileVersion, mode: thesis.defenseMode }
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
        if (!session) {
          const thesis = await tx.thesisSubmission.findUnique({ where: { id: thesisId }, include: {
            admission: { select: { id: true, userId: true, programId: true, status: true, supervisorId: true, supervisionMode: true, supervisorAt: true } },
            user: { select: { id: true, name: true, email: true } },
          } })
          return { session: null, candidates: [], legacyAdoption: thesis ? await legacyAdoptionCheck(tx, thesis) : null }
        }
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
    if (body?.action === 'ADOPT_LEGACY_APPOINTMENT') {
      const thesisId = clean(body.thesisId), reason = clean(body.reason), revision = clean(body.revision)
      if (!thesisId || thesisId.length > 120 || !/^[a-f0-9]{64}$/.test(revision) || reason.length < 10 || reason.length > 2000 || body.confirmed !== true) {
        throw new ResearchError('أكد الموعد والتسجيل والنسخة وأدخل سبب التسوية', 400)
      }
      const result = await db.$transaction(async tx => {
        const thesis = await lockedResearch(tx, thesisId)
        const check = await legacyAdoptionCheck(tx, thesis)
        if (!check.eligible || check.revision !== revision) throw new ResearchError('تغيّر الموعد أو ظهرت آثار تاريخية؛ أعد المراجعة: ' + check.reasons.join('؛ '), 409)
        const session = await createScheduledDefenseSession(tx, thesis, actor.id)
        await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'ADOPT_LEGACY_DEFENSE_APPOINTMENT',
          entity: 'DefenseSession', entityId: session.id, details: JSON.stringify({ thesisId, admissionId: thesis.admissionId,
            fileVersion: thesis.fileVersion, planVersion: thesis.planVersion, scheduledAt: thesis.defenseDate, reason, revision, noNewFee: true }) } })
        return { sessionId: session.id }
      })
      return reply({ ok: true, ...result })
    }
    if (body?.action === 'REMIND_COMMITTEE') {
      const sessionId = clean(body.sessionId), committeeRevision = body.committeeRevision, lifecycleRevision = body.lifecycleRevision
      if (!sessionId || sessionId.length > 120 || !Number.isSafeInteger(committeeRevision) || committeeRevision < 1 ||
          !Number.isSafeInteger(lifecycleRevision) || lifecycleRevision < 0 || body.confirmed !== true) {
        throw new ResearchError('حدد الجلسة ومراجعتها وأكد التذكير', 400)
      }
      const result = await db.$transaction(async tx => {
        const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
        if (!anchor) throw new ResearchError('الجلسة غير موجودة', 404)
        await lockedResearch(tx, anchor.thesisId)
        const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: sessionSelect })
        if (!session || !reminderWindow(session) || session.committeeRevision !== committeeRevision || session.lifecycleRevision !== lifecycleRevision) {
          throw new ResearchError('التذكير للمحاولة الحالية خلال 24 ساعة قبل الموعد؛ حدّث الصفحة', 409)
        }
        const users = await tx.user.findMany({ where: { id: { in: session.members.map(m => m.userId) },
          status: 'ACTIVE', role: { in: ['ADMIN','SUPERVISOR'] } }, select: { id: true, role: true } })
        if (!users.length || !users.some(u => u.id === session.chairUserId)) throw new ResearchError('راجع حسابات اللجنة النشطة قبل إرسال التذكير', 409)
        const key = 'defense-committee-reminder:' + session.id + ':' + committeeRevision + ':' + lifecycleRevision + ':'
        let added = 0
        for (const user of users) {
          const exists = await tx.notificationOutbox.findUnique({ where: { idempotencyKey: key + user.id }, select: { id: true } })
          if (exists) continue
          // Generic wording contains no title, meeting credentials or private reason.
          const event = await enqueueOutbox(tx, { key: key + user.id, recipientUserId: user.id, kind: 'DEFENSE',
            title: 'تذكير بموعد مناقشة', body: 'راجع لوحة المناقشات للتحقق من موعدك وتعيينك الحالي ووقت الانضمام. لا يُعد هذا التذكير إثبات حضور.',
            link: committeeNoticeLink(user.role) })
          if (!event) throw Error('DEFENSE_COMMITTEE_REMINDER_NOT_SAVED')
          added++
        }
        if (added) await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name, action: 'REMIND_DEFENSE_COMMITTEE',
          entity: 'DefenseSession', entityId: session.id, details: JSON.stringify({ committeeRevision, lifecycleRevision, added }) } })
        return { added, duplicate: added === 0 }
      })
      return reply({ ok: true, ...result })
    }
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
        select: { id: true, name: true, role: true } })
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
      const removedIds = session.members.filter(m => !memberIds.includes(m.userId)).map(m => m.userId)
      const removedUsers = removedIds.length ? await tx.user.findMany({ where: { id: { in: removedIds }, status: 'ACTIVE',
        role: { in: ['ADMIN','SUPERVISOR'] } }, select: { id: true, role: true } }) : []
      for (const user of [...users, ...removedUsers]) {
        const removed = removedIds.includes(user.id)
        const event = await enqueueOutbox(tx, { key: 'defense-committee:' + sessionId + ':' + updated.committeeRevision + ':' + user.id,
          kind: 'DEFENSE', recipientUserId: user.id, title: 'تحديث تعيين لجنة المناقشة',
          body: removed ? 'تغيّر أحد تعييناتك في لجنة المناقشة. راجع لوحة المناقشات لمعرفة التعيينات النافذة.' :
            'حُدّث تعيينك في لجنة المناقشة. راجع لوحة المناقشات لمعرفة المحاولة والموعد وصلاحياتك الحالية.',
          link: committeeNoticeLink(user.role) })
        if (!event) throw Error('DEFENSE_COMMITTEE_NOTICE_NOT_SAVED')
      }
      return updated
    })
    return reply({ ok: true, ...result })
  } catch (error) { return fail(error) }
}
