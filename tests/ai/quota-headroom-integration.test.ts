import {describe, expect, test} from 'bun:test'
import {autoBatches, type AutoCandidate} from '../../src/lib/ai-auto-mode'
import {localQuotaHeadroomObservations,readLocalQuotaHeadroom} from '../../src/lib/ai-quota-headroom-adapter'
import {quotaCounterKey,type QuotaLeaseCounterObservation,type QuotaLeaseClaim} from '../../src/lib/ai-quota-lease'
import {quotaHeadroomPenalty,MAX_HEADROOM_PENALTY,type QuotaHeadroomObservation} from '../../src/lib/ai-quota-headroom'

const now=1_800_000_000_000+1000
const minuteStart=Math.floor(now/60_000)*60_000
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const rpm=(scopeId=id(1),used:number|null=99):QuotaLeaseCounterObservation=>({scopeId,dimension:'RPM',limit:100,used,windowStartMs:minuteStart,windowEndMs:minuteStart+60_000})
const claim=(o:QuotaLeaseCounterObservation):QuotaLeaseClaim=>({scopeId:o.scopeId,dimension:o.dimension,limit:o.limit,amount:1,...(o.windowStartMs!==undefined?{windowStartMs:o.windowStartMs,windowEndMs:o.windowEndMs}:{})})
const rawCounter=(o:QuotaLeaseCounterObservation)=>JSON.stringify({used:o.used,...(o.windowStartMs!==undefined?{windowStartMs:o.windowStartMs,windowEndMs:o.windowEndMs}:{})})
describe('B3 read-only local quota -> B4 trusted pressure',()=>{
  test('maps known local RPM/RPD/TPM/TPD and concurrency dimensions, not upstream',()=>{
    const dayStart=Math.floor(now/86400000)*86400000
    const sample:QuotaLeaseCounterObservation[]=[rpm(),{...rpm(id(2)),dimension:'TPM',used:80},
      {...rpm(id(3)),dimension:'RPD',windowStartMs:dayStart,windowEndMs:dayStart+86400000},
      {...rpm(id(4)),dimension:'TPD',windowStartMs:dayStart,windowEndMs:dayStart+86400000},
      {scopeId:id(5),dimension:'CONCURRENCY',limit:3,used:3}]
    const actual=localQuotaHeadroomObservations(sample,now,now+200)
    expect(actual.map(o=>[o.dimension,o.window,o.remaining])).toEqual([
      ['requests','minute',1],['tokens','minute',20],['requests','day',1],['tokens','day',1],['concurrency','inflight',0]])
    expect(actual.every(o=>o.source==='atomic_lease'&&o.observedAtMs===now&&o.validUntilMs===now+10000)).toBe(true)
    expect(quotaHeadroomPenalty([[id(5)]],actual,now+200)).toBe(MAX_HEADROOM_PENALTY)
  })
  test('expired, malformed, unknown, future and misaligned windows produce no observations',()=>{
    const invalid:QuotaLeaseCounterObservation[]=[
      rpm(id(1),null),rpm(id(2),-1),rpm(id(3),0.5),{...rpm(id(4)),limit:0},
      {...rpm(id(5)),windowStartMs:minuteStart-60000,windowEndMs:minuteStart},
      {...rpm(id(6)),windowStartMs:minuteStart+60000,windowEndMs:minuteStart+120000},
      {...rpm(id(7)),windowStartMs:minuteStart-1,windowEndMs:minuteStart+59999},
      {...rpm(id(8)),windowEndMs:minuteStart+60001},
      {...rpm('unverified-provider-name')},
      {...rpm(id(9)),dimension:'CONCURRENCY'},
      {...rpm(id(10)),dimension:'TPD'}]
    expect(localQuotaHeadroomObservations(invalid,now,now+200)).toEqual([])
    expect(localQuotaHeadroomObservations([rpm()],now,now-1)).toEqual([])
    expect(localQuotaHeadroomObservations([rpm()],now,now+10000)).toEqual([])
  })
  test('saturation of an actually measured counter after lower configured cap is zero remaining; expiry clamped to reset',()=>{
    const close=minuteStart+59000
    const out=localQuotaHeadroomObservations([{...rpm(),limit:10,used:15}],close,close+100)
    expect(out).toEqual([{scopeId:id(1),source:'atomic_lease',dimension:'requests',window:'minute',limit:10,remaining:0,observedAtMs:close,validUntilMs:minuteStart+60000}])
    expect(localQuotaHeadroomObservations([rpm()],close,minuteStart+60000)).toEqual([])
  })
  test('read adapter uses real B3 read once, does not treat missing/stale/malformed data as zero',async()=>{
    const a=rpm(id(1)),b=rpm(id(2)),c=rpm(id(3)),d=rpm(id(4))
    const k=(o:QuotaLeaseCounterObservation)=>quotaCounterKey(o.scopeId,o.dimension)
    let readCount=0
    const store={readCounters:async(keys:readonly string[])=>{
      readCount++
      expect(keys).toHaveLength(4)
      return {[k(a)]:rawCounter(a),[k(c)]:'malformed',[k(d)]:rawCounter({...d,windowStartMs:minuteStart-60000,windowEndMs:minuteStart})}
    }}
    let time=now
    const actual=await readLocalQuotaHeadroom(store,[claim(a),claim(a),claim(b),claim(c),claim(d)],()=>time++)
    expect(readCount).toBe(1)
    expect(actual).toEqual([{scopeId:a.scopeId,source:'atomic_lease',dimension:'requests',window:'minute',limit:100,remaining:1,observedAtMs:now,validUntilMs:now+10000}])
    expect(await readLocalQuotaHeadroom({readCounters:async()=>{throw Error('unavailable')}},[claim(a)],()=>now)).toEqual([])
  })
  test('delay crosses reset or local TTL -> neutral, never extend observation lifetime',async()=>{
    const a=rpm(),times=[now,now+10001]
    expect(await readLocalQuotaHeadroom({readCounters:async()=>({[quotaCounterKey(a.scopeId,a.dimension)]:rawCounter(a)})},[claim(a)],()=>times.shift()!)).toEqual([])
  })
})

