import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { isAactTestEmail } from '@/lib/prod-safety'
import { assignedHumanSupervisorForStudent } from '@/lib/supervisor-scope'
import { getSemesterState, windowContextFor } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// التماس مراجعة تصحيح امتحان الوحدة — مرآة التماس الامتحان الفصلي،
// متاح لجميع الطلاب المؤهلين، ويُوجَّه للإدارة دائمًا وللمشرف البشري المعيّن للبرنامج إن وُجد.

// POST /api/unit-exam/appeal — الطالب يقدّم الالتماس
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const { attemptId, reason } = await req.json().catch(() => ({}))
    if (!attemptId || !String(reason || '').trim()) {
      return NextResponse.json({ error: 'اكتب سبب الالتماس بوضوح لتراجعه الإدارة أو المشرف المختص' }, { status: 400 })
    }
    const dbAny = db as any
    const attempt: any = await dbAny.examAttempt.findUnique({
      where: { id: String(attemptId) },
      include: { exam: { select: { title: true, unit: { select: { title: true, id: true, semester: true, programId: true } } } } },
    })
    if (!attempt || attempt.userId !== user.id) {
      return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404 })
    }
    if (attempt.status !== 'GRADED') {
      return NextResponse.json({ error: 'لا يمكن تقديم التماس إلا على محاولة مصححة ومعتمدة', code: 'APPEAL_REQUIRES_GRADED_ATTEMPT' }, { status: 409 })
    }
    if (attempt.appealStatus === 'PENDING') {
      return NextResponse.json({ error: 'التماسك قيد المراجعة بالفعل' }, { status: 409 })
    }
    if (attempt.appealStatus === 'REVIEWED') {
      return NextResponse.json({ error: 'تمت مراجعة التماسك مسبقًا — اطّلع على الرد' }, { status: 409 })
    }
    // مراجعة الدرجة المصححة لا تتطلب نافذة تسليم مفتوحة؛
    // تُمنع بعد ختم نتيجة الفصل أو إصدار الشهادة فقط.
    {
      const unitRef = attempt.exam?.unit
      if (unitRef?.programId && unitRef?.semester) {
        const ctx = await windowContextFor(db, user.id, unitRef.programId)
        if (!ctx) return NextResponse.json({ error: 'التسجيل الدراسي غير موجود', code: 'ENROLLMENT_NOT_FOUND' }, { status: 404 })
        if (ctx.enrollment.status === 'CERTIFIED' || (ctx.enrollment.status === 'COMPLETED' && ctx.enrollment.certificateNo)) {
          return NextResponse.json({ error: 'أُصدرت شهادة هذا البرنامج؛ تُراجع الإدارة للحالات الاستثنائية.', code: 'PROGRAM_CERTIFIED' }, { status: 409 })
        }
        const state = await getSemesterState(db, ctx.enrollment.id, unitRef.semester)
        const approval = await db.semesterResultApproval?.findUnique?.({
          where: { enrollmentId_semester: { enrollmentId: ctx.enrollment.id, semester: unitRef.semester } }, select: { id: true },
        })
        if (state?.status === 'CLOSED' || approval) {
          return NextResponse.json({ error: 'أُغلق الفصل واعتُمدت نتيجته؛ انتهت الالتماسات العادية لهذا الفصل.', code: 'SEMESTER_CLOSED' }, { status: 409 })
        }
      }
    }

    const filed = await db.$transaction(async tx => {
      // Claim this attempt and save its in-app notices atomically. A failed
      // notice write must leave the attempt eligible for another submission.
      const claimed = await tx.examAttempt.updateMany({
        where: { id: attempt.id, userId: user.id, status: 'GRADED', appealStatus: attempt.appealStatus ?? null },
        data: { appealStatus: 'PENDING', appealReason: String(reason).trim().slice(0, 2000), appealedAt: new Date() },
      })
      if (claimed.count !== 1) return false

      const programId = attempt.exam?.unit?.programId
      const prog = programId ? await tx.program?.findUnique?.({ where: { id: programId }, select: { titleAr: true } }).catch(() => null) : null
      const programPart = prog?.titleAr ? ` في برنامج «${prog.titleAr}»` : ''
      const unitPart = attempt.exam?.unit?.title ? ` — وحدة: «${attempt.exam.unit.title}»` : ''
      const compactReason = String(reason).replace(/\s+/g, ' ').trim()
      const reasonPart = compactReason ? ` — السبب: «${compactReason.length > 110 ? `${compactReason.slice(0, 110)}…` : compactReason}»` : ''
      const admins = await tx.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true, email: true } })
      const notices = admins.filter(admin => !isAactTestEmail(admin.email)).map(admin => ({
        userId: admin.id,
        type: 'GENERAL',
        title: 'التماس مراجعة على امتحان وحدة',
        body: `الطالب ${user.name} التمس مراجعة تصحيح «${attempt.exam.title}»${unitPart}${programPart}${reasonPart} — بانتظار المراجعة اليدوية.`,
        link: 'admin',
      }))
      const assigned = programId ? await assignedHumanSupervisorForStudent(user.id, programId, tx) : null
      // An active administrator assigned as supervisor already has a notice
      // in their administration queue. Do not send the same appeal twice.
      if (assigned && !notices.some(notice => notice.userId === assigned.supervisorId)) {
        const supervisor = await tx.user.findUnique({ where: { id: assigned.supervisorId }, select: { email: true } })
        if (supervisor && !isAactTestEmail(supervisor.email)) notices.push({
          userId: assigned.supervisorId,
          type: 'GENERAL',
          title: 'التماس مراجعة جديد من طالبك',
          body: `الطالب ${user.name} التمس مراجعة تصحيح «${attempt.exam.title}»${unitPart}${programPart}${reasonPart} — بانتظار بتّك في بوابتك.`,
          link: '/?view=supervisor',
        })
      }
      if (notices.length) await tx.notification.createMany({ data: notices })
      return true
    })
    if (!filed) {
      return NextResponse.json({ error: 'تغيّرت حالة المحاولة؛ حدّث الصفحة للتحقق من حالة الالتماس' }, { status: 409 })
    }

    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولًا' }, { status: 401 })
    console.error('unit-exam appeal POST error:', e)
    return NextResponse.json({ error: 'تعذر تقديم الالتماس' }, { status: 500 })
  }
}

