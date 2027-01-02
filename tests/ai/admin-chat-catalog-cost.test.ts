/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const settings = new Map<string, string>()

const db: any = {
  setting: {
    findMany: async (args?: any) => {
      const allowed = new Set<string>(args?.where?.key?.in || [])
      return [...settings.entries()]
        .filter(([key]) => (!allowed.size || allowed.has(key)) && (!args?.where?.key?.startsWith || key.startsWith(args.where.key.startsWith)))
        .map(([key, value]) => ({ key, value }))
    },
    findUnique: async ({ where }: any) => settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null,
    upsert: async ({ where, create, update }: any) => {
      const key = where.key
      const value = String(update?.value ?? create?.value ?? '')
      settings.set(key, value)
      return { key, value }
    },
    create: async ({ data }: any) => {
      settings.set(data.key, data.value)
      return data
    },
    delete: async ({ where }: any) => {
      settings.delete(where.key)
      return { key: where.key }
    },
  },
  emailLog: { findMany: async () => [] },
  aiPipelineOperationLog: { findMany: async () => [] },
}

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'admin-1', email: 'admin@example.com', role: 'ADMIN' }) }))
mock.module('@/lib/notify', () => ({ audit: async () => ({}) }))
mock.module('@/lib/mailer', () => ({
  sendEmail: async () => true,
  getSmtpConfig: async () => ({ enabled: false }),
  emailTemplate: (title: string, body: string) => `${title}\n${body}`,
}))
mock.module('@/lib/gemini', () => ({
  ensureGeminiKey: async () => {},
  hasGemini: () => false,
  invalidateGeminiKeyCache: () => {},
  normalizeGeminiModelName: (value: string) => value,
  geminiActiveLiveModel: async () => 'gemini-3.8-live',
  isValidGeminiLiveModel: () => true,
  geminiApiKey: async () => '',
  isQuotaError: () => false,
  isAuthError: () => false,
  isModelUnavailableError: () => false,
  isInvalidArgumentError: () => false,
  geminiKeyDiagnostics: async () => ({ source: 'none' }),
  geminiTestConnection: async () => ({ ok: false, error: 'not configured' }),
}))
mock.module('@/lib/open-source-llm', () => ({
  localAgentDiagnostics: async () => ({}),
  testLocalAgentConnection: async () => ({ ok: true, message: 'ok' }),
}))
mock.module('@/lib/payments', () => ({
  getGatewayConfig: async () => ({}),
  paymentDiagnostics: () => ({ mode: 'LIVE', trueGatewayCount: 0, usdtConfigured: false, usdtNetwork: '', errors: [] }),
}))
const { PATCH, POST } = await import('../../src/app/api/admin/system/route')
import { afterEach } from 'bun:test'
import { createHash } from 'node:crypto'
const textAi = await import('../../src/lib/text-ai')
const { GET: monitoringGet } = await import('../../src/app/api/admin/ai-monitoring/route')
const { readinessKeyScope } = await import('../../src/lib/ai-auto-readiness')
const { encryptSecret, clearSecretCache } = await import('../../src/lib/secret-crypto')
const CHAT = 'AI_AUTO_RANKING:CHAT'
const VISION = 'AI_AUTO_RANKING:VISION'
const originalFetch = globalThis.fetch
const base = 'https://openrouter.ai/api/v1'
const key = 'fixture-credential-not-a-real-key'
const free = 'fixture/model-free'
const missing = 'fixture/model-name:free'
const paid = 'fixture/request-fee'
const absent = 'fixture/missing'
const off = 'fixture/disabled'
const newer = 'fixture/newer'
const alias='fixture/alias-cost'
const aliasFields='fixture/alias-fields'
const at = Date.now() - 1000
const unpriced = (model: string) => ({ provider: 'OPENROUTER', model, score: 0.3, costTier: 'unknown', costEvidence: 'unverified', excludedReason: 'COST_UNKNOWN' })
const candidates = [unpriced(free),unpriced(missing),unpriced(paid),unpriced(absent),unpriced(off),unpriced(alias),unpriced(aliasFields),{...unpriced(newer),costObservedAt:Date.now()+2000}]
const payload = { computedAt: new Date(at).toISOString(), purpose: 'CHAT', candidates }
const zero = { prompt: '0', completion: '0', request: '0' }
let calls: string[] = []
let compareCalls: string[] = []
let onFetch = () => {}
let onCompare: ((k: string) => void) | undefined
let redirect = false
let rawRows: Record<string,unknown>[] | undefined
let envelopeOverride: Record<string,unknown> | undefined
let currentSettingsReadFails=false
let currentSettingsReadIncomplete=false
const store = {
  async read(keys: string[]) {
    if(currentSettingsReadFails && keys.includes('OPENROUTER_API_KEY') && keys.includes('AI_AUTO_MODE_ENABLED')) throw Error('synthetic generic settings error')
    const rows=Object.fromEntries(keys.map(k => [k,settings.get(k)||'']))
    if(currentSettingsReadIncomplete && keys.includes('OPENROUTER_API_KEY')) delete rows.AI_PAID_MODELS
    return rows
  },
  async write(k: string, v: string) { settings.set(k,v) },
  async compareAndSet(k:string, before:string, next:string) {
    compareCalls.push(k)
    onCompare?.(k)
    if ((settings.get(k)||'') !== before) return false
    settings.set(k,next)
    return true
  },
}
function adminRefresh() {
  return POST(new NextRequest('http://localhost/api/admin/system',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'refresh-built-in-ai-models',id:'OPENROUTER'})}))
}

