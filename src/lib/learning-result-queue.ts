import { enrollmentAcademicStart } from './program-duration'
import { Prisma } from '@prisma/client'
import { overviewPlanScope } from './learning-overview-policy'
import { activatedCohortResultScope, currentResultRecommendation, resultAuditPayload, resultKey, RESULT_ENTITY, RESULT_DECISION, RESULT_RECOMMENDATION } from './flexible-semester-recommendation'
import { readEnrollmentSnapshot } from './rules-snapshot'
import { SEMESTER_APPROVAL_ACTIVE, collectSemesterApprovalBlockers, evaluateContextualFinality, storedSemesterApproval } from './semester-approval'
import { calculateSemesterAverages } from './semester-grade'
import { summarizeSemesterDecision } from './semester-decision'

type Cursor = { at: string; id: string }
type Row = { id: string; at: Date; enrollmentId: string; key: string; memberId: string; cohortTitle: string }
export type ResultQueue = { admin: boolean; items: { id: string; at: string; name: string; cohort: string; semester: number; result?: { average: number; components: { key: string; label: string; score: number | null; exempt: boolean }[] } }[]; next: Cursor | null }

export async function readResultQueue(tx: Prisma.TransactionClient, actor: { id: string; role: string }, programId: string, cohortId: string | null, before: Cursor | null, reviewId: string | null): Promise<ResultQueue | null> {
  const where = overviewPlanScope(actor, programId)
  if (!where || (reviewId && actor.role !== 'ADMIN')) return null
  const plan = await tx.programLearningPlan.findFirst({ where: { ...where, ...(cohortId ? { cohorts: { some: { id: cohortId } } } : {}) }, select: { supervisorId: true } })
  if (!plan) return null
  const admin = actor.role === 'ADMIN', items: ResultQueue['items'] = []
  const size = 5
  // Look only at the newest recommendation per enrollment/semester, then page
  // candidates BEFORE the expensive version checks. Cursors permit empty pages.
  const rows = await tx.$queryRaw<Row[]>(Prisma.sql`
    SELECT a.id, a."createdAt" AS at, a."entityId" AS key, e.id AS "enrollmentId", m.id AS "memberId", c.title AS "cohortTitle"
    FROM "AuditLog" a JOIN "Enrollment" e ON e.id=regexp_replace(a."entityId", ':[^:]*$', '')
    JOIN "LearningCohortMember" m ON m."enrollmentId"=e.id AND m."releasedAt" IS NULL
    JOIN "LearningCohort" c ON c.id=m."cohortId" AND c."programId"=e."programId"
    WHERE a.entity=${RESULT_ENTITY} AND a.action=${RESULT_RECOMMENDATION} AND a."actorId"=${plan.supervisorId}
      ${reviewId ? Prisma.sql`AND a.id=${reviewId}` : Prisma.empty}
      AND a."entityId" ~ ':(1[0-2]|[1-9])$' AND e."programId"=${programId} AND e.status='ACTIVE' AND e."certificateNo" IS NULL
      AND c."activatedAt" IS NOT NULL AND c.status<>'CANCELLED' ${cohortId ? Prisma.sql`AND c.id=${cohortId}` : Prisma.empty}
      AND NOT EXISTS (SELECT 1 FROM "Certificate" k WHERE k."enrollmentId"=e.id AND k.type='PROGRAM_COMPLETION')
      AND NOT EXISTS (SELECT 1 FROM "AuditLog" n WHERE n.entity=a.entity AND n."entityId"=a."entityId" AND n.action=a.action AND (n."createdAt",n.id)>(a."createdAt",a.id))
      ${before ? Prisma.sql`AND (a."createdAt",a.id)<(${before.at}::timestamptz AT TIME ZONE 'UTC',${before.id})` : Prisma.empty}
    ORDER BY a."createdAt" DESC, a.id DESC LIMIT ${size + 1}`)
  for (const row of rows.slice(0, size)) {
    const semester = Number(row.key.slice(row.key.lastIndexOf(':') + 1))
    const e = await tx.enrollment.findUnique({ where: { id: row.enrollmentId }, select: { id: true, userId: true, programId: true, createdAt: true, academicStartedAt: true, extensionDays: true,
      user: { select: { name: true } }, program: { select: { semestersCount: true, category: true, maxStudyDays: true } } } })
    if (!SEMESTER_APPROVAL_ACTIVE || !e || (e.program.semestersCount != null && semester > e.program.semestersCount)) continue
    const scope = await activatedCohortResultScope(tx, e)
    if (!scope?.membershipId || scope.membershipId !== row.memberId || scope.supervisorId !== plan.supervisorId) continue
    // A historical enrollment without frozen rules is not a candidate for this
    // read-only list. Don't let merely opening it backfill or change anything.
    if (!await readEnrollmentSnapshot(tx, e.id)) continue
    const input = { userId: e.userId, programId, semester }
    const [averages, blockers, prior] = await Promise.all([calculateSemesterAverages({ ...input, client: tx }), collectSemesterApprovalBlockers(tx, input), storedSemesterApproval(tx, e.id, semester)])
    const entry = averages.semesters.find(s => s.semester === semester)
    if (!entry || entry.average == null || blockers.length) continue
    const current = await currentResultRecommendation(tx, e, scope, entry)
    if (current?.id !== row.id) continue
    if (prior) {
      const stamp = await tx.auditLog.findFirst({ where: { entity: RESULT_ENTITY, entityId: resultKey(e.id, semester), action: RESULT_DECISION },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { details: true } })
      const recorded = resultAuditPayload(stamp?.details ?? null)
      // Do not reopen an unversioned historical decision or re-list a decided version.
      if (!recorded || recorded.approvalId !== prior.id || recorded.decidedAt !== prior.decidedAt?.toISOString() || recorded.version === current.version) continue
    } else {
      const decision = await summarizeSemesterDecision(tx, { ...input, enrollmentId: e.id, enrollmentCreatedAt: enrollmentAcademicStart(e), extensionDays: e.extensionDays, program: e.program })
      if (!decision.closure.allowed) continue
    }
    if (!entry.gradesComplete && !(await evaluateContextualFinality(tx, { ...input, entry })).final) continue
    items.push({ id: current.id, at: row.at.toISOString(), cohort: row.cohortTitle, name: e.user.name, semester, ...(admin && reviewId ? { result: { average: entry.average, components: entry.components.map(({ key, label, score, exempt })=>({ key, label, score, exempt })) } } : {}) })
  }
  const last = rows[size-1]
  return { admin, items, next: rows.length > size ? { at: last.at.toISOString(), id: last.id } : null }
}
