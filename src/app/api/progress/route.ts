import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { visibleStudyBooks, canReadStudyUnitSource } from '@/lib/learning-material-policy'
import { requireUser } from '@/lib/auth'
import { getAcademicCohortScope, getCurrentCohortContentScope } from '@/lib/cohort-curriculum-scope'
import { readableProgressiveAssignments } from '@/lib/cohort-study-resource-visibility'
import type { Prisma } from '@prisma/client'
import { academicProfileFromRules } from '@/lib/program-tracks'
import { calculateSemesterReadiness, markSemesterReady } from '@/lib/semester-readiness'
import { progressionGate, markSemesterReadyAfterApprovedResult } from '@/lib/progression'
import { calculateFinalGrade, pickBestGradedAttempt } from '@/lib/final-grade'
import { getStudentSemesterTracking } from '@/lib/student-tracking'
import { enforceSemesterTuitionGate, getStudentTuitionPlan } from '@/lib/tuition-installments'
import { registerGraduationRequest } from '@/lib/enrollment-completion'
import { matureSemesterRaisesAfterGrading } from '@/lib/semester-raise-hooks'
import { SEMESTER_DECISION_ACTIVE, withdrawSemesterRaise } from '@/lib/semester-decision'
import { getSemesterDecisionBrief, requestSemesterDecision } from '@/lib/semester-raise'
import { canReadEnrollmentStudy, enrollmentArchiveMode, studyPeriodFields, WAITING_HUMAN_ENROLLMENT_STATUS } from '@/lib/enrollment-status'
import { submissionWindowCheck } from '@/lib/semester-lifecycle'
import { graduationResearchRequirement, readEnrollmentSnapshot } from '@/lib/rules-snapshot'

const assignmentSelect = {
  id: true, title: true, semester: true, points: true, status: true, programId: true,
  unitId: true, sourceKnowledgeIds: true, cohortCurriculumVersionId: true,
} satisfies Prisma.ProgramAssignmentSelect
type ProgressAssignment = Prisma.ProgramAssignmentGetPayload<{ select: typeof assignmentSelect }>
type ProgressUnit = {
  id: string; title: string; cohortCurriculumVersionId: string | null; sourceBookId: string | null
  exam: { id: string; title: string } | null
}

import { inCurriculum, visibleProgressUnits, unitProgress } from '@/lib/unit-progress'
import { unitExamListState } from '@/lib/unit-exam-list-state'

async function presentResources<U extends ProgressUnit>(
  userId: string, versionId: string | null, restricted: boolean, visibleBookIds: ReadonlySet<string>,
  units: U[], assignments: ProgressAssignment[],
) {
  const visibleUnits = visibleProgressUnits(units, versionId, restricted, visibleBookIds)
  const visibleUnitIds = new Set(visibleUnits.map(u => u.id))
  const candidateAssignments = assignments.filter(a => inCurriculum(a, versionId)
    && (!a.unitId || visibleUnitIds.has(a.unitId)))
  const readable = restricted ? await readableProgressiveAssignments(db, userId, candidateAssignments) : null
  const visibleAssignments = candidateAssignments.filter(a => !readable || readable.has(a.id))
  const visibleAssignmentIds = new Set(visibleAssignments.map(a => a.id))
  const hiddenUnits = units.filter(u => !visibleUnitIds.has(u.id))
  const hiddenAssignments = assignments.filter(a => !visibleAssignmentIds.has(a.id))
  return {
    visibleUnits, visibleUnitIds, visibleAssignments,
    hiddenExamIds: new Set(hiddenUnits.flatMap(u => u.exam ? [u.exam.id] : [])),
    hiddenUnitTitles: new Set(hiddenUnits.flatMap(u => [u.title, ...(u.exam ? [u.exam.title] : [])]).filter(Boolean)),
    hiddenAssignmentIds: new Set(hiddenAssignments.map(a => a.id)),
    hiddenAssignmentTitles: new Set(hiddenAssignments.map(a => a.title)),
  }
}

// Remove identifying details from a read-only copy. The official readiness
// result (including counts, completion and the stored decision) does not change.
function presentReadiness<T extends { missingUnitExams: { id: string }[]; missingAssignments: { id: string }[]; assignments: { id: string }[] }>(
  readiness: T, hiddenExamIds: ReadonlySet<string>, hiddenAssignmentIds: ReadonlySet<string>,
): T {
  return {
    ...readiness,
    missingUnitExams: readiness.missingUnitExams.filter(exam => !hiddenExamIds.has(exam.id)),
    missingAssignments: readiness.missingAssignments.filter(a => !hiddenAssignmentIds.has(a.id)),
    assignments: readiness.assignments.filter(a => !hiddenAssignmentIds.has(a.id)),
  }
}

