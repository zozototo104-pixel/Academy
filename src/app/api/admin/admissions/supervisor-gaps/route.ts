import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'

// قائمة فجوات ربط المشرف الفردي — قراءة فقط للإدارة.
// صفوف بلا مشرف مسمّى مصنّفة ليتخذ الإداري قرارًا بشريًا لكل منها؛
// لا تعبئة تلقائية هنا ولا تغيير لأي سجل.
function failure(error: string, status: number) {
  return NextResponse.json({ error }, { status })
}

type GapClassification = 'DATA_ERROR' | 'AI_ONLY' | 'NEVER_ASSIGNED'

function classify(status: string, supervisionMode: string, supervisorAt: Date | null): GapClassification {
  if (supervisionMode === 'HYBRID' || supervisionMode === 'HUMAN') return 'DATA_ERROR'
  // القرار الإداري الصريح بالإشراف الذكي فقط أولًا: طلب أطروحة عيّنه
  // الإداري AI-only ليس خطأ بيانات ولو كانت حالته THESIS.
  if (supervisorAt && supervisionMode === 'AI') return 'AI_ONLY'
  if (status === 'THESIS') return 'DATA_ERROR'
  return 'NEVER_ASSIGNED'
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN') return failure('غير مصرح', 403)
    const programId = req.nextUrl.searchParams.get('programId')?.trim() || null
    const where = {
      supervisorId: null,
      status: { in: ['SUPERVISOR_ASSIGNED', 'THESIS'] },
      ...(programId ? { programId } : {}),
    }
    const [rows, total] = await Promise.all([
      db.admissionApplication.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        take: 100,
        include: {
          programRef: {
            select: {
              titleAr: true,
              learningPlan: {
                select: {
                  status: true,
                  supervisorId: true,
                  supervisor: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
      }),
      db.admissionApplication.count({ where }),
    ])
    const gaps = await Promise.all(rows.map(async (row) => {
      const enrollment = row.userId && row.programId
        ? await db.enrollment.findUnique({
            where: { userId_programId: { userId: row.userId, programId: row.programId } },
            include: {
              cohortMemberships: {
                where: { releasedAt: null },
                include: {
                  cohort: {
                    select: {
                      id: true,
                      title: true,
                      academicSupervision: { select: { supervisor: { select: { id: true, name: true } } } },
                    },
                  },
                },
              },
            },
          })
        : null
      const plan = row.programRef?.learningPlan ?? null
      return {
        id: row.id,
        reference: row.reference,
        studentName: row.fullName,
        userId: row.userId,
        programId: row.programId,
        programTitle: row.programRef?.titleAr ?? row.program,
        status: row.status,
        supervisionMode: row.supervisionMode,
        supervisorAt: row.supervisorAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        classification: classify(row.status, row.supervisionMode, row.supervisorAt),
        planSupervisor: plan ? { id: plan.supervisorId, name: plan.supervisor?.name ?? null, status: plan.status } : null,
        cohorts: (enrollment?.cohortMemberships ?? []).map((m) => ({
          id: m.cohort.id,
          title: m.cohort.title,
          supervisor: m.cohort.academicSupervision?.supervisor ?? null,
        })),
        enrollmentStatus: enrollment?.status ?? null,
      }
    }))
    return NextResponse.json({ gaps, total })
  } catch (e) {
    if (e instanceof Error && e.message === 'UNAUTHORIZED') return failure('غير مصرح', 401)
    console.error('supervisor gaps failed', e)
    return failure('تعذر تحميل قائمة الفجوات', 500)
  }
}
