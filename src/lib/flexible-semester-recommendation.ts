import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { SemesterAverage } from '@/lib/semester-grade'

export const RESULT_ENTITY = 'FlexibleSemesterResult'
export const RESULT_RECOMMENDATION = 'RECOMMEND_FLEXIBLE_SEMESTER_RESULT'
export const RESULT_DECISION = 'APPROVE_FLEXIBLE_SEMESTER_RESULT_VERSION'
type Client = Prisma.TransactionClient
export type ResultEnrollment = { id: string; programId: string; userId: string }
export const resultKey = (enrollmentId: string, semester: number) => enrollmentId + ':' + semester

export async function activatedCohortResultScope(tx: Client, enrollment: ResultEnrollment) {
  // Older test adapters have no cohort delegate. Prisma clients always do.
  if (!tx.learningCohortMember?.findMany) return null
  const members = await tx.learningCohortMember.findMany({
    where: { enrollmentId: enrollment.id, cohort: { programId: enrollment.programId, activatedAt: { not: null } } },
    select: { id: true, releasedAt: true, cohort: { select: { status: true, plan: { select: {
      supervisorId: true, supervisor: { select: { status: true, role: true } },
    } } } } },
  })
  if (!members.length) return null
  const active = members.filter(m => !m.releasedAt && m.cohort.status !== 'CANCELLED')
  const member = active.length === 1 ? active[0] : null
  const assignment = member?.cohort.plan
  return {
    membershipId: member?.id ?? null,
    supervisorId: assignment?.supervisor.status === 'ACTIVE' && assignment.supervisor.role === 'SUPERVISOR'
      ? assignment.supervisorId : null,
  }
}

export function resultFingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function rawScoreEvidence(feedback: string | null) {
  try {
    const value = JSON.parse(feedback || '{}')?.rawScoreBeforeCourseworkCap
    return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
  } catch { return null }
}

export async function flexibleSemesterVersion(tx: Client, enrollment: ResultEnrollment, entry: SemesterAverage) {
  const { id, userId, programId } = enrollment
  const semester = entry.semester
  const orderBy = { id: 'asc' } as const
  const answers = { orderBy, select: { id: true, questionId: true, points: true, maxPoints: true } } as const
  const attempt = { id: true, examId: true, status: true, score: true, passed: true, appealStatus: true, answers } as const
  // Include the canonical computed components AND the underlying result/answer
  // facts; two opposite score changes can preserve both average and component.
  const [units, exams, assignments, approvals, mercy] = await Promise.all([
    tx.exam.findMany({ where: { unit: { programId, semester } }, orderBy, select: {
      id: true, status: true, passScore: true, _count: { select: { questions: true } },
      attempts: { where: { userId }, orderBy, select: attempt },
    } }),
    tx.programExam.findMany({ where: { programId, semester }, orderBy, select: {
      id: true, status: true, passScore: true, _count: { select: { questions: true } },
      attempts: { where: { userId }, orderBy, select: { ...attempt, finalScore: true, feedback: true } },
    } }),
    tx.programAssignment.findMany({ where: { programId, semester }, orderBy, select: {
      id: true, status: true, points: true, weight: true,
      submissions: { where: { userId }, orderBy, select: { id: true, status: true, score: true } },
    } }),
    tx.gradeApproval.findMany({ where: { userId, programId, semester }, orderBy, select: {
      id: true, targetType: true, attemptId: true, score: true, approvedById: true, approvedAt: true,
    } }),
    tx.mercyRequest.findUnique({ where: { enrollmentId_semester: { enrollmentId: id, semester } },
      select: { id: true, status: true, score: true, weightPercent: true, gradedAt: true } }),
  ])
  const examFacts = exams.map(({ attempts, ...exam }) => ({ ...exam,
    attempts: attempts.map(({ feedback, ...a }) => ({ ...a, raw: rawScoreEvidence(feedback) })),
  }))
  // The canonical approval transaction itself marks a graded mercy request
  // COMPLETED. That transition doesn't change the academic result.
  const mercyFacts = mercy && ['GRADED', 'COMPLETED'].includes(mercy.status)
    ? { id: mercy.id, score: mercy.score, weight: mercy.weightPercent, gradedAt: mercy.gradedAt }
    : null
  return resultFingerprint([1, id, semester, entry.average, entry.passed, entry.gradesComplete,
    entry.components.map(({ key, score, weight, complete, gradedComplete, exempt }) => ({ key, score, weight, complete, gradedComplete, exempt })),
    units, examFacts, assignments, approvals, mercyFacts])
}

export function resultAuditPayload(text: string | null) {
  try {
    const value = JSON.parse(text ?? '') as { version?: string; membershipId?: string; approvalId?: string; decidedAt?: string; note?: string }
    return value && typeof value.version === 'string' && /^[a-f0-9]{64}$/.test(value.version) ? value : null
  } catch { return null }
}

export function newestResultRecommendation(tx: Client, enrollmentId: string, semester: number) {
  return tx.auditLog.findFirst({
    where: { action: RESULT_RECOMMENDATION, entity: RESULT_ENTITY, entityId: resultKey(enrollmentId, semester) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, actorId: true, details: true, createdAt: true },
  })
}

export async function currentResultRecommendation(tx: Client, enrollment: ResultEnrollment, scope: NonNullable<Awaited<ReturnType<typeof activatedCohortResultScope>>>, entry: SemesterAverage) {
  if (!scope.supervisorId || !scope.membershipId) return null
  const recommendation = await newestResultRecommendation(tx, enrollment.id, entry.semester)
  if (!recommendation || recommendation.actorId !== scope.supervisorId) return null
  const payload = resultAuditPayload(recommendation.details)
  if (!payload || payload.membershipId !== scope.membershipId) return null
  const version = await flexibleSemesterVersion(tx, enrollment, entry)
  return version === payload.version ? { id: recommendation.id, version, recommendedAt: recommendation.createdAt, note: payload.note ?? null } : null
}
