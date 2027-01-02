// Read-only bridge from the B3 Academy-local counters to B4 soft ranking.
// The B3 counter is a measurement of local admission accounting, never an
// upstream allowance, actual usage, balance, or price. Missing state is not
// zero use; an actual known counter is the only observation we may forward.
import { readQuotaCounterObservations, type QuotaLeaseClaim, type QuotaLeaseStore, type QuotaLeaseCounterObservation } from './ai-quota-lease'
import type { QuotaHeadroomObservation } from './ai-quota-headroom'

const LOCAL_OBSERVATION_TTL_MS=10_000
const ID=/^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
const validTime=(n:unknown): n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0

// observedAtMs is the start of the counter read, not its completion. It
// provides a conservative lower bound on the measurement's time, even if
// storage latency is high. A fixed UTC window cannot survive its own reset.
export function localQuotaHeadroomObservations(
  rows: readonly QuotaLeaseCounterObservation[], observedAtMs: number, decisionAtMs: number,
): QuotaHeadroomObservation[] {
  if(!validTime(observedAtMs)||observedAtMs===0||!validTime(decisionAtMs)||decisionAtMs<observedAtMs||
    !Number.isSafeInteger(observedAtMs+LOCAL_OBSERVATION_TTL_MS)||decisionAtMs>=observedAtMs+LOCAL_OBSERVATION_TTL_MS)return[]
  const observed=new Map<string,QuotaHeadroomObservation|null>()
  for(const row of rows){
    // An explicit cap can be lowered under existing reservations. A measured
    // count above the new limit is true saturation, not negative capacity.
    if(!row||typeof row.scopeId!=='string'||!ID.test(row.scopeId)||!Number.isSafeInteger(row.limit)||row.limit<=0||
      !validTime(row.used))continue
    let dimension:QuotaHeadroomObservation['dimension'],window:QuotaHeadroomObservation['window']
    let validUntilMs=observedAtMs+LOCAL_OBSERVATION_TTL_MS
    if(row.dimension==='CONCURRENCY'){
      if(row.windowStartMs!==undefined||row.windowEndMs!==undefined)continue
      dimension='concurrency';window='inflight'
    }else{
      const minute=row.dimension==='RPM'||row.dimension==='TPM'
      const day=row.dimension==='RPD'||row.dimension==='TPD'
      if(!minute&&!day)continue
      const width=minute?60_000:86_400_000
      const start=row.windowStartMs,end=row.windowEndMs
      if(!validTime(start)||!validTime(end)||start%width!==0||end-start!==width||
        observedAtMs<start||observedAtMs>=end||decisionAtMs>=end)continue
      dimension=row.dimension==='RPM'||row.dimension==='RPD'?'requests':'tokens'
      window=minute?'minute':'day'
      validUntilMs=Math.min(validUntilMs,end)
    }
    const value:QuotaHeadroomObservation={
      scopeId:row.scopeId,source:'atomic_lease',dimension,window,
      observedAtMs,validUntilMs,limit:row.limit,remaining:Math.max(0,row.limit-row.used),
    }
    const key=JSON.stringify([value.scopeId,value.dimension,value.window])
    if(observed.has(key)){
      const prior=observed.get(key)
      // Duplicate scope observations from multiple candidates/credentials
      // have one vote. Contradictory snapshots provide no safe ordering hint.
      if(prior&&(prior.limit!==value.limit||prior.remaining!==value.remaining||prior.validUntilMs!==validUntilMs))observed.set(key,null)
    }else observed.set(key,value)
  }
  return [...observed.values()].filter((value):value is QuotaHeadroomObservation=>value!==null)
}

/**
 * No claims (no declared cap), unavailable store, or expired snapshot are
 * all neutral. B3 reserve/dispatch is the authority and remains unchanged.
 * This call never creates a counter, reserves a slot, or changes readiness.
 */
export async function readLocalQuotaHeadroom(
  store: Pick<QuotaLeaseStore,'readCounters'>, claims: readonly QuotaLeaseClaim[], clock=Date.now,
): Promise<QuotaHeadroomObservation[]> {
  if(!claims.length)return[]
  const observedAtMs=clock()
  try{
    const rows=await readQuotaCounterObservations(store,claims,observedAtMs)
    return localQuotaHeadroomObservations(rows,observedAtMs,clock())
  }catch{return[]}
}
