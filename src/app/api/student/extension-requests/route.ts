import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'

import { lockStudyEnrollment, validateRenewalScope } from '@/lib/semester-lifecycle'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/student/extension-requests — طلب تمديد بأسباب مقنعة.
// لا موافقة تلقائية: يبقى معلقًا حتى يقرر الأدمن.
export async function POST(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'يجب تسجيل الدخول أولًا' }, { status: 401 })
    const body = await req.json().catch(() => ({}))
    const enrollmentId = String(body.enrollmentId || '')
    const requestedDays = Number(body.requestedDays)
    const reason = String(body.reason || '').trim()
    if (!enrollmentId) return NextResponse.json({ error: 'التسجيل مطلوب' }, { status: 400 })
    if (!Number.isInteger(requestedDays) || requestedDays < 1 || requestedDays > 365) {
      return NextResponse.json({ error: 'عدد أيام التمديد يجب أن يكون بين 1 و 365' }, { status: 400 })
    }
    if (reason.length < 10 || reason.length > 2000) {
      return NextResponse.json({ error: 'اكتب سببًا مقنعًا (10 أحرف على الأقل)' }, { status: 400 })
    }
    const semester = body.semester ?? null
    if (semester !== null && (!Number.isInteger(semester) || semester < 1)) {
      return NextResponse.json({ error: 'رقم الفصل غير صالح' }, { status: 400 })
    }
    return await db.$transaction(async tx => {
      const enrollment = await lockStudyEnrollment(tx, enrollmentId)
      if (!enrollment || enrollment.userId !== user.id) return NextResponse.json({ error: 'التسجيل غير موجود' }, { status: 403 })
      const error = await validateRenewalScope(tx, enrollment, semester, new Date())
      if (error) return NextResponse.json({ error }, { status: 409 })
      const existing = await tx.programExtensionRequest.findFirst({ where: { enrollmentId, semester, status: 'PENDING' } })
      if (existing) return NextResponse.json({ error: 'لديك طلب معلق لهذا النطاق' }, { status: 409 })
      const request = await tx.programExtensionRequest.create({
        data: { enrollmentId, userId: user.id, programId: enrollment.programId, semester, requestedDays, reason },
      })
      return NextResponse.json({ ok: true, request })
    })
  } catch (e) {
    console.error('extension request error', e)
    return NextResponse.json({ error: 'تعذر إرسال طلب التمديد' }, { status: 500 })
  }
}
