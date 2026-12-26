import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'
import { nextInvoiceNo } from '@/lib/settings'
import { applyScholarshipToNewInvoiceData } from '@/lib/payment-waivers'
import { getAdmissionTuitionPlan, roundMoney } from '@/lib/tuition-installments'
import { readTuitionCollectionBalance } from '@/lib/tuition-collection'

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const body = await req.json()
    const admissionId = String(body?.admissionId || '')
    const amount = roundMoney(Number(body?.amount || 0))
    if (!admissionId || !Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json({ error: 'حدد الطلب والمبلغ' }, { status: 400 })
    }

    const app = await db.admissionApplication.findFirst({
      where: { id: admissionId, ...studentAdmissionOwnershipWhere(user) },
      select: {
        id: true,
        userId: true,
        email: true,
        fullName: true,
        reference: true,
        program: true,
        programId: true,
        status: true,
      },
    })
    if (!app) return NextResponse.json({ error: 'الطلب غير مرتبط بحسابك' }, { status: 403 })

    const plan = await getAdmissionTuitionPlan(app.id)
    if (!plan) return NextResponse.json({ error: 'تعذر قراءة خطة الرسوم' }, { status: 400 })
    if (!plan.applicationFeePaid) {
      return NextResponse.json({ error: 'لا يمكن إنشاء دفعة رسوم دراسية قبل سداد رسوم التقديم وحجز المقعد.' }, { status: 400 })
    }
    if (plan.appealStatus !== 'APPROVED') {
      return NextResponse.json({ error: 'الدفع الجزئي متاح فقط بعد موافقة الإدارة على التماس التقسيط' }, { status: 400 })
    }
    if (plan.remainingTuition <= 0) {
      return NextResponse.json({ error: 'لا توجد رسوم متبقية' }, { status: 400 })
    }

    const pendingInstallments = await db.payment.findMany({
      where: { admissionId: app.id, purpose: 'TUITION_INSTALLMENT', status: 'UNPAID' },
      select: { amount: true, invoiceNo: true },
    })
    if (pendingInstallments.length > 0) {
      return NextResponse.json(
        { error: `توجد فاتورة دفعة غير مسددة بالفعل (${pendingInstallments[0].invoiceNo}). ادفعها أو راجع الإدارة قبل إنشاء دفعة جديدة.` },
        { status: 400 }
      )
    }

    const availableToInvoice = roundMoney(plan.remainingTuition)
    const requiredInitialRemaining =
      plan.approvedInitialAmount !== null && app.status === 'AWAITING_TUITION'
        ? roundMoney(Math.max(0, plan.approvedInitialAmount - plan.paidTuition))
        : 0

    if (requiredInitialRemaining > 0 && Math.abs(amount - requiredInitialRemaining) > 0.009) {
      return NextResponse.json(
        { error: `يجب أن تكون الدفعة الأولى المعتمدة ${requiredInitialRemaining}$ حتى يتم تفعيل التسجيل الدراسي.` },
        { status: 400 }
      )
    }
    if (amount > availableToInvoice) {
      return NextResponse.json({ error: `المبلغ يتجاوز المتبقي غير المفوتر: ${availableToInvoice}$` }, { status: 400 })
    }

    let payment: any = null
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        payment = await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
          // The actor and exact programme must still match after the lock.
          // Earlier eligibility/amount checks cannot authorize a reassigned row.
          const locked = await tx.admissionApplication.findFirst({
            where: { id: app.id, ...studentAdmissionOwnershipWhere(user) },
            select: { id: true, userId: true, programId: true, program: true, status: true, fullName: true, email: true },
          })
          if (!locked || locked.userId !== app.userId || locked.programId !== app.programId ||
              locked.program !== app.program || locked.status !== app.status) throw new Error('INSTALLMENT_ADMISSION_CHANGED')
          const existingPending = await tx.payment.findFirst({
            where: { admissionId: app.id, purpose: 'TUITION_INSTALLMENT', status: 'UNPAID' },
            select: { invoiceNo: true },
          })
          if (existingPending) {
            throw new Error(`DUPLICATE_INSTALLMENT:${existingPending.invoiceNo}`)
          }
          // The original approval is part of the eligibility evidence. Lock
          // it after the admission, then read the canonical plan using this
          // transaction, not the global client's earlier snapshot.
          if (plan.appealId) await tx.$queryRaw`SELECT id FROM "TuitionInstallmentAppeal" WHERE id = ${plan.appealId} FOR UPDATE`
          const currentPlan = await getAdmissionTuitionPlan(app.id, undefined, tx)
          if (!currentPlan || !currentPlan.applicationFeePaid ||
              currentPlan.appealStatus !== 'APPROVED' || currentPlan.appealId !== plan.appealId) {
            throw new Error('INSTALLMENT_PLAN_CHANGED')
          }
          const lockedInitialRemaining =
            currentPlan.approvedInitialAmount !== null && locked.status === 'AWAITING_TUITION'
              ? roundMoney(Math.max(0, currentPlan.approvedInitialAmount - currentPlan.paidTuition))
              : 0
          if (lockedInitialRemaining > 0 && Math.abs(amount - lockedInitialRemaining) > 0.009) {
            throw new Error('INSTALLMENT_PLAN_CHANGED')
          }
          const balance = await readTuitionCollectionBalance(app.id, tx)
          if (!balance || amount > currentPlan.remainingTuition || amount > balance.remaining) throw new Error('TUITION_BALANCE_CHANGED')
          const installmentInvoiceData = await applyScholarshipToNewInvoiceData(tx, {
            invoiceNo: await nextInvoiceNo(tx),
            purpose: 'TUITION_INSTALLMENT',
            description: `دفعة جزئية من الرسوم الدراسية — ${locked.program}`,
            amount,
            currency: 'USD',
            status: 'UNPAID',
            admissionId: app.id,
            userId: locked.userId || user.id,
            payerName: locked.fullName,
            payerEmail: locked.email,
          })
          return tx.payment.create({ data: installmentInvoiceData })
        })
        break
      } catch (error: any) {
        if (error?.code === 'P2002' && attempt < 5) continue
        throw error
      }
    }

    return NextResponse.json({ ok: true, payment })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    if (String(e?.message || '').startsWith('DUPLICATE_INSTALLMENT:')) {
      const invoiceNo = String(e.message).split(':')[1] || ''
      return NextResponse.json({ error: `توجد فاتورة دفعة غير مسددة بالفعل (${invoiceNo}). ادفعها أو راجع الإدارة قبل إنشاء دفعة جديدة.` }, { status: 409 })
    }
    if (e?.message === 'INSTALLMENT_ADMISSION_CHANGED') return NextResponse.json({ error: 'تغيّر ارتباط الطلب أو البرنامج أثناء المعالجة. حدّث الصفحة قبل إنشاء القسط.', code: 'INSTALLMENT_ADMISSION_CHANGED' }, { status: 409 })
    if (e?.message === 'INSTALLMENT_PLAN_CHANGED') return NextResponse.json({ error: 'تغيّرت خطة التقسيط أو الدفعة الأولى أو حالة رسوم التقديم. حدّث الصفحة قبل إنشاء القسط.', code: 'INSTALLMENT_PLAN_CHANGED' }, { status: 409 })
    if (e?.message === 'TUITION_BALANCE_CHANGED') return NextResponse.json({ error: 'تغيّر الرصيد المتبقي أثناء المعالجة. حدّث الصفحة قبل إنشاء القسط.' }, { status: 409 })
    console.error('installment payment POST error:', e)
    return NextResponse.json({ error: 'تعذر إنشاء دفعة جزئية' }, { status: 500 })
  }
}
