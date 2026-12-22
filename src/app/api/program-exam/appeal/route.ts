import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { registerGraduationRequest } from '@/lib/enrollment-completion'
import { matureSemesterRaisesAfterGrading } from '@/lib/semester-raise-hooks'
import { isAssignedStudent } from '@/lib/supervisor-scope'
import { lockLatestSupervisorAssignment } from '@/lib/supervisor-appeal-scope'
import { getSemesterState, windowContextFor } from '@/lib/semester-lifecycle'
import { isAactTestEmail } from '@/lib/prod-safety'

// ===== 12.2 الاعتراض على نتيجة الامتحان (Appeal) — يُحوَّل للمراجعة اليدوية =====

// POST /api/program-exam/appeal — الطالب يقدم اعتراضاً على نتيجته
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const { attemptId, reason } = await req.json()
    if (!attemptId || !reason?.trim()) {
      return NextResponse.json({ error: 'اكتب سبب الاعتراض بوضوح ليقيمه المشرف البشري' }, { status: 400 })
    }

    const attempt = await db.programExamAttempt.findUnique({
      where: { id: attemptId },
      include: { exam: { select: { title: true, semester: true, programId: true } } },
    })
    if (!attempt || attempt.userId !== user.id) {
      return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404 })
    }
    if (attempt.status !== 'GRADED') {
      return NextResponse.json({ error: 'لا يمكن تقديم اعتراض إلا على محاولة مصححة ومعتمدة', code: 'APPEAL_REQUIRES_GRADED_ATTEMPT' }, { status: 409 })
    }
    if (attempt.appealStatus === 'PENDING') {
      return NextResponse.json({ error: 'اعتراضك قيد المراجعة بالفعل' }, { status: 409 })
    }
    if (attempt.appealStatus === 'REVIEWED') {
      return NextResponse.json({ error: 'تمت مراجعة اعتراضك مسبقاً — اطّلع على الرد' }, { status: 409 })
    }
    // مراجعة الدرجة المصححة لا تتطلب نافذة تسليم مفتوحة؛
    // تُمنع بعد ختم نتيجة الفصل أو إصدار الشهادة فقط.
    {
      const examRef: any = (attempt as any).exam
      if (examRef?.programId && examRef?.semester) {
        const ctx = await windowContextFor(db, user.id, examRef.programId)
        if (!ctx) return NextResponse.json({ error: 'التسجيل الدراسي غير موجود', code: 'ENROLLMENT_NOT_FOUND' }, { status: 404 })
        if (ctx.enrollment.status === 'CERTIFIED' || (ctx.enrollment.status === 'COMPLETED' && ctx.enrollment.certificateNo)) {
          return NextResponse.json({ error: 'أُصدرت شهادة هذا البرنامج؛ تُراجع الإدارة للحالات الاستثنائية.', code: 'PROGRAM_CERTIFIED' }, { status: 409 })
        }
        const state = await getSemesterState(db, ctx.enrollment.id, examRef.semester)
        const approval = await db.semesterResultApproval?.findUnique?.({
          where: { enrollmentId_semester: { enrollmentId: ctx.enrollment.id, semester: examRef.semester } }, select: { id: true },
        })
        if (state?.status === 'CLOSED' || approval) {
          return NextResponse.json({ error: 'أُغلق الفصل واعتُمدت نتيجته؛ انتهت الاعتراضات العادية لهذا الفصل.', code: 'SEMESTER_CLOSED' }, { status: 409 })
        }
      }
    }

    const filed = await db.$transaction(async tx => {
      const claimed = await tx.programExamAttempt.updateMany({
        where: { id: attempt.id, userId: user.id, status: 'GRADED', appealStatus: attempt.appealStatus ?? null },
        data: {
          appealStatus: 'PENDING',
          appealReason: String(reason).trim().slice(0, 2000),
          appealedAt: new Date(),
        },
      })
      if (claimed.count !== 1) return false

      // إشعار الإدارة والمشرف المعيّن لهذا الطالب فقط: الاعتراض يُبتّ عند
      // مشرف الطالب أو الإدارة، وبثّه لكل المشرفين ضجيج وإفصاح بلا داعٍ.
      const admins = await tx.user.findMany({
        where: { role: 'ADMIN' },
        select: { id: true },
      })
      const assigned = attempt.exam?.programId
        ? await tx.admissionApplication.findFirst({
          where: { userId: attempt.userId, programId: attempt.exam.programId, supervisorId: { not: null } },
          orderBy: { createdAt: 'desc' },
          select: { supervisorId: true },
        })
        : null
      const prog = attempt.exam?.programId
        ? await tx.program?.findUnique?.({ where: { id: attempt.exam.programId }, select: { titleAr: true } }).catch(() => null)
        : null
      const programPart = prog?.titleAr ? ` في برنامج «${prog.titleAr}»` : ''
      const semPart = attempt.exam?.semester ? ` (الفصل ${attempt.exam.semester})` : ''
      const compactReason = String(reason).replace(/\s+/g, ' ').trim()
      const reasonPart = compactReason ? ` — السبب: «${compactReason.length > 110 ? `${compactReason.slice(0, 110)}…` : compactReason}»` : ''
      const recipientIds = new Set(admins.map((r) => r.id))
      if (assigned?.supervisorId) recipientIds.add(assigned.supervisorId)
      if (recipientIds.size) await tx.notification.createMany({
        data: [...recipientIds].map(recipientId => ({
          userId: recipientId,
          type: 'GENERAL',
          title: 'اعتراض جديد على نتيجة امتحان',
          body: `الطالب ${user.name} اعترض على نتيجته في «${attempt.exam.title}»${semPart}${programPart}${reasonPart} — يتطلب المراجعة اليدوية من المشرف/الإدارة.`,
          link: 'admin',
        })),
      })
      return true
    })
    if (!filed) {
      return NextResponse.json({ error: 'تغيّرت حالة المحاولة؛ حدّث الصفحة للتحقق من حالة الاعتراض' }, { status: 409 })
    }

    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    console.error('appeal POST error:', e)
    return NextResponse.json({ error: 'تعذر تقديم الاعتراض' }, { status: 500 })
  }
}