beforeEach(() => {
  calls=[];compareCalls=[];onFetch=()=>{};onCompare=undefined;redirect=false;rawRows=undefined;envelopeOverride=undefined;currentSettingsReadFails=false;currentSettingsReadIncomplete=false
  settings.clear()
  process.env.OPENROUTER_API_KEY=key
  settings.set('OPENROUTER_BASE_URL',base)
  settings.set('AI_AUTO_MODE_ENABLED','1')
  settings.set(CHAT,JSON.stringify(payload))
  settings.set(VISION,JSON.stringify({...payload,purpose:'VISION'}))
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
  globalThis.fetch=mock(async (url: unknown, init?: RequestInit) => {
    const target=String(url)
    calls.push(target)
    if (target !== base+'/models' || (init?.method && init.method !== 'GET')) throw Error('UNEXPECTED_FETCH')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer '+key)
    onFetch()
    const data=rawRows??[
      {id:free,pricing:zero},
      {id:missing},
      {id:paid,pricing:{...zero,request:'0.00001'}},
      {id:off,pricing:zero,active:false},
      {id:alias,price:zero},
      {id:aliasFields,pricing:{input:"0",output:"0"}},
      {id:newer,pricing:zero},
      {id:'fixture/not-ranked',pricing:zero},
    ]
    const responseBody=envelopeOverride??{data,total_count:data.length,links:{next:null}}
    const answer = new Response(JSON.stringify(responseBody),{status:200,headers:{'content-type':'application/json'}})
    if(redirect) Object.defineProperty(answer,'redirected',{value:true})
    return answer
  }) as any
})
afterEach(() => {
  delete process.env.OPENROUTER_API_KEY
  globalThis.fetch=originalFetch
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(null)
})

test('admin refresh updates existing CHAT cost only from explicit zero-price catalog; no new model or readiness',async()=>{
  const beforeVision=settings.get(VISION)
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.clone().json()).discoveryOk).toBe(true)
  expect(calls).toEqual([base+'/models'])
  const rank=JSON.parse(settings.get(CHAT)!)
  expect(rank.computedAt).toBe(payload.computedAt)
  expect(rank.candidates.map((c:any)=>c.model)).toEqual(candidates.map(c=>c.model))
  expect(rank.candidates[0]).toMatchObject({provider:'OPENROUTER',model:free,score:0.3,costTier:'free',costEvidence:'zero_price',
    costScope:createHash('sha256').update(JSON.stringify(['OPENROUTER',base,[key]])).digest('hex')})
  expect(rank.candidates[0].excludedReason).toBeUndefined()
  expect(rank.candidates[0].costObservedAt).toBeGreaterThanOrEqual(at)
  expect(rank.candidates.slice(1)).toEqual(candidates.slice(1))
  expect(settings.get(VISION)).toBe(beforeVision)
  expect([...settings.keys()].some(k=>k.startsWith('AI_AUTO_READINESS'))).toBe(false)
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(1)
})

test('rotation or removal while authenticated GET is in flight does not claim current scoped pricing',async()=>{
  const before=settings.get(CHAT)
  onFetch=()=>{process.env.OPENROUTER_API_KEY='rotated-synthetic'}
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(calls).toEqual([base+'/models'])
  expect(settings.get(CHAT)).toBe(before)
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
})

