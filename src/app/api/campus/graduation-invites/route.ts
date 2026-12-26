import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { accessUser } from '@/lib/campus-access'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { sendCampusGraduationInviteEmail } from '@/lib/mailer'
import { graduationInviteEmail, inviteAddress, inviteDeliveryKey, inviteDeliveryPrefix, inviteMarkerPrefix, inviteStatus, pendingInvitation, sendGraduationInvites, type InviteCandidate } from '@/lib/campus-graduation-invites'

import { enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import { isVerifiedStudent } from '@/lib/student-record-ownership'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers })
const PAGE = 24
const BATCH = 100

async function candidates(): Promise<InviteCandidate[]> {
  const certs = await db.certificate.findMany({
    where: { legacy: true, type: 'PROGRAM_COMPLETION', valid: true, revokedAt: null, userId: { not: null } },
    select: {
      id: true, holderName: true, program: true, serial: true, enrollmentId: true, admissionId: true,
      user: { select: { id: true, name: true, email: true, emailVerifiedAt: true, role: true, status: true } },
      enrollment: { select: { userId: true, programId: true, status: true, certificateNo: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true, program: { select: studyPeriodFields } } },
      admission: { select: { userId: true, programId: true } },
      ceremony: { select: { userId: true, completedAt: true } },
    },
    orderBy: { issuedAt: 'desc' },
  })
  // A failed marker read must not restart delivery as if nobody was contacted.
  const rows = await db.setting.findMany({
    where: { OR: [{ key: { startsWith: inviteMarkerPrefix } }, { key: { startsWith: inviteDeliveryPrefix } }] },
    select: { key: true, value: true },
  })
  const markers = new Map(rows.map((m) => [m.key, m.value]))
  const historical = new Map<string, string>()
  for (const c of certs) {
    const at = markers.get(inviteMarkerPrefix + c.id)
    if (at && c.user?.email) historical.set(inviteAddress(c.user.email), at)
  }
  return certs.flatMap((c) => {
    const user = c.user
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return []
    if (c.admissionId && c.admission?.userId !== user.id) return []
    if (c.enrollmentId && !c.enrollment) return []
    const enrollment = c.enrollment
    const historicalEnrollment = enrollment?.status === 'COMPLETED' && !enrollment.certificateNo
    if (enrollment && (enrollment.userId !== user.id ||
        (!historicalEnrollment && (enrollmentArchiveMode(enrollment) !== 'GRADUATED' || enrollment.certificateNo !== c.serial)) ||
        (c.admission?.programId && c.admission.programId !== enrollment.programId))) return []
    if (c.ceremony && c.ceremony.userId !== user.id) return []
    const email = inviteAddress(user.email)
    const current = markers.get(inviteDeliveryKey(email))
    return [{
      certificateId: c.id, name: c.holderName || user.name, program: c.program, email,
      received: !!c.ceremony?.completedAt,
      sentAt: (current === pendingInvitation ? null : current) || historical.get(email) || null,
      deliveryUncertain: current === pendingInvitation,
    }]
  })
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
    const counts = { total: all.length, unsent: 0, sent: 0, received: 0, review: 0 }
    for (const c of all) counts[inviteStatus(c)]++
    return reply({
      counts, sendableRecipients: new Set(all.filter((c) => inviteStatus(c) === 'unsent').map((c) => c.email)).size, total: filtered.length, page, pages: Math.max(1, Math.ceil(filtered.length / PAGE)),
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
    const eligible = all.filter((c) => inviteStatus(c) === 'unsent')
    const addresses = new Set<string>()
    const targets = body?.all === true
      ? eligible.filter((c) => {
          if (addresses.has(c.email)) return false
          addresses.add(c.email)
          return true
        }).slice(0, BATCH)
      : eligible.filter((c) => c.certificateId === body?.certificateId)
    if (!targets.length) return reply({ error: 'لا دعوة قابلة للإرسال لهذا الاختيار.' }, 400)
    const base = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://www.aactacademy.com').replace(/\/$/, '')
    const url = base + '/campus/graduation'
    const result = await sendGraduationInvites(targets, {
      claim: async (key) => (await db.setting.createMany({
        data: [{ key, value: pendingInvitation }], skipDuplicates: true,
      })).count === 1,
      send: (c) => sendCampusGraduationInviteEmail({ to: c.email, event: 'CAMPUS_GRADUATION_INVITE', ...graduationInviteEmail(c.name, c.program, url) }),
      mark: async (key, sentAt) => {
        const saved = await db.setting.updateMany({ where: { key, value: pendingInvitation }, data: { value: sentAt } })
        if (saved.count !== 1) throw new Error('GRADUATION_INVITE_CLAIM_MISSING')
      },
      release: async (key) => {
        await db.setting.deleteMany({ where: { key, value: pendingInvitation } })
      },
    })
    return reply(result)
  } catch { return reply({ error: 'تعذّر إرسال الدعوة. حدّث القائمة قبل التكرار.' }, 503) }
}
