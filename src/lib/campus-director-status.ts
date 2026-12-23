import {campusBoundActorMatches,type CampusBoundScope} from './campus-read-binding'
import { getCurrentUser } from './auth'
import { db } from './db'
import { directorPreviewEnabled } from './campus-director-eligibility'
import { directorMayOwnCase, readDirectorCases } from './campus-director-read'
import { directorRecommendationConfig } from './campus-director-recommendations'

export type CampusDirectorStatusKind = 'booking' | 'recommendation'
export type CampusDirectorStatusRead =
  | { status: 'ok'; kind: 'booking'; record: { state: string; startsAt: Date } | null }
  | { status: 'ok'; kind: 'recommendation'; record: { state: string } | null }
  | { status: 'not_accessible' | 'unavailable'; kind: CampusDirectorStatusKind }

/** The same owner-only records and availability gates as the two director
 * services. Select dates and states, never case text or third-party data. */
export async function readCampusDirectorStatus(
  kind: CampusDirectorStatusKind, programId?: string,bound?:CampusBoundScope,
): Promise<CampusDirectorStatusRead> {
  if (programId !== undefined && !/^[a-zA-Z0-9_-]{1,120}$/.test(programId))
    return { status: 'not_accessible', kind }
  try {
    const owner = await getCurrentUser()
    if (!owner || !directorMayOwnCase(owner)||bound&&(!campusBoundActorMatches(bound,owner)||bound.programId!==programId||bound.kind==='public')) return { status: 'not_accessible', kind }
    if (kind === 'recommendation') {
      if (!directorRecommendationConfig(process.env)) return { status: 'not_accessible', kind }
      const row = await db.campusDirectorRecommendation.findFirst({
        where: { ownerId: owner.id, ...(programId ? { programId } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { status: true, executionRef: true, executedAt: true, programId:true },
      })
      if(bound&&row){
        if(programId&&row.programId!==programId)return {status:'not_accessible',kind}
        if(owner.role==='SUPERVISOR'&&(!row.programId||!await import('./supervisor-scope').then(m=>m.canAccessProgram(owner,row.programId!))))
          return {status:'not_accessible',kind}
      }
      const state = row?.status === 'EXECUTED' && (!row.executionRef || !row.executedAt)
        ? 'EXECUTION_UNVERIFIED' : row?.status
      return { status: 'ok', kind, record: state ? { state } : null }
    }
    if (!directorPreviewEnabled({
      VERCEL_ENV: process.env.VERCEL_ENV,
      AACT_CAMPUS_DIRECTOR_QA: process.env.AACT_CAMPUS_DIRECTOR_QA,
    })) return { status: 'not_accessible', kind }
    const now = new Date()
    const row = await db.campusDirectorBooking.findFirst({
      where: { ownerId: owner.id, activeOwnerId: owner.id, endsAt: { gt: now },
        state: { in: ['BOOKED', 'IN_SESSION'] } },
      select: { startsAt: true, state: true, caseId: true, caseType: true, caseDecidedAt: true },
    })
    if (!row) return { status: 'ok', kind, record: null }
    // Booking has no programme column. Derive scope from the same current
    // owner case and decision revision as the official booking endpoint.
    const matches = (await readDirectorCases(owner,db,bound)).some(item =>
      item.caseId === row.caseId && item.type === row.caseType &&
      item.decidedAt === row.caseDecidedAt.toISOString() &&
      (!programId || item.programId === programId))
    return { status: 'ok', kind, record: matches ? { startsAt: row.startsAt, state: row.state } : null }
  } catch {
    return { status: 'unavailable', kind }
  }
}
