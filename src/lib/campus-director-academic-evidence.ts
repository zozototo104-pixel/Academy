import type { Prisma } from '@prisma/client'
import { getCurrentCohortContentScope } from './cohort-curriculum-scope'
import { db } from './db'
import { windowContextFor } from './semester-lifecycle'
import { isVerifiedStudent } from './student-record-ownership'

/**
 * Integration contract for the director owner. Call server-side after authorizing
 * the session/visit. ownerId and scope come from that authorized record, never
 * from a browser or the reviewer. A lookup is not permission to start a visit.
 *
 * SupervisorContentTab -> supervisor/unit-proposals -> SupervisorUnitProposal.
 * admin/supervisor-proposals resolves that exact id once. An approved proposal
 * does not publish a unit. No successor FK exists, even for the same unit.
 * DashboardView -> program-exam/appeal -> ExamAttempt / ProgramExamAttempt.
 * SupervisorGradeReviewTab -> supervisor/appeals -> supervisor-grade-review.
 * Both outcomes write REVIEWED. Never infer a refusal from a score or response.
 * exceptional-reviews -> ExceptionalReview -> admin/exceptional-reviews.
 * DECIDED records a note, not a regrade. ComprehensiveExamAttempt and
 * SupervisorAssessmentAttempt record grading, not a separate appeal decision.
 * No independent supervisor objection to a student's grade was found.
 */
export type AcademicSource = 'UNIT_PROPOSAL' | 'UNIT' | 'SEMESTER' | 'EXCEPTIONAL'
  | 'COMPREHENSIVE' | 'HUMAN_ASSESSMENT' | 'SUPERVISOR_GRADE_OBJECTION'

export type AcademicCase = {
  ownerId: string
  programId: string
  source: AcademicSource
  caseId: string
  cohortId?: string | null
  enrollmentId?: string
  semester?: number
  unitId?: string
  caseDecidedAt?: Date
}

type Reader = Pick<Prisma.TransactionClient, 'user' | 'unit' | 'enrollment' | 'supervisorUnitProposal'
  | 'examAttempt' | 'programExamAttempt' | 'exceptionalReview'>
type State = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVIEWED' | 'OPEN' | 'DECIDED'
type Rejection = { caseType: 'UNIT_PROPOSAL_REJECTED'; caseId: string; programId: string; caseDecidedAt: Date }
export type AcademicEvidence = {
  source: AcademicSource
  state: State
  rejection: Rejection | null
  execution: null
}

export const unsupportedAcademicSources = [
  'COMPREHENSIVE', 'HUMAN_ASSESSMENT', 'SUPERVISOR_GRADE_OBJECTION',
] as const

function result(source: AcademicSource, state: State, rejection: Rejection | null = null): AcademicEvidence {
  return { source, state, rejection, execution: null }
}

async function supervisorOwner(reader: Reader, id: string, programId: string) {
  const { canAccessProgram } = await import('./supervisor-scope')
  const owner = await reader.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, status: true } })
  return owner?.status === 'ACTIVE' && owner.role === 'SUPERVISOR' && await canAccessProgram(owner, programId)
}

const proposalFields = {
  id: true, supervisorId: true, programId: true, unitId: true, kind: true, status: true,
  resolvedAt: true, resolvedById: true, createdAt: true,
} as const
type Proposal = Prisma.SupervisorUnitProposalGetPayload<{ select: typeof proposalFields }>

async function proposalEvidence(reader: Reader, row: Proposal, now: Date, expected?: Date) {
  if (!['ADD', 'EDIT', 'REMOVE', 'NOTE'].includes(row.kind)) return null
  // Program access alone cannot prove access to a cohort-specific curriculum.
  if (row.unitId !== null && (!row.unitId || !await reader.unit.findFirst({
    where: { id: row.unitId, programId: row.programId, cohortCurriculumVersionId: null }, select: { id: true },
  }))) return null
  if (row.status === 'PENDING') {
    return !expected && !row.resolvedAt && !row.resolvedById ? result('UNIT_PROPOSAL', 'PENDING') : null
  }
  if (!row.resolvedAt || !row.resolvedById || !(row.createdAt <= row.resolvedAt && row.resolvedAt <= now)) return null
  if (row.resolvedById === row.supervisorId || !await reader.user.findFirst({
    where: { id: row.resolvedById, role: 'ADMIN' }, select: { id: true },
  })) return null
  if (expected && (row.status !== 'REJECTED' || expected.getTime() !== row.resolvedAt.getTime())) return null
  if (row.status === 'APPROVED') return result('UNIT_PROPOSAL', 'APPROVED')
  if (row.status !== 'REJECTED') return null
  return result('UNIT_PROPOSAL', 'REJECTED', {
    caseType: 'UNIT_PROPOSAL_REJECTED', caseId: row.id, programId: row.programId, caseDecidedAt: row.resolvedAt,
  })
}

