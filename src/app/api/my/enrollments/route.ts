import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { approvedTeachingMode } from '@/lib/learning-plan-policy'

// GET /api/my/enrollments — تسجيلات الطالب الحالي
export async function GET() {
  try {
    const user = await requireUser()
    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
      include: {
        program: {
          select: {
            id: true,
            titleAr: true,
            slug: true,
            learningPlan: { select: { status: true, teachingMode: true } },
          },
        },
      },
    })
    return NextResponse.json({
      enrollments: enrollments.map((e) => ({
        id: e.id,
        programId: e.programId,
        status: e.status,
        // Waiting-only fields: present solely for WAITING_HUMAN_COHORT, never
        // as false/null noise on every other account's enrollments.
        ...(e.status === 'WAITING_HUMAN_COHORT'
          ? {
              waitingForHumanCohort: true,
              statusLabelAr: 'بانتظار دفعة المحاضر البشري — لم تبدأ الدراسة بعد',
            }
          : {}),
        studyMode: e.studyMode,
        academicStartedAt: e.academicStartedAt,
        finalScore: e.finalScore,
        certificateNo: e.certificateNo,
        approvedTeachingMode: approvedTeachingMode(e.program?.learningPlan),
        program: {
          id: e.program.id,
          titleAr: e.program.titleAr,
          slug: e.program.slug,
        },
      })),
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل التسجيلات' }, { status: 500 })
  }
}
