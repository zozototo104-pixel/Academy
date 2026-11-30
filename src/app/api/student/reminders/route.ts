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
    const requests = await db.programExtensionRequest.findMany({
      where: { userId: user.id, ...(enrollmentId ? { enrollmentId } : {}) },
      orderBy: { createdAt: 'desc' },
      select: { id: true, enrollmentId: true, programId: true, semester: true, validUntil: true, requestedDays: true, reason: true, status: true, grantedDays: true, adminNote: true, createdAt: true, decidedAt: true },
    })
    return NextResponse.json({ reminders, requests })
  } catch (e) {
    console.error('student reminders error', e)
    return NextResponse.json({ error: 'تعذر تحميل التذكيرات' }, { status: 500 })
  }
}
