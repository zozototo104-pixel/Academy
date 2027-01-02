/// <reference types="bun-types" />
import { readyFixture } from './auto-ready-fixture'
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { quotaCredential, AI_QUOTA_IDENTITY_SETTING, quotaPoolCooldownKey, type QuotaGroup } from '../../src/lib/ai-quota-identity'
import { NextRequest } from 'next/server'

// Step 9 — protection guards (plan §(c) step 9 + §(g) risk 7):
// (i) auditor independence — with auto ON, REVIEW ranking excludes the
//     generator's provider AND family in all cases, including the
//     ALBORIHI cross-family exception path (auto must not widen it);
// (ii) paid-never-ranked — with AI_PAID_USAGE_MODE=off and
//     allowPaid=false, paid models never appear in ANY purpose ranking;
// (iii) no permission change — auto ON/OFF does not change who can call
//     admin routes (spot-check: the auto cron route stays CRON_SECRET
//     gated and the system route stays requireAdmin gated in both modes).
const values = new Map<string, string>()
const failoverEvents: Array<{provider:string; model:string; failureKind:string; cooldownScope:string; detail:{errorCode:string}}> = []
const originalFetch = globalThis.fetch
const originalEnv: Record<string, string | undefined> = {
  GROQ_API_KEY: process.env.GROQ_API_KEY,
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  ALBORIHI_API_KEY: process.env.ALBORIHI_API_KEY,
  CRON_SECRET: process.env.CRON_SECRET,
  AUTH_SECRET: process.env.AUTH_SECRET,
}

const db: any = {
  aiAutoFailoverEvent: { create: async ({data}:any) => { failoverEvents.push(data); return {} } },
  aiUsageLog: { create: async () => ({}) },
  user: { findUnique: async () => null },
  keyRateWindow: { upsert: async () => ({}), findUnique: async () => ({ count: 1 }) },
  setting: {
    findMany: async () => [],
    findUnique: async ({ where }: any) => (where?.key === 'AI_AUTO_MODE_ENABLED' && values.get('AI_AUTO_MODE_ENABLED') ? { key: where.key, value: values.get('AI_AUTO_MODE_ENABLED') } : null),
    upsert: async () => ({}),
  },
  $queryRawUnsafe: async () => [],
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => values.get(key) || '' }))
mock.module('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: async () => ({ text: '{"native":"ok"}' }),
      generateContentStream: async function* () { yield { text: 'hello-native' } },
    }
  },
}))

const textAi = await import('../../src/lib/text-ai')
const autoMode = await import('../../src/lib/ai-auto-mode')
const { __testVerifierFamilyAllowedForTests } = await import('../../src/lib/question-verifier')
const autoRefreshRoute = await import('../../src/app/api/cron/ai-auto-refresh/route')

function makeStore(backing: Map<string, string>) {
  return {
    async read(keys: string[]) { return Object.fromEntries(keys.map((key) => [key, backing.get(key) || ''])) },
    async write(key: string, value: string) { backing.set(key, value) },
    async compareAndSet(key: string, expected: string, value: string) { if ((backing.get(key)||'')!==expected)return false;backing.set(key,value);return true },
    async delete(key: string) { backing.delete(key) },
    async scan(prefix: string) { return Object.fromEntries([...backing.entries()].filter(([key]) => key.startsWith(prefix))) },
    async increment(key: string, amount: number) {
      const next = (Number(backing.get(key) || 0) || 0) + amount
      backing.set(key, String(next))
      return next
    },
  }
}
const store = makeStore(values)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function setRanking(purpose: string, candidates: Array<{ provider: string; model: string }>) {
  const keys: Record<string, string> = { GROQ: 'gsk-test-key', ALBORIHI: 'alborihi-test-key', OPENAI: 'sk-test-key' }
  for (const { provider, model } of candidates) {
    values.set('AI_AUTO_READINESS:' + provider + ':' + model, readyFixture(keys[provider]))
  }
  values.set(`AI_AUTO_RANKING:${purpose}`, JSON.stringify({ candidates: candidates.map(c => ({ ...c, costTier: 'free', costEvidence: 'zero_price' })) }))
}

