import { researchEnrollmentLinkConflict } from '@/lib/thesis-enrollment-link'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireSupervisor } from '@/lib/supervisor-scope'
import { hasDelegatedTitleAuthority, isMandatoryThesisTitle } from '@/lib/thesis-title-authority'
import { decideMandatoryThesisTitle } from '@/lib/thesis-mandatory-title'
import { reviewThesisTitleRequest } from '@/lib/thesis-title-review'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { getServiceFlow } from '@/lib/service-flows'
import { enqueueOutbox } from '@/lib/outbox'
import { graduationResearchRequirement, readEnrollmentSnapshot } from '@/lib/rules-snapshot'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import { matchesUploadedTitleChange, thesisTitleOfferScope } from '@/lib/thesis-title-change-policy'

export const dynamic = 'force-dynamic'
const clean = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const activeStatuses = ['SUPERVISOR_ASSIGNED', 'THESIS']

export async function GET(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const admissionId = clean(req.nextUrl.searchParams.get('admissionId'), 120)
    const reference = clean(req.nextUrl.searchParams.get('reference'), 120)
    if (!admissionId && (!reference || actor.role !== 'ADMIN')) return NextResponse.json({ error: 'حدد التسجيل' }, { status: 400 })
    const admission = await db.admissionApplication.findFirst({
      where: { ...(admissionId ? { id: admissionId } : { reference }), ...(actor.role === 'ADMIN' ? {} : { supervisorId: actor.id }) },
      select: { id: true, reference: true, fullName: true, program: true, programId: true, userId: true, status: true,
        supervisorId: true, supervisorAt: true, titleApprovalSupervisorId: true, titleApprovalGrantedAt: true,
        supervisor: { select: { name: true, role: true, status: true } } },
    })
    if (!admission?.userId || !admission.programId) return NextResponse.json({ error: 'التسجيل غير متاح ضمن صلاحياتك' }, { status: 404 })
    const where = { admissionId: admission.id, userId: admission.userId, programId: admission.programId }
    const enrollment = await db.enrollment.findUnique({ where: { userId_programId: { userId: admission.userId, programId: admission.programId } }, select: { id: true, status: true, certificateNo: true, admissionId: true } })
    const researchRequired = enrollment ? graduationResearchRequirement(await readEnrollmentSnapshot(db, enrollment.id)) : null
    const registrations = await db.admissionApplication.count({ where: { userId: admission.userId, programId: admission.programId, status: { not: 'REJECTED' } } })
    const canInitiateResearch = registrations === 1 && researchRequired === true && enrollment?.status === 'ACTIVE' && !researchEnrollmentLinkConflict(enrollment, admission.id) && !enrollment.certificateNo && activeStatuses.includes(admission.status)
    const [suggestions, requests, thesis, legacyTitle, legacyThesis] = await Promise.all([
      db.thesisTitleSuggestion.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50 }),
      db.thesisTopicRequest.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 }),
      db.thesisSubmission.findFirst({ where: { admissionId: admission.id, userId: admission.userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
      db.thesisTopicRequest.findFirst({ where: { userId: admission.userId, programId: admission.programId, admissionId: null }, select: { id: true } }),
      db.thesisSubmission.findFirst({ where: { userId: admission.userId, admissionId: null }, select: { id: true } }),
    ])
    return NextResponse.json({ admission: { id: admission.id, reference: admission.reference, fullName: admission.fullName, program: admission.program,
      status: admission.status, supervisorName: admission.supervisor?.name || null },
      isAdmin: actor.role === 'ADMIN', actorId: actor.id,
      delegated: hasDelegatedTitleAuthority(admission, admission.supervisorId || ''),
      researchRequired, canInitiateResearch, ambiguousRegistration: registrations !== 1,
      canDelegate: canInitiateResearch && admission.supervisor?.role === 'SUPERVISOR' && admission.supervisor.status === 'ACTIVE',
      canReview: canInitiateResearch && (actor.role === 'ADMIN' || hasDelegatedTitleAuthority(admission, actor.id)), suggestions, requests,
      research: thesis ? { id: thesis.id, title: thesis.title, status: thesis.status, fileVersion: thesis.fileVersion, downloadUrl: thesis.fileStorageKey ? getStorageDownloadPathForKey(thesis.fileStorageKey) : null } : null,
      canApproveUploadedChange: canInitiateResearch && Boolean(thesis && requests[0]?.changeFromThesisId && matchesUploadedTitleChange(thesis, requests[0])),
      offerScope: canInitiateResearch ? thesisTitleOfferScope(thesis) : null,
      canAssignMandatory: canInitiateResearch && actor.role === 'ADMIN' && activeStatuses.includes(admission.status) && !thesis && !legacyTitle && !legacyThesis && !['PENDING', 'APPROVED'].includes(requests[0]?.status || ''),
      canRevokeMandatory: registrations === 1 && enrollment?.status === 'ACTIVE' && !researchEnrollmentLinkConflict(enrollment, admission.id) && !enrollment.certificateNo && actor.role === 'ADMIN' && activeStatuses.includes(admission.status) && isMandatoryThesisTitle(requests[0]) && !['SCHEDULED', 'RESULT_APPROVED'].includes(thesis?.status || ''),
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإشراف مطلوبة' }, { status: 403 })
    console.error('staff title scope', error)
    return NextResponse.json({ error: 'تعذر تحميل عناوين التسجيل' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireSupervisor()
    const limited = enforceApiRateLimit(req, 'staff-thesis-titles', 20, 60_000, actor.id)
    if (limited) return limited
    const body = await req.json().catch(() => null)
    if (body?.action === 'REVIEW') return await reviewThesisTitleRequest(actor, body)
    const admissionId = clean(body?.admissionId, 120)
    const action = body?.action
    const rationale = clean(body?.rationale, 1500)
    const title = clean(body?.title, 260)
    if (!admissionId || !['SUGGEST', 'WITHDRAW', 'SET_DELEGATION', 'ASSIGN_MANDATORY', 'REVOKE_MANDATORY'].includes(action) || rationale.length < 10 ||
        (action === 'SUGGEST' && !title) || (action === 'SET_DELEGATION' && typeof body.enabled !== 'boolean')) {
      return NextResponse.json({ error: 'حدد الإجراء والتسجيل واكتب سببًا واضحًا' }, { status: 400 })
    }
    if (['SET_DELEGATION', 'ASSIGN_MANDATORY', 'REVOKE_MANDATORY'].includes(action) && actor.role !== 'ADMIN') return NextResponse.json({ error: 'التفويض من صلاحيات الإدارة وحدها' }, { status: 403 })
    const result = await db.$transaction(async tx => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE`
      if (locked.length !== 1) return { error: 'التسجيل غير موجود', status: 404 } as const
      const admission = await tx.admissionApplication.findUnique({
        where: { id: admissionId },
        select: { id: true, userId: true, programId: true, status: true, supervisorId: true, reference: true,
          programRef: { select: { slug: true, category: true, semestersCount: true } }, supervisor: { select: { role: true, status: true } } },
      })
      if (!admission?.userId || !admission.programId || !admission.programRef ||
          (actor.role !== 'ADMIN' && admission.supervisorId !== actor.id)) return { error: 'التسجيل خارج نطاق صلاحياتك', status: 403 } as const
      const scope = { admissionId, userId: admission.userId, programId: admission.programId }
      const flow = getServiceFlow(admission.programRef.slug)
      if (flow ? !flow.isStudyProgram : admission.programRef.category === 'SERVICE') return { error: 'هذا التسجيل ليس برنامجًا دراسيًا', status: 409 } as const
      if (!(action === 'SET_DELEGATION' && body.enabled === false)) {
        await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${scope.userId} AND "programId" = ${scope.programId} FOR UPDATE`
        const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: scope.userId, programId: scope.programId } }, select: { id: true, status: true, certificateNo: true, admissionId: true } })
        const count = await tx.admissionApplication.count({ where: { userId: scope.userId, programId: scope.programId, status: { not: 'REJECTED' } } })
        if (count !== 1 || enrollment?.status !== 'ACTIVE' || researchEnrollmentLinkConflict(enrollment, admissionId) || enrollment.certificateNo || !activeStatuses.includes(admission.status)) return { error: 'التسجيل غير نشط أو ملتبس', status: 409 } as const
        // New research actions require positively verified frozen rules.
        // Unknown rules and verified exemptions must both fail closed.
        // Withdrawal/revocation remain available for historical correction.
        if (['SUGGEST', 'ASSIGN_MANDATORY', 'SET_DELEGATION'].includes(action)) {
          const required = graduationResearchRequirement(await readEnrollmentSnapshot(tx, enrollment.id), admission.programRef.category)
          if (required !== true) return { error: required === false ? 'هذا التسجيل لا يتطلب بحث تخرج' : 'تعذر التحقق من قواعد الالتحاق المثبتة؛ راجع الإدارة قبل بدء أي إجراء بحثي', status: 409 } as const
        }
      }
      if (action === 'ASSIGN_MANDATORY' || action === 'REVOKE_MANDATORY') {
        return await decideMandatoryThesisTitle(tx, actor, scope, admission.programRef, {
          action, title: typeof body.title === 'string' ? body.title.trim() : '', rationale,
          policyReference: typeof body.policyReference === 'string' ? body.policyReference.trim() : '',
          policyConfirmed: body.policyConfirmed === true, requestId: clean(body.requestId, 120),
        })
      }
      const recordAudit = (name: string, entity: string, id: string, details: string) => tx.auditLog.create({ data: {
        actorId: actor.id, actorName: actor.name || actor.role, action: name, entity, entityId: id, details,
      } })
      if (action === 'SET_DELEGATION') {
        if (body.enabled && (!admission.supervisorId || admission.supervisor?.role !== 'SUPERVISOR' || admission.supervisor.status !== 'ACTIVE')) return { error: 'عيّن مشرفًا بشريًا نشطًا قبل التفويض', status: 409 } as const
        await tx.admissionApplication.update({ where: { id: admissionId }, data: {
          titleApprovalSupervisorId: body.enabled ? admission.supervisorId : null, titleApprovalGrantedAt: body.enabled ? new Date() : null,
        } })
        await recordAudit(body.enabled ? 'GRANT_THESIS_TITLE_APPROVAL' : 'REVOKE_THESIS_TITLE_APPROVAL', 'AdmissionApplication', admissionId, 'المشرف: ' + admission.supervisorId + '. ' + rationale)
        return { ok: true } as const
      }
      if (action === 'WITHDRAW') {
        const suggestion = await tx.thesisTitleSuggestion.findFirst({ where: { ...scope, id: clean(body.suggestionId, 120), status: 'OFFERED', ...(actor.role === 'ADMIN' ? {} : { proposedById: actor.id }) } })
        if (!suggestion) return { error: 'لا يمكن سحب هذا المقترح', status: 409 } as const
        const updated = await tx.thesisTitleSuggestion.updateMany({ where: { id: suggestion.id, status: 'OFFERED' }, data: { status: 'WITHDRAWN' } })
        if (!updated.count) return { error: 'تغيّر المقترح', status: 409 } as const
        await recordAudit('WITHDRAW_THESIS_TITLE_SUGGESTION', 'ThesisTitleSuggestion', suggestion.id, rationale)
        return { ok: true } as const
      }
      if (await tx.thesisTopicRequest.findFirst({ where: { ...scope, mandatoryPolicyRef: { not: null }, mandatoryRevokedAt: null }, select: { id: true } })) return { error: 'يوجد عنوان إلزامي نافذ؛ يلزم إلغاء الإلزام بقرار إداري قبل اقتراح بديل', status: 409 } as const
      const thesis = await tx.thesisSubmission.findFirst({ where: { userId: scope.userId, admissionId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
      const offerScope = thesisTitleOfferScope(thesis)
      if (!offerScope || thesis?.title === title) return { error: 'حالة البحث لا تسمح باقتراح عنوان بديل أو العنوان مطابق', status: 409 } as const
      if (offerScope.changeFromThesisId) {
        if (body.postUploadChange !== true || body.thesisId !== offerScope.changeFromThesisId || body.fileVersion !== offerScope.changeFromFileVersion) return { error: 'حدد نسخة البحث المرفوعة التي راجعتها قبل اقتراح التغيير', status: 409 } as const
      } else if (body.postUploadChange === true) return { error: 'تغيّرت حالة البحث؛ أعد تحميل التسجيل', status: 409 } as const
      const existing = await tx.thesisTitleSuggestion.findFirst({ where: { ...scope, ...offerScope, status: 'OFFERED', title, proposedById: actor.id } })
      if (existing) return { ok: true, suggestion: existing } as const
      const suggestion = await tx.thesisTitleSuggestion.create({ data: { ...scope, ...offerScope, title, rationale, proposedById: actor.id, proposedByName: actor.name || actor.role, proposedByRole: actor.role } })
      await recordAudit('SUGGEST_THESIS_TITLE', 'ThesisTitleSuggestion', suggestion.id, title + ' — ' + rationale)
      if (!(await enqueueOutbox(tx, { key: 'thesis-title-suggestion:' + suggestion.id, kind: 'THESIS', recipientUserId: scope.userId,
        title: 'مقترح اختياري لعنوان بحثك', body: 'مقترح للتسجيل ' + admission.reference + ': ' + title + (offerScope.changeFromThesisId ? ' (تغيير اختياري للنسخة ' + offerScope.changeFromFileVersion + ')' : '') + '. لا يتغير عنوانك دون اختيارك واعتماد الطلب.', link: '/dashboard',
      }))) throw new Error('TITLE_SUGGESTION_NOTICE_NOT_SAVED')
      return { ok: true, suggestion } as const
    })
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإشراف مطلوبة' }, { status: 403 })
    if (error instanceof Error && error.message === 'THESIS_TITLE_SCOPE_CONFLICT') return NextResponse.json({ error: 'تغيّرت الخطة أثناء الاعتماد' }, { status: 409 })
    console.error('staff title action', error)
    return NextResponse.json({ error: 'تعذر حفظ إجراء العنوان' }, { status: 500 })
  }
}
