import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusEnrollmentIdWhere} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isStudyAdmission } from '@/lib/admission-stats'
import { graduationResearchRequirement, readEnrollmentSnapshot } from '@/lib/rules-snapshot'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'
import { researchEnrollmentLinkConflict } from '@/lib/thesis-enrollment-link'
import { campusDefenseFact, type CampusDefenseFact } from '@/lib/campus-defense-fact'
import { campusDefenseDecisionFact, type CampusDefenseDecisionFact } from '@/lib/campus-defense-decision-fact'

export { campusDefenseFact, campusDefenseDecisionFact }
export type { CampusDefenseFact, CampusDefenseDecisionFact }

const LIMIT = 5
const thesisStages = [
  'PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION', 'FINAL_NEEDS_REVISION',
  'SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED',
] as const
type Stage = typeof thesisStages[number]
// The official defence appointment and its session state only. The
// scheduling transaction writes ThesisSubmission.defenseDate and then
// creates the session with scheduledAt copied from it; cancelling or
// postponing clears defenseDate, and completing writes defenseDate back
// from the session. So a SCHEDULED/COMPLETED session whose scheduledAt
// differs from defenseDate, or a CANCELLED/POSTPONED session beside a
// published defenseDate, has no governing source here: UNKNOWN, no date
// chosen. A legacy session with admissionId null is likewise UNKNOWN:
// the official current-session rule requires a non-null admissionId equal
// to the thesis admission, so a single bound submission alone does not
// prove that session is the student's current one. A SCHEDULED session
// whose time has passed is PAST_SCHEDULED, a scheduling record only: it
// proves neither that the session took place nor entry permission.
// The decision read adds only passed and the latest session's decision
// phase/kind to that same bound read: no reason, instructions or score
// is ever selected, and the snapshot verifier below repeats the whole
// read, so a changed decision changes the snapshot. The latest-session
// choice itself stays unfiltered, so a foreign latest session is never
// skipped in favour of an older attempt; instead the decision rows are
// filtered by the session relation matching this admission, so a foreign
// or legacy-null session's phase/kind is never read and then excluded.
const defenseSelect = (admissionId: string) => ({
  status: true, passed: true, defenseDate: true,
  defenseSessions: { orderBy: { attempt: 'desc' as const }, take: 1,
    select: { state: true, scheduledAt: true, admissionId: true,
      outcomeDecisions: { where: { session: { admissionId } },
        select: { phase: true, kind: true } } } },
} as const)
type ThesisFact =
  | { programTitle: string; state: 'NOT_REQUIRED' | 'UNVERIFIED_RULES' | 'AMBIGUOUS_REGISTRATION' | 'AMBIGUOUS_SUBMISSION' | 'NO_BOUND_SUBMISSION' | 'UNKNOWN_STAGE' }
  | { programTitle: string; state: 'RECORDED'; stage: Stage; defense: CampusDefenseFact; decision: CampusDefenseDecisionFact }
  // CERTIFIED is read from the official record itself, never inferred
  // from a thesis stage: AdmissionApplication.status CERTIFIED is only
  // written with an issued certificate, and Enrollment.status CERTIFIED
  // is the graduated archive state. They are distinct records, so the
  // source is named; a bound submission stage may accompany it.
  | { programTitle: string; state: 'CERTIFIED'; certifiedSource: 'admission' | 'enrollment' | 'both'; stage?: Stage }
export type CampusThesisRead =
  | { status: 'ok'; scope: 'account' | 'program'; research: ThesisFact[]; truncated: boolean }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

/** Read the bound graduation-research stage only. No adoption of legacy
 * submissions, no title, file, comments, grade, or permission to submit/join.
 * SCHEDULED is a saved stage, not confirmation of a current appointment.
 */