beforeEach(() => {
  values.clear()
  failoverEvents.length = 0
  globalThis.fetch = originalFetch
  delete process.env.GROQ_API_KEY
  delete process.env.OPENAI_API_KEY
  delete process.env.ALBORIHI_API_KEY
  delete process.env.CRON_SECRET
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

afterAll(() => {
  textAi.__setTextAiSettingStoreForTests(null)
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('auditor independence — scorer level', () => {
  const familyOf = (provider: string, model: string) => textAi.modelFamily(model)

  test('generator provider is excluded even when it would score highest', () => {
    const scored = autoMode.scoreModelForTask({
      provider: 'GROQ', model: 'llama-3.3-70b-versatile', purpose: 'REVIEW',
      stats: { success: 10, fail: {}, avgMs: 100, jsonOk: 5, jsonTotal: 5, evidenceOk: 5, evidenceTotal: 5 },
      excludeProviders: ['GROQ'], excludeModelFamilies: ['llama'], modelFamily: familyOf,
    })
    expect(scored.score).toBe(0)
    expect(scored.excludedReason).toBe('EXCLUDED_PROVIDER')
  })

  test('same-family model from another provider is excluded', () => {
    const scored = autoMode.scoreModelForTask({
      provider: 'OPENAI', model: 'deepseek-r1', purpose: 'REVIEW',
      excludeProviders: ['TOPTOOLS'], excludeModelFamilies: ['deepseek'], modelFamily: familyOf,
    })
    expect(scored.score).toBe(0)
    expect(scored.excludedReason).toBe('EXCLUDED_FAMILY')
  })

  test('a different-family model is NOT excluded by the same generator', () => {
    const scored = autoMode.scoreModelForTask({
      provider: 'GEMINI', model: 'gemini-3.5-flash-lite', purpose: 'REVIEW',
      stats: { success: 10, fail: {}, avgMs: 100, jsonOk: 5, jsonTotal: 5, evidenceOk: 5, evidenceTotal: 5 },
      excludeProviders: ['GROQ'], excludeModelFamilies: ['llama'], modelFamily: familyOf,
    })
    expect(scored.score).toBeGreaterThan(0)
    expect(scored.excludedReason).toBeUndefined()
  })

  test('ALBORIHI exception: cross-family model allowed, same-family model excluded, provider exclusion still bites', () => {
    const generatorFamily = textAi.modelFamily('claude-sonnet-5')
    expect(generatorFamily).toBe('claude')
    // Cross-family (GPT after Claude) stays allowed — the exception.
    const crossFamily = autoMode.scoreModelForTask({
      provider: 'ALBORIHI', model: 'gpt-5.6-luna', purpose: 'REVIEW',
      excludeProviders: [], excludeModelFamilies: ['claude'], modelFamily: familyOf,
    })
    expect(crossFamily.excludedReason).toBeUndefined()
    expect(crossFamily.score).toBeGreaterThan(0)
    // Same family (Claude after Claude) is excluded — auto does not widen it.
    const sameFamily = autoMode.scoreModelForTask({
      provider: 'ALBORIHI', model: 'claude-opus-4-6', purpose: 'REVIEW',
      excludeProviders: [], excludeModelFamilies: ['claude'], modelFamily: familyOf,
    })
    expect(sameFamily.score).toBe(0)
    expect(sameFamily.excludedReason).toBe('EXCLUDED_FAMILY')
    // And excluding the provider still excludes even the cross-family model.
    const providerExcluded = autoMode.scoreModelForTask({
      provider: 'ALBORIHI', model: 'gpt-5.6-luna', purpose: 'REVIEW',
      excludeProviders: ['ALBORIHI'], excludeModelFamilies: ['claude'], modelFamily: familyOf,
    })
    expect(providerExcluded.score).toBe(0)
    expect(providerExcluded.excludedReason).toBe('EXCLUDED_PROVIDER')
  })
})

describe('auditor independence — ranking choke point', () => {
  const familyOf = (provider: string, model: string) => textAi.modelFamily(model)
  const reviewRanking = [
    { provider: 'ALBORIHI', model: 'claude-sonnet-5' },
    { provider: 'ALBORIHI', model: 'gpt-5.6-luna' },
    { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
  ].map(c => ({ ...c, costTier: 'free' as const }))

  test('generator provider + family excluded from the REVIEW ranking', () => {
    const resolved = autoMode.resolveAutoCandidates({
      autoMode: true, ranking: reviewRanking, purpose: 'REVIEW',
      excludeProviders: ['ALBORIHI'], excludeModelFamilies: ['claude'], modelFamily: familyOf,
    })
    expect(resolved.autoOverride).toBe(true)
    expect(resolved.autoCandidates.map((c) => `${c.provider}:${c.model}`)).toEqual(['GROQ:llama-3.3-70b-versatile'])
    expect(resolved.excludedReasons.some((r) => r.includes('ALBORIHI:claude-sonnet-5') && r.includes('EXCLUDED_PROVIDER'))).toBe(true)
  })

  test('ALBORIHI exception path: provider re-admitted, same-family model still dropped', () => {
    // The router re-admits ALBORIHI as a provider (allowAlborihiCrossFamilyVerifier)
    // but the family exclusion stays: only the cross-family model survives.
    const resolved = autoMode.resolveAutoCandidates({
      autoMode: true, ranking: reviewRanking, purpose: 'REVIEW',
      excludeProviders: [], excludeModelFamilies: ['claude'], modelFamily: familyOf,
    })
    expect(resolved.autoCandidates.map((c) => `${c.provider}:${c.model}`)).toEqual([
      'ALBORIHI:gpt-5.6-luna', 'GROQ:llama-3.3-70b-versatile',
    ])
    expect(resolved.excludedReasons.some((r) => r.includes('ALBORIHI:claude-sonnet-5') && r.includes('EXCLUDED_FAMILY'))).toBe(true)
  })

  test('question-verifier helper agrees: GPT after Claude ok, Claude after Claude never', () => {
    expect(__testVerifierFamilyAllowedForTests({ provider: 'ALBORIHI', model: 'gpt-5.6-luna' }, 'ALBORIHI', 'claude')).toEqual({ ok: true })
    expect(__testVerifierFamilyAllowedForTests({ provider: 'ALBORIHI', model: 'claude-opus-4-6' }, 'ALBORIHI', 'claude')).toEqual({ ok: false, reason: 'VERIFIER_SAME_FAMILY' })
    // A catalog-declared claude family beats the gpt-looking name.
    expect(__testVerifierFamilyAllowedForTests({ provider: 'ALBORIHI', model: 'gpt-5.6-luna', family: 'claude' }, 'ALBORIHI', 'claude')).toEqual({ ok: false, reason: 'VERIFIER_SAME_FAMILY' })
  })
})

describe('auditor independence — router end to end under auto ON', () => {
  test('ALBORIHI exception: cross-family model attempted, same-family model never attempted', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    setRanking('REVIEW', [
      { provider: 'ALBORIHI', model: 'claude-sonnet-5' },
      { provider: 'ALBORIHI', model: 'gpt-5.6-luna' },
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
    ])
    process.env.ALBORIHI_API_KEY = 'alborihi-test-key'
    values.set('ALBORIHI_TEXT_MODEL', 'claude-sonnet-5')
    process.env.GROQ_API_KEY = 'gsk-test-key'
    values.set('GROQ_TEXT_MODEL', 'llama-3.3-70b-versatile')
    const seenModels: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const urlText = String(url)
      if (urlText.includes('alborihi-ai.com') && urlText.endsWith('/models')) {
        return jsonResponse({ data: [
          { id: 'gpt-5.6-luna', context_length: 200000 },
          { id: 'claude-sonnet-5', context_length: 200000 },
          { id: 'claude-opus-4-6', context_length: 200000 },
        ] })
      }
      if (urlText.endsWith('/models')) {
        return jsonResponse({ data: [{ id: 'llama-3.3-70b-versatile', context_length: 131072 }] })
      }
      if (urlText.endsWith('/chat/completions')) {
        const model = JSON.parse(String(init?.body || '{}')).model as string
        seenModels.push(model)
        return jsonResponse({ choices: [{ message: { content: model === 'gpt-5.6-luna' ? 'verified' : 'other-verified' } }] })
      }
      throw new Error(`unexpected fetch: ${urlText}`)
    }) as any
    // Generator is ALBORIHI / claude family. The ALBORIHI exception
    // re-admits the provider, but the family exclusion must still hold.
    const reply = await textAi.textAiComplete({
      system: 'verify', history: [{ role: 'user', text: 'check this' }],
      purpose: 'REVIEW', taskLevel: 'ACADEMIC_CRITICAL',
      excludeProviders: ['ALBORIHI'], excludeModelFamilies: ['claude'],
      allowAlborihiCrossFamilyVerifier: true,
    })
    expect(reply).toBe('verified')
    expect(seenModels).toEqual(['gpt-5.6-luna'])
    expect(seenModels).not.toContain('claude-sonnet-5')
    expect(seenModels).not.toContain('claude-opus-4-6')
  })
})

describe('paid models are never ranked when paid is off', () => {
  test('scorer: paid model excluded with PAID_BLOCKED; allowed only with explicit permission + budget', () => {
    const blocked = autoMode.scoreModelForTask({
      provider: 'OPENAI', model: 'gpt-5.1', purpose: 'CHAT',
      costState: { costTier: 'paid', allowPaid: false },
    })
    expect(blocked.score).toBe(0)
    expect(blocked.excludedReason).toBe('PAID_BLOCKED')
    const allowed = autoMode.scoreModelForTask({
      provider: 'OPENAI', model: 'gpt-5.1', purpose: 'CHAT',
      stats: { success: 5, fail: {}, avgMs: 100, jsonOk: 5, jsonTotal: 5, evidenceOk: 5, evidenceTotal: 5 },
      costState: { costTier: 'paid', allowPaid: true, budgetOk: true },
    })
    expect(allowed.score).toBeGreaterThan(0)
    expect(allowed.excludedReason).toBeUndefined()
  })

  test('choke point: paid model dropped from EVERY purpose ranking', () => {
    const paid = { provider: 'OPENAI', model: 'some-paid-model' }
    const free = { provider: 'GROQ', model: 'llama-3.3-70b-versatile', costTier: 'free' as const }
    for (const purpose of autoMode.AUTO_PURPOSES) {
      const resolved = autoMode.resolveAutoCandidates({
        autoMode: true, ranking: [paid, free], purpose,
        paidBlockedModels: ['some-paid-model'],
      })
      expect(resolved.autoCandidates.map((c) => c.model)).not.toContain('some-paid-model')
      expect(resolved.autoCandidates.map((c) => c.model)).toContain('llama-3.3-70b-versatile')
      expect(resolved.excludedReasons.some((r) => r.includes('some-paid-model') && r.includes('PAID_BLOCKED'))).toBe(true)
    }
  })
})

describe('paid models are never ranked when paid is off — router end to end', () => {
  test('ON, AI_PAID_USAGE_MODE=off: the paid model in the ranking is never attempted', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', 'off')
    values.set('AI_PAID_MODELS', 'gpt-5.1')
    setRanking('CHAT', [
      { provider: 'OPENAI', model: 'gpt-5.1' },
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
    ])
    process.env.OPENAI_API_KEY = 'sk-test-key'
    values.set('OPENAI_TEXT_MODEL', 'gpt-5.1')
    process.env.GROQ_API_KEY = 'gsk-test-key'
    values.set('GROQ_TEXT_MODEL', 'llama-3.3-70b-versatile')
    const seenModels: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const urlText = String(url)
      if (urlText.endsWith('/models')) {
        return jsonResponse({ data: [{ id: 'llama-3.3-70b-versatile', context_length: 131072 }] })
      }
      if (urlText.endsWith('/chat/completions')) {
        const model = JSON.parse(String(init?.body || '{}')).model as string
        seenModels.push(model)
        return jsonResponse({ choices: [{ message: { content: 'groq-ok' } }] })
      }
      throw new Error(`unexpected fetch: ${urlText}`)
    }) as any
    const reply = await textAi.textAiComplete({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    expect(reply).toBe('groq-ok')
    expect(seenModels).toEqual(['llama-3.3-70b-versatile'])
    expect(seenModels).not.toContain('gpt-5.1')
  })
})

describe('quota-safe periodic catalog updates', () => {
  test('unconfigured providers are skipped while active providers remain discoverable', async () => {
    process.env.GROQ_API_KEY = 'test-configured-key'
    const configured = await textAi.textAiAutoConfiguredProviders()
    expect(configured).toContain('GROQ')
    expect(configured).not.toContain('OPENAI')
    expect(configured).not.toContain('ANTHROPIC')
    const cron = readFileSync('src/app/api/cron/ai-auto-refresh/route.ts', 'utf8')
    expect(cron).toContain('textAiAutoConfiguredProviders()')
    expect(cron).toContain('configured.has(provider)')
  })
})

describe('no permission change — auto ON/OFF does not change who can call admin routes', () => {
  test('the auto cron route is CRON_SECRET gated and the check precedes any auto logic', () => {
    const route = readFileSync('src/app/api/cron/ai-auto-refresh/route.ts', 'utf8')
    expect(route).toContain('request.headers.get(\'authorization\')')
    expect(route).toContain('Bearer ${secret}')
    expect(route).toContain("return NextResponse.json(redactDeep({ error: 'UNAUTHORIZED' }), { status: 401 })")
    // Auth is the first decision in GET: the auto-mode read happens after it.
    expect(route.indexOf('authorization')).toBeLessThan(route.indexOf('AI_AUTO_MODE_ENABLED'))
  })

  test('the auto toggle goes through the same requireAdmin gate as every system key', () => {
    const route = readFileSync('src/app/api/admin/system/route.ts', 'utf8')
    expect(route).toContain('await requireAdmin()')
    expect(route).toContain("'AI_AUTO_MODE_ENABLED'")
    expect(route).toContain("'AI_AUTO_MODE_CONFIG'")
  })

  test('cron route without auth returns 401 whether auto is ON or OFF', async () => {
    process.env.CRON_SECRET = 'test-cron-secret'
    for (const autoValue of ['1', '0']) {
      values.set('AI_AUTO_MODE_ENABLED', autoValue)
      const noAuth = await autoRefreshRoute.GET(
        new NextRequest('https://academy.test/api/cron/ai-auto-refresh', { method: 'GET' }),
      )
      expect(noAuth.status).toBe(401)
      expect((await noAuth.json()).error).toBe('UNAUTHORIZED')
      const wrongSecret = await autoRefreshRoute.GET(
        new NextRequest('https://academy.test/api/cron/ai-auto-refresh', {
          method: 'GET', headers: { authorization: 'Bearer wrong-secret' },
        }),
      )
      expect(wrongSecret.status).toBe(401)
    }
  })
})

test('123-candidate AUTO CHAT stops ambiguous exhausted billing route in this request and reaches independent reserves', async () => {
  process.env.OPENAI_API_KEY = 'sk-test-key'
  process.env.GROQ_API_KEY = 'gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  values.set('AI_PROVIDER_FALLBACK_ORDER','OPENAI,GROQ')
  values.set('AI_PAID_USAGE_MODE','off')
  const openai = Array.from({length:61},(_,i)=>({provider:'OPENAI',model:'gpt-4o-fixture-'+i}))
  const groq = Array.from({length:62},(_,i)=>({provider:'GROQ',model:'llama-fixture-'+i}))
  setRanking('CHAT',[...openai,...groq])
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions') && !String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    const model=JSON.parse(String(init?.body)).model
    sent.push(model)
    if (String(url).includes('api.openai.com')) return jsonResponse({error:{message:'Quota exceeded',code:'insufficient_quota',type:'insufficient_quota'}},429)
    if (model===groq[0].model) return jsonResponse({error:{message:'Rate limit exceeded per model '+model,code:'rate_limit_exceeded'}},429)
    return jsonResponse({choices:[{message:{content:'{"ok":true}'}}]})
  }) as any
  expect(JSON.parse(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000}))).toEqual({ok:true})
  expect(sent).toEqual([openai[0].model,groq[0].model,groq[1].model])
  // An ambiguous billing response must not fabricate a durable key/account
  // cooldown or mark every sibling model unavailable.
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:OPENAI:'))).toEqual([])
  expect(failoverEvents[0]).toMatchObject({provider:'OPENAI',failureKind:'NO_BALANCE',cooldownScope:'NONE',detail:{errorCode:'INSUFFICIENT_QUOTA'}})
  expect(failoverEvents[1]).toMatchObject({provider:'GROQ',failureKind:'QUOTA_EXHAUSTED',cooldownScope:'MODEL'})
})

