import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { isLecturesEnabled } from '@/lib/lectures/config'
import { studentSessionInclude, getActiveLectureProgramIds } from '@/lib/lectures/access'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { toPublicSession, studentAttendanceStatus } from '@/lib/lectures/student'

const privateHeaders = { 'Cache-Control': 'private, no-store' }

// GET /api/my/lectures — محاضرات الطالب في برامجه ذات التسجيل النشط فقط.
// لا تتضمن الاستجابة روابط الاجتماعات أو رموز الدخول أبدًا.
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser()
    if (!isLecturesEnabled()) {
      return NextResponse.json({ error: 'المحاضرات غير مفعّلة حاليًا' }, { headers: privateHeaders, status: 404 })
    }
    let programIds = await getActiveLectureProgramIds(user.id)
    const programId = req.nextUrl.searchParams.get('programId')
    if (programId) programIds = programIds.filter((id) => id === programId)
    // No lecture-enabled program for this student: the lectures tab stays
    // hidden, so the list answers 404 exactly like a disabled feature.
    if (!programIds.length) {
      const readable = await getActiveLectureProgramIds(user.id, true)
      if (readable.some(id => !programId || id === programId)) return NextResponse.json({ sessions: [] }, { headers: privateHeaders })
      return NextResponse.json({ error: 'المحاضرات غير متاحة لبرامجك حاليًا' }, { headers: privateHeaders, status: 404 })
    }

    const readSessions = (eligible:string[]) => db.lectureSession.findMany({
      where: { series: studentLectureAudience(user.id, eligible) },
      include: studentSessionInclude(user.id),
      orderBy: [{ startsAt: 'asc' },{id:'asc'}],
    })
    const sessions=await readSessions(programIds)
    const currentIds=(await getActiveLectureProgramIds(user.id)).filter(id=>!programId||id===programId)
    const stale=()=>NextResponse.json({error:'تغيّر تسجيلك أو موعد المحاضرة؛ أعد المحاولة',code:'LECTURE_SCOPE_CHANGED'},{status:503,headers:privateHeaders})
    if(JSON.stringify([...programIds].sort())!==JSON.stringify([...currentIds].sort()))return stale()
    const fresh=await readSessions(currentIds)
    const current=await requireUser().catch(()=>null)
    if(!current||current.id!==user.id||current.role!==user.role||JSON.stringify(fresh)!==JSON.stringify(sessions))return stale()
    const now = new Date()
    return NextResponse.json({ sessions: sessions.map((s) => ({ ...toPublicSession(s, now), myAttendance: studentAttendanceStatus(s.attendances[0]) })) }, { headers: privateHeaders })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { headers: privateHeaders, status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل المحاضرات' }, { headers: privateHeaders, status: 500 })
  }
}
