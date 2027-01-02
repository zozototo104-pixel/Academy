import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { buildEnrollmentReminder, REMINDER_ENROLLMENT_STATUSES } from '@/lib/student-reminders'

import { renewableSemesters, studyDeadline, validateRenewalScope } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/student/reminders — تذكيرات الطالب الحالية (منصة فقط، بلا إرسال):
// مهامه المعلقة + مواعيد برامجه + طلبات التمديد الخاصة به.
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول أولًا' }, { status: 401 })
    const enrollmentId = req.nextUrl.searchParams.get('enrollmentId')?.trim()
    const ownedWhere={userId:user.id,...(enrollmentId?{id:enrollmentId}:{})}
    const ownPairs=()=>db.enrollment.findMany({where:ownedWhere,select:{id:true,programId:true,status:true,renewedUntil:true,extensionDays:true,academicStartedAt:true,createdAt:true}})
    // Include archived own enrollments for history, not for active reminders.
    const owned=await ownPairs()
    const enrollments = await db.enrollment.findMany({
      where: { userId: user.id, ...(enrollmentId ? { id: enrollmentId } : {}), status: { in: [...REMINDER_ENROLLMENT_STATUSES, 'EXPIRED'] } },
      include: { program: { select: { id: true, titleAr: true, category: true, maxStudyDays: true, semestersCount: true } } },
      orderBy: { createdAt: 'asc' },
    })
    const reminders: any[] = []
    for (const enrollment of enrollments) {
      const now = new Date()
      const deadline = studyDeadline(enrollment)
      const canRenewProgram = !(await validateRenewalScope(db, enrollment, null, now))
      if (enrollment.status === 'EXPIRED' || (deadline && deadline <= now)) {
        reminders.push({
          enrollmentId: enrollment.id,
          programId: enrollment.programId,
          programTitle: enrollment.program.titleAr,
          status: 'EXPIRED',
          canRenewProgram,
          maxDays: null,
          deadlineAt: null,
          daysLeft: null,
          unitWindows: [],
          pending: [],
          finalScore: enrollment.finalScore,
        })
        continue
      }
      reminders.push({ ...(await buildEnrollmentReminder(enrollment)), status: enrollment.status, canRenewProgram, renewableSemesters: await renewableSemesters(db, enrollment, now) })
    }
    const readRequests=()=>owned.length?db.programExtensionRequest.findMany({
      where:{userId:user.id,OR:owned.map(row=>({enrollmentId:row.id,programId:row.programId}))},
      orderBy:[{createdAt:'desc'},{id:'desc'}],
      select: { id: true, enrollmentId: true, programId: true, semester: true, validUntil: true, requestedDays: true, reason: true, status: true, grantedDays: true, adminNote: true, createdAt: true, decidedAt: true },
    }):Promise.resolve([])
    const requests=await readRequests()
    const currentRequests=await readRequests()
    const fresh=await getCurrentUser()
    const identity=(rows:typeof owned)=>JSON.stringify([...rows].sort((a,b)=>a.id.localeCompare(b.id)))
    if(!fresh||fresh.id!==user.id||fresh.role!==user.role||identity(await ownPairs())!==identity(owned)||
        JSON.stringify(requests)!==JSON.stringify(currentRequests))
      return NextResponse.json({error:'تغيّرت صلاحية الحساب أو التسجيل؛ أعد المحاولة'},{status:503})
    return NextResponse.json({reminders,requests},{headers:{'Cache-Control':'private, no-store'}})
  } catch (e) {
    console.error('student reminders error', e)
    return NextResponse.json({ error: 'تعذر تحميل التذكيرات' }, { status: 500 })
  }
}
