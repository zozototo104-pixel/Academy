import type { Prisma } from '@prisma/client'

const approvedQaFormat = /^[a-z0-9-]+:br-[a-z0-9-]+:academy_flexible_qa$/

export function curriculumPublicationQaIdentity() {
  const identity = process.env.AACT_QA_DB_IDENTITY?.trim()
  return process.env.VERCEL_ENV === 'preview' && process.env.AACT_COHORT_CURRICULUM_PUBLICATION_QA === 'true'
    && identity && approvedQaFormat.test(identity) ? identity : null
}

export async function isMatchingCurriculumQaDatabase(tx: Prisma.TransactionClient, identity: string) {
  const [current] = await tx.$queryRaw<Array<{ database: string; projectId: string | null; branchId: string | null }>>`
    SELECT current_database() AS "database", current_setting('neon.project_id', true) AS "projectId",
      current_setting('neon.branch_id', true) AS "branchId"
  `
  return Boolean(current?.projectId && current.branchId
    && [current.projectId, current.branchId, current.database].join(':') === identity)
}
