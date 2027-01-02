import { countedExamAttempts } from '@/lib/exam-attempt-count'
import { enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { requireUser } from '@/lib/auth'
import { calculateSemesterReadiness } from '@/lib/semester-readiness'
import { enforceSemesterTuitionGate } from '@/lib/tuition-installments'
import { EXAM_ATTEMPT_POLICY_SINCE, getExamMaxAttempts } from '@/lib/exam-attempt-policy'


// GET /api/program-exam/detail?examId=xxx — امتحان الفصل للمسجلين المفعّلين فقط
// Published questions only; progression follows official semester approval.
export async function GET(req: NextRequest) {
  const serverReceivedAtMs = Date.now()
  try {
    const user = await requireUser()
    const examId = req.nextUrl.searchParams.get('examId')
    if (!examId) return NextResponse.json({ error: 'معرف الاختبار مطلوب' }, { status: 400 })

    const exam = await db.programExam.findUnique({
      where: { id: examId },
      include: {
        program: { select: { id: true, titleAr: true, slug: true, category: true } },
        questions: { where: { status: 'PUBLISHED' }, orderBy: { order: 'asc' } },
      },
    })
    if (!exam) return NextResponse.json({ error: 'الاختبار غير موجود' }, { status: 404 })
    if (exam.status !== 'READY') {
      const note =
        exam.status === 'REVIEW'
          ? 'الاختبار مولّد ويقرأه المشرف الذكي — بانتظار مراجعة الإدارة واعتماد الأسئلة قبل نشره لك'
          : exam.status === 'GENERATING'
          ? 'الاختبار غير متاح بعد — خبير الذكاء الاصطناعي ما زال يقرأ الكتب ويولّد الأسئلة'
          : 'الاختبار غير متاح حالياً'
      return NextResponse.json({ error: note }, { status: 400 })
    }
    const publishedPoints = exam.questions.reduce((sum, question) => sum + Math.max(0, Number(question.points || 0)), 0)
    if (!exam.questions.length || publishedPoints <= 0) {
      return NextResponse.json({ error: 'الاختبار لا يحتوي أسئلة منشورة صالحة بعد', code: 'EXAM_HAS_NO_QUESTIONS' }, { status: 409 })
    }

    const enrollment = await db.enrollment.findUnique({
      include: { program: { select: studyPeriodFields } },
      where: { userId_programId: { userId: user.id, programId: exam.programId } },
    })
    if (!enrollment) return NextResponse.json({ error: 'يجب التسجيل في البرنامج أولاً' }, { status: 403 })
    if (enrollmentArchiveMode(enrollment)) {
      return NextResponse.json({ error: 'أُغلقت الأنشطة الأكاديمية لهذا التسجيل؛ النتائج السابقة متاحة للاطلاع.', code: 'ENROLLMENT_ARCHIVED' }, { status: 403 })
    }
    if (!['ACTIVE', 'COMPLETED'].includes(enrollment.status)) {
      return NextResponse.json(
        { error: 'تسجيلك غير مفعّل — افتح بوابة الدفعات لاستكمال السداد أو اعتماد الإعفاء', code: 'ENROLLMENT_NOT_ACTIVE' },
        { status: 403 }
      )
    }

    const tuitionGate = await enforceSemesterTuitionGate(user.id, exam.programId, exam.semester)
    if (!tuitionGate.ok) {
      return NextResponse.json({ error: tuitionGate.error, code: tuitionGate.code, tuitionPlan: tuitionGate.plan }, { status: 402 })
    }

    // The official progression policy is identical to exam start:
    // the preceding exam must have been sat and its result approved, not passed.
    if (exam.semester >= 2) {
      const { progressionGate } = await import('@/lib/progression')
      const progression = await progressionGate(
        db, { id: enrollment.id, userId: user.id, programId: exam.programId },
        exam.semester, exam.program.category,
      )
      if (!progression.open) {
        return NextResponse.json(
          { error: progression.reasons[0] || 'يجب تقديم امتحان الفصل السابق واعتماد نتيجته.', code: 'PROGRESSION_LOCKED' },
          { status: 403 },
        )
      }
    }

    const readiness = await calculateSemesterReadiness(user.id, exam.programId, exam.semester)
    if (!readiness.readyMarked) {
      return NextResponse.json(
        { error: 'اضغط أولاً زر «جاهز للامتحان» من بوابة الطالب لتأكيد اطلاعك على حالة الاختبارات والواجبات الفصلية.', code: 'EXAM_NOT_READY_MARKED', readiness: { readyMarked: readiness.readyMarked } },
        { status: 403 }
      )
    }

    const pendingReview = await db.programExamAttempt.findFirst({ where: { userId: user.id, examId, status: 'NEEDS_REVIEW' }, select: { feedback: true }, orderBy: { submittedAt: 'desc' } })
    if (pendingReview) {
      let preliminary = null
      try { preliminary = pendingReview.feedback ? JSON.parse(pendingReview.feedback).preliminary || null : null } catch { /* legacy feedback */ }
      return NextResponse.json({ error: 'نتيجتك قيد المراجعة', code: 'NEEDS_REVIEW', preliminary }, { status: 409 })
    }
    const [passedAttempt, submittedAttempt, activeAttempt] = await Promise.all([
      db.programExamAttempt.findFirst({
        where: { userId: user.id, examId, passed: true, OR: [{ appealStatus: null }, { appealStatus: { not: 'PENDING' } }] },
        select: { id: true },
      }),
      db.programExamAttempt.findFirst({
        where: { userId: user.id, examId, status: 'SUBMITTED' },
        select: { id: true },
      }),
      db.programExamAttempt.findFirst({
        where: { userId: user.id, examId, status: 'STARTED' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, startedAt: true, createdAt: true },
      }),
    ])
    if (passedAttempt) return NextResponse.json({ error: 'لقد اجتزت هذا الاختبار سابقاً، لا يمكن بدء محاولة جديدة', code: 'ALREADY_PASSED' }, { status: 403 })
    if (submittedAttempt) return NextResponse.json({ error: 'هذه المحاولة قيد التصحيح', code: 'SUBMITTED' }, { status: 409 })
    let currentActiveAttempt = activeAttempt
    let lastAttemptNotice: { code: 'ATTEMPT_EXPIRED'; message: string } | null = null
    const activeStartedAt = activeAttempt?.startedAt || activeAttempt?.createdAt || null
    const activeDeadlineMs = activeStartedAt ? activeStartedAt.getTime() + exam.durationMin * 60 * 1000 : null
    const activeGraceEndMs = activeStartedAt ? activeStartedAt.getTime() + (exam.durationMin + 2) * 60 * 1000 : null
    // Exact receipt-time boundary, never a rounded countdown: at or after
    // the official deadline no questions are shown again. Reopening is
    // strictly read-only and deliberately does NOT mark the attempt EXPIRED,
    // so a valid submission that reached the server inside the official grace
    // window is never cancelled while its preflight reads finish.
    if (activeAttempt && activeDeadlineMs !== null && serverReceivedAtMs >= activeDeadlineMs) {
      currentActiveAttempt = null
      if (activeGraceEndMs !== null && serverReceivedAtMs > activeGraceEndMs) {
        lastAttemptNotice = { code: 'ATTEMPT_EXPIRED', message: 'انتهت المحاولة السابقة وحُسبت صفر — يمكنك بدء محاولة جديدة' }
      }
    }

    const [books, previousAttempts, maxAttempts, completedAttempts] = await Promise.all([
      db.book.findMany({
        where: { programId: exam.programId, AND: visibleStudyBooks(user.id), OR: [{ semester: null }, { semester: exam.semester }] },
        select: { id: true, title: true, author: true },
        orderBy: { createdAt: 'asc' },
      }),
      db.programExamAttempt.findMany({
        where: { userId: user.id, examId, status: { not: 'STARTED' } },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, status: true, score: true, finalScore: true, passed: true, durationUsedMin: true, submittedAt: true,
          appealStatus: true, appealResponse: true,
        },
        take: 10,
      }),
      getExamMaxAttempts('PROGRAM'),
      db.programExamAttempt.count({
        where: { ...countedExamAttempts(user.id, EXAM_ATTEMPT_POLICY_SINCE), examId },
      }),
    ])

    if (lastAttemptNotice?.code === 'ATTEMPT_EXPIRED' && completedAttempts >= maxAttempts) {
      return NextResponse.json({ error: 'انتهت المحاولة وحُسبت صفر — انتهى الوقت دون تسليم', code: 'ATTEMPT_EXPIRED' }, { status: 409 })
    }

    return NextResponse.json({
      serverNow: new Date().toISOString(),
      exam: {
        id: exam.id,
        title: exam.title,
        semester: exam.semester,
        passScore: exam.passScore,
        durationMin: exam.durationMin,
        totalPoints: publishedPoints,
        programId: exam.program.id,
        programTitle: exam.program.titleAr,
        programCategory: exam.program.category,
        booksCount: books.length,
        books: books.map((b) => ({ id: b.id, title: b.title, author: b.author })),
        readiness: { readyMarked: readiness.readyMarked },
        maxAttempts,
        attemptsUsed: completedAttempts,
        hasActiveAttempt: !!currentActiveAttempt,
        startedAt: currentActiveAttempt && activeStartedAt ? activeStartedAt.toISOString() : null,
        deadlineAt: currentActiveAttempt && activeDeadlineMs !== null ? new Date(activeDeadlineMs).toISOString() : null,
        draftScope: currentActiveAttempt && activeStartedAt ? {
          ownerId: user.id, programId: exam.program.id, examId, examType: 'PROGRAM',
          attemptId: currentActiveAttempt.id, startedAtMs: String(activeStartedAt.getTime()),
        } : null,
        questionsCount: exam.questions.length,
      },
      // الأسئلة لا تُرسل إلا مع محاولة نشطة بدأت على الخادم — قبل البدء يطّلع
      // الطالب على معلومات الامتحان وعدد أسئلته فقط، حتى لا يقرأ الأسئلة
      // ويحضّر قبل أن يبدأ المؤقّت.
      questions: currentActiveAttempt
        ? exam.questions.map((q) => ({
            id: q.id,
            order: q.order,
            type: q.type,
            text: q.text,
            options: q.options ? JSON.parse(q.options) : null,
            points: q.points,
          }))
        : [],
      lastAttemptNotice,
      previousAttempts: previousAttempts.map((attempt) => ({
        ...attempt,
        score: attempt.status === 'NEEDS_REVIEW' ? null : attempt.score,
        finalScore: attempt.status === 'NEEDS_REVIEW' ? null : attempt.finalScore,
        passed: attempt.status === 'NEEDS_REVIEW' ? null : attempt.passed,
        statusLabel: attempt.status === 'NEEDS_REVIEW' ? 'قيد التصحيح' : attempt.status === 'EXPIRED' ? 'انتهى الوقت دون تسليم' : attempt.status,
      })),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    console.error('program-exam detail error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل الاختبار' }, { status: 500 })
  }
}
