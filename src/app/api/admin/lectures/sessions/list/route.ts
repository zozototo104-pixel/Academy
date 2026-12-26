import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { LectureSessionStatus, type Prisma } from '@prisma/client'
import { deriveEffectiveStatus } from '@/lib/lectures/student'
import { isExternalLectureZoomEnabled, isLecturesEnabled } from '@/lib/lectures/config'
import { isAdmin, requireLectureManager } from '@/lib/lectures/manage'

// GET /api/admin/lectures/sessions/list — قائمة اللقاءات لشاشة الإدارة.
// الأدمن يرى الكل، والمشرف يرى اللقاءات التي هو محاضرها الفعلي فقط:
// محاضرها الخاص هو، أو بلا محاضر خاص وهو مشرف سلسلتها. الفلاتر:
// programId و status و from/to على وقت البداية.
export async function GET(req: NextRequest) {
  try {
    const actor = await requireLectureManager()
    // R-03: القوائم تحترم مفتاح الميزة مثل مسارات الإنشاء تمامًا.
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { status: 404 })
    }
    const q = req.nextUrl.searchParams
    const programId = q.get('programId') ?? undefined
    const status = q.get('status') ?? undefined
    const from = q.get('from') ?? undefined
    const to = q.get('to') ?? undefined
    const now = new Date()
    const activeStatuses = [LectureSessionStatus.SCHEDULED, LectureSessionStatus.LIVE, LectureSessionStatus.ENDED]
    // Stored SCHEDULED may be live or finished; filters must use clock time,
    // just like the student side, without mutating historic database rows.
    const statusWhere: Prisma.LectureSessionWhereInput | null =
      status === 'SCHEDULED' ? { status: { in: activeStatuses }, startsAt: { gt: now } } :
      status === 'LIVE' ? { status: { in: activeStatuses }, startsAt: { lte: now }, endsAt: { gte: now } } :
      status === 'ENDED' ? { status: { in: activeStatuses }, endsAt: { lt: now } } :
      status === 'CANCELLED' || status === 'RESCHEDULED' ? { status: status as LectureSessionStatus } : null

    const readSessions = () => db.lectureSession.findMany({
      where: {
        ...(statusWhere ? { AND: [statusWhere] } : {}),
        ...(from || to
          ? {
              startsAt: {
                ...(from ? { gte: new Date(from) } : {}),
                ...(to ? { lte: new Date(to) } : {}),
              },
            }
          : {}),
        series: {
          ...(programId ? { programId } : {}),
        },
        ...(isAdmin(actor)
          ? {}
          : {
              OR: [
                { lecturerId: actor.id },
                { lecturerId: null, series: { supervisorId: actor.id } },
              ],
            }),
      },
      orderBy: [{ startsAt: 'asc' }, {id:'asc'}],
      take: 200,
      include: {
        lecturer: { select: { name: true } },
        series: {
          select: {
            title: true,
            programId: true,
            cohortId: true,
            cohort: { select: { title: true } },
            timezone: true,
            supervisorId: true,
            supervisor: { select: { name: true } },
            program: { select: { titleAr: true } },
          },
        },
        _count: { select: { attendances: true } },
      },
    })
    const sessions=await readSessions()
    // A per-session lecturer change or reschedule during the original read
    // invalidates that response, including its private management fields.
    const fresh=await readSessions()
    const current=await requireLectureManager().catch(()=>null)
    if(!current||current.id!==actor.id||current.role!==actor.role||JSON.stringify(fresh)!==JSON.stringify(sessions))
      return NextResponse.json({error:'تغيّر نطاق المحاضرات أو موعدها؛ أعد المحاولة',code:'LECTURE_SCOPE_CHANGED'},{status:503,headers:{'Cache-Control':'private, no-store'}})
    return NextResponse.json({ externalZoomEnabled: isExternalLectureZoomEnabled(), sessions: sessions.map((session) => ({
      ...session,
      status: deriveEffectiveStatus(session, now),
    })) },{headers:{'Cache-Control':'private, no-store'}})
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'غير مصرّح' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل اللقاءات' }, { status: 500 })
  }
}
