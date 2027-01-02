import { db } from '@/lib/db'
import { notify } from '@/lib/notify'
import { registerGraduationRequest } from '@/lib/enrollment-completion'
import { matureSemesterRaisesAfterGrading } from '@/lib/semester-raise-hooks'
import { findDuplicateAnswerQuestionIds, findMissingAnswerQuestionIds, sumRequiredAnswerPoints } from '@/lib/answer-completeness'
import type { SupervisorActor } from '@/lib/supervisor-scope'
import { lockLatestSupervisorAssignment } from '@/lib/supervisor-appeal-scope'
import { parseAppealFinalScore } from '@/lib/appeal-final-score'
import { isAactTestEmail } from '@/lib/prod-safety'

// مراجعة المشرف البشري لنتائج طلابه بعد تصحيح الذكاء + البتّ في
// التماسات المراجعة. النتيجة الأصلية تصل الطالب فور تصحيح الذكاء كما
// هي اليوم — هذه الطبقة لاحقة: المشرف يرى كيف صحّح الذكاء سؤالًا
// سؤالًا (المقالي خاصة)، يعدّل الدرجات، فتتحدث نتيجة الطالب وتُوثَّق
// المراجعة (من راجع ومتى وما الذي تغيّر) داخل المحاولة نفسها.

export type AttemptKind = 'UNIT' | 'PROGRAM'

function clampPoints(value: unknown, max: number): number | null {
  if (value == null || String(value).trim() === '') return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(Math.max(0, max), n))
}

export async function reviewAttemptDetail(type: AttemptKind, id: string) {
  if (type === 'UNIT') {
    const attempt: any = await (db as any).examAttempt.findUnique({
      where: { id },
      include: {
        user: { select: { id: true, name: true, email: true } },
        exam: { include: { unit: { include: { program: { select: { id: true, titleAr: true } } } } } },
        answers: { include: { question: true }, orderBy: { question: { order: 'asc' } } },
      },
    })
    if (!attempt) return null
    return {
      type,
      id: attempt.id,
      status: attempt.status,
      score: attempt.score,
      finalScore: null as number | null,
      passed: attempt.passed,
      aiGraded: attempt.aiGraded,
      appealStatus: attempt.appealStatus ?? 'NONE',
      appealReason: attempt.appealReason ?? null,
      appealResponse: attempt.appealResponse ?? null,
      reviewedById: attempt.reviewedById ?? null,
      reviewedAt: attempt.reviewedAt ?? null,
      student: attempt.user,
      exam: { id: attempt.exam.id, title: attempt.exam.title, unitTitle: attempt.exam.unit.title, semester: attempt.exam.unit.semester, programId: attempt.exam.unit.programId, programTitle: attempt.exam.unit.program.titleAr, passScore: attempt.exam.passScore },
      answers: attempt.answers.map((a: any) => ({
        answerId: a.id,
        questionId: a.questionId,
        order: a.question.order,
        questionType: a.question.type,
        question: a.question.text,
        options: a.question.options,
        correctAnswer: a.question.correctAnswer,
        modelAnswer: a.question.modelAnswer || '',
        rubric: a.question.rubric || null,
        studentAnswer: a.answerText || '',
        selectedOption: a.selectedOption,
        isCorrect: a.isCorrect,
        points: a.points,
        maxPoints: a.maxPoints || a.question.points,
        aiFeedback: a.aiFeedback,
      })),
    }
  }
  const attempt: any = await (db as any).programExamAttempt.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, email: true } },
      exam: { include: { program: { select: { id: true, titleAr: true } } } },
      answers: { include: { question: true }, orderBy: { question: { order: 'asc' } } },
    },
  })
  if (!attempt) return null
  return {
    type,
    id: attempt.id,
    status: attempt.status,
    score: attempt.score,
    finalScore: attempt.finalScore ?? null,
    passed: attempt.passed,
    aiGraded: true,
    appealStatus: attempt.appealStatus ?? 'NONE',
    appealReason: attempt.appealReason ?? null,
    appealResponse: attempt.appealResponse ?? null,
    reviewedById: attempt.reviewedById ?? null,
    reviewedAt: attempt.reviewedAt ?? null,
    student: attempt.user,
    exam: { id: attempt.exam.id, title: attempt.exam.title, unitTitle: null as string | null, semester: attempt.exam.semester, programId: attempt.exam.programId, programTitle: attempt.exam.program.titleAr, passScore: attempt.exam.passScore },
    answers: attempt.answers.map((a: any) => ({
      answerId: a.id,
      questionId: a.questionId,
      order: a.question.order,
      questionType: a.question.type,
      question: a.question.text,
      options: a.question.options,
      correctAnswer: a.question.correctAnswer,
      modelAnswer: a.question.modelAnswer || '',
      rubric: a.question.rubric || null,
      studentAnswer: a.answerText || '',
      selectedOption: a.selectedOption,
      isCorrect: a.isCorrect,
      points: a.points,
      maxPoints: a.maxPoints || a.question.points,
      aiFeedback: a.aiFeedback,
    })),
  }
}

