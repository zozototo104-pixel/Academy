/// <reference types="bun-types" />
import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { encryptSecret } from '@/lib/secret-crypto'
import { createHash } from 'node:crypto'

const originalFetch = globalThis.fetch
const originalEncryption = process.env.AACT_SECRETS_KEY
process.env.AACT_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64')
const paidFixtureKey = 'synthetic-campus-paid-provider-key'
const settingRows = new Map<string,string>()
let actor = {id:'synthetic-account',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}
let paid = {enabled:true, manual:false,suspended:false,receipt:'synthetic-paid-invoice',until:Date.now()+5*60000}
let restriction: string|null = null
let profile: Record<string,unknown> = {instructions:'PRIVATE-DESK-SENTINEL'}
let session: Record<string,any>|null = null
let tokenResult: 'ok'|'fail'|'revoked' = 'ok'
let network: Array<{url:string;key:string;body:any}> = []
let lockCount = 0
const db = {
  setting:{ findMany:async({where}:any)=>[...settingRows].filter(([key])=>where.key.in.includes(key)).map(([key,value])=>({key,value})) },
  user:{ findUnique:async()=>actor },
  aiLiveSession:{
    findFirst:async()=>session?.status==='RESERVED'?session:null,
    create:async({data}:any)=>(session={...data}),
    updateMany:async({where,data}:any)=>{ if(session?.userId===where.userId&&session?.sessionId===where.sessionId&&session?.purpose===where.purpose&&session?.status===where.status){session={...session,...data};return {count:1}}return {count:0} },
  },
  $queryRaw: async()=>{lockCount++;return []},
  $transaction: async (fn:any)=>fn(db),
}
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor,getCurrentUser:async()=>actor}))
mock.module('@/lib/campus-access',()=>({entitlement:async()=>paid,planRestriction:async()=>restriction,voicePermission:async()=>null}))
mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>profile}))
mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=> 'PUBLIC-CATALOG-SENTINEL'}))
mock.module('@/lib/settings',()=>({getSetting:async()=> 'ar-PS'}))
mock.module('@/lib/rate-limit',()=>({enforceApiRateLimit:()=>null}))
mock.module('@/lib/ai-knowledge-policy',()=>({resolveAiKnowledgeScope:()=>{throw Error('academic context not allowed')}}))
mock.module('@/lib/student-ai-access',()=>({requireStudentAiSupervisorAccess:async()=>{throw Error('academic permission not allowed')}}))
mock.module('@/lib/supervisor-ai',()=>({buildSupervisorContext:async()=>{throw Error('academic context not allowed')},mergeContext:()=>{throw Error('academic context not allowed')}}))
mock.module('@/lib/voicePrompt',()=>({buildVoiceSystemPrompt:()=>{throw Error('academic prompt not allowed')}}))
mock.module('@/lib/text-ai',()=>({geminiKeysForLive:async()=>{throw Error('general Gemini key fallback not allowed')},reportGeminiLiveKeyFailure:async()=>{},reportGeminiLiveKeySuccess:()=>{}}))
mock.module('@/lib/live-usage-guard',()=>({getGeminiLiveAllowance:async()=>{throw Error('academic minutes not allowed')},reserveGeminiLiveUsage:async()=>{throw Error('academic minutes not allowed')}}))
mock.module('@/lib/gemini',()=>({geminiActiveLiveModel:async()=> 'gemini-3.8-live',geminiTTSVoice:async()=> 'Charon',normalizeGeminiModelName:(v:unknown)=>String(v||''),isValidGeminiLiveModel:(v:unknown)=>v==='gemini-3.8-live',isAuthError:()=>false,isQuotaError:()=>false,isModelUnavailableError:()=>false,isInvalidArgumentError:()=>false}))
const { POST } = await import('@/app/api/ai/gemini-live/session/route')

function request(over:Record<string,unknown> = {}, site='same-origin') {
  return new NextRequest('http://localhost/api/ai/gemini-live/session',{method:'POST',headers:{'Content-Type':'application/json','sec-fetch-site':site},body:JSON.stringify({purpose:'SUPERVISOR',campusDesk:'advisor',microphoneConfirmed:true,adultConfirmed:true,context:'PRIVATE-ACCOUNT-SENTINEL',...over})})
}
beforeEach(()=>{
  settingRows.clear();settingRows.set('CAMPUS_GEMINI_LIVE_ENABLED','true');const encrypted=encryptSecret(paidFixtureKey);settingRows.set('CAMPUS_GEMINI_LIVE_PAID_API_KEY',encrypted);settingRows.set('CAMPUS_GEMINI_LIVE_PAID_KEY_ATTESTATION',createHash('sha256').update(encrypted).digest('hex'))
  actor={id:'synthetic-account',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}
  paid={enabled:true,manual:false,suspended:false,receipt:'synthetic-paid-invoice',until:Date.now()+5*60000};restriction=null;profile={instructions:'PRIVATE-DESK-SENTINEL'};session=null;tokenResult='ok';lockCount=0;network=[]
  globalThis.fetch = mock(async (input:any,init:any)=>{
    const url=String(input)
    if(url!=='https://generativelanguage.googleapis.com/v1beta/auth_tokens')throw Error('Unexpected external request in fixture')
    network.push({url,key:init.headers['x-goog-api-key'],body:JSON.parse(init.body)})
    if(tokenResult==='revoked') actor={...actor,status:'DISABLED'}
    return new Response(JSON.stringify(tokenResult==='fail'?{error:{message:'fixture provider rejected constraints'}}:{name:'synthetic-ephemeral-token'}),{status:tokenResult==='fail'?400:200})
  }) as unknown as typeof fetch
})
afterAll(()=>{globalThis.fetch=originalFetch;if(originalEncryption===undefined)delete process.env.AACT_SECRETS_KEY;else process.env.AACT_SECRETS_KEY=originalEncryption})

