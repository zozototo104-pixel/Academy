import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import { graduationInvitation } from '@/lib/campus-graduation'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const reply = (data: unknown, status = 200) => NextResponse.json(data, { headers, status })
const finished = () => reply({ error: 'سبق أن أكملت حفل التخرّج واستلمت شهادتك.' }, 410)
const busy = () => reply({ error: 'الحفل مفتوح في نافذة أخرى أو انتهت الجلسة. أغلق النافذة الأخرى وأعد المحاولة خلال دقيقة.' }, 409)
async function read(request: NextRequest, write: boolean) {
  try {
    const id = request.nextUrl.searchParams.get('id')
    const action = request.nextUrl.searchParams.get('action')
    const ticket = request.headers.get('x-campus-ticket') || ''
    if (write && (!action || !['enter','renew','leave','receive'].includes(action) || !/^[a-f0-9-]{36}$/.test(ticket))) return reply({}, 400)
    if ((id !== null && !/^[\w-]{1,128}$/.test(id)) ||
        (write && (!id || request.headers.get('sec-fetch-site') !== 'same-origin'))) return reply({}, 400)
    const user = await getCurrentUser()
    if (!user) return reply({}, 401)
    if (user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return reply({}, 403)
    const limited = await campusRateLimitResponse(request, 'context', headers, user.id)
    if (limited) return limited
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 60000)
    if (write && id && (action === 'leave' || action === 'renew')) {
      const result = await db.campusGraduation.updateMany({
        where: { certificateId: id, userId: user.id, completedAt: null, ticket, expiresAt: { gt: now } },
        data: action === 'leave' ? { ticket: null, expiresAt: now } : { expiresAt },
      })
      return result.count ? reply({ ok: true }) : busy()
    }
    const rows = await db.certificate.findMany({
      where: { ...(id ? { id } : {}), type: 'PROGRAM_COMPLETION', valid: true, revokedAt: null,
        OR: [{ userId: user.id },
          { userId: null, enrollment: { is: { userId: user.id, status: 'COMPLETED' } } },
          { userId: null, admission: { is: { userId: user.id } } }] },
      select: { id: true, issuedAt: true, holderName: true, program: true, userId: true, type: true,
        ceremony: { select: { completedAt: true, userId: true } },
        serial: true, enrollmentId: true, admissionId: true, grade: true, legacy: true,
        admission: { select: { userId: true, programId: true } },
        enrollment: { select: { certificateNo: true, programId: true, userId: true, status: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true, program: { select: studyPeriodFields } } } },
      orderBy: { issuedAt: 'desc' },
    })
    let pendingReview=false
    const events: { certificateId: string; programId?: string; started: boolean; completed: boolean; appointment: string; href: string; program: string; name?: string }[] = []
    for (const cert of rows) {
      // Historical imports may predate enrollment links. Never match by name,
      // program title or email. Reject conflicting ownership even for legacy awards.
      if (cert.userId !== user.id && (cert.userId !== null ||
          (cert.admission?.userId !== user.id && cert.enrollment?.userId !== user.id))) continue
      if (cert.admissionId && cert.admission?.userId !== user.id) continue
      if (cert.enrollmentId && !cert.enrollment) continue
      const enrollment = cert.enrollment ?? (cert.legacy ? null : await db.enrollment.findFirst({
        where: { userId: user.id, status: { in: ['COMPLETED','CERTIFIED'] }, certificateNo: cert.serial },
        select: { certificateNo: true, programId: true, userId: true, status: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true, program: { select: studyPeriodFields } },
      }))
      if (!enrollment && !cert.legacy) continue
      // Keep historical imports with no recorded number limited to the original
      // completed enrollment. A certified enrollment must match the issued serial.
      const historical = cert.legacy && enrollment?.status === 'COMPLETED' && !enrollment.certificateNo
      if (enrollment && (enrollment.userId !== user.id ||
          (!historical && (enrollmentArchiveMode(enrollment) !== 'GRADUATED' || enrollment.certificateNo !== cert.serial)) ||
          (cert.admission?.programId && cert.admission.programId !== enrollment.programId))) continue
      if (cert.ceremony && cert.ceremony.userId !== user.id) continue
      if (!(await evaluateCertificateRecordEligibility(cert)).ok) {pendingReview=true;continue}
      const photoOnly=!write && !!id && request.nextUrl.searchParams.get('photo')==='1'
      if(photoOnly && !cert.ceremony?.completedAt)return reply({},404)
      if (id && cert.ceremony?.completedAt && !photoOnly) return finished()
      if (write && id) {
        const key = { certificateId: id, userId: user.id }
        if (action === 'enter') {
          // A simultaneous first entry cannot create a second ceremony.
          await db.campusGraduation.createMany({ data: [{ ...key, ticket, expiresAt }], skipDuplicates: true })
          const claimed = await db.campusGraduation.updateMany({
            where: { ...key, completedAt: null, OR: [{ ticket }, { expiresAt: { lte: now } }] }, data: { ticket, expiresAt },
          })
          if (!claimed.count) return busy()
        } else {
          // Exactly one concurrent receipt can change the original row.
          const claimed = await db.campusGraduation.updateMany({
            where: { ...key, ticket, completedAt: null, expiresAt: { gt: new Date() },
              certificate: { is: { valid: true, revokedAt: null, type: 'PROGRAM_COMPLETION',
                userId: cert.userId, enrollmentId: cert.enrollmentId, admissionId: cert.admissionId } } },
            data: { completedAt: new Date(), ticket: null },
          })
          if (!claimed.count) return busy()
        }
      }
      const { appointment, href } = graduationInvitation(cert)
      const previous = cert.legacy || Date.now() - cert.issuedAt.getTime() > 25 * 3600000
      events.push({ certificateId: cert.id, programId: enrollment?.programId ?? cert.admission?.programId ?? undefined, started: write || !!cert.ceremony, completed: (write && action === 'receive') || !!cert.ceremony?.completedAt,
        appointment: previous ? 'احتفالك متاح الآن' : appointment, href, program: cert.program, ...(id ? { name: cert.holderName } : {}) })
    }
    return id && !events.length ? reply({}, 404) : reply({ events, pendingReview })
  } catch {
    return reply({}, 503)
  }
}
export function GET(request: NextRequest) { return read(request, false) }
// Receipt is ceremonial. Re-authorize without ever issuing a second certificate.
export function POST(request: NextRequest) { return read(request, true) }