test('explicit OpenAI API key billing limit blocks that credential and preserves independent provider', async () => {
  process.env.OPENAI_API_KEY='sk-test-key'
  process.env.GROQ_API_KEY='gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  values.set('AI_PROVIDER_FALLBACK_ORDER','OPENAI,GROQ')
  const first='gpt-4o-mini', second='gpt-4.1-mini', backup='llama-3.3-70b-versatile'
  setRanking('CHAT',[{provider:'OPENAI',model:first},{provider:'OPENAI',model:second},{provider:'GROQ',model:backup}])
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')&&!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    const model=JSON.parse(String(init?.body)).model
    sent.push(model)
    if (String(url).includes('api.openai.com')) return jsonResponse({error:{message:'Quota exceeded',code:'api_key_spend_limit_exceeded'}},429)
    return jsonResponse({choices:[{message:{content:'{"ok":true}'}}]})
  }) as any
  expect(JSON.parse(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000}))).toEqual({ok:true})
  expect(sent).toEqual([first,backup])
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:OPENAI:'))).toEqual(['AI_COOLDOWN:OPENAI:1'])
  expect(failoverEvents[0]).toMatchObject({provider:'OPENAI',failureKind:'NO_BALANCE',cooldownScope:'KEY',detail:{errorCode:'API_KEY_SPEND_LIMIT_EXCEEDED'}})
})

