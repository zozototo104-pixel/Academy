import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../../src/lib/text-ai.ts',import.meta.url),'utf8')
const retry = readFileSync(new URL('../../src/lib/ai-retry.ts',import.meta.url),'utf8')
function between(start:string,end:string) {
  const a=src.indexOf(start), b=src.indexOf(end,a+start.length)
  if(a<0||b<0) throw Error('source contract moved: '+start)
  return src.slice(a,b)
}
const transpiler = new Bun.Transpiler({loader:'ts'})
function compile(names:string[],code:string) {
  return Function(...names,transpiler.transformSync(code.replace(/\bexport function/g,'function')))
}
const helpers = compile([],retry+'\n'+between('function rateLimitMessageMentionsSpecificModel','function shouldEscalateModelRateLimit')+
  '\nreturn {explicitAccountAllowance:typeof explicitAccountAllowance==="function"?explicitAccountAllowance:undefined,classifyRateLimitScope,accountRateLimitStopMessage,rateLimitCooldownMinutes,providerHeaderCooldownMinutes,accountAllowanceCooldownMinutes:typeof accountAllowanceCooldownMinutes==="function"?accountAllowanceCooldownMinutes:undefined}')()
const msg='Rate limit exceeded. Max 5 requests per minute for this account. Retry in 17s.'
const provider='FIXTURE',model='fixture/model'

test('explicit shared account scope, header and message wait are honored without changing non-bounded routing',()=>{
  expect(helpers.classifyRateLimitScope(model,msg,429,true,true)).toBe('key')
  expect(helpers.classifyRateLimitScope(model,msg,429,true,false)).toBe('model')
  expect(helpers.classifyRateLimitScope(model,msg.replace('minute for','minute per model for'),429,true,true)).toBe('model')
  expect(helpers.rateLimitCooldownMinutes({},msg,model,true)*60).toBeGreaterThanOrEqual(17)
  expect(helpers.rateLimitCooldownMinutes({retryAfterHeader:'121'},msg,model,true)*60).toBeGreaterThanOrEqual(121)
  for(const owner of ['this','the','your']) expect(helpers.accountRateLimitStopMessage({provider,model,message:msg.replace('this account',owner+' account')+' Model: '+model,status:429})).toContain('انتظر 17 ثانية')
})

test('actual bounded stop normalization keeps account wait even with explicit stop header and preserves typed billing',()=>{
  const normalize=compile(['boundedAutoChat','status','autoFailure','msg','explicitAccountAllowance'],
    between('          const accountAllowance =','          const accountPool =')+'\nreturn autoFailure')
  const negative={failureKind:'QUOTA_EXHAUSTED',cooldownScope:'NONE',errorCode:'UPSTREAM_STOP_RETRY',stopProviderForRequest:true}
  expect(normalize(true,429,negative,msg,helpers.explicitAccountAllowance)).toMatchObject({cooldownScope:'KEY',errorCode:'ACCOUNT_QUOTA_EXHAUSTED',stopProviderForRequest:true})
  const billing={failureKind:'NO_BALANCE',cooldownScope:'NONE',errorCode:'PROJECT_SPEND_LIMIT_EXCEEDED',stopProviderForRequest:true}
  expect(normalize(true,429,billing,msg,helpers.explicitAccountAllowance)).toEqual(billing)
  expect(normalize(false,429,negative,msg,helpers.explicitAccountAllowance)).toEqual(negative)
})

