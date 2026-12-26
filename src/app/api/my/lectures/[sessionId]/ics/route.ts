import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { isCohortLectureMember } from '@/lib/lectures/cohort-audience'
import { LECTURE_SESSION_INCLUDE, canStudentAccessProgram } from '@/lib/lectures/access'
import { buildLectureIcs, canExportLectureCalendar } from '@/lib/lectures/ics'

// GET /api/my/lectures/[sessionId]/ics — ملف تقويم للمحاضرة (دون رابط الاجتماع).
export async function GET(_req: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const user = await requireUser()
    const { sessionId } = await params
    const loadSession = () => db.lectureSession.findUnique({
      where: { id: sessionId },
      include: LECTURE_SESSION_INCLUDE,
    })
    const session=await loadSession()
    if (!session) return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { status: 404 })
    if (!(await canStudentAccessProgram(user.id, session.series.programId)) || !(await isCohortLectureMember(user.id, session.series))) {
      return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { status: 404 })
    }
    const fresh=await loadSession()
    const current=await requireUser().catch(()=>null)
    if(!fresh||!current||current.id!==user.id||current.role!==user.role||
      JSON.stringify(fresh)!==JSON.stringify(session)||
      !await canStudentAccessProgram(user.id,fresh.series.programId)||
      !await isCohortLectureMember(user.id,fresh.series))
      return NextResponse.json({error:'تغيّر تسجيلك أو موعد المحاضرة؛ أعد المحاولة',code:'LECTURE_SCOPE_CHANGED'},{status:503,headers:{'Cache-Control':'private, no-store'}})
    if (!canExportLectureCalendar(session.status)) {
      return NextResponse.json({ error: 'ملف التقويم غير متاح لهذا الموعد الملغى أو المؤجل' }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } })
    }
    const ics = buildLectureIcs({
      sessionId: session.id,
      title: session.title,
      description: session.description,
      startsAt: session.startsAt,
      endsAt: session.endsAt,
    })
    return new Response(ics, {
      headers: {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="lecture-${session.id}.ics"`,
      },
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في إنشاء ملف التقويم' }, { status: 500 })
  }
}
