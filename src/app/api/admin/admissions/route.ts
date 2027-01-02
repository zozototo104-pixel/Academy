import { graduationInvitation } from '@/lib/campus-graduation'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { audit, notify, AUDIT_ACTIONS } from '@/lib/notify'
import { getSettings, nextInvoiceNo } from '@/lib/settings'
import { emailAdmissionDecision, emailAdmissionDocumentsRequested, emailCertificateIssued } from '@/lib/mailer'
import { getServiceFlow, isCertificateEquivalencyFlow } from '@/lib/service-flows'
import { deriveServiceWorkflowState } from '@/lib/service-workflows'
import { TUITION_PURPOSES, inferTotalTuition, tuitionPaidTotal, roundMoney } from '@/lib/tuition-installments'
import { adminPaginationMeta, cleanAdminQuery, parseAdminPagination } from '@/lib/admin-query'
import { evaluateProgramCertificateEligibility } from '@/lib/certificate-eligibility'
import { completeEnrollmentIfEligible } from '@/lib/enrollment-completion'
import { dollarsToCents } from '@/lib/money'
import { applyScholarshipToNewInvoiceData } from '@/lib/payment-waivers'
import {
  appendAdmissionDocumentReplacement,
  extractAdmissionDocumentReplacement,
  stripAdmissionDocumentReplacement,
} from '@/lib/admission-document-replacement'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import { isAactTestEmail } from '@/lib/prod-safety'
import { resolveProgramAdmissionDocumentRequirements } from '@/lib/admission-document-requirements'
import {
  ComprehensiveExamPhase2Error,
  createComprehensiveCandidateFromApplication,
} from '@/lib/comprehensive-exam-phase2'
import { isHumanLecturerAdmission, studyModeLabelAr } from '@/lib/study-mode-choice'
import { paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, withoutPaidRefundClaims } from '@/lib/learning-cohort-refund-claims'

// آلة الحالات الرسمية وفق دليل الإجراءات (الترتيب الصحيح):
// AWAITING_FEE (بانتظار سداد رسوم التقديم 30$ عند التقديم) → UNDER_REVIEW (قيد دراسة الإدارة بعد السداد)
// → AWAITING_TUITION (مقبول — بانتظار سداد الرسوم الدراسية كاملة للدخول للبرنامج)
// → THESIS (التسجيل النهائي — قيد إعداد بحث التخرج) → SCHEDULED → RESULT_APPROVED → CERTIFIED | REJECTED
const STATUSES = [
  'AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT', 'AWAITING_TUITION', 'SUPERVISOR_ASSIGNED',
  'THESIS', 'SCHEDULED', 'RESULT_APPROVED', 'CERTIFIED', 'REJECTED', 'PENDING',
]

const STATUS_LABEL: Record<string, string> = {
  AWAITING_FEE: 'بانتظار سداد رسوم التقديم (30$)',
  UNDER_REVIEW: 'قيد دراسة الإدارة',
  DOCUMENTS_NEED_REPLACEMENT: 'مطلوب استبدال مستندات',
  UPLOADING_DOCUMENTS: 'طلب غير مكتمل، بانتظار المرفقات',
  STAGED: 'طلب غير مكتمل، بانتظار المرفقات',
  AWAITING_TUITION: 'مقبول — بانتظار سداد الرسوم الدراسية',
  SUPERVISOR_ASSIGNED: 'تم تعيين مشرف',
  THESIS: 'التسجيل معتمد — قيد الدراسة',
  SCHEDULED: 'مجدول للمناقشة',
  RESULT_APPROVED: 'تم اعتماد النتيجة',
  CERTIFIED: 'تم إصدار الشهادة',
  REJECTED: 'غير مقبول',
  PENDING: 'تم التقديم',
}

