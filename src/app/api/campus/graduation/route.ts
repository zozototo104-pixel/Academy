import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { graduationInvitation } from '@/lib/campus-graduation'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const reply = (data: unknown, status = 200) => NextResponse.json(data, { headers, status })
async function read(request: NextRequest, receive: boolean) {
  try {
    const id = request.nextUrl.searchParams.get('id')
    if ((id !== null && !/^[\w-]{1,128}$/.test(id)) ||
        (receive && (!id || request.headers.get('sec-fetch-site') !== 'same-origin'))) return reply({}, 400)
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return reply({}, 401)
    const limited = await campusRateLimitResponse(request, 'context', headers, user.id)
    if (limited) return limited
    const rows = await db.certificate.findMany({
      where: { ...(id ? { id } : {}), userId: user.id, type: 'PROGRAM_COMPLETION',
        valid: true, revokedAt: null, legacy: false, enrollment: { is: { userId: user.id, status: 'COMPLETED' } } },
      select: { id: true, issuedAt: true, holderName: true, program: true, userId: true, type: true,
        serial: true, enrollmentId: true, admissionId: true, grade: true, legacy: true,
        admission: { select: { userId: true, programId: true } },
        enrollment: { select: { certificateNo: true, programId: true } } },
      orderBy: { issuedAt: 'desc' }, take: id ? 1 : 25,
    })
    const events: { appointment: string; href: string; program: string; name?: string }[] = []
    for (const cert of rows) {
      if (cert.enrollment?.certificateNo !== cert.serial) continue
      if (cert.admissionId && (cert.admission?.userId !== user.id ||
          (cert.admission.programId && cert.admission.programId !== cert.enrollment.programId))) continue
      if (!(await evaluateCertificateRecordEligibility(cert)).ok) continue
      const { appointment, href } = graduationInvitation(cert)
      events.push({ appointment, href, program: cert.program, ...(id ? { name: cert.holderName } : {}) })
    }
    return id && !events.length ? reply({}, 404) : reply({ events })
  } catch {
    return reply({}, 503)
  }
}
export function GET(request: NextRequest) { return read(request, false) }
// Receipt is ceremonial. Re-authorize without ever issuing a second certificate.
export function POST(request: NextRequest) { return read(request, true) }
