import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { notify, audit } from '@/lib/notify'
import { sendEmail, emailTemplate } from '@/lib/mailer'

import { lockStudyEnrollment, renewalEnd, studyDeadline, validateRenewalScope, withdrawSupersededSemesterRaises, supersedePendingSemesterRenewals } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// GET /api/admin/extension-requests — قائمة طلبات التمديد (المعلقة أولًا).
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    const status = req.nextUrl.searchParams.get('status') || 'PENDING'
    const requests = await db.programExtensionRequest.findMany({
      where: status === 'ALL' ? {} : { status },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: {
        user: { select: { name: true, email: true } },
        program: { select: { titleAr: true } },
        enrollment: { select: { status: true, extensionDays: true, createdAt: true } },
      },
    })
    return NextResponse.json({ requests })
  } catch (e) {
    console.error('admin extension requests error', e)
    return NextResponse.json({ error: 'تعذر تحميل طلبات التمديد' }, { status: 500 })
  }
}

// POST /api/admin/extension-requests — اعتماد أو رفض.
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    const body = await req.json().catch(() => ({}))
    const requestId = String(body.requestId || '')
    const action = String(body.action || '')
    const adminNote = String(body.adminNote || '').slice(0, 2000)
    if (!requestId || !['APPROVE', 'REJECT'].includes(action)) {
      return NextResponse.json({ error: 'طلب غير صالح' }, { status: 400 })
    }
    const request = await db.programExtensionRequest.findUnique({
      where: { id: requestId },
      include: { enrollment: true, user: { select: { name: true, email: true } }, program: { select: { titleAr: true } } },
    })
    if (!request) return NextResponse.json({ error: 'الطلب غير موجود' }, { status: 404 })
    if (request.status !== 'PENDING') return NextResponse.json({ error: 'هذا الطلب سبق البتّ فيه' }, { status: 409 })
    const grantedDays = Number(body.grantedDays)
    const approve = action === 'APPROVE'
    if (approve && (!Number.isInteger(grantedDays) || grantedDays < 1 || grantedDays > 365)) {
      return NextResponse.json({ error: 'عدد الأيام الممنوحة يجب أن يكون بين 1 و 365' }, { status: 400 })
    }
    const result = await db.$transaction(async tx => {
      const enrollment = await lockStudyEnrollment(tx, request.enrollmentId)
      if (!enrollment) return { error: 'التسجيل غير موجود' }
      const now = new Date()
      if (approve) {
        const error = await validateRenewalScope(tx, enrollment, request.semester, now)
        if (error) return { error }
      }
      const validUntil = approve ? renewalEnd(now, grantedDays, request.semester, studyDeadline(enrollment)) : null
      const changed = await tx.programExtensionRequest.updateMany({
        where: { id: requestId, status: 'PENDING' },
        data: { status: approve ? 'APPROVED' : 'REJECTED', grantedDays: approve ? grantedDays : null, validUntil,
          adminNote: adminNote || null, decidedById: user.id, decidedAt: now },
      })
      if (!changed.count) return { error: 'هذا الطلب سبق البتّ فيه' }
      if (approve) await withdrawSupersededSemesterRaises(tx, enrollment.id, request.semester, now)
      if (approve && request.semester === null) {
        await supersedePendingSemesterRenewals(tx, enrollment.id, user.id, now)
        await tx.enrollment.update({ where: { id: enrollment.id }, data: { status: 'ACTIVE', renewedUntil: validUntil } })
      }
      return { validUntil }
    })
    if (result.error) return NextResponse.json({ error: result.error }, { status: 409 })
    const scope = request.semester === null ? 'البرنامج' : `الفصل ${request.semester}`
    const title = `${approve ? 'قُبل' : 'رُفض'} تجديد ${scope} — ${request.program.titleAr}`
    const notifyBody = [title, result.validUntil && `المهلة حتى ${result.validUntil.toLocaleString('ar-EG', { timeZone: 'Asia/Gaza' })}`, adminNote].filter(Boolean).join(' — ')
    await audit(user, approve ? 'EXTENSION_REQUEST_APPROVED' : 'EXTENSION_REQUEST_REJECTED', 'ProgramExtensionRequest', requestId, notifyBody)
    await notify(request.userId, 'GENERAL', title, notifyBody, '/?view=dashboard')
    if (request.user.email) {
      await sendEmail({ to: request.user.email, event: 'EXTENSION_REQUEST_DECISION', subject: title, html: emailTemplate(title, `<p>${notifyBody.replace(/[<>]/g, '')}</p>`) }).catch(() => {})
    }
    return NextResponse.json({ ok: true, validUntil: result.validUntil })
  } catch (e) {
    console.error('admin extension decision error', e)
    return NextResponse.json({ error: 'تعذر تنفيذ القرار' }, { status: 500 })
  }
}
