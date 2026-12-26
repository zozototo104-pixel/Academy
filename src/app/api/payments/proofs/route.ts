import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'crypto'
import { db } from '@/lib/db'
import { checkoutAgentSelect, checkTrainerCheckout } from '@/lib/trainer-checkout'
import { paymentPayabilityRefusal } from '@/lib/payment-payability'
import { trainerPaymentWhere } from '@/lib/trainer-portal-scope'
import { requireUser } from '@/lib/auth'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { storeFileBuffer, storageErrorMessage, deleteStoredFile } from '@/lib/storage'
import { audit, notify } from '@/lib/notify'
import { isAssignedStudent } from '@/lib/supervisor-scope'
import { repairVerifiedStudentRecordOwnership, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { dollarsToCents, paymentAmountDollars } from '@/lib/money'
import { PROOF_INTENT_PREFIX, writePaymentProof } from '@/lib/payment-proof-write'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_PROOF_BYTES = 8 * 1024 * 1024
const MANUAL_METHODS = new Set(['DIRECT_PAYMENT', 'BANK_TRANSFER', 'USDT', 'CASH'])
const ALLOWED_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
])

function cleanText(value: unknown, max = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function checksum(buffer: Buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function parseDeclaredAmount(value: unknown) {
  const raw = String(value || '').replace(/,/g, '').trim()
  const amount = Number(raw)
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null
}

function proofPayload(proof: any) {
  return {
    id: proof.id,
    paymentId: proof.paymentId,
    proofType: proof.proofType,
    status: proof.status,
    note: proof.note,
    adminNote: proof.adminNote,
    declaredAmount: proof.declaredAmount,
    declaredAmountCents: proof.declaredAmountCents,
    fileName: proof.fileName,
    mimeType: proof.mimeType,
    fileSize: proof.fileSize,
    checksum: proof.checksum,
    createdAt: proof.createdAt,
    reviewedAt: proof.reviewedAt,
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    await repairVerifiedStudentRecordOwnership(user).catch(() => null)

    const form = await req.formData()
    const paymentId = cleanText(form.get('paymentId'), 120)
    const proofType = cleanText(form.get('proofType'), 60) || 'TRANSFER_RECEIPT'
    const note = cleanText(form.get('note'), 700) || null
    const declaredAmount = parseDeclaredAmount(form.get('amount') || form.get('declaredAmount'))
    const file = form.get('file')

    if (!paymentId) return NextResponse.json({ error: 'معرّف الفاتورة مطلوب' }, { status: 400 })
    if (!(file instanceof File)) return NextResponse.json({ error: 'ملف إثبات الدفع مطلوب' }, { status: 400 })
    if (file.size <= 0) return NextResponse.json({ error: 'ملف إثبات الدفع فارغ' }, { status: 400 })
    if (file.size > MAX_PROOF_BYTES) return NextResponse.json({ error: 'حجم ملف الإثبات يجب ألا يتجاوز 8MB' }, { status: 400 })

    const payment = await db.payment.findFirst({
      where: user.role === 'ADMIN' || user.role === 'SUPERVISOR'
        ? { id: paymentId }
        : { AND: [
          { id: paymentId },
          { OR: [...studentPaymentOwnershipWhere(user).OR, trainerPaymentWhere(user)] },
        ] },
      select: { id: true, invoiceNo: true, status: true, method: true, provider: true, description: true, amount: true, userId: true,
        amountCents: true, purpose: true, admissionId: true, enrollmentId: true, agentId: true, agent: { select: checkoutAgentSelect } },
    })
    if (!payment) return NextResponse.json({ error: 'الفاتورة غير موجودة أو غير مرتبطة بحسابك' }, { status: 404 })
    // المشرف يرفع إثباتات لطلابه المعيّنين فقط — بنفس رسالة «غير موجودة»
    // حتى لا يتسرب وجود فواتير طلاب آخرين.
    if (user.role === 'SUPERVISOR' && !(await isAssignedStudent(user as any, payment.userId || ''))) {
      return NextResponse.json({ error: 'الفاتورة غير موجودة أو غير مرتبطة بحسابك' }, { status: 404 })
    }
    // بعد الملكية وقبل التخزين: UNPAID بمبلغ مستحق فقط، وتجديد باحث
    // ملغى/محذوف لا يقبل إثباتاً لمال لن يُمدّد شيئاً.
    const unpayable = await paymentPayabilityRefusal(payment, 'proof')
    if (unpayable) return NextResponse.json({ error: unpayable.error }, { status: unpayable.status })
    const trainer = await checkTrainerCheckout(payment, user, user.role === 'ADMIN' || user.role === 'SUPERVISOR')
    if (trainer && !trainer.ok) return NextResponse.json({ error: trainer.error }, { status: trainer.status })
    if (declaredAmount === null) return NextResponse.json({ error: 'يرجى إدخال مبلغ التحويل الظاهر في إثبات الدفع حتى تتمكن الإدارة من مطابقته.' }, { status: 400 })

    const expectedAmount = paymentAmountDollars(payment)
    if (declaredAmount <= 0) return NextResponse.json({ error: 'مبلغ التحويل يجب أن يكون أكبر من صفر' }, { status: 400 })

    const manualMethod = String(payment.method || payment.provider || '').toUpperCase()
    if (!MANUAL_METHODS.has(manualMethod)) {
      return NextResponse.json({ error: 'ارفع إثبات الدفع بعد اختيار وسيلة دفع يدوية مثل التحويل المباشر أو USDT.' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const signature = validateAdmissionFileSignature({ buffer, fileName: file.name, mimeType: file.type })
    if (!signature.ok) return NextResponse.json({ error: signature.error }, { status: 400 })
    if (!ALLOWED_MIME.has(signature.mimeType)) {
      return NextResponse.json({ error: 'صيغة إثبات الدفع غير مدعومة. ارفع صورة أو PDF أو ملف Word نصي واضح.' }, { status: 400 })
    }

    const hash = checksum(buffer)
    const existing = await db.paymentProof.findUnique({
      where: { paymentId_checksum: { paymentId: payment.id, checksum: hash } },
    })
    if (existing) {
      const savedAmount = existing.declaredAmountCents ?? (existing.declaredAmount == null ? null : dollarsToCents(existing.declaredAmount))
      if (savedAmount !== dollarsToCents(declaredAmount)) return NextResponse.json({ error: 'هذا الملف محفوظ سابقاً بمبلغ مختلف. راجع الإثبات المسجل مع الإدارة.', proof: proofPayload(existing) }, { status: 409 })
      return NextResponse.json({ ok: true, proof: proofPayload(existing), duplicate: true })
    }

    const stored = await storeFileBuffer({
      buffer,
      fileName: file.name || `${payment.invoiceNo}-payment-proof`,
      mimeType: signature.mimeType,
      namespace: `payment-proofs/${payment.id}`,
      beforeWrite: async (storageKey) => {
        await db.setting.create({ data: { key: PROOF_INTENT_PREFIX + storageKey, value: '' } })
      },
    })

    const { proof, duplicate } = await writePaymentProof(db, {
        paymentId: payment.id,
        uploadedById: user.id,
        proofType,
        status: 'PENDING',
        note,
        declaredAmount,
        declaredAmountCents: dollarsToCents(declaredAmount),
        fileName: file.name || `${payment.invoiceNo}-payment-proof`,
        mimeType: signature.mimeType,
        fileSize: buffer.byteLength,
        checksum: hash,
        storageProvider: stored.provider,
        storageKey: stored.key,
        storageUrl: stored.url,
      }, {
        remove: deleteStoredFile,
        pending: async (key) => {
          console.error('Payment proof file requires reference verification and cleanup', key)
          await audit({ id: user.id, name: user.name }, 'PAYMENT_PROOF_CLEANUP_PENDING', 'Payment', payment.id, key)
        },
    })

    if (proof.storageKey === stored.key) {
      await db.setting.deleteMany({ where: { key: PROOF_INTENT_PREFIX + stored.key } })
        .catch((error) => console.error('Proof upload marker retained for reconciliation', error))
    }
    if (duplicate) {
      const savedAmount = proof.declaredAmountCents ?? (proof.declaredAmount == null ? null : dollarsToCents(proof.declaredAmount))
      if (savedAmount !== dollarsToCents(declaredAmount)) return NextResponse.json({ error: 'هذا الملف محفوظ سابقاً بمبلغ مختلف. راجع الإثبات المسجل مع الإدارة.', proof: proofPayload(proof) }, { status: 409 })
      return NextResponse.json({ ok: true, proof: proofPayload(proof), duplicate: true })
    }

    const admins = await db.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true }, take: 20 }).catch(() => [])
    const payerLabel = user.name || user.email || 'طالب'
    const descPart = payment.description ? ` — ${payment.description}` : ''
    await Promise.all(admins.map((admin) => notify(
      admin.id,
      'PAYMENT_PROOF_UPLOADED',
      'إثبات دفع جديد',
      `رفع ${payerLabel} إثبات دفع بمبلغ ${declaredAmount}$ للفاتورة ${payment.invoiceNo}${descPart}.`,
      '/admin?tab=finance',
    )))
    await audit({ id: user.id, name: user.name }, 'UPLOAD_PAYMENT_PROOF', 'Payment', payment.id, `${payment.invoiceNo} — المطلوب ${expectedAmount}$ — المحوّل ${declaredAmount}$ — ${proof.fileName}`)

    return NextResponse.json({ ok: true, proof: proofPayload(proof) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب لرفع إثبات الدفع' }, { status: 401 })
    console.error('payment proof upload error:', e)
    return NextResponse.json({ error: storageErrorMessage(e) || 'تعذر رفع إثبات الدفع' }, { status: 500 })
  }
}
