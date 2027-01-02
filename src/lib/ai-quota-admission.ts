import { activeQuotaGroups, quotaCredential, type QuotaGroup, type QuotaRegistry } from './ai-quota-identity'
import { createQuotaLeaseService, newQuotaLeaseId, quotaCounterKey, type QuotaLeaseClaim, type QuotaLeaseStore } from './ai-quota-lease'

export type QuotaTextInput = {system:string;history:readonly {role:string;text:string}[];maxOutputTokens?:number;json?:boolean}
// A conservative local budget estimate, NOT a provider usage measurement.
// UTF-8 bytes + protocol allowance + requested max output. No attachment
// accounting is attempted; caller restricts to bounded text CHAT.
export function localQuotaTokenReservation(input:QuotaTextInput):number {
  const max=Number(input.maxOutputTokens)
  const output=Number.isSafeInteger(max)&&max>0?max:input.json?4096:2048
  return Math.min(Number.MAX_SAFE_INTEGER, Buffer.byteLength(JSON.stringify({system:input.system,history:input.history}),'utf8')+256+output+64*input.history.length)
}
export function localQuotaClaims(groups:readonly QuotaGroup[],now:number,tokens:number):QuotaLeaseClaim[] {
  const claims:QuotaLeaseClaim[]=[]
  for(const group of groups) for(const [dimension,limit] of Object.entries(group.limits||{})) {
    const dim=dimension as QuotaLeaseClaim['dimension'];const amount=dim==='TPM'||dim==='TPD'?tokens:1
    if(dim==='CONCURRENCY')claims.push({scopeId:group.id,dimension:dim,limit,amount})
    else {
      const width=dim==='RPM'||dim==='TPM'?60_000:86_400_000
      const start=Math.floor(now/width)*width
      claims.push({scopeId:group.id,dimension:dim,limit,amount,windowStartMs:start,windowEndMs:start+width})
    }
  }
  return claims
}
export class LocalQuotaAdmissionDenied extends Error {
  constructor(readonly reason:'limit'|'state_unavailable'|'unconfirmed_dispatch',readonly retryAt:number,readonly group?:QuotaGroup,readonly cause?:unknown) {super(reason==='limit'?'AI_LOCAL_QUOTA_LIMIT':'AI_LOCAL_QUOTA_STATE_UNAVAILABLE')}
}
export type QuotaDispatch = <T>(operation: (observed:(status:number)=>void,beforeTransport:()=>void)=>Promise<T>, input:QuotaTextInput,deadlineMs?:number,consume?:()=>void)=>Promise<T>
export function createDeclaredQuotaDispatch(args:{registry:QuotaRegistry;provider:string;base:string;key:string;keyIndex:number;model:string;store:QuotaLeaseStore;clock?:()=>number;knownUnsent?:(error:unknown)=>boolean}):QuotaDispatch|undefined {
  const groups=activeQuotaGroups(args.registry,quotaCredential(args.provider,args.base,args.key,args.keyIndex),args.model).filter(g=>Object.keys(g.limits||{}).length)
  if(!groups.length)return undefined
  const clock=args.clock||Date.now, service=createQuotaLeaseService(args.store,clock)
  return async(operation,input,deadlineMs,consume)=>{
    const now=clock(),id=newQuotaLeaseId(now),claims=localQuotaClaims(groups,now,localQuotaTokenReservation(input))
    // The local reservation is valid at most 10 seconds and never across a
    // fixed UTC window or caller deadline. A failed ACK is not a send permit.
    const reserveUntil=Math.min(now+10_000,deadlineMs??Number.MAX_SAFE_INTEGER)
    if(reserveUntil<=now)throw new LocalQuotaAdmissionDenied('unconfirmed_dispatch',now+1000)
    try {
      const reserved=await service.reserve({id,claims,nowMs:now,reservedUntilMs:reserveUntil})
      if(reserved.status==='blocked') {
        const claim=claims.find(c=>quotaCounterKey(c.scopeId,c.dimension)===reserved.counterKey)
        throw new LocalQuotaAdmissionDenied('limit',claim?.windowEndMs??now+5000,groups.find(g=>g.id===claim?.scopeId))
      }
      if(reserved.status!=='reserved')throw new LocalQuotaAdmissionDenied('unconfirmed_dispatch',now+5000)
    } catch(error) {
      // Only an actual still-reserved row can be refunded. No transport has
      // happened and a lost acknowledgment is never replayed as a permit.
      if(!(error instanceof LocalQuotaAdmissionDenied&&error.reason==='limit'))await service.releaseReserved(id).catch(()=>false)
      throw error instanceof LocalQuotaAdmissionDenied?error:new LocalQuotaAdmissionDenied('state_unavailable',now+5000,undefined,error)
    }
    try { consume?.() } catch(error) { await service.releaseReserved(id).catch(()=>false);throw error }
    const markAt=clock(),unknownAfter=Math.min(markAt+300_000,Math.max(markAt+1000,(deadlineMs??markAt+300_000)+1000))
    try {
      if(deadlineMs!==undefined&&markAt>=deadlineMs || !(await service.markDispatched(id,markAt,unknownAfter)))throw new LocalQuotaAdmissionDenied('unconfirmed_dispatch',markAt+1000)
    } catch(error) {
      // Unknown marker state may already be 'dispatched'; releaseReserved
      // safely refuses it. No caller transport is started without true ACK.
      await service.releaseReserved(id).catch(()=>false)
      throw error instanceof LocalQuotaAdmissionDenied?error:new LocalQuotaAdmissionDenied('state_unavailable',markAt+5000,undefined,error)
    }
    let terminal:'completed'|'rejected'|'unknown'='unknown'
    const observe=(status:number)=>{if(status>=200&&status<300)terminal='completed';else if(status>=400&&status<500&&status!==408)terminal='rejected'}
    const dispatchUntil=Math.min(reserveUntil,...claims.map(c=>c.windowEndMs??reserveUntil))
    const beforeTransport=()=>{
      // The local quota is counted at actual transport invocation, not
      // at mark ACK or provider receipt. Recheck after async preflight.
      if(clock()>=dispatchUntil) {
        terminal='rejected';throw new LocalQuotaAdmissionDenied('unconfirmed_dispatch',clock()+1000)
      }
    }
    try {
      beforeTransport()
      const result=await operation(observe,beforeTransport)
      terminal='completed'
      return result
    } catch(error) {
      // Only the caller's proven pre-transport exceptions can release the
      // occupancy after the dispatch marker. Window usage stays conservative.
      if(args.knownUnsent?.(error))terminal='rejected'
      throw error
    } finally {
      // A settlement failure cannot turn a real provider response into a
      // retry; the maintenance path retains unknown dispatched reservations.
      await service.settle(id,terminal).catch(()=>false)
    }
  }
}