/** Discovery only. Recheck the selected id and original timestamp before use. */
export async function readRejectedUnitProposals(ownerId: string, programId: string, reader: Reader = db, now = new Date()) {
  if (!ownerId || !programId || !await supervisorOwner(reader, ownerId, programId)) return []
  const rows = await reader.supervisorUnitProposal.findMany({
    where: { supervisorId: ownerId, programId, status: 'REJECTED', resolvedAt: { lte: now }, resolvedById: { not: null } },
    select: proposalFields, orderBy: [{ resolvedAt: 'desc' }, { id: 'desc' }], take: 25,
  })
  const evidence = await Promise.all(rows.map(row => proposalEvidence(reader, row, now)))
  return evidence.flatMap(item => item?.rejection ? [item.rejection] : [])
}

/** null = no authorized, attributable evidence. Storage errors propagate.
 * No source here supports execution. Do not pass an AcademicEvidence object
 * as a successful directorEvidence proof. Only rejection is a candidate case.
 */
export async function readDirectorAcademicEvidence(item: AcademicCase, reader: Reader = db, now = new Date()): Promise<AcademicEvidence | null> {
  const { ownerId, programId, caseId, source, semester, unitId, enrollmentId } = item
  if (!ownerId || !programId || !caseId || !Number.isFinite(now.getTime())) return null
  if (source === 'UNIT_PROPOSAL') {
    if (item.caseDecidedAt !== undefined && !(item.caseDecidedAt instanceof Date)) return null
    if (item.cohortId != null || enrollmentId !== undefined || semester !== undefined) return null
    if (!await supervisorOwner(reader, ownerId, programId)) return null
    const row = await reader.supervisorUnitProposal.findFirst({
      where: { id: caseId, supervisorId: ownerId, programId }, select: proposalFields,
    })
    if (!row || (unitId !== undefined && row.unitId !== unitId)) return null
    return proposalEvidence(reader, row, now, item.caseDecidedAt)
  }
  if (item.caseDecidedAt !== undefined || !['UNIT', 'SEMESTER', 'EXCEPTIONAL'].includes(source)) return null
  if (source !== 'UNIT' && (unitId !== undefined || item.cohortId != null)) return null
  const owner = await reader.user.findUnique({
    where: { id: ownerId }, select: { id: true, role: true, status: true, email: true, emailVerifiedAt: true },
  })
  if (owner?.status !== 'ACTIVE' || !isVerifiedStudent(owner)) return null
  const ctx = await windowContextFor(reader, ownerId, programId)
  if (!ctx || (enrollmentId !== undefined && ctx.enrollment.id !== enrollmentId)) return null
  const base = { id: caseId, userId: ownerId }
  if (source === 'EXCEPTIONAL') {
    const row = await reader.exceptionalReview.findFirst({
      where: { ...base, programId, enrollmentId: ctx.enrollment.id, semester },
      select: { status: true, decidedAt: true, decidedById: true, createdAt: true },
    })
    if (row?.status === 'OPEN' && !row.decidedAt && !row.decidedById) return result(source, 'OPEN')
    return row?.status === 'DECIDED' && row.decidedById && row.decidedAt && row.createdAt <= row.decidedAt && row.decidedAt <= now
      ? result(source, 'DECIDED') : null
  }
  const attempt = { ...base, status: 'GRADED' }
  const select = { appealStatus: true } as const
  let row
  if (source === 'UNIT') {
    const scope = await getCurrentCohortContentScope(reader, ownerId, programId, now)
    if (item.cohortId != null && (!item.cohortId || !scope.versionId)) return null
    const unit = item.cohortId != null
      ? { cohortCurriculumVersionId: scope.versionId, cohortCurriculumVersion: { cohortId: item.cohortId } }
      : scope.unit
    row = await reader.examAttempt.findFirst({
      where: { ...attempt, exam: { unit: { programId, semester, id: unitId, ...unit } } }, select,
    })
  } else {
    row = await reader.programExamAttempt.findFirst({ where: { ...attempt, exam: { programId, semester } }, select })
  }
  return row?.appealStatus === 'PENDING' || row?.appealStatus === 'REVIEWED' ? result(source, row.appealStatus) : null
}
