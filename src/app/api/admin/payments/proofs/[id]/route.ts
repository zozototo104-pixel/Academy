import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { tuitionCollectionRefusal } from '@/lib/tuition-collection'
import { requireAdmin } from '@/lib/auth'
import { audit, notify } from '@/lib/notify'
import { markInvoicePaid } from '@/lib/settle-payment'
import { paymentAmountDollars } from '@/lib/money'

type RouteContext = { params: Promise<{ id: string }> }

function cleanText(value: unknown, max = 700) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function manualMethod(method?: string | null, provider?: string | null) {
  const value = String(method || provider || '').toUpperCase()
  return ['DIRECT_PAYMENT', 'BANK_TRANSFER', 'USDT', 'CASH'].includes(value)
}

function paymentRecipient(payment: any) {
  return payment.userId || payment.admission?.userId || payment.enrollment?.userId || null
}


const reviewInclude = {
  payment: { include: {
    admission: { select: { userId: true, programId: true, program: true, status: true, email: true, fullName: true, reference: true } },
    enrollment: { select: { userId: true, programId: true, admissionId: true, status: true } },
  } },
} as const
type ReviewProof = Prisma.PaymentProofGetPayload<{ include: typeof reviewInclude }>
const reviewConflict = { code: 'PAYMENT_PROOF_REVIEW_CONFLICT', error: 'تغيرت الفاتورة أو إثباتها أثناء المراجعة. حدّث البيانات قبل اتخاذ القرار.' }

// Capture the exact evidence being reviewed, not merely the initial status.
const reviewScope = (proof: ReviewProof) => {
  const p = proof.payment
  return [
    proof.id, proof.paymentId, proof.uploadedById, proof.declaredAmount, proof.declaredAmountCents, proof.checksum,
    p.id, p.invoiceNo, p.userId, p.admissionId, p.enrollmentId, p.agentId, p.comprehensiveExamCandidateId,
    p.purpose, p.method, p.provider, p.amount, p.amountCents, p.currency,
    p.admission?.userId, p.admission?.email, p.admission?.programId, p.admission?.program, p.admission?.status,
    p.enrollment?.userId, p.enrollment?.programId, p.enrollment?.admissionId, p.enrollment?.status,
  ]
}

// Common order: Payment -> Enrollment/Admission (NOWAIT) -> proof.
// The accept caller already holds Payment inside the official settlement transaction.
async function reviewUnderPaymentLock(tx: Prisma.TransactionClient, original: ReviewProof) {
  const p = original.payment
  if (p.enrollmentId) await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${p.enrollmentId} FOR UPDATE NOWAIT`
  const ids = [...new Set([p.admissionId, p.enrollment?.admissionId].filter((v): v is string => !!v))].sort()
  for (const id of ids) await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${id} FOR UPDATE NOWAIT`
  await tx.$queryRaw`SELECT id FROM "PaymentProof" WHERE id = ${original.id} FOR UPDATE`
  const current = await tx.paymentProof.findUnique({ where: { id: original.id }, include: reviewInclude })
  if (!current || current.status !== 'PENDING' || current.payment.status !== 'UNPAID' ||
    JSON.stringify(reviewScope(current)) !== JSON.stringify(reviewScope(original))) return null
  const payment = current.payment
  // A legacy null link is not evidence of a different account. Explicit
  // contradictory owners or program/admission links are not safe to review.
  const owners = [payment.userId, payment.admission?.userId, payment.enrollment?.userId].filter(Boolean)
  if (new Set(owners).size > 1 ||
    (payment.admissionId && payment.enrollment?.admissionId && payment.admissionId !== payment.enrollment.admissionId) ||
    (payment.admission?.programId && payment.enrollment?.programId && payment.admission.programId !== payment.enrollment.programId)) return null
  return current
}

