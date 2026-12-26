import { researchEnrollmentLinkConflict } from '@/lib/thesis-enrollment-link'
import { NextRequest, NextResponse } from 'next/server'
import { thesisHistoryLinks, thesisHistorySelect } from '@/lib/thesis-file-history'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { enqueueOutbox } from '@/lib/outbox'
import { readThesisDeadline, thesisDeadlineError } from '@/lib/thesis-deadline'
import { thesisGate } from '@/lib/progression'
import { graduationResearchRequirement, readEnrollmentSnapshot } from '@/lib/rules-snapshot'
import type { Prisma } from '@prisma/client'
import { getServiceFlow } from '@/lib/service-flows'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import { canChangeUploadedThesisTitle, thesisTitleOfferScope } from '@/lib/thesis-title-change-policy'
import { captureLegacyPlan, recordSubmittedPlan, matchesPlanVersion } from '@/lib/thesis-plan-history'

function jsonArray(value: unknown, fallback: any[] = []) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return Array.isArray(parsed) ? parsed : fallback
    } catch {
      return fallback
    }
  }
  return fallback
}

function isStudyAdmission(admission: any) {
  if (!admission?.programId) return false
  const flow = getServiceFlow(admission.programRef?.slug)
  return flow ? flow.isStudyProgram : admission.programRef?.category !== 'SERVICE'
}

const SUBMISSION_ADMISSION_STATUSES = ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED']
type ThesisClient = typeof db | Prisma.TransactionClient

async function studyAdmissions(userId: string) {
  // Match the linked account, not an email shared with an older application.
  // Keep all study admissions for detecting an ambiguous unlinked legacy thesis.
  const admissions = (await db.admissionApplication.findMany({
    where: { userId, status: { not: 'REJECTED' } },
    orderBy: { createdAt: 'desc' },
    include: {
      programRef: { select: { id: true, slug: true, category: true, semestersCount: true, titleAr: true } },
      supervisor: { select: { name: true } },
    },
  })).filter(isStudyAdmission)
  const choices: Array<{ admission: (typeof admissions)[number]; enrollment: { id: string; status: string; certificateNo: string | null }; ambiguousRegistration: boolean }> = []
  for (const admission of admissions) {
    if (!admission.programId) continue
    const enrollment = await db.enrollment.findUnique({
      where: { userId_programId: { userId, programId: admission.programId } },
      select: { id: true, status: true, certificateNo: true, admissionId: true },
    })
    if (!enrollment || researchEnrollmentLinkConflict(enrollment, admission.id) || !['ACTIVE', 'COMPLETED'].includes(enrollment.status)) continue
    // No-research registrations are never offered in the research selector.
    // Keep unresolved historical registrations readable; their submission
    // gate fails closed until an academic snapshot can be verified.
    if (graduationResearchRequirement(await readEnrollmentSnapshot(db, enrollment.id)) === false) continue
    choices.push({ admission, enrollment, ambiguousRegistration: admissions.filter(row => row.programId === admission.programId).length !== 1 })
  }
  // Prefer an active registration when no explicit choice is supplied.
  choices.sort((a, b) => Number(b.enrollment.status === 'ACTIVE') - Number(a.enrollment.status === 'ACTIVE'))
  return { choices, allowLegacyAdoption: admissions.length === 1 && choices.length === 1 }
}

type StudyChoice = Awaited<ReturnType<typeof studyAdmissions>>['choices'][number]
async function submissionGate(userId: string, choice: StudyChoice) {
  const { admission, enrollment } = choice
  if (choice.ambiguousRegistration) return { required: true, open: false, reasons: ['يوجد أكثر من طلب التحاق لنفس البرنامج؛ راجع الإدارة لتحديد التسجيل الأصلي'], cumulative: null }
  if (enrollment.status !== 'ACTIVE' || enrollment.certificateNo || !SUBMISSION_ADMISSION_STATUSES.includes(admission.status)) {
    return { required: true, open: false, reasons: ['تسليم البحث متاح بعد التسجيل النهائي وللتسجيلات النشطة فقط'], cumulative: null }
  }
  return thesisGate(db, { id: enrollment.id, userId, programId: admission.programId! },
    admission.programRef || {}, { forSubmission: true })
}

