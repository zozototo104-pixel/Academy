import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { isLecturesEnabled } from '@/lib/lectures/config'
import { LECTURE_SESSION_INCLUDE, getActiveLectureProgramIds } from '@/lib/lectures/access'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { toPublicSession } from '@/lib/lectures/student'

// GET /api/my/lectures/next — أقرب محاضرة قادمة أو جارية الآن لبرامج الطالب.
export async function GET() {
  try {
    const user = await requireUser()
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { status: 404 })
    }
    const programIds = await getActiveLectureProgramIds(user.id)
    if (!programIds.length) return NextResponse.json({ session: null })

    const now = new Date()
    const readNext = (eligible:string[]) => db.lectureSession.findFirst({
      where: {
        series: studentLectureAudience(user.id, eligible),
        endsAt: { gte: now },
        status: { notIn: ['CANCELLED', 'RESCHEDULED'] },
      },
      include: LECTURE_SESSION_INCLUDE,
      orderBy: [{ startsAt: 'asc' },{id:'asc'}],
    })
    const session=await readNext(programIds)
    const currentIds=await getActiveLectureProgramIds(user.id)
    const headers={'Cache-Control':'private, no-store'}
    const stale=()=>NextResponse.json({error:'تغيّر تسجيلك أو موعد المحاضرة؛ أعد المحاولة',code:'LECTURE_SCOPE_CHANGED'},{status:503,headers})
    if(JSON.stringify([...programIds].sort())!==JSON.stringify([...currentIds].sort()))return stale()
    const fresh=await readNext(currentIds)
    const current=await requireUser().catch(()=>null)
    if(!current||current.id!==user.id||current.role!==user.role||JSON.stringify(fresh)!==JSON.stringify(session))return stale()
    return NextResponse.json({session:session?toPublicSession(session,now):null},{headers})
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل المحاضرة القادمة' }, { status: 500 })
  }
}
