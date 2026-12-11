import type { Prisma } from '@prisma/client'

// Match the individual assignment guard and make equal-time rows deterministic.
export const assignmentAdmissionOrder = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.AdmissionApplicationOrderByWithRelationInput[]

export async function currentAssignmentRosterPage(
  tx: Prisma.TransactionClient,
  input: { programId: string; supervisorId: string; cursor: string | null; offset: number; take: number },
) {
  const { programId, supervisorId, cursor, offset, take } = input
  const rows = await tx.$queryRaw<Array<{ id: string | null; total: number }>>`
    WITH scoped AS (
      SELECT e.id, e."createdAt" FROM "Enrollment" e
      JOIN LATERAL (
        SELECT a."supervisorId"
        FROM "AdmissionApplication" a
        WHERE a."userId" = e."userId" AND a."programId" = e."programId"
        ORDER BY a."createdAt" DESC, a.id DESC LIMIT 1
      ) current_admission ON current_admission."supervisorId" = ${supervisorId}
      WHERE e."programId" = ${programId} AND e.status IN ('ACTIVE', 'COMPLETED')
    )
    SELECT page.id, summary.total
    FROM (SELECT count(*)::integer AS total FROM scoped) summary
    LEFT JOIN LATERAL (
      SELECT s.id, s."createdAt" FROM scoped s
      WHERE ${cursor}::text IS NULL OR (s."createdAt", s.id) < (
        SELECT e."createdAt", e.id FROM "Enrollment" e WHERE e.id = ${cursor} AND e."programId" = ${programId}
      )
      ORDER BY s."createdAt" DESC, s.id DESC LIMIT ${take} OFFSET ${offset}
    ) page ON true
    ORDER BY page."createdAt" DESC, page.id DESC
  `
  return { total: rows[0]?.total ?? 0, ids: rows.flatMap(row => row.id ? [row.id] : []) }
}
