import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'
import { notify } from '@/lib/notify'
import { getAdmissionTuitionPlan, roundMoney } from '@/lib/tuition-installments'

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const admissionId = req.nextUrl.searchParams.get('admissionId')
    const appealId = req.nextUrl.searchParams.get('appealId')
    if (admissionId !== null || appealId !== null) {
      if (!admissionId || !appealId) return NextResponse.json({ error: 'حدد الطلب والالتماس' }, { status: 400 })
      const app = await db.admissionApplication.findFirst({
        where: { id: admissionId, ...studentAdmissionOwnershipWhere(user) },
        select: { id: true },
      })
      if (!app) return NextResponse.json({ error: 'الطلب غير مرتبط بحسابك' }, { status: 403 })
      const appeal = await db.tuitionInstallmentAppeal.findFirst({
        where: { id: appealId, admissionId: app.id, userId: user.id },
        select: { id: true, status: true, requestedInitialAmount: true, reason: true, proposedSchedule: true },
      })
      if (!appeal) return NextResponse.json({ error: 'الالتماس غير متاح ضمن الطلب' }, { status: 404 })
      return NextResponse.json({ appeal }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const appeals = await db.tuitionInstallmentAppeal.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    })
    return NextResponse.json({ appeals })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    console.error('tuition appeals GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الالتماسات' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const body = await req.json()
    const admissionId = String(body?.admissionId || '')
    const requestedInitialAmount = roundMoney(Number(body?.requestedInitialAmount || 0))
    const proposedSchedule = typeof body?.proposedSchedule === 'string' ? body.proposedSchedule.trim().slice(0, 1500) : ''
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 1500) : ''

    if (!admissionId) return NextResponse.json({ error: 'رقم الطلب مطلوب' }, { status: 400 })
    if (!Number.isFinite(requestedInitialAmount) || requestedInitialAmount <= 0) return NextResponse.json({ error: 'أدخل مبلغ الدفعة الأولى المقترحة' }, { status: 400 })

    const app = await db.admissionApplication.findFirst({
      where: { id: admissionId, ...studentAdmissionOwnershipWhere(user) },
      include: { programRef: { select: { id: true } } },
    })
    if (!app) return NextResponse.json({ error: 'الطلب غير مرتبط بحسابك' }, { status: 403 })

    const plan = await getAdmissionTuitionPlan(app.id)
    if (!plan || plan.totalTuition <= 0) return NextResponse.json({ error: 'لا توجد فاتورة رسوم دراسية قابلة للتقسيط لهذا الطلب' }, { status: 400 })
    if (!plan.canRequestInstallmentAppeal) {
      return NextResponse.json({ error: plan.installmentAppealBlockedReason || 'لا يمكن تقديم طلب التقسيط حالياً' }, { status: 400 })
    }
    if (requestedInitialAmount >= plan.remainingTuition) return NextResponse.json({ error: 'المبلغ المقترح يساوي أو يتجاوز المتبقي؛ يمكنك سداد الفاتورة مباشرة' }, { status: 400 })

    const appeal = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${app.id} FOR UPDATE`
      const locked = await tx.admissionApplication.findFirst({
        where: { id: app.id, ...studentAdmissionOwnershipWhere(user) },
        select: { id: true, userId: true, programId: true, program: true, status: true },
      })
      if (!locked || locked.userId !== app.userId || locked.programId !== app.programId ||
          locked.program !== app.program || locked.status !== app.status) throw new Error('INSTALLMENT_ADMISSION_CHANGED')
      const existing = await tx.tuitionInstallmentAppeal.findFirst({
        where: { admissionId: app.id, status: { in: ['PENDING', 'APPROVED'] } },
        orderBy: { createdAt: 'desc' },
      })
      if (existing) throw new Error(existing.status === 'APPROVED' ? 'INSTALLMENT_APPEAL_APPROVED_EXISTS' : 'INSTALLMENT_APPEAL_PENDING_EXISTS')
      return tx.tuitionInstallmentAppeal.create({
        data: {
          admissionId: app.id,
          userId: user.id,
          programId: locked.programId || null,
          enrollmentId: null,
          requestedInitialAmount,
          proposedSchedule: proposedSchedule || null,
          reason: reason || null,
        },
      })
    })

    const admins = await db.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } })
    const programPart = app.program ? ` لبرنامج «${app.program}»` : ''
    const compactReason = String(reason || '').replace(/\s+/g, ' ').trim()
    const reasonPart = compactReason ? ` — السبب: «${compactReason.length > 100 ? `${compactReason.slice(0, 100)}…` : compactReason}»` : ''
    for (const admin of admins) {
      await notify(
        admin.id,
        'PAYMENT',
        'التماس تقسيط رسوم دراسية بانتظار القرار',
        `الطالب ${app.fullName} قدّم التماس تقسيط${programPart} (طلب ${app.reference}): دفعة أولى ${requestedInitialAmount}$ من أصل ${plan.totalTuition}$${reasonPart}.`,
        '/?view=admin&tab=finance'
      ).catch(() => {})
    }

    return NextResponse.json({ ok: true, appeal })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    if (e?.message === 'INSTALLMENT_ADMISSION_CHANGED') return NextResponse.json({ error: 'تغيّر ارتباط الطلب أو البرنامج أثناء المعالجة. حدّث الصفحة قبل تقديم الالتماس.', code: 'INSTALLMENT_ADMISSION_CHANGED' }, { status: 409 })
    if (e?.message === 'INSTALLMENT_APPEAL_APPROVED_EXISTS') return NextResponse.json({ error: 'يوجد طلب تقسيط معتمد بالفعل' }, { status: 409 })
    if (e?.message === 'INSTALLMENT_APPEAL_PENDING_EXISTS') return NextResponse.json({ error: 'يوجد التماس تقسيط قيد الدراسة بالفعل' }, { status: 409 })
    console.error('tuition appeals POST error:', e)
    return NextResponse.json({ error: 'تعذر إرسال الالتماس' }, { status: 500 })
  }
}