test('actual catch stop block prevents later synthetic sends and persists provider wait',async()=>{
  const block=between('          if (autoResolution.autoOverride && autoFailure.stopProviderForRequest) {','          if (autoFailure.failureKind === \'OUTPUT_QUALITY\') {')
  const run=compile(['rateLimitCooldownMinutes','providerHeaderCooldownMinutes','accountAllowanceCooldownMinutes','provider','model','msg'],`
    return async function(declared, e, msg) {
      const autoResolution={autoOverride:true},autoFailure={failureKind:'QUOTA_EXHAUSTED',cooldownScope:'KEY',errorCode:'ACCOUNT_QUOTA_EXHAUSTED',stopProviderForRequest:true};
      const currentKey='fixture-id',keyIndex=1,status=429,accountAllowance=true,boundedAutoChat=true
      const quotaPool=declared?{id:'fixture-account'}:undefined, persistentPoolCooldowns=new Map(),stoppedPoolsThisRequest=[],stoppedProvidersThisRequest=new Set()
      let localLimit=false,skippedCooldownUntil=null,nonWaitFailure=false,waiting=[],failures=[],sent=0,stored=[],pools=[]
      const markCooldown=()=>{},markPersistentCooldown=async (...args)=>stored.push(args),notePreflightWait=()=>{},rememberCooldown=()=>{},noteSkip=()=>{},saveQuotaPoolCooldown=async (...args)=>pools.push(args)
      batchLoop: for(const candidate of ['first','same allowance']) {
        if(stoppedProvidersThisRequest.has(provider)) continue;
        sent++;
        ${block}
      }
      return {sent,stored,pools,stopped:stoppedProvidersThisRequest.has(provider)}
    }`)(helpers.rateLimitCooldownMinutes,helpers.providerHeaderCooldownMinutes,helpers.accountAllowanceCooldownMinutes,provider,model,msg)
  for(const declared of [false,true]) for(const [failure, text, minSeconds] of [[{retryAfterHeader:'121',providerShouldRetry:false},msg,121],[{retryAfterHeader:'60',providerShouldRetry:false},msg.replace('Retry in 17s','Retry after 600 seconds'),600],[{providerShouldRetry:false},'Rate limit exceeded. Max 20 requests per day for this account.',86400]] as const) {
    const start=Date.now(), result=await run(declared,failure,text)
    expect(result.sent).toBe(1)
    expect(result.stopped).toBe(true)
    expect(result.stored).toHaveLength(1)
    expect(result.stored[0][3]).toBe('ACCOUNT_QUOTA_EXHAUSTED')
    expect(result.stored[0][5]*60).toBeGreaterThanOrEqual(minSeconds)
    if(declared){expect(result.pools).toHaveLength(1);expect(result.pools[0][1]-start).toBeGreaterThanOrEqual(minSeconds*1000)}
  }
})

test('actual next-request gate suppresses same and unknown account through the wait',()=>{
  const block=between('        if (boundedAutoChat) {\n          // A provider\'s explicit account limit','        const persistedKeyCooldown =')
  const run=compile(['provider','model'],`
    return function(cooldown,known,identity) {
      const boundedAutoChat=true, s={quotaRegistry:{}},persistentCooldowns={}, waits=[],sent=[]
      const providerKeys=()=>['observed','sibling'],activeQuotaGroups=(_r,id)=>known&&id? [{scope:'account',id:'same-account'}]:[],
      quotaCredential=(_p,_b,key)=>key,baseFor=()=>'',persistentKeyCooldown=(_r,_p,i)=>i===1?cooldown:null,activeMemoryCooldown=()=>null,
      noteSkip=()=>{},notePreflightWait=(until)=>waits.push(until),rememberCooldown=()=>{}
      ${src.includes('function observedAccountCooldownWait')?between('function observedAccountCooldownWait','function declaredPoolCooldownWait'):''}
      let localLimit=false,skippedCooldownUntil=null;
      for(const key of ['observed','sibling']) {
        ${block}
        sent.push(key)
      }
      return {sent,waits}
    }`)(provider,model)
  for(const known of [false,true]) {
    const until=Date.now()+180000
    const active={status:429,reason:'ACCOUNT_QUOTA_EXHAUSTED',until}
    expect(run(active,known,known?'observed':undefined)).toEqual({sent:[],waits:[until,until]})
    expect(run({...active,until:Date.now()-1},known,known?'observed':undefined).sent).toHaveLength(2)
  }
})

