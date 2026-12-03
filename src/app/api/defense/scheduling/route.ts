import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { cleanResearchText as clean, lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { currentDefenseSession, createScheduledDefenseSession, defenseReportGeneration } from '@/lib/defense-sessions'
import { defenseModes, externalDefense } from '@/lib/thesis-meeting'
import { defenseZoomUrl, parseDefenseZoomPasscode } from '@/lib/defense-zoom-sdk'
import { closeDefenseConnections } from '@/lib/defense-connection-evidence'
import { enqueueOutbox } from '@/lib/outbox'
import { validIncidentDisposition } from '@/lib/defense-incident-disposition'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })
const labels: Record<string, string> = { CANCEL: 'أُلغي موعد المناقشة', POSTPONE: 'تأجل موعد المناقشة', RESCHEDULE: 'حُدد موعد جديد للمناقشة' }
export async function POST(req: NextRequest) {
  try {
    const actor = await requireAdmin()
    const limited = enforceApiRateLimit(req, 'defense-scheduling', 30, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    const sessionId = clean(body?.sessionId), requestId = clean(body?.requestId), reason = clean(body?.reason), action = clean(body?.action)
    const revision = body?.lifecycleRevision, committeeRevision = body?.committeeRevision
    const incidentId = clean(body?.incidentId), incidentDisposition = clean(body?.incidentDisposition)
    if (Boolean(incidentId) !== Boolean(incidentDisposition) || incidentId.length > 120 || (incidentId && !['POSTPONE','CANCEL'].includes(action))) {
      throw new ResearchError('اربط الواقعة بتصنيفها وقرار التأجيل أو الإلغاء فقط', 400)
    }
    if (!sessionId || sessionId.length > 120 || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId) || !Object.hasOwn(labels, action) ||
        !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(committeeRevision) || committeeRevision < 0 ||
        reason.length < 10 || reason.length > 2000 || body?.confirmed !== true) {
      throw new ResearchError('حدد الإجراء والسبب وأكد القرار على المحاولة الحالية', 400)
    }
    let date: Date | null = null, mode: string | null = null, meetingUrl: string | null = null, location: string | null = null
    let zoomPasscode: string | null = null
    if (action === 'RESCHEDULE') {
      const rawDate = clean(body?.scheduledAt)
      date = new Date(rawDate)
      mode = clean(body?.mode)
      if (!rawDate || !Number.isFinite(date.getTime()) || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(rawDate) || !Object.hasOwn(defenseModes, mode)) {
        throw new ResearchError('حدد موعداً صريح التوقيت وطريقة المناقشة', 400)
      }
      const rawUrl = clean(body?.meetingUrl)
      if (rawUrl) {
        try {
          const parsed = new URL(rawUrl)
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password || rawUrl.length > 500) throw Error('invalid')
          meetingUrl = parsed.toString()
        } catch { throw new ResearchError('رابط الاجتماع الجديد يجب أن يكون HTTPS صالحاً', 400) }
      }
      location = clean(body?.location) || null
      if ((externalDefense(mode) && !meetingUrl) || (mode === 'ONSITE' && (!location || location.length > 500))) {
        throw new ResearchError('حدد الرابط أو الموقع حسب طريقة المناقشة', 400)
      }
      if (mode === 'ZOOM') {
        if (!defenseZoomUrl(meetingUrl)) throw new ResearchError('أدخل رابط Zoom صالحاً عبر HTTPS', 400)
        try { zoomPasscode = parseDefenseZoomPasscode(body?.zoomPasscode) }
        catch { throw new ResearchError('رمز مرور Zoom غير صالح', 400) }
      }
      if (mode === 'ONSITE') meetingUrl = null
      else location = null
    }
    const payloadHash = createHash('sha256').update(JSON.stringify([action, reason, revision, committeeRevision, date?.toISOString() ?? null, mode, meetingUrl, location, ...(zoomPasscode !== null ? [{ zoomPasscode }] : []), ...(incidentId ? [incidentId, incidentDisposition] : [])])).digest('hex')
    const result = await db.$transaction(async tx => {
      const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
      if (!anchor) throw new ResearchError('المحاولة غير موجودة', 404)
      const thesis = await lockedResearch(tx, anchor.thesisId)
      const session = await tx.defenseSession.findUnique({ where: { id: sessionId }, include: { members: { select: { userId: true } } } })
      if (!session) throw new ResearchError('المحاولة غير موجودة', 404)
      const prior = await tx.defenseScheduleDecision.findUnique({ where: { sessionId_requestId: { sessionId, requestId } } })
      if (prior) {
        if (prior.actorId !== actor.id || prior.payloadHash !== payloadHash) throw new ResearchError('معرف الطلب مستخدم لقرار مختلف', 409)
        return { decisionId: prior.id, newSessionId: prior.newSessionId, duplicate: true }
      }
      const latest = await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' }, select: { id: true } })
      const terminal = ['CANCELLED','POSTPONED'].includes(session.state)
      if (latest?.id !== session.id || thesis.status !== 'SCHEDULED' || !session.admissionId || session.admissionId !== thesis.admissionId ||
          thesis.admission?.userId !== thesis.userId || thesis.admission.status !== 'SCHEDULED' ||
          session.fileVersion !== thesis.fileVersion || session.planVersion !== thesis.planVersion ||
          session.reportGeneration !== defenseReportGeneration(thesis) || revision !== session.lifecycleRevision ||
          committeeRevision !== session.committeeRevision || (!terminal && !currentDefenseSession(session, thesis)) ||
          (terminal && (action !== 'RESCHEDULE' || thesis.defenseDate !== null))) {
        throw new ResearchError('تغيّرت المحاولة أو التسجيل أو النسخة؛ حدّث الصفحة', 409)
      }
      if (thesis.defenseCompletedAt || thesis.resultScore != null || thesis.passed != null ||
          (thesis.defenseStatus && thesis.defenseStatus !== 'IN_PROGRESS') || thesis.defenseMinutes || thesis.defenseAttendance ||
          thesis.recordingData || thesis.recordingStorageKey || thesis.recordingUrl || thesis.aiScore != null || thesis.aiRecommendation) {
        throw new ResearchError('توجد نتيجة أو مواد تاريخية غير مؤرشفة؛ يلزم مسار مراجعة مستقل لحمايتها', 409)
      }
      if (action === 'RESCHEDULE') {
        if (!date || !mode || date.getTime() <= Date.now()) throw new ResearchError('اختر موعداً جديداً في المستقبل', 400)
        if (session.state === 'IN_PROGRESS') throw new ResearchError('وثق تأجيل الجلسة الجارية أولاً؛ لا تُعد تشغيل تقييمها تلقائياً', 409)
        if (!thesis.fileStorageKey || thesis.extractionStatus !== 'READY' || thesis.supervisorReadyVersion !== thesis.fileVersion) {
          throw new ResearchError('تحتاج النسخة الحالية لاعتماد الجاهزية', 409)
        }
      }
      if (incidentId) {
        const incident = await tx.defenseIncident.findFirst({ where: { id: incidentId, sessionId,
          committeeRevision, lifecycleRevision: revision } })
        if (!incident || !validIncidentDisposition(incident, incidentDisposition) ||
            (incident.kind === 'STUDENT_NOT_PRESENT' && session.state !== 'SCHEDULED') ||
            await tx.defenseScheduleDecision.findUnique({ where: { incidentId }, select: { id: true } })) {
          throw new ResearchError('الواقعة لا تطابق المحاولة الحالية أو التصنيف أو سبق البت فيها', 409)
        }
      }
      if (session.feeTransactionId) {
        const fee = await tx.revenueShareTransaction.findUnique({ where: { id: session.feeTransactionId }, select: { defenseThesisId: true, type: true } })
        if (!fee || fee.defenseThesisId !== thesis.id || fee.type !== 'COMMITTEE_FEE') throw new ResearchError('راجع ارتباط مستحق الوكيل قبل القرار', 409)
      }
      const now = new Date()
      if (!terminal) {
        const state = action === 'CANCEL' ? 'CANCELLED' : action === 'POSTPONE' ? 'POSTPONED' : 'RESCHEDULED'
        await tx.defenseSession.update({ where: { id: session.id }, data: { state, closedAt: now, lifecycleRevision: { increment: 1 } } })
        await closeDefenseConnections(tx, session.id, state)
        await tx.defenseGuestInvite.updateMany({ where: { sessionId: session.id, revokedAt: null }, data: { revokedAt: now } })
      }
      // Keep the existing research/admission state. The latest attempt is the
      // authority for active scheduling; there is no way back through SCHEDULE.
      const updated = await tx.thesisSubmission.update({ where: { id: thesis.id }, data: {
        defenseDate: date, defenseMeetingUrl: meetingUrl, defenseLocation: location, defenseStatus: null,
        ...(mode ? { defenseMode: mode } : {}),
      } })
      const next = date ? await createScheduledDefenseSession(tx, updated, actor.id, {
        feeTransactionId: session.feeTransactionId, agentMemberSnapshot: session.agentMemberSnapshot ?? thesis.agentMember, zoomPasscode,
      }) : null
      const decision = await tx.defenseScheduleDecision.create({ data: {
        sessionId, requestId, action, reason, actorId: actor.id, actorName: actor.name || 'الإدارة',
        previousState: session.state, newSessionId: next?.id ?? null, payloadHash,
        incidentId: incidentId || null, incidentDisposition: incidentDisposition || null,
      } })
      await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name || 'الإدارة', action: 'DEFENSE_' + action,
        entity: 'DefenseSession', entityId: session.id, details: JSON.stringify({ decisionId: decision.id, newSessionId: next?.id ?? null, feeTransactionId: session.feeTransactionId, incidentId: incidentId || null, incidentDisposition: incidentDisposition || null }) } })
      // Do not disclose the administrative reason or old meeting credentials.
      const recipients = new Set([thesis.userId, ...session.members.map(m => m.userId), ...(thesis.admission.supervisorId ? [thesis.admission.supervisorId] : [])])
      for (const recipientUserId of recipients) {
        const event = await enqueueOutbox(tx, { key: 'defense-schedule:' + session.id + ':' + requestId + ':' + recipientUserId,
          kind: 'DEFENSE', title: labels[action], recipientUserId,
          body: recipientUserId === thesis.userId
            ? labels[action] + '. ' + (next ? 'الموعد الجديد: ' + next.scheduledAt.toISOString() + ' (UTC). راجع الموعد المحلي في المنصة. يلزم اعتماد اللجنة وإصدار دعوات جديدة.' : 'لا يوجد موعد نافذ حالياً؛ راجع الإدارة. لا يمثل هذا القرار نتيجة أكاديمية.')
            : 'حُدّث موعد إحدى المناقشات. راجع لوحة المناقشات للتحقق من التعيين والموعد النافذين وصلاحياتك الحالية.',
          link: recipientUserId === thesis.userId ? '/dashboard' : '/supervisor' })
        if (!event) throw Error('DEFENSE_SCHEDULE_NOTICE_NOT_SAVED')
      }
      return { decisionId: decision.id, newSessionId: next?.id ?? null, duplicate: false }
    })
    return reply({ ok: true, ...result })
  } catch (error) {
    if (error instanceof ResearchError) return reply({ error: error.message }, error.status)
    if (error instanceof Error && ['UNAUTHORIZED','FORBIDDEN'].includes(error.message)) return reply({ error: 'صلاحيات الإدارة مطلوبة' }, 403)
    console.error('defense scheduling operation failed')
    return reply({ error: 'تعذر تنفيذ قرار الموعد' }, 500)
  }
}