async function completeIfEligible(userId: string, programId: string | null | undefined) {
  if (!userId || !programId) return null
  const enrollment = await db.enrollment.findUnique({ where: { userId_programId: { userId, programId } }, select: { id: true } })
  if (!enrollment) return null
  await matureSemesterRaisesAfterGrading(db, { enrollmentId: enrollment.id })
  return registerGraduationRequest({ enrollmentId: enrollment.id })
}

// تعديل درجات إجابات محاولة (GRADED أو NEEDS_REVIEW) وإعادة احتساب
// النتيجة. يعيد الدرجة الجديدة وحالة النجاح. يوثّق التغييرات داخل
// حقل feedback بصيغة JSON ويُشعر الطالب.
export async function applyScoreAdjustments(
  actor: SupervisorActor,
  type: AttemptKind,
  attemptId: string,
  scores: Record<string, unknown>,
  options?: { expectedScore?: number | null; expectedPoints?: Record<string, number | null>; requireGraded?: boolean; strictPoints?: boolean },
): Promise<{ score: number; passed: boolean }> {
  const answerIds = Object.keys(scores || {})
  if (!answerIds.length) throw Object.assign(new Error('NO_SCORES'), { userMessage: 'لا توجد درجات معدّلة' })

  const result = await db.$transaction(async (tx) => {
    const txAny = tx as any
    const attempt: any = type === 'UNIT'
      ? await txAny.examAttempt.findUnique({ where: { id: attemptId }, include: { exam: { include: { questions: true, unit: { select: { programId: true } } } }, answers: { include: { question: { select: { points: true } } } } } })
      : await txAny.programExamAttempt.findUnique({ where: { id: attemptId }, include: { exam: { include: { questions: true } }, answers: { include: { question: { select: { points: true } } } } } })
    if (!attempt) throw Object.assign(new Error('NOT_FOUND'), { userMessage: 'المحاولة غير موجودة' })
    const programId = type === 'UNIT' ? attempt.exam?.unit?.programId : attempt.exam?.programId
    if (!programId) throw Object.assign(new Error('FORBIDDEN'), { userMessage: 'تعذر التحقق من برنامج المحاولة', status: 403 })
    // Re-check the LATEST assignment inside the write transaction, locked
    // against a concurrent supervision transfer; an older admission row
    // naming this supervisor no longer suffices after a transfer.
    if (!(await lockLatestSupervisorAssignment(txAny, actor, attempt.userId, programId))) {
      throw Object.assign(new Error('FORBIDDEN'), { userMessage: 'هذا الامتحان خارج البرنامج المعيّن عليك', status: 403 })
    }
    if (!['GRADED', 'NEEDS_REVIEW'].includes(attempt.status)) {
      throw Object.assign(new Error('NOT_REVIEWABLE'), { userMessage: 'هذه المحاولة ليست مصححة بعد' })
    }
    if (options?.requireGraded && attempt.status !== 'GRADED') {
      throw Object.assign(new Error('GRADE_NOT_FINAL'), { userMessage: 'التعديل الرسمي متاح فقط بعد اكتمال تصحيح المحاولة', status: 409 })
    }
    if (options && Object.prototype.hasOwnProperty.call(options, 'expectedScore') && attempt.score !== options.expectedScore) {
      throw Object.assign(new Error('CONCURRENT_REVIEW'), { userMessage: 'تغيرت نتيجة المحاولة منذ فتحها؛ حدّث الصفحة قبل التعديل', status: 409 })
    }
    const answerById = new Map<string, any>(attempt.answers.map((a: any) => [a.id, a]))
    for (const answerId of answerIds) {
      if (!answerById.has(answerId)) throw Object.assign(new Error('ANSWER_NOT_IN_ATTEMPT'), { userMessage: 'يوجد إجابة لا تتبع هذه المحاولة' })
    }
    const changes: Array<{ answerId: string; from: number | null; to: number | null }> = []
    for (const [answerId, raw] of Object.entries(scores)) {
      const answer = answerById.get(answerId)
      const maxPoints = Number(answer.maxPoints || answer.question?.points || 0)
      if (options?.expectedPoints && (
        !Object.prototype.hasOwnProperty.call(options.expectedPoints, answerId) ||
        options.expectedPoints[answerId] !== (answer.points ?? null)
      )) {
        throw Object.assign(new Error('CONCURRENT_REVIEW'), { userMessage: 'تغيرت نقاط هذا السؤال منذ فتح المحاولة؛ حدّث الصفحة قبل التعديل', status: 409 })
      }
      if (options?.strictPoints && (
        raw == null || String(raw).trim() === '' || !Number.isFinite(Number(raw)) ||
        Number(raw) < 0 || Number(raw) > maxPoints
      )) {
        throw Object.assign(new Error('INVALID_ANSWER_POINTS'), { userMessage: `درجة السؤال يجب أن تكون بين 0 و ${maxPoints}`, status: 400 })
      }
      const points = clampPoints(raw, maxPoints)
      changes.push({ answerId, from: answer.points ?? null, to: points })
      const data = { points, isCorrect: points == null ? answer.isCorrect : points > 0 ? answer.isCorrect : false }
      if (type === 'UNIT') await txAny.answer.update({ where: { id: answerId }, data })
      else await txAny.programAnswer.update({ where: { id: answerId }, data })
      answer.points = points
    }

    // A duplicated answer can inflate a single question's contribution.
    // Preserve suspicious rows for human repair rather than guessing which
    // response to discard or changing already-issued grades.
    const duplicates = findDuplicateAnswerQuestionIds(attempt.answers)
    if (duplicates.length) throw Object.assign(new Error('DUPLICATE_ANSWER_ROWS'), {
      userMessage: `لا يمكن إتمام المراجعة: تكررت إجابة ${duplicates.length} سؤال في المحاولة`,
    })

    const requiredQuestions = type === 'UNIT'
      ? attempt.exam.questions
      : attempt.exam.questions.filter((q: any) => q.status === 'PUBLISHED')
    const requiredIds = requiredQuestions.map((q: any) => q.id)
    if (!requiredIds.length) throw Object.assign(new Error('EXAM_HAS_NO_QUESTIONS'), { userMessage: 'لا يمكن اعتماد امتحان بلا أسئلة مطلوبة' })
    const missingCount = findMissingAnswerQuestionIds(requiredIds, attempt.answers).length
    if (missingCount) throw Object.assign(new Error('ANSWERS_COVERAGE_INCOMPLETE'), { userMessage: `لا يمكن إتمام المراجعة: ${missingCount} سؤال مطلوب بلا سجل إجابة` })
    const eligible = new Set(requiredIds)
    const eligibleAnswers = attempt.answers.filter((a: any) => eligible.has(a.questionId))
    const ungradedCount = eligibleAnswers.filter((a: any) => a.points == null).length
    if (ungradedCount) throw Object.assign(new Error('ANSWERS_NOT_FULLY_GRADED'), { userMessage: `لا يمكن إتمام المراجعة قبل تحديد نقاط كل الإجابات: ${ungradedCount} إجابة بلا نقاط` })

    // المقام هو مجموع نقاط الأسئلة كما دخلت تصحيح هذه المحاولة فعلياً
    // (maxPoints المحفوظة على كل إجابة)، لا مجموع أسئلة الامتحان الحالية:
    // أسئلة الامتحان الفصلي غير المنشورة (مسودة/مرفوضة) لم تُصحَّح أصلاً —
    // التصحيح الأصلي يحمّل المنشورة فقط — وضمّها هنا كان يخفّض نسبة الطالب
    // عند أي تعديل من المشرف حتى لو لم يغيّر أي درجة.
    const maxTotal = eligibleAnswers.reduce((s: number, a: any) => s + Number(a.maxPoints || a.question?.points || 0), 0)
    const total = sumRequiredAnswerPoints(requiredIds, attempt.answers)
    const rawScore = maxTotal > 0 ? (total / maxTotal) * 100 : 0

    const feedback = JSON.stringify({
      summary: 'تمت مراجعة النتيجة وتعديل الدرجات من المشرف البشري.',
      supervisorReview: { by: actor.id, byName: actor.name, at: new Date().toISOString(), changes },
    })

    if (type === 'UNIT') {
      const score = Math.round(rawScore * 10) / 10
      const passed = score >= attempt.exam.passScore
      const saved = await txAny.examAttempt.updateMany({
        where: { id: attemptId, status: attempt.status, reviewedAt: attempt.reviewedAt ?? null },
        data: {
          score, passed, status: 'GRADED', feedback,
          reviewedById: actor.id, reviewedAt: new Date(),
          ...(attempt.appealStatus === 'PENDING' ? { appealStatus: 'REVIEWED', appealResponse: 'تمت مراجعة نتيجتك وتعديل الدرجة من مشرفك البشري.' } : {}),
        },
      })
      if (saved.count !== 1) throw Object.assign(new Error('CONCURRENT_REVIEW'), { userMessage: 'حُسمت هذه المراجعة من جلسة أخرى؛ حدّث الصفحة قبل المحاولة مجددًا', status: 409 })
      return { score, passed, userId: attempt.userId, examTitle: attempt.exam.title, programId: attempt.exam.unit?.programId as string | undefined }
    }

    // Semester coursework is graded independently; supervisor review must preserve the exam's raw score.
    const score = Math.round(rawScore * 10) / 10
    const passed = score >= attempt.exam.passScore
    const saved = await txAny.programExamAttempt.updateMany({
      where: { id: attemptId, status: attempt.status, reviewedAt: attempt.reviewedAt ?? null },
      data: {
        score, finalScore: score, passed, status: 'GRADED', feedback,
        reviewedById: actor.id, reviewedAt: new Date(),
        ...(attempt.appealStatus === 'PENDING' ? { appealStatus: 'REVIEWED', appealResponse: 'تمت مراجعة نتيجتك وتعديل الدرجة من مشرفك البشري.' } : {}),
      },
    })
    if (saved.count !== 1) throw Object.assign(new Error('CONCURRENT_REVIEW'), { userMessage: 'حُسمت هذه المراجعة من جلسة أخرى؛ حدّث الصفحة قبل المحاولة مجددًا', status: 409 })
    return { score, passed, userId: attempt.userId, examTitle: attempt.exam.title, programId: attempt.exam.programId as string | undefined }
  }, { timeout: 120000, maxWait: 10000 })

  // Once the transaction committed a corrected grade, ancillary services
  // must not respond with a 500 that incorrectly implies the grade was lost.
  await completeIfEligible(result.userId, result.programId).catch((error) => {
    console.error('Grade correction eligibility refresh failed after save:', error)
  })
  try {
    await notify(result.userId, 'GENERAL', 'تمت مراجعة نتيجتك من مشرفك', `راجع ${actor.name} تصحيح «${result.examTitle}» وحدّث نتيجتك — نتيجتك الحالية: ${result.score}%.`, '/?view=dashboard')
  } catch (error) {
    console.error('Grade correction notification failed after save:', error)
  }
  return { score: result.score, passed: result.passed }
}