test('model-specific rate-limit leaves sibling available and telemetry matches real cooldown', async () => {
  process.env.OPENAI_API_KEY = 'sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  values.set('AI_PAID_USAGE_MODE','off')
  const models=['gpt-4o-mini','gpt-4.1-mini']
  setRanking('CHAT',models.map(model=>({provider:'OPENAI',model})))
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    const model=JSON.parse(String(init?.body)).model
    sent.push(model)
    if (sent.length===1) return new Response(JSON.stringify({error:{message:'Rate limit exceeded for model '+model,code:'rate_limit_exceeded'}}), { status:429,headers:{'Content-Type':'application/json','retry-after-ms':'120000','retry-after':'30'} })
    return jsonResponse({output_text:'{"ok":true}'})
  }) as any
  expect(JSON.parse(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000}))).toEqual({ok:true})
  expect(sent).toEqual(models)
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:OPENAI:'))).toEqual([`AI_COOLDOWN:OPENAI:1:${models[0]}`])
  const cooldown=JSON.parse(values.get(`AI_COOLDOWN:OPENAI:1:${models[0]}`)!)
  expect(Date.parse(cooldown.until)-Date.now()).toBeGreaterThan(110_000)
  expect(failoverEvents[0]).toMatchObject({provider:'OPENAI',failureKind:'QUOTA_EXHAUSTED',cooldownScope:'MODEL'})
})

test('all 123 candidates failing never exceed 20 real mock dispatches including JSON repair', async () => {
  process.env.GROQ_API_KEY = 'gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_TEXT_PROVIDER','GROQ')
  values.set('AI_PAID_USAGE_MODE','off')
  const models=Array.from({length:123},(_,i)=>({provider:'GROQ',model:'llama-fixture-'+i}))
  setRanking('CHAT',models)
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    // Non-empty invalid JSON triggers exactly the existing single repair.
    return jsonResponse({choices:[{message:{content:'not json'}}]})
  }) as any
  await expect(textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).rejects.toThrow('CHAT_ROUTE_ATTEMPT_LIMIT')
  expect(sent).toHaveLength(20)
  expect(new Set(sent).size).toBe(10)
})

