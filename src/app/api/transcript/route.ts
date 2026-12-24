import { NextRequest, NextResponse } from 'next/server'
import { enrollmentAcademicStart } from '@/lib/program-duration'
import { db } from '@/lib/db'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { requireUser } from '@/lib/auth'
import { academicProfileFromRules } from '@/lib/program-tracks'
import { calculateFinalGrade, rawProgramAttemptScore } from '@/lib/final-grade'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { parseTranscriptScope } from '@/lib/program-scope'
import { buildTranscriptRows, publicGradebook, summarizeTranscriptRows, transcriptGradebookPlan, transcriptScopeOutcome, type TranscriptRow } from '@/lib/transcript-record'
import { transcriptGrade } from '@/lib/transcript-grade'
import { readTranscriptAdmissionsForEnrollments } from '@/lib/transcript-source'

/**
 * 14.1 — السجل الأكاديمي الرسمي للطالب (Academic Transcript)
 * يجمع لكل برنامج مسجل به: درجات اختبارات الوحدات (أفضل محاولة) + امتحانات الفصول
 * + حالة التسجيل ورقم الشهادة — مع ملخص عام (عدد الامتحانات، المجتاز، المتوسط)
 * يُعرض للطالب في بوابته ويمكن طباعته كوثيقة رسمية.
 */