test('redirected catalog remains diagnostic and cannot refine scoped CHAT pricing',async()=>{
  const before=settings.get(CHAT)
  redirect=true
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(calls).toEqual([base+'/models'])
  expect(settings.get(CHAT)).toBe(before)
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
})

test('policy explicit paid model and paid provider remain unchanged despite zero catalog price',async()=>{
  const before=settings.get(CHAT)
  settings.set('AI_PAID_MODELS',free)
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  expect(calls).toEqual([base+'/models'])
})

test('manual mode refresh preserves CHAT cost and the diagnostic response',async()=>{
  const before=settings.get(CHAT)
  settings.set('AI_AUTO_MODE_ENABLED','0')
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  expect(calls).toEqual([base+'/models'])
})

test('CAS rejects newly concurrent negative and preserves newer full ranking and every untouched candidate',async()=>{
  const before=JSON.parse(settings.get(CHAT)!)
  let winner:string|undefined
  onCompare=(k)=>{
    if(k!==CHAT||winner) return
    before.candidates[0].costObservedAt=Date.now()+10
    before.candidates[0].costEvidence='unverified'
    winner=JSON.stringify(before)
    settings.set(CHAT,winner)
  }
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(winner).toBeDefined()
  expect(settings.get(CHAT)).toBe(winner)
  expect(calls).toEqual([base+'/models'])
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(1)
})

test('multi-key scope must not reuse a single-key catalog as pool-wide price proof',async()=>{
  const before=settings.get(CHAT)
  process.env.OPENROUTER_API_KEYS=key+',different-synthetic'
  try {
    const response=await adminRefresh()
    expect(response.status).toBe(200)
    expect((await response.json()).discoveryOk).toBe(true)
    expect(calls).toEqual([base+'/models'])
    expect(settings.get(CHAT)).toBe(before)
    expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
  } finally { delete process.env.OPENROUTER_API_KEYS }
})

test('a base change or configured paid provider blocks the existing scope from being refined',async()=>{
  const before=settings.get(CHAT)
  onFetch=()=>settings.set('OPENROUTER_BASE_URL','https://different.invalid/api/v1')
  let response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  settings.set('OPENROUTER_BASE_URL',base)
  settings.set('AI_PROVIDER_TIERS','OPENROUTER:PAID')
  onFetch=()=>{}
  response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
  expect(calls).toEqual([base+'/models',base+'/models'])
})

for (const [description, rows] of [
  ['identical duplicate', [{id:free,pricing:zero},{id:free,pricing:zero}]],
  ['conflicting paid duplicate', [{id:free,pricing:zero},{id:free,pricing:{...zero,request:'1'}}]],
  ['nontext sibling duplicate', [{id:free,pricing:zero},{id:free,pricing:{...zero,prompt:'1'},architecture:{output_modalities:['audio']},type:'audio'}]],
  ['case-variant duplicate', [{id:free,pricing:zero},{id:free.toUpperCase(),pricing:zero}]],
  ['alias-only model_name', [{model_name:free,pricing:zero}]],
  ['alias-only model', [{model:free,pricing:zero}]],
  ['alias-only name', [{name:free,pricing:zero}]],
  ['malformed alias sibling', [{id:free,pricing:zero},{model_name:free,pricing:{...zero,request:'1'}}]],
  ['trimmed malformed sibling', [{id:free,pricing:zero},{id:free+' ',pricing:{...zero,request:'1'}}]],
] as const) {
  test('raw identity ambiguity '+description+' does not claim a complete CHAT price catalog',async()=>{
    rawRows=[...rows,{id:alias,name:'Display name of a real model',pricing:zero}]
    const response=await adminRefresh()
    expect(response.status).toBe(200)
    const result=await response.json()
    expect(result.discoveryOk).toBe(true)
    expect(result.models).toContain(alias)
    if (description.startsWith('alias-only')) expect(result.models).toContain(free) // legacy discovery is unchanged
    const rank=JSON.parse(settings.get(CHAT)!)
    expect(rank.candidates.find((r:any)=>r.model===free)).toEqual(unpriced(free))
    expect(rank.candidates.find((r:any)=>r.model===alias)).toEqual(unpriced(alias))
    expect(calls).toEqual([base+'/models'])
    expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
  })
}