test('explicit provider stop header with opaque 429 does not retry siblings or write invented durable cooldown', async () => {
  process.env.OPENAI_API_KEY='sk-test-key'
  process.env.GROQ_API_KEY='gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  values.set('AI_PROVIDER_FALLBACK_ORDER','OPENAI,GROQ')
  const first='gpt-4o-mini', second='gpt-4.1-mini', backup='llama-3.3-70b-versatile'
  setRanking('CHAT',[{provider:'OPENAI',model:first},{provider:'OPENAI',model:second},{provider:'GROQ',model:backup}])
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')&&!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    if (String(url).includes('api.openai.com')) return new Response(JSON.stringify({error:{message:'Rate limit',code:'rate_limit_exceeded'}}),{status:429,headers:{'Content-Type':'application/json','x-should-retry':'false','retry-after':'5'}})
    return jsonResponse({choices:[{message:{content:'{"ok":true}'}}]})
  }) as any
  expect(JSON.parse(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000}))).toEqual({ok:true})
  expect(sent).toEqual([first,backup])
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:OPENAI:'))).toEqual([])
  expect(failoverEvents[0]).toMatchObject({provider:'OPENAI',cooldownScope:'NONE',detail:{errorCode:'UPSTREAM_STOP_RETRY'}})
})

test('B1 v2 preserves manual pinned provider fallback and probe retryAt on typed quota failures', async () => {
  process.env.OPENAI_API_KEY='sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','0')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  values.set('AI_PROVIDER_FALLBACK_ORDER','OPENAI')
  values.set('OPENAI_TEXT_MODEL','gpt-4o-mini')
  values.set('AI_PAID_USAGE_MODE','off')
  const models=['gpt-4o-mini','gpt-4.1-mini']
  const restricted=models.map(model=>({provider:'OPENAI' as const,model}))
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    const model=JSON.parse(String(init?.body)).model
    sent.push(model)
    if(sent.length===1) return jsonResponse({error:{message:'Quota exceeded',code:'insufficient_quota'}},429)
    return jsonResponse({output_text:'{"ok":true}'})
  }) as any
  expect(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',preferredModels:restricted,restrictToModels:restricted})).toBe('{"ok":true}')
  expect(sent).toEqual(models)
})

test('B1 v2 synthetic capability probe keeps typed status and future retryAt', async () => {
  process.env.OPENAI_API_KEY='sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  const model='gpt-4o-mini'
  setRanking('CHAT',[{provider:'OPENAI',model}])
  let sent=0
  globalThis.fetch=mock(async(url:string)=>{
    if (!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    sent++
    return jsonResponse({error:{message:'Quota exceeded',code:'insufficient_quota'}},429)
  }) as any
  let caught:any
  try { await textAi.textAiCompleteJson({system:'probe',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',skipAutoSelection:true,restrictToModels:[{provider:'OPENAI',model}]}) } catch(e) { caught=e }
  expect(sent).toBe(1)
  expect(caught.status).toBe(429)
  expect(caught.retryAt).toBeGreaterThan(Date.now())
})

test('B1 v2 honors stopped retry header from non-OpenAI providers without invented durable key/model cooldown', async () => {
  process.env.GROQ_API_KEY='gsk-test-key'
  process.env.OPENAI_API_KEY='sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','GROQ')
  const models=[{provider:'GROQ',model:'llama-first'},{provider:'GROQ',model:'llama-sibling'},{provider:'OPENAI',model:'gpt-4o-mini'}]
  setRanking('CHAT',models)
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')&&!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    if (String(url).includes('api.groq.com')) return new Response(JSON.stringify({error:{message:'Quota exceeded',code:'rate_limit_exceeded'}}),{status:429,headers:{'Content-Type':'application/json','x-should-retry':'false'}})
    return jsonResponse({output_text:'{"ok":true}'})
  }) as any
  expect(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).toBe('{"ok":true}')
  expect(sent).toEqual([models[0].model,models[2].model])
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:GROQ:'))).toEqual([])
  expect(failoverEvents[0]).toMatchObject({provider:'GROQ',cooldownScope:'NONE',detail:{errorCode:'UPSTREAM_STOP_RETRY'}})
})

for(const typed of [true,false]) test('B1 v2 compatible insufficient_quota without a proven scope stops request only (typed='+typed+')', async () => {
  process.env.GROQ_API_KEY='gsk-test-key'
  process.env.OPENAI_API_KEY='sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','GROQ')
  const models=[{provider:'GROQ',model:'llama-first'},{provider:'GROQ',model:'llama-sibling'}]
  setRanking('CHAT',models)
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    return jsonResponse({error:typed?{message:'Quota exceeded',code:'insufficient_quota'}:{message:'insufficient_quota'}},429)
  }) as any
  await expect(textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).rejects.toThrow()
  expect(sent).toEqual([models[0].model])
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:GROQ:'))).toEqual([])
  expect(failoverEvents[0]).toMatchObject({provider:'GROQ',failureKind:'NO_BALANCE',cooldownScope:'NONE',detail:{errorCode:'INSUFFICIENT_QUOTA'}})
})

