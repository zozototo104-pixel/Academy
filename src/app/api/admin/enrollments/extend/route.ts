import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { notify, audit } from '@/lib/notify'

import { lockStudyEnrollment, studyDeadline, renewalEnd } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/admin/enrollments/extend — تمديد مباشر من الأدمن بلا طلب
// (يختار الأدمن الفترة كل مرة، بلا سقف — قرار هاريس).
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    const body = await req.json().catch(() => ({}))
    const enrollmentId = String(body.enrollmentId || '')
    const days = Number(body.days)
    if (!enrollmentId || !Number.isInteger(days) || days < 1 || days > 3650) {
      return NextResponse.json({ error: 'عدد أيام التمديد يجب أن يكون بين 1 و 3650' }, { status: 400 })
    }
    const enrollment = await db.enrollment.findUnique({ where: { id: enrollmentId }, include: { user: { select: { name: true } }, program: { select: { titleAr: true } } } })
    if (!enrollment) return NextResponse.json({ error: 'التسجيل غير موجود' }, { status: 404 })
    const applied = await db.$transaction(async tx => {
      const fresh = await lockStudyEnrollment(tx, enrollmentId)
      if (!fresh || fresh.certificateNo || !['ACTIVE', 'SUPERVISOR_ASSIGNED', 'EXPIRED'].includes(fresh.status)) return false
      const now = new Date()
      const deadline = studyDeadline(fresh)
      if (fresh.renewedUntil || fresh.status === 'EXPIRED' || (deadline && deadline <= now)) {
        const base = deadline && deadline > now && fresh.status !== 'EXPIRED' ? deadline : now
        const validUntil = renewalEnd(base, days, null, null)
        await tx.programExtensionRequest.create({ data: {
          enrollmentId, programId: fresh.programId, userId: fresh.userId, reason: 'تمديد إداري مباشر',
          status: 'APPROVED', grantedDays: days, requestedDays: days, validUntil, decidedAt: now, decidedById: user.id,
        } })
        await tx.enrollment.update({ where: { id: enrollmentId }, data: { status: 'ACTIVE', renewedUntil: validUntil } })
      } else {
        await tx.enrollment.update({ where: { id: enrollmentId }, data: { extensionDays: { increment: days } } })
      }
      return true
    })
    if (!applied) return NextResponse.json({ error: 'التسجيل غير مؤهل للتمديد' }, { status: 409 })
    await audit(user, 'ENROLLMENT_EXTENDED', 'Enrollment', enrollmentId, `مدّد الأدمن برنامج «${enrollment.program.titleAr}» للطالب ${enrollment.user.name} بمقدار ${Math.floor(days)} يومًا`)
    await notify(enrollment.userId, 'GENERAL', `تم تمديد برنامج «${enrollment.program.titleAr}» بمقدار ${Math.floor(days)} يومًا`, 'تم تمديد مدة برنامجك من قبل الإدارة.', '/?view=dashboard')
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('admin extend enrollment error', e)
    return NextResponse.json({ error: 'تعذر تنفيذ التمديد' }, { status: 500 })
  }
}