// GET /api/unit-exam/appeal?attemptId=xxx — حالة الالتماس + هل هو متاح أصلًا
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const attemptId = req.nextUrl.searchParams.get('attemptId')
    if (!attemptId) return NextResponse.json({ error: 'معرف المحاولة مطلوب' }, { status: 400 })
    const dbAny = db as any
    const attempt: any = await dbAny.examAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, userId: true, score: true, passed: true, status: true, appealStatus: true, appealReason: true, appealResponse: true, appealedAt: true, exam: { select: { unit: { select: { programId: true, semester: true } } } } },
    })
    if (!attempt || attempt.userId !== user.id) {
      return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404 })
    }
    const { exam, ...appeal } = attempt
    let canAppeal = attempt.status === 'GRADED' && (attempt.appealStatus ?? 'NONE') === 'NONE'
    if (canAppeal && exam?.unit?.programId && exam.unit.semester) {
      const ctx = await windowContextFor(db, user.id, exam.unit.programId)
      if (!ctx || ctx.enrollment.status === 'CERTIFIED' || (ctx.enrollment.status === 'COMPLETED' && ctx.enrollment.certificateNo)) {
        canAppeal = false
      } else {
        const state = await getSemesterState(db, ctx.enrollment.id, exam.unit.semester)
        const approval = await db.semesterResultApproval?.findUnique?.({
          where: { enrollmentId_semester: { enrollmentId: ctx.enrollment.id, semester: exam.unit.semester } }, select: { id: true },
        })
        canAppeal = state?.status !== 'CLOSED' && !approval
      }
    }
    return NextResponse.json({ appeal, canAppeal })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولًا' }, { status: 401 })
    return NextResponse.json({ error: 'خطأ في تحميل حالة الالتماس' }, { status: 500 })
  }
}