export async function readCampusThesisFacts(programId?: string,boundScope?:CampusBoundScope): Promise<CampusThesisRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope?.kind==='programme'&&(!boundScope.enrollmentIds.length||!boundScope.admissionIds.length))return {status:'not_accessible'}
    const registrations = await db.enrollment.findMany({
      where: { userId: user.id,...campusEnrollmentIdWhere(boundScope), status: { in: ['ACTIVE', 'COMPLETED', 'CERTIFIED'] }, ...(programId ? { programId } : {}) },
      select: { id: true, programId: true, status: true, admissionId: true, program: { select: { titleAr: true, slug: true, category: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
    })
    const research = await Promise.all(registrations.slice(0, LIMIT).map(async (enrollment): Promise<ThesisFact | null> => {
      if (!isStudyAdmission({ programRef: enrollment.program })) return null
      const programTitle = enrollment.program.titleAr
      const candidates = await db.admissionApplication.findMany({
        where: { userId: user.id, programId: enrollment.programId, status: { not: 'REJECTED' } },
        select: { id: true }, take: 2,
      })
      const enrollmentCertified = enrollment.status === 'CERTIFIED'
      if (!candidates.length)
        return enrollmentCertified ? { programTitle, state: 'CERTIFIED', certifiedSource: 'enrollment' } : null
      if (candidates.length > 1 || boundScope&&!boundScope.admissionIds.includes(candidates[0].id))
        return enrollmentCertified ? { programTitle, state: 'CERTIFIED', certifiedSource: 'enrollment' }
          : { programTitle, state: 'AMBIGUOUS_REGISTRATION' }
      // A non-null Enrollment.admissionId is the official identity (as in
      // the research service): on conflict no submission or session is read.
      if (researchEnrollmentLinkConflict(enrollment, candidates[0].id))
        return enrollmentCertified ? { programTitle, state: 'CERTIFIED', certifiedSource: 'enrollment' }
          : { programTitle, state: 'AMBIGUOUS_REGISTRATION' }
      const admission = await db.admissionApplication.findFirst({
        where: { ...studentAdmissionOwnershipWhere(user), id: candidates[0].id, programId: enrollment.programId, status: { not: 'REJECTED' } },
        select: { id: true, status: true },
      })
      if (!admission)
        return enrollmentCertified ? { programTitle, state: 'CERTIFIED', certifiedSource: 'enrollment' } : null
      if (enrollmentCertified || admission.status === 'CERTIFIED') {
        const certifiedSource = enrollmentCertified && admission.status === 'CERTIFIED' ? 'both'
          : enrollmentCertified ? 'enrollment' : 'admission'
        const bound = await db.thesisSubmission.findMany({
          where: { userId: user.id, admissionId: admission.id },
          select: { status: true }, take: 2,
        })
        const stage = bound.length === 1 ? thesisStages.find(value => value === bound[0].status) : undefined
        return { programTitle, state: 'CERTIFIED', certifiedSource, ...(stage ? { stage } : {}) }
      }

      const required = graduationResearchRequirement(await readEnrollmentSnapshot(db, enrollment.id))
      if (required === null) return { programTitle, state: 'UNVERIFIED_RULES' }
      if (!required) return { programTitle, state: 'NOT_REQUIRED' }

      const owner = { userId: user.id, admissionId: admission.id }
      // First establish uniqueness without reading any session metadata.
      const submissions = await db.thesisSubmission.findMany({
        where: owner, select: { id: true, status: true }, take: 2,
      })
      if (!submissions.length) return { programTitle, state: 'NO_BOUND_SUBMISSION' }
      if (submissions.length > 1) return { programTitle, state: 'AMBIGUOUS_SUBMISSION' }
      const candidate = submissions[0]
      if (!thesisStages.some(value => value === candidate.status)) return { programTitle, state: 'UNKNOWN_STAGE' }
      // Use the exact bound submission and owner, never a session from a
      // duplicate or neighbouring registration. The existing snapshot
      // verifier repeats this read before returning any answer.
      const current = await db.thesisSubmission.findFirst({
        where: { ...owner, id: candidate.id }, select: defenseSelect(admission.id),
      })
      if (!current) return { programTitle, state: 'NO_BOUND_SUBMISSION' }
      const stage = thesisStages.find(value => value === current.status)
      const session = current.defenseSessions[0] ?? null
      let decision = campusDefenseDecisionFact(current, session, admission.id)
      // The official decision writer updates the submission and the bound
      // admission in the same transaction. A pending decision is THESIS
      // on the admission; a final result is RESULT_APPROVED on both.
      // Do not advertise a pass (or its absence) from contradictory rows.
      const pendingDecision = ['CONDITIONAL_PASS', 'REVISION_REQUIRED', 'REDEFENSE_REQUIRED'].includes(decision.state)
      if ((current.status === 'RESULT_APPROVED') !== (admission.status === 'RESULT_APPROVED') ||
          (pendingDecision && admission.status !== 'THESIS')) decision = { state: 'UNKNOWN' }
      return stage ? { programTitle, state: 'RECORDED', stage,
        defense: campusDefenseFact(session, current.defenseDate, admission.id),
        decision }
        : { programTitle, state: 'UNKNOWN_STAGE' }
    }))
    const scoped = research.filter((row): row is ThesisFact => row !== null)
    // A historical CERTIFIED admission with no linked enrollment is still
    // the student's official record; it is not a study enrollment and is
    // never presented as one. Ownership and any bound admission ids are
    // mandatory, and programmes already represented above are not repeated.
    const represented = new Set(registrations.map(row => row.programId))
    const certifiedAdmissions = await db.admissionApplication.findMany({
      where: { ...studentAdmissionOwnershipWhere(user), status: 'CERTIFIED',
        ...(programId ? { programId } : {}),
        AND: [{ programId: { notIn: [...represented] } }],
        ...(boundScope ? { id: { in: [...boundScope.admissionIds] } } : {}) },
      select: { id: true, programId: true, program: true,
        programRef: { select: { titleAr: true, slug: true, category: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
    })
    const historical: ThesisFact[] = []
    const seenProgrammes = new Set<string>()
    for (const app of certifiedAdmissions) {
      if (!app.programId || represented.has(app.programId) || seenProgrammes.has(app.programId)) continue
      if (!isStudyAdmission(app)) continue
      seenProgrammes.add(app.programId)
      historical.push({ programTitle: app.programRef?.titleAr ?? app.program,
        state: 'CERTIFIED', certifiedSource: 'admission' })
    }
    const room = Math.max(0, LIMIT - scoped.length)
    const combined = [...scoped, ...historical.slice(0, room)]
    if (programId && !combined.length) return { status: 'not_accessible' }
    return { status: 'ok', scope: programId ? 'program' : 'account', research: combined,
      truncated: registrations.length > LIMIT || certifiedAdmissions.length > LIMIT || historical.length > room }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function verifyCampusThesisFacts(
  snapshot: string,
  programId?: string,
  boundScope?: CampusBoundScope,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusThesisFacts(programId, boundScope)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  return JSON.stringify(fresh.research) === snapshot ? 'ok' : 'changed'
}
