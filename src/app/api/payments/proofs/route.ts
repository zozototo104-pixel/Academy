import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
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
import { repairVerifiedStudentRecordOwnership, studentPaymentOwnershipWhere, normalizedEmail } from '@/lib/student-record-ownership'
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

class ProofBindingRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message) }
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

    const paymentWhere: Prisma.PaymentWhereInput = user.role === 'ADMIN' || user.role === 'SUPERVISOR'
      ? { id: paymentId }
      : { AND: [{ id: paymentId }, { OR: [...studentPaymentOwnershipWhere(user).OR, trainerPaymentWhere(user)] }] }
    const paymentSelect = {
      id: true, invoiceNo: true, status: true, method: true, provider: true, description: true, amount: true, userId: true,
      payerEmail: true, amountCents: true, purpose: true, admissionId: true, enrollmentId: true, agentId: true,
      admission: { select: { userId: true, email: true, programId: true } },
      enrollment: { select: { userId: true, programId: true, admissionId: true } },
      agent: { select: { ...checkoutAgentSelect, userId: true, email: true } },
    } as const
    const payment = await db.payment.findFirst({ where: paymentWhere, select: paymentSelect })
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

    // Authorization and payability are not a durable upload grant. Lock
    // the exact invoice and its linked owner records before binding bytes
    // or returning an existing proof after an ambiguous write response.
    const paymentScope = (p: NonNullable<typeof payment>) => [
      p.id, p.invoiceNo, p.userId, p.payerEmail, p.admissionId, p.enrollmentId, p.agentId,
      p.purpose, p.method, p.provider, p.amount, p.amountCents,
      p.admission?.userId, p.admission?.email, p.admission?.programId,
      p.enrollment?.userId, p.enrollment?.programId, p.enrollment?.admissionId,
      p.agent?.userId, p.agent?.email,
    ]
    async function withLockedPayment<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
      return db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${payment!.id} FOR UPDATE`
        if (payment!.enrollmentId) await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE id = ${payment!.enrollmentId} FOR UPDATE NOWAIT`
        const admissionIds = [...new Set([payment!.admissionId, payment!.enrollment?.admissionId].filter((v): v is string => !!v))].sort()
        for (const id of admissionIds) await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${id} FOR UPDATE NOWAIT`
        if (payment!.agentId) await tx.$queryRaw`SELECT id FROM "AgentApplication" WHERE id = ${payment!.agentId} FOR UPDATE NOWAIT`
        // Keep the actor's current authority stable through proof binding.
        // NOWAIT avoids reversing lock order with an account/assignment writer.
        const actorRows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${user.id} FOR SHARE NOWAIT`
        const currentActor = await tx.user.findUnique({ where: { id: user.id }, select: { role: true, status: true, email: true, emailVerifiedAt: true } })
        if (actorRows.length !== 1 || !currentActor || currentActor.status !== 'ACTIVE' || currentActor.role !== user.role ||
          normalizedEmail(currentActor.email) !== normalizedEmail(user.email) || Boolean(currentActor.emailVerifiedAt) !== Boolean(user.emailVerifiedAt)) {
          throw new ProofBindingRefusal(404, 'الفاتورة غير موجودة أو غير مرتبطة بحسابك')
        }
        const fresh = await tx.payment.findFirst({ where: paymentWhere, select: paymentSelect })
        if (!fresh) throw new ProofBindingRefusal(404, 'الفاتورة غير موجودة أو غير مرتبطة بحسابك')
        if (user.role === 'SUPERVISOR') {
          // The existing policy is any assignment to this student, not just
          // the admission attached to the invoice. Lock that actual evidence.
          const assignments = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AdmissionApplication"
            WHERE "supervisorId" = ${user.id} AND "userId" = ${fresh.userId || ''}
            ORDER BY id ASC LIMIT 1 FOR SHARE NOWAIT`
          if (assignments.length !== 1 || !await isAssignedStudent(user as any, fresh.userId || '', undefined, tx)) {
            throw new ProofBindingRefusal(404, 'الفاتورة غير موجودة أو غير مرتبطة بحسابك')
          }
        }
        if (JSON.stringify(paymentScope(fresh)) !== JSON.stringify(paymentScope(payment!))) {
          throw new ProofBindingRefusal(409, 'تغيّر ربط الفاتورة أثناء رفع الإثبات. حدّث الصفحة وأعد المحاولة.')
        }
        if (fresh.purpose === 'RESEARCHER_RENEWAL' && fresh.userId) {
          // Preserve the canonical renewal rule while preventing revocation
          // of the qualifying profile between the check and the proof write.
          const profiles = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "AcademicResearcherProfile"
            WHERE "userId" = ${fresh.userId} FOR SHARE NOWAIT`
          if (profiles.length !== 1) throw new ProofBindingRefusal(409, 'فاتورة التجديد غير مرتبطة بملف باحث قابل للتجديد. راجع الإدارة قبل أي دفع.')
        }
        const payable = await paymentPayabilityRefusal(fresh, 'proof', tx)
        if (payable) throw new ProofBindingRefusal(payable.status, payable.error)
        const trainerState = await checkTrainerCheckout(fresh, user, user.role === 'ADMIN' || user.role === 'SUPERVISOR', tx)
        if (trainerState && !trainerState.ok) throw new ProofBindingRefusal(trainerState.status, trainerState.error)
        return work(tx)
      })
    }

    const hash = checksum(buffer)
    const findExisting = (tx: Prisma.TransactionClient) => tx.paymentProof.findUnique({
      where: { paymentId_checksum: { paymentId: payment.id, checksum: hash } },
    })
    const existing = await withLockedPayment(findExisting)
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

    const proofData = {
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
    }
    let { proof, duplicate } = await writePaymentProof(db, proofData, {
        remove: async key => {
          const removed = await deleteStoredFile(key)
          if (removed) await db.setting.deleteMany({ where: { key: PROOF_INTENT_PREFIX + key } }).catch(() => {})
          return removed
        },
        pending: async (key) => {
          console.error('Payment proof file requires reference verification and cleanup', key)
          await audit({ id: user.id, name: user.name }, 'PAYMENT_PROOF_CLEANUP_PENDING', 'Payment', payment.id, key)
        },
    }, () => withLockedPayment(tx => tx.paymentProof.create({ data: proofData })))

    if (proof.storageKey === stored.key) {
      await db.setting.deleteMany({ where: { key: PROOF_INTENT_PREFIX + stored.key } })
        .catch((error) => console.error('Proof upload marker retained for reconciliation', error))
    }
    if (duplicate) {
      const verified = await withLockedPayment(findExisting)
      if (!verified || verified.id !== proof.id) throw new ProofBindingRefusal(409, 'تغيّر إثبات الدفع أثناء رفعه. حدّث الصفحة قبل المحاولة.')
      proof = verified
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
    if (e instanceof ProofBindingRefusal) return NextResponse.json({ error: e.message }, { status: e.status })
    if (e?.code === 'P2034' || (e?.code === 'P2010' && ['55P03', '40P01', '40001'].includes(String(e?.meta?.code)))) return NextResponse.json({ error: 'تغيّر سجل الفاتورة أثناء الرفع. حدّث الصفحة قبل المحاولة.' }, { status: 409 })
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب لرفع إثبات الدفع' }, { status: 401 })
    console.error('payment proof upload error:', e)
    return NextResponse.json({ error: storageErrorMessage(e) || 'تعذر رفع إثبات الدفع' }, { status: 500 })
  }
}