function mapThesisPlan(guide: any) {
  if (!guide) return null
  return {
    id: guide.id,
    title: guide.title,
    overview: guide.overview,
    objectives: jsonArray(guide.objectives),
    sections: jsonArray(guide.sections),
    activities: jsonArray(guide.activities),
    discussionQuestions: jsonArray(guide.discussionQuestions),
    updatedAt: guide.updatedAt,
  }
}

const studentThesisSelect = {
  id: true,
  userId: true,
  admissionId: true,
  title: true,
  abstract: true,
  planVersion: true,
  fileNote: true,
  reviewNote: true,
  reviewNotes: { where: { visibleToStudent: true }, orderBy: { createdAt: 'desc' }, take: 10 },
  status: true,
  defenseDate: true,
  committee: true,
  agentMember: true,
  defenseMeetingUrl: true, defenseMode: true, defenseLocation: true, defenseAttendance: true,
  defenseSessions: { orderBy: { attempt: 'desc' as const }, take: 1, select: { id: true, state: true, outcomeDecisions: { orderBy: { createdAt: 'asc' as const }, select: { kind: true, phase: true, studentInstructions: true, fileVersion: true, createdAt: true } } } },
        revisionRequestedVersion: true, writtenScore: true, writtenScoreCommitteeRecorded: true, fileVersion: true, supervisorReadyVersion: true, versions: thesisHistorySelect,
  defenseStatus: true,
  aiScore: true,
  aiRecommendation: true,
  defenseCompletedAt: true,
  defenseMinutes: true,
  recordingMime: true,
  recordingSize: true,
  recordingDurationSec: true,
  recordingStorageKey: true,
  resultScore: true,
  passed: true,
  extractionStatus: true,
  extractionError: true, extractionPagesDone: true, extractionTotalPages: true,
  pageCount: true,
  wordCount: true,
  digest: true,
  extractedAt: true,
  fileName: true,
  fileMime: true,
  fileSize: true,
  fileStorageKey: true,
  createdAt: true,
  updatedAt: true,
} as const

async function findThesisForAdmission(client: ThesisClient, userId: string, admissionId: string, allowLegacyAdoption: boolean) {
  const thesis = await client.thesisSubmission.findFirst({
    where: { userId, admissionId },
    orderBy: { createdAt: 'desc' },
    select: studentThesisSelect,
  })
  if (thesis) return { thesis, ambiguousLegacy: false }
  const legacyRows = await client.thesisSubmission.findMany({
    where: { userId, admissionId: null }, orderBy: { createdAt: 'desc' }, take: 2, select: studentThesisSelect,
  })
  if (!legacyRows.length) return { thesis: null, ambiguousLegacy: false }
  if (!allowLegacyAdoption || legacyRows.length !== 1) return { thesis: null, ambiguousLegacy: true }
  const legacy = legacyRows[0]
  const admission = await client.admissionApplication.findUnique({ where: { id: admissionId }, select: { userId: true, createdAt: true } })
  // A later admission is not proof of the old thesis's original registration.
  if (!admission || admission.userId !== userId || admission.createdAt > legacy.createdAt) return { thesis: null, ambiguousLegacy: true }
  // A read never changes academic history; the scoped submission adopts it atomically.
  return { thesis: legacy, ambiguousLegacy: false }
}

