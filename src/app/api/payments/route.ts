import { NextRequest, NextResponse } from 'next/server'
import { excludeTrainerPayments, trainerApplicationWhere, trainerPaymentWhere } from '@/lib/trainer-portal-scope'
import { checkoutAgentSelect, checkTrainerCheckout } from '@/lib/trainer-checkout'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { markInvoicePaid } from '@/lib/settle-payment'
import { isProductionRuntime, sandboxPaymentsAllowed, sandboxPaymentsBlockedMessage } from '@/lib/payments'
import { getAdmissionTuitionPlan } from '@/lib/tuition-installments'
import { isVerifiedStudent, repairVerifiedStudentRecordOwnership, studentAdmissionOwnershipWhere, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { getStorageDownloadPathForKey } from '@/lib/storage'
import { visibleOnStudentInvoiceList } from '@/lib/payment-proof-view'
import { readStudentRefundHistory, unavailableStudentRefundHistory } from '@/lib/student-refund-history'

// GET /api/payments — فواتير المستخدم (حسب حسابه أو بريده في طلبات الالتحاق)
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ payments: [] })
    const query = req?.nextUrl.searchParams
    const scope = query?.get('scope')
    const plan = query?.get('plan')
    if (plan != null && (scope || query?.has('target') || query?.getAll('plan').length !== 1 || !/^[a-zA-Z0-9_-]+$/.test(plan))) {
      return NextResponse.json({ error: 'حدّد خطة رسوم واحدة' }, { status: 400 })
    }
    if (scope === 'trainer-access') {
      const row = await db.agentApplication.findFirst({ where: trainerApplicationWhere(user), select: { id: true } })
      return NextResponse.json({ hasTrainerPortal: Boolean(row) }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const requestId = query?.get('request')?.trim()
    const trainerScope = scope === 'trainer'
    if (trainerScope && !requestId) return NextResponse.json({ payments: [], tuitionPlans: [] })
    const legacyInvoice = query?.get('target')?.trim()
    const trainerInvoice = !trainerScope && legacyInvoice
      ? await db.payment.findFirst({
          where: { ...trainerPaymentWhere(user), invoiceNo: legacyInvoice },
          select: { agentId: true },
        })
      : null
    if (trainerInvoice?.agentId) {
      return NextResponse.json({ trainerRequestId: trainerInvoice.agentId, payments: [], tuitionPlans: [] }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    if (!trainerScope) await repairVerifiedStudentRecordOwnership(user).catch(() => null)
    const ownAdmissions = trainerScope ? [] : await db.admissionApplication.findMany({
      where: { ...studentAdmissionOwnershipWhere(user), ...(plan ? { id: plan } : {}) },
      select: { id: true, reference: true, program: true, programId: true, fullName: true, enrollment: {select:{id:true,userId:true,programId:true}} },
    })
    const admissionIds = ownAdmissions.map((a) => a.id)
    if (plan && !admissionIds.includes(plan)) {
      return NextResponse.json({ error: 'خطة الرسوم غير متاحة لهذا الحساب' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const payments = await db.payment.findMany({
      where: trainerScope ? trainerPaymentWhere(user, requestId) : { AND: [studentPaymentOwnershipWhere(user), excludeTrainerPayments], ...(plan ? { admissionId: plan } : {}) },
      orderBy: { createdAt: 'desc' },
      include: {
        enrollment: { select: { admissionId: true } },
        proofs: {
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            proofType: true,
            status: true,
            note: true,
            adminNote: true,
            declaredAmount: true,
            declaredAmountCents: true,
            fileName: true,
            mimeType: true,
            fileSize: true,
            checksum: true,
            storageKey: true,
            createdAt: true,
            reviewedAt: true,
          },
        },
        waiverCodes: {
          where: { status: { in: ['ISSUED', 'VERIFIED'] } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, codePreview: true, waiverType: true, requestedAmount: true, status: true, expiresAt: true, verifiedAt: true, approvedAt: true },
        },
      },
    })
    // إثراء البيانات بمرجع الطلب وخطط التقسيط الدراسية
    const refById: Record<string, string> = {}
    for (const a of ownAdmissions) refById[a.id] = a.reference
    const tuitionPlans = (await Promise.all(admissionIds.map((id) => getAdmissionTuitionPlan(id)))).filter(Boolean)
    const approvedInstallmentAdmissions = new Set(tuitionPlans.filter((p: any) => p?.appealStatus === 'APPROVED' || p?.tuitionReferenceOnly === true).map((p: any) => p.admissionId))
    const visiblePayments = payments.filter(payment => visibleOnStudentInvoiceList(payment, approvedInstallmentAdmissions))
    const refundHistory = !trainerScope && isVerifiedStudent(user)
      ? await readStudentRefundHistory(db, user.id, ownAdmissions, plan ?? null)
          .catch(() => unavailableStudentRefundHistory(user.id))
      : undefined
    return NextResponse.json({
      payments: visiblePayments.map((p) => ({
        ...p,
        enrollment: undefined,
        reference: refById[p.admissionId || p.enrollment?.admissionId || ''] || null,
        proofs: (p.proofs || []).map((proof) => {
          const { storageKey, storageUrl, ...safeProof } = proof as any
          return {
            ...safeProof,
            fileUrl: storageKey ? getStorageDownloadPathForKey(storageKey) : null,
            downloadUrl: storageKey ? getStorageDownloadPathForKey(storageKey) : null,
          }
        }),
      })),
      tuitionPlans,
      ...(refundHistory ? { refundHistory } : {}),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e) {
    console.error('payments GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل المدفوعات' }, { status: 500 })
  }
}

// POST /api/payments — تأكيد سداد فاتورة داخل المنصة (SANDBOX أو طرق المراجعة اليدوية)
// عند وجود مفاتيح مزود حقيقي (Stripe/PayPal) يستخدم الطالب /api/payments/checkout للحصول على رابط الدفع،
// ويُعتمد السداد تلقائياً عبر Webhook — لكن هذا المسار يبقى مدعوماً للطرق اليدوية والتأكيد الآمن
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول لإتمام السداد' }, { status: 401 })
    }
    const { invoiceNo, method } = await req.json()
    if (!invoiceNo || !method) {
      return NextResponse.json({ error: 'رقم الفاتورة وطريقة الدفع مطلوبان' }, { status: 400 })
    }
    const payment = await db.payment.findUnique({ where: { invoiceNo }, include: { agent: { select: checkoutAgentSelect } } })
    if (!payment) return NextResponse.json({ error: 'الفاتورة غير موجودة' }, { status: 404 })
    if (payment.status === 'PAID') {
      return NextResponse.json({ error: 'الفاتورة مسددة بالفعل' }, { status: 400 })
    }
    if (payment.status === 'WAIVED') {
      return NextResponse.json({ error: 'الفاتورة معفاة ولا يمكن تحويلها إلى مدفوعة' }, { status: 400 })
    }

    // تحقق ملكية صارم: الطالب يملك الفاتورة فقط إذا كان بريد الطلب/الفاتورة يطابق بريده المؤكد.
    const email = user.email.toLowerCase()
    const isPrivileged = user.role === 'ADMIN'
    const trainer = await checkTrainerCheckout(payment, user, isPrivileged)
    if (trainer && !trainer.ok) return NextResponse.json({ error: trainer.error }, { status: trainer.status })
    let owns = isPrivileged
    if (trainer) {
      owns = trainer.ok
    } else if (!owns && payment.admissionId) {
      const app = await db.admissionApplication.findUnique({
        where: { id: payment.admissionId },
        select: { id: true, userId: true, email: true },
      })
      const verifiedEmailOwner = !!app && user.role === 'STUDENT' && Boolean((user as any).emailVerifiedAt) && (app.email || '').trim().toLowerCase() === email
      if (verifiedEmailOwner && app.userId !== user.id) {
        await db.$transaction([
          db.admissionApplication.update({ where: { id: app.id }, data: { userId: user.id } }),
          db.payment.update({ where: { id: payment.id }, data: { userId: user.id } }),
        ]).catch(() => {})
      }
      owns = verifiedEmailOwner
    } else if (!owns && payment.userId) {
      owns = user.role === 'STUDENT' && Boolean((user as any).emailVerifiedAt) && payment.userId === user.id && (!payment.payerEmail || payment.payerEmail.trim().toLowerCase() === email)
    } else if (!owns && payment.agentId) {
      const agent = await db.agentApplication.findUnique({
        where: { id: payment.agentId },
        select: { email: true },
      })
      owns = !!agent && (agent.email || '').trim().toLowerCase() === email
    } else if (!owns && payment.enrollmentId) {
      const enr = await db.enrollment.findUnique({
        where: { id: payment.enrollmentId },
        select: { userId: true },
      })
      owns = !!enr && enr.userId === user.id
    } else {
      // فاتورة بلا رابط مالك معروف — للإدارة فقط
      owns = isPrivileged
    }
    if (!owns) {
      return NextResponse.json({ error: 'هذه الفاتورة غير مرتبطة بحسابك' }, { status: 403 })
    }

    // فاتورة لها جلسة مزود حقيقي (Stripe/PayPal): لا تُسوّى من هنا أبداً —
    // تُعتمد فقط بعد تحقق خادمي (verify-session أو Webhook موقّع) لمنع تخطي الدفع
    if (payment.providerRef && payment.provider && payment.provider !== 'SANDBOX') {
      return NextResponse.json(
        { error: 'هذه الفاتورة مرتبطة ببوابة دفع حقيقية — يُعتمد سدادها تلقائياً بعد تأكيد المزود (أو عبر زر التحقق بعد العودة من البوابة)' },
        { status: 400 }
      )
    }

    if (isProductionRuntime() && user.role === 'STUDENT') {
      return NextResponse.json({ error: sandboxPaymentsBlockedMessage() }, { status: 403 })
    }

    if (!sandboxPaymentsAllowed() && user.role === 'STUDENT') {
      return NextResponse.json({ error: sandboxPaymentsBlockedMessage() }, { status: 403 })
    }

    const r = await markInvoicePaid(String(invoiceNo), String(method), {
      actor: { id: user.id, name: user.name },
    })
    if (!r.ok) return NextResponse.json({ error: r.error || 'تعذر إتمام الدفع', ...(r.code ? { code: r.code } : {}) }, { status: r.code?.startsWith('TUITION_') ? 409 : 400 })

    return NextResponse.json({ ok: true, payment: r.payment, receiptNo: r.receiptNo })
  } catch (e) {
    console.error('payments POST error:', e)
    return NextResponse.json({ error: 'تعذر إتمام الدفع' }, { status: 500 })
  }
}
