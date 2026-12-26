import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows} from '@/lib/campus-record-scope'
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
  // A legacy admission may omit a programme while the original owned
  // enrollment records it exactly. A different non-null programme is
  // still disallowed, and the final OR requires an exact original link.
  const admission = { is: { userId, ...(programId ? { OR:[{programId},{programId:null}] } : {}) } }
  const exactAdmission = {is:{userId,...(programId?{programId}:{})}}
  const enrollment = { is: { userId, ...(programId ? { programId } : {}) } }
  return {
    valid: true, revokedAt: null,
    AND: [
      { OR: [{ userId: null }, { userId }] },
      { OR: [{ admissionId: null }, { admission }] },
      { OR: [{ enrollmentId: null }, { enrollment }] },
      ...(programId ? [{ OR: [{ admission:exactAdmission }, { enrollment }] }] : []),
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
export async function readCampusCertificateFacts(
  programId?: string,
  boundScope?: CampusBoundScope,
  explicitSerials?: readonly string[],
): Promise<CampusCertificateRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    // Certificates have their own official ownership projection; an
    // admission email change must not erase a directly owned certificate.
    if(boundScope&&boundScope.certificateIds===undefined)return {status:'unavailable'}
    const serialSet = explicitSerials?.length
      ? new Set(explicitSerials.map(s => s.normalize('NFKC').trim().toUpperCase()))
      : null
    const where = {...ownCertificateWhere(user.id, programId),...(boundScope?{id:{in:[...boundScope.certificateIds!]}}:{})}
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
      if(boundScope&&!boundScope.certificateIds!.includes(record.id))continue
      if(serialSet && (!record.serial || !serialSet.has(record.serial.normalize('NFKC').trim().toUpperCase()))) continue
      const a = record.admission?.programId, e = record.enrollment?.programId
      if (a && e && a !== e || programId && a!==programId && e!==programId) continue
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

export async function verifyCampusCertificateFacts(
  snapshot: string,
  programId?: string,
  boundScope?: CampusBoundScope,
  explicitSerials?: readonly string[],
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusCertificateFacts(programId, boundScope, explicitSerials)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.certificates) === snapshot ? 'ok' : 'changed'
}
