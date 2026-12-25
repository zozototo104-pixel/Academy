import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusEnrollmentIdWhere} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { isStudyAdmission } from '@/lib/admission-stats'
import { graduationResearchRequirement, readEnrollmentSnapshot } from '@/lib/rules-snapshot'
import { isVerifiedStudent, studentAdmissionOwnershipWhere } from '@/lib/student-record-ownership'

const LIMIT = 5
const thesisStages = [
  'PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION', 'FINAL_NEEDS_REVISION',
  'SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED',
] as const
type Stage = typeof thesisStages[number]
type ThesisFact =
  | { programTitle: string; state: 'NOT_REQUIRED' | 'UNVERIFIED_RULES' | 'AMBIGUOUS_REGISTRATION' | 'AMBIGUOUS_SUBMISSION' | 'NO_BOUND_SUBMISSION' | 'UNKNOWN_STAGE' }
  | { programTitle: string; state: 'RECORDED'; stage: Stage }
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
      where: { userId: user.id,...campusEnrollmentIdWhere(boundScope), status: { in: ['ACTIVE', 'COMPLETED'] }, ...(programId ? { programId } : {}) },
      select: { id: true, programId: true, program: { select: { titleAr: true, slug: true, category: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: LIMIT + 1,
    })
    const research = await Promise.all(registrations.slice(0, LIMIT).map(async (enrollment): Promise<ThesisFact | null> => {
      if (!isStudyAdmission({ programRef: enrollment.program })) return null
      const programTitle = enrollment.program.titleAr
      const candidates = await db.admissionApplication.findMany({
        where: { userId: user.id, programId: enrollment.programId, status: { not: 'REJECTED' } },
        select: { id: true }, take: 2,
      })
      if (!candidates.length) return null
      if (candidates.length > 1 || boundScope&&!boundScope.admissionIds.includes(candidates[0].id)) return { programTitle, state: 'AMBIGUOUS_REGISTRATION' }
      const admission = await db.admissionApplication.findFirst({
        where: { ...studentAdmissionOwnershipWhere(user), id: candidates[0].id, programId: enrollment.programId, status: { not: 'REJECTED' } },
        select: { id: true },
      })
      if (!admission) return null

      const required = graduationResearchRequirement(await readEnrollmentSnapshot(db, enrollment.id))
      if (required === null) return { programTitle, state: 'UNVERIFIED_RULES' }
      if (!required) return { programTitle, state: 'NOT_REQUIRED' }

      const submissions = await db.thesisSubmission.findMany({
        where: { userId: user.id, admissionId: admission.id },
        select: { status: true }, take: 2,
      })
      if (!submissions.length) return { programTitle, state: 'NO_BOUND_SUBMISSION' }
      if (submissions.length > 1) return { programTitle, state: 'AMBIGUOUS_SUBMISSION' }
      const stage = thesisStages.find(value => value === submissions[0].status)
      return stage ? { programTitle, state: 'RECORDED', stage } : { programTitle, state: 'UNKNOWN_STAGE' }
    }))
    const scoped = research.filter((row): row is ThesisFact => row !== null)
    if (programId && !scoped.length) return { status: 'not_accessible' }
    return { status: 'ok', scope: programId ? 'program' : 'account', research: scoped, truncated: registrations.length > LIMIT }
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
