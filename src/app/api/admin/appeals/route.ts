import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { notify } from '@/lib/notify'
import { registerGraduationRequest } from '@/lib/enrollment-completion'
import { matureSemesterRaisesAfterGrading } from '@/lib/semester-raise-hooks'
import { parseAppealFinalScore } from '@/lib/appeal-final-score'

// ===== 12.2 لوحة الاعتراضات — مراجعة يدوية من المشرف البشري/الإدارة =====

// GET /api/admin/appeals — كل الاعتراضات (المعلقة أولاً) مع تفاصيل الإجابات والتقييمات
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    // قراءة مفردة بالمعرّف لمصالحة فقد الرد بعد الحسم: القائمة أدناه
    // مقصوصة عند 60 والوحدات فيها PENDING فقط، فلا تثبت نتيجة قرار.
    // kind إلزامي وصارم (UNIT/PROGRAM): بحث في جدول واحد فقط بلا
    // رجوع للآخر، فلا يلتبس معرّف موجود في الجدولين. محاولة بلا
    // اعتراض (appealStatus ليست PENDING/REVIEWED) لا تُكشف أصلاً.
    // الرد حدّي: الحالة والدرجة والرد فقط، وno-store دائماً.
    if (req.nextUrl.searchParams.has('attemptId')) {
      const attemptId = req.nextUrl.searchParams.get('attemptId')?.trim()
      const kind = req.nextUrl.searchParams.get('kind')
      const noStore = { 'Cache-Control': 'no-store' }
      if (!attemptId || attemptId.length > 200 || req.nextUrl.searchParams.getAll('attemptId').length !== 1 || req.nextUrl.searchParams.getAll('kind').length !== 1 || (kind !== 'UNIT' && kind !== 'PROGRAM')) {
        return NextResponse.json({ error: 'نوع الاعتراض ومعرّفه مطلوبان' }, { status: 400, headers: noStore })
      }
      if (kind === 'PROGRAM') {
        const a = await db.programExamAttempt.findUnique({
          where: { id: attemptId },
          select: { id: true, appealStatus: true, finalScore: true, appealResponse: true },
        })
        if (!a || (a.appealStatus !== 'PENDING' && a.appealStatus !== 'REVIEWED')) {
          return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404, headers: noStore })
        }
        return NextResponse.json({ appeal: { kind: 'PROGRAM', ...a } }, { headers: noStore })
      }
      const u = await db.examAttempt.findUnique({
        where: { id: attemptId },
        select: { id: true, appealStatus: true, score: true, appealResponse: true },
      })
      if (!u || (u.appealStatus !== 'PENDING' && u.appealStatus !== 'REVIEWED')) {
        return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404, headers: noStore })
      }
      return NextResponse.json(
        { appeal: { kind: 'UNIT', id: u.id, appealStatus: u.appealStatus, finalScore: u.score, appealResponse: u.appealResponse } },
        { headers: noStore }
      )
    }
    const attempts = await db.programExamAttempt.findMany({
      where: { appealStatus: { in: ['PENDING', 'REVIEWED'] } },
      orderBy: { appealedAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, email: true } },
        exam: {
          select: {
            id: true, title: true, semester: true, passScore: true,
            program: { select: { titleAr: true } },
          },
        },
        answers: {
          include: { question: { select: { id: true, order: true, type: true, text: true, points: true, modelAnswer: true, options: true, correctAnswer: true } } },
          orderBy: { id: 'asc' },
        },
      },
      take: 60,
    })

    const programAppeals = attempts.map((a) => ({
        kind: 'PROGRAM',
        id: a.id,
        student: { id: a.user.id, name: a.user.name, email: a.user.email },
        examTitle: a.exam.title,
        program: a.exam.program.titleAr,
        semester: a.exam.semester,
        passScore: a.exam.passScore,
        score: a.score,
        finalScore: a.finalScore,
        passed: a.passed,
        appealStatus: a.appealStatus,
        appealReason: a.appealReason,
        appealResponse: a.appealResponse,
        appealedAt: a.appealedAt,
        proctoring: {
          enabled: a.proctoringEnabled,
          violations: a.proctoringLog ? JSON.parse(a.proctoringLog).length : 0,
          log: a.proctoringLog ? JSON.parse(a.proctoringLog) : [],
          snapshot: a.proctoringSnapshot || null,
        },
        feedback: a.feedback ? JSON.parse(a.feedback) : null,
        answers: a.answers.map((ans) => ({
          id: ans.id,
          order: ans.question.order,
          type: ans.question.type,
          questionText: ans.question.text,
          points: ans.question.points,
          studentAnswer: ans.answerText ?? (ans.selectedOption != null ? (ans.question.options ? JSON.parse(ans.question.options)[ans.selectedOption] : '') : null),
          modelAnswer: ans.question.modelAnswer,
          correctAnswer: ans.question.correctAnswer,
          awarded: ans.points,
          maxPoints: ans.maxPoints,
          aiFeedback: ans.aiFeedback,
        })),
      }))

    // التماسات وحدات (امتحانات الوحدات الدراسية) المعلّقة: كانت غائبة عن
    // قائمة الإدارة تمامًا فيعتمد ظهورها على تذكّر المشرف المُبلَّغ.
    // تُعرض بنفس الشكل مع وسم kind يميّزها، والحسم أدناه يدعمها بنفس
    // الانضباط المشروط بالحالة.
    const unitAttempts = await db.examAttempt.findMany({
      where: { appealStatus: 'PENDING' },
      orderBy: { appealedAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, email: true } },
        exam: {
          select: {
            id: true, title: true, passScore: true,
            unit: { select: { title: true, semester: true, program: { select: { titleAr: true } } } },
          },
        },
        answers: {
          include: { question: { select: { id: true, order: true, type: true, text: true, points: true, modelAnswer: true, options: true, correctAnswer: true } } },
          orderBy: { id: 'asc' },
        },
      },
      take: 60,
    })
    const unitAppeals = unitAttempts.map((a) => ({
      kind: 'UNIT',
      id: a.id,
      student: { id: a.user.id, name: a.user.name, email: a.user.email },
      examTitle: a.exam.title,
      program: a.exam.unit.program.titleAr,
      semester: a.exam.unit.semester,
      passScore: a.exam.passScore,
      score: a.score,
      finalScore: a.score,
      passed: a.passed,
      appealStatus: a.appealStatus,
      appealReason: a.appealReason,
      appealResponse: a.appealResponse,
      appealedAt: a.appealedAt,
      proctoring: { enabled: false, violations: 0, log: [], snapshot: null },
      feedback: a.feedback ? JSON.parse(a.feedback) : null,
      answers: a.answers.map((ans) => ({
        id: ans.id,
        order: ans.question.order,
        type: ans.question.type,
        questionText: ans.question.text,
        points: ans.question.points,
        studentAnswer: ans.answerText ?? (ans.selectedOption != null ? (ans.question.options ? JSON.parse(ans.question.options)[ans.selectedOption] : '') : null),
        modelAnswer: ans.question.modelAnswer,
        correctAnswer: ans.question.correctAnswer,
        awarded: ans.points,
        maxPoints: ans.maxPoints,
        aiFeedback: ans.aiFeedback,
      })),
    }))

    const appeals = [...programAppeals, ...unitAppeals]
      .sort((x, y) => new Date(y.appealedAt ?? 0).getTime() - new Date(x.appealedAt ?? 0).getTime())
      .slice(0, 60)
    return NextResponse.json({ appeals })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin appeals GET error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل الاعتراضات' }, { status: 500 })
  }
}