function isReviewLockConflict(error: any) {
  return error?.code === 'P2034' || (error?.code === 'P2010' && ['55P03', '40P01', '40001'].includes(String(error?.meta?.code)))
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const admin = await requireAdmin()
    const { id } = await Promise.resolve(context.params)
    const body = await req.json().catch(() => ({}))
    const action = cleanText(body.action, 40).toUpperCase()
    const reason = cleanText(body.reason, 700)
    const confirmUnderpayment = body.confirmUnderpayment === true || body.confirmUnderpayment === 'true'
    if (!id) return NextResponse.json({ error: 'معرّف إثبات الدفع مطلوب' }, { status: 400 })
    if (!['ACCEPT', 'REJECT'].includes(action)) return NextResponse.json({ error: 'الإجراء غير معروف' }, { status: 400 })
    if (action === 'REJECT' && reason.length < 6) {
      return NextResponse.json({ error: 'رفض إثبات الدفع يحتاج سبباً واضحاً يصل للطالب.' }, { status: 400 })
    }

    const proof = await db.paymentProof.findUnique({
      where: { id },
      include: reviewInclude,
    })
    if (!proof) return NextResponse.json({ error: 'إثبات الدفع غير موجود' }, { status: 404 })
    if (!manualMethod(proof.payment?.method, proof.payment?.provider)) {
      return NextResponse.json({ error: 'مراجعة الإثباتات اليدوية متاحة فقط للحوالات وUSDT والنقدي.' }, { status: 400 })
    }
    if (proof.status !== 'PENDING') {
      return NextResponse.json({ error: 'تمت مراجعة هذا الإثبات مسبقاً ولا يمكن تغيير القرار.' }, { status: 409 })
    }
    if (proof.payment?.status === 'PAID') {
      return NextResponse.json({ error: 'الفاتورة مسددة بالفعل ولا يمكن قبول إثبات دفع ثانٍ لها.' }, { status: 409 })
    }
    if (proof.payment?.status === 'WAIVED') {
      return NextResponse.json({ error: 'الفاتورة معفاة ولا يمكن قبول إثبات دفع لها.' }, { status: 409 })
    }

    if (action === 'REJECT') {
      const decided = await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${proof.paymentId} FOR UPDATE`
        const current = await reviewUnderPaymentLock(tx, proof)
        if (!current) return null
        const updatedRows = await tx.paymentProof.updateMany({
          where: { id: current.id, paymentId: current.paymentId, status: 'PENDING' },
          data: { status: 'REJECTED', adminNote: reason, reviewedById: admin.id, reviewedAt: new Date() },
        })
        return updatedRows.count === 1 ? current : null
      })
      if (!decided) return NextResponse.json(reviewConflict, { status: 409 })
      const recipientId = paymentRecipient(decided.payment)
      await notify(
        recipientId,
        'PAYMENT',
        'تم رفض إثبات الدفع',
        `رُفض إثبات الدفع للفاتورة ${proof.payment.invoiceNo}. السبب: ${reason}. ارفع إثباتاً جديداً أو تواصل مع الإدارة.`,
        '/?view=dashboard&tab=payments'
      ).catch(() => null)
      await audit(admin, 'REJECT_PAYMENT_PROOF', 'PaymentProof', proof.id, `${proof.payment.invoiceNo} — ${reason}`)
      const updated = await db.paymentProof.findUnique({ where: { id: proof.id } })
      return NextResponse.json({ ok: true, proof: updated })
    }

    const tuitionRefusal = await tuitionCollectionRefusal(proof.payment)
    if (tuitionRefusal) return NextResponse.json(tuitionRefusal, { status: 409 })

    const expectedAmount = paymentAmountDollars(proof.payment)
    const declaredAmount = Number(proof.declaredAmount || 0)
    if (!declaredAmount || declaredAmount <= 0) {
      return NextResponse.json({ error: 'لا يمكن قبول الإثبات قبل إدخال مبلغ التحويل في طلب الرفع.' }, { status: 400 })
    }
    if (declaredAmount + 0.005 < expectedAmount && !confirmUnderpayment) {
      return NextResponse.json({
        error: 'مبلغ التحويل أقل من المستحق. أكّد القبول الصريح للدفع الناقص إن كان هذا مقصوداً.',
        code: 'UNDERPAYMENT_CONFIRMATION_REQUIRED',
        expectedAmount,
        declaredAmount,
      }, { status: 409 })
    }
    const confirmMethod = proof.payment.method === 'USDT'
      ? 'USDT'
      : proof.payment.method === 'DIRECT_PAYMENT'
        ? 'DIRECT_PAYMENT'
        : proof.payment.method === 'CASH'
          ? 'CASH'
          : 'BANK_TRANSFER'
    const result = await markInvoicePaid(proof.payment.invoiceNo, confirmMethod, {
      actor: { id: admin.id, name: admin.name },
      approvePaymentProof: async (tx, lockedPaymentId) => {
        if(lockedPaymentId!==proof.paymentId)return reviewConflict
        const current = await reviewUnderPaymentLock(tx, proof)
        if (!current) return reviewConflict
        const alreadyAccepted = await tx.paymentProof.findFirst({
          where: { paymentId: current.paymentId, status: 'ACCEPTED', id: { not: current.id } },
          select: { id: true },
        })
        if (alreadyAccepted) return reviewConflict
        const accepted = await tx.paymentProof.updateMany({
          where: { id: current.id, paymentId: current.paymentId, status: 'PENDING' },
          data: { status: 'ACCEPTED', adminNote: reason || `تم قبول إثبات الدفع ومطابقة المبلغ. المبلغ المحوّل ${declaredAmount}$ والمستحق ${expectedAmount}$.`, reviewedById: admin.id, reviewedAt: new Date() },
        })
        return accepted.count === 1 ? null : reviewConflict
      },
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.error || 'تعذر تسوية الفاتورة', ...(result.code ? { code: result.code } : {}) }, { status: result.code?.startsWith('TUITION_') || result.code === reviewConflict.code ? 409 : 400 })
    }

    await audit(admin, 'ACCEPT_PAYMENT_PROOF', 'PaymentProof', proof.id, `${proof.payment.invoiceNo} — ${result.receiptNo || ''}`)
    const updated = await db.paymentProof.findUnique({ where: { id: proof.id } })
    return NextResponse.json({ ok: true, proof: updated, payment: result.payment, receiptNo: result.receiptNo })
  } catch (e: any) {
    if (isReviewLockConflict(e)) return NextResponse.json(reviewConflict, { status: 409 })
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    console.error('admin payment proof review error:', e)
    return NextResponse.json({ error: 'تعذر مراجعة إثبات الدفع' }, { status: 500 })
  }
}
