import type {CampusBoundScope} from '@/lib/campus-read-binding'
import {campusStudentScopeAllows,campusEnrollmentIdWhere} from '@/lib/campus-record-scope'
import { getCurrentUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { STUDY_READ_ENROLLMENT_STATUSES } from '@/lib/enrollment-status'
import { studentAssignments } from '@/lib/student-assignments'
import { isVerifiedStudent } from '@/lib/student-record-ownership'
import { projectAssignments, type AssignmentProjection, type CampusAssignmentParameters } from './campus-assignment-projection'

const LIMIT = 20
type SubmissionStatus = 'NO_SUBMISSION' | 'SUBMITTED' | 'GRADED' | 'NEEDS_REVISION' | 'UNKNOWN'
type AssignmentFact = Readonly<{
  programTitle: string
  title: string | null
  semester: number
  opensAt: string | null
  dueAt: string | null
  submissionStatus: SubmissionStatus
}>
export type CampusAssignmentRead =
  | { status: 'ok'; scope: 'account' | 'program'; assignments: AssignmentFact[]; truncated: boolean; projection?: AssignmentProjection }
  | { status: 'not_accessible' }
  | { status: 'unavailable' }

function submissionStatus(submission: { status: string } | null): SubmissionStatus {
  if (!submission) return 'NO_SUBMISSION'
  switch (submission.status) {
    case 'SUBMITTED': return 'SUBMITTED'
    case 'GRADED': return 'GRADED'
    case 'NEEDS_REVISION': return 'NEEDS_REVISION'
    default: return 'UNKNOWN'
  }
}

/** Reuse the student portal's curriculum/window rules without loading
 * submitted text, grades, feedback or attachments. A deadline or previous
 * submission does not by itself mean a student can submit or resubmit.
 */
export async function readCampusAssignmentFacts(programId?: string,boundScope?:CampusBoundScope,parameters?:CampusAssignmentParameters,referenceAt?:string): Promise<CampusAssignmentRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId)) return { status: 'not_accessible' }
  try {
    const user = await getCurrentUser()
    if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) return { status: 'not_accessible' }
    if(!campusStudentScopeAllows(boundScope,user,programId))return {status:'not_accessible'}
    if(boundScope?.kind==='programme'&&!boundScope.enrollmentIds.length)return {status:'not_accessible'}
    if (programId) {
      const enrollment = await db.enrollment.findFirst({
        where: { userId: user.id, programId,...campusEnrollmentIdWhere(boundScope), status: { in: [...STUDY_READ_ENROLLMENT_STATUSES] } },
        select: { id: true },
      })
      if (!enrollment) return { status: 'not_accessible' }
    }
    const rows = await studentAssignments(user, programId, { submissionStatusOnly: true,...(boundScope?{enrollmentIds:boundScope.enrollmentIds}:{}) })
    const facts = (parameters && parameters.focus !== 'list' ? rows : rows.slice(0, LIMIT)).map(row => ({
      programTitle: row.programTitle,
      title: row.promptVisible ? row.title : null,
      semester: row.semester,
      opensAt: row.promptVisible ? row.opensAt?.toISOString() ?? null : null,
      dueAt: row.promptVisible ? row.dueAt?.toISOString() ?? null : null,
      submissionStatus: submissionStatus(row.submission),
    }))
    const capturedAt = referenceAt ?? new Date().toISOString()
    const projection = parameters && parameters.focus !== 'list'
      ? projectAssignments(facts, parameters, capturedAt, LIMIT) : undefined
    if (parameters && parameters.focus !== 'list' && !projection) return {status:'unavailable'}
    return {
      status: 'ok', scope: programId ? 'program' : 'account', truncated: rows.length > LIMIT,
      assignments: facts.slice(0, LIMIT),
      ...(projection ? {projection}:{}),
    }
  } catch {
    return { status: 'unavailable' }
  }
}

export async function verifyCampusAssignmentFacts(
  snapshot: string,
  programId?: string,
  boundScope?: CampusBoundScope,
  parameters?: CampusAssignmentParameters,
  referenceAt?: string,
): Promise<'ok' | 'denied' | 'changed' | 'unavailable'> {
  const fresh = await readCampusAssignmentFacts(programId, boundScope,parameters,referenceAt)
  if (fresh.status === 'not_accessible') return 'denied'
  if (fresh.status !== 'ok') return 'unavailable'
  const current = fresh.projection ? JSON.stringify({scope:fresh.scope,truncated:fresh.truncated,assignments:fresh.assignments,projection:fresh.projection}) : JSON.stringify(fresh.assignments)
  return current === snapshot ? 'ok' : 'changed'
}
