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
    const session = await db.lectureSession.findUnique({
      where: { id: sessionId },
      include: studentSessionInclude(user.id),
    })
    if (!session) return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { headers: privateHeaders, status: 404 })
    if (!(await canStudentAccessProgram(user.id, session.series.programId)) || !(await isCohortLectureMember(user.id, session.series))) {
      return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { headers: privateHeaders, status: 404 })
    }
    return NextResponse.json({ session: { ...toPublicSession(session), myAttendance: studentAttendanceStatus(session.attendances[0]) } }, { headers: privateHeaders })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { headers: privateHeaders, status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في تحميل المحاضرة' }, { headers: privateHeaders, status: 500 })
  }
}