test('unconfigured provider, unpaid, manual, expired and suspended cannot issue any token or borrow academic credits',async()=>{
  settingRows.set('CAMPUS_GEMINI_LIVE_ENABLED','false')
  expect((await POST(request())).status).toBe(403)
  settingRows.set('CAMPUS_GEMINI_LIVE_ENABLED','true')
  for(const override of [{enabled:false},{manual:true},{suspended:true},{until:Date.now()-1},{receipt:''}]){
    paid={enabled:true,manual:false,suspended:false,receipt:'synthetic-paid-invoice',until:Date.now()+5*60000,...override}
    expect((await POST(request())).status).toBe(403)
  }
  expect(network).toHaveLength(0);expect(session).toBeNull()
  actor={...actor,role:'ADMIN'}
  settingRows.set('CAMPUS_GEMINI_LIVE_PAID_API_KEY',encryptSecret('different-synthetic-key'))
  expect((await POST(request())).status).toBe(403)
  settingRows.delete('CAMPUS_GEMINI_LIVE_PAID_API_KEY')
  expect((await POST(request())).status).toBe(403)
  expect(network).toHaveLength(0)
})
test('valid paid subscriber gets a dedicated constrained token bounded to subscription and one lease, with public context only',async()=>{
  const response=await POST(request())
  expect(response.status).toBe(200)
  const responseBody=await response.json()
  expect(responseBody.token).toBe('synthetic-ephemeral-token')
  expect(network).toHaveLength(1)
  expect(network[0].key).toBe(paidFixtureKey)
  expect(network[0].body.uses).toBe(1)
  expect(Date.parse(network[0].body.expireTime)).toBeLessThanOrEqual(paid.until)
  expect(Date.parse(network[0].body.newSessionExpireTime)).toBeLessThanOrEqual(Date.parse(network[0].body.expireTime))
  const setup=network[0].body.bidiGenerateContentSetup
  expect(setup.model).toBe('models/gemini-3.8-live')
  expect(setup.tools).toEqual([])
  expect(JSON.stringify(setup)).toContain('PUBLIC-CATALOG-SENTINEL')
  expect(JSON.stringify(setup)).not.toContain('PRIVATE-ACCOUNT-SENTINEL')
  expect(JSON.stringify(setup)).not.toContain('PRIVATE-DESK-SENTINEL')
  expect(JSON.stringify(responseBody)).not.toContain(paidFixtureKey)
  expect(session).toMatchObject({purpose:'CAMPUS',reservedMinutes:0,userId:actor.id,status:'RESERVED'})
  expect(responseBody.sessionId).toBe(session?.sessionId)
  expect(lockCount).toBe(1)
  expect((await POST(request())).status).toBe(409)
  expect(network).toHaveLength(1)
})
test('active admin needs no subscription, but explicit consent, same-origin and enabled desk still required',async()=>{
  actor={...actor,role:'ADMIN'};paid.enabled=false
  expect((await POST(request({microphoneConfirmed:false}))).status).toBe(403)
  expect((await POST(request({adultConfirmed:false}))).status).toBe(403)
  expect((await POST(request({},'cross-site'))).status).toBe(403)
  profile={ai:false};expect((await POST(request())).status).toBe(403)
  expect(network).toHaveLength(0)
  profile={voice:false};const response=await POST(request())
  expect(response.status).toBe(200);expect(network).toHaveLength(1)
  expect(session).toMatchObject({purpose:'CAMPUS',reservedMinutes:0})
})
test('constraint rejection never falls back and revocation while token mints prevents delivery',async()=>{
  tokenResult='fail';const failure=await POST(request());expect(failure.status).toBe(503);expect(network).toHaveLength(1);expect(session?.status).toBe('SETTLED')
  tokenResult='revoked';const revoked=await POST(request());expect(revoked.status).toBe(403);expect(network).toHaveLength(2);expect((await revoked.json()).token).toBeUndefined();expect(session?.status).toBe('SETTLED')
})
