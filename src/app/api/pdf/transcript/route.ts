import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { pdfDate, pdfPercent, pdfResponse, pdfSafeText } from '@/lib/pdf/official'
import { buildTranscriptPdf } from '@/lib/transcript-pdf'
import { loadArabicCanvas } from '@/lib/pdf-arabic'
import { calculateFinalGrade, rawProgramAttemptScore } from '@/lib/final-grade'
import { transcriptGrade } from '@/lib/transcript-grade'
import { parseTranscriptScope } from '@/lib/program-scope'
import { buildTranscriptRows, chunkTranscriptTableRows, summarizeTranscriptRows, transcriptGradebookPlan, transcriptScopeOutcome, type TranscriptRow } from '@/lib/transcript-record'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { readTranscriptAdmissionsForEnrollments } from '@/lib/transcript-source'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function passText(result: { resultStatus: string; passed: boolean }) {
  if (result.resultStatus === 'pending') return 'قيد الاعتماد'
  if (result.resultStatus !== 'final') return '—'
  return result.passed ? 'ناجح' : 'غير ناجح'
}

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    const scope=parseTranscriptScope(req.nextUrl.searchParams)
    if(scope.kind==='invalid')return NextResponse.json({error:'حدّد نطاق سجل صحيحًا'},{status:400})
    const programId=scope.kind==='program'||scope.kind==='program-enrollment'?scope.programId:undefined
    const enrollmentId=scope.kind==='enrollment'||scope.kind==='program-enrollment'?scope.enrollmentId:undefined
    // Same verified-student gate as the JSON transcript, in every scope.
    if(!isVerifiedStudent(user))return NextResponse.json({error:'السجل غير متاح من جلستك'},{status:403})

    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id, ...(programId ? { programId } : {}), ...(enrollmentId ? { id: enrollmentId } : {}) },
      orderBy: { createdAt: 'desc' },
      include: { program: { select: { id: true, titleAr: true, titleEn: true, category: true, hours: true } } },
    })
    if (transcriptScopeOutcome(scope, enrollments.length) === 'not-found') return NextResponse.json({ error: 'السجل غير موجود' }, { status: 404 })
    const {byEnrollment,ambiguousByEnrollment,headerAdmission:admission}=await readTranscriptAdmissionsForEnrollments(user,enrollments)

    const sections: any[] = [
      {
        title: 'بيانات الطالب / Student Details',
        rows: [
          { label: 'الاسم', value: admission?.fullName || user.name },
          { label: 'البريد', value: user.email, dir: 'ltr' as const },
          { label: 'الدولة', value: admission?.country || user.country || '—' },
          { label: 'مرجع القبول', value: admission?.reference || '—', dir: 'ltr' as const },
          { label: 'المشرف الأكاديمي', value: admission?.supervisor?.name || '—' },
        ],
      },
    ]

    const tables: any[] = []
    const allRows: TranscriptRow[] = []

    for (const en of enrollments) {
      const programAdmission=byEnrollment.get(en.id)??null
      // Waiting for the human cohort: study has not started — no grade is
      // generated or frozen, and the record shows no dates or results.
      if (en.status === 'WAITING_HUMAN_COHORT') {
        sections.push({
          title: `البرنامج / ${en.program.titleAr}`,
          rows: [
            { label: 'الاسم الإنجليزي', value: en.program.titleEn || '—', dir: 'ltr' as const },
            { label: 'التصنيف', value: en.program.category },
            { label: 'الساعات', value: en.program.hours, dir: 'ltr' as const },
            { label: 'حالة التسجيل', value: 'بانتظار دفعة المحاضر البشري — لم تبدأ الدراسة بعد' },
            { label: 'مرجع قبول البرنامج', value: programAdmission?.reference || '—', dir:'ltr' as const },
            ...(ambiguousByEnrollment.get(en.id)
              ? [{ label: 'ربط القبول', value: 'غير محسوم: أكثر من طلب قبول لهذا البرنامج' }]
              : []),
            { label: 'مشرف البرنامج', value: programAdmission?.supervisor?.name || '—' },
            { label: 'تاريخ التسجيل', value: '—', dir: 'ltr' as const },
            { label: 'رقم الشهادة', value: '—', dir: 'ltr' as const },
            { label: 'الدرجة النهائية', value: '—', dir: 'ltr' as const },
          ],
        })
        tables.push({
          title: `التقييمات المسجلة / ${en.program.titleAr}`,
          columns: ['التقييم', 'الجزء', 'الدرجة', 'الحالة', 'التاريخ'],
          rows: [['لا توجد تقييمات مسجلة', '—', '—', '—', '—']],
          maxRows: 14,
        })
        continue
      }
      // Exactly the JSON transcript's row set: unit + semester +
      // assignment rows, one best-final row each, assignment counted
      // once, semester score from the engine's rawProgramAttemptScore.
      const gradebookPlan = transcriptGradebookPlan({
        ambiguous: ambiguousByEnrollment.get(en.id) ?? false,
        admissionId: programAdmission?.id,
      })
      const [unitExams, programExams, assignmentAssessments, gradebook] = await Promise.all([
        db.exam.findMany({
          where: { unit: { programId: en.programId }, questions: { some: {} } },
          select: {
            title: true, passScore: true,
            unit: { select: { order: true, title: true } },
            attempts: { where: { userId: user.id }, select: { status: true, score: true, passed: true, appealStatus: true, submittedAt: true }, orderBy: { submittedAt: 'desc' } },
          },
        }),
        db.programExam.findMany({
          where: { programId: en.programId, status: 'READY' },
          select: {
            title: true, passScore: true, semester: true,
            attempts: { where: { userId: user.id }, select: { status: true, appealStatus: true, score: true, finalScore: true, feedback: true, passed: true, submittedAt: true, createdAt: true, answers: { select: { points: true, maxPoints: true } } }, orderBy: { createdAt: 'desc' } },
          },
        }),
        db.programAssignment.findMany({
          where: { programId: en.programId, status: 'PUBLISHED' },
          orderBy: [{ semester: 'asc' }, { createdAt: 'asc' }],
          select: {
            title: true, points: true, semester: true,
            submissions: { where: { userId: user.id }, select: { score: true, status: true, submittedAt: true, gradedAt: true }, orderBy: { submittedAt: 'desc' }, take: 1 },
          },
        }),
        // Ambiguous admission: no calculator run with admissionId=null
        // widening to another admission; grade shows as unverifiable.
        gradebookPlan.kind === 'blocked' ? Promise.resolve(null)
          : calculateFinalGrade({ userId: user.id, programId: en.programId, admissionId: gradebookPlan.admissionId }).catch(() => null),
      ])

      const rows = buildTranscriptRows({
        unitExams, programExams, assignments: assignmentAssessments,
        programAttemptScore: rawProgramAttemptScore,
      })
      allRows.push(...rows)

      const displayedGrade=transcriptGrade(en.status,en.finalScore,gradebook)
      sections.push({
        title: `البرنامج / ${en.program.titleAr}`,
        rows: [
          { label: 'الاسم الإنجليزي', value: en.program.titleEn || '—', dir: 'ltr' as const },
          { label: 'التصنيف', value: en.program.category },
          { label: 'الساعات', value: en.program.hours, dir: 'ltr' as const },
          { label: 'حالة التسجيل', value: en.status },
          { label: 'مرجع قبول البرنامج', value: programAdmission?.reference || '—', dir:'ltr' as const },
          ...(ambiguousByEnrollment.get(en.id)
            ? [{ label: 'ربط القبول', value: 'غير محسوم: أكثر من طلب قبول لهذا البرنامج' }]
            : []),
          { label: 'مشرف البرنامج', value: programAdmission?.supervisor?.name || '—' },
          { label: 'تاريخ التسجيل', value: pdfDate(en.createdAt), dir: 'ltr' as const },
          { label: 'رقم الشهادة', value: en.certificateNo || '—', dir: 'ltr' as const },
          { label: 'الدرجة النهائية', value: displayedGrade.score != null ? pdfPercent(displayedGrade.score) : gradebookPlan.kind==='blocked' ? 'تعذّر التحقق: ربط القبول غير محسوم' : displayedGrade.status==='unavailable' ? 'تعذّر التحقق من الدرجة' : 'قيد الاكتمال', dir: 'ltr' as const },
        ],
      })

      // Chunk at the renderer's per-table cap: continuation tables carry
      // every remaining row onto further pages instead of a silent cut.
      const printableRows = rows.length
        ? rows.map((r) => [r.title, r.part, r.bestScore == null ? '—' : pdfPercent(r.bestScore), passText(r), pdfDate(r.date)])
        : [['لا توجد تقييمات مسجلة', '—', '—', '—', '—']]
      chunkTranscriptTableRows(printableRows, 14).forEach((chunk, index) => {
        tables.push({
          title: `التقييمات المسجلة / ${en.program.titleAr}${index ? ` (تابع ${index + 1})` : ''}`,
          columns: ['التقييم', 'الجزء', 'الدرجة', 'الحالة', 'التاريخ'],
          rows: chunk,
          maxRows: 14,
        })
      })
    }

    const rowSummary = summarizeTranscriptRows(allRows)
    sections.push({
      title: 'ملخص السجل / Academic Summary',
      rows: [
        { label: 'عدد البرامج', value: enrollments.length, dir: 'ltr' as const },
        { label: 'عدد التقييمات', value: rowSummary.totalExams, dir: 'ltr' as const },
        { label: 'التقييمات المجتازة', value: rowSummary.passedExams, dir: 'ltr' as const },
        { label: 'المتوسط العام', value: rowSummary.averageScore == null ? '—' : pdfPercent(rowSummary.averageScore), dir: 'ltr' as const },
        { label: 'أساس الملخص', value: 'نفس صفوف السجل: أفضل نتيجة نهائية لكل تقييم وواجب مرة واحدة؛ درجة الفصلي كما يحسبها محرك الدرجة قبل سقف أعمال الفصل، والدرجة الرسمية في قسم البرنامج' },
      ],
    })

    await loadArabicCanvas()
    const pdf = buildTranscriptPdf({
      title: 'السجل الأكاديمي الرسمي',
      subtitle: 'Official Academic Transcript',
      documentLabel: 'ACADEMIC TRANSCRIPT',
      reference: admission?.reference || user.id,
      issuedAt: new Date(),
      status: enrollments.some((en) => en.status !== 'WAITING_HUMAN_COHORT')
        ? 'سجل فعّال / ACTIVE RECORD'
        : enrollments.length ? 'بانتظار دفعة المحاضر البشري / WAITING FOR HUMAN COHORT' : 'لا توجد تسجيلات / NO ENROLLMENTS',
      statusTone: enrollments.some((en) => en.status !== 'WAITING_HUMAN_COHORT') ? 'success' : 'warning',
      sections,
      tables,
      footer: 'هذا السجل الأكاديمي صادر إلكترونياً من منصة AACT ويعكس البيانات المسجلة وقت الإصدار.',
    })

    return pdfResponse(pdf, `AACT-TRANSCRIPT-${user.id}.pdf`)
  } catch (e) {
    console.error('transcript PDF error:', e)
    if (e instanceof Error && e.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب' }, { status: 401 })
    return NextResponse.json({ error: 'تعذر توليد PDF السجل الأكاديمي' }, { status: 500 })
  }
}