// GET: a program-scoped history of graded attempts, independent of exam submission windows.
// Keep the existing attemptId contract for the result screen.
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const attemptId = req.nextUrl.searchParams.get('attemptId')
    const programId = req.nextUrl.searchParams.get('programId')
    if (!attemptId && programId) {
      const ctx = await windowContextFor(db, user.id, programId)
      if (!ctx) return NextResponse.json({ error: 'التسجيل الدراسي غير موجود', code: 'ENROLLMENT_NOT_FOUND' }, { status: 404 })
      const certified = ctx.enrollment.status === 'CERTIFIED' || (ctx.enrollment.status === 'COMPLETED' && Boolean(ctx.enrollment.certificateNo))
      const [units, semesters, closed, approvals] = await Promise.all([
        db.examAttempt.findMany({
          where: { userId: user.id, status: 'GRADED', exam: { unit: { programId } } },
          select: { id: true, score: true, submittedAt: true, appealStatus: true, appealResponse: true, exam: { select: { title: true, unit: { select: { semester: true, title: true } } } } },
          orderBy: { submittedAt: 'desc' },
        }),
        db.programExamAttempt.findMany({
          where: { userId: user.id, status: 'GRADED', exam: { programId } },
          select: { id: true, score: true, finalScore: true, submittedAt: true, appealStatus: true, appealResponse: true, exam: { select: { title: true, semester: true } } },
          orderBy: { submittedAt: 'desc' },
        }),
        db.enrollmentSemesterState.findMany({ where: { enrollmentId: ctx.enrollment.id, status: 'CLOSED' }, select: { semester: true } }),
        db.semesterResultApproval.findMany({ where: { enrollmentId: ctx.enrollment.id }, select: { semester: true } }),
      ])
      const sealed = new Set([...closed, ...approvals].map(row => row.semester))
      const rows = [
        ...units.map(a => ({ id: a.id, kind: 'UNIT' as const, title: a.exam.title, unitTitle: a.exam.unit.title, semester: a.exam.unit.semester, score: a.score, submittedAt: a.submittedAt, status: a.appealStatus ?? 'NONE', response: a.appealResponse })),
        ...semesters.map(a => ({ id: a.id, kind: 'SEMESTER' as const, title: a.exam.title, unitTitle: null, semester: a.exam.semester, score: a.finalScore ?? a.score, submittedAt: a.submittedAt, status: a.appealStatus ?? 'NONE', response: a.appealResponse })),
      ].map(row => ({
        ...row,
        canAppeal: !certified && !sealed.has(row.semester) && row.status === 'NONE',
        unavailableReason: certified ? 'أُصدرت شهادة البرنامج؛ تُراجع الإدارة للحالات الاستثنائية.' : sealed.has(row.semester) ? 'أُغلق الفصل واعتُمدت نتيجته.' : null,
      }))
      return NextResponse.json({ attempts: rows }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (!attemptId) return NextResponse.json({ error: 'معرف المحاولة مطلوب' }, { status: 400 })
    const attempt = await db.programExamAttempt.findUnique({
      where: { id: attemptId },
      select: {
        id: true, userId: true, score: true, finalScore: true, passed: true,
        appealStatus: true, appealReason: true, appealResponse: true, appealedAt: true,
      },
    })
    if (!attempt || attempt.userId !== user.id) return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404 })
    return NextResponse.json({ appeal: attempt })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    return NextResponse.json({ error: 'خطأ في تحميل حالة الاعتراض' }, { status: 500 })
  }
}

