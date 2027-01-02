import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { isCohortLectureMember } from '@/lib/lectures/cohort-audience'
import { checkDatabaseRateLimit } from '@/lib/rate-limit'
import { canStudentAccessProgram } from '@/lib/lectures/access'
import { isJoinWindowOpen, joinOpensAt } from '@/lib/lectures/student'
import { externalLectureZoomDisabled, isExternalLectureZoomBlocked } from '@/lib/lectures/config'

// POST /api/my/lectures/[sessionId]/join — يكشف رابط الاجتماع فقط داخل
// النافذة المسموحة (من 15 دقيقة قبل البداية حتى نهاية المحاضرة)، ويسجّل
// محاولة الدخول بحالة JOINED فقط؛ تأكيد الحضور PRESENT صلاحية المشرف.
export async function POST(req: NextRequest, { params }: { params: Promise<{ sessionId: string }> }) {
  try {
    const user = await requireUser()
    const { sessionId } = await params

    const limit = await checkDatabaseRateLimit(`lectures:join:${user.id}:${sessionId}`, 10, 10 * 60 * 1000)
    if (!limit.ok) {
      return NextResponse.json(
        { error: 'محاولات كثيرة، انتظر قليلًا ثم أعد المحاولة' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
      )
    }

    const session = await db.lectureSession.findUnique({
      where: { id: sessionId },
      include: { series: { select: { programId: true, unitId: true, cohortId: true } } },
    })
    if (!session) return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { status: 404 })
    if (!(await canStudentAccessProgram(user.id, session.series.programId)) || !(await isCohortLectureMember(user.id, session.series))) {
      return NextResponse.json({ error: 'المحاضرة غير موجودة' }, { status: 404 })
    }
    // بوابة الانتقال (المرحلة 5): محاضرة مربوطة بوحدة من فصل ٢+ لا
    // تُفتح قبل نجاح الفصول السابقة بنتائج معتمدة (نفس حجب المحتوى).
    if ((session.series as any).unitId) {
      const unit = await db.unit.findUnique({
        where: { id: (session.series as any).unitId },
        select: { semester: true, program: { select: { category: true } } },
      })
      if (!unit) {
        return NextResponse.json({ error: 'تعذر التحقق من الفصل المرتبط بالمحاضرة', code: 'UNIT_SCOPE_UNAVAILABLE' }, { status: 503 })
      }
      const unitSemester = Number((unit as any)?.semester || 1)
      if (unitSemester > 1) {
        const enrollment = await db.enrollment.findUnique({
          where: { userId_programId: { userId: user.id, programId: session.series.programId } },
          select: { id: true },
        })
        if (!enrollment) {
          return NextResponse.json({ error: 'تعذر التحقق من تسجيل الطالب لهذه المحاضرة', code: 'ENROLLMENT_REQUIRED' }, { status: 403 })
        }
        const { progressionGate } = await import('@/lib/progression')
        const gate = await progressionGate(
          db as any,
          { id: enrollment.id, userId: user.id, programId: session.series.programId },
          unitSemester,
          (unit as any)?.program?.category,
        ).catch(() => ({ open: false, reasons: ['تعذر التحقق من اعتماد الفصل السابق'] }))
        if (!gate.open) {
          return NextResponse.json({ error: 'هذه المحاضرة من فصل غير مفتوح بعد — يُفتح بعد اعتماد نجاح الفصل السابق', code: 'PROGRESSION_LOCKED' }, { status: 403 })
        }
      }
    }
    if (session.deliveryMode !== 'EXTERNAL_LINK' || !session.meetingUrl) {
      return NextResponse.json({ error: 'لا يوجد رابط اجتماع لهذه المحاضرة' }, { status: 400 })
    }
    if (!isJoinWindowOpen(session)) {
      return NextResponse.json(
        {
          error: 'رابط الانضمام يظهر قبل بدء المحاضرة بـ 15 دقيقة ويبقى متاحًا حتى نهايتها',
          joinOpensAt: joinOpensAt(session).toISOString(),
        },
        { status: 403 },
      )
    }

    if (isExternalLectureZoomBlocked(session.provider)) return NextResponse.json(externalLectureZoomDisabled, { status: 409 })

    // The student was authenticated and authorized above; no invitation token is required.
    // The Zoom SDK secret remains server-side.
    let zoomSdk: Record<string, string> | null = null
    const { lectureUsesZoom, lectureZoomConfigurationProblem, defenseZoomUrl, defenseZoomSdk } = await import('@/lib/defense-zoom-sdk')
    const clientView = req.nextUrl.searchParams.get('view') === 'client'
    const usesZoom = lectureUsesZoom(session.provider, session.meetingUrl)
    if (clientView && !usesZoom) {
      return NextResponse.json({ error: 'هذه المحاضرة لا تستخدم قاعة Zoom.', code: 'ZOOM_CLIENT_VIEW_NOT_AVAILABLE' }, { status: 400 })
    }
    if (session.provider === 'ZOOM_EXTERNAL' && lectureZoomConfigurationProblem(session.meetingUrl, null, session.provider)) {
      return NextResponse.json({ error: 'رابط الانضمام عبر Zoom غير صالح. تواصل مع إدارة الأكاديمية.', code: 'ZOOM_LINK_INVALID' }, { status: 409 })
    }
    if (usesZoom) {
      const problem = lectureZoomConfigurationProblem(session.meetingUrl, session.meetingPasscode)
      if (problem) {
        return NextResponse.json(problem.code === 'ZOOM_PASSCODE_REQUIRED'
          ? { code: problem.code, error: 'لم يُضبط رمز دخول قاعة Zoom. يرجى التواصل مع إدارة الأكاديمية.' }
          : { code: 'ZOOM_EMBED_UNAVAILABLE', error: 'رابط قاعة Zoom داخل الأكاديمية غير صالح.' },
        { status: problem.code === 'ZOOM_PASSCODE_REQUIRED' ? 409 : 503 })
      }
      const zoomUrl = defenseZoomUrl(session.meetingUrl)
      zoomSdk = zoomUrl && defenseZoomSdk(zoomUrl, user.name || 'طالب الأكاديمية', session.meetingPasscode)
      if (!zoomSdk) {
        return NextResponse.json({ error: 'قاعة Zoom داخل الأكاديمية غير متاحة حاليًا. تواصل مع إدارة الأكاديمية.', code: 'ZOOM_EMBED_UNAVAILABLE' }, { status: 503 })
      }
    }

    const privateHeaders = { 'Cache-Control': 'private, no-store' }
    const safeMeetingUrl = (() => {
      if (!session.meetingUrl) return null
      try {
        const parsed = new URL(session.meetingUrl)
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.toString() : null
      } catch {
        return null
      }
    })()
    if (!clientView && !safeMeetingUrl) {
      return NextResponse.json({ error: 'رابط المحاضرة غير صالح' }, { status: 422, headers: privateHeaders })
    }

    // تسجيل محاولة الدخول دون المساس بأي تأكيد حضور سابق من المشرف.
    await db.lectureAttendance.upsert({
      where: { sessionId_userId: { sessionId, userId: user.id } },
      create: { sessionId, userId: user.id, status: 'JOINED' },
      update: {},
    })

    if (clientView) return NextResponse.json({ zoomSdk }, { headers: privateHeaders })
    return NextResponse.json({
      meetingUrl: safeMeetingUrl,
      meetingPasscode: session.meetingPasscode,
      provider: session.provider,
      ...(zoomSdk ? { zoomSdk } : {}),
    }, { headers: privateHeaders })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 })
    }
    return NextResponse.json({ error: 'خطأ في الانضمام إلى المحاضرة' }, { status: 500 })
  }
}