test('B1 v2 honors five-minute Retry-After even for explicit native API-key spend cap', async () => {
  process.env.OPENAI_API_KEY='sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  setRanking('CHAT',[{provider:'OPENAI',model:'gpt-4o-mini'}])
  globalThis.fetch=mock(async(url:string)=>{
    if (!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    return new Response(JSON.stringify({error:{message:'Quota exceeded',code:'api_key_spend_limit_exceeded'}}),{status:429,headers:{'Content-Type':'application/json','Retry-After':'300'}})
  }) as any
  await expect(textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).rejects.toThrow()
  const until=Date.parse(JSON.parse(values.get('AI_COOLDOWN:OPENAI:1')!).until)-Date.now()
  expect(until).toBeGreaterThan(290_000)
  expect(until).toBeLessThanOrEqual(300_000)
})

test('B1 v2 19 failed model attempts then invalid JSON at dispatch 20 never sends repair 21', async () => {
  process.env.GROQ_API_KEY='gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  const models=Array.from({length:123},(_,i)=>({provider:'GROQ',model:'llama-fixture-'+i}))
  setRanking('CHAT',models)
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected mock URL '+String(url))
    const model=JSON.parse(String(init?.body)).model
    sent.push(model)
    if(sent.length<=19)return jsonResponse({error:{message:'Rate limit per model '+model}},429)
    return jsonResponse({choices:[{message:{content:'not json'}}]})
  }) as any
  await expect(textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).rejects.toThrow('CHAT_ROUTE_ATTEMPT_LIMIT')
  expect(sent).toHaveLength(20)
  expect(new Set(sent).size).toBe(20)
  expect([...values.keys()].filter(k=>k.includes(models[19].model)&&k.startsWith('AI_COOLDOWN:'))).toHaveLength(0)
})

function setupScopedB2() {
  process.env.AUTH_SECRET='fixture-only-hmac-secret-1234567890'
  const keys=['sk-fixture-p1-a','sk-fixture-p1-b','sk-fixture-unknown','sk-fixture-p2']
  values.set('OPENAI_API_KEYS',keys.join(','))
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  const model='gpt-4o-mini'
  setRanking('CHAT',[{provider:'OPENAI',model}])
  values.set('AI_AUTO_READINESS:OPENAI:'+model,readyFixture(...keys))
  const credentials=keys.map((key,i)=>quotaCredential('OPENAI','https://api.openai.com/v1',key,i+1))
  const group=(id:string,scope:QuotaGroup['scope'],credentialIds:string[]):QuotaGroup=>({id,provider:'OPENAI',scope,label:'fixture',provenance:'declared',credentialIds})
  const p1=group('00000000-0000-4000-8000-000000000001','project',[credentials[0].id,credentials[1].id]),p2=group('00000000-0000-4000-8000-000000000002','project',[credentials[3].id]),org=group('00000000-0000-4000-8000-000000000003','organization',[credentials[0].id,credentials[1].id,credentials[3].id])
  values.set(AI_QUOTA_IDENTITY_SETTING,JSON.stringify({version:1,groups:[p1,p2,org]}))
  return {keys,p1,p2,org,request:{system:'fixture',history:[{role:'user' as const,text:'synthetic'}],purpose:'CHAT' as const,deadlineMs:Date.now()+80_000}}
}
test('B2 native project cap uses explicitly independent project, skips sibling and unknown, persists only scoped pool', async()=>{
  const {keys,p1,p2,org,request}=setupScopedB2()
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if(!String(url).endsWith('/responses'))throw Error('unexpected fixture call')
    const key=new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'';sent.push(key)
    if(key===keys[0])return new Response(JSON.stringify({error:{message:'Project spend limit exceeded',code:'project_spend_limit_exceeded'}}),{status:429,headers:{'Content-Type':'application/json','retry-after':'600'}})
    if(key!==keys[3])throw Error('wrong quota identity')
    return jsonResponse({output_text:'{"ok":true}'})
  }) as any
  expect(await textAi.textAiCompleteJson(request)).toBe('{"ok":true}')
  expect(sent).toEqual([keys[0],keys[3]])
  expect(JSON.parse(values.get(quotaPoolCooldownKey(p1))||'{}').until-Date.now()).toBeGreaterThan(590_000)
  expect(values.has(quotaPoolCooldownKey(p2))).toBe(false);expect(values.has(quotaPoolCooldownKey(org))).toBe(false)
  expect(failoverEvents[0]).toMatchObject({provider:'OPENAI',cooldownScope:'DECLARED_POOL',detail:{errorCode:'PROJECT_SPEND_LIMIT_EXCEEDED',scope:'project',provenance:'declared-pool+typed-upstream'}})
  // Across requests an unknown route is still not proven independent; only
  // a different declared project may continue while the pool cooldown lives.
  textAi.__resetTextAiStateForTests();sent.length=0
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');const key=new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'';sent.push(key);return jsonResponse({output_text:'{"ok":true}'})}) as any
  expect(await textAi.textAiCompleteJson(request)).toBe('{"ok":true}');expect(sent).toEqual([keys[3]])
})
test('B2 organization cap prevents rotation into another declared project of the same organization',async()=>{
  const {keys,p1,org,request}=setupScopedB2();const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');sent.push(new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'');return jsonResponse({error:{message:'Organization spend limit exceeded',code:'organization_spend_limit_exceeded'}},429)}) as any
  await expect(textAi.textAiCompleteJson(request)).rejects.toThrow();expect(sent).toEqual([keys[0]]);expect(values.has(quotaPoolCooldownKey(org))).toBe(true);expect(values.has(quotaPoolCooldownKey(p1))).toBe(false);expect(JSON.parse(values.get('AI_AUTO_READINESS:OPENAI:gpt-4o-mini')!).state).toBe('READY')
})
test('B2 missing scope remains B1 provider-stop, even when groups exist',async()=>{
  const {keys,p1,request}=setupScopedB2();const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');sent.push(new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'');return jsonResponse({error:{message:'Insufficient quota',code:'insufficient_quota'}},429)}) as any
  await expect(textAi.textAiCompleteJson(request)).rejects.toThrow();expect(sent).toEqual([keys[0]]);expect(values.has(quotaPoolCooldownKey(p1))).toBe(false)
})