// GET /api/progress?programId=xxx — تفاصيل البرنامج مع وحداته وتقدم الطالب
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const programId = req.nextUrl.searchParams.get('programId')
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    const enrollment = await db.enrollment.findUnique({
      include: { program: { select: studyPeriodFields } },
      where: { userId_programId: { userId: user.id, programId } },
    })
    if (!enrollment) {
      return NextResponse.json({ error: 'أنت غير مسجل في هذا البرنامج' }, { status: 403 })
    }
    if (!canReadEnrollmentStudy(enrollment)) {
      return NextResponse.json(
        { error: 'تسجيلك غير مفعّل — افتح بوابة الدفعات لاستكمال السداد أو اعتماد الإعفاء', code: 'ENROLLMENT_NOT_ACTIVE' },
        { status: 403 }
      )
    }

    const program = await db.program.findUnique({
      where: { id: programId },
      include: {
        units: {
          orderBy: { order: 'asc' },
          include: { exam: { select: { id: true, title: true, passScore: true, status: true } } },
        },
        learningPlan: { select: { progressiveMaterialsEnabled: true } },
        books: { where: visibleStudyBooks(user.id), orderBy: { createdAt: 'asc' }, select: { id: true, title: true, titleEn: true, semester: true, source: true, fileName: true, storageKey: true, fileUrl: true, link: true } },
        assignments: { where: { status: 'PUBLISHED' }, orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }], select: assignmentSelect },
        programExams: { orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }], select: { id: true, title: true, semester: true, status: true, _count: { select: { questions: true } } } },
      },
    })
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })

    // Presentation scope only. Do not change the academic denominator or
    // the official grade/readiness calculations when a book is withheld.
    const restricted = program.learningPlan?.progressiveMaterialsEnabled === true
    const visibleBookIds = new Set(program.books.map(b => b.id))
    const [currentScope, academicScope] = await Promise.all([
      getCurrentCohortContentScope(db, user.id, programId),
      getAcademicCohortScope(db, user.id, programId),
    ])
    const { visibleUnits, visibleUnitIds, visibleAssignments, hiddenExamIds, hiddenUnitTitles, hiddenAssignmentIds, hiddenAssignmentTitles } =
      await presentResources(user.id, currentScope.versionId, restricted, visibleBookIds, program.units, program.assignments)
    const redactTitles = (titles: string[], hidden: ReadonlySet<string>) =>
      titles.map(title => hidden.has(title) ? 'مادة دراسية غير متاحة لك حاليًا' : title)
    const hiddenGradeLabels = new Set([
      ...[...hiddenUnitTitles].map(title => 'اختبار وحدة: ' + title),
      ...[...hiddenAssignmentTitles].map(title => 'واجب منشور غير مكتمل أو غير مجتاز: ' + title),
      ...hiddenUnitTitles,
    ])
    // أفضل محاولة لكل اختبار
    const examIds = visibleUnits.map((u) => u.exam?.id).filter(Boolean) as string[]
    const attempts = examIds.length
      ? await db.examAttempt.findMany({
          where: { userId: user.id, examId: { in: examIds } },
          orderBy: { submittedAt: 'desc' },
        })
      : []
    // أفضل محاولة لكل اختبار بنفس قاعدة محرك المعدل النهائي: المحاولات
    // المعتمدة (GRADED) فقط وأعلى علامة بينها — لا أحدث محاولة.
    const bestByExam: Record<string, { score: number; passed: boolean }> = {}
    const attemptsByExam = new Map<string, typeof attempts>()
    for (const a of attempts) {
      if (!a.examId) continue
      const list = attemptsByExam.get(a.examId)
      if (list) list.push(a)
      else attemptsByExam.set(a.examId, [a])
    }
    for (const [examId, examAttempts] of attemptsByExam) {
      const bestAttempt = pickBestGradedAttempt(examAttempts)
      if (bestAttempt) bestByExam[examId] = { score: bestAttempt.score as number, passed: !!bestAttempt.passed }
    }

    const completedUnits: string[] = JSON.parse(enrollment.completedUnits || '[]')
    const { completedCount, totalUnits, progress } = unitProgress(program.units, academicScope.versionId, completedUnits)

    // 12.2: امتحانا الفصلين المبنيان على الكتب المقررة + عدد الكتب
    const [readyExams, reviewCount, booksCount, knowledgeCount] = await Promise.all([
      db.programExam.findMany({
        where: { programId, status: 'READY' },
        orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }],
      }),
      db.programExam.count({ where: { programId, status: 'REVIEW' } }),
      db.book.count({ where: { programId, ...visibleStudyBooks(user.id) } }),
      db.bookKnowledgeItem.count({ where: { programId, ...(restricted ? { bookId: { in: [...visibleBookIds] } } : {}) } }),
    ])

    const examMeta = await Promise.all(
      readyExams.map(async (e) => {
        const qCount = await db.programQuestion.count({ where: { examId: e.id, status: 'PUBLISHED' } })
        const best = await db.programExamAttempt.findFirst({
          where: { userId: user.id, examId: e.id, score: { not: null } },
          orderBy: { score: 'desc' },
        })
        return {
          id: e.id,
          title: e.title,
          semester: e.semester,
          durationMin: e.durationMin,
          passScore: e.passScore,
          questionCount: qCount,
          bestScore: best?.score ?? null,
          passed: best ? !!best.passed : false,
        }
      })
    )
    const semesterExams = examMeta.filter((e) => e.questionCount > 0)
    const semesterReadiness = await Promise.all(
      semesterExams.map((e) => calculateSemesterReadiness(user.id, programId, e.semester))
    )
    // The student's exam buttons must reflect the exact same official
    // progression guard enforced by the exam-start endpoint, including
    // an APPROVED FAILED first semester (not an exam-passed shortcut).
    // Gate each distinct semester with units, even when its semester exam
    // has not been published yet. Otherwise those units appear unlocked
    // despite the server-side progression guard rejecting their content.
    const progressionSemesters = [...new Set([
      ...semesterExams.map((e) => e.semester),
      ...visibleUnits.map((u) => u.semester),
    ])]
    const progressionEntries = await Promise.all(
      progressionSemesters.map(async (semester) => {
        const progression = semester <= 1
          ? { open: true, reasons: [] as string[] }
          : await progressionGate(db, {
              id: enrollment.id,
              userId: user.id,
              programId,
            }, semester, program.category).catch(() => ({
              open: false,
              reasons: ['تعذر التحقق من اعتماد نتيجة الفصل السابق'],
            }))
        return [semester, progression] as const
      }),
    )
    const progressionBySemester = new Map(progressionEntries)
    const archiveMode = enrollmentArchiveMode(enrollment)
    const activityByExam = new Map(await Promise.all(semesterExams.map(async exam => {
      const verdict = await submissionWindowCheck(db, { enrollment, program, semester: exam.semester })
        .catch(() => ({ ok: false as const, message: 'تعذر التحقق من نافذة الفصل. حدّث البرنامج وأعد المحاولة.' }))
      const canResume = !archiveMode && !verdict.ok && !!(await db.programExamAttempt.findFirst({
        where: { userId: user.id, examId: exam.id, status: 'STARTED' }, select: { id: true },
      }).catch(() => null))
      return [exam.id, { open: verdict.ok, message: verdict.ok ? null : verdict.message, canResume }] as const
    })))
    // موجز قرار إنهاء الفصل لكل فصل (سجل القرار): وقائع النافذة وحالة
    // الطلب من مصدر الخادم الوحيد. يُحسب فقط عند تفعيل الميزة، ودفاعي
    // لكل فصل: أي فشل يترك الموجز فارغًا ولا يُسقط بقية التقدم.
    const decisionBriefs = SEMESTER_DECISION_ACTIVE
      ? await Promise.all(
          semesterExams.map(async (e) => {
            try {
              return await getSemesterDecisionBrief(db, {
                enrollmentId: enrollment.id,
                userId: user.id,
                programId,
                semester: e.semester,
                enrollment: {
                  createdAt: enrollment.createdAt, academicStartedAt: enrollment.academicStartedAt,
                  status: enrollment.status,
                  extensionDays: enrollment.extensionDays,
                  renewedUntil: enrollment.renewedUntil,
                },
                program: {
                  category: program.category,
                  maxStudyDays: program.maxStudyDays,
                  semestersCount: program.semestersCount,
                },
              })
            } catch {
              return null
            }
          }),
        )
      : semesterExams.map(() => null)
    const [tuitionPlan, grade] = await Promise.all([
      getStudentTuitionPlan(user.id, programId),
      calculateFinalGrade({ userId: user.id, programId }),
    ])
    const semesterTracking = await getStudentSemesterTracking(db, { userId: user.id, programId, finalGrade: grade }).catch(() => null)
    const finalExam = semesterExams[0] || null
    // A read-only projection: exam/detail starts an attempt and must not be
    // called to populate a list. Use only units already visible to this account.
    const examRows = !archiveMode && req.nextUrl.searchParams.get('examSummary') === '1'
      ? await import('@/lib/student-exam-summary').then(m => m.studentExamSummary(user.id,programId,visibleUnits.map(u=>u.id)))
      : []
    const byExam = new Map(examRows.filter(e=>e.examId).map(e=>[e.examId,e]))
    const researchRequired = graduationResearchRequirement(await readEnrollmentSnapshot(db, enrollment.id), program.category)

    return NextResponse.json({
      program: {
        id: program.id,
        slug: program.slug,
        titleAr: program.titleAr,
        titleEn: program.titleEn,
        description: program.description,
        category: program.category,
        hours: program.hours,
        price: program.price,
        unitsCount: visibleUnits.length,
        units: visibleUnits.map((u) => ({ id: u.id, order: u.order, title: u.title })),
        books: program.books.map((b) => ({
          id: b.id,
          title: b.title,
          titleEn: b.titleEn,
          semester: b.semester,
          source: b.source,
          fileName: b.fileName,
          hasFile: Boolean(b.fileName || b.storageKey || b.fileUrl),
          hasLink: Boolean(b.link),
        })),
        assignments: visibleAssignments.map(({ id, title, semester, points, status }) => ({ id, title, semester, points, status })),
        exams: program.programExams.map((e) => ({ id: e.id, title: e.title, semester: e.semester, status: e.status, questionCount: e._count.questions })),
        academicProfile: academicProfileFromRules(program.admissionRules),
        curriculumReadiness: {
          status: program.academicReadinessStatus,
          registrationStatus: program.registrationStatus,
          progressiveMaterialsEnabled: program.learningPlan?.progressiveMaterialsEnabled === true,
          approved: !!program.academicApproved && program.academicReadinessStatus === 'APPROVED',
          dueAt: program.curriculumDueAt,
          note: program.curriculumPreparationNote,
          counts: {
            books: booksCount,
            units: visibleUnits.length,
            unitsWithObjectives: visibleUnits.filter((u) => Boolean(u.objectives && String(u.objectives).trim().length > 8)).length,
            knowledgeItems: knowledgeCount,
            readyExams: readyExams.length,
            reviewExams: reviewCount,
          },
          message: 'جاري تجهيز المنهج الأكاديمي لهذا التخصص. سيتم تجهيز الكتب والوحدات وبنك المعرفة خلال 24 ساعة من اعتماد التسجيل.',
        },
      },
      progress,
      enrollmentId: enrollment.id,
      researchRequired,
      archiveMode,
      certificateNo: enrollment.certificateNo,
      status: enrollment.status,
      finalScore: enrollment.finalScore,
      gradeProgress: {
        score: grade.score,
        earned: grade.progressScore,
        complete: grade.score !== null,
        components: grade.components,
        missing: redactTitles(grade.missing, hiddenGradeLabels),
        weightSource: grade.weightSource,
        weightWarning: grade.weightWarning || null,
      },
      semesterTracking,
      completedUnits: completedUnits.filter(id => visibleUnitIds.has(id)),
      booksCount,
      finalExam,
      pendingReviewExams: reviewCount,
      decisionActive: SEMESTER_DECISION_ACTIVE,
      semesterExams: semesterExams.map((exam, examIndex) => {
        const requiredAmount = exam.semester >= 2 ? tuitionPlan?.finalRequired ?? 0 : tuitionPlan?.halfRequired ?? 0
        const allowed = !tuitionPlan || tuitionPlan.totalTuition <= 0 || (exam.semester >= 2 ? tuitionPlan.secondSemesterAllowed : tuitionPlan.firstSemesterAllowed)
        const readiness = semesterReadiness.find((r) => r.semester === exam.semester) || null
        const brief = decisionBriefs[examIndex] ?? null
        return {
          ...exam,
          readiness: readiness ? presentReadiness(readiness, hiddenExamIds, hiddenAssignmentIds) : null,
          progression: progressionBySemester.get(exam.semester) ?? { open: false, reasons: ['تعذر التحقق من حالة الفصل السابق'] },
          decisionBrief: brief ? {
            ...brief,
            units: { ...brief.units, missingTitles: redactTitles(brief.units.missingTitles, hiddenUnitTitles) },
            assignments: { ...brief.assignments, missingTitles: redactTitles(brief.assignments.missingTitles, hiddenAssignmentTitles) },
          } : null,
          activityWindow: activityByExam.get(exam.id) ?? { open: false, message: 'تعذر التحقق من نافذة الفصل.', canResume: false },
          tuitionGate: {
            allowed,
            code: allowed ? null : exam.semester >= 2 ? 'TUITION_FULL_REQUIRED' : 'TUITION_HALF_REQUIRED',
            totalTuition: tuitionPlan?.totalTuition ?? 0,
            paidTuition: tuitionPlan?.paidTuition ?? 0,
            requiredAmount,
            remainingTuition: tuitionPlan?.remainingTuition ?? 0,
            message: allowed
              ? null
              : exam.semester >= 2
              ? `لا يمكن فتح امتحان الفصل الثاني قبل سداد كامل الرسوم الدراسية. المسدد حالياً ${tuitionPlan?.paidTuition ?? 0}$ والمطلوب ${requiredAmount}$.`
              : `لا يمكن فتح امتحان الفصل الأول قبل سداد نصف الرسوم الدراسية على الأقل. المسدد حالياً ${tuitionPlan?.paidTuition ?? 0}$ والمطلوب ${requiredAmount}$.`,
          },
        }
      }),
      units: visibleUnits.map((u) => ({
        id: u.id,
        order: u.order,
        semester: u.semester,
        progression: progressionBySemester.get(u.semester) ?? { open: false, reasons: ['تعذر التحقق من حالة الفصل السابق'] },
        title: u.title,
        summary: u.summary,
        hasExam: !!u.exam,
        examId: u.exam?.id || null,
        examSummary: u.exam ? byExam.get(u.exam.id) : undefined,
        examTitle: u.exam?.title || null,
        examPassScore: u.exam?.passScore || null,
        bestScore: u.exam ? bestByExam[u.exam.id]?.score ?? null : null,
        examPassed: u.exam ? bestByExam[u.exam.id]?.passed ?? false : false,
        examListState: u.exam ? unitExamListState(u.exam.status, attemptsByExam.get(u.exam.id) ?? []) : null,
        completed: completedUnits.includes(u.id),
      })),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    console.error('Progress GET error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل التقدم' }, { status: 500 })
  }
}