export async function GET(request?:NextRequest) {
  try {
    const user = await requireUser()
    const scope=parseTranscriptScope(request?.nextUrl.searchParams)
    if(scope.kind==='invalid')return NextResponse.json({error:'حدّد نطاق سجل صحيحًا'},{status:400})
    const programId=scope.kind==='program'||scope.kind==='program-enrollment'?scope.programId:undefined
    const enrollmentId=scope.kind==='enrollment'||scope.kind==='program-enrollment'?scope.enrollmentId:undefined
    // The official record is a verified-student record in every scope;
    // an unscoped request must not bypass the check a scoped one enforces.
    if(!isVerifiedStudent(user))return NextResponse.json({error:'السجل غير متاح من جلستك'},{status:403})

    const enrollments = await db.enrollment.findMany({
        where: { userId: user.id,...(programId?{programId}:{}),...(enrollmentId?{id:enrollmentId}:{}) },
        orderBy: { createdAt: 'desc' },
        include: { program: { select: {
          id: true, titleAr: true, titleEn: true, description: true, category: true, hours: true, admissionRules: true,
          units: { orderBy: { order: 'asc' }, select: { order: true, title: true } },
          books: { where: visibleStudyBooks(user.id), orderBy: { createdAt: 'asc' }, select: { title: true, titleEn: true, semester: true } },
          assignments: { where: { status: 'PUBLISHED' }, orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }], select: { title: true, semester: true, points: true, status: true } },
          programExams: { orderBy: [{ semester: 'asc' }, { createdAt: 'desc' }], select: { title: true, semester: true, status: true, _count: { select: { questions: true } } } },
          _count: { select: { units: true } },
        } } },
      })
    if(transcriptScopeOutcome(scope,enrollments.length)==='not-found')
      return NextResponse.json({error:'السجل غير موجود'},{status:404})
    const {byEnrollment,ambiguousByEnrollment,headerAdmission:admission,headerAdmissionAmbiguous}=await readTranscriptAdmissionsForEnrollments(user,enrollments)

    const programs: any[] = []
    const allRows: TranscriptRow[] = []

    for (const en of enrollments) {
      const programAdmission=byEnrollment.get(en.id)??null
      // Waiting for the human cohort: study has not started, so no grade is
      // generated or frozen and no exam rows are counted for this program.
      if (en.status === 'WAITING_HUMAN_COHORT') {
        programs.push({
          enrollmentId: en.id, programId: en.programId,
          admissionReference: programAdmission?.reference || null,
          admissionStatus: programAdmission?.status || null,
          admissionAmbiguous: ambiguousByEnrollment.get(en.id) ?? false,
          supervisor: programAdmission?.supervisor?.name || null,
          title: en.program.titleAr, titleEn: en.program.titleEn,
          description: en.program.description, category: en.program.category,
          hours: en.program.hours, unitsCount: en.program._count.units,
          units: en.program.units, books: en.program.books,
          assignments: en.program.assignments,
          exams: en.program.programExams.map((e) => ({ title: e.title, semester: e.semester, status: e.status, questionCount: e._count.questions })),
          academicProfile: academicProfileFromRules(en.program.admissionRules),
          status: en.status, finalScore: null, gradeStatus: 'pending', gradeUnavailableReason: null, gradebook: null,
          certificateNo: null, enrolledAt: null,
          completedUnits: 0, rows: [],
        })
        continue
      }

      // اختبارات الوحدات: أفضل نتيجة لكل امتحان
      const unitExams = await db.exam.findMany({
        where: { unit: { programId: en.programId }, questions: { some: {} } },
        select: {
          title: true, passScore: true,
          unit: { select: { order: true, title: true } },
          attempts: { where: { userId: user.id }, select: { status: true, score: true, passed: true, appealStatus: true, submittedAt: true }, orderBy: { submittedAt: 'desc' } },
        },
      })

      // امتحانات الفصول: أفضل نتيجة (الدرجة النهائية بعد الاعتراض تغلّب)
      const semExams = await db.programExam.findMany({
        where: { programId: en.programId, status: 'READY' },
        select: {
          title: true, passScore: true, semester: true,
          attempts: { where: { userId: user.id }, select: { status: true, appealStatus: true, score: true, finalScore: true, feedback: true, passed: true, submittedAt: true, createdAt: true, answers: { select: { points: true, maxPoints: true } } }, orderBy: { createdAt: 'desc' } },
        },
      })

      const assignmentAssessments = await db.programAssignment.findMany({
        where: { programId: en.programId, status: 'PUBLISHED' },
        orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }],
        select: {
          title: true, points: true, semester: true,
          submissions: { where: { userId: user.id }, select: { score: true, status: true, submittedAt: true, gradedAt: true }, orderBy: { submittedAt: 'desc' }, take: 1 },
        },
      })

      // The same row set (unit + semester + assignment, each once) and the
      // same summary the PDF prints; the semester score is the engine's
      // own rawProgramAttemptScore, not a second formula.
      const rows = buildTranscriptRows({
        unitExams, programExams: semExams, assignments: assignmentAssessments,
        programAttemptScore: rawProgramAttemptScore,
      })
      allRows.push(...rows)

      let completedUnits = 0
      try { completedUnits = JSON.parse(en.completedUnits || '[]').length } catch (error) { console.warn('Failed to parse transcript completed units JSON.', error) }
      const gradebookPlan = transcriptGradebookPlan({
        ambiguous: ambiguousByEnrollment.get(en.id) ?? false,
        admissionId: programAdmission?.id,
      })
      // Ambiguous admission: never run the calculator with a widened
      // admissionId=null; the grade presents as unavailable instead.
      const finalGrade = gradebookPlan.kind === 'blocked' ? null
        : await calculateFinalGrade({ userId: user.id, programId: en.programId, admissionId: gradebookPlan.admissionId }).catch((error) => { console.warn('Failed to calculate transcript final grade.', error); return null })

      const displayedGrade=transcriptGrade(en.status,en.finalScore,finalGrade)
      programs.push({
        enrollmentId: en.id,
        programId: en.programId,
        admissionReference: programAdmission?.reference || null,
        admissionStatus: programAdmission?.status || null,
        admissionAmbiguous: ambiguousByEnrollment.get(en.id) ?? false,
        supervisor: programAdmission?.supervisor?.name || null,
        title: en.program.titleAr,
        titleEn: en.program.titleEn,
        description: en.program.description,
        category: en.program.category,
        hours: en.program.hours,
        unitsCount: en.program._count.units,
        units: en.program.units,
        books: en.program.books,
        assignments: en.program.assignments,
        exams: en.program.programExams.map((e) => ({ title: e.title, semester: e.semester, status: e.status, questionCount: e._count.questions })),
        academicProfile: academicProfileFromRules(en.program.admissionRules),
        status: en.status,
        finalScore: displayedGrade.score,
        gradeStatus: displayedGrade.status,
        gradeUnavailableReason: gradebookPlan.kind === 'blocked' && displayedGrade.status === 'unavailable'
          ? gradebookPlan.reason : null,
        gradebook: publicGradebook(displayedGrade.status, finalGrade),
        certificateNo: en.certificateNo,
        enrolledAt: enrollmentAcademicStart(en),
        completedUnits,
        rows,
      })
    }

    const rowSummary = summarizeTranscriptRows(allRows)

    return NextResponse.json({
      student: {
        name: admission?.fullName || user.name,
        email: user.email,
        country: admission?.country || null,
        reference: admission?.reference || null,
        supervisor: admission?.supervisor?.name || null,
        admissionStatus: admission?.status || null,
        admissionAmbiguous: headerAdmissionAmbiguous,
        joinedAt: user.createdAt,
      },
      programs,
      summary: {
        // Row summary over best final results only; the official grade is
        // each programme's finalScore/gradeStatus, never this average.
        basis: 'best-final-rows',
        programsCount: programs.length,
        ...rowSummary,
      },
      generatedAt: new Date().toISOString(),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    console.error('transcript error:', e)
    return NextResponse.json({ error: 'تعذر تحميل السجل الأكاديمي' }, { status: 500 })
  }
}