for (const [desc, meta] of [
  ['missing count and links', {}],
  ['count greater than returned models', {total_count:3,links:{next:null}}],
  ['next page URL', {total_count:2,links:{next:'/api/v1/models?offset=2'}}],
  ['previous page', {total_count:2,links:{next:null,previous:'/api/v1/models?offset=0'}}],
  ['has_more flag', {total_count:2,links:{next:null},has_more:true}],
  ['explicit offset', {total_count:2,links:{next:null},offset:2}],
  ['filtered envelope', {total_count:2,links:{next:null},filter:'free'}],
  ['malformed count', {total_count:'2',links:{next:null}}],
] as const) {
  test('declared partial catalog '+desc+' remains diagnostic only',async()=>{
    const before=settings.get(CHAT)
    envelopeOverride={data:[{id:free,pricing:zero},{id:alias,pricing:zero}],...meta}
    const response=await adminRefresh()
    expect(response.status).toBe(200)
    const result=await response.json()
    expect(result.discoveryOk).toBe(true)
    expect(result.models).toContain(free)
    expect(settings.get(CHAT)).toBe(before)
    expect(calls).toEqual([base+'/models'])
    expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
  })
}

test('valid complete canonical rows preserve their price despite local nontext filtering and documented display name',async()=>{
  rawRows=[{id:free,name:'A model display name',pricing:zero},
    {id:'fixture/unrelated-audio',architecture:{output_modalities:['audio']},type:'audio',pricing:zero}]
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  const result=await response.json()
  expect(result.discoveryOk).toBe(true)
  expect(result.models).toContain(free)
  expect(result.models).not.toContain('fixture/unrelated-audio')
  expect(JSON.parse(settings.get(CHAT)!).candidates[0]).toMatchObject({costTier:'free',costEvidence:'zero_price'})
  expect(calls).toEqual([base+'/models'])
})

test('rotation during ranking CAS cannot authorize the new credential in actual dashboard or router',async()=>{
  const rotated='rotation-during-cas-synthetic'
  onCompare=k=>{if(k===CHAT) process.env.OPENROUTER_API_KEY=rotated}
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  const stored=JSON.parse(settings.get(CHAT)!).candidates[0]
  // This intentionally demonstrates the actual single-row CAS boundary.
  expect(stored).toMatchObject({costTier:'free',costScope:createHash('sha256').update(JSON.stringify(['OPENROUTER',base,[key]])).digest('hex')})
  const now=Date.now()
  settings.set('AI_AUTO_READINESS:OPENROUTER:'+free,JSON.stringify({
    state:'READY',source:'probe',at:now,until:now+60000,keyScope:readinessKeyScope([rotated]),checks:{CHAT:now},
  }))
  const monitor=await monitoringGet()
  expect(monitor.status).toBe(200)
  const dashboard=await monitor.json()
  const chat=dashboard.rankings.find((row:any)=>row.purpose==='CHAT')
  expect(chat.candidates.find((row:any)=>row.model===free)).toMatchObject({costTier:'unknown',excludedReason:'COST_UNKNOWN',qualified:false})
  expect(chat.top).toBeNull()
  expect(calls).toEqual([base+'/models'])
  let rejected: unknown
  try { await textAi.textAiCompleteJson({system:'synthetic',history:[{role:'user',text:'synthetic'}],purpose:'CHAT'}) }
  catch (error) { rejected=error }
  expect(rejected).toMatchObject({name:'AutoNoModelError',purpose:'CHAT',excludedReasons:expect.arrayContaining(['OPENROUTER:'+free+' COST_UNKNOWN'])})
  expect(calls).toEqual([base+'/models'])
})

test('unsafe locally omitted ID marks the snapshot partial and cannot refine unrelated CHAT price',async()=>{
  const before=settings.get(CHAT)
  rawRows=[{id:free,pricing:zero},{id:'sk-synthetic-identifier',pricing:zero}]
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  expect(calls).toEqual([base+'/models'])
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
})

test('new paid policy during ranking CAS remains blocked by current monitoring and router policy',async()=>{
  onCompare=k=>{if(k===CHAT) settings.set('AI_PAID_MODELS',free)}
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(JSON.parse(settings.get(CHAT)!).candidates[0].costTier).toBe('free')
  const now=Date.now()
  settings.set('AI_AUTO_READINESS:OPENROUTER:'+free,JSON.stringify({
    state:'READY',source:'probe',at:now,until:now+60000,keyScope:readinessKeyScope([key]),checks:{CHAT:now},
  }))
  const monitor=await monitoringGet()
  expect(monitor.status).toBe(200)
  const dashboard=await monitor.json()
  const chat=dashboard.rankings.find((row:any)=>row.purpose==='CHAT')
  expect(chat.candidates.find((row:any)=>row.model===free)).toMatchObject({costTier:'paid',excludedReason:'PAID_BLOCKED',qualified:false})
  expect(chat.top).toBeNull()
  let rejected: unknown
  try { await textAi.textAiCompleteJson({system:'synthetic',history:[{role:'user',text:'synthetic'}],purpose:'CHAT'}) }
  catch (error) { rejected=error }
  expect(rejected).toMatchObject({name:'AutoNoModelError',purpose:'CHAT',excludedReasons:expect.arrayContaining(['OPENROUTER:'+free+' PAID_BLOCKED'])})
  expect(calls).toEqual([base+'/models'])
})

