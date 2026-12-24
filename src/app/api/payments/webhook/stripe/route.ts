import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { verifyStripeWebhook } from '@/lib/payments'
import { unsealSettingSecret } from '@/lib/secret-crypto'
import { markInvoicePaid } from '@/lib/settle-payment'
import { paymentAmountCents } from '@/lib/money'
import { resolveCollectionAdmissionId, TuitionCollectionOriginConflict } from '@/lib/tuition-admission-ledger'
import { recordTuitionProviderReceipt, priorTuitionProviderReceipt } from '@/lib/tuition-reconciliation'

const STRIPE_SETTLEMENT_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])

function stripeInvoiceNo(session: any): string {
  return String(session?.client_reference_id || session?.metadata?.invoiceNo || '').trim()
}

async function validateStripeCheckoutSession(session: any): Promise<{ ok: true; invoiceNo: string; paymentId: string; sessionId: string; amountCents: number; currency: string; tuitionAmountMismatch: boolean } | { ok: false; error: string }> {
  const invoiceNo = stripeInvoiceNo(session)
  if (!invoiceNo) return { ok: false, error: 'حدث Stripe لا يحتوي رقم فاتورة' }
  if (session?.payment_status !== 'paid') return { ok: false, error: 'جلسة Stripe ليست بحالة paid' }

  const amountTotal = Number(session?.amount_total)
  if (!Number.isSafeInteger(amountTotal) || amountTotal <= 0) {
    return { ok: false, error: 'حدث Stripe لا يحتوي مبلغاً صحيحاً' }
  }

  const stripeCurrency = String(session?.currency || '').trim().toUpperCase()
  if (!stripeCurrency) return { ok: false, error: 'حدث Stripe لا يحتوي عملة الدفع' }

  const payment = await db.payment.findUnique({
    where: { invoiceNo },
    select: { id: true, invoiceNo: true, purpose: true, admissionId: true, enrollmentId: true, userId: true, amount: true, amountCents: true, currency: true, providerRef: true },
  })
  if (!payment) return { ok: false, error: 'الفاتورة غير موجودة' }

  const invoiceCurrency = String(payment.currency || 'USD').trim().toUpperCase()
  if (payment.providerRef && session?.id && payment.providerRef !== String(session.id)) {
    return { ok: false, error: 'معرف جلسة Stripe لا يطابق جلسة الفاتورة' }
  }
  const amountMismatch = stripeCurrency !== invoiceCurrency || amountTotal !== paymentAmountCents(payment)
  let tuitionAmountMismatch = false
  if (amountMismatch && ['TUITION', 'TUITION_INSTALLMENT'].includes(payment.purpose) && payment.providerRef === String(session?.id || '')) {
    try { tuitionAmountMismatch = !!await resolveCollectionAdmissionId(db, payment) }
    catch (error) { if (error instanceof TuitionCollectionOriginConflict) tuitionAmountMismatch = true; else throw error }
  }
  if (amountMismatch && !tuitionAmountMismatch) return { ok: false, error: 'مبلغ أو عملة Stripe لا يطابق الفاتورة' }
  return { ok: true, invoiceNo: payment.invoiceNo, paymentId: payment.id, sessionId: String(session?.id || ''), amountCents: amountTotal, currency: stripeCurrency, tuitionAmountMismatch }
}

// POST /api/payments/webhook/stripe — نقطة استقبال Webhook من Stripe
// بعد إعداد Webhook في لوحة Stripe يشير إلى هذا المسار مع STRIPE_WEBHOOK_SECRET
// يُعتمد السداد تلقائياً فقط بعد توقيع حديث + حالة paid + مطابقة المبلغ والعملة
export async function POST(req: NextRequest) {
  try {
    const payload = await req.text()
    const sig = req.headers.get('stripe-signature') || ''
    const rows = await db.setting.findMany({
      where: { key: { in: ['STRIPE_WEBHOOK_SECRET'] } },
    })
    const secret = unsealSettingSecret(rows[0]?.value) || process.env.STRIPE_WEBHOOK_SECRET || ''
    if (!secret) {
      return NextResponse.json({ error: 'Webhook secret غير مهيأ' }, { status: 503 })
    }
    if (!(await verifyStripeWebhook(payload, sig, secret))) {
      return NextResponse.json({ error: 'توقيع Webhook غير صحيح' }, { status: 400 })
    }
    const event = JSON.parse(payload)
    if (STRIPE_SETTLEMENT_EVENTS.has(event?.type)) {
      const session = event.data?.object || {}
      if (session.payment_status === 'paid') {
        const prior = await priorTuitionProviderReceipt({
          provider: 'STRIPE', sessionId: String(session.id || ''), invoiceNo: stripeInvoiceNo(session),
          amountCents: Number(session.amount_total), currency: String(session.currency || '').trim().toUpperCase(),
        })
        if (prior) return NextResponse.json({ received: true, settled: false, reconciliationRequired: true, code: prior.refusalCode })
      }
      const validation = await validateStripeCheckoutSession(session)
      if (!validation.ok) {
        console.warn('stripe webhook ignored:', validation.error)
        return NextResponse.json({ received: true, warning: validation.error })
      }
      if (validation.tuitionAmountMismatch) {
        await recordTuitionProviderReceipt({ paymentId: validation.paymentId, invoiceNo: validation.invoiceNo, provider: 'STRIPE', sessionId: validation.sessionId, amountCents: validation.amountCents, currency: validation.currency, refusalCode: 'TUITION_PROVIDER_AMOUNT_MISMATCH' })
        return NextResponse.json({ received: true, settled: false, reconciliationRequired: true, code: 'TUITION_PROVIDER_AMOUNT_MISMATCH' })
      }
      const r = await markInvoicePaid(validation.invoiceNo, 'STRIPE', { viaWebhook: true })
      if (!r.ok && (r.code === 'TUITION_REFERENCE_ONLY' || r.code === 'TUITION_INSTALLMENT_BALANCE_CHANGED' || r.code === 'TUITION_RECONCILIATION_REQUIRED' || r.code === 'TUITION_COLLECTION_BUSY' || r.code === 'TUITION_ORIGIN_CONFLICT')) {
        await recordTuitionProviderReceipt({
          paymentId: validation.paymentId, invoiceNo: validation.invoiceNo, provider: 'STRIPE',
          sessionId: validation.sessionId, amountCents: validation.amountCents, currency: validation.currency, refusalCode: r.code,
        })
        return NextResponse.json({ received: true, settled: false, reconciliationRequired: true, code: r.code })
      }
      if (!r.ok) return NextResponse.json({ received: true, warning: r.error })
    }
    return NextResponse.json({ received: true })
  } catch (e) {
    console.error('stripe webhook error:', e)
    return NextResponse.json({ error: 'خطأ في معالجة الحدث' }, { status: 500 })
  }
}
