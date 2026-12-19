import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { accessUser } from '@/lib/campus-access'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { sendEmail } from '@/lib/mailer'
import { graduationInviteEmail, inviteMarkerPrefix, inviteStatus, sendGraduationInvites, type InviteCandidate } from '@/lib/campus-graduation-invites'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers })
const PAGE = 24
const BATCH = 100

async function candidates(): Promise<InviteCandidate[]> {
  const certs = await db.certificate.findMany({
    where: { legacy: true, valid: true, revokedAt: null, userId: { not: null } },
    select: {
      id: true, holderName: true, program: true,
      user: { select: { name: true, email: true } },
      ceremony: { select: { completedAt: true } },
    },
    orderBy: { issuedAt: 'desc' },
  })
  const markers: { key: string; value: string }[] = await db.setting.findMany({
    where: { key: { startsWith: inviteMarkerPrefix } }, select: { key: true, value: true },
  }).catch(() => [])
  const sent = new Map(markers.map((m) => [m.key.slice(inviteMarkerPrefix.length), m.value]))
  return certs.filter((c) => c.user?.email).map((c) => ({
    certificateId: c.id,
    name: c.holderName || c.user!.name,
    program: c.program,
    email: c.user!.email,
    received: !!c.ceremony?.completedAt,
    sentAt: sent.get(c.id) || null,
  }))
}

export async function GET(req: NextRequest) {
  try {
    const limited = await campusRateLimitResponse(req, 'hub', headers)
    if (limited) return limited
    const user = await accessUser()
    if (user?.role !== 'ADMIN') return reply({ error: 'للإدارة فقط.' }, 403)
    const all = await candidates()
    const q = (req.nextUrl.searchParams.get('q') || '').trim().toLowerCase().slice(0, 100)
    const status = req.nextUrl.searchParams.get('status') || 'all'
    const page = Math.max(0, parseInt(req.nextUrl.searchParams.get('page') || '0', 10) || 0)
    const filtered = all.filter((c) =>
      (status === 'all' || inviteStatus(c) === status) &&
      (!q || `${c.name} ${c.program} ${c.email}`.toLowerCase().includes(q)))
    const counts = { total: all.length, unsent: 0, sent: 0, received: 0 }
    for (const c of all) counts[inviteStatus(c)]++
    return reply({
      counts, total: filtered.length, page, pages: Math.max(1, Math.ceil(filtered.length / PAGE)),
      items: filtered.slice(page * PAGE, page * PAGE + PAGE).map((c) => ({ ...c, status: inviteStatus(c) })),
    })
  } catch { return reply({ error: 'تعذّر تحميل قائمة الخريجين.' }, 503) }
}

export async function POST(req: NextRequest) {
  if (req.headers.get('sec-fetch-site') !== 'same-origin' || !req.headers.get('content-type')?.startsWith('application/json'))
    return reply({ error: 'طلب غير صالح.' }, 403)
  try {
    const limited = await campusRateLimitResponse(req, 'hub', headers)
    if (limited) return limited
    const user = await accessUser()
    if (user?.role !== 'ADMIN') return reply({ error: 'للإدارة فقط.' }, 403)
    const body = await req.json().catch(() => null)
    const all = await candidates()
    const targets = body?.all === true
      ? all.filter((c) => inviteStatus(c) === 'unsent').slice(0, BATCH)
      : all.filter((c) => c.certificateId === body?.certificateId)
    if (!targets.length) return reply({ error: 'لا دعوة قابلة للإرسال لهذا الاختيار.' }, 400)
    const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://www.aactacademy.com').replace(/\/$/, '')
    const url = base + '/campus/graduation'
    const result = await sendGraduationInvites(targets, {
      send: (c) => sendEmail({ to: c.email, event: 'CAMPUS_GRADUATION_INVITE', ...graduationInviteEmail(c.name, c.program, url) }),
      mark: async (certificateId, sentAt) => {
        await db.setting.upsert({
          where: { key: inviteMarkerPrefix + certificateId },
          create: { key: inviteMarkerPrefix + certificateId, value: sentAt },
          update: { value: sentAt },
        })
      },
    })
    const remaining = all.filter((c) => inviteStatus(c) === 'unsent').length - result.sent
    return reply({ ...result, remaining: Math.max(0, remaining) })
  } catch { return reply({ error: 'تعذّر إرسال الدعوة. حدّث القائمة قبل التكرار.' }, 503) }
}
