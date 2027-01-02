import { researchEnrollmentLinkConflict } from '@/lib/thesis-enrollment-link'
import { defenseModes, externalDefense, validCommitteeScore } from '@/lib/thesis-meeting'
import { defenseZoomUrl, parseDefenseZoomPasscode } from '@/lib/defense-zoom-sdk'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { thesisHistoryLinks, thesisHistorySelect } from '@/lib/thesis-file-history'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { getSettings } from '@/lib/settings'
import { registerGraduationRequest } from '@/lib/enrollment-completion'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import { matchesPlanVersion } from '@/lib/thesis-plan-history'
import { lockedResearch, decideResearchPlan, ResearchError } from '@/lib/thesis-supervision'
import { createScheduledDefenseSession, currentDefenseSession, defenseReportGeneration } from '@/lib/defense-sessions'
import { MEMBER_RUBRIC_VERSION, eligibleDefenseEvaluators, aggregateMemberEvaluations } from '@/lib/defense-member-rubric'
import { archiveHash } from '@/lib/defense-archive'
import { enqueueOutbox } from '@/lib/outbox'
import { getServiceFlow } from '@/lib/service-flows'

export const dynamic = 'force-dynamic'

// GET /api/admin/thesis — كل أبحاث التخرج (لجدولة المناقشات واللجان)
export async function GET(req?: NextRequest) {
  try {
    await requireAdmin()
    const params = req?.nextUrl.searchParams ?? new URLSearchParams()
    if (params.has('minutesFor')) {
      const thesis = await db.thesisSubmission.findUnique({ where: { id: params.get('minutesFor') || '' }, select: { defenseMinutes: true } })
      return thesis ? NextResponse.json(thesis) : NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })
    }
    if (params.get('choices') === 'agencies') {
      const agencies = await db.agentApplication.findMany({ where: { kind: 'AGENCY', status: 'APPROVED' },
        select: { id: true, orgName: true, country: true, contractNo: true }, orderBy: [{ orgName: 'asc' }, { id: 'asc' }] })
      return NextResponse.json({ agencies })
    }
    const requestedPage = Number(params.get('page') ?? 1)
    const pageSize = Number(params.get('pageSize') ?? 60)
    const status = params.get('status') ?? 'ALL'
    const statuses = ['ALL', 'ACTIVE', 'PLAN_SUBMITTED', 'PLAN_NEEDS_REVISION', 'PLAN_APPROVED', 'FINAL_NEEDS_REVISION', 'NEEDS_REVISION', 'SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED']
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 || !statuses.includes(status)) {
      return NextResponse.json({ error: 'معايير عرض الأبحاث غير صالحة' }, { status: 400 })
    }
    // Match the previous Arabic UI normalization; use literal substring search.
    const search = (params.get('q') || '').slice(0, 200).toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, '').replace(/[إأآا]/g, 'ا')
      .replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim()
    const diacritics = '[\u064B-\u065F\u0670]'
    const statusFilter = status === 'ALL' ? Prisma.sql`TRUE`
      : status === 'ACTIVE' ? Prisma.sql`t.status <> 'RESULT_APPROVED'` : Prisma.sql`t.status = ${status}`
    const searchFilter = !search ? Prisma.sql`TRUE` : Prisma.sql`EXISTS (
      SELECT 1 FROM unnest(ARRAY[t.title, t.abstract, t.status, u.name, u.email, a.program, a.reference]) AS candidate(value)
      WHERE strpos(translate(regexp_replace(lower(coalesce(candidate.value, '')), ${diacritics}, '', 'g'), 'إأآاىة', 'اااايه'), ${search}) > 0
    )`
    const from = Prisma.sql`FROM "ThesisSubmission" t
      LEFT JOIN "User" u ON u.id = t."userId"
      LEFT JOIN "AdmissionApplication" a ON a.id = t."admissionId"
      WHERE (${statusFilter}) AND (${searchFilter})`
    // Count and read from a single database snapshot; fetch only the page.
    const { rows, pagination } = await db.$transaction(async tx => {
      const grouped = await tx.thesisSubmission.groupBy({ by: ['status'], _count: { _all: true } })
      const total = grouped.reduce((sum, item) => sum + item._count._all, 0)
      const approved = grouped.find(item => item.status === 'RESULT_APPROVED')?._count._all ?? 0
      const scheduled = grouped.find(item => item.status === 'SCHEDULED')?._count._all ?? 0
      const [count] = await tx.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count ${from}`
      const filtered = count?.count ?? 0
      const page = Math.min(requestedPage, Math.max(1, Math.ceil(filtered / pageSize)))
      const ids = await tx.$queryRaw<{ id: string }[]>`SELECT t.id ${from}
        ORDER BY t."createdAt" DESC, t.id DESC OFFSET ${(page - 1) * pageSize} LIMIT ${pageSize}`
      const rows = await tx.thesisSubmission.findMany({
        where: { id: { in: ids.map(row => row.id) } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
        id: true,
        title: true,
        abstract: true,
        planVersion: true,
        status: true,
        defenseDate: true,
        committee: true,
        agentMember: true,
        defenseMeetingUrl: true, defenseMode: true, defenseLocation: true, defenseAttendance: true,
        defenseSessions: { orderBy: { attempt: 'desc' }, take: 1, select: { id: true, state: true, fileVersion: true, evaluationPolicy: true, evaluationApproval: { select: { score: true } }, outcomeDecisions: { select: { kind: true, phase: true } } } },
        writtenScore: true, writtenScoreCommitteeRecorded: true, fileVersion: true, supervisorReadyVersion: true, versions: thesisHistorySelect,
        defenseStatus: true,
        reviewNote: true,
        reviewNotes: { orderBy: { createdAt: 'desc' }, take: 10 },
        fileStorageKey: true,
        fileUrl: true,
        recordingStorageKey: true,
        recordingUrl: true,
        extractionStatus: true,
        extractionError: true,
        pageCount: true,
        wordCount: true,
        digest: true,
        defenseBreakdown: true,
        aiScore: true,
        aiRecommendation: true,
        defenseMinutes: true,
        recordingSize: true,
        recordingDurationSec: true,
        resultScore: true,
        passed: true,
        createdAt: true,
        updatedAt: true,
        user: { select: { id: true, name: true, email: true, country: true } },
        admission: { select: { id: true, reference: true, program: true, status: true, approvedAt: true, thesisDeadline: true } },
        },
      })
      return { rows, pagination: { total, filtered, page, pageSize, active: total - approved, scheduled, approved } }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
    const theses = rows.map((t) => {
      const { fileStorageKey, recordingStorageKey, fileUrl: _legacyFileUrl, recordingUrl: _legacyRecordingUrl, ...safe } = t
      return {
        ...safe, versions: thesisHistoryLinks(t.versions),
        fileUrl: fileStorageKey ? getStorageDownloadPathForKey(fileStorageKey) : null,
        downloadUrl: fileStorageKey ? getStorageDownloadPathForKey(fileStorageKey) : null,
        recordingUrl: (recordingStorageKey || _legacyRecordingUrl || t.recordingSize) ? '/api/admin/defense-recording?' + new URLSearchParams({ thesisId: t.id }) : null,
        abstract: t.abstract?.length > 700 ? `${t.abstract.slice(0, 700)}...` : t.abstract,
        aiRecommendation: t.aiRecommendation?.length && t.aiRecommendation.length > 900 ? `${t.aiRecommendation.slice(0, 900)}...` : t.aiRecommendation,
        defenseMinutes: t.defenseMinutes?.length && t.defenseMinutes.length > 2500 ? `${t.defenseMinutes.slice(0, 2500)}...` : t.defenseMinutes,
        hasRecording: !!t.recordingSize,
        // مهم: لا نعيد recordingData هنا لأنه فيديو Base64 ثقيل جداً ويؤخر فتح تبويب الإدارة.
      }
    })
    return NextResponse.json({ theses, pagination })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin thesis GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الأبحاث' }, { status: 500 })
  }
}

// رابط اجتماع خارجي للمناقشة (Zoom/Meet…): فارغ = إزالة، وإلا http(s) صالح فقط
function parseDefenseMeetingUrl(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  const value = String(raw ?? '').trim().slice(0, 500)
  if (!value) return { ok: true, value: null }
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false }
    return { ok: true, value: url.toString() }
  } catch {
    return { ok: false }
  }
}

// Apply one registration/award guard to initial scheduling and every result,
// including historical attempts without a managed committee session.
async function requireMutableDefenseRegistration(tx: Prisma.TransactionClient,
  current: Awaited<ReturnType<typeof lockedResearch>>, action: 'SCHEDULE' | 'RESULT' | 'LEGACY_LINK') {
  const admission = current.admission
  const allowed = action === 'SCHEDULE' ? ['THESIS', 'SUPERVISOR_ASSIGNED'] : ['SCHEDULED']
  if (!current.admissionId || !admission?.programId || admission.userId !== current.userId || !allowed.includes(admission.status)) {
    throw new ResearchError('يلزم تسجيل دراسي نشط ومحدد بالحالة الصحيحة؛ لا يمكن تعديل سجل خريج أو بحث تاريخي غير مربوط', 409)
  }
  const programId = admission.programId
  const program = await tx.program.findUnique({ where: { id: programId }, select: { category: true, slug: true } })
  if (!program || program.category === 'SERVICE' || getServiceFlow(program.slug)?.isStudyProgram === false) {
    throw new ResearchError('هذا التسجيل ليس برنامجاً دراسياً',409)
  }
  const anchor = await tx.enrollment.findUnique({ where: { userId_programId: { userId: current.userId, programId } }, select: { id: true } })
  if (!anchor) throw new ResearchError('التسجيل الدراسي غير موجود',409)
  await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${anchor.id} FOR UPDATE`
  const enrollment = await tx.enrollment.findUnique({ where: { id: anchor.id }, select: { id: true, status: true, certificateNo: true, finalScore: true, admissionId: true } })
  const registrations = await tx.admissionApplication.count({ where: { userId: current.userId, programId, status: { not: 'REJECTED' } } })
  const award = await tx.certificate.findFirst({ where: { OR: [{ enrollmentId: anchor.id }, { admissionId: current.admissionId, type: 'PROGRAM_COMPLETION' }] }, select: { id: true } })
  const graduation = await tx.graduationRequest.findUnique({ where: { enrollmentId: anchor.id }, select: { status: true, certificateId: true } })
  if (!enrollment || enrollment.status !== 'ACTIVE' || researchEnrollmentLinkConflict(enrollment, current.admissionId) || enrollment.certificateNo || enrollment.finalScore != null ||
      registrations !== 1 || award || graduation?.status === 'ISSUED' || graduation?.certificateId) {
    throw new ResearchError('التسجيل غير نشط أو ملتبس أو له نتيجة تخرج محفوظة؛ لا يمكن تغييرها',409)
  }

}

// PATCH /api/admin/thesis — جدولة مناقشة (لجنة + تاريخ) أو اعتماد النتيجة
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const { id, action, defenseDate, committee, agentMember, agencyId, resultScore, passed, reviewNote, defenseMeetingUrl, defenseMode = 'ACADEMY', defenseLocation, fileVersion, writtenScore, defenseAttendance, defenseMinutes, planVersion, sessionId, previousMinutes, zoomPasscode } = await req.json()
    const safeReviewNote = String(reviewNote || '').trim().slice(0, 2000)
    const thesis = await db.thesisSubmission.findUnique({
      where: { id },
      include: { user: { select: { id: true, name: true, email: true, country: true } } },
    })
    if (!thesis) return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })

    const conflict = () => NextResponse.json({ error: 'تغيّرت حالة البحث؛ حدّث الصفحة وراجع النسخة الحالية' }, { status: 409 })
    if (action === 'APPROVE_PLAN' || action === 'REQUEST_PLAN_REVISION') {
      const approving = action === 'APPROVE_PLAN'
      const allowed = approving ? ['PLAN_SUBMITTED'] : ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION']
      if (!allowed.includes(thesis.status)) return NextResponse.json({ error: 'حالة البحث لا تسمح بمراجعة الخطة' }, { status: 400 })
      if (!matchesPlanVersion(thesis.planVersion, planVersion)) return conflict()
      if (!approving && thesis.planVersion > 0 && !safeReviewNote) return NextResponse.json({ error: 'اكتب سبب طلب تعديل الخطة' }, { status: 400 })
      const updated = await db.$transaction(async tx => {
        const current = await lockedResearch(tx, id)
        if (current.admissionId !== thesis.admissionId || current.userId !== thesis.userId ||
            current.status !== thesis.status || current.planVersion !== thesis.planVersion ||
            current.updatedAt.getTime() !== thesis.updatedAt.getTime()) return null
        return decideResearchPlan(tx, admin, current, action, planVersion, safeReviewNote)
      })
      if (!updated) return conflict()
      return NextResponse.json({ ok: true, thesis: updated })
    }

    if (action === 'REPROCESS') {
      if (thesis.extractionStatus !== 'FAILED' || !thesis.fileStorageKey || !Number.isSafeInteger(fileVersion) || fileVersion !== thesis.fileVersion) return conflict()
      const { processThesisStep } = await import('@/lib/thesis-processor')
      const result = await processThesisStep(id, true, admin.id, fileVersion)
      if ('locked' in result) return conflict()
      await audit(admin, 'REPROCESS_THESIS', 'ThesisSubmission', id, thesis.title)
      return NextResponse.json({ ok: true })
    }

    if (action === 'REQUEST_FINAL_REVISION') {
      // A scheduled defense must not be silently cancelled by a revision request.
      // Only the pre-scheduling workflow exposes this action in the admin UI.
      if (!['SUBMITTED', 'FINAL_NEEDS_REVISION'].includes(thesis.status) || !Number.isInteger(fileVersion) || fileVersion !== thesis.fileVersion) return conflict()
      const updated = await db.$transaction(async tx => {
        const current = await lockedResearch(tx,id)
        if (current.admissionId !== thesis.admissionId || current.userId !== thesis.userId ||
            !['SUBMITTED','FINAL_NEEDS_REVISION'].includes(current.status) || current.fileVersion !== fileVersion) {
          throw new ResearchError('تغيّرت نسخة البحث أو نطاقه',409)
        }
        const requestedVersion = current.status === 'FINAL_NEEDS_REVISION'
          ? current.revisionRequestedVersion ?? current.fileVersion : current.fileVersion
        if (current.status === 'FINAL_NEEDS_REVISION' && current.revisionRequestedVersion === requestedVersion &&
            (current.reviewNote || '') === safeReviewNote) return current
        const saved = await tx.thesisSubmission.update({ where:{id},
          data:{status:'FINAL_NEEDS_REVISION',supervisorReadyVersion:null,revisionRequestedVersion:requestedVersion,
            reviewNote:safeReviewNote || null,reviewedAt:new Date()} })
        const decision = await tx.thesisReviewNote.create({data:{thesisId:id,stage:'FINAL',
          action:'REQUEST_FINAL_REVISION',note:safeReviewNote || 'البحث النهائي يحتاج تعديلًا',
          authorId:admin.id,authorName:admin.name || 'الإدارة',visibleToStudent:true}})
        const notice = await enqueueOutbox(tx,{key:'thesis-admin-final-revision:'+id+':'+fileVersion+':'+decision.id,
          kind:'THESIS',recipientUserId:current.userId,title:'البحث النهائي يحتاج تعديلًا',
          body:'راجع ملاحظات تعديل البحث في تسجيلك الدراسي عبر لوحة الطالب.',link:'/dashboard'})
        if(!notice) throw Error('THESIS_REVISION_NOTICE_NOT_SAVED')
        return saved
      })
      await audit(admin, 'REQUEST_THESIS_FINAL_REVISION', 'ThesisSubmission', id, thesis.title)
      return NextResponse.json({ ok: true, thesis: updated })
    }

    // جدولة المناقشة أمام لجنة متخصصة
    if (action === 'SCHEDULE') {
      let committeeList: string[] = []
      try { committeeList = JSON.parse(committee || '[]') } catch (error) { console.warn('Failed to parse thesis defense committee JSON.', error) }
      if (thesis.status !== 'SUBMITTED') return conflict()
      if (!thesis.fileStorageKey || thesis.extractionStatus !== 'READY' || thesis.supervisorReadyVersion !== thesis.fileVersion || fileVersion !== thesis.fileVersion) {
        return NextResponse.json({ error: 'أكمل تحليل النسخة واعتماد جاهزيتها قبل جدولة المناقشة' }, { status: 409 })
      }
      if (!Array.isArray(committeeList)) committeeList = []
      committeeList = committeeList.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim()).slice(0, 6)
      if (!committeeList.length || !defenseDate || !Number.isFinite(new Date(defenseDate).getTime())) {
        return NextResponse.json({ error: 'تاريخ المناقشة وأعضاء اللجنة مطلوبون' }, { status: 400 })
      }
      const scheduledAt = new Date(defenseDate)
      if (scheduledAt.getTime() <= Date.now()) return NextResponse.json({ error: 'حدد موعداً مستقبلياً للمناقشة' }, { status: 400 })
      if (typeof defenseMode !== 'string' || !Object.hasOwn(defenseModes, defenseMode)) {
        return NextResponse.json({ error: 'اختر طريقة مناقشة صالحة' }, { status: 400 })
      }
      const link = parseDefenseMeetingUrl(defenseMeetingUrl ?? thesis.defenseMeetingUrl)
      const location = String(defenseLocation || '').trim().slice(0, 500)
      if (!link.ok || (externalDefense(defenseMode) && !link.value) || (defenseMode === 'ONSITE' && !location)) {
        return NextResponse.json({ error: 'أدخل رابط الاجتماع أو مكان المناقشة بحسب الطريقة المختارة' }, { status: 400 })
      }
      if (defenseMode === 'ZOOM' && !defenseZoomUrl(link.value)) throw new ResearchError('أدخل رابط Zoom صالحاً عبر HTTPS', 400)
      let passcode: string | null = null
      try { if (defenseMode === 'ZOOM') passcode = parseDefenseZoomPasscode(zoomPasscode) }
      catch { throw new ResearchError('رمز مرور Zoom غير صالح', 400) }
      const member = String(agentMember || '').trim()
      if (member ? typeof agencyId !== 'string' || !agencyId.trim() : !!agencyId) {
        throw new ResearchError('حدد الوكالة المعتمدة واسم العضو الممثل لها معًا', 400)
      }
      const settings = member ? await getSettings() : null
      const updated = await db.$transaction(async tx => {
        // Use the same lock order as title decisions. Neither scheduling nor
        // approval may overtake a pending post-upload title change.
        const current = await lockedResearch(tx, id)
        if (current.admissionId !== thesis.admissionId || current.userId !== thesis.userId ||
            current.status !== 'SUBMITTED' || current.fileVersion !== fileVersion ||
            current.extractionStatus !== 'READY' || current.supervisorReadyVersion !== fileVersion ||
            !current.fileStorageKey || current.defenseStatus || current.defenseCompletedAt ||
            current.resultScore != null || current.passed != null) throw new ResearchError('تغيّرت حالة البحث أو نسخته', 409)
        await requireMutableDefenseRegistration(tx, current, 'SCHEDULE')
        if (scheduledAt.getTime() <= Date.now()) throw new ResearchError('حدد موعداً مستقبلياً للمناقشة', 400)
        const pending = await tx.thesisTopicRequest.findFirst({
          where: { admissionId: current.admissionId!, userId: current.userId, changeFromThesisId: id, status: 'PENDING' },
          select: { id: true },
        })
        if (pending) throw new Error('THESIS_TITLE_CHANGE_PENDING')
        if (await tx.defenseSession.findFirst({ where: { thesisId: id }, select: { id: true } })) {
          throw new ResearchError('استخدم إعادة جدولة المحاولة السابقة؛ لا تنشئ رسماً أو موعداً أولياً جديداً', 409)
        }
        const scheduled = await tx.thesisSubmission.update({
          where: { id, status: 'SUBMITTED', extractionStatus: 'READY', supervisorReadyVersion: fileVersion, fileVersion },
          data: { status: 'SCHEDULED', defenseDate: scheduledAt, committee: JSON.stringify(committeeList),
            agentMember: member || null, defenseMode, defenseLocation: defenseMode === 'ONSITE' ? location : null,
            defenseMeetingUrl: defenseMode === 'ONSITE' ? null : link.value },
        })
        const admissionChanged = await tx.admissionApplication.updateMany({
          where: { id: current.admissionId!, userId: current.userId, status: current.admission!.status }, data: { status: 'SCHEDULED' },
        })
        if (admissionChanged.count !== 1) throw new ResearchError('تغيّرت حالة التسجيل', 409)
        let feeTransactionId: string | null = null
        if (member && settings) {
          const [agent] = await tx.$queryRaw<{ id: string; committeeFee: number | null }[]>
            `SELECT id, "committeeFee" FROM "AgentApplication" WHERE id = ${agencyId} AND kind = 'AGENCY' AND status = 'APPROVED' FOR SHARE`
          if (!agent) throw new ResearchError('الوكالة المحددة غير معتمدة؛ حدّث القائمة', 409)
          const amount = agent.committeeFee ?? Number(settings.COMMITTEE_MEMBER_FEE || '100')
          if (!Number.isFinite(amount) || amount < 0) throw new ResearchError('قيمة مستحق اللجنة غير صالحة', 409)
          const fee = await tx.revenueShareTransaction.create({ data: {
            agentId: agent.id, defenseThesisId: id, type: 'COMMITTEE_FEE', description: `مشاركة في لجنة مناقشة بحث «${thesis.title.slice(0, 60)}»`,
            amount, dueDate: new Date(Date.now() + 14 * 86400000),
            programCountry: thesis.user.country || null,
          }, select: { id: true } })
          feeTransactionId = fee.id
        }
        const session = await createScheduledDefenseSession(tx, scheduled, admin.id, { feeTransactionId, agentMemberSnapshot: member || null, zoomPasscode: passcode })
        const notice = await enqueueOutbox(tx, { key: 'defense-initial-schedule:' + session.id + ':' + scheduled.userId,
          kind: 'DEFENSE', recipientUserId: scheduled.userId, title: 'تم تحديد موعد مناقشتك',
          body: 'تم تحديد موعد لمناقشة بحثك. الموعد: ' + session.scheduledAt.toISOString() + ' (UTC). راجع تسجيلك الدراسي في لوحة الطالب للتحقق من الموعد المحلي وأعضاء اللجنة وطريقة الانضمام. لا تعتمد على روابط قديمة.',
          link: '/dashboard' })
        if (!notice) throw Error('DEFENSE_INITIAL_NOTICE_NOT_SAVED')
        return scheduled
      })
      await audit(admin, 'SCHEDULE_DEFENSE', 'ThesisSubmission', id, `${thesis.title} — ${defenseDate}`)
      return NextResponse.json({ ok: true, thesis: updated })
    }

    // ضبط/تحديث رابط الاجتماع الخارجي للمناقشة بدون إعادة جدولة (لا إشعارات ولا رسوم)
    if (action === 'SET_DEFENSE_MEETING_URL') {
      const parsed = parseDefenseMeetingUrl(defenseMeetingUrl)
      if (!parsed.ok) return NextResponse.json({ error: 'رابط الاجتماع الخارجي غير صالح — يجب أن يبدأ بـ https' }, { status: 400 })
      if (externalDefense(thesis.defenseMode) && !parsed.value) return NextResponse.json({ error: 'رابط الاجتماع مطلوب لهذه المناقشة' }, { status: 400 })
      const updated = await db.$transaction(async tx => {
        const current = await lockedResearch(tx, id)
        const session = await tx.defenseSession.findFirst({ where: { thesisId: id }, orderBy: { attempt: 'desc' } })
        if (current.defenseMode === 'ZOOM' && !defenseZoomUrl(parsed.value)) throw new ResearchError('أدخل رابط الانضمام إلى اجتماع Zoom بصيغة https://zoom.us/j/ ورقم الاجتماع', 400)
        if (session) {
          if (session.id !== sessionId || !currentDefenseSession(session, current)) throw new ResearchError('حدد المحاولة الحالية قبل تحديث الرابط', 409)
          await tx.defenseSession.update({ where: { id: session.id }, data: { meetingUrl: parsed.value,
            ...(session.meetingUrl !== parsed.value ? { zoomPasscode: null } : {}) } })
        } else {
          if (sessionId) throw new ResearchError('المحاولة غير متاحة', 409)
          if (current.status !== 'SCHEDULED' || !current.defenseDate || current.defenseDate.getTime() <= Date.now() ||
              current.defenseStatus || current.defenseCompletedAt || current.resultScore != null ||
              current.passed != null || current.writtenScore != null || current.writtenScoreCommitteeRecorded) {
            throw new ResearchError('يمكن تصحيح رابط الموعد التاريخي فقط قبل مناقشة مجدولة لم تُسجّل لها نتيجة', 409)
          }
          await requireMutableDefenseRegistration(tx, current, 'LEGACY_LINK')
        }
        if (externalDefense(current.defenseMode) && !parsed.value) throw new ResearchError('رابط الاجتماع مطلوب لهذه المناقشة', 400)
        if (current.defenseMeetingUrl === parsed.value) return current
        const saved = await tx.thesisSubmission.update({ where: { id, status: current.status, defenseMode: current.defenseMode }, data: { defenseMeetingUrl: parsed.value } })
        const event = await tx.auditLog.create({ data:{actorId:admin.id,actorName:admin.name || 'الإدارة',
          action:'CHANGE_DEFENSE_MEETING_LINK',entity:'ThesisSubmission',entityId:id,details:'تحديث بيانات رابط المناقشة'} })
        const notice = await enqueueOutbox(tx,{key:'defense-link:'+id+':'+event.id,kind:'DEFENSE',
          recipientUserId:current.userId,title:'تحديث بيانات اجتماع المناقشة',
          body:'راجع تسجيلك الدراسي في لوحة الطالب للتحقق من رابط الاجتماع النافذ. لا تستخدم الروابط القديمة.',link:'/dashboard'})
        if(!notice) throw Error('DEFENSE_LINK_NOTICE_NOT_SAVED')
        return saved
      })
      await audit(admin, 'SET_DEFENSE_MEETING_URL', 'ThesisSubmission', id, parsed.value ? 'تم ضبط رابط اجتماع خارجي' : 'أزيل رابط الاجتماع الخارجي')
      return NextResponse.json({ ok: true, thesis: updated })
    }

    // اعتماد نتيجة المناقشة
    if (action === 'RESULT') {
      if (thesis.status !== 'SCHEDULED' || !Number.isInteger(fileVersion) || fileVersion !== thesis.fileVersion) return conflict()
      if (!validCommitteeScore(resultScore) || !validCommitteeScore(writtenScore) || typeof passed !== 'boolean') {
        return NextResponse.json({ error: 'درجتا البحث والمناقشة من 0 إلى 100 وقرار اللجنة مطلوبة' }, { status: 400 })
      }
      const updated = await db.$transaction(async tx => {
        const current = await lockedResearch(tx, id)
        if (current.status !== 'SCHEDULED' || current.fileVersion !== fileVersion || current.admissionId !== thesis.admissionId) throw new ResearchError('تغيّرت نسخة البحث', 409)
        await requireMutableDefenseRegistration(tx, current, 'RESULT')
        if (current.resultScore != null || current.passed != null) throw new ResearchError('توجد نتيجة سابقة؛ يلزم مراجعة مستقلة', 409)
        const session = await tx.defenseSession.findFirst({ where: { thesisId: id }, orderBy: { attempt: 'desc' }, include: { attendanceEvents: true, members: true, memberEvaluations: true, evaluationApproval: true, outcomeDecisions: true } })
        let attendance = String(defenseAttendance || '').trim().slice(0, 1000)
        let minutes = current.defenseMinutes || ''
        if (session) {
          if (session.id !== sessionId || session.state !== 'COMPLETED' || !session.startedAt || !session.endedAt ||
              session.admissionId !== current.admissionId || session.fileVersion !== current.fileVersion || session.planVersion !== current.planVersion ||
              session.scheduledAt.getTime() !== current.defenseDate?.getTime() || current.defenseStatus !== 'COMPLETED' ||
              !session.attendanceEvents.some(event => event.phase === 'START' && event.committeeRevision === session.committeeRevision) ||
              !session.attendanceEvents.some(event => event.phase === 'END' && event.committeeRevision === session.committeeRevision)) {
            throw new ResearchError('أكمل الجلسة البشرية المحددة ووثّق النصاب قبل اعتماد النتيجة', 409)
          }
          if (session.outcomeDecisions.length) throw new ResearchError('أكمل مسار القرار الموثق لهذه المحاولة بدلاً من اعتماد نتيجة مباشرة',409)
          if (session.evaluationPolicy) {
            if (current.admission?.userId !== current.userId || current.admission.status !== 'SCHEDULED' ||
                !current.defenseCompletedAt || session.endedAt < session.startedAt || session.title !== current.title ||
                session.reportGeneration !== defenseReportGeneration(current) || session.mode !== current.defenseMode ||
                session.meetingUrl !== current.defenseMeetingUrl || session.location !== current.defenseLocation) {
              throw new ResearchError('تغيّر تسجيل البحث أو بيانات النسخة التي نوقشت؛ راجع المحاولة والتقييم المعتمد',409)
            }
            // Match the reopening path's certificate and registration guard.
            // A completed/issued historical award must never be rewritten by
            // a pending managed result, even if attendance and marks match.
            if (current.resultScore != null || current.passed != null ||
                current.writtenScore != null || current.writtenScoreCommitteeRecorded) {
              throw new ResearchError('التسجيل غير محدد أو توجد نتيجة سابقة؛ يلزم مراجعة مستقلة',409)
            }
            const approval = session.evaluationApproval
            const aggregate = aggregateMemberEvaluations(eligibleDefenseEvaluators(session),session.memberEvaluations,session.committeeRevision,session.lifecycleRevision)
            if (session.evaluationPolicy !== MEMBER_RUBRIC_VERSION || !approval || !aggregate || approval.rubricVersion !== MEMBER_RUBRIC_VERSION ||
                approval.committeeRevision !== session.committeeRevision || approval.lifecycleRevision !== session.lifecycleRevision ||
                JSON.stringify(approval.evaluationIds) !== JSON.stringify(aggregate.evaluationIds) || approval.score !== aggregate.score || resultScore !== aggregate.score) {
              throw new ResearchError('يلزم اعتماد تقييمات أعضاء اللجنة والدرجة المجمعة المطابقة قبل تسجيل النتيجة',409)
            }
          }
          attendance = current.defenseAttendance || ''
          minutes = session.attendanceEvents.find(event => event.phase === 'END')?.minutes || ''
        } else if (typeof defenseMinutes === 'string' && defenseMinutes !== minutes) {
          // A legacy client can send an abbreviated list preview. Edits require the full original.
          if ((previousMinutes ?? '') !== minutes) throw new ResearchError('تغيّر محضر المناقشة؛ أعد فتح النموذج لمراجعته كاملاً', 409)
          minutes = defenseMinutes.trim()
          if (minutes.length > 12000) throw new ResearchError('الحد الأقصى للمحضر المعدل 12000 حرف', 400)
        }
        if (!attendance || !minutes) throw new ResearchError('أدخل أسماء الحاضرين ومحضر المناقشة', 400)
        if (session?.evaluationPolicy === MEMBER_RUBRIC_VERSION && session.evaluationApproval) {
          await tx.defenseOutcomeDecision.create({ data: {
            sessionId:session.id,phase:'DECISION',kind:passed?'PASSED':'NOT_PASSED',requestId:'final-result-'+session.id,
            payloadHash:archiveHash([session.id,fileVersion,writtenScore,resultScore,passed,safeReviewNote]),
            fileVersion,planVersion:session.planVersion,committeeRevision:session.committeeRevision,lifecycleRevision:session.lifecycleRevision,
            defenseScore:resultScore,writtenScore,evaluationApprovalId:session.evaluationApproval.id,reason:safeReviewNote,
            studentInstructions:passed?'تم اعتماد اجتياز المناقشة؛ يخضع التخرج لشروط البرنامج.':'تم اعتماد عدم اجتياز المناقشة؛ راجع الإدارة.',
            attendanceSnapshot:attendance,minutesSnapshot:minutes,actorId:admin.id,actorName:admin.name||'الإدارة',
          } })
        }
        const result = await tx.thesisSubmission.update({
          where: { id, status: 'SCHEDULED', fileVersion },
          data: { status: 'RESULT_APPROVED', defenseStatus: 'COMPLETED', defenseCompletedAt: current.defenseCompletedAt || new Date(),
            writtenScore, writtenScoreCommitteeRecorded: true, resultScore, passed, defenseAttendance: attendance, defenseMinutes: minutes, reviewedAt: new Date() },
        })
        const admissionChanged = await tx.admissionApplication.updateMany({
          where: { id: current.admissionId!, userId: current.userId, status: 'SCHEDULED' }, data: { status: 'RESULT_APPROVED' },
        })
        if (admissionChanged.count !== 1) throw new ResearchError('تغيّرت حالة التسجيل', 409)
        await tx.thesisReviewNote.create({ data: { thesisId: id, stage: 'RESULT', action: 'RESULT_NOTE', authorId: admin.id,
          authorName: admin.name, note: `البحث المكتوب: ${writtenScore}/100، المناقشة: ${resultScore}/100. ${safeReviewNote}` } })
        const notice = await enqueueOutbox(tx, {
          key: 'defense-final-result:' + (session?.id || 'legacy:'+id+':'+fileVersion) + ':' + current.userId,
          kind: 'DEFENSE', recipientUserId: current.userId, title: 'اعتماد نتيجة المناقشة',
          body: 'اعتُمدت نتيجة مناقشة بحثك. راجع تسجيلك الدراسي المحدد في لوحة الطالب للاطلاع على القرار والدرجات. اجتياز المناقشة لا يعني إصدار شهادة التخرج.',
          link: '/dashboard' })
        if (!notice) throw Error('DEFENSE_RESULT_NOTICE_NOT_SAVED')
        return { thesis: result }
      })
      if (thesis.admissionId) {
        if (passed) {
          const admission = await db.admissionApplication.findUnique({
            where: { id: thesis.admissionId },
            select: { programId: true, userId: true },
          })
          if (admission?.programId && admission.userId) {
            // Research approval refreshes the graduation transaction; the
            // certificate itself waits for the stored administrative
            // approval and the issuance-time re-check.
            await registerGraduationRequest({
              userId: admission.userId,
              programId: admission.programId,
              admissionId: thesis.admissionId,
            }).catch((error) => {
              console.error('Thesis graduation request registration failed:', error)
            })
          }
        }
      }
      await audit(admin, 'APPROVE_RESULT', 'ThesisSubmission', id, `${thesis.title} — ${resultScore} ${passed ? 'ناجح' : 'غير مجتاز'}`)
      return NextResponse.json({ ok: true, thesis: updated.thesis })
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    if (e instanceof ResearchError) return NextResponse.json({ error: e.message }, { status: e.status })
    if (e?.message === 'THESIS_PLAN_SCOPE_CONFLICT') return NextResponse.json({ error: 'تغيّرت مراجعة الخطة؛ حدّث الصفحة' }, { status: 409 })
    if (e?.message === 'THESIS_TITLE_CHANGE_PENDING') return NextResponse.json({ error: 'يجب البت في طلب تغيير عنوان البحث قبل جدولة المناقشة' }, { status: 409 })
    if (e?.message === 'THESIS_TITLE_SCOPE_CONFLICT') return NextResponse.json({ error: 'تغيّر تسجيل البحث؛ حدّث الصفحة' }, { status: 409 })
    if (e?.code === 'P2025') return NextResponse.json({ error: 'تغيّرت حالة البحث؛ حدّث الصفحة' }, { status: 409 })
    console.error('admin thesis PATCH error:', e)
    return NextResponse.json({ error: 'تعذر التحديث' }, { status: 500 })
  }
}
