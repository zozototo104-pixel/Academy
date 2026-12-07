import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { summarizeProgramExamQuestions } from '@/lib/program-exam-question-counts'

const ACTIVE_STATUSES = new Set(['GENERATING', 'RUNNING', 'QUEUED', 'PENDING'])

// GET /api/admin/program-exams/progress?programId=xxx — lightweight polling payload
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const programId = req.nextUrl.searchParams.get('programId')?.trim()
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    const [exams, bankCounts, units] = await Promise.all([
      db.programExam.findMany({
        where: { programId },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          status: true,
          errorNote: true,
          durationMin: true,
          passScore: true,
          booksUsed: true,
          semester: true,
          createdAt: true,
          questions: { select: { type: true, points: true, status: true } },
        },
      }),
      db.questionBankItem.groupBy({ by: ['unitId', 'status'], where: { programId }, _count: { _all: true } }),
      db.unit.findMany({ where: { programId }, select: { id: true, semester: true } }),
    ])
    const unitSemester = new Map(units.map((unit) => [unit.id, unit.semester] as const))
    const countBankForExam = (semester: number, status: string) => bankCounts.reduce((sum, row) => {
      if (row.status !== status || !row.unitId) return sum
      const rowSemester = unitSemester.get(row.unitId)
      if (!rowSemester) return sum
      return semester === 3 || rowSemester === semester ? sum + row._count._all : sum
    }, 0)

    const progress = exams.map((exam) => {
      const summary = summarizeProgramExamQuestions(exam.questions)
      return {
        id: exam.id,
        status: exam.status,
        errorNote: exam.errorNote,
        durationMin: exam.durationMin,
        passScore: exam.passScore,
        booksUsed: exam.booksUsed,
        questionCount: summary.questionCount,
        byType: summary.byType,
        totalPoints: summary.totalPoints,
        pendingReview: summary.pendingReview,
        rejectedCount: summary.rejectedCount,
        bankApproved: countBankForExam(exam.semester, 'APPROVED'),
        bankPendingReview: countBankForExam(exam.semester, 'PENDING_REVIEW'),
        createdAt: exam.createdAt,
      }
    })

    return NextResponse.json({
      exams: progress,
      active: progress.some((exam) => ACTIVE_STATUSES.has(exam.status)),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin program-exams progress GET error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل تقدم الاختبارات' }, { status: 500 })
  }
}
