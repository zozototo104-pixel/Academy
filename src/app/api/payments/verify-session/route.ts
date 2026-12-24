import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { tuitionCollectionRefusal } from '@/lib/tuition-collection'
import { resolveCollectionAdmissionId } from '@/lib/tuition-admission-ledger'
import { getCurrentUser } from '@/lib/auth'
import { getGatewayConfig, verifyStripeSessionPaid, capturePaypalOrder, verifyExistingPaypalOrder, type VerifiedProviderPayment } from '@/lib/payments'
import { markInvoicePaid } from '@/lib/settle-payment'
import { paymentAmountCents } from '@/lib/money'
import { recordTuitionProviderReceipt } from '@/lib/tuition-reconciliation'

// GET /api/payments/verify-session?invoiceNo=... — تحقق خادمي من السداد الفعلي لدى المزود
// يُستدعى عند عودة الطالب من بوابة Stripe/PayPal — لا ثقة أبداً بتأكيد من المتصفح
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    const invoiceNo = req.nextUrl.searchParams.get('invoiceNo')
    if (!invoiceNo) return NextResponse.json({ error: 'رقم الفاتورة مطلوب' }, { status: 400 })

    const payment = await db.payment.findUnique({ where: { invoiceNo } })
    if (!payment) return NextResponse.json({ error: 'الفاتورة غير موجودة' }, { status: 404 })

    // ملكية الفاتورة للمستخدم الحالي
    const email = user.email.toLowerCase()
    let owns = false
    if (payment.userId) owns = payment.userId === user.id
    else if (payment.admissionId) {
      const app = await db.admissionApplication.findUnique({
        where: { id: payment.admissionId },
        select: { userId: true, email: true },
      })
      owns = !!app && (app.userId === user.id || (app.email || '').trim().toLowerCase() === email)
    } else if (payment.agentId) {
      const agent = await db.agentApplication.findUnique({ where: { id: payment.agentId }, select: { email: true } })
      owns = !!agent && (agent.email || '').trim().toLowerCase() === email
    } else if (payment.enrollmentId) {
      const enr = await db.enrollment.findUnique({ where: { id: payment.enrollmentId }, select: { userId: true } })
      owns = !!enr && enr.userId === user.id
    }
    if (!owns) return NextResponse.json({ error: 'هذه الفاتورة غير مرتبطة بحسابك' }, { status: 403 })

    if (payment.status === 'PAID') {
      return NextResponse.json({ ok: true, status: 'PAID', receiptNo: payment.receiptNo })
    }

    const tuitionRefusal = await tuitionCollectionRefusal(payment)
    if (tuitionRefusal) {
      // A visitor to the old success page may already have sent money.
      // Read the provider record; do not capture an order for a reference.
      if (payment.providerRef && (payment.provider === 'STRIPE' || payment.provider === 'PAYPAL') && tuitionRefusal.code !== 'TUITION_RECONCILIATION_REQUIRED') {
        const cfg = await getGatewayConfig()
        const verified = payment.provider === 'STRIPE'
          ? await verifyStripeSessionPaid(payment.providerRef, cfg)
          : await verifyExistingPaypalOrder(payment.providerRef, cfg)
        if (verified.paid && verified.receipt) {
          await recordTuitionProviderReceipt({ paymentId: payment.id, invoiceNo: payment.invoiceNo, provider: payment.provider, sessionId: payment.providerRef, ...verified.receipt, refusalCode: tuitionRefusal.code })
          return NextResponse.json({ ...tuitionRefusal, reconciliationRequired: true }, { status: 409 })
        }
      }
      return NextResponse.json({ ...tuitionRefusal, ...(tuitionRefusal.code === 'TUITION_RECONCILIATION_REQUIRED' ? { reconciliationRequired: true } : {}) }, { status: 409 })
    }

    // فاتورة بلا جلسة مزود حقيقي (SANDBOX أو طريقة يدوية) — تُسدد من مسار التأكيد الداخلي
    if (!payment.providerRef || !payment.provider || payment.provider === 'SANDBOX') {
      return NextResponse.json({ ok: false, status: payment.status, note: 'NO_PROVIDER_SESSION' })
    }

    const cfg = await getGatewayConfig()
    const tuition = ['TUITION', 'TUITION_INSTALLMENT'].includes(payment.purpose) && !!await resolveCollectionAdmissionId(db, payment)
    const v: VerifiedProviderPayment =
      payment.provider === 'STRIPE'
        ? await verifyStripeSessionPaid(payment.providerRef, cfg, tuition ? undefined : { amountCents: paymentAmountCents(payment), currency: payment.currency || 'USD' })
        : await capturePaypalOrder(payment.providerRef, cfg)

    if (v.paid) {
      if (tuition && (payment.provider === 'STRIPE' || payment.provider === 'PAYPAL') &&
          (!v.receipt || v.receipt.amountCents !== paymentAmountCents(payment) || v.receipt.currency !== String(payment.currency || 'USD').toUpperCase())) {
        if (v.receipt) await recordTuitionProviderReceipt({ paymentId: payment.id, invoiceNo: payment.invoiceNo, provider: payment.provider, sessionId: payment.providerRef, ...v.receipt, refusalCode: 'TUITION_PROVIDER_AMOUNT_MISMATCH' })
        return NextResponse.json({ error: 'قبض لدى المزود يحتاج مراجعة المبلغ والعملة قبل التسوية.', reconciliationRequired: true, evidenceRecorded: !!v.receipt }, { status: 409 })
      }
      const r = await markInvoicePaid(payment.invoiceNo, payment.provider, {
        viaWebhook: false,
        actor: { id: user.id, name: user.name },
      })
      if (!r.ok && r.code?.startsWith('TUITION_') && (payment.provider === 'STRIPE' || payment.provider === 'PAYPAL')) {
        if (v.receipt) await recordTuitionProviderReceipt({ paymentId: payment.id, invoiceNo: payment.invoiceNo, provider: payment.provider, sessionId: payment.providerRef, ...v.receipt, refusalCode: r.code })
        return NextResponse.json({ error: r.error || 'تعذر تسوية الفاتورة', code: r.code, reconciliationRequired: true, evidenceRecorded: !!v.receipt }, { status: 409 })
      }
      if (!r.ok) return NextResponse.json({ error: r.error || 'تعذر تسوية الفاتورة', ...(r.code ? { code: r.code } : {}) }, { status: 400 })
      return NextResponse.json({ ok: true, status: 'PAID', receiptNo: r.receiptNo })
    }

    return NextResponse.json({ ok: false, status: 'UNPAID', note: v.error || 'لم يؤكد المزود السداد بعد — إن أكملت الدفع فسيُعتمد تلقائياً عبر Webhook' })
  } catch (e) {
    console.error('verify-session error:', e)
    return NextResponse.json({ error: 'تعذر التحقق من حالة الدفع' }, { status: 500 })
  }
}
