import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { isCohortLectureMember } from '@/lib/lectures/cohort-audience'
import { studentSessionInclude, canStudentAccessProgram } from '@/lib/lectures/access'
import { toPublicSession, studentAttendanceStatus } from '@/lib/lectures/student'

const privateHeaders = { 'Cache-Control': 'private, no-store' }

// GET /api/my/lectures/[sessionId] — تفاصيل محاضرة واحدة دون كشف أي أسرار.
// غياب التسجيل النشط يُعامل كعدم وجود حتى لا يتسرب وجود المحاضرة.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const user = await requireUser()
    const { sessionId } = await params
    const loadSession = () => db.lectureSession.findUnique({
      where: { id: sessionId },
      include: studentSessionInclude(user.id),
    })
    const session=await loadSession()
    if (!session) return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { headers: privateHeaders, status: 404 })
    if (!(await canStudentAccessProgram(user.id, session.series.programId)) || !(await isCohortLectureMember(user.id, session.series))) {
      return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { headers: privateHeaders, status: 404 })
    }
    const fresh=await loadSession()
    const current=await requireUser().catch(()=>null)
    if(!fresh||!current||current.id!==user.id||current.role!==user.role||
      JSON.stringify(fresh)!==JSON.stringify(session)||
      !await canStudentAccessProgram(user.id,fresh.series.programId)||
      !await isCohortLectureMember(user.id,fresh.series))
      return NextResponse.json({error:'تغيّر تسجيلك أو موعد المحاضرة؛ أعد المحاولة',code:'LECTURE_SCOPE_CHANGED'},{status:503,headers:{'Cache-Control':'private, no-store'}})
    return NextResponse.json({ session: { ...toPublicSession(session), myAttendance: studentAttendanceStatus(session.attendances[0]) } }, { headers: privateHeaders })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { headers: privateHeaders, status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل المحاضرة' }, { headers: privateHeaders, status: 500 })
  }
}
