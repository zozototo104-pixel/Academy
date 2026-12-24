import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { getServiceFlow } from '@/lib/service-flows'
import { getStudentAiSupervisorAccess } from '@/lib/student-ai-access'
import { getAdmissionTuitionPlan } from '@/lib/tuition-installments'
import { repairVerifiedStudentRecordOwnership, studentAdmissionOwnershipWhere, studentDeliverableOwnershipWhere, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { getStorageDownloadPathForKey } from '@/lib/storage'

export const runtime = 'nodejs'

export async function GET() {
  try {
    const user = await requireUser()
    await repairVerifiedStudentRecordOwnership(user).catch(() => null)

    const [rawAdmissions, payments, enrollments, notifications, unread, assignmentSubmissions, thesis, deliverables, aiSupervisorAccess] = await Promise.all([
      db.admissionApplication.findMany({
        where: studentAdmissionOwnershipWhere(user),
        orderBy: { createdAt: 'desc' },
        take: 12,
        select: {
          id: true,
          reference: true,
          status: true,
          program: true,
          programId: true,
          createdAt: true,
          programRef: { select: { titleAr: true, slug: true, category: true } },
          files: { select: { id: true, docType: true, fileName: true, size: true, storageKey: true } },
        },
      }),
      db.payment.findMany({
        where: studentPaymentOwnershipWhere(user),
        orderBy: { createdAt: 'desc' },
        take: 12,
        select: { id: true, admissionId: true, invoiceNo: true, status: true, amount: true, purpose: true, description: true, paidAt: true, createdAt: true },
      }),
      db.enrollment.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: { id: true, programId: true, status: true, studyMode: true, academicStartedAt: true, completedUnits: true, finalScore: true, program: { select: { id: true, titleAr: true } } },
      }),
      db.notification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, type: true, title: true, body: true, link: true, read: true, createdAt: true },
      }),
      db.notification.count({ where: { userId: user.id, read: false } }),
      db.assignmentSubmission.findMany({
        where: { userId: user.id },
        orderBy: { submittedAt: 'desc' },
        take: 8,
        select: { id: true, status: true, score: true, feedback: true, submittedAt: true, assignment: { select: { title: true, points: true, program: { select: { titleAr: true } } } } },
      }),
      db.thesisSubmission.findFirst({
        where: { userId: user.id },
        orderBy: { updatedAt: 'desc' },
        select: { id: true, title: true, status: true, reviewNote: true, defenseDate: true, resultScore: true, reviewedAt: true, updatedAt: true },
      }),
      db.serviceDeliverable.findMany({
        where: { ...studentDeliverableOwnershipWhere(user), status: 'PUBLISHED', visibleToStudent: true },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, admissionId: true, type: true, title: true, createdAt: true },
      }),
      getStudentAiSupervisorAccess(user.id).catch(() => ({ allowed: false, reason: 'تعذر التحقق من تفعيل المشرف الذكي حالياً.', admissionId: null })),
    ])

    const admissions = rawAdmissions.map((a) => {
      const flow = getServiceFlow(a.programRef?.slug)
      const isStudyProgram = flow ? flow.isStudyProgram : a.programRef?.category !== 'SERVICE'
      return {
        ...a,
        files: undefined,
        documents: (a.files || []).map((file) => ({
          id: file.id,
          docType: file.docType,
          fileName: file.fileName,
          size: file.size,
          fileUrl: file.storageKey ? getStorageDownloadPathForKey(file.storageKey) : null,
          downloadUrl: file.storageKey ? getStorageDownloadPathForKey(file.storageKey) : null,
        })),
        requestType: isStudyProgram ? 'STUDY' : 'SERVICE',
        serviceKind: flow?.kind || null,
        displayTitle: a.programRef?.titleAr || a.program,
      }
    })
    const studyAdmissions = admissions.filter((a) => a.requestType === 'STUDY')
    const serviceAdmissions = admissions.filter((a) => a.requestType === 'SERVICE')
    const latestAdmission = admissions[0] || null
    const admissionIds = admissions.map((a) => a.id)
    const tuitionPlans = (await Promise.all(admissionIds.map((id) => getAdmissionTuitionPlan(id).catch(() => null)))).filter(Boolean) as any[]
    const approvedPlanIds = new Set(tuitionPlans.filter((p) => p?.appealStatus === 'APPROVED').map((p) => p.admissionId))
    const visiblePayments = payments.filter((p) => !(p.purpose === 'TUITION' && p.status === 'UNPAID' && p.admissionId && approvedPlanIds.has(p.admissionId)))
    const unpaidPayments = visiblePayments.filter((p) => p.status === 'UNPAID')
    const paidPayments = visiblePayments.filter((p) => p.status === 'PAID')
    const tuitionPlanPaymentNeededCount = tuitionPlans.filter((p) => p?.appealStatus === 'APPROVED' && Number(p?.remainingTuition || 0) > 0).length
    const waitingEnrollment = enrollments.find((e) => e.status === 'WAITING_HUMAN_COHORT') || null
    const activeEnrollment = enrollments.find((e) => e.status === 'ACTIVE')
      || enrollments.find((e) => e.status !== 'WAITING_HUMAN_COHORT') || null

    const latestService = serviceAdmissions[0] || null
    const latestStudy = studyAdmissions[0] || null
    const paidServiceWithoutOutput = serviceAdmissions.find((a) => {
      const servicePayments = payments.filter((p) => p.admissionId === a.id)
      if (!servicePayments.length || !servicePayments.every((p) => p.status === 'PAID')) return false
      return !deliverables.some((d) => d.admissionId === a.id)
    })

    let requiredAction: { title: string; body: string; target: string } | null = null
    if (waitingEnrollment && !activeEnrollment) {
      // Waiting is not unpaid and not active: payments stay recorded, the
      // remaining installment headline is suppressed until launch.
      requiredAction = { title: 'بانتظار دفعة المحاضر البشري', body: `تسجيلك في «${waitingEnrollment.program?.titleAr || 'البرنامج'}» محفوظ ودفعاتك مسجلة، ومدة دراستك لم تبدأ بعد؛ تبدأ عند إطلاق الدفعة رسميًا.`, target: 'notifications' }
    } else if (unpaidPayments.length || tuitionPlanPaymentNeededCount) {
      const count = unpaidPayments.length || tuitionPlanPaymentNeededCount
      requiredAction = { title: 'دفعة مطلوبة', body: `يوجد ${count} دفعة/خطة رسوم تحتاج متابعة.`, target: 'payments' }
    } else if (paidServiceWithoutOutput) {
      requiredAction = { title: 'خدمة مدفوعة بانتظار التسليم', body: `طلب ${paidServiceWithoutOutput.reference || ''} مدفوع. ستظهر المخرجات في تبويب «مخرجاتي» عند نشرها من الإدارة.`, target: 'deliverables' }
    } else if (latestAdmission && ['PENDING', 'UNDER_REVIEW', 'SUBMITTED'].includes(latestAdmission.status)) {
      requiredAction = { title: latestAdmission.requestType === 'SERVICE' ? 'طلب الخدمة قيد المراجعة' : 'طلب الالتحاق قيد المراجعة', body: `طلب ${latestAdmission.reference || ''} بانتظار قرار الإدارة.`, target: 'notifications' }
    } else if (!activeEnrollment && !latestService) {
      requiredAction = { title: 'ابدأ طلباً جديداً', body: 'اختر برنامجاً دراسياً أو خدمة مهنية من صفحة التقديم.', target: 'payments' }
    } else if (thesis?.status === 'PLAN_NEEDS_REVISION') {
      requiredAction = { title: 'عدّل خطة البحث', body: thesis.reviewNote || 'خطة البحث تحتاج تعديلًا قبل الاعتماد.', target: 'thesis' }
    } else if (thesis?.status === 'FINAL_NEEDS_REVISION') {
      requiredAction = { title: 'عدّل البحث النهائي', body: thesis.reviewNote || 'البحث النهائي يحتاج تعديلًا قبل المناقشة.', target: 'thesis' }
    } else if (notifications.some((n) => !n.read)) {
      requiredAction = { title: 'لديك إشعارات جديدة', body: `يوجد ${unread} إشعار غير مقروء.`, target: 'notifications' }
    }

    return NextResponse.json({
      admissions,
      studyAdmissions,
      serviceAdmissions,
      payments: visiblePayments,
      enrollments,
      notifications,
      unread,
      assignmentSubmissions,
      thesis,
      serviceDeliverables: deliverables,
      aiSupervisorAccess,
      summary: {
        latestAdmission,
        latestStudy,
        latestService,
        activeEnrollment,
        waitingEnrollment,
        studyRequests: studyAdmissions.length,
        serviceRequests: serviceAdmissions.length,
        serviceDeliverables: deliverables.length,
        unpaidPayments: Math.max(unpaidPayments.length, tuitionPlanPaymentNeededCount),
        paidPayments: paidPayments.length,
        requiredAction,
      },
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    console.error('student dashboard summary error:', e)
    return NextResponse.json({ error: 'تعذر تحميل ملخص الطالب' }, { status: 500 })
  }
}
