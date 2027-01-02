import type {CampusBoundScope} from './campus-read-binding'

/** Opaque, server-only allowance for the identical internal re-reads one
 * campus question may need (initial read plus source-freshness guards).
 * Create one per talk request and pass that same object to each
 * campusTodayResponse(request, boundScope, allowance) call for today.tasks.
 * It is never accepted from, or serialized to, the client. The first
 * authorized read for an actor/scope still consumes the external context
 * limit; only the next two exact repeats skip that counter. Every repeat
 * still re-checks the session, bound scope, current records, and source. */
export type CampusTodayInternalReadAllowance=Readonly<object>
type CampusTodayAllowanceState={request:Request;expiresAt:number;reads:Map<string,number>;queue:Promise<void>}
const campusTodayAllowances=new WeakMap<object,CampusTodayAllowanceState>()
const CAMPUS_TODAY_INTERNAL_READS=3
export function createCampusTodayInternalReadAllowance(request:Request):CampusTodayInternalReadAllowance{
  const allowance=Object.freeze({})
  campusTodayAllowances.set(allowance,{request,expiresAt:Date.now()+60_000,reads:new Map(),queue:Promise.resolve()})
  return allowance
}
function campusTodayAllowanceKey(actorId:string,bound:CampusBoundScope){
  return JSON.stringify([actorId,bound.kind,bound.role,bound.programId??null,bound.actorEmailDigest??null,
    bound.enrollmentIds,bound.enrollmentPairs??null,bound.admissionIds,bound.certificateIds??null,
    bound.supervisorRosterDigest??null])
}
export async function campusTodayLimit<T>(request:Request,actorId:string,bound:CampusBoundScope|undefined,
  allowance:CampusTodayInternalReadAllowance|undefined,countExternal:()=>Promise<T|null>){
  if(!bound||!allowance)return countExternal()
  const state=campusTodayAllowances.get(allowance)
  if(!state||state.request!==request||Date.now()>=state.expiresAt)return countExternal()
  let release!:()=>void
  const previous=state.queue
  state.queue=new Promise<void>(resolve=>{release=resolve})
  await previous
  try{
    if(Date.now()>=state.expiresAt)return await countExternal()
    const key=campusTodayAllowanceKey(actorId,bound)
    const reads=state.reads.get(key)??0
    if(reads>0&&reads<CAMPUS_TODAY_INTERNAL_READS){
      state.reads.set(key,reads+1)
      return null
    }
    const limited=await countExternal()
    if(!limited)state.reads.set(key,reads+1)
    return limited
  }finally{release()}
}

