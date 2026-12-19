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
      orderBy: [{ supervisorAt: 'desc' }, { createdAt: 'desc' }],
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