// حسم الاعتراض وإدراج إشعار الطالب بمعاملة واحدة: لا حسم بلا إشعار
// ولا إشعار بلا حسم، وإعادة الطلب بعد الحسم لا تكرر الإشعار (الكتابة
// مشروطة ببقاء الاعتراض معلّقًا). حجب بريد الاختبار القائم محترم.
async function resolveAppealWithNotification(
  attemptId: string,
  data: Record<string, unknown>,
  studentId: string,
  examTitle: string,
  finalScore: number | null,
  passed: boolean | null,
  response: string,
  resolver: { id: string; role: string },
  programId: string,
): Promise<boolean | 'FORBIDDEN'> {
  return db.$transaction(async (tx) => {
    // Authoritative at save time: the supervisor's decision is bound to
    // the latest assignment for this student/programme, locked against a
    // concurrent transfer. The route pre-check alone could go stale.
    if (!(await lockLatestSupervisorAssignment(tx as any, resolver, studentId, programId))) return 'FORBIDDEN' as const
    const resolved = await tx.programExamAttempt.updateMany({
      where: { id: attemptId, appealStatus: 'PENDING' },
      data: data as any,
    })
    if (resolved.count !== 1) return false
    const student = await tx.user.findUnique({ where: { id: studentId }, select: { email: true } })
    if (!isAactTestEmail(student?.email)) {
      await tx.notification.create({
        data: {
          userId: studentId,
          type: 'GENERAL',
          title: 'تمت مراجعة اعتراضك',
          body: `نتيجتك النهائية في «${examTitle}» بعد المراجعة: ${finalScore == null ? 'بلا درجة نهائية معلنة' : `${finalScore}%`}${passed == null ? '' : passed ? ' — مبشرك اجتزت الامتحان' : ' — لم تجتز هذه المرة، راجع الرد التفصيلي'}. رد المراجعة: ${response.slice(0, 200)}`,
          link: 'dashboard',
        },
      })
    }
    return true
  })
}