for (const status of [402,503]) test(`B1 explicit stop header on HTTP ${status} does not retry any sibling of the stopped provider`,async()=>{
  process.env.GROQ_API_KEY='gsk-test-key'
  process.env.OPENAI_API_KEY='sk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1');values.set('AI_PAID_USAGE_MODE','off');values.set('AI_TEXT_PROVIDER','GROQ')
  const models=[{provider:'GROQ',model:'llama-first'},{provider:'GROQ',model:'llama-sibling'},{provider:'OPENAI',model:'gpt-4o-mini'}]
  setRanking('CHAT',models)
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if(!String(url).endsWith('/responses')&&!String(url).endsWith('/chat/completions'))throw Error('fixture URL')
    sent.push(JSON.parse(String(init?.body)).model)
    if(String(url).includes('api.groq.com'))return new Response(JSON.stringify({error:{message:'synthetic rejection'}}),{status,headers:{'x-should-retry':'false'}})
    return jsonResponse({output_text:'{"ok":true}'})
  }) as any
  expect(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).toBe('{"ok":true}')
  expect(sent).toEqual([models[0].model,models[2].model])
  expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:GROQ:'))).toEqual([])
  expect(failoverEvents[0]).toMatchObject({provider:'GROQ',cooldownScope:'NONE',detail:{errorCode:'UPSTREAM_STOP_RETRY'}})
})

test('B2 typed project scope with explicit stop persists pool but does not retry this provider in this request',async()=>{
  const {keys,p1,request}=setupScopedB2();const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');sent.push(new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'');return new Response(JSON.stringify({error:{message:'Project spend limit exceeded',code:'project_spend_limit_exceeded'}}),{status:429,headers:{'x-should-retry':'false','retry-after':'600'}})}) as any
  await expect(textAi.textAiCompleteJson(request)).rejects.toThrow()
  expect(sent).toEqual([keys[0]])
  expect(JSON.parse(values.get(quotaPoolCooldownKey(p1))||'{}').until-Date.now()).toBeGreaterThan(590_000)
  expect(failoverEvents[0]).toMatchObject({provider:'OPENAI',cooldownScope:'DECLARED_POOL',detail:{errorCode:'PROJECT_SPEND_LIMIT_EXCEEDED'}})
  // The instruction was about this request. The durable pool evidence stays
  // scoped and a subsequent, explicitly independent project is allowed.
  textAi.__resetTextAiStateForTests();sent.length=0
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');sent.push(new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'');return jsonResponse({output_text:'{"ok":true}'})}) as any
  expect(await textAi.textAiCompleteJson(request)).toBe('{"ok":true}')
  expect(sent).toEqual([keys[3]])
})

for(const [status,message] of [[429,'Account quota exhausted per day'],[429,'Rate limit exceeded for this account'],[429,'Rate limit exceeded for this account while using gpt-4o-mini'],[402,'No credits remaining for this account. Add credits to continue.']] as const)test(`AUTO ambiguous account-level cap (${status}) does not rotate unverified sibling credentials`,async()=>{
  const {keys,request}=setupScopedB2();values.delete(AI_QUOTA_IDENTITY_SETTING)
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');sent.push(new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'');return new Response(JSON.stringify({error:{message}}),{status,headers:{'retry-after':'60'}})}) as any
  await expect(textAi.textAiCompleteJson(request)).rejects.toThrow()
  expect(sent).toEqual([keys[0]])
  expect(values.has('AI_COOLDOWN:OPENAI:1')).toBe(true)
  expect(values.has('AI_COOLDOWN:OPENAI:2')).toBe(false)
  const until=Date.parse(JSON.parse(values.get('AI_COOLDOWN:OPENAI:1')!).until)-Date.now()
  expect(until).toBeGreaterThan(50_000);expect(until).toBeLessThanOrEqual(60_000)
})

test('bounded AUTO B2 distinct organization is not independent when both credentials explicitly share an account',async()=>{
  const {keys,p1,p2,org,request}=setupScopedB2();const credentials=keys.map((key,i)=>quotaCredential('OPENAI','https://api.openai.com/v1',key,i+1))
  const o1:QuotaGroup={...org,credentialIds:[credentials[0].id,credentials[1].id]},o2:QuotaGroup={...org,id:'00000000-0000-4000-8000-000000000004',credentialIds:[credentials[3].id]}
  const shared:QuotaGroup={...org,id:'00000000-0000-4000-8000-000000000005',scope:'account',credentialIds:[credentials[0].id,credentials[3].id]}
  values.set(AI_QUOTA_IDENTITY_SETTING,JSON.stringify({version:1,groups:[p1,p2,o1,o2,shared]}))
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/responses'))throw Error('fixture');sent.push(new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i,'')||'');return jsonResponse({error:{message:'Organization spend limit exceeded',code:'organization_spend_limit_exceeded'}},429)}) as any
  await expect(textAi.textAiCompleteJson(request)).rejects.toThrow()
  expect(sent).toEqual([keys[0]])
  expect(values.has(quotaPoolCooldownKey(o1))).toBe(true)
  expect(values.has(quotaPoolCooldownKey(o2))).toBe(false)
  expect(values.has(quotaPoolCooldownKey(shared))).toBe(false)
})


test('bounded CHAT model subscription remains confined despite top-up wording',async()=>{
  process.env.GROQ_API_KEY='gsk-test-key';values.set('AI_AUTO_MODE_ENABLED','1');values.set('AI_PAID_USAGE_MODE','off');values.set('AI_TEXT_PROVIDER','GROQ')
  const models=['llama-first','llama-sibling'];setRanking('CHAT',models.map(model=>({provider:'GROQ',model})))
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{if(!String(url).endsWith('/chat/completions'))throw Error('fixture');sent.push(JSON.parse(String(init?.body)).model);return sent.length===1?jsonResponse({error:{message:'This model requires a subscription. Insufficient account credits, please top up.'}},402):jsonResponse({choices:[{message:{content:'{"ok":true}'}}]})}) as any
  expect(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80_000})).toBe('{"ok":true}')
  expect(sent).toEqual(models);expect(values.has('AI_COOLDOWN:GROQ:1')).toBe(false)
  expect(values.has('AI_COOLDOWN:GROQ:1:'+models[0])).toBe(true)
})

