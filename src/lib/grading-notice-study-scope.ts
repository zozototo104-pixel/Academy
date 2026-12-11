import type { Prisma } from '@prisma/client'

/** The same study scope applies to overdue assignments, unit exams and program exams. */
export async function hasActiveGradingNoticeStudy(
  tx: Prisma.TransactionClient,
  input: { userId: string; programId: string; submittedAt: Date },
  now: Date,
): Promise<boolean> {
  // Preserve cohort scope, including work legitimately submitted before a same-program move.
  const memberships = await tx.$queryRaw<Array<{
    programId: string; membershipAt: Date; activatedAt: Date | null; cohortStatus: string; validAtSubmission: boolean;
  }>>`
    SELECT c."programId", m."createdAt" AS "membershipAt", c."activatedAt", c.status AS "cohortStatus",
      EXISTS (
        SELECT 1 FROM "LearningCohortMember" prior
        JOIN "LearningCohort" source ON source.id = prior."cohortId"
        WHERE prior."enrollmentId" = e.id AND source."programId" = e."programId"
          AND source."activatedAt" <= ${input.submittedAt}
          AND prior."createdAt" <= ${input.submittedAt}
          AND (prior."releasedAt" IS NULL OR prior."releasedAt" > ${input.submittedAt})
      ) AS "validAtSubmission"
    FROM "Enrollment" e
    JOIN "LearningCohortMember" m ON m."enrollmentId" = e.id
    JOIN "LearningCohort" c ON c.id = m."cohortId"
    WHERE e."userId" = ${input.userId} AND e."programId" = ${input.programId}
      AND e.status = 'ACTIVE' AND m."releasedAt" IS NULL
    ORDER BY m.id ASC LIMIT 2
    FOR SHARE OF e, m, c
  `
  if (memberships.length) {
    if (memberships.length !== 1) return false
    const member = memberships[0]
    return member.programId === input.programId
      && member.cohortStatus === 'SCHEDULE_APPROVED'
      && Boolean(member.activatedAt && member.activatedAt <= now)
      && member.membershipAt <= now
      && member.validAtSubmission
  }

  // An explicit direct-study activation does not create a cohort membership.
  // Do not infer direct study for old enrollments, released cohorts, or students waiting for launch.
  const direct = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT e.id FROM "Enrollment" e
    WHERE e."userId" = ${input.userId} AND e."programId" = ${input.programId}
      AND e.status = 'ACTIVE' AND e."studyMode" = 'AI_SELF_STUDY'
      AND e."createdAt" <= ${input.submittedAt}
      AND NOT EXISTS (
        SELECT 1 FROM "LearningCohortMember" prior WHERE prior."enrollmentId" = e.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM "LearningWaitingRegistration" waiting
        WHERE waiting."userId" = e."userId" AND waiting."programId" = e."programId"
          AND waiting."releasedAt" IS NULL
      )
    FOR SHARE OF e
  `
  return direct.length === 1
}
