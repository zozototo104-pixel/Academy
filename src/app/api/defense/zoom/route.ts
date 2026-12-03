import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { checkDatabaseRateLimit } from '@/lib/rate-limit'
import { lockedResearch, ResearchError } from '@/lib/thesis-supervision'
import { currentDefenseSession, defenseStartWindow } from '@/lib/defense-sessions'
import { defenseZoomUrl, defenseZoomSdk } from '@/lib/defense-zoom-sdk'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

// Same participant SDK contract as student meetings. Credentials are issued
// only for the authenticated account and the latest configured attempt.
export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    const input = await req.json().catch(() => null)
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
    if (!sessionId || sessionId.length > 120) return reply({ error: 'حدد محاولة المناقشة' }, 400)
    const limit = await checkDatabaseRateLimit('defense:zoom:' + actor.id + ':' + sessionId, 10, 10 * 60_000).catch(() => null)
    if (!limit) return reply({ error: 'تعذر التحقق من قيود الاستخدام' }, 503)
    if (!limit.ok) return reply({ error: 'محاولات كثيرة؛ أعد المحاولة لاحقاً' }, 429)
    const result = await db.$transaction(async tx => {
      const anchor = await tx.defenseSession.findUnique({ where: { id: sessionId }, select: { thesisId: true } })
      if (!anchor) throw new ResearchError('محاولة المناقشة غير متاحة', 404)
      const thesis = await lockedResearch(tx, anchor.thesisId)
      const session = await tx.defenseSession.findFirst({
        where: { thesisId: thesis.id }, orderBy: { attempt: 'desc' },
        include: { members: { select: { userId: true } } },
      })
      if (!session || session.id !== sessionId ||
          !currentDefenseSession(session, thesis) ||
          thesis.admission?.userId !== thesis.userId || thesis.admission.status !== 'SCHEDULED' ||
          session.mode !== 'ZOOM' || thesis.defenseMode !== 'ZOOM' ||
          session.meetingUrl !== thesis.defenseMeetingUrl) {
        throw new ResearchError('محاولة المناقشة غير متاحة أو تغيرت', 409)
      }
      const permitted = actor.role === 'ADMIN' ||
        (actor.role === 'STUDENT' && actor.id === thesis.userId) ||
        (actor.role === 'SUPERVISOR' && session.members.some(member => member.userId === actor.id))
      if (!permitted) throw new ResearchError('لا تملك صلاحية دخول هذه المناقشة', 403)
      if (!session.configuredAt || !session.chairUserId || !session.quorum ||
          !(session.state === 'IN_PROGRESS' || defenseStartWindow(session.scheduledAt))) {
        throw new ResearchError('الدخول متاح بعد اعتماد اللجنة ومن 15 دقيقة قبل الموعد', 409)
      }
      const url = defenseZoomUrl(session.meetingUrl)
      if (!url) throw new ResearchError('رابط Zoom غير صالح؛ راجع الإدارة', 409)
      const zoomSdk = defenseZoomSdk(url, actor.name, session.zoomPasscode)
      // Never infer attendance or update academic state from an SDK join request.
      return { meetingUrl: url.toString(), zoomSdk, meetingPasscode: session.zoomPasscode }
    })
    return reply(result)
  } catch (error) {
    if (error instanceof ResearchError) return reply({ error: error.message }, error.status)
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return reply({ error: 'سجل الدخول أولاً' }, 401)
    return reply({ error: 'تعذر تجهيز قاعة Zoom' }, 500)
  }
}
