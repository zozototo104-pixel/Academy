import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { notify, audit } from '@/lib/notify'

import { lockStudyEnrollment, studyDeadline, renewalEnd, validateRenewalScope, withdrawSupersededSemesterRaises, supersedePendingSemesterRenewals } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/admin/enrollments/extend — تمديد إداري مباشر قبل انتهاء البرنامج أو بعده.
// يختار الأدمن الفترة كل مرة، بلا سقف تراكمي — قرار هاريس.
// Existing extensionDays are historical; never redistribute them on renewal.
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
    const semester = body.semester ?? null
    if (semester !== null && (!Number.isInteger(semester) || semester < 1)) {
      return NextResponse.json({ error: 'رقم الفصل غير صالح' }, { status: 400 })
    }
    const enrollment = await db.enrollment.findUnique({ where: { id: enrollmentId }, include: { user: { select: { name: true } }, program: { select: { titleAr: true } } } })
    if (!enrollment) return NextResponse.json({ error: 'التسجيل غير موجود' }, { status: 404 })
    const applied = await db.$transaction(async tx => {
      const fresh = await lockStudyEnrollment(tx, enrollmentId)
      if (!fresh) return { ok: false as const, error: 'التسجيل غير موجود' }
      const now = new Date()
      const error = await validateRenewalScope(tx, fresh, semester, now)
      if (error) return { ok: false as const, error }
      const pending = await tx.programExtensionRequest.findFirst({
        where: { enrollmentId, semester, status: 'PENDING' }, select: { id: true },
      })
      if (pending) return { ok: false as const, error: 'يوجد التماس معلّق لهذا النطاق؛ اتخذ القرار من شاشة الالتماسات.' }
      const validUntil = renewalEnd(now, days, semester, studyDeadline(fresh))
      await tx.programExtensionRequest.create({ data: {
        enrollmentId, programId: fresh.programId, userId: fresh.userId, semester, reason: 'تجديد إداري مباشر',
        status: 'APPROVED', grantedDays: days, requestedDays: days, validUntil, decidedAt: now, decidedById: user.id,
      } })
      await withdrawSupersededSemesterRaises(tx, enrollmentId, semester, now)
      if (semester === null) {
        await supersedePendingSemesterRenewals(tx, enrollmentId, user.id, now)
        await tx.enrollment.update({ where: { id: enrollmentId }, data: { status: 'ACTIVE', renewedUntil: validUntil } })
      }
      return { ok: true as const, validUntil }
    })
    if (!applied.ok) return NextResponse.json({ error: applied.error }, { status: 409 })
    const scope = semester === null ? 'البرنامج' : `الفصل ${semester}`
    const end = applied.validUntil.toLocaleString('ar-EG', { timeZone: 'Asia/Gaza' })
    const title = `تم تجديد ${scope} — ${enrollment.program.titleAr}`
    await audit(user, 'ENROLLMENT_EXTENDED', 'Enrollment', enrollmentId, `${title} حتى ${end}`)
    await notify(enrollment.userId, 'GENERAL', title, `المهلة الاستثنائية حتى ${end} دون تغيير المدة الأصلية.`, '/?view=dashboard')
    return NextResponse.json({ ok: true, validUntil: applied.validUntil })
  } catch (e) {
    console.error('admin extend enrollment error', e)
    return NextResponse.json({ error: 'تعذر تنفيذ التمديد' }, { status: 500 })
  }
}