// PATCH /api/program-exam/appeal — قرار الاعتراض: الإدارة، أو المشرف
// البشري المعيّن لهذا الطالب في برنامج الامتحان نفسه.
export async function PATCH(req: NextRequest) {
  try {
    const resolver = await requireUser()
    if (resolver.role !== 'ADMIN' && resolver.role !== 'SUPERVISOR') {
      return NextResponse.json({ error: 'صلاحيات الإدارة أو المشرف المعيّن مطلوبة' }, { status: 403 })
    }
    const body = await req.json().catch(() => ({}))
    const attemptId = String(body?.attemptId || '').trim()
    const action = String(body?.action || '').trim().toUpperCase()
    const response = String(body?.response || body?.appealResponse || '').trim().slice(0, 2000)
    const finalScoreInput = body?.finalScore
    if (!attemptId) return NextResponse.json({ error: 'معرف المحاولة مطلوب' }, { status: 400 })
    if (!['APPROVE', 'ACCEPT', 'REJECT'].includes(action)) return NextResponse.json({ error: 'قرار الاعتراض غير صالح' }, { status: 400 })

    const attempt = await db.programExamAttempt.findUnique({
      where: { id: attemptId },
      select: { id: true, userId: true, status: true, appealStatus: true, score: true, finalScore: true, exam: { select: { title: true, passScore: true, programId: true } } },
    })
    if (!attempt) return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404 })
    if (resolver.role === 'SUPERVISOR' && !(await isAssignedStudent({ id: resolver.id, name: resolver.name, role: resolver.role }, attempt.userId, attempt.exam.programId))) {
      return NextResponse.json({ error: 'هذا الاعتراض ليس لطالب معيّن عليك في هذا البرنامج' }, { status: 403 })
    }
    if (attempt.status !== 'GRADED') return NextResponse.json({ error: 'لا يمكن البت في اعتراض إلا على محاولة مصححة', code: 'APPEAL_REQUIRES_GRADED_ATTEMPT' }, { status: 409 })
    if (attempt.appealStatus !== 'PENDING') return NextResponse.json({ error: 'لا يوجد اعتراض قيد المراجعة لهذه المحاولة' }, { status: 409 })

    if (action === 'APPROVE' || action === 'ACCEPT') {
      // درجة صريحة فقط: null/الغياب/النص الفارغ/الأنواع غير الرقمية
      // تُرفض قبل أي كتابة أو إشعار (Number(null) صفرٌ صامت)، والصفر
      // الرقمي الصريح يبقى مقبولًا.
      const finalScore = typeof finalScoreInput === 'number'
        ? finalScoreInput
        : typeof finalScoreInput === 'string' && finalScoreInput.trim()
          ? Number(finalScoreInput)
          : NaN
      if (!Number.isFinite(finalScore)) return NextResponse.json({ error: 'اعتماد الاعتراض يحتاج درجة نهائية رقمية صريحة' }, { status: 400 })
      const clamped = Math.max(0, Math.min(100, Math.round(finalScore * 10) / 10))
      const passed = clamped >= attempt.exam.passScore
      const appealResponse = response || 'تم قبول الاعتراض واعتماد الدرجة النهائية بعد المراجعة.'
      const resolved = await resolveAppealWithNotification(
        attempt.id,
        { finalScore: clamped, passed, appealStatus: 'REVIEWED', appealResponse, reviewedById: resolver.id, reviewedAt: new Date() },
        attempt.userId, attempt.exam.title, clamped, passed, appealResponse, resolver, attempt.exam.programId,
      )
      if (resolved === 'FORBIDDEN') {
        return NextResponse.json({ error: 'هذا الاعتراض ليس لطالب معيّن عليك في هذا البرنامج' }, { status: 403 })
      }
      if (!resolved) {
        return NextResponse.json({ error: 'هذا الاعتراض حُسم من جلسة أخرى ولا يمكن الكتابة فوق القرار.' }, { status: 409 })
      }
      // الأعمال التابعة للحسم معزولة الفشل: القرار والإشعار محفوظان،
      // وفشل المتابعة يُميَّز في الرد ولا يقلبه إلى خطأ حسم.
      let registration: Awaited<ReturnType<typeof registerGraduationRequest>> | null = null
      let followUpFailed = false
      if (passed) {
        try {
          const enrollment = await db.enrollment.findUnique({ where: { userId_programId: { userId: attempt.userId, programId: attempt.exam.programId } }, select: { id: true } })
          registration = enrollment ? await registerGraduationRequest({ enrollmentId: enrollment.id }) : null
          if (enrollment) await matureSemesterRaisesAfterGrading(db, { enrollmentId: enrollment.id })
        } catch (error) {
          followUpFailed = true
          console.warn('Appeal resolved and notified, but graduation/raise follow-up failed.', error)
        }
      }
      return NextResponse.json({ ok: true, finalScore: clamped, passed, certificateNo: registration?.certificateNo || null, ...(followUpFailed ? { followUpFailed: true } : {}) })
    }

    // نتيجة رسمية واحدة للرفض: الدرجة المعروضة والنجاح من المصدر نفسه.
    const finalScore = attempt.finalScore ?? attempt.score
    const passed = finalScore == null ? null : finalScore >= attempt.exam.passScore
    const appealResponse = response || 'تم رفض الاعتراض بعد المراجعة.'
    const resolved = await resolveAppealWithNotification(
      attempt.id,
      { appealStatus: 'REVIEWED', appealResponse, reviewedById: resolver.id, reviewedAt: new Date() },
      attempt.userId, attempt.exam.title, finalScore, passed, appealResponse, resolver, attempt.exam.programId,
    )
    if (resolved === 'FORBIDDEN') {
      return NextResponse.json({ error: 'هذا الاعتراض ليس لطالب معيّن عليك في هذا البرنامج' }, { status: 403 })
    }
    if (!resolved) {
      return NextResponse.json({ error: 'هذا الاعتراض حُسم من جلسة أخرى ولا يمكن الكتابة فوق القرار.' }, { status: 409 })
    }
    return NextResponse.json({ ok: true, finalScore, passed })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('appeal PATCH error:', e)
    return NextResponse.json({ error: 'تعذر اعتماد قرار الاعتراض' }, { status: 500 })
  }
}
