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
  // The official serial is the verified owner's own record value, shown
  // only for an issued, currently available programme-completion (study)
  // certificate. Accreditation and any other certificate type expose no
  // serial here. It stays behind the masked fact token like the title
  // and date, so it never reaches the provider; a held or revoked
  // record exposes no serial either.
  serial: string | null
}>
// Only an explicit official graduation-request record states a pending
// certificate: PENDING is under administrative review and APPROVED with
// no issuance recorded on that request is approved, with issuance still
// conditional on re-checking. Completed study alone, or an empty
// certificate list, invents no pending state, and another certificate
// (or a revoked one this read cannot see) never erases the request.
type PendingCertificateFact = Readonly<{
  programTitle: string | null
  status: 'UNDER_REVIEW' | 'APPROVED_PENDING_ISSUANCE'
}>
export type CampusCertificateRead =
  | { status: 'ok'; scope: 'account' | 'program'; certificates: CertificateFact[]; pending: PendingCertificateFact[]; truncated: boolean }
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
        serial: available && record.type === 'PROGRAM_COMPLETION' ? record.serial : null,
      })
    }
    // A serial-specific question is about an issued certificate only.
    // The bound scope intersects by its verified enrollment ids, exactly
    // as certificates intersect by their bound ids.
    const pending: PendingCertificateFact[] = []
    let requestsTruncated = false
    if (!serialSet) {
      const rawRequests = await db.graduationRequest.findMany({
        where: {
          userId: user.id, status: { in: ['PENDING', 'APPROVED'] },
          ...(programId ? { programId } : {}),
          ...(boundScope ? { enrollmentId: { in: [...boundScope.enrollmentIds] } } : {}),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
        select: {
          enrollmentId: true, userId: true, programId: true, admissionId: true,
          status: true, certificateId: true, issuedAt: true,
        },
      })
      requestsTruncated = rawRequests.length > LIMIT
      // GraduationRequest links are plain strings with no foreign keys,
      // so a request states a fact only when its enrollment really is
      // this owner's, in the same programme, and any admission link
      // agrees. An issuance recorded on the request itself (a linked
      // certificate or an issuedAt) also ends the pending reading: the
      // certificate record, not this request, then speaks. APPROVED
      // with neither is only «no issuance recorded on this request»,
      // never proof no certificate was ever issued.
      const requests = rawRequests.slice(0, LIMIT).filter(request =>
        request.userId === user.id && !request.certificateId && !request.issuedAt)
      const enrollmentIds = [...new Set(requests.map(request => request.enrollmentId))]
        .filter(id => !boundScope || boundScope.enrollmentIds.includes(id))
      const enrollments = enrollmentIds.length ? await db.enrollment.findMany({
        where: { id: { in: enrollmentIds }, userId: user.id,
          ...(programId ? { programId } : {}) },
        select: { id: true, userId: true, programId: true, admissionId: true },
      }) : []
      const enrollmentById = new Map(enrollments.map(enrollment => [enrollment.id, enrollment]))
      // An admission link may sit on the request, on the enrollment, or
      // both; every linked admission is verified, including when the
      // request itself carries no admissionId.
      const admissionIds = [...new Set([
        ...requests.flatMap(request => request.admissionId ? [request.admissionId] : []),
        ...enrollments.flatMap(enrollment => enrollment.admissionId ? [enrollment.admissionId] : []),
      ])].filter(id => !boundScope || boundScope.admissionIds.includes(id))
      const admissions = admissionIds.length ? await db.admissionApplication.findMany({
        where: { id: { in: admissionIds },
          OR: [{ userId: user.id }, { userId: null }] },
        select: { id: true, userId: true, programId: true },
      }) : []
      const admissionById = new Map(admissions.map(admission => [admission.id, admission]))
      const open = requests.filter(request => {
        const enrollment = enrollmentById.get(request.enrollmentId)
        if (!enrollment || enrollment.userId !== user.id ||
            enrollment.programId !== request.programId) return false
        if (programId && request.programId !== programId) return false
        if (boundScope && !boundScope.enrollmentIds.includes(request.enrollmentId)) return false
        if (boundScope?.enrollmentPairs && !boundScope.enrollmentPairs.some(pair =>
          pair.enrollmentId === request.enrollmentId && pair.programId === request.programId)) return false
        if (request.admissionId && enrollment.admissionId &&
            enrollment.admissionId !== request.admissionId) return false
        const admissionId = request.admissionId ?? enrollment.admissionId
        if (!admissionId) return true
        if (boundScope && !boundScope.admissionIds.includes(admissionId)) return false
        const admission = admissionById.get(admissionId)
        if (!admission) return false
        if (admission.programId && admission.programId !== request.programId) return false
        // A matching enrollment link never overrides an admission that
        // explicitly belongs to another student. A null owner is
        // accepted only when the owned enrollment itself carries the
        // official link to that admission.
        return admission.userId === user.id ||
          (admission.userId === null && enrollment.admissionId === admissionId)
      })
      const titles = open.length ? await db.program.findMany({
        where: { id: { in: [...new Set(open.map(request => request.programId))] } },
        select: { id: true, titleAr: true },
      }) : []
      const titleById = new Map(titles.map(program => [program.id, program.titleAr]))
      for (const request of open) pending.push({
        programTitle: titleById.get(request.programId) ?? null,
        status: request.status === 'APPROVED' ? 'APPROVED_PENDING_ISSUANCE' : 'UNDER_REVIEW',
      })
    }
    return {
      status: 'ok', scope: programId ? 'program' : 'account',
      certificates, pending, truncated: records.length > LIMIT || requestsTruncated,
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
  return JSON.stringify({ certificates: fresh.certificates, pending: fresh.pending }) === snapshot ? 'ok' : 'changed'
}