// البتّ في التماس مراجعة — يستخدمه المشرف المعيّن (قائمته) ومسار
// الامتحان الفصلي القائم (أدمن أو المشرف المعيّن للطالب). قرار المشرف
// مربوط بآخر تعيين صحيح لنفس الطالب والبرنامج وقت الحفظ: الفحص مقفل
// داخل معاملة الحسم نفسها، فلا يكفي تعيين قديم ولا يمر نقل إشراف
// بين فحص المسار والكتابة، وقرار متزامن ثانٍ يتعارض بدل الكتابة فوقه.
export async function resolveExamAppeal(
  actor: SupervisorActor,
  type: AttemptKind,
  attemptId: string,
  action: 'APPROVE' | 'REJECT',
  response: string,
  finalScoreInput: unknown,
): Promise<{ finalScore: number | null; passed: boolean | null }> {
  const responseText = String(response || '').trim().slice(0, 2000)
  let clamped: number | null = null
  if (action === 'APPROVE') {
    const finalScore = parseAppealFinalScore(finalScoreInput)
    if (finalScore === null) throw Object.assign(new Error('FINAL_SCORE_REQUIRED'), { userMessage: 'قبول الالتماس يحتاج درجة نهائية رقمية', status: 400 })
    clamped = Math.max(0, Math.min(100, Math.round(finalScore * 10) / 10))
  }

  const decided = await db.$transaction(async (tx) => {
    const txAny = tx as any
    const attempt: any = type === 'UNIT'
      ? await txAny.examAttempt.findUnique({ where: { id: attemptId }, select: { id: true, userId: true, status: true, appealStatus: true, score: true, exam: { select: { title: true, passScore: true, unit: { select: { programId: true } } } } } })
      : await txAny.programExamAttempt.findUnique({ where: { id: attemptId }, select: { id: true, userId: true, status: true, appealStatus: true, score: true, finalScore: true, exam: { select: { title: true, passScore: true, programId: true } } } })
    if (!attempt) throw Object.assign(new Error('NOT_FOUND'), { userMessage: 'المحاولة غير موجودة', status: 404 })
    const programId = type === 'UNIT' ? attempt.exam.unit?.programId : attempt.exam.programId
    if (!programId || !(await lockLatestSupervisorAssignment(txAny, actor, attempt.userId, programId))) {
      throw Object.assign(new Error('FORBIDDEN'), { userMessage: 'هذا الالتماس ليس ضمن الطالب والبرنامج المعيّنين عليك', status: 403 })
    }
    if (attempt.status !== 'GRADED') throw Object.assign(new Error('APPEAL_REQUIRES_GRADED_ATTEMPT'), { userMessage: 'لا يمكن البت في التماس إلا على محاولة مصححة', status: 409 })
    if ((attempt.appealStatus ?? 'NONE') !== 'PENDING') throw Object.assign(new Error('NO_PENDING_APPEAL'), { userMessage: 'لا يوجد التماس قيد المراجعة لهذه المحاولة', status: 409 })

    const passed = clamped != null ? clamped >= attempt.exam.passScore : null
    const appealResponse = clamped != null
      ? responseText || (type === 'UNIT' ? 'تم قبول الالتماس واعتماد الدرجة النهائية بعد مراجعة مشرفك.' : 'تم قبول الالتماس واعتماد الدرجة النهائية بعد المراجعة.')
      : responseText || 'تمت مراجعة الالتماس وبقيت النتيجة كما هي.'
    const data = clamped != null
      ? type === 'UNIT'
        ? { score: clamped, passed, appealStatus: 'REVIEWED', appealResponse, reviewedById: actor.id, reviewedAt: new Date() }
        : { finalScore: clamped, passed, appealStatus: 'REVIEWED', appealResponse, reviewedById: actor.id, reviewedAt: new Date() }
      : { appealStatus: 'REVIEWED', appealResponse, reviewedById: actor.id, reviewedAt: new Date() }
    const saved = type === 'UNIT'
      ? await txAny.examAttempt.updateMany({ where: { id: attempt.id, status: 'GRADED', appealStatus: 'PENDING' }, data })
      : await txAny.programExamAttempt.updateMany({ where: { id: attempt.id, status: 'GRADED', appealStatus: 'PENDING' }, data })
    if (saved.count !== 1) throw Object.assign(new Error('CONCURRENT_REVIEW'), { userMessage: 'حُسم هذا الالتماس من جلسة أخرى؛ حدّث الصفحة قبل المحاولة مجددًا', status: 409 })
    // Preserve the existing QA notification suppression, but for an
    // ordinary recipient the decision and its platform notification are
    // one transaction. A failed notice write rolls back the decision.
    const student = await tx.user.findUnique({where:{id:attempt.userId},select:{email:true}})
    if (!isAactTestEmail(student?.email)) {
      await tx.notification.create({data:{
        userId:attempt.userId,type:'GENERAL',title:'تم البت في التماس مراجعة نتيجتك',
        body:clamped != null
          ? `راجع مشرفك التماسك على «${attempt.exam.title}» واعتمد درجتك النهائية: ${clamped}%.`
          : `راجع مشرفك التماسك على «${attempt.exam.title}»: ${appealResponse}`,
        link:'/?view=dashboard',
      }})
    }
    const current = type === 'UNIT' ? attempt.score : (attempt.finalScore ?? attempt.score)
    return {
      userId: attempt.userId as string,
      programId: programId as string,
      examTitle: attempt.exam.title as string,
      appealResponse,
      finalScore: clamped ?? current ?? null,
      passed: clamped != null ? passed : current != null ? current >= attempt.exam.passScore : null,
    }
  })

  if (clamped != null) await completeIfEligible(decided.userId, decided.programId).catch(() => null)
  return { finalScore: decided.finalScore, passed: decided.passed }
}
