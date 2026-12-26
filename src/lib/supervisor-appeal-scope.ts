import { db } from './db'

export async function supervisorAppealScope(actor: {id:string; role:string}) {
  if (actor.role !== 'ADMIN') {
    const candidates = await db.admissionApplication.findMany({
      where: { supervisorId: actor.id, userId: { not: null }, programId: { not: null } },
      select: { userId: true, programId: true },
    })
    if (!candidates.length) return null

    // Old admission rows must not grant access after a supervisor change.
    const userIds = [...new Set(candidates.map((a) => a.userId).filter((id): id is string => Boolean(id)))]
    const programIds = [...new Set(candidates.map((a) => a.programId).filter((id): id is string => Boolean(id)))]
    const assignments = await db.admissionApplication.findMany({
      where: { userId: { in: userIds }, programId: { in: programIds } },
      orderBy: [{ supervisorAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
      select: { userId: true, programId: true, supervisorId: true },
    })
    const latest = new Map<string, string | null>()
    for (const assignment of assignments) {
      if (!assignment.userId || !assignment.programId) continue
      const key = JSON.stringify([assignment.userId, assignment.programId])
      if (!latest.has(key)) latest.set(key, assignment.supervisorId)
    }
    const pairs = candidates.filter((a) => a.userId && a.programId && latest.get(JSON.stringify([a.userId, a.programId])) === actor.id)
    if (!pairs.length) return null
    return { OR: pairs.map((a) => ({ userId: a.userId!, programId: a.programId! })) }
  }

  return {}
}

// Authoritative assignment check at decision-save time. Locking every
// admission row for this student/programme inside the caller's transaction
// serialises the decision against a supervision transfer updating any of
// those rows: either the transfer commits first and this check sees the new
// supervisor (or AI-only null), or the decision commits first and the
// transfer waits. An older row naming this supervisor never suffices.
export async function lockLatestSupervisorAssignment(
  tx: { $queryRaw: <T>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T> },
  actor: { id: string; role: string },
  studentUserId: string,
  programId: string,
): Promise<boolean> {
  if (actor.role === 'ADMIN') return true
  if (actor.role !== 'SUPERVISOR' || !studentUserId || !programId) return false
  // PostgreSQL can return rows in their pre-wait ORDER BY sequence
  // after a concurrent UPDATE changes supervisorAt. Lock in stable ID
  // order first, then rank the post-lock row versions in an outer query.
  const rows = await tx.$queryRaw<Array<{ supervisorId: string | null }>>`
    WITH locked AS MATERIALIZED (
      SELECT "supervisorId", "supervisorAt", "createdAt", "id" FROM "AdmissionApplication"
      WHERE "userId" = ${studentUserId} AND "programId" = ${programId}
      ORDER BY "id"
      FOR UPDATE
    )
    SELECT "supervisorId" FROM locked
    ORDER BY "supervisorAt" DESC NULLS LAST, "createdAt" DESC, "id" DESC
    LIMIT 1`
  return rows[0]?.supervisorId === actor.id
}