// GET /api/thesis — بحث التخرج الخاص بالمستخدم + بيانات طلب الالتحاق والمهلة
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ thesis: null, admission: null })
    const { choices, allowLegacyAdoption } = await studyAdmissions(user.id)
    const requested = req.nextUrl.searchParams.get('admissionId')
    const choice = requested ? choices.find(c => c.admission.id === requested) : choices[0]
    if (requested && !choice) return NextResponse.json({ error: 'طلب الالتحاق لا يخص تسجيلك الدراسي' }, { status: 404 })
    const admission = choice?.admission || null
    const resolved = admission ? await findThesisForAdmission(db, user.id, admission.id, allowLegacyAdoption) : { thesis: null, ambiguousLegacy: false }
    const thesis = resolved.thesis
    const gate = choice ? await submissionGate(user.id, choice) : null
    if (gate && resolved.ambiguousLegacy) {
      gate.open = false
      gate.reasons = ['يوجد بحث تاريخي غير مربوط ببرنامج محدد؛ راجع الإدارة لتحديد تسجيله الصحيح', ...gate.reasons]
    }
    const unresolvedTitle = admission?.programId ? await db.thesisTopicRequest.findFirst({ where: { userId: user.id, programId: admission.programId, admissionId: null }, select: { id: true } }) : null
    const titleScopeClear = Boolean(admission?.programId && choice && !unresolvedTitle && !choice.ambiguousRegistration)
    // Show only this admission's title records, even if a historical request
    // blocks changes until an administrator has resolved its scope.
    const [topics, titleRequests] = admission?.programId ? await Promise.all([
      db.thesisTopic.findMany({
        where: { programId: admission.programId, status: 'APPROVED' },
        select: { id: true, title: true, description: true, methodology: true, source: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      db.thesisTopicRequest.findMany({
        where: { userId: user.id, programId: admission.programId, admissionId: admission.id },
        select: { id: true, proposedTitle: true, rationale: true, status: true, adminNote: true, createdAt: true, reviewedAt: true, mandatoryPolicyRef: true, mandatoryRevokedAt: true, mandatoryRevocationReason: true, changeFromThesisId: true, changeFromFileVersion: true, changeFromTitle: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
      }),
    ]) : [[], []]
    const offerScope = thesis && thesis.admissionId !== admission?.id ? null : thesisTitleOfferScope(thesis)
    const titleSuggestions = admission?.programId && offerScope ? await db.thesisTitleSuggestion.findMany({
      where: { admissionId: admission.id, userId: user.id, programId: admission.programId, status: 'OFFERED', ...offerScope },
      select: { id: true, title: true, rationale: true, proposedByName: true, proposedByRole: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 30,
    }) : []
    const thesisPlan = admission?.programId
      ? mapThesisPlan(await db.programStudyGuide.findFirst({
          where: { programId: admission.programId, semester: 3, status: 'PUBLISHED' },
          orderBy: { updatedAt: 'desc' },
        }))
      : null
    const deadline = admission && choice ? await readThesisDeadline(db, admission, choice.enrollment.id) : null
    const extensionWhere = admission?.thesisDeadline && choice ? { admissionId: admission.id, enrollmentId: choice.enrollment.id, userId: user.id } : null
    const extensionSelect = { id: true, status: true, requestedDays: true, reason: true, grantedDays: true, validUntil: true, adminNote: true, createdAt: true, decidedAt: true } as const
    const [pendingExtension, recentExtensions] = extensionWhere ? await Promise.all([
      db.thesisExtensionRequest.findFirst({ where: { ...extensionWhere, status: 'PENDING' }, select: extensionSelect }),
      db.thesisExtensionRequest.findMany({ where: extensionWhere, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 10, select: extensionSelect }),
    ]) : [null, []] as const
    const extensionRequests = pendingExtension ? [pendingExtension, ...recentExtensions.filter(item => item.id !== pendingExtension.id)].slice(0, 10) : recentExtensions
    const safeThesis = thesis ? {
      ...thesis, recordingStorageKey: undefined, versions: thesisHistoryLinks(thesis.versions || []),
      // Managed Zoom credentials are issued only by the attempt-scoped join endpoint.
      defenseMeetingUrl: thesis.defenseMode === 'ZOOM' && thesis.defenseSessions?.length ? null : thesis.defenseMeetingUrl,
      fileUrl: thesis.fileStorageKey ? getStorageDownloadPathForKey(thesis.fileStorageKey) : null,
      downloadUrl: thesis.fileStorageKey ? getStorageDownloadPathForKey(thesis.fileStorageKey) : null,
      recordingUrl: !thesis.defenseSessions?.length && (thesis.recordingStorageKey || thesis.recordingSize)
        ? '/api/admin/defense-recording?' + new URLSearchParams({ thesisId: thesis.id }) : null,
    } : null
    return NextResponse.json({
      thesis: safeThesis,
      thesisPlan,
      thesisGate: gate,
      deadline,
      extensionRequests,
      topics,
      titleRequests,
      titleSuggestions,
      titleScopeClear,
      canRequestUploadedTitleChange: Boolean(titleScopeClear && gate?.open && thesis?.admissionId === admission?.id && canChangeUploadedThesisTitle(thesis)),
      admissions: choices.map(({ admission: a, enrollment }) => ({ id: a.id, reference: a.reference, programId: a.programId, programTitle: a.programRef?.titleAr || a.program, enrollmentStatus: enrollment.status })),
      admission: admission
        ? {
            id: admission.id,
            reference: admission.reference,
            program: { titleAr: admission.programRef?.titleAr || admission.program },
            programId: admission.programId,
            enrollmentId: choice?.enrollment.id,
            status: admission.status,
            approvedAt: admission.approvedAt,
            thesisDeadline: admission.thesisDeadline,
            supervisorName: (admission as any).supervisor?.name || null,
          }
        : null,
    })
  } catch (e) {
    console.error('thesis GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل بيانات بحث التخرج' }, { status: 500 })
  }
}

// POST /api/thesis — تسليم بحث التخرج (العنوان + الملخص)
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    if (user.role !== 'STUDENT') return NextResponse.json({ error: 'تسليم البحث متاح للطالب صاحب التسجيل فقط' }, { status: 403 })
    const { title, abstract, fileNote, stage, admissionId, topicRequestId, planVersion, fileVersion, thesisId } = await req.json()
    const requestedStage = String(stage || 'FINAL').toUpperCase()
    if (!['PLAN', 'FINAL'].includes(requestedStage)) {
      return NextResponse.json({ error: 'مرحلة تسليم غير صحيحة' }, { status: 400 })
    }
    if (typeof title !== 'string' || !title.trim() || typeof abstract !== 'string' || abstract.trim().length < 50) {
      return NextResponse.json({ error: 'عنوان البحث وملخص لا يقل عن 50 حرفاً مطلوبان' }, { status: 400 })
    }
    const { choices, allowLegacyAdoption } = await studyAdmissions(user.id)
    if (!admissionId && choices.length > 1) return NextResponse.json({ error: 'حدد التسجيل الدراسي الذي يخصه البحث' }, { status: 409 })
    const choice = admissionId ? choices.find(c => c.admission.id === admissionId) : choices[0]
    if (!choice) return NextResponse.json({ error: 'تسليم البحث متاح بعد التسجيل النهائي في البرنامج' }, { status: 403 })
    const { admission, enrollment } = choice
    const gate = await submissionGate(user.id, choice)
    if (!gate.open) return NextResponse.json({ error: gate.reasons[0] || 'شروط التأهل غير مكتملة', code: 'THESIS_GATE_CLOSED', reasons: gate.reasons }, { status: 403 })

    const nextStatus = requestedStage === 'PLAN' ? 'PLAN_SUBMITTED' : 'SUBMITTED'
    const submission = await db.$transaction(async tx => {
      // Serialize the first submission and later revisions for this admission.
      // No uniqueness migration or destructive backfill of historical theses.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AdmissionApplication" WHERE "id" = ${admission.id} AND "userId" = ${user.id} FOR UPDATE`
      if (locked.length !== 1) return { error: 'تعذر التحقق من التسجيل', status: 409 } as const
      const current = await tx.admissionApplication.findUnique({ where: { id: admission.id }, select: { id: true, userId: true, programId: true, status: true, supervisorId: true, thesisDeadline: true } })
      await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollment.id} FOR UPDATE`
      const active = await tx.enrollment.findUnique({ where: { userId_programId: { userId: user.id, programId: admission.programId! } }, select: { id: true, status: true, certificateNo: true, admissionId: true } })
      if (!current || current.userId !== user.id || current.programId !== admission.programId ||
          !SUBMISSION_ADMISSION_STATUSES.includes(current.status) || !active || active.id !== enrollment.id || researchEnrollmentLinkConflict(active, admission.id) || active.status !== 'ACTIVE' || active.certificateNo) {
        return { error: 'تغيّرت حالة التسجيل؛ أعد تحميل الصفحة', status: 409 } as const
      }
      const registrations = await tx.admissionApplication.count({ where: { userId: user.id, programId: admission.programId!, status: { not: 'REJECTED' } } })
      if (registrations !== 1) return { error: 'يوجد أكثر من طلب التحاق لنفس البرنامج؛ راجع الإدارة لتحديد التسجيل الأصلي', status: 409 } as const
      const resolved = await findThesisForAdmission(tx, user.id, admission.id, allowLegacyAdoption)
      if (resolved.ambiguousLegacy) return { error: 'يوجد بحث تاريخي غير مربوط بهذا التسجيل؛ راجع الإدارة', status: 409 } as const
      const existing = resolved.thesis
      if (existing && ['SCHEDULED', 'RESULT_APPROVED'].includes(existing.status)) {
        return { error: 'بحثك قيد المناقشة أو تم اعتماد نتيجته — لا يمكن التعديل الآن', status: 409 } as const
      }
      if (requestedStage === 'FINAL' && (!existing || !['PLAN_APPROVED', 'FINAL_NEEDS_REVISION'].includes(existing.status))) {
        return { error: 'لا يمكن تسليم البحث النهائي قبل اعتماد خطة البحث', status: 403 } as const
      }
      if (requestedStage === 'PLAN' && !matchesPlanVersion(existing?.planVersion ?? 0, planVersion)) return { error: 'تغيّرت مراجعة الخطة؛ أعد تحميل الصفحة قبل التسليم', status: 409 } as const
      if (requestedStage === 'PLAN' && existing && !['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(existing.status)) {
        return { error: 'لا يمكن إعادة تسليم الخطة إلا إذا طلبت الإدارة تعديلها', status: 403 } as const
      }
      const values = {
        title: title.trim().slice(0, 300),
        abstract: abstract.trim().slice(0, 4000),
        fileNote: typeof fileNote === 'string' ? fileNote.trim().slice(0, 600) || null : null,
        reviewNote: null, status: nextStatus,
      }
      const mandatoryTitle = await tx.thesisTopicRequest.findFirst({
        where: { userId: user.id, programId: admission.programId!, admissionId: admission.id, mandatoryPolicyRef: { not: null }, mandatoryRevokedAt: null },
        select: { proposedTitle: true, id: true, status: true },
      })
      if (mandatoryTitle && (mandatoryTitle.status !== 'APPROVED' || mandatoryTitle.proposedTitle !== values.title || (requestedStage === 'PLAN' && !existing && topicRequestId !== mandatoryTitle.id))) {
        return { error: 'يجب الالتزام بالعنوان المعتمد في القرار الأكاديمي النافذ', status: 409 } as const
      }
      if (requestedStage === 'PLAN') {
        // Previously submitted plans keep their existing title. A first plan
        // or a changed title must use the latest formally approved request.
        const needsTitleApproval = !existing || existing.title !== values.title
        if (needsTitleApproval && existing?.fileStorageKey) return { error: 'لا يمكن تغيير عنوان بحث له ملف مرفوع قبل حفظ نسخته السابقة؛ راجع الإدارة', status: 409 } as const
        if (needsTitleApproval || topicRequestId) {
          if (choices.filter(c => c.admission.programId === admission.programId).length !== 1) {
            return { error: 'يوجد أكثر من طلب التحاق لنفس البرنامج؛ راجع الإدارة لربط العنوان الصحيح', status: 409 } as const
          }
          const unresolved = await tx.thesisTopicRequest.findFirst({ where: { userId: user.id, programId: admission.programId!, admissionId: null }, select: { id: true } })
          if (unresolved) return { error: 'يوجد طلب عنوان تاريخي يحتاج ربطه بالتسجيل من الإدارة', status: 409 } as const
          const approved = await tx.thesisTopicRequest.findFirst({
            where: { userId: user.id, programId: admission.programId!, admissionId: admission.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { id: true, status: true, proposedTitle: true },
          })
          if (!approved || approved.status !== 'APPROVED' || approved.id !== topicRequestId || approved.proposedTitle !== values.title) {
            return { error: 'اعتمد عنوان البحث أولاً ثم أرسل الخطة بالعنوان المعتمد', status: 409 } as const
          }
        }
      }
      if (requestedStage === 'FINAL') {
        if (thesisId !== existing!.id || !Number.isSafeInteger(fileVersion) || fileVersion !== existing!.fileVersion) {
          return { error: 'تغيّرت نسخة البحث؛ حدّث الصفحة وراجع الملف قبل تأكيد تسليمه', status: 409 } as const
        }
        const deadline = await readThesisDeadline(tx, current, active.id)
        if (deadline.expired) return { error: thesisDeadlineError, status: 409 } as const
        if (existing!.title !== values.title) return { error: 'عنوان البحث المعتمد لا يتغير عند التسليم النهائي؛ اطلب تعديل الخطة من الإدارة', status: 409 } as const
        if (existing!.revisionRequestedVersion != null && existing!.fileVersion <= existing!.revisionRequestedVersion) {
          return { error: 'ارفع النسخة المعدّلة قبل إعادة التسليم', status: 409 } as const
        }
        if (!existing!.fileStorageKey) return { error: 'ارفع ملف البحث النهائي قبل تسليمه للمراجعة', status: 409 } as const
      }
      let thesis
      if (existing) await captureLegacyPlan(tx, existing)
      const planChange = requestedStage === 'PLAN' ? { planVersion: (existing?.planVersion ?? 0) + 1 } : {}
      if (existing) {
        const updated = await tx.thesisSubmission.updateMany({
          where: { id: existing.id, userId: user.id, admissionId: existing.admissionId, status: existing.status,
            ...(requestedStage === 'FINAL' ? { fileVersion } : {}),
            ...(existing.updatedAt ? { updatedAt: existing.updatedAt } : {}) },
          data: { ...values, ...planChange, admissionId: admission.id },
        })
        if (updated.count !== 1) return { error: 'تغيّرت حالة البحث؛ أعد تحميل الصفحة', status: 409 } as const
        thesis = await tx.thesisSubmission.findFirst({ where: { id: existing.id, userId: user.id, admissionId: admission.id } })
      } else {
        thesis = await tx.thesisSubmission.create({ data: { ...values, ...planChange, userId: user.id, admissionId: admission.id } })
      }
      if (!thesis) throw new Error('THESIS_SCOPE_CONFLICT')
      if (requestedStage === 'PLAN') await recordSubmittedPlan(tx, thesis, user.id, topicRequestId)
      if (current.status === 'SUPERVISOR_ASSIGNED') {
        await tx.admissionApplication.update({ where: { id: admission.id }, data: { status: 'THESIS' } })
      }
      if (requestedStage === 'FINAL') {
        const key = 'thesis-final-submitted:' + thesis.id + ':' + thesis.fileVersion
        const progPart = admission.program ? ` في برنامج «${admission.program}»` : ''
        const adminEvent = {
          kind: 'THESIS',
          title: 'تسليم بحث تخرج نهائي للمراجعة',
          body: `سلّم الطالب ${user.name} النسخة النهائية (#${thesis.fileVersion}) لبحث «${thesis.title}»${progPart} — بانتظار المراجعة.`,
        }
        const supEvent = { kind: 'THESIS', title: 'تسليم بحث تخرج نهائي للمراجعة', body: 'سُلّمت نسخة بحث للمراجعة. راجع التعيينات والملفات النافذة داخل المنصة.' }
        if (current.supervisorId && !(await enqueueOutbox(tx, { ...supEvent, key: key + ':supervisor', recipientUserId: current.supervisorId, link: '/supervisor' }))) throw Error('THESIS_SUBMISSION_NOTICE_NOT_SAVED')
        if (!(await enqueueOutbox(tx, { ...adminEvent, key: key + ':admins', recipientRole: 'ADMINS', link: '/admin?tab=thesis' }))) throw Error('THESIS_SUBMISSION_NOTICE_NOT_SAVED')
      }
      const studentNotice = await enqueueOutbox(tx,{
        key:(requestedStage==='PLAN'?'thesis-plan-submitted:'+thesis.id+':'+thesis.planVersion:'thesis-final-submitted:'+thesis.id+':'+thesis.fileVersion)+':student',
        kind:'THESIS',recipientUserId:user.id,title:requestedStage==='PLAN'?'تم استلام خطة بحث التخرج':'تم استلام بحث التخرج النهائي',
        body:'تم استلام تسليمك للمراجعة الأكاديمية. تابع حالة تسجيلك ونسختك عبر لوحة الطالب.',link:'/dashboard?tab=thesis'})
      if(!studentNotice) throw Error('THESIS_SUBMISSION_NOTICE_NOT_SAVED')
      return { thesis } as const
    })
    if ('error' in submission) return NextResponse.json({ error: submission.error }, { status: submission.status })
    const { thesis } = submission
    await audit({ id: user.id, name: user.name }, 'SUBMIT_THESIS', 'ThesisSubmission', thesis.id, thesis.title)
    return NextResponse.json({ ok: true, thesis })
  } catch (e) {
    console.error('thesis POST error:', e)
    return NextResponse.json({ error: 'تعذر تسليم البحث' }, { status: 500 })
  }
}