function normalizeEnglishCertificateName(value: unknown) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ')
  if (!text) return null
  if (!/^[A-Za-z .'-]+$/.test(text)) throw new Error('INVALID_ENGLISH_NAME')
  return text
}

// GET /api/admin/admissions — قائمة طلبات الالتحاق (للإدارة فقط)
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    const sp = req.nextUrl.searchParams
    const { page, pageSize, skip, take } = parseAdminPagination(sp, { pageSize: 10, maxPageSize: 100 })
    const search = cleanAdminQuery(sp.get('search'))
    const status = cleanAdminQuery(sp.get('status'))
    const kind = cleanAdminQuery(sp.get('kind'))
    const filters: any[] = []
    if (sp.get('includeDemo') !== '1') {
      filters.push({
        NOT: {
          OR: [
            { reference: 'AACT-2026-DEMO-VC' },
            { email: 'demo.thesis@student.aact.academy' },
          ],
        },
      })
    }
    if (status && status !== 'ALL') {
      if (status === 'ACTIVE') filters.push({ status: { notIn: ['REJECTED', 'CERTIFIED'] } })
      else filters.push({ status })
    }
    if (kind === 'SERVICE') filters.push({ programRef: { is: { category: 'SERVICE' } } })
    if (kind === 'STUDY') filters.push({ OR: [{ programId: null }, { programRef: { is: { category: { not: 'SERVICE' } } } }] })
    if (search) {
      filters.push({
        OR: [
          { reference: { contains: search, mode: 'insensitive' } },
          { fullName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
          { country: { contains: search, mode: 'insensitive' } },
          { program: { contains: search, mode: 'insensitive' } },
        ],
      })
    }
    const where: any = filters.length ? { AND: filters } : {}

    const [apps, total] = await Promise.all([
      db.admissionApplication.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          user: { select: { id: true, name: true, email: true, role: true } },
          programRef: { select: { id: true, slug: true, category: true, titleAr: true, admissionRules: true } },
          supervisor: { select: { id: true, name: true } },
          payments: { select: { id: true, invoiceNo: true, purpose: true, status: true, amount: true, amountCents: true, method: true, receiptNo: true, cryptoNetwork: true, cryptoWalletAddress: true, cryptoTxHash: true, cryptoVerificationStatus: true, cryptoVerificationNote: true, cryptoVerifiedAt: true } },
          theses: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, title: true } },
          files: { select: { id: true, docType: true, fileName: true, size: true, mimeType: true, storageKey: true } },
          deliverables: { orderBy: { createdAt: 'desc' }, select: { id: true, type: true, status: true, title: true, description: true, fileName: true, mimeType: true, size: true, externalUrl: true, certificateId: true, verificationUrl: true, meetingAt: true, expiresAt: true, visibleToStudent: true, createdAt: true } },
        },
      }),
      db.admissionApplication.count({ where }),
    ])
    const appIds = apps.map((a) => a.id)
    let appeals: any[] = []
    if (appIds.length) {
      try {
        appeals = await db.tuitionInstallmentAppeal.findMany({ where: { admissionId: { in: appIds } }, orderBy: { createdAt: 'desc' } })
      } catch (e) {
        console.warn('tuition installment appeal table is not ready yet; continuing admissions load without appeals:', e)
        appeals = []
      }
    }
    const appealMap = new Map<string, any>()
    for (const appeal of appeals) {
      if (!appealMap.has(appeal.admissionId)) appealMap.set(appeal.admissionId, appeal)
    }

    const programIds = [...new Set(apps.map((a) => a.programId).filter((id): id is string => Boolean(id)))]
    const programs = programIds.length
      ? await db.program.findMany({ where: { id: { in: programIds } }, select: { id: true, slug: true, category: true, titleAr: true, admissionRules: true } })
      : []
    const programMap = new Map(programs.map((p) => [p.id, p]))
    const refundedPaymentIds = await paidRefundClaimPaymentIds(db, apps.flatMap((a) => a.payments))
    const enrichedApps = apps.map((app) => {
      const program = app.programRef || (app.programId ? programMap.get(app.programId) : null)
      const flow = getServiceFlow(program?.slug)
      const isStudyProgram = flow ? flow.isStudyProgram : program?.category !== 'SERVICE'
      const requestKind = flow?.kind || (isStudyProgram ? 'DEGREE_STUDY' : 'SERVICE_REQUEST')
      const tuitionAppeal = appealMap.get(app.id) || null
      const availablePayments = projectWithoutPaidRefundClaims(app.payments, refundedPaymentIds)
      const totalTuition = inferTotalTuition(app.payments)
      const paidTuition = tuitionPaidTotal(availablePayments)
      const firstSemesterRequiredAmount = roundMoney(Math.max(totalTuition / 2, Number(tuitionAppeal?.firstSemesterRequiredAmount ?? 0)))
      const finalRequiredAmount = roundMoney(Math.max(totalTuition, Number(tuitionAppeal?.finalRequiredAmount ?? 0)))
      const documentReplacementRequest = extractAdmissionDocumentReplacement(app.notes)
      const cleanNotes = stripAdmissionDocumentReplacement(app.notes)
      const docRequirements = resolveProgramAdmissionDocumentRequirements(program, app.files.map((file) => file.docType))
      return {
        ...app,
        studyModeLabel: isStudyProgram ? studyModeLabelAr(app.studyModeChoice) : null,
        notes: cleanNotes,
        documentReplacementRequest,
        files: app.files.map((file) => ({
          ...file,
          fileUrl: file.storageKey ? getStorageDownloadPathForKey(file.storageKey) : null,
          downloadUrl: file.storageKey ? getStorageDownloadPathForKey(file.storageKey) : null,
        })),
        programSlug: program?.slug || null,
        requiredDocs: docRequirements.requiredDocs,
        missingDocs: docRequirements.missingDocs,
        requestKind,
        requestLabel: flow?.title || (isStudyProgram ? 'طلب التحاق دراسي' : 'طلب خدمة مهنية'),
        requestActionLabel: flow?.primaryAction || (isStudyProgram ? 'الإقرار بالقبول' : 'متابعة طلب الخدمة'),
        isStudyProgram,
        tuitionAppeal,
        tuitionPlan: isStudyProgram ? {
          totalTuition,
          paidTuition,
          remainingTuition: roundMoney(Math.max(0, totalTuition - paidTuition)),
          firstSemesterRequiredAmount,
          finalRequiredAmount,
          firstSemesterAllowed: totalTuition <= 0 || paidTuition >= firstSemesterRequiredAmount,
          secondSemesterAllowed: totalTuition <= 0 || paidTuition >= finalRequiredAmount,
        } : null,
        serviceWorkflow: isStudyProgram ? null : deriveServiceWorkflowState({
          kind: requestKind,
          status: app.status,
          payments: app.payments,
          deliverables: app.deliverables,
        }),
      }
    })
    // التقييم الذكي المخزّن (aiVerdict/aiScore/aiReviewedAt) يُضمَّن تلقائياً مع الحقول
    const supervisors = await db.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPERVISOR'] } },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    })
    return NextResponse.json({ applications: enrichedApps, supervisors, statusLabels: STATUS_LABEL, total, pagination: adminPaginationMeta(page, pageSize, total) })
  } catch (e: any) {
    console.error('admin admissions GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل طلبات الالتحاق' }, { status: 500 })
  }
}