test('bounded CHAT explicit account detection keeps per-model wording and non-bounded scope unchanged',()=>{
  const classify=textAi.classifyRateLimitScope
  expect(classify('gpt-4o-mini','Rate limit exceeded for this account while using gpt-4o-mini',429,true,true)).toBe('key')
  expect(classify('gpt-4o-mini','Rate limit exceeded for this account while using gpt-4o-mini',429,true,false)).toBe('model')
  expect(classify('gpt-4o-mini','Rate limit exceeded per model for this account on gpt-4o-mini',429,true,true)).toBe('model')
  expect(classify('gpt-4o-mini','Rate limit exceeded on model gpt-4o-mini; please check account settings',429,true,true)).toBe('model')
})

test('explicit account allowance takes priority only in bounded CHAT and admin connection tests',()=>{
  const model='free/glm-5.3'
  for(const owner of ['this','the','your']) {
    const message='Rate limit exceeded. Max 5 requests per minute for '+owner+' account. Retry in 17s. Model: '+model
    expect(textAi.classifyRateLimitScope(model,message,429,true,true)).toBe('key')
    expect(textAi.classifyRateLimitScope(model,message,429,true,false)).toBe('model')
    expect(textAi.accountRateLimitStopMessage({provider:'FIXTURE',model,message,status:429})).toContain('انتظر 17 ثانية')
    const perModel=message.replace('minute for','minute per model for')
    expect(textAi.classifyRateLimitScope(model,perModel,429,true,true)).toBe('model')
    expect(textAi.accountRateLimitStopMessage({provider:'FIXTURE',model,message:perModel,status:429})).toBeNull()
  }
})

const { withCampusChatBudget } = await import('../../src/lib/campus-chat-budget')

test('campus budget: exhaust eligible free before unknown, preserve paid gates', () => {
  const now = Date.now()
  const readiness = { state: 'READY' as const, source: 'task' as const, at: now - 100, until: now + 60000 }
  const rows: import('../../src/lib/ai-auto-mode').AutoCandidate[] = [
    { provider: 'GROQ', model: 'f1', costTier: 'free' as const, readiness },
    { provider: 'GROQ', model: 'f2', costTier: 'free' as const, readiness },
    { provider: 'OPENAI', model: 'u', costTier: 'unknown' as const, readiness, availability: 'worked' as const },
    { provider: 'OPENAI', model: 'p', costTier: 'paid' as const, readiness },
  ]
  const order = (critical: boolean) => autoMode.autoBatches(['OPENAI','GROQ'], rows,
    critical ? 'critical_first' : 'off', critical, null, 1, undefined, true).flatMap(b => b.models)
  console.log('order', order(false))
  expect(order(true)[0]).toBe('p')
  expect(order(false)).toEqual(['f1','f2','u'])
  delete rows[2].availability
  expect(order(false)).toEqual(['f1','f2','u'])
})

function stageFixture(successAt: number) {
  process.env.GROQ_API_KEY = 'gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_TEXT_PROVIDER','GROQ')
  values.set('AI_PAID_USAGE_MODE','off')
  setRanking('CHAT', Array.from({length:24},(_,i)=>({provider:'GROQ',model:'llama-fixture-'+i})))
  let sends = 0
  globalThis.fetch = mock(async () => jsonResponse({choices:[{message:{
    content: ++sends === successAt ? '{"ok":true}' : 'not json',
  }}]})) as any
  const stage = () => textAi.textAiCompleteJson({ system:'fixture', history:[{role:'user',text:'synthetic'}],
    purpose:'CHAT', deadlineMs:Date.now()+80000 })
  return { stage, count: () => sends }
}

test('campus budget: review and JSON repair share remaining slot', async () => {
  const {stage, count} = stageFixture(19)
  await withCampusChatBudget(Date.now()+80000, async () => {
    expect(JSON.parse(await stage())).toEqual({ok:true})
    expect(count()).toBe(19)
    await expect(stage()).rejects.toThrow()
    console.log('total sends', count())
    expect(count()).toBe(20)
    await expect(stage()).rejects.toThrow()
    expect(count()).toBe(20)
  })
})

test('campus budget: later stage cannot extend deadline, next request independent', async () => {
  const {stage, count} = stageFixture(1)
  await withCampusChatBudget(Date.now()-1, async () => {
    await stage().catch(()=>null)
    console.log('expired sends', count())
    expect(count()).toBe(0)
  })
  await withCampusChatBudget(Date.now()+80000, stage)
  expect(count()).toBe(1)
})

test('campus budget: explicit stop survives stage transition', async () => {
  process.env.OPENAI_API_KEY='sk-test-key'
  process.env.GROQ_API_KEY='gsk-test-key'
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  values.set('AI_TEXT_PROVIDER','OPENAI')
  values.set('AI_PROVIDER_FALLBACK_ORDER','OPENAI,GROQ')
  const first='gpt-4o-mini', second='gpt-4.1-mini', backup='llama-3.3-70b-versatile'
  setRanking('CHAT',[{provider:'OPENAI',model:first},{provider:'OPENAI',model:second},{provider:'GROQ',model:backup}])
  const sent:string[]=[]
  globalThis.fetch=mock(async(url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')&&!String(url).endsWith('/responses')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    if (String(url).includes('api.openai.com')) return new Response(JSON.stringify({error:{message:'Rate limit',code:'rate_limit_exceeded'}}),{status:429,headers:{'Content-Type':'application/json','x-should-retry':'false','retry-after':'5'}})
    return jsonResponse({choices:[{message:{content:'{"ok":true}'}}]})
  }) as any
  const stage = () => textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+80000})
  await withCampusChatBudget(Date.now()+80000, async () => {
    await stage()
    await stage()
  })
  console.log('stop trace', sent)
  expect(sent).toEqual([first,backup,backup])
})

test('campus budget: provider limit persists even when later stage omits it', async () => {
  const {stage, count} = stageFixture(1)
  await withCampusChatBudget(Date.now()+80000, async () => {
    await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],
      purpose:'CHAT',deadlineMs:Date.now()+80000,maxProviderModels:{GROQ:1}})
    await stage().catch(()=>null)
    console.log('provider sends', count())
    expect(count()).toBe(1)
  })
})