test('generic current settings read failure cannot infer price policy from environment fallback',async()=>{
  const before=settings.get(CHAT)
  process.env.AI_AUTO_MODE_ENABLED='1'
  onFetch=()=>{
    settings.set('AI_PAID_MODELS',free)
    currentSettingsReadFails=true
  }
  try {
    const response=await adminRefresh()
    expect(response.status).toBe(200)
    const result=await response.json()
    expect(result.discoveryOk).toBe(true)
    expect(result.models).toContain(free)
    expect(settings.get(CHAT)).toBe(before)
    expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
    expect(calls).toEqual([base+'/models'])
  } finally { delete process.env.AI_AUTO_MODE_ENABLED }
})

for (const credentialSetting of ['OPENROUTER_API_KEY','OPENROUTER_API_KEYS']) {
  test('unreadable persisted '+credentialSetting+' cannot disappear into environment credential fallback',async()=>{
    const before=settings.get(CHAT)
    // Legacy diagnostic discovery may still fall back to the fixture env
    // key; the new durable pricing observation cannot treat that as proof
    // of the complete current configured credential set.
    settings.set(credentialSetting,'enc:v1:invalid-fixture')
    const response=await adminRefresh()
    expect(response.status).toBe(200)
    const result=await response.json()
    expect(result.discoveryOk).toBe(true)
    expect(result.models).toContain(free)
    expect(settings.get(CHAT)).toBe(before)
    expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
    expect(calls).toEqual([base+'/models'])
  })
}

test('an incomplete current settings response cannot hide a configured paid override',async()=>{
  const before=settings.get(CHAT)
  onFetch=()=>{
    settings.set('AI_PAID_MODELS',free)
    currentSettingsReadIncomplete=true
  }
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
  expect(calls).toEqual([base+'/models'])
})

test('legacy unreadable plaintext configured credential remains diagnostic-only',async()=>{
  const before=settings.get(CHAT)
  settings.set('OPENROUTER_API_KEYS','synthetic-unusable-legacy-plaintext')
  const response=await adminRefresh()
  expect(response.status).toBe(200)
  expect((await response.json()).discoveryOk).toBe(true)
  expect(settings.get(CHAT)).toBe(before)
  expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(0)
  expect(calls).toEqual([base+'/models'])
})

test('readable configured encrypted credential is accepted, but nonempty encryption of blank credential is not',async()=>{
  process.env.AACT_SECRETS_KEY=Buffer.alloc(32,42).toString('base64')
  clearSecretCache()
  try {
    delete process.env.OPENROUTER_API_KEY
    settings.set('OPENROUTER_API_KEY',encryptSecret(key))
    const ok=await adminRefresh()
    expect(ok.status).toBe(200)
    expect((await ok.json()).discoveryOk).toBe(true)
    expect(JSON.parse(settings.get(CHAT)!).candidates[0]).toMatchObject({costTier:'free',costEvidence:'zero_price'})
    expect(calls).toEqual([base+'/models'])
    // On a later diagnostic refresh, a configured blank ciphertext cannot
    // be reinterpreted as absence and silently replaced by env fallback.
    settings.set(CHAT,JSON.stringify(payload))
    settings.set('OPENROUTER_API_KEYS',encryptSecret('   '))
    const before=settings.get(CHAT)
    const refused=await adminRefresh()
    expect(refused.status).toBe(200)
    expect((await refused.json()).discoveryOk).toBe(true)
    expect(settings.get(CHAT)).toBe(before)
    expect(compareCalls.filter(k=>k===CHAT)).toHaveLength(1)
    expect(calls).toEqual([base+'/models',base+'/models'])
  } finally {
    clearSecretCache()
    delete process.env.AACT_SECRETS_KEY
  }
})
