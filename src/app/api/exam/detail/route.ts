import { countedExamAttempts } from '@/lib/exam-attempt-count'
import { enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import { getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'
import { canReadStudyUnitSource } from '@/lib/learning-material-policy'
import { requireUser } from '@/lib/auth'
import { EXAM_ATTEMPT_POLICY_SINCE, getExamMaxAttempts } from '@/lib/exam-attempt-policy'
import { submissionWindowCheck, windowContextFor } from '@/lib/semester-lifecycle'
import { notifyAttemptNeedsReview } from '@/lib/exam-attempt-notifications'

const UNIT_EXAM_DURATION_MIN = Math.max(1, Number(process.env.AACT_UNIT_EXAM_DURATION_MIN || 60))
const STALE_SUBMITTED_REVIEW_MS = 2 * 60 * 60 * 1000 // Expired only after the bounded essay grading window

function outsideCohort() {
  return NextResponse.json({ error: 'امتحان الوحدة ليس ضمن المنهج المتاح لدفعتك حاليًا', code: 'UNIT_COHORT_NOT_AVAILABLE' }, { status: 403 })
}

async function newAttemptDenial(
  client: Prisma.TransactionClient,
  userId: string,
  exam: { unitId: string; unit: { programId: string; semester: number; sourceBookId: string | null; cohortCurriculumVersionId: string | null } },
  learningPlan: { progressiveMaterialsEnabled: boolean } | null | undefined,
) {
  if (exam.unit.cohortCurriculumVersionId) {
    const scope = await getCurrentCohortContentScope(client, userId, exam.unit.programId)
    if (scope.versionId !== exam.unit.cohortCurriculumVersionId) return outsideCohort()
  }
  if (!await canReadStudyUnitSource(client, userId, exam.unit, learningPlan)) {
    return NextResponse.json({ error: 'امتحان الوحدة ليس ضمن المواد المتاحة لك حاليًا', code: 'UNIT_SOURCE_NOT_RELEASED' }, { status: 403 })
  }
  const ctx = await windowContextFor(client, userId, exam.unit.programId)
  if (ctx) {
    const verdict = await submissionWindowCheck(client, {
      enrollment: ctx.enrollment,
      program: ctx.program,
      semester: exam.unit.semester,
      unitId: exam.unitId,
    })
    if (!verdict.ok) {
      // نافذة الوحدة المنتهية وحدها قابلة للالتماس: أرفق سياق الوحدة
      // ليُركَّب زر الالتماس على شاشة الامتحان المغلق نفسها.
      return NextResponse.json(
        verdict.code === 'UNIT_WINDOW_ENDED'
          ? { error: verdict.message, code: verdict.code, data: { programId: exam.unit.programId, semester: exam.unit.semester, unitId: exam.unitId } }
          : { error: verdict.message, code: verdict.code },
        { status: 403 },
      )
    }
  }
  return null
}

// GET: metadata before start; only the owned existing STARTED attempt can
// release questions and its original timer. POST is the explicit start action.
export async function GET(req: NextRequest) {
  return unitExamDetail(req, false)
}

export async function POST(req: NextRequest) {
  return unitExamDetail(req, true)
}

async function unitExamDetail(req: NextRequest, start: boolean) {
  try {
    const user = await requireUser()
    const body = start ? await req.json().catch(() => null) : null
    const examId = start ? (typeof body?.examId === 'string' ? body.examId : null) : req.nextUrl.searchParams.get('examId')
    if (!examId) return NextResponse.json({ error: 'معرف الاختبار مطلوب' }, { status: 400 })

    const exam = await db.exam.findUnique({
      where: { id: examId },
      include: {
        unit: {
          include: {
            program: { select: { id: true, titleAr: true } },
          },
        },
      },
    })
    if (!exam) return NextResponse.json({ error: 'الاختبار غير موجود' }, { status: 404 })
    const expectedProgramId = start && typeof body?.expectedProgramId === 'string' ? body.expectedProgramId : null
    if (expectedProgramId && expectedProgramId !== exam.unit.programId) throw new Error('UNIT_EXAM_CHANGED')
    if (exam.status !== 'READY') return NextResponse.json({ error: 'اختبار الوحدة غير منشور لأنه يحتوي أسئلة تحتاج مراجعة.' }, { status: 403 })

    const enrollment = await db.enrollment.findUnique({
      include: { program: { select: { ...studyPeriodFields, learningPlan: { select: { progressiveMaterialsEnabled: true } } } } },
      where: { userId_programId: { userId: user.id, programId: exam.unit.programId } },
    })
    if (!enrollment) return NextResponse.json({ error: 'يجب التسجيل في البرنامج أولاً' }, { status: 403 })
    if (enrollmentArchiveMode(enrollment)) {
      return NextResponse.json({ error: 'أُغلقت الأنشطة الأكاديمية لهذا التسجيل؛ النتائج السابقة متاحة للاطلاع.', code: 'ENROLLMENT_ARCHIVED' }, { status: 403 })
    }
    if (!['ACTIVE', 'COMPLETED'].includes(enrollment.status)) {
      return NextResponse.json(
        { error: 'تسجيلك غير مفعل بعد — يجب أن تكون حالة التسجيل ACTIVE أو COMPLETED لفتح الاختبارات', code: 'ENROLLMENT_NOT_ACTIVE' },
        { status: 403 }
      )
    }

    // دورة حياة الفصل (المرحلة 4): محاولة جديدة فقط داخل نافذة الوحدة
    // وفترة الفصل — استئناف محاولة بدأت أصلًا ليس محاولة جديدة.
    const hasStarted = await db.examAttempt.findFirst({
      where: { userId: user.id, examId, status: 'STARTED' },
      select: { id: true },
    })
    if (!hasStarted) {
      const denial = await newAttemptDenial(db, user.id, exam, enrollment.program?.learningPlan)
      if (denial) return denial
    }

    const questions = await db.question.findMany({
      where: { examId },
      orderBy: { order: 'asc' },
    })
    const totalQuestionPoints = questions.reduce((sum, question) => sum + Math.max(0, Number(question.points || 0)), 0)
    if (!questions.length || totalQuestionPoints <= 0) {
      return NextResponse.json({ error: 'الاختبار لا يحتوي أسئلة منشورة صالحة بعد', code: 'EXAM_HAS_NO_QUESTIONS' }, { status: 409 })
    }

    // بداية رسمية من الخادم. قفل صف الطالب يمنع طلبين متزامنين من إنشاء محاولتين نشطتين.
    // لا نحتسب الوقت القادم من المتصفح؛ createdAt محفوظ من قاعدة البيانات.
    const attemptState = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`
      // Enrollment lock + recheck before ANY activity write (attempt create
      // or stale-submission recovery): a concurrent human-waiting recovery
      // either commits first (we see WAITING and refuse) or waits for us.
      await tx.$queryRaw`SELECT "id" FROM "Enrollment" WHERE "id" = ${enrollment.id} FOR UPDATE`
      const lockedEnrollment = await tx.enrollment.findUnique({
        where: { id: enrollment.id },
        include: { program: { select: studyPeriodFields } },
      })
      if (!lockedEnrollment || !['ACTIVE', 'COMPLETED'].includes(lockedEnrollment.status) || enrollmentArchiveMode(lockedEnrollment)) {
        return NextResponse.json(
          { error: 'تسجيلك غير مفعل بعد — لم تبدأ الدراسة بعد', code: lockedEnrollment?.status === 'WAITING_HUMAN_COHORT' ? 'WAITING_HUMAN_COHORT' : 'ENROLLMENT_NOT_ACTIVE' },
          { status: 403 },
        )
      }
      // Serialize new attempts with manual curriculum edits and deletion.
      // The initial questions were read outside the transaction: reject a
      // stale snapshot after acquiring the same exam lock as the editor.
      await tx.$queryRaw`SELECT "id" FROM "Exam" WHERE "id" = ${examId} FOR UPDATE`
      const currentExam = await tx.exam.findUnique({
        where: { id: examId },
        select: {
          id: true, status: true, passScore: true, title: true,
          unit: { select: {
            programId: true, cohortCurriculumVersionId: true,
            program: { select: { learningPlan: { select: { progressiveMaterialsEnabled: true } } } },
          } },
        },
      })
      if (!currentExam || currentExam.status !== 'READY' || currentExam.passScore !== exam.passScore || currentExam.title !== exam.title
        || (expectedProgramId && currentExam.unit?.programId !== expectedProgramId)
        || (currentExam.unit?.cohortCurriculumVersionId ?? null) !== (exam.unit.cohortCurriculumVersionId ?? null)) throw new Error('UNIT_EXAM_CHANGED')
      const currentQuestions = await tx.question.findMany({ where: { examId }, orderBy: { order: 'asc' } })
      if (JSON.stringify(currentQuestions) !== JSON.stringify(questions)) throw new Error('UNIT_EXAM_CHANGED')
      const maxAttempts = await getExamMaxAttempts('UNIT', tx)
      const completedAttempts = await tx.examAttempt.count({
        where: { ...countedExamAttempts(user.id, EXAM_ATTEMPT_POLICY_SINCE), examId },
      })
      // A pending review takes precedence over the attempt limit: tell the student
      // that grading is unresolved rather than implying the result is final.
      const unresolvedReview = await tx.examAttempt.findFirst({
        where: { userId: user.id, examId, status: 'NEEDS_REVIEW' },
        select: { id: true },
      })
      if (unresolvedReview) return { blocked: true as const, reason: 'NEEDS_REVIEW' as const, maxAttempts, completedAttempts }
      if (completedAttempts >= maxAttempts) return { blocked: true as const, reason: 'MAX_ATTEMPTS_REACHED' as const, maxAttempts, completedAttempts }

      const passedAttempt = await tx.examAttempt.findFirst({
        where: { userId: user.id, examId, status: 'GRADED', passed: true },
        select: { id: true },
      })
      if (passedAttempt) return { blocked: true as const, reason: 'PASSED_ALREADY' as const, maxAttempts, completedAttempts }
      const grading = await tx.examAttempt.findFirst({
        where: { userId: user.id, examId, status: 'SUBMITTED' },
        select: { id: true, submittedAt: true },
        orderBy: { createdAt: 'desc' },
      })
      if (grading) {
        // An interrupted request keeps the raw answers from the atomic submit.
        // Recover only a sufficiently old submission WITH saved answers; never
        // invent zero points or reopen its attempt automatically.
        const staleBefore = new Date(Date.now() - STALE_SUBMITTED_REVIEW_MS)
        if (grading.submittedAt && grading.submittedAt <= staleBefore) {
          const savedAnswers = await tx.answer.count({ where: { attemptId: grading.id } })
          if (savedAnswers > 0) {
            const recovered = await tx.examAttempt.updateMany({
              where: { id: grading.id, status: 'SUBMITTED', submittedAt: { lte: staleBefore } },
              data: {
                status: 'NEEDS_REVIEW',
                score: null,
                passed: null,
                feedback: JSON.stringify({
                  code: 'STALE_UNIT_GRADING_RECOVERED',
                  summary: 'تأخر التصحيح؛ تم تحويل إجاباتك المحفوظة للمراجعة البشرية.',
                }),
              },
            })
            if (recovered.count === 1) {
              return { blocked: true as const, reason: 'NEEDS_REVIEW' as const, recovered: true as const, maxAttempts, completedAttempts: completedAttempts + 1 }
            }
          }
        }
        return { blocked: true as const, reason: 'SUBMITTED' as const, maxAttempts, completedAttempts }
      }
      const existing = await tx.examAttempt.findFirst({
        where: { userId: user.id, examId, status: 'STARTED' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true },
      })
      const recheckMaterialAccess = enrollment.program?.learningPlan?.progressiveMaterialsEnabled
        || currentExam.unit?.program?.learningPlan?.progressiveMaterialsEnabled
      if (!existing && (exam.unit.cohortCurriculumVersionId || recheckMaterialAccess)) {
        // Protect a new scoped attempt, including a common unit in a
        // progressive programme. Resuming an existing start needs no new
        // material or membership entitlement.
        await tx.$queryRaw`SELECT "id" FROM "LearningCohortMember" WHERE "enrollmentId" = ${enrollment.id} AND "releasedAt" IS NULL ORDER BY "id" FOR SHARE`
        const currentEnrollment = await tx.enrollment.findUnique({
          where: { id: enrollment.id },
          include: { program: { select: { ...studyPeriodFields, learningPlan: { select: { progressiveMaterialsEnabled: true } } } } },
        })
        if (!currentEnrollment || !['ACTIVE', 'COMPLETED'].includes(currentEnrollment.status) || enrollmentArchiveMode(currentEnrollment)) {
          return outsideCohort()
        }
        const unit = await tx.unit.findUnique({
          where: { id: exam.unitId },
          select: { programId: true, semester: true, sourceBookId: true, cohortCurriculumVersionId: true },
        })
        if (!unit || unit.programId !== exam.unit.programId || (unit.cohortCurriculumVersionId ?? null) !== (exam.unit.cohortCurriculumVersionId ?? null)) {
          throw new Error('UNIT_EXAM_CHANGED')
        }
        if (currentEnrollment.program.learningPlan?.progressiveMaterialsEnabled && unit.sourceBookId) {
          // A withdrawal or source replacement updates a release row. Hold
          // the current source's active releases through the first write,
          // then run the normal entitlement check against fresh unit data.
          await tx.$queryRaw`SELECT "id" FROM "LearningMaterialMilestone"
            WHERE "programId" = ${unit.programId} AND "bookId" = ${unit.sourceBookId} AND "releasedAt" IS NOT NULL
            ORDER BY "id" FOR SHARE`
        }
        const denial = await newAttemptDenial(tx, user.id, { unitId: exam.unitId, unit }, currentEnrollment.program.learningPlan)
        if (denial) return denial
      }
      // A GET must never initiate academic activity: even a concurrent
      // preview without a current STARTED row returns metadata only.
      // Both POSTs serialize on the same User → Enrollment → Exam locks.
      if (!existing && start && !(exam.unit.cohortCurriculumVersionId || recheckMaterialAccess)) {
        const denial = await newAttemptDenial(tx, user.id, exam, currentExam.unit?.program?.learningPlan ?? enrollment.program?.learningPlan)
        if (denial) return denial
      }
      const attempt = existing ?? (start ? await tx.examAttempt.create({
        data: { userId: user.id, examId, status: 'STARTED' },
        select: { id: true, createdAt: true },
      }) : null)
      return { blocked: false as const, attempt, maxAttempts, completedAttempts }
    })
    if (attemptState instanceof NextResponse) return attemptState
    if (attemptState.blocked) {
      // تحويل طازج لمحاولة عالقة إلى المراجعة البشرية حدث للتو داخل المعاملة:
      // نُشعر الطالب والإدارة والمشرف المُسند كما يحدث عند التحويل من مسار
      // التسليم نفسه — قبلها كان التحويل صامتًا ولا يُكتشف إلا من القوائم.
      // (مراجعة معلّقة سلفًا لا تُشعر من جديد: العلم recovered وحده يميّزها.)
      if ('recovered' in attemptState && attemptState.recovered) {
        try {
          await notifyAttemptNeedsReview({ studentId: user.id, programId: exam.unit.programId, studentName: user.name || null, examTitle: exam.title })
        } catch { /* الإشعار لا يعطّل فتح الامتحان أبدًا */ }
      }
      const pendingAttempt = attemptState.reason === 'NEEDS_REVIEW'
        ? await db.examAttempt.findFirst({ where: { userId: user.id, examId, status: 'NEEDS_REVIEW' }, select: { feedback: true }, orderBy: { submittedAt: 'desc' } })
        : null
      let preliminary = null
      try { preliminary = pendingAttempt?.feedback ? JSON.parse(pendingAttempt.feedback).preliminary || null : null } catch { /* legacy feedback */ }
      return NextResponse.json(
        {
          error:
            attemptState.reason === 'PASSED_ALREADY'
              ? 'لقد اجتزت هذا الاختبار بالفعل ولا يمكن بدء محاولة جديدة.'
              : attemptState.reason === 'MAX_ATTEMPTS_REACHED'
              ? 'استنفدت عدد محاولات هذا الاختبار'
              : attemptState.reason === 'NEEDS_REVIEW'
              ? 'نتيجة محاولتك السابقة بانتظار تأكيد المشرف — لا يمكنك بدء محاولة جديدة حتى تُعتمد النتيجة'
              : 'هذه المحاولة قيد التصحيح بالفعل',
          code: attemptState.reason,
          maxAttempts: attemptState.maxAttempts,
          attemptsUsed: attemptState.completedAttempts,
          preliminary,
        },
        { status: 409 }
      )
    }

    // المحاولات السابقة: لا نعرض محاولة جارية كأنها نتيجة سابقة.
    const attempts = await db.examAttempt.findMany({
      where: { userId: user.id, examId, status: { notIn: ['STARTED', 'SUBMITTED'] } },
      orderBy: { submittedAt: 'desc' },
      take: 5,
    })

    return NextResponse.json({
      serverNow: new Date().toISOString(),
      exam: {
        id: exam.id,
        title: exam.title,
        passScore: exam.passScore,
        unitTitle: exam.unit.title,
        programId: exam.unit.programId,
        programTitle: exam.unit.program.titleAr,
        totalPoints: totalQuestionPoints,
        durationMin: UNIT_EXAM_DURATION_MIN,
        startedAt: attemptState.attempt?.createdAt ?? null,
        hasActiveAttempt: !!attemptState.attempt,
        questionsCount: questions.length,
        draftScope: attemptState.attempt ? {
          ownerId: user.id, programId: exam.unit.programId, examId, examType: 'UNIT',
          attemptId: attemptState.attempt.id, startedAtMs: String(attemptState.attempt.createdAt.getTime()),
        } : null,
        maxAttempts: attemptState.maxAttempts,
        attemptsUsed: attemptState.completedAttempts,
      },
      questions: attemptState.attempt ? questions.map((q) => ({
        id: q.id,
        order: q.order,
        type: q.type,
        text: q.text,
        options: q.options ? JSON.parse(q.options) : null,
        points: q.points,
      })) : [],
      previousAttempts: attempts.map((a) => ({
        id: a.id,
        status: a.status,
        statusLabel: a.status === 'NEEDS_REVIEW' ? 'قيد التصحيح' : a.status,
        score: a.status === 'NEEDS_REVIEW' ? null : a.score,
        passed: a.status === 'NEEDS_REVIEW' ? null : a.passed,
        submittedAt: a.submittedAt,
        feedback: a.feedback ? JSON.parse(a.feedback) : null,
      })),
    })
  } catch (e: any) {
    if (e?.message === 'INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION') return outsideCohort()
    if (e?.message === 'UNIT_EXAM_CHANGED') return NextResponse.json({ error: 'تم تحديث امتحان الوحدة؛ أعد فتح الامتحان لتحميل نسخته الحالية.', code: 'UNIT_EXAM_CHANGED' }, { status: 409 })
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    console.error('Exam detail error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل الاختبار' }, { status: 500 })
  }
}
