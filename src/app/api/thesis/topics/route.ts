import { researchEnrollmentLinkConflict } from '@/lib/thesis-enrollment-link'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { thesisGate } from '@/lib/progression'
import { getServiceFlow } from '@/lib/service-flows'
import { isMandatoryThesisTitle, isReleasedMandatoryTitle } from '@/lib/thesis-title-authority'
import { canChangeUploadedThesisTitle, thesisTitleOfferScope } from '@/lib/thesis-title-change-policy'
import { enqueueOutbox } from '@/lib/outbox'
import { audit } from '@/lib/notify'

export const runtime = 'nodejs'

function clean(value: unknown, max = 2000) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const requestedProgramId = req.nextUrl.searchParams.get('programId')
    const requestedAdmissionId = req.nextUrl.searchParams.get('admissionId')
    // A read may infer scope only for exactly one eligible registration.
    if (user.role === 'ADMIN') {
      const topics = requestedProgramId ? await db.thesisTopic.findMany({
        where: { programId: requestedProgramId, status: 'APPROVED' },
        select: { id: true, title: true, description: true, objectives: true, methodology: true, keywords: true, source: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }) : []
      return NextResponse.json({ programId: requestedProgramId, topics, requests: [] })
    }
    if (user.role !== 'STUDENT') return NextResponse.json({ error: 'المسار خاص بالطالب' }, { status: 403 })
    const admissions = await db.admissionApplication.findMany({
      where: { userId: user.id, status: { not: 'REJECTED' }, ...(requestedProgramId ? { programId: requestedProgramId } : {}), ...(requestedAdmissionId ? { id: requestedAdmissionId } : {}) },
      include: { programRef: { select: { slug: true, category: true } } },
    })
    const choices = admissions.filter(admission => admission.programId && admission.programRef &&
      admission.programRef.category !== 'SERVICE' && getServiceFlow(admission.programRef.slug)?.isStudyProgram !== false)
    if (choices.length !== 1) {
      return NextResponse.json({ topics: [], requests: [], error: 'حدد تسجيل البحث بشكل صريح' }, { status: requestedAdmissionId ? 403 : 409 })
    }
    const admission = choices[0]
    const programId = admission.programId!
    const enrollment = await db.enrollment.findUnique({ where: { userId_programId: { userId: user.id, programId } }, select: { status: true, admissionId: true } })
    if (!enrollment || researchEnrollmentLinkConflict(enrollment, admission.id) || !['ACTIVE', 'COMPLETED'].includes(enrollment.status)) return NextResponse.json({ error: 'لا تملك وصولًا لهذا التسجيل' }, { status: 403 })
    const [topics, requests, unresolved] = await Promise.all([
      db.thesisTopic.findMany({
        where: { programId, status: 'APPROVED' },
        select: { id: true, title: true, description: true, objectives: true, methodology: true, keywords: true, source: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      db.thesisTopicRequest.findMany({
        where: { userId: user.id, programId, admissionId: admission.id },
        include: { topic: { select: { title: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
      }),
      db.thesisTopicRequest.findFirst({ where: { userId: user.id, programId, admissionId: null }, select: { id: true } }),
    ])
    const thesis = await db.thesisSubmission.findFirst({ where: { userId: user.id, admissionId: admission.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
    const hasDefense = thesis && await db.defenseSession.findFirst({where:{thesisId:thesis.id},select:{id:true}})
    const registrations = await db.admissionApplication.count({ where: { userId: user.id, programId, status: { not: 'REJECTED' } } })
    const offerScope = hasDefense || registrations !== 1 ? null : thesisTitleOfferScope(thesis)
    const suggestions = offerScope ? await db.thesisTitleSuggestion.findMany({ where: { userId: user.id, programId, admissionId: admission.id, status: 'OFFERED', ...offerScope },
      select: { id: true, title: true, rationale: true, proposedByName: true, proposedByRole: true, createdAt: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 30 }) : []
    return NextResponse.json({ programId, admissionId: admission.id, topics, requests, suggestions, titleScopeClear: !unresolved && registrations === 1 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    console.error('student thesis topics GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل عناوين بحث التخرج' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const limited = enforceApiRateLimit(req, 'student-thesis-topic-request', 6, 60 * 1000, user.id)
    if (limited) return limited
    if (user.role !== 'STUDENT') return NextResponse.json({ error: 'اقتراح العنوان متاح للطالب فقط' }, { status: 403 })
    const body = await req.json()
    const programId = clean(body?.programId, 120)
    const admissionId = clean(body?.admissionId, 120)
    if (!programId || !admissionId) return NextResponse.json({ error: 'حدد التسجيل الدراسي الخاص بالبحث' }, { status: 400 })
    const admissions = await db.admissionApplication.findMany({
      where: { userId: user.id, programId, status: { not: 'REJECTED' } },
      include: { programRef: { select: { slug: true, category: true, semestersCount: true } } },
    })
    const admission = admissions.find(a => a.id === admissionId)
    // Admissions that share the same enrollment still require administrative
    // resolution; a direct title link does not authorize duplicate degrees.
    if (!admission || admissions.length !== 1 || !admission.programRef ||
        admission.programRef.category === 'SERVICE' || getServiceFlow(admission.programRef.slug)?.isStudyProgram === false ||
        !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(admission.status)) {
      return NextResponse.json({ error: 'تعذر تحديد تسجيل بحث نشط وغير ملتبس؛ راجع الإدارة' }, { status: 403 })
    }
    const enrollment = await db.enrollment.findUnique({
      where: { userId_programId: { userId: user.id, programId } },
      select: { id: true, status: true, admissionId: true },
    })
    if (!enrollment || researchEnrollmentLinkConflict(enrollment, admission.id) || enrollment.status !== 'ACTIVE') return NextResponse.json({ error: 'التسجيل غير نشط' }, { status: 403 })
    const gate = await thesisGate(db, { id: enrollment.id, userId: user.id, programId }, admission.programRef, { forSubmission: true })
    if (!gate.open) return NextResponse.json({ error: gate.reasons[0] || 'مسار البحث مغلق', code: 'THESIS_GATE_CLOSED' }, { status: 403 })

    const topicId = clean(body?.topicId, 120) || null
    const suggestionId = clean(body?.suggestionId, 120) || null
    if (topicId && suggestionId) return NextResponse.json({ error: 'اختر مصدر عنوان واحدًا' }, { status: 400 })
    const rationale = clean(body?.rationale, 1500)
    const postUploadChange = body?.postUploadChange === true
    if (postUploadChange && (typeof body.thesisId !== 'string' || !Number.isSafeInteger(body.fileVersion) || body.fileVersion < 1 || rationale.length < 10)) return NextResponse.json({ error: 'حدد نسخة البحث المطلوب تغيير عنوانها وسببًا واضحًا' }, { status: 400 })
    const outcome = await db.$transaction(async tx => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AdmissionApplication" WHERE "id" = ${admissionId} AND "userId" = ${user.id} FOR UPDATE`
      if (locked.length !== 1) return { error: 'تعذر التحقق من التسجيل' } as const
      const current = await tx.admissionApplication.findUnique({ where: { id: admissionId }, select: { userId: true, programId: true, status: true, supervisorId: true } })
      await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${enrollment.id} FOR UPDATE`
      const active = await tx.enrollment.findUnique({ where: { userId_programId: { userId: user.id, programId } }, select: { id: true, status: true, admissionId: true } })
      if (!current || current.userId !== user.id || current.programId !== programId || !['SUPERVISOR_ASSIGNED', 'THESIS'].includes(current.status) ||
          !active || active.id !== enrollment.id || researchEnrollmentLinkConflict(active, admissionId) || active.status !== 'ACTIVE') return { error: 'تغيّرت حالة التسجيل؛ أعد تحميل الصفحة' } as const
      const registrations = await tx.admissionApplication.count({ where: { userId: user.id, programId, status: { not: 'REJECTED' } } })
      if (registrations !== 1) return { error: 'يوجد أكثر من طلب التحاق لنفس البرنامج؛ راجع الإدارة لتحديد التسجيل الأصلي' } as const
      const thesis = await tx.thesisSubmission.findFirst({ where: { userId: user.id, admissionId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
      if (postUploadChange) {
        if (thesis && await tx.defenseSession.findFirst({where:{thesisId:thesis.id},select:{id:true}})) return { error: 'لا يمكن تغيير عنوان بحث سبق عرضه على لجنة المناقشة ضمن مسار التعديلات' } as const
        if (!thesis || !canChangeUploadedThesisTitle(thesis) || thesis.id !== body.thesisId || thesis.fileVersion !== body.fileVersion) {
          return { error: 'تغيّرت نسخة البحث أو حالته؛ لا يمكن تقديم طلب التغيير لهذه النسخة' } as const
        }
      } else if (thesis && (!['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(thesis.status) || thesis.fileStorageKey)) {
        return { error: 'تغيير العنوان بعد رفع ملف البحث يحتاج معالجة النسخة مع الإدارة؛ لا يُعدل العنوان تلقائيًا' } as const
      }
      if (!thesis && await tx.thesisSubmission.findFirst({ where: { userId: user.id, admissionId: null }, select: { id: true } })) {
        return { error: 'يوجد بحث تاريخي يحتاج ربطه بالتسجيل قبل تقديم عنوان جديد' } as const
      }
      const unresolved = await tx.thesisTopicRequest.findFirst({ where: { userId: user.id, programId, admissionId: null }, select: { id: true } })
      if (unresolved) return { error: 'يوجد طلب عنوان تاريخي غير مربوط بالتسجيل؛ اطلب من الإدارة تحديد التسجيل الصحيح' } as const
      const latest = await tx.thesisTopicRequest.findFirst({ where: { userId: user.id, programId, admissionId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] })
      if (isMandatoryThesisTitle(latest)) return { error: 'العنوان معيّن بقرار أكاديمي إلزامي؛ يلزم قرار إداري لإلغاء الإلزام' } as const
      if (latest?.status === 'PENDING') return { error: 'يوجد طلب عنوان قيد المراجعة بالفعل' } as const
      if (latest?.status === 'APPROVED' && !thesis && !isReleasedMandatoryTitle(latest)) return { error: 'لديك عنوان معتمد؛ اطلب من الإدارة إعادة فتح طلب العنوان' } as const
      let proposedTitle = clean(body?.proposedTitle, 260)
      const offerScope = thesisTitleOfferScope(thesis)
      const suggestion = suggestionId && offerScope ? await tx.thesisTitleSuggestion.findFirst({ where: { id: suggestionId, admissionId, userId: user.id, programId, status: 'OFFERED', ...offerScope } }) : null
      if (suggestionId && !suggestion) return { error: 'المقترح غير متاح لهذا التسجيل' } as const
      if (suggestion) proposedTitle = suggestion.title
      if (topicId) {
        const topic = await tx.thesisTopic.findFirst({ where: { id: topicId, programId, status: 'APPROVED' }, select: { title: true } })
        if (!topic) return { error: 'العنوان المختار غير متاح' } as const
        proposedTitle = topic.title
      }
      if (!proposedTitle) return { error: 'عنوان البحث مطلوب' } as const
      if (thesis?.title === proposedTitle) return { error: 'العنوان المقترح هو نفسه عنوان البحث الحالي' } as const
      if (!rationale) return { error: 'وضح سبب اختيار العنوان' } as const
      const request = await tx.thesisTopicRequest.create({ data: { userId: user.id, programId, admissionId, topicId, proposedTitle, rationale, status: 'PENDING',
        ...(postUploadChange && thesis ? { changeFromThesisId: thesis.id, changeFromFileVersion: thesis.fileVersion, changeFromTitle: thesis.title } : {}),
      } })
      const prog = await tx.program?.findUnique?.({ where: { id: programId }, select: { titleAr: true } }).catch(() => null)
      const progPart = prog?.titleAr ? ` في برنامج «${prog.titleAr}»` : ''
      const titleLabel = postUploadChange ? 'طلب تغيير عنوان بعد رفع البحث' : 'طلب اعتماد عنوان بحث'
      const adminNotice = {
        kind: 'THESIS',
        title: titleLabel,
        body: `قدّم الطالب ${user.name} ${postUploadChange ? 'طلب تغيير عنوان بحث التخرج' : 'طلب اعتماد عنوان بحث'}${progPart}: «${proposedTitle}».`,
      }
      const supNotice = {
        kind: 'THESIS',
        title: titleLabel,
        body: 'يوجد طلب عنوان بحث جديد. راجع لوحة المراجعة للتحقق من التسجيل والتعيين النافذين.',
      }
      const noticeKey = (postUploadChange ? 'thesis-title-change:' : 'thesis-title-request:') + request.id
      if (!(await enqueueOutbox(tx, { ...adminNotice, key: noticeKey + ':admins', recipientRole: 'ADMINS', link: '/admin?tab=thesis' }))) throw Error('THESIS_TITLE_NOTICE_NOT_SAVED')
      if (current.supervisorId && !(await enqueueOutbox(tx, { ...supNotice, key: noticeKey + ':supervisor', recipientUserId: current.supervisorId, link: '/supervisor' }))) throw Error('THESIS_TITLE_NOTICE_NOT_SAVED')
      if (suggestion) {
        const accepted = await tx.thesisTitleSuggestion.updateMany({ where: { id: suggestion.id, status: 'OFFERED' }, data: { status: 'ACCEPTED', acceptedRequestId: request.id } })
        if (accepted.count !== 1) throw new Error('TITLE_SUGGESTION_CONFLICT')
      }
      return { request } as const
    })
    if ('error' in outcome) return NextResponse.json({ error: outcome.error }, { status: 409 })
    const { request } = outcome
    await audit({ id: user.id, name: user.name }, 'SUBMIT_THESIS_TOPIC', 'ThesisTopicRequest', request.id, request.proposedTitle)
    return NextResponse.json({ ok: true, request })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    console.error('student thesis topics POST error:', e)
    return NextResponse.json({ error: 'تعذر إرسال مقترح عنوان البحث' }, { status: 500 })
  }
}
