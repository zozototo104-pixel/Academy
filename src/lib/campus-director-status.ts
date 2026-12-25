import {campusBoundActorMatches,type CampusBoundScope} from './campus-read-binding'
import { getCurrentUser } from './auth'
import { db } from './db'
import { directorPreviewEnabled } from './campus-director-eligibility'
import { directorMayOwnCase, readDirectorCases, readDirectorCaseVersion } from './campus-director-read'
import { studentAdmissionOwnershipWhere } from './student-record-ownership'
import { directorRecommendationConfig } from './campus-director-recommendations'

export type CampusDirectorStatusKind = 'booking' | 'recommendation'
export type CampusDirectorStatusRead =
  | { status: 'ok'; kind: 'booking';
      record: { state: string; startsAt: Date; programId: string | null; programTitle?: string | null } | null;
      /** An active booking exists, but for a different case file than the
       * selected programme. Null record alone must not be phrased as
       * "no booking at all". */
      otherFileBooking?: boolean;
      /** An active booking is proven for this account holder, but its case
       * linkage to the selected scope could not be verified, so neither its
       * programme nor its time may be asserted here. Never phrase as
       * "no booking". */
      activeBookingUnlinked?: boolean }
  | { status: 'ok'; kind: 'recommendation';
      record: { state: string; programId: string | null; programTitle?: string | null;
        /** How many recommendation files exist in the read scope and across
         * how many programmes, so the latest one is never represented as
         * the only file when the owner has several. Capped read: when
         * truncated is true the counts are lower bounds. */
        totalInScope: number; distinctPrograms: number; truncated: boolean } | null }
  | { status: 'not_accessible' | 'unavailable'; kind: CampusDirectorStatusKind }

const RECOMMENDATION_READ_CAP = 50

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
    const stillOwner=async()=>{
      const fresh=await getCurrentUser()
      return !!fresh&&fresh.id===owner.id&&fresh.role===owner.role&&directorMayOwnCase(fresh)&&(!bound||campusBoundActorMatches(bound,fresh))
    }
    if (kind === 'recommendation') {
      if (!directorRecommendationConfig(process.env)) return { status: 'not_accessible', kind }
      const rows = await db.campusDirectorRecommendation.findMany({
        where: { ownerId: owner.id, ...(programId ? { programId } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id:true, programId:true },
        take: RECOMMENDATION_READ_CAP + 1,
      })
      const truncated = rows.length > RECOMMENDATION_READ_CAP
      const scoped = truncated ? rows.slice(0, RECOMMENDATION_READ_CAP) : rows
      const first = scoped[0]
      if(bound&&first){
        if(programId&&scoped.some(row=>row.programId!==programId))return {status:'not_accessible',kind}
        if(owner.role!=='SUPERVISOR'){
          // Verify every distinct programme counted, not only the latest:
          // each must be a programme this owner actually holds a record in.
          const pids=[...new Set(scoped.map(r=>r.programId).filter((pid):pid is string=>!!pid))]
          if(pids.length){
            const [enrollments,admissions]=await Promise.all([
              db.enrollment.findMany({where:{userId:owner.id,programId:{in:pids}},select:{programId:true},distinct:['programId']}),
              db.admissionApplication.findMany({where:{...studentAdmissionOwnershipWhere(owner),programId:{in:pids}},select:{programId:true},distinct:['programId']}),
            ])
            const held=new Set([...enrollments,...admissions].map(r=>r.programId))
            if(pids.some(pid=>!held.has(pid)))return {status:'not_accessible',kind}
          }
        }
        if(owner.role==='SUPERVISOR'){
          // Counts must not include files from programmes the supervisor
          // cannot access; verify every distinct programme counted.
          const {canAccessProgram}=await import('./supervisor-scope')
          for(const pid of new Set(scoped.map(r=>r.programId??null)))
            if(!pid||!await canAccessProgram(owner,pid))return {status:'not_accessible',kind}
        }
      }
      // Counts need only programme identifiers; proof/calendar fields are
      // read solely for the latest selected recommendation.
      const row=first?await db.campusDirectorRecommendation.findFirst({where:{id:first.id,ownerId:owner.id,programId:first.programId},select:{status:true,executionRef:true,executedAt:true,programId:true}}):null
      if(first&&!row)return {status:'unavailable',kind}
      const state = row?.status === 'EXECUTED' && (!row.executionRef || !row.executedAt)
        ? 'EXECUTION_UNVERIFIED' : row?.status
      if(!await stillOwner())return {status:'not_accessible',kind}
      return { status: 'ok', kind, record: row&&state ? {
        state,
        programId: row.programId ?? null,
        totalInScope: scoped.length,
        distinctPrograms: new Set(scoped.map(r => r.programId).filter(Boolean)).size,
        truncated,
      } : null }
    }
    if (!directorPreviewEnabled({
      VERCEL_ENV: process.env.VERCEL_ENV,
      AACT_CAMPUS_DIRECTOR_QA: process.env.AACT_CAMPUS_DIRECTOR_QA,
    })) return { status: 'not_accessible', kind }
    const now = new Date()
    const row = await db.campusDirectorBooking.findFirst({
      where: { ownerId: owner.id, activeOwnerId: owner.id, endsAt: { gt: now },
        state: { in: ['BOOKED', 'IN_SESSION'] } },
      select: { id:true,state: true, caseId: true, caseType: true, caseDecidedAt: true },
    })
    if(!await stillOwner())return {status:'not_accessible',kind}
    if (!row) return { status: 'ok', kind, record: null }
    const confirmedBooking=async(provenProgramId:string|null):Promise<CampusDirectorStatusRead>=>{
      const current=await db.campusDirectorBooking.findFirst({where:{id:row.id,ownerId:owner.id,activeOwnerId:owner.id,endsAt:{gt:new Date()},state:{in:['BOOKED','IN_SESSION']},caseId:row.caseId,caseType:row.caseType,caseDecidedAt:row.caseDecidedAt},select:{startsAt:true,state:true}})
      if(!await stillOwner())return {status:'not_accessible',kind}
      if(!current)return {status:'unavailable',kind}
      return {status:'ok',kind,record:{startsAt:current.startsAt,state:current.state,programId:provenProgramId}}
    }
    // Booking has no programme column. Derive scope from the same current
    // owner case and decision revision as the official booking endpoint.
    const cases = await readDirectorCases(owner,db,bound)
    if(!await stillOwner())return {status:'not_accessible',kind}
    const sameCase = cases.find(item =>
      item.caseId === row.caseId && item.type === row.caseType &&
      item.decidedAt === row.caseDecidedAt.toISOString())
    if (sameCase && programId && sameCase.programId !== programId)
      return { status: 'ok', kind, record: null, otherFileBooking: true }
    if (sameCase) return confirmedBooking(sameCase.programId??null)
    // The restricted reader cannot see a case outside the selected scope, so
    // absence here proves nothing about the booking. Verify only this exact
    // case version (id + type + decidedAt), owner-scoped, without reading
    // the account's other files or widening the bound scope.
    const version = await readDirectorCaseVersion(owner,row,db)
    if(!await stillOwner())return {status:'not_accessible',kind}
    if (version && programId && version.programId && version.programId !== programId)
      return { status: 'ok', kind, record: null, otherFileBooking: true }
    if (version && !bound && !programId) return confirmedBooking(version.programId)
    // The booking row itself proves an active booking for this holder; its
    // programme/time linkage to this scope is unproven, so assert neither.
    return { status: 'ok', kind, record: null, activeBookingUnlinked: true }
  } catch {
    return { status: 'unavailable', kind }
  }
}