// PATCH /api/admin/appeals — حسم الاعتراض: درجة نهائية + رد للطالب
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const { attemptId, finalScore, response, kind } = await req.json()
    if (typeof attemptId !== 'string' || !attemptId.trim() || attemptId.length > 200 || finalScore == null) {
      return NextResponse.json({ error: 'الدرجة النهائية والرد مطلوبان' }, { status: 400 })
    }
    // kind من القائمة الرسمية يحسم الجدول فلا يلتبس معرّف موجود في
    // الجدولين؛ غيابه توافق قديم فقط، والالتباس عندها يُرفض بلا كتابة.
    if (kind !== undefined && kind !== 'UNIT' && kind !== 'PROGRAM') {
      return NextResponse.json({ error: 'نوع الاعتراض غير صالح' }, { status: 400 })
    }
    const numericFinalScore = parseAppealFinalScore(finalScore)
    if (numericFinalScore === null) return NextResponse.json({ error: 'الدرجة النهائية غير صالحة' }, { status: 400 })

    const attempt = kind === 'UNIT' ? null : await db.programExamAttempt.findUnique({
      where: { id: attemptId },
      include: { exam: { select: { title: true, passScore: true, programId: true } } },
    })
    const unitAttempt = kind === 'PROGRAM' ? null : await db.examAttempt.findUnique({
      where: { id: attemptId },
      include: { exam: { select: { title: true, passScore: true, unit: { select: { programId: true } } } } },
    })
    if (attempt && unitAttempt) {
      return NextResponse.json({ error: 'معرّف الاعتراض ملتبس بين نوعين؛ حدّد النوع', code: 'APPEAL_KIND_AMBIGUOUS' }, { status: 409 })
    }
    if (!attempt) {
      // التماس وحدة (يظهر في قائمة GET أعلاه) يُحسم بنفس الانضباط —
      // درجة نهائية على score (لا يوجد finalScore لمحاولات الوحدات)
      // وكتابة مشروطة بالحالة المعلّقة.
      if (!unitAttempt) return NextResponse.json({ error: 'المحاولة غير موجودة' }, { status: 404 })
      if (unitAttempt.status !== 'GRADED') return NextResponse.json({ error: 'لا يمكن البت في اعتراض إلا على محاولة مصححة', code: 'APPEAL_REQUIRES_GRADED_ATTEMPT' }, { status: 409 })
      if (unitAttempt.appealStatus !== 'PENDING') {
        return NextResponse.json({ error: 'هذا الاعتراض محسوم مسبقاً' }, { status: 409 })
      }
      const unitScore = Math.max(0, Math.min(100, numericFinalScore))
      const unitPassed = unitScore >= unitAttempt.exam.passScore
      const resolvedUnit = await db.examAttempt.updateMany({
        where: { id: attemptId, status: 'GRADED', appealStatus: 'PENDING' },
        data: {
          appealStatus: 'REVIEWED',
          score: unitScore,
          passed: unitPassed,
          appealResponse: String(response || '').slice(0, 3000),
          reviewedById: admin.id,
          reviewedAt: new Date(),
        },
      })
      if (resolvedUnit.count !== 1) {
        return NextResponse.json({ error: 'هذا الاعتراض حُسم من جلسة أخرى ولا يمكن الكتابة فوق القرار.' }, { status: 409 })
      }
      await registerGraduationRequest({ userId: unitAttempt.userId, programId: unitAttempt.exam.unit.programId }).catch((error) => {
        console.warn('Unit appeal resolved but the graduation request was not refreshed.', error)
        return null
      })
      await matureSemesterRaisesAfterGrading(db, { userId: unitAttempt.userId, programId: unitAttempt.exam.unit.programId })
      await audit(
        { id: admin.id, name: admin.name },
        'RESOLVE_APPEAL',
        'ExamAttempt',
        attemptId,
        `${unitAttempt.exam.title}: ${unitAttempt.score}% → ${unitScore}% (${unitPassed ? 'ناجح' : 'غير ناجح'})`
      )
      const notified = await notify(
        unitAttempt.userId,
        'GENERAL',
        'تمت مراجعة اعتراضك',
        `نتيجتك النهائية في «${unitAttempt.exam.title}» بعد المراجعة اليدوية: ${unitScore}% — ${unitPassed ? 'مبشرك اجتزت الامتحان' : 'لم تجتز هذه المرة، راجع الرد التفصيلي'}. رد المراجعة: ${String(response || '').slice(0, 200)}`,
        'dashboard'
      )
      // notified=true تعني أُنشئ صف إشعار فقط، لا أن الطالب قرأه.
      return NextResponse.json({ ok: true, finalScore: unitScore, notified }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (attempt.status !== 'GRADED') return NextResponse.json({ error: 'لا يمكن البت في اعتراض إلا على محاولة مصححة', code: 'APPEAL_REQUIRES_GRADED_ATTEMPT' }, { status: 409 })
    if (attempt.appealStatus !== 'PENDING') {
      return NextResponse.json({ error: 'هذا الاعتراض محسوم مسبقاً' }, { status: 409 })
    }

    const score = Math.max(0, Math.min(100, numericFinalScore))
    const passed = score >= attempt.exam.passScore

    const resolved = await db.programExamAttempt.updateMany({
      where: { id: attemptId, status: 'GRADED', appealStatus: 'PENDING' },
      data: {
        appealStatus: 'REVIEWED',
        finalScore: score,
        passed,
        appealResponse: String(response || '').slice(0, 3000),
        reviewedById: admin.id,
        reviewedAt: new Date(),
      },
    })
    if (resolved.count !== 1) {
      return NextResponse.json({ error: 'هذا الاعتراض حُسم من جلسة أخرى ولا يمكن الكتابة فوق القرار.' }, { status: 409 })
    }

    await registerGraduationRequest({ userId: attempt.userId, programId: attempt.exam.programId }).catch((error) => {
      console.warn('Appeal resolved but the graduation request was not refreshed.', error)
      return null
    })
    await matureSemesterRaisesAfterGrading(db, { userId: attempt.userId, programId: attempt.exam.programId })

    await audit(
      { id: admin.id, name: admin.name },
      'RESOLVE_APPEAL',
      'ProgramExamAttempt',
      attemptId,
      `${attempt.exam.title}: ${attempt.score}% → ${score}% (${passed ? 'ناجح' : 'غير ناجح'})`
    )

    const notified = await notify(
      attempt.userId,
      'GENERAL',
      'تمت مراجعة اعتراضك',
      `نتيجتك النهائية في «${attempt.exam.title}» بعد المراجعة اليدوية: ${score}% — ${passed ? 'مبشرك اجتزت الامتحان' : 'لم تجتز هذه المرة، راجع الرد التفصيلي'}. رد المراجعة: ${String(response || '').slice(0, 200)}`,
      'dashboard'
    )

    // notified=true تعني أُنشئ صف إشعار فقط، لا أن الطالب قرأه.
    return NextResponse.json({ ok: true, finalScore: score, notified }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin appeals PATCH error:', e)
    return NextResponse.json({ error: 'تعذر حسم الاعتراض' }, { status: 500 })
  }
}