const p=['OPENAI','GROQ','GEMINI'] as const
const routeIds:Record<string,string>={OPENAI:id(1),GROQ:id(2),GEMINI:id(3)}
const candidate=(provider:string, model:string, score:number,extra:Partial<AutoCandidate>={}):AutoCandidate=>({provider,model,score,costTier:'free',...extra})
const freshReady=()=>({state:'READY' as const,at:Date.now()-1000,until:Date.now()+60000,source:'task' as const})
const pressure=(provider='OPENAI',remaining=0):QuotaHeadroomObservation=>({scopeId:routeIds[provider],source:'atomic_lease',dimension:'requests',window:'minute',observedAtMs:now,validUntilMs:now+10000,limit:100,remaining})
const options=(observations:QuotaHeadroomObservation[]=[pressure()])=>({observations,nowMs:now,scopePaths:(c:AutoCandidate)=>[[routeIds[c.provider]]]})
const models=(rows:ReturnType<typeof autoBatches>)=>rows.flatMap(b=>b.models)
const picked=(rows:ReturnType<typeof autoBatches>)=>rows.flatMap(b=>b.models.map(model=>[b.provider,b.tier,model]))

describe('actual B1 Auto batches under local headroom',()=>{
  test('near-tie prefers capacity, rotates each of 41 reserve rounds across 123 models',()=>{
    const rows=p.flatMap((provider,i)=>Array.from({length:41},(_,j)=>candidate(provider,provider+'-'+j,.81-i*.01)))
    const before=models(autoBatches([...p],rows,'off',false,null,1))
    const after=autoBatches([...p],rows,'off',false,null,1,options())
    expect(before.slice(0,3)).toEqual(['OPENAI-0','GROQ-0','GEMINI-0'])
    expect(models(after).slice(0,3)).toEqual(['GROQ-0','GEMINI-0','OPENAI-0'])
    expect(models(after)).toHaveLength(123)
    expect(new Set(models(after))).toEqual(new Set(before))
    for(let i=0;i<41;i++) expect(models(after).slice(i*3,i*3+3)).toEqual(['GROQ-'+i,'GEMINI-'+i,'OPENAI-'+i])
    expect(after.every(b=>b.tier==='free')).toBe(true)
  })
  test('same tier only: unknown cannot overtake known-free through B4; mixed provider reserve ordering unchanged',()=>{
    const rows=[candidate('OPENAI','free-1',.81),candidate('OPENAI','unknown-1',.81,{costTier:'unknown'}),
      candidate('GROQ','free-2',.80),candidate('GROQ','free-3',.79),
      candidate('GEMINI','unknown-2',.80,{costTier:'unknown'})]
    const before=autoBatches([...p],rows,'off',false,null,1)
    const after=autoBatches([...p],rows,'off',false,null,1,options())
    expect(picked(after)).toEqual(picked(before))
    // Strong free-to-free pressure is not permission to promote unknown over free.
    const crossTier=[candidate('OPENAI','free',.81),candidate('GROQ','unknown',.8,{costTier:'unknown'})]
    expect(models(autoBatches([...p],crossTier,'off',false,null,1,options()))).toEqual(['free','unknown'])
  })
  test('excluded/cooled rows never admitted; paid OFF unchanged, paid last and critical-first unchanged',()=>{
    const rows=[candidate('OPENAI','free-a',.81),candidate('GROQ','free-b',.8),
      candidate('GEMINI','paid',.99,{costTier:'paid',readiness:freshReady()}),
      candidate('GEMINI','blocked',.99,{excludedReason:'CAPABILITY_MISSING:extraction'}),
      candidate('OPENAI','cooled',.99,{readiness:{...freshReady(),state:'QUOTA'}})]
    expect(models(autoBatches([...p],rows,'off',false,null,1,options()))).toEqual(['free-b','free-a'])
    const last=autoBatches([...p],rows,'last_resort',false,null,1,options())
    expect(models(last)).toEqual(['free-b','free-a','paid'])
    expect(last.at(-1)?.tier).toBe('paid')
    expect(autoBatches([...p],rows,'critical_first',true,null,1,options())).toEqual(autoBatches([...p],rows,'critical_first',true,null,1))
    expect(autoBatches([...p],rows,'critical_first',true,null,3,options())).toEqual(autoBatches([...p],rows,'critical_first',true,null,3))
  })
  test('sticky remains first and higher readiness class unchanged; disabled option is exact baseline',()=>{
    const rows=[candidate('OPENAI','pinned',.81,{readiness:freshReady(),availability:'worked'}),
      candidate('GROQ','same',.8,{readiness:freshReady(),availability:'worked'}),
      candidate('GEMINI','less',.99)]
    const sticky={provider:'OPENAI',model:'pinned',at:Date.now()-100}
    expect(models(autoBatches([...p],rows,'off',false,sticky,1,options()))).toEqual(['pinned','same','less'])
    const before=autoBatches([...p],rows,'off',false,null,1)
    expect(autoBatches([...p],rows,'off',false,null,1,options([]))).toEqual(before)
    expect(autoBatches([...p],rows,'off',false,null,3,options())).toEqual(autoBatches([...p],rows,'off',false,null,3))
  })
  test('fresh unknown credential usually neutral and no evidence no change; expired observations do not reorder',()=>{
    const rows=[candidate('OPENAI','a',.81),candidate('GROQ','b',.80)]
    const before=autoBatches([...p],rows,'off',false,null,1)
    expect(autoBatches([...p],rows,'off',false,null,1,{...options(),scopePaths:c=>c.provider==='OPENAI'?[[routeIds.OPENAI],[]]:[[routeIds.GROQ]]})).toEqual(before)
    expect(autoBatches([...p],rows,'off',false,null,1,{...options(),nowMs:now+10000})).toEqual(before)
  })
})