// PATCH /api/admin/admissions — تحديث حالة طلب / تعيين مشرف / الإقرار بالقبول
export async function PATCH(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    const body = await req.json()
    const { id, status, supervisorId } = body

    const app = await db.admissionApplication.findUnique({ where: { id } })
    if (!app) return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 })
    const conflict = () => NextResponse.json({ error: 'تغيّر الطلب، حدّث الصفحة وأعد المحاولة.', code: 'CONCURRENT_REVIEW' }, { status: 409 })
    // Legacy callers omit the precondition. Keep the existing write-time CAS as well.
    if (body.expectedStatus !== undefined && body.expectedStatus !== app.status) return conflict()
    const owner = app.userId ? await db.user.findUnique({ where: { id: app.userId }, select: { id: true, role: true, name: true, email: true } }) : null
    const ownerIsStudent = !owner || owner.role === 'STUDENT'
    const programForFlow = app.programId
      ? await db.program.findUnique({ where: { id: app.programId }, select: { id: true, slug: true, category: true, price: true, admissionRules: true, learningPlan: { select: { deferredEnrollmentEnabled: true } } } })
      : await db.program.findFirst({ where: { titleAr: { contains: app.program.split(' — ')[0] } }, select: { id: true, slug: true, category: true, price: true, admissionRules: true, learningPlan: { select: { deferredEnrollmentEnabled: true } } } })
    const serviceFlow = getServiceFlow(programForFlow?.slug)
    const isStudyRequest = serviceFlow ? serviceFlow.isStudyProgram : programForFlow?.category !== 'SERVICE'

    // حارس اكتمال المرفقات عند الانتقال الإداري: نفس متطلبات الخدمة الرسمية
    // (resolveProgramAdmissionDocumentRequirements) بلا سياسة جديدة — الناقص
    // الإلزامي فقط يمنع، والاختياري لا يدخل missingDocs أصلًا. يُستدعى فقط
    // قبل النقل للمراجعة أو القبول؛ الرفض وطلب الاستكمال لا يمران به.
    const incompleteDocumentsResponse = async () => {
      const uploaded = await db.admissionDocument.findMany({
        where: { admissionId: id },
        select: { docType: true },
      })
      const requirements = resolveProgramAdmissionDocumentRequirements(
        programForFlow,
        uploaded.map((file: { docType: string }) => file.docType)
      )
      // حالة غير مكتملة قائمة (رفع جارٍ أو استبدال مطلوب): وجود docType
      // قديم لا يثبت الإكمال — المسار الرسمي للإكمال/الاستبدال (finalize)
      // وحده ينهيها، فلا يتجاوزها إجراء إداري.
      const incompleteState = ['UPLOADING_DOCUMENTS', 'STAGED', 'DOCUMENTS_NEED_REPLACEMENT'].includes(String(app.status || ''))
      let missingDocs = requirements.missingDocs
      if (incompleteState && !missingDocs.length) {
        const replacementTypes = extractAdmissionDocumentReplacement(app.notes)?.docTypes || []
        const labelByType = new Map(requirements.allKnownDocs.map((doc) => [doc.type, doc.label] as const))
        missingDocs = replacementTypes.map((type: string) => ({ type, label: labelByType.get(type) || type })) as typeof missingDocs
      }
      if (!incompleteState && !missingDocs.length) return null
      return NextResponse.json(
        {
          error: missingDocs.length
            ? `لا يمكن نقل الطلب للمراجعة أو القبول قبل اكتمال المرفقات الإلزامية — الناقص: ${missingDocs.map((doc) => doc.label).join('، ')}. اطلب استكمال المرفقات أو ارفض الطلب.`
            : 'ملفات الطلب موجودة لكن مسار الإكمال الرسمي لم يُنهَ بعد — لا يمكن تجاوزه بإجراء إداري؛ يلزم إتمام الإكمال/الاستبدال من حساب المتقدم أولًا.',
          code: 'ADMISSION_DOCUMENTS_INCOMPLETE',
          missingDocs,
        },
        { status: 409 }
      )
    }

    if (Object.prototype.hasOwnProperty.call(body, 'fullNameEn')) {
      const fullNameEn = normalizeEnglishCertificateName(body.fullNameEn)
      const updated = await db.admissionApplication.update({ where: { id }, data: { fullNameEn } })
      await audit(user, 'UPDATE_ADMISSION_ENGLISH_NAME', 'AdmissionApplication', id, `${app.reference} — ${app.fullName}`)
      return NextResponse.json({ ok: true, application: updated })
    }

    if (!isStudyRequest && supervisorId !== undefined) {
      return NextResponse.json({ error: 'طلبات الخدمات العابرة لا تحتاج مشرفاً أكاديمياً. استخدم قسم تنفيذ وتسليم الخدمة بدلاً من مسار الطلاب.' }, { status: 400 })
    }
    if (!isStudyRequest && ['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'CERTIFIED'].includes(String(status || ''))) {
      return NextResponse.json({ error: 'هذه خدمة عابرة وليست التحاقاً دراسياً؛ لا يمكن نقلها إلى مسارات الطالب أو إصدار شهادة دراسية. سلّم الناتج من قسم مخرجات الخدمة.' }, { status: 400 })
    }

    if (isStudyRequest && !ownerIsStudent && (supervisorId !== undefined || ['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED', 'CERTIFIED'].includes(String(status || '')))) {
      return NextResponse.json(
        { error: 'هذا الطلب مرتبط بحساب إداري/غير طالب. لا يمكن اعتماده كقيد دراسة. أنشئ حساب طالب منفصل بنفس بيانات الدارس ثم قدّم الطلب من حساب الطالب أو ارفض هذا الطلب كتجريبي.' },
        { status: 400 }
      )
    }

    const expected = { id: app.id, userId: app.userId, programId: app.programId, program: app.program, reference: app.reference, email: app.email, specializationProgramId: app.specializationProgramId, status: app.status, notes: app.notes }

    if (status === 'DOCUMENTS_NEED_REPLACEMENT') {
      const replacement = body.documentReplacement || {}
      const cleanNote = (value: string) => value.replace(/\s+/g, ' ').trim()
      const note = cleanNote(String(replacement.note || ''))
      const normalize = (type: unknown) => typeof type === 'string' ? type.trim().replace(/^doc_/, '').toUpperCase() : ''
      const types: unknown[] = Array.isArray(replacement.docTypes) ? replacement.docTypes : []
      const docTypes = [...new Set(types.map(normalize))].sort()
      if (note.length < 10) {
        return NextResponse.json({ error: 'اكتب سبباً واضحاً لاستبدال المرفقات حتى يعرف الطالب المطلوب.' }, { status: 400 })
      }
      if (!docTypes.length || docTypes.some(type => !type || type.length > 40)) {
        return NextResponse.json({ error: 'حدد مرفقاً صحيحاً واحداً على الأقل مطلوب استبداله.' }, { status: 400 })
      }

      const result = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR SHARE NOWAIT`
        const current = await tx.admissionApplication.findUnique({ where: { id: app.id } })
        const actor = await tx.user.findUnique({ where: { id: user.id }, select: { id: true, name: true, role: true, status: true } })
        if (actor?.role !== 'ADMIN' || actor.status !== 'ACTIVE') {
          return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
        }
        if (!current || current.userId !== app.userId || current.programId !== app.programId ||
            current.program !== app.program || current.reference !== app.reference || current.email !== app.email) return conflict()
        if (['CERTIFIED', 'REJECTED'].includes(current.status)) {
          return NextResponse.json({ error: 'لا يمكن طلب استبدال مرفقات لطلب مغلق أو شهادة صادرة.' }, { status: 400 })
        }

        const select = { slug: true, category: true, admissionRules: true }
        const program = current.programId
          ? await tx.program.findUnique({ where: { id: current.programId }, select })
          : await tx.program.findFirst({ where: { titleAr: { contains: current.program.split(' — ')[0] } }, select })
        const files = await tx.admissionDocument.findMany({ where: { admissionId: current.id }, select: { docType: true } })
        const uploaded = files.map(file => file.docType)
        const { requiredDocs, allKnownDocs } = resolveProgramAdmissionDocumentRequirements(program, uploaded)
        const allowed = new Set([...uploaded, ...requiredDocs.map(doc => doc.type)].map(normalize))
        if (docTypes.some(type => !allowed.has(type))) {
          return NextResponse.json({ error: 'اختر من المرفقات المطلوبة أو المرفوعة لهذا الطلب.' }, { status: 400 })
        }

        const saved = extractAdmissionDocumentReplacement(current.notes)
        // Keep the original cutoff for files uploaded after a lost response.
        if (current.status === status && saved && cleanNote(saved.note) === note &&
            saved.docTypes.length === docTypes.length && saved.docTypes.every(type => docTypes.includes(type))) {
          return { updated: current, labels: null }
        }
        if (current.status !== app.status || current.notes !== app.notes) return conflict()
        const updated = await tx.admissionApplication.update({
          where: { id: current.id },
          data: {
            status,
            notes: appendAdmissionDocumentReplacement(current.notes, {
              note, docTypes, previousStatus: saved?.previousStatus || current.status || 'UNDER_REVIEW',
              requestedById: actor.id, requestedByName: actor.name,
            }),
          },
        })
        if (current.userId) {
          const recipient = await tx.user.findUnique({ where: { id: current.userId }, select: { email: true } })
          if (!isAactTestEmail(recipient?.email)) {
            await tx.notification.create({ data: {
              userId: current.userId, type: 'ADMISSION', title: 'مطلوب استبدال مرفقات الطلب', link: 'apply',
              body: `راجعت الإدارة طلبك (${current.reference}) وتحتاج إلى استبدال بعض المرفقات قبل متابعة الدراسة: ${note}`,
            } })
          }
        }
        await tx.auditLog.create({ data: {
          actorId: actor.id, actorName: actor.name, action: 'REQUEST_ADMISSION_DOCUMENT_REPLACEMENT',
          entity: 'AdmissionApplication', entityId: current.id,
          details: `طلب استبدال مرفقات ${current.fullName} (${current.reference}): ${docTypes.join(', ')} — تمت جدولة بريد إلى ${current.email}`,
        } })
        const labels = new Map([...allKnownDocs, ...requiredDocs].map(doc => [normalize(doc.type), doc.label] as const))
        return { updated, labels: docTypes.map(type => labels.get(type) || type) }
      })
      if (result instanceof NextResponse) return result
      const { updated, labels } = result
      if (labels) emailAdmissionDocumentsRequested(updated.email, updated.fullName, updated.reference, updated.program, note, labels).catch(() => {})
      return NextResponse.json({ ok: true, application: { ...updated, documentReplacementRequest: extractAdmissionDocumentReplacement(updated.notes), notes: stripAdmissionDocumentReplacement(updated.notes) } })
    }

    // تعيين نوع الإشراف الأكاديمي: مشرف ذكي فقط أو مشرف بشري + ذكي
    if (supervisorId !== undefined) {
      if (!supervisorId || supervisorId === 'AI_ONLY') {
        const updated = await db.admissionApplication.update({
          where: { id },
          data: { supervisorId: null, supervisorAt: new Date(), supervisionMode: 'AI', titleApprovalSupervisorId: null, titleApprovalGrantedAt: null },
        })
        await notify(app.userId || null, 'ADMISSION', 'تم ضبط إشرافك الأكاديمي', `تم ضبط طلبك (${app.reference}) على إشراف المشرف الذكي الأكاديمي.`, 'dashboard')
        await audit(user, 'ASSIGN_SUPERVISOR', 'AdmissionApplication', id, `ضبط ${app.fullName} (${app.reference}) على مشرف ذكي فقط`)
        return NextResponse.json({ ok: true, application: updated })
      }
      const sup = await db.user.findUnique({ where: { id: supervisorId } })
      if (!sup) return NextResponse.json({ error: 'المشرف غير موجود' }, { status: 404 })
      // التعيين لمستخدمين بدور مشرف فقط (أو أدمن كمشرّف بشري كما تعرضه الواجهة)؛
      // حساب طالب/زائر هنا كان يلوّث كل استعلامات نطاق المشرفين دون أي فحص سابق.
      if (!['SUPERVISOR', 'ADMIN'].includes(sup.role)) {
        return NextResponse.json({ error: 'لا يمكن تعيين هذا المستخدم مشرفاً أكاديمياً — التعيين متاح لحسابات المشرفين أو الإدارة فقط، وليس لحسابات الطلاب أو الزوار.' }, { status: 400 })
      }
      const updated = await db.admissionApplication.update({
        where: { id },
        data: {
          supervisorId,
          supervisorAt: new Date(),
          titleApprovalSupervisorId: null,
          titleApprovalGrantedAt: null,
          supervisionMode: sup.role === 'SUPERVISOR' ? 'HYBRID' : 'HUMAN',
        },
      })
      await notify(
        app.userId || null,
        'ADMISSION',
        'تم تعيين مشرفك الأكاديمي',
        `تم تعيين ${sup.name} مشرفاً أكاديمياً لطلبك (${app.reference}) — بإشرافه تُدرس ملفك ويمكنك مراسلته عبر المشرف الذكي في أي وقت.`,
        'dashboard'
      )
      await audit(user, 'ASSIGN_SUPERVISOR', 'AdmissionApplication', id, `تعيين ${sup.name} مشرفاً لـ ${app.fullName} (${app.reference})`)
      return NextResponse.json({ ok: true, application: updated })
    }

    if (!id || !STATUSES.includes(status)) {
      return NextResponse.json({ error: 'بيانات غير صحيحة' }, { status: 400 })
    }

    const requiresCohortLaunch =
      app.studyModeChoice === 'AI_SELF_STUDY'
        ? false
        : isHumanLecturerAdmission(app) || Boolean(app.studyModeChoice == null && programForFlow?.learningPlan?.deferredEnrollmentEnabled)
    if (requiresCohortLaunch && app.status === 'AWAITING_TUITION' && ['SUPERVISOR_ASSIGNED','THESIS','SCHEDULED','RESULT_APPROVED','CERTIFIED'].includes(status)) {
      const enrollment = app.userId && app.programId ? await db.enrollment.findUnique({where:{userId_programId:{userId:app.userId,programId:app.programId}},select:{id:true}}) : null
      if(!enrollment) return NextResponse.json({error:'التسجيل المؤجل أو مسار المحاضر البشري يبدأ فقط بإطلاق الدفعة المعتمدة من لوحة الخطط والدفعات',code:'DEFERRED_ENROLLMENT_REQUIRED'},{status:409})
    }
    const data: any = { status }

    // ===== الإقرار بالقبول (دراسة الملف وتعيين المشرف ثم إصدار فاتورة الرسوم الدراسية) =====
    if (status === 'AWAITING_TUITION' || status === 'SUPERVISOR_ASSIGNED') {
      // نفس انضباط الحالات المصدر في جدول انتقالات المسار العام أدناه — هذا
      // الفرع لا يعيش خارج آلة الحالات:
      // إعادة إرسال نفس الحالة: نجاح بلا أثر (لا بريد/إشعار/فاتورة مكررة).
      if (status === app.status) {
        return NextResponse.json({ ok: true, application: app })
      }
      // الإقرار بالقبول خطوة ما قبل البوابة: يدخلها الطلب من مراحل الدراسة
      // فقط. CERTIFIED لا يخرج منها أبدًا، والمرفوض لا يُحيا مباشرة (يعود
      // إلى UNDER_REVIEW عبر المسار العام)، ومن تجاوز القبول لا يرجع إليه.
      const APPROVAL_FROM_STATUSES = ['AWAITING_FEE', 'UNDER_REVIEW', 'PENDING', 'UPLOADING_DOCUMENTS', 'STAGED', 'DOCUMENTS_NEED_REPLACEMENT']
      if (!APPROVAL_FROM_STATUSES.includes(String(app.status || ''))) {
        return NextResponse.json(
          {
            error: 'لا يمكن الإقرار بالقبول من مرحلة الطلب الحالية — اتبع تسلسل المراحل الرسمي لطلبات الالتحاق.',
            code: 'ADMISSION_TRANSITION_NOT_ALLOWED',
          },
          { status: 409 }
        )
      }
      const incompleteApproval = await incompleteDocumentsResponse()
      if (incompleteApproval) return incompleteApproval
      // قاعدة إلزامية: لا إقرار بالقبول قبل سداد الطالب رسوم التقديم (30$)
      const feePaid = await db.payment.findFirst({
        where: { admissionId: id, purpose: 'APPLICATION_FEE', status: { in: ['PAID', 'WAIVED'] } },
      })
      if (!feePaid) {
        return NextResponse.json(
          { error: 'لا يمكن الإقرار بالقبول قبل سداد المتقدم رسوم التقديم وحجز المقعد (30$) — الطلب لا يزال في مرحلة انتظار السداد' },
          { status: 400 }
        )
      }

      // التاريخ ومهلة بحث التخرج (6 أشهر كحد أقصى من القبول)
      if (!app.approvedAt) {
        const settings = await getSettings()
        const deadline = new Date()
        deadline.setMonth(deadline.getMonth() + parseInt(settings.THESIS_MAX_MONTHS || '6'))
        data.approvedAt = new Date()
        data.thesisDeadline = deadline
      }
      // الحالة النهائية بعد الإقرار: بانتظار سداد الرسوم الدراسية
      data.status = 'AWAITING_TUITION'

      // إصدار فاتورة الرسوم الدراسية الكاملة (فاتورة رسوم التقديم صدرت وسُددت عند التقديم)
      const tuitionExists = await db.payment.findFirst({
        where: { admissionId: id, purpose: 'TUITION' },
      })
      let updated: typeof app
      if (!tuitionExists) {
        const settings = await getSettings()
        const program = app.programId
          ? await db.program.findUnique({ where: { id: app.programId } })
          : await db.program.findFirst({ where: { titleAr: { contains: app.program.split(' — ')[0] } } })
        let tuition = 0
        if (program?.price) tuition = program.price
        else if (app.program.includes('دكتوراة') || app.program.includes('دكتوراه')) tuition = parseFloat(settings.FEE_DOCTORATE || '1300')
        else if (app.education === 'MASTER') tuition = parseFloat(settings.FEE_MASTERS || '700')
        else tuition = parseFloat(settings.FEE_DIPLOMAS_MAX || '350')
        updated = await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${id} FOR UPDATE`
          const duplicate = await tx.payment.findFirst({ where: { admissionId: id, purpose: 'TUITION' }, select: { id: true } })
          if (duplicate) return tx.admissionApplication.update({ where: expected, data })
          const tuitionInvoiceData = await applyScholarshipToNewInvoiceData(tx, {
            admissionId: id,
            userId: app.userId,
            invoiceNo: await nextInvoiceNo(tx),
            purpose: 'TUITION',
            description: `الرسوم الدراسية الكاملة للدخول للبرنامج — ${app.program}`,
            amount: tuition,
            amountCents: dollarsToCents(tuition),
            payerName: app.fullName,
            payerEmail: app.email,
            payerCountry: app.country,
          })
          await tx.payment.create({ data: tuitionInvoiceData })
          return tx.admissionApplication.update({ where: expected, data })
        })
      } else {
        updated = await db.admissionApplication.update({ where: expected, data })
      }

      await notify(
        app.userId || null,
        'ADMISSION',
        'مبروك — تم الإقرار بقبول طلبك!',
        `بعد دراسة ملفك تم الإقرار بقبول طلبك (${app.reference}) ببرنامج «${app.program}». لمتابعة التسجيل النهائي والدخول للبرنامج سدد الرسوم الدراسية الكاملة من تبويب «الدفعات» في بوابتك — وسيُفعَّل تسجيلك تلقائياً فور السداد.`,
        'dashboard'
      )
      await audit(user, AUDIT_ACTIONS['APPROVE_ADMISSION'] || 'APPROVE_ADMISSION', 'AdmissionApplication', id,
        `الإقرار بقبول ${app.fullName} (${app.reference}) — أُصدرت فاتورة الرسوم الدراسية`)
      // بريد قرار القبول مع دعوة لسداد الرسوم الدراسية
      emailAdmissionDecision(app.email, app.fullName, app.reference, app.program, true).catch(() => {})
      return NextResponse.json({ ok: true, application: updated })
    }

    // ===== اعتماد طلب خدمة مهنية عابرة: إنشاء فاتورة خدمة بدون فتح مسار دراسة/بحث تخرج =====
    if (!isStudyRequest && status === 'RESULT_APPROVED') {
      const incompleteService = await incompleteDocumentsResponse()
      if (incompleteService) return incompleteService
      data.status = 'RESULT_APPROVED'
      if (!app.approvedAt) data.approvedAt = new Date()
      // Candidate, invoice and the reviewed admission must commit together.
      // If a newer decision won before the lock, the CAS fails before any
      // candidate or invoice can survive. Keep the equivalency dedupe serializable.
      const equivalency = isCertificateEquivalencyFlow(serviceFlow)
      const settings = await getSettings()
      const amount = Number(programForFlow?.price || parseFloat(settings.FEE_SERVICE_DEFAULT || '50') || 50)
      const { updated, comprehensiveExamCandidateId } = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${id} FOR UPDATE`
        const updated = await tx.admissionApplication.update({ where: expected, data })
        let comprehensiveExamCandidateId: string | null = null
        if (equivalency) {
          const appFiles = await tx.admissionDocument.findMany({
            where: { admissionId: id },
            orderBy: { createdAt: 'asc' },
            select: { docType: true, fileName: true, mimeType: true, size: true, storageKey: true },
          })
          const createdCandidate = await createComprehensiveCandidateFromApplication(tx, {
            application: {
              id: updated.id,
              fullName: updated.fullName,
              nationalId: updated.nationalId,
              email: updated.email,
              phone: updated.phone,
              userId: updated.userId,
              programId: updated.programId,
              specializationProgramId: updated.specializationProgramId || null,
            },
            files: appFiles,
            admin: { id: user.id, name: user.name },
          })
          comprehensiveExamCandidateId = createdCandidate.candidateId
        }
        const duplicate = await tx.payment.findFirst({ where: { admissionId: id, purpose: 'SERVICE_FEE' }, select: { id: true } })
        if (!duplicate) await tx.payment.create({
          data: {
            admissionId: id,
            userId: updated.userId,
            invoiceNo: await nextInvoiceNo(tx),
            purpose: 'SERVICE_FEE',
            description: `رسوم تنفيذ الخدمة — ${updated.program}`,
            amount,
            amountCents: dollarsToCents(amount),
            payerName: updated.fullName,
            payerEmail: updated.email,
            payerCountry: updated.country,
          },
        })
        return { updated, comprehensiveExamCandidateId }
      }, equivalency ? { isolationLevel: 'Serializable' } : undefined)
      await notify(
        app.userId || null,
        'PAYMENT',
        'تم قبول طلب الخدمة — بانتظار السداد',
        `تم قبول طلبك (${app.reference}) لخدمة «${app.program}». يرجى سداد فاتورة الخدمة من تبويب «الدفعات» حتى تتمكن الإدارة من تسليم الشهادة أو الحقيبة أو المخرج النهائي.`,
        'dashboard'
      )
      await audit(user, AUDIT_ACTIONS['APPROVE_ADMISSION'] || 'APPROVE_SERVICE_REQUEST', 'AdmissionApplication', id,
        `اعتماد طلب خدمة ${app.fullName} (${app.reference}) — أُصدرت فاتورة الخدمة${comprehensiveExamCandidateId ? ' — أُنشئ مرشح الامتحان الشامل' : ''}`)
      emailAdmissionDecision(app.email, app.fullName, app.reference, app.program, true, 'تم قبول طلب الخدمة. يرجى سداد فاتورة الخدمة من حسابك ليتم تسليم المخرج النهائي.').catch(() => {})
      return NextResponse.json({ ok: true, application: updated, comprehensiveExamCandidateId })
    }

    // ===== حارس تسلسل الحالات للمسار العام (فرع الإقرار بالقبول أعلاه محروس بانضباط الحالات المصدر نفسه) =====
    // الواجهة لا ترسل عبر هذا المسار إلا الرفض وبدء الدراسة؛ أما القفزات المباشرة الأخرى
    // فتخضع لجدول انتقالات: طلب دراسة لا يدخل مراحل ما بعد القبول قبل سداد رسومه الدراسية،
    // لأن تفعيل الالتحاق عند السداد يعمل من AWAITING_TUITION فقط — والقفزة تترك طالباً دافعاً عالقاً بلا تسجيل.
    if (status !== 'CERTIFIED') {
      if (status === app.status) {
        // إعادة إرسال نفس الحالة: نجاح بلا أثر (يمنع أيضاً تكرار إشعارات/بريد الرفض)
        return NextResponse.json({ ok: true, application: app })
      }
      const FROM = String(app.status || '')
      const POST_GATE_STATUSES = ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED']
      const PRE_GATE_STATUSES = ['AWAITING_FEE', 'UNDER_REVIEW', 'PENDING', 'UPLOADING_DOCUMENTS', 'STAGED', 'DOCUMENTS_NEED_REPLACEMENT']
      let transitionAllowed = false
      let gateBlocked = false
      if (FROM === 'CERTIFIED') {
        transitionAllowed = false
      } else if (status === 'REJECTED') {
        transitionAllowed = true
      } else if (status === 'UNDER_REVIEW') {
        transitionAllowed = PRE_GATE_STATUSES.includes(FROM) || FROM === 'REJECTED'
        if (FROM === 'REJECTED' && isStudyRequest && app.programId &&
            app.studyModeChoice == null &&
            app.deferredStudyProgramId === app.programId && !programForFlow?.learningPlan?.deferredEnrollmentEnabled) {
          const reservation = await db.learningWaitingRegistration.findUnique({
            where: { admissionId: id }, select: { activatedAt: true },
          })
          if (!reservation?.activatedAt) {
            return NextResponse.json({
              error: 'وافق الطالب على التسجيل المؤجل. فعّل التسجيل المؤجل لهذا البرنامج قبل إعادة الطلب للمراجعة.',
              code: 'DEFERRED_ADMISSION_PLAN_DISABLED',
            }, { status: 409 })
          }
        }
      } else if (status === 'AWAITING_FEE') {
        transitionAllowed = ['PENDING', 'UPLOADING_DOCUMENTS', 'STAGED', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT'].includes(FROM)
      } else if (status === 'PENDING') {
        transitionAllowed = ['UPLOADING_DOCUMENTS', 'STAGED'].includes(FROM)
      } else if (POST_GATE_STATUSES.includes(status)) {
        if (POST_GATE_STATUSES.includes(FROM)) {
          transitionAllowed = true
        } else if (isStudyRequest && FROM !== 'REJECTED') {
          gateBlocked = true
          if (app.scholarshipFull === true) {
            transitionAllowed = true
          } else {
            const gatePayments = await db.payment.findMany({
              where: { admissionId: id },
              select: { id: true, purpose: true, status: true, amount: true, amountCents: true, waiverType: true, waiverStatus: true, waivedAmount: true, waivedAmountCents: true, originalAmount: true, originalAmountCents: true },
            })
            const effectiveGatePayments = await withoutPaidRefundClaims(db, gatePayments)
            const tuitionRows = gatePayments.filter((p) => TUITION_PURPOSES.includes(p.purpose))
            const effectiveTuitionRows = effectiveGatePayments.filter((p) => TUITION_PURPOSES.includes(p.purpose))
            const gateTotal = inferTotalTuition(tuitionRows)
            const gatePaid = tuitionPaidTotal(effectiveTuitionRows)
            transitionAllowed = tuitionRows.length > 0 && (gateTotal <= 0 || roundMoney(gatePaid) >= roundMoney(gateTotal))
          }
        }
      }
      if (!transitionAllowed) {
        return NextResponse.json(
          {
            error: gateBlocked
              ? 'لا يمكن نقل طلب دراسة إلى مرحلة ما بعد القبول قبل سداد الرسوم الدراسية — أكمل خطوة «الإقرار بالقبول» أولاً ثم انتظر سداد الطالب، لأن تسجيله يُفعَّل تلقائياً عند السداد من مرحلة انتظار الرسوم فقط.'
              : 'لا يمكن نقل الطلب إلى هذه المرحلة مباشرة من مرحلته الحالية — اتبع تسلسل المراحل الرسمي لطلبات الالتحاق.',
            code: 'ADMISSION_TRANSITION_NOT_ALLOWED',
          },
          { status: 409 }
        )
      }
      // حارس اكتمال المرفقات بعد جدول الانتقالات حتى تبقى أسبقية أخطائه
      // (مثل التسجيل المؤجل) كما هي: الناقص لا يُعامل كمقدّم
      // (PENDING/AWAITING_FEE) ولا يقفز لما بعد القبول بمنحة كاملة أو
      // سداد؛ المصدر قبل القبول فقط حتى لا تُحجب سجلات نهائية قديمة،
      // والمرفوض العائد للمراجعة يخضع للحارس نفسه. الرفض مستثنى.
      const PRE_GATE_SOURCE = ['AWAITING_FEE', 'UNDER_REVIEW', 'PENDING', 'UPLOADING_DOCUMENTS', 'STAGED', 'DOCUMENTS_NEED_REPLACEMENT']
      if (['UNDER_REVIEW', 'AWAITING_FEE', 'PENDING', 'SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED'].includes(status)
        && (PRE_GATE_SOURCE.includes(String(app.status || ''))
          || (status === 'UNDER_REVIEW' && app.status === 'REJECTED'))) {
        const incompleteReview = await incompleteDocumentsResponse()
        if (incompleteReview) return incompleteReview
      }
    }

    let updated: any

    // إصدار الشهادة الرقمية (رقم تسلسلي + QR) عند الوصول لحالة CERTIFIED.
    // لا نحدّث حالة الطلب إلى CERTIFIED قبل إثبات الاستحقاق الأكاديمي والمالي حتى لا تظهر شهادة لطالب غير مستحق.
    if (status === 'CERTIFIED') {
      // Retrieving an already-issued certificate (including older unlinked
      // records) must not re-grade the graduate or demand today's payments.
      if (app.status === 'CERTIFIED') {
        const issued = await db.certificate.findFirst({
          where: { admissionId: id, type: 'PROGRAM_COMPLETION' },
        })
        if (issued) return NextResponse.json({ ok: true, application: app })
      }

      const allPayments = await db.payment.findMany({ where: { admissionId: id } })
      if (app.scholarshipFull !== true) {
        const effectiveAllPayments = await withoutPaidRefundClaims(db, allPayments)
        const nonTuitionUnpaid = effectiveAllPayments.filter((p) => !TUITION_PURPOSES.includes(p.purpose) && !['PAID', 'WAIVED'].includes(p.status))
        const paymentRows = allPayments.map((p) => ({
          id: p.id,
          purpose: p.purpose,
          status: p.status,
          amount: p.amount,
          amountCents: p.amountCents,
          waiverType: p.waiverType,
          waiverStatus: p.waiverStatus,
          waivedAmount: p.waivedAmount,
          waivedAmountCents: p.waivedAmountCents,
          originalAmount: p.originalAmount,
          originalAmountCents: p.originalAmountCents,
        }))
        const effectivePaymentRows = effectiveAllPayments.map((p) => ({
          purpose: p.purpose,
          status: p.status,
          amount: p.amount,
          amountCents: p.amountCents,
          waiverType: p.waiverType,
          waiverStatus: p.waiverStatus,
          waivedAmount: p.waivedAmount,
          waivedAmountCents: p.waivedAmountCents,
          originalAmount: p.originalAmount,
          originalAmountCents: p.originalAmountCents,
        }))
        const tuitionRows = paymentRows.filter((p) => TUITION_PURPOSES.includes(p.purpose))
        const tuitionTotal = tuitionRows.length ? inferTotalTuition(paymentRows) : 0
        const tuitionPaid = tuitionPaidTotal(effectivePaymentRows)
        const tuitionOk = tuitionTotal <= 0 || roundMoney(tuitionPaid) >= roundMoney(tuitionTotal)
        if (nonTuitionUnpaid.length > 0 || !tuitionOk) {
          return NextResponse.json(
            { error: !tuitionOk ? `لا يمكن إصدار الشهادة قبل استكمال الرسوم الدراسية. المسدد ${roundMoney(tuitionPaid)}$ من ${roundMoney(tuitionTotal)}$.` : 'لا يمكن إصدار الشهادة قبل سداد جميع فواتير الطلب غير الدراسية.' },
            { status: 400 }
          )
        }
      }

      const eligibility = await evaluateProgramCertificateEligibility({ userId: app.userId, programId: app.programId, admissionId: id })
      if (!eligibility.ok) {
        return NextResponse.json(
          { error: eligibility.error || 'لا يمكن إصدار الشهادة قبل اكتمال شروط النجاح الأكاديمي.', eligibility },
          { status: 400 }
        )
      }

      // Certificate issuance is centralized in enrollment-completion. The
      // certificate, student enrollment, admission and graduation decision
      // must commit together; the legacy path's independent writes could
      // leave partially issued records or create unlinked duplicate certs.
      const existingCert = await db.certificate.findFirst({
        where: { admissionId: id, type: 'PROGRAM_COMPLETION' },
      })
      if (existingCert && app.status === 'CERTIFIED') {
        // Repeating an already-issued decision must not issue or notify again,
        // including historical certificates that lack an enrollmentId.
        updated = app
      } else {
        if (existingCert && !existingCert.enrollmentId) {
          return NextResponse.json({
            error: 'توجد شهادة قديمة مرتبطة بهذا الطلب دون تسجيل مرتبط. يلزم تدقيق إداري قبل تصحيح حالة الإصدار، دون إنشاء شهادة ثانية.',
            code: 'CERTIFICATE_RECONCILIATION_REQUIRED',
          }, { status: 409 })
        }
        const result = await completeEnrollmentIfEligible({
          userId: app.userId,
          programId: app.programId,
          admissionId: id,
          ...(body.expectedStatus !== undefined ? { expectedAdmissionStatus: app.status } : {}),
          holderName: app.fullName,
          programTitle: app.program,
          country: app.country,
          requireEligible: true,
        })
        if (!result.ok || !result.certificate) {
          return NextResponse.json({
            error: result.error || 'تعذر إصدار شهادة التخرج',
            code: result.code,
            eligibility: result.eligibility,
            missing: result.missing,
          }, { status: result.httpStatus || 422 })
        }

        const cert = result.certificate
        const invite = graduationInvitation(cert)
        if (result.certificateIssued && app.userId) {
          await notify(
            app.userId,
            'CERTIFICATE',
            'تم إصدار شهادتك المعتمدة',
            `أُصدرت شهادتك لبرنامج «${app.program}» برقم ${cert.serial} — متاحة في بوابة الطالب للطباعة والتحقق. ${invite.message}`,
            invite.href
          ).catch((e) => console.error('certificate notification failed after issuance', e))
          await emailCertificateIssued(app.email, app.fullName, app.program, cert.serial, invite).catch(() => {})
        }
        // The canonical issuer already updated this admission inside its
        // transaction. Do not rewrite its state in an independent operation.
        updated = await db.admissionApplication.findUnique({ where: { id } })
      }
    } else {
      updated = await db.admissionApplication.update({ where: expected, data })
    }

    if (status === 'REJECTED') {
      await notify(
        app.userId || null,
        'ADMISSION',
        'نتيجة طلب الالتحاق',
        `نأسف — لم يُقبَل طلب الالتحاق (${app.reference}) بعد دراسته. يمكنك التواصل مع الإدارة لمعرفة التفاصيل.`
      )
      // بريد قرار الرفض
      emailAdmissionDecision(app.email, app.fullName, app.reference, app.program, false).catch(() => {})
      await audit(user, AUDIT_ACTIONS['REJECT_ADMISSION'] || 'REJECT_ADMISSION', 'AdmissionApplication', id, `رفض ${app.fullName} (${app.reference})`)
      return NextResponse.json({ ok: true, application: updated })
    }

    await audit(user, AUDIT_ACTIONS[`UPDATE_ADMISSION_STATUS`] || 'تحديث حالة طلب', 'AdmissionApplication', id,
      `${app.reference}: ${STATUS_LABEL[app.status] || app.status} ← ${STATUS_LABEL[status] || status}`)

    return NextResponse.json({ ok: true, application: updated })
  } catch (e: any) {
    if (e?.code === 'P2010' && ['55P03', '40P01', '40001'].includes(String(e?.meta?.code))) {
      return NextResponse.json({ error: 'تغيّر الطلب، حدّث الصفحة وأعد المحاولة.', code: 'CONCURRENT_REVIEW' }, { status: 409 })
    }
    if (e?.code === 'P2025' && e.meta?.modelName === 'AdmissionApplication') {
      return NextResponse.json({ error: 'تغيّر الطلب، حدّث الصفحة وأعد المحاولة.', code: 'CONCURRENT_REVIEW' }, { status: 409 })
    }
    if (e?.message === 'INVALID_ENGLISH_NAME') {
      return NextResponse.json({ error: "الاسم بالإنجليزي يجب أن يحتوي على حروف لاتينية ومسافات و . - ' فقط" }, { status: 400 })
    }
    if (e instanceof ComprehensiveExamPhase2Error) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status })
    }
    if (e?.code === 'P2034') return NextResponse.json({ error: 'تزامن تحديث آخر على طلب المعادلة — حدّث الطلب وأعد المحاولة', code: 'CONCURRENT_REVIEW' }, { status: 409 })
    console.error('admin admissions PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تحديث الطلب' }, { status: 500 })
  }
}