// POST /api/progress — تحديث تقدم الطالب (إكمال وحدة)
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const { programId, unitId, action, semester, intent, consentToZeros } = await req.json()
    if (action === 'SEMESTER_DECISION' || action === 'SEMESTER_DECISION_WITHDRAW') {
      // قرار إنهاء الفصل بيد الطالب: النضج يُشتق على الخادم دائمًا،
      // ولا يُقبل أي اختيار قبل تفعيل الميزة (الصمّام).
      if (!SEMESTER_DECISION_ACTIVE) {
        return NextResponse.json({ error: 'ميزة قرار إنهاء الفصل غير مفعّلة بعد', code: 'SEMESTER_DECISION_INACTIVE' }, { status: 409 })
      }
      if (!programId || !semester) return NextResponse.json({ error: 'معرف البرنامج والفصل مطلوبان' }, { status: 400 })
      const enrollment = await db.enrollment.findUnique({
        include: { program: { select: studyPeriodFields } },
        where: { userId_programId: { userId: user.id, programId } },
      })
      if (!enrollment) return NextResponse.json({ error: 'غير مسجل في البرنامج' }, { status: 403 })
      if (enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS) return NextResponse.json({ error: 'أنت بانتظار إطلاق الدفعة — لم تبدأ الدراسة بعد.', code: 'WAITING_HUMAN_COHORT' }, { status: 403 })
      if (enrollmentArchiveMode(enrollment)) return NextResponse.json({ error: 'هذا التسجيل مؤرشف.', code: 'ENROLLMENT_ARCHIVED' }, { status: 403 })
      const program = await db.program.findUnique({
        where: { id: programId },
        select: { category: true, maxStudyDays: true, semestersCount: true },
      })
      if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })
      const DECISION_ERRORS: Record<string, string> = {
        ENROLLMENT_NOT_FOUND: 'التسجيل غير موجود',
        INVALID_SEMESTER: 'فصل غير صالح لهذا البرنامج',
        SEMESTER_ALREADY_DECIDED: 'نتيجة هذا الفصل معتمدة — لا يمكن تغيير القرار',
        SEMESTER_PERIOD_ENDED: 'انتهت فترة هذا الفصل — تُرفع النتيجة للإدارة تلقائيًا عند اكتمال التصحيح',
        SEMESTER_ALREADY_RAISED: 'نتيجتك مرفوعة بالفعل — يمكنك سحب الطلب بدل تغيير الاختيار',
        NO_ACTIVE_RAISE: 'لا يوجد طلب رفع قائم لسحبه',
      }
      if (action === 'SEMESTER_DECISION_WITHDRAW') {
        const result = await withdrawSemesterRaise(db, {
          enrollmentId: enrollment.id,
          userId: user.id,
          semester: Number(semester),
        })
        if (!result.ok) {
          return NextResponse.json(
            { error: DECISION_ERRORS[result.code] || 'تعذر سحب الطلب', code: result.code },
            { status: 409 },
          )
        }
        return NextResponse.json({ ok: true, decision: result.decision })
      }
      if (intent !== 'EARLY_FINISH' && intent !== 'CONTINUE') {
        return NextResponse.json({ error: 'اختيار غير صالح', code: 'INVALID_INTENT' }, { status: 400 })
      }
      if (intent === 'EARLY_FINISH' && consentToZeros !== true) {
        return NextResponse.json({
          error: 'يجب الموافقة صراحة على احتساب الأعمال غير المقدمة صفراً عند رفع الفصل مبكراً',
          code: 'EARLY_CLOSE_CONSENT_REQUIRED',
        }, { status: 400 })
      }
      const result = await requestSemesterDecision(db, {
        enrollmentId: enrollment.id,
        userId: user.id,
        programId,
        semester: Number(semester),
        intent,
        enrollment: {
          createdAt: enrollment.createdAt, academicStartedAt: enrollment.academicStartedAt,
          status: enrollment.status,
          extensionDays: enrollment.extensionDays,
          renewedUntil: enrollment.renewedUntil,
        },
        program,
      })
      if (!result.ok) {
        return NextResponse.json(
          { error: DECISION_ERRORS[result.code] || 'تعذر حفظ القرار', code: result.code },
          { status: 409 },
        )
      }
      return NextResponse.json({
        ok: true,
        decision: result.decision,
        maturity: {
          mature: result.maturity.mature,
          examTaken: result.maturity.examTaken,
          examPublished: result.maturity.examPublished,
          blockers: result.maturity.blockers,
        },
      })
    }
    if (action === 'READY_FOR_EXAM') {
      if (!programId || !semester) return NextResponse.json({ error: 'معرف البرنامج والفصل مطلوبان' }, { status: 400 })
      const requestedSemester = Number(semester)
      if (!Number.isInteger(requestedSemester) || requestedSemester < 1) return NextResponse.json({ error: 'رقم الفصل غير صالح' }, { status: 400 })
      const enrollment = await db.enrollment.findUnique({ include: { program: { select: { ...studyPeriodFields, semestersCount: true, learningPlan: { select: { progressiveMaterialsEnabled: true } } } } }, where: { userId_programId: { userId: user.id, programId } } })
      if (!enrollment || enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS || enrollmentArchiveMode(enrollment)) return NextResponse.json({ error: 'هذا التسجيل لا يقبل أنشطة دراسية جديدة.', code: enrollment?.status === WAITING_HUMAN_ENROLLMENT_STATUS ? 'WAITING_HUMAN_COHORT' : 'ENROLLMENT_ARCHIVED' }, { status: 403 })
      if (enrollment.program.semestersCount != null && requestedSemester > enrollment.program.semestersCount) return NextResponse.json({ error: 'رقم الفصل غير صالح' }, { status: 400 })
      const window = await submissionWindowCheck(db, { enrollment, program: enrollment.program, semester: requestedSemester })
      if (!window.ok) return NextResponse.json({ error: window.message, code: window.code }, { status: 403 })
      const tuitionGate = await enforceSemesterTuitionGate(user.id, programId, Number(semester))
      if (!tuitionGate.ok) {
        return NextResponse.json({ error: tuitionGate.error, code: tuitionGate.code, tuitionPlan: tuitionGate.plan }, { status: 402 })
      }
      // Semester 2+ needs an officially approved previous result,
      // whether PASSED or FAILED. The frozen readiness engine retains
      // its original semantics for semester 1.
      const readiness = requestedSemester > 1
        ? await markSemesterReadyAfterApprovedResult(db, user.id, programId, requestedSemester)
        : await markSemesterReady(user.id, programId, requestedSemester)
      const message = readiness.complete
        ? 'تم تفعيل زر بدء امتحان الفصل. جميع الاختبارات والواجبات الفصلية مكتملة.'
        : 'تم تفعيل زر بدء امتحان الفصل. الوحدات والواجبات الناقصة تظل متطلبات مستقلة ويُحتسب إنجازها في المجموع التراكمي دون خصم من الامتحان الفصلي.'
      // Match the GET presentation boundary even when the student marks
      // a semester ready directly. The stored decision and official counts
      // above deliberately still include every required unit.
      const restricted = enrollment.program.learningPlan?.progressiveMaterialsEnabled === true
      const [currentScope, books, units, assignments] = await Promise.all([
        getCurrentCohortContentScope(db, user.id, programId),
        restricted ? db.book.findMany({ where: { programId, AND: [visibleStudyBooks(user.id)] }, select: { id: true } }) : [],
        db.unit.findMany({ where: { programId }, select: {
          id: true, title: true, sourceBookId: true, cohortCurriculumVersionId: true, exam: { select: { id: true, title: true } },
        } }),
        db.programAssignment.findMany({ where: { programId, semester: requestedSemester, status: 'PUBLISHED' }, select: assignmentSelect }),
      ])
      const { hiddenExamIds, hiddenAssignmentIds } =
        await presentResources(user.id, currentScope.versionId, restricted, new Set(books.map(book => book.id)), units, assignments)
      const presented = presentReadiness(readiness, hiddenExamIds, hiddenAssignmentIds)
      return NextResponse.json({ ok: true, readiness: presented, message })
    }
    if (!programId || !unitId) {
      return NextResponse.json({ error: 'معرف البرنامج والوحدة مطلوبان' }, { status: 400 })
    }

    // Serialize completion with unit deletion and other completions.
    const completion = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "Program" WHERE "id" = ${programId} FOR UPDATE`
      // seq2238: lock the enrollment row itself before re-reading it, so a
      // concurrent recovery to WAITING either commits first (seen below)
      // or waits — completion can never write onto a waiting enrollment.
      await tx.$queryRaw`SELECT "id" FROM "Enrollment"
        WHERE "userId" = ${user.id} AND "programId" = ${programId} FOR UPDATE`
      const enrollment = await tx.enrollment.findUnique({
        include: { program: { select: studyPeriodFields } },
        where: { userId_programId: { userId: user.id, programId } },
      })
      if (!enrollment) return { denied: NextResponse.json({ error: 'غير مسجل في البرنامج' }, { status: 403 }) } as const
      if (enrollmentArchiveMode(enrollment)) return { denied: NextResponse.json({ error: 'هذا التسجيل مؤرشف ولا يقبل تعديل التقدم الدراسي.', code: 'ENROLLMENT_ARCHIVED' }, { status: 403 }) } as const
      if (!['ACTIVE', 'COMPLETED'].includes(enrollment.status)) {
        return { denied: NextResponse.json({ error: 'تسجيلك غير مفعّل — افتح بوابة الدفعات لاستكمال السداد أو اعتماد الإعفاء', code: 'ENROLLMENT_NOT_ACTIVE' }, { status: 403 }) } as const
      }

      // تحقق صارم: الوحدة يجب أن تنتمي فعلاً لهذا البرنامج (منع تجميع وحدات برامج أخرى)
      const currentScope = await getCurrentCohortContentScope(tx, user.id, programId)
      const unit = await tx.unit.findFirst({ where: { id: unitId, programId, ...currentScope.unit }, select: { id: true, programId: true, semester: true, sourceBookId: true } })
      if (!unit) return { denied: NextResponse.json({ error: 'الوحدة لا تنتمي لهذا البرنامج' }, { status: 400 }) } as const
      const programWindow = await tx.program.findUnique({
        where: { id: programId }, select: { ...studyPeriodFields, semestersCount: true, learningPlan: { select: { progressiveMaterialsEnabled: true } } },
      })
      if (!programWindow) return { denied: NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 }) } as const
      if (!await canReadStudyUnitSource(tx, user.id, unit, programWindow.learningPlan)) return { denied: NextResponse.json({ error: 'الوحدة ليست ضمن المواد المتاحة لك حاليًا', code: 'UNIT_SOURCE_NOT_RELEASED' }, { status: 403 }) } as const
      // Reading remains available; recording new completion requires an
      // open semester. Unit-specific appeal rules still apply to assessments.
      const completionWindow = await submissionWindowCheck(tx, { enrollment, program: programWindow, semester: unit.semester })
      if (!completionWindow.ok) return { denied: NextResponse.json({ error: completionWindow.message, code: completionWindow.code }, { status: 403 }) } as const

      const completedUnits: string[] = JSON.parse(enrollment.completedUnits || '[]')
      if (!completedUnits.includes(unitId)) completedUnits.push(unitId)

      const academicScope = await getAcademicCohortScope(tx, user.id, programId)
      const readableBookIds = programWindow.learningPlan?.progressiveMaterialsEnabled
        ? (await tx.book.findMany({ where: { programId, AND: [visibleStudyBooks(user.id)] }, select: { id: true } })).map(b => b.id)
        : null
      const [totalUnits, completedCount, visibleCompleted] = await Promise.all([
        tx.unit.count({ where: { programId, ...academicScope.unit } }),
        tx.unit.count({ where: { programId, ...academicScope.unit, id: { in: completedUnits } } }),
        tx.unit.findMany({
          where: { programId, ...currentScope.unit, id: { in: completedUnits },
            ...(readableBookIds ? { sourceBookId: { in: readableBookIds } } : {}),
          },
          select: { id: true },
        }),
      ])
      const visibleCompletedIds = new Set(visibleCompleted.map(u => u.id))

      // Marking a unit as read does not certify graduation or compute a final mark.
      // Those decisions belong solely to the weighted certificate eligibility service.
      const updated = await tx.enrollment.update({
        where: { id: enrollment.id },
        data: { completedUnits: JSON.stringify(completedUnits) },
      })

      return { denied: null, completedUnits: completedUnits.filter(id => visibleCompletedIds.has(id)), totalUnits, completedCount, academicScope, updated, enrollment } as const
    }, { isolationLevel: 'ReadCommitted' })
    if (completion.denied) return completion.denied
    const { completedUnits, totalUnits, completedCount, academicScope, updated, enrollment } = completion

    // Keep these counts for student guidance only: failed units/assignments cost
    // weighted points but are NOT stand-alone certificate blockers.
    let examsNotPassed = 0
    let assignmentsNotPassed = 0
    if (totalUnits > 0 && completedCount >= totalUnits) {
      examsNotPassed = await db.exam.count({
        where: { unit: { programId, ...academicScope.unit }, questions: { some: {} }, attempts: { none: { userId: user.id, passed: true } } },
      })
      const requiredAssignments = await db.programAssignment.findMany({
        where: { programId, status: 'PUBLISHED', ...academicScope.assignment },
        select: { id: true, points: true, submissions: { where: { userId: user.id }, select: { score: true, status: true }, take: 1 } },
      })
      assignmentsNotPassed = requiredAssignments.filter((assignment) => {
        const submission = assignment.submissions[0]
        if (!submission || submission.status !== 'GRADED' || submission.score == null) return true
        return assignment.points > 0 ? (submission.score / assignment.points) * 100 < 60 : false
      }).length
    }

    // Opening the progress page registers or refreshes the graduation
    // transaction — it never issues a certificate. A certificate is shown
    // only when one was actually issued through administrative approval.
    const registration = await registerGraduationRequest({ enrollmentId: enrollment.id })
    await matureSemesterRaisesAfterGrading(db, { enrollmentId: enrollment.id })
    const certificate = registration?.certificateNo
      ? { serial: registration.certificateNo }
      : null

    return NextResponse.json({
      ok: true,
      completedUnits,
      progress: totalUnits ? Math.round((completedCount / totalUnits) * 100) : 0,
      status: registration?.status === 'ISSUED' ? 'COMPLETED' : updated.status,
      finalScore: updated.finalScore,
      examsNotPassed,
      assignmentsNotPassed,
      certificate,
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    if (e?.message === 'SEM1_REQUIRED' || e?.message === 'PROGRESSION_LOCKED') {
      return NextResponse.json({
        error: 'يلزم تقديم امتحان الفصل السابق واعتماد نتيجته رسمياً لفتح الفصل التالي، ولا يشترط النجاح فيه.',
        code: 'PROGRESSION_LOCKED',
      }, { status: 403 })
    }
    console.error('Progress POST error:', e)
    return NextResponse.json({ error: 'خطأ في تحديث التقدم' }, { status: 500 })
  }
}
