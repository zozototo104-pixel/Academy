import type {CampusBoundScope} from '@/lib/campus-read-binding'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { graduationInvitation } from '@/lib/campus-graduation'
import { enrollmentArchiveMode, studyPeriodFields } from '@/lib/enrollment-status'
import { campusBoundActorMatches } from '@/lib/campus-read-binding'
import { campusStudentScopeAllows } from '@/lib/campus-record-scope'
import { isVerifiedStudent } from '@/lib/student-record-ownership'

// Read-only projection of the official graduation ceremony (GET
// /api/campus/graduation). It repeats that read's ownership, archive and
// eligibility conditions instead of relaxing them, and derives the
// appointment from the same official function. It never enters, renews or
// receives a ceremony: no POST path, no certificate issuance, no ticket.
// The fact carries no certificate id, serial, holder name or link, so a
// reply can state the appointment without exposing a handle.
//
// A dialogue read is always bound: the caller must pass the verified scope
// snapshot. A missing certificate snapshot is an honest failure, never an
// automatic widening to the whole account.

const LIMIT = 8
/** The official page shows "your celebration is available now" for legacy
 * awards and for a certificate issued more than 25 hours ago. */
const AVAILABLE_AFTER_MS = 25 * 3_600_000

export type GraduationCeremonyState = 'SCHEDULED' | 'AVAILABLE_NOW' | 'RECEIVED'
export type GraduationCeremonyFact = Readonly<{
  program: string
  state: GraduationCeremonyState
  /** Official appointment text or the availability sentence. Never invented. */
  appointment: string
}>

export type CampusGraduationCeremonyRead =
  | { status: 'ok'; ceremonies: GraduationCeremonyFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

export async function readCampusGraduationCeremonyFacts(
  boundScope: CampusBoundScope,
  programId?: string,
): Promise<CampusGraduationCeremonyRead> {
  if (!boundScope || boundScope.kind === 'public') return { status: 'not_accessible' }
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if (!campusStudentScopeAllows(boundScope, user, programId)) return { status: 'not_accessible' }
    if (boundScope.certificateIds === undefined) return { status: 'unavailable' }

    const rows = await db.certificate.findMany({
      where: {
        id: { in: [...boundScope.certificateIds] },
        type: 'PROGRAM_COMPLETION', valid: true, revokedAt: null,
        OR: [
          { userId: user.id },
          { userId: null, enrollment: { is: { userId: user.id, status: 'COMPLETED' } } },
          { userId: null, admission: { is: { userId: user.id } } },
        ],
      },
      select: {
        id: true, issuedAt: true, program: true, userId: true, type: true, legacy: true,
        serial: true, enrollmentId: true, admissionId: true,
        ceremony: { select: { completedAt: true, userId: true } },
        admission: { select: { userId: true, programId: true } },
        enrollment: { select: { certificateNo: true, programId: true, userId: true, status: true,
          createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true,
          program: { select: studyPeriodFields } } },
      },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
      take: LIMIT + 1,
    })

    // A session that changed while the certificate rows were in flight is
    // not the session that asked; refuse instead of phrasing a stale read.
    const fresh = await getCurrentUser()
    if (!fresh || !campusBoundActorMatches(boundScope, fresh)) return { status: 'not_accessible' }
    const now = Date.now()
    const ceremonies: GraduationCeremonyFact[] = []
    for (const cert of rows.slice(0, LIMIT)) {
      // The query already intersects the snapshot; re-check it here so a
      // wider row set can never leak a certificate outside the bound scope.
      if (!boundScope.certificateIds.includes(cert.id)) continue
      // Same ownership rules as the official page: never match by name,
      // program title or email, and reject conflicting ownership outright.
      if (cert.userId !== user.id && (cert.userId !== null ||
          (cert.admission?.userId !== user.id && cert.enrollment?.userId !== user.id))) continue
      if (cert.admissionId && cert.admission?.userId !== user.id) continue
      if (cert.enrollmentId && !cert.enrollment) continue
      const enrollment = cert.enrollment ?? (cert.legacy ? null : await db.enrollment.findFirst({
        where: { userId: user.id, status: { in: ['COMPLETED', 'CERTIFIED'] }, certificateNo: cert.serial },
        select: { certificateNo: true, programId: true, userId: true, status: true,
          createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true,
          program: { select: studyPeriodFields } },
      }))
      if (!enrollment && !cert.legacy) continue
      // A completed enrolment must be archived as graduated and carry this
      // certificate's serial. Only a legacy award without a recorded number
      // is exempt, exactly as the official page allows.
      const historical = Boolean(cert.legacy && enrollment?.status === 'COMPLETED' && !enrollment.certificateNo)
      if (enrollment && (enrollment.userId !== user.id ||
          (!historical && (enrollmentArchiveMode(enrollment) !== 'GRADUATED' || enrollment.certificateNo !== cert.serial)) ||
          (cert.admission?.programId && cert.admission.programId !== enrollment.programId))) continue
      if (programId && cert.admission?.programId !== programId && enrollment?.programId !== programId) continue
      if (cert.ceremony && cert.ceremony.userId !== user.id) continue
      if (!(await evaluateCertificateRecordEligibility(cert as Parameters<typeof evaluateCertificateRecordEligibility>[0])).ok) continue

      if (cert.ceremony?.completedAt) {
        ceremonies.push({ program: cert.program, state: 'RECEIVED',
          appointment: 'سبق أن أكملت حفل تخرّجك واستلمت شهادتك.' })
        continue
      }
      const previous = cert.legacy || now - cert.issuedAt.getTime() > AVAILABLE_AFTER_MS
      ceremonies.push(previous
        ? { program: cert.program, state: 'AVAILABLE_NOW', appointment: 'احتفالك متاح الآن' }
        : { program: cert.program, state: 'SCHEDULED', appointment: graduationInvitation(cert).appointment })
    }
    return { status: 'ok', ceremonies, truncated: rows.length > LIMIT }
  } catch {
    return { status: 'unavailable' }
  }
}

/** Official guard pattern: re-read and compare the same projection before
 * any phrasing. 'changed' means the reply must not be phrased from the
 * earlier fact. */
export async function verifyCampusGraduationCeremonyFacts(
  snapshot: string,
  boundScope: CampusBoundScope,
  programId?: string,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusGraduationCeremonyFacts(boundScope, programId)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  // The caller only accepts a complete initial result. An identical
  // visible prefix cannot rule out another eligible ceremony beyond LIMIT.
  if (fresh.truncated) return 'changed'
  return JSON.stringify(fresh.ceremonies) === snapshot ? 'ok' : 'changed'
}
