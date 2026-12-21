import type { Prisma } from '@prisma/client'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { isVerifiedStudent } from '@/lib/student-record-ownership'

const LIMIT = 10
type CertificateFact = Readonly<{
  programTitle: string
  type: string
  status: 'AVAILABLE' | 'NEEDS_REVIEW'
  issuedAt: string | null
}>
export type CampusCertificateRead =
  | { status: 'ok'; scope: 'account' | 'program'; certificates: CertificateFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

function ownCertificateWhere(userId: string, programId?: string): Prisma.CertificateWhereInput {
  const admission = { is: { userId, ...(programId ? { programId } : {}) } }
  const enrollment = { is: { userId, ...(programId ? { programId } : {}) } }
  return {
    valid: true, revokedAt: null,
    AND: [
      { OR: [{ userId: null }, { userId }] },
      { OR: [{ admissionId: null }, { admission }] },
      { OR: [{ enrollmentId: null }, { enrollment }] },
      ...(programId ? [{ OR: [{ admission }, { enrollment }] }] : []),
    ],
    OR: [
      { userId },
      { userId: null, enrollment: { is: { ...enrollment.is, status: 'COMPLETED' } } },
      { admission },
    ],
  }
}

/** Use the signed-in certificate list's ownership and eligibility rules.
 * A selected program needs an exact original program link. Don't infer it
 * from a certificate number, similar title, name, or typed email. Ceremony
 * access/receipt and document download are separate official actions.
 */
export async function readCampusCertificateFacts(programId?: string): Promise<CampusCertificateRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    const where = ownCertificateWhere(user.id, programId)
    const records = await db.certificate.findMany({
      where, orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
      select: {
        id: true, type: true, program: true, issuedAt: true, legacy: true,
        userId: true, admissionId: true, enrollmentId: true, serial: true,
        admission: { select: { programId: true } },
        enrollment: { select: { programId: true } },
        academicResearcherProfile: {
          select: { userId: true, status: true, expiresAt: true, revokedAt: true, deletedAt: true },
        },
      },
    })
    const now = new Date()
    const certificates: CertificateFact[] = []
    for (const record of records.slice(0, LIMIT)) {
      const a = record.admission?.programId, e = record.enrollment?.programId
      if (a && e && a !== e) continue
      const researcher = record.academicResearcherProfile
      if (researcher && researcher.userId !== user.id) continue
      // Unlike a scan of old PDFs, this can establish that an annual
      // accreditation is current only with an active, owner-bound profile.
      const available = record.type === 'ACADEMIC_RESEARCHER'
        ? !!researcher && researcher.status === 'ACTIVE' && !researcher.revokedAt
            && !researcher.deletedAt && researcher.expiresAt > now
        : (await evaluateCertificateRecordEligibility(record)).ok
      certificates.push({
        programTitle: record.program, type: record.type, status: available ? 'AVAILABLE' : 'NEEDS_REVIEW',
        issuedAt: available ? record.issuedAt.toISOString() : null,
      })
    }
    return {
      status: 'ok', scope: programId ? 'program' : 'account',
      certificates, truncated: records.length > LIMIT,
    }
  } catch {
    return { status: 'unavailable' }
  }
}