test('account wait honors full Retry after delay and conservative daily allowance without changing ordinary cooldown',()=>{
  const prefix='Rate limit exceeded. Max 5 requests per minute for this account.'
  for(const delay of ['Retry after 10 minutes','Retry after 600 seconds','Retry in 10 minutes']) {
    expect(helpers.accountAllowanceCooldownMinutes({},prefix+' '+delay)).toBeGreaterThanOrEqual(10)
    expect(helpers.accountAllowanceCooldownMinutes({retryAfterHeader:'60'},prefix+' '+delay)).toBeGreaterThanOrEqual(10)
  }
  expect(helpers.accountAllowanceCooldownMinutes({retryAfterHeader:'900'},prefix+' Retry after 600 seconds')).toBeGreaterThanOrEqual(15)
  expect(helpers.accountAllowanceCooldownMinutes({},'Rate limit exceeded. Max 20 requests per day for this account.')).toBeGreaterThanOrEqual(1440)
  expect(helpers.accountAllowanceCooldownMinutes({},'Rate limit exceeded. Max 20 requests every 2 days for this account.')).toBeGreaterThanOrEqual(2880)
  expect(helpers.rateLimitCooldownMinutes({},prefix+' Retry after 600 seconds',model,true)).toBe(2)
})


test('monitoring ordinary CHAT cooldown matches observed shared account and declared pool gate',()=>{
  const quota=readFileSync(new URL('../../src/lib/ai-quota-identity.ts',import.meta.url),'utf8')
  const active=quota.slice(quota.indexOf('export function activeQuotaGroups'),quota.indexOf('// Only explicit native'))
  const pool=quota.slice(quota.indexOf('export function stoppedByQuotaPool'))
  const shared=src.includes('function observedAccountCooldownWait')?between('function observedAccountCooldownWait','async function saveQuotaPoolCooldown'):''
  const monitor=between(src.includes('      // CHAT card describes ordinary bounded dialogue')?'      // CHAT card describes ordinary bounded dialogue':'      const cooldownEnds = candidateKeys(provider, s).map(key => {','      return evidence')
  const run=compile(['provider','model'],`
    return function(purpose,kind,observed,durable,failedRead,autoMode=true) {
      const accounts=kind==='unknown'?[]:kind==='same'?[{id:'accountA',provider,scope:'account',credentialIds:['observed','sibling']}]:[{id:'accountA',provider,scope:'account',credentialIds:['observed']},{id:'accountB',provider,scope:'account',credentialIds:['sibling']}]
      const s={autoMode,quotaRegistry:{groups:accounts}},keys=['observed','sibling'],evidence={costTier:'unknown'},persistent={}
      const providerKeys=()=>keys,candidateKeys=()=>keys,baseFor=()=>'',quotaCredential=(_p,_b,id)=>({id,provider}),persistentKeyCooldown=(_r,_p,i)=>i===1?observed:null,activeMemoryCooldown=()=>null,activeMemoryModelCooldown=()=>null,persistentModelCooldown=()=>null,cooldownForKey=()=>null,noBalanceKey=()=>'',keyHashForRateLimit=x=>x,rateWait=new Map()
      const poolCooldownReadFailed=failedRead,poolCooldowns=new Map(durable? [['accountA',durable]]:[])
      ${active}
      ${pool}
      ${shared}
      ${monitor}
      return evidence
    }`)(provider,model)
  const now=Date.now(), until=now+180000, current={status:429,reason:'ACCOUNT_QUOTA_EXHAUSTED',until}
  for(const kind of ['unknown','same']) expect(run('CHAT',kind,current,0,false)).toMatchObject({excludedReason:'QUOTA_COOLDOWN',retryAt:until})
  expect(run('CHAT','separate',current,0,false).excludedReason).toBeUndefined()
  expect(run('REVIEW','same',current,0,false).excludedReason).toBeUndefined()
  expect(run('CHAT','same',current,0,false,false).excludedReason).toBeUndefined()
  expect(run('CHAT','same',null,until,false)).toMatchObject({excludedReason:'QUOTA_COOLDOWN',retryAt:until})
  expect(run('CHAT','separate',null,until,false).excludedReason).toBeUndefined()
  expect(run('CHAT','same',null,now-1,false).excludedReason).toBeUndefined()
  expect(run('CHAT','same',null,0,true).excludedReason).toBe('QUOTA_POOL_STATE_UNAVAILABLE')
  expect(run('REVIEW','same',null,0,true).excludedReason).toBeUndefined()
})