export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const thesisId = clean(req.nextUrl.searchParams.get('thesisId'))
    const requested = Number(req.nextUrl.searchParams.get('page') || 1)
    if (!thesisId || thesisId.length > 120 || !Number.isSafeInteger(requested) || requested < 1 || requested > 100000) {
      return reply({ error: 'حدد البحث والصفحة' }, 400)
    }
    return reply(await db.$transaction(async tx => {
      const total = await tx.defenseSession.count({ where: { thesisId } })
      const page = Math.min(requested, Math.max(1, Math.ceil(total / 10)))
      const attempts = await tx.defenseSession.findMany({ where: { thesisId }, orderBy: { attempt: 'desc' }, skip: (page - 1) * 10, take: 10,
        select: { id: true, attempt: true, state: true, scheduledAt: true, closedAt: true, mode: true,
          scheduleDecisions: { orderBy: { createdAt: 'asc' }, select: { id: true, action: true, reason: true, actorName: true, createdAt: true, incidentId: true, incidentDisposition: true } } },
      })
      return { total, page, attempts: attempts.map(({ scheduleDecisions, ...item }) => ({ ...item, decisions: scheduleDecisions })) }
    }, { isolationLevel: 'RepeatableRead' }))
  } catch (error) {
    if (error instanceof Error && ['UNAUTHORIZED','FORBIDDEN'].includes(error.message)) return reply({ error: 'صلاحيات الإدارة مطلوبة' }, 403)
    return reply({ error: 'تعذر تحميل سجل المواعيد' }, 500)
  }
}
