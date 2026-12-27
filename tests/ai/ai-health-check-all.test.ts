/// <reference types="bun-types" />
import { solveRequest } from './probe-answer-fixture'
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { keyHashForRateLimit } from '../../src/lib/secret-crypto'

const values = new Map<string, string>()
const originalFetch = globalThis.fetch
const originalEnv: Record<string, string | undefined> = {
  APINEX_API_KEYS: process.env.APINEX_API_KEYS,
  GROQ_API_KEYS: process.env.GROQ_API_KEYS,
  MISTRAL_API_KEYS: process.env.MISTRAL_API_KEYS,
}

const db: any = {
  aiUsageLog: { create: async () => ({}) },
  user: { findUnique: async () => null },
  keyRateWindow: {
    upsert: async () => ({}),
    findUnique: async () => ({ count: 1 }),
  },
  setting: {
    findMany: async () => [],
    findUnique: async () => null,
    upsert: async () => ({}),
  },
}

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => values.get(key) || '' }))

const textAi = await import('../../src/lib/text-ai')
const { readinessKeyScope, verdict } = await import('../../src/lib/ai-auto-readiness')

function makeStore(backing: Map<string, string>) {
  return {
    async read(keys: string[]) {
      return Object.fromEntries(keys.map((key) => [key, backing.get(key) || '']))
    },
    async write(key: string, value: string) {
      backing.set(key, value)
    },
    async compareAndSet(key: string, expected: string, value: string) {
      if ((backing.get(key) || '') !== expected) return false
      backing.set(key, value)
      return true
    },
    async delete(key: string) {
      backing.delete(key)
    },
    async scan(prefix: string) {
      return Object.fromEntries([...backing.entries()].filter(([key]) => key.startsWith(prefix)))
    },
    async increment(key: string, amount: number) {
      const next = (Number(backing.get(key) || 0) || 0) + amount
      backing.set(key, String(next))
      return next
    },
  }
}

const store = makeStore(values)

const GROQ_MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768']
const MISTRAL_MODELS = ['mistral-large-latest', 'mistral-small-latest', 'open-mistral-7b']

function configureThreeProviders() {
  process.env.APINEX_API_KEYS = 'test-apinex-key'
  process.env.GROQ_API_KEYS = 'test-groq-key'
  process.env.MISTRAL_API_KEYS = 'test-mistral-key'
  values.set('APINEX_TEXT_MODEL', 'free/deepseek-v4.1-flash')
  values.set('APINEX_BASE_URL', 'https://api.apinex.bond/v1')
  values.set('GROQ_TEXT_MODEL', GROQ_MODELS[0])
  values.set('MISTRAL_TEXT_MODEL', MISTRAL_MODELS[0])
}

function mockProviderFetch() {
  globalThis.fetch = mock(async (url: string | URL | Request) => {
    const urlText = String(url)
    if (urlText.endsWith('/chat/completions')) {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (urlText.includes('api.groq.com') && urlText.endsWith('/models')) {
      return new Response(JSON.stringify({ data: GROQ_MODELS.map((id) => ({ id, object: 'model' })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (urlText.includes('api.mistral.ai') && urlText.endsWith('/models')) {
      return new Response(JSON.stringify({ data: MISTRAL_MODELS.map((id) => ({ id, object: 'model' })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (urlText.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    throw new Error(`unexpected fetch: ${urlText}`)
  }) as any
}

beforeEach(() => {
  values.clear()
  globalThis.fetch = originalFetch
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
})

afterAll(() => {
  globalThis.fetch = originalFetch
  textAi.__setTextAiSettingStoreForTests(null)
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('text-ai-check-all cost guard', () => {
  test('unpriced inventory remains visible without generative calls', async () => {
    configureThreeProviders()
    mockProviderFetch()

    const result = await textAi.textAiCheckAllModelHealth({ maxMs: 30_000 })

    expect(result.checked).toBe(0)
    const byProvider = new Map<string, string[]>()
    for (const row of result.results) {
      const list = byProvider.get(row.provider) || []
      list.push(row.model)
      byProvider.set(row.provider, list)
    }
    expect([...byProvider.keys()].sort()).toEqual(['APINEX', 'GROQ', 'MISTRAL'])
    expect(byProvider.get('APINEX')).toHaveLength(3)
    expect(byProvider.get('GROQ')).toEqual(GROQ_MODELS)
    expect(byProvider.get('MISTRAL')).toEqual(MISTRAL_MODELS)
    expect(byProvider.get('APINEX')).toContain('free/deepseek-v4.1-flash')
    expect(byProvider.get('GROQ')).toContain(GROQ_MODELS[0])
    expect(byProvider.get('MISTRAL')).toContain(MISTRAL_MODELS[0])
    expect(result.results.every((row) => row.skipped === 'COST_NOT_PROVEN')).toBe(true)
    expect((globalThis.fetch as any).mock.calls.filter((args: any[]) => String(args[0]).endsWith('/chat/completions'))).toHaveLength(0)
    expect((await textAi.textAiFreeModelsForProvider('GROQ')).models).toContain(GROQ_MODELS[0])
  })

  test('the same scheduled catalog fetch persists unpriced and unavailable inventory without generative calls', async () => {
    process.env.GROQ_API_KEYS = 'inventory-test-key'
    process.env.APINEX_API_KEYS = ''
    process.env.MISTRAL_API_KEYS = ''
    values.set('AI_TEXT_PROVIDER','GROQ')
    values.set('AI_ROUTER_POLICY','fallback_only')
    values.set('GROQ_TEXT_MODEL','llama-alpha-model')
    let reads=0, generations=0, failed=false
    globalThis.fetch=mock(async (url: string | URL | Request) => {
      if(String(url).endsWith('/models')) {
        reads++
        return failed ? new Response('failed',{status:503}) : Response.json({data:[
          {id:'llama-alpha-model'},{id:'llama-beta-model',pricing:{prompt:1,completion:2},online:false},
          {id:'llama-gamma-model'}
        ]})
      }
      generations++;throw Error('generative call forbidden')
    }) as any
    const first=await textAi.textAiCheckAllModelHealth({maxMs:40_000,scheduled:true})
    expect(first.checked).toBe(0)
    expect(first.inventorySave).toBe('saved')
    const before=await textAi.textAiInventorySnapshot('GROQ')
    expect(before?.models.map(x=>[x.model,x.price,x.available])).toEqual([['llama-alpha-model','unknown',null],['llama-beta-model','paid',false],['llama-gamma-model','unknown',null]])
    failed=true
    const second=await textAi.textAiCheckAllModelHealth({maxMs:40_000,scheduled:true})
    expect(second.checked).toBe(0)
    expect(await textAi.textAiInventorySnapshot('GROQ')).toEqual(before)
    expect(reads).toBe(2)
    expect(generations).toBe(0)
  })

  test('a routing discovery never waits for the passive inventory write', async () => {
    process.env.GROQ_API_KEYS='synthetic-discovery-key'
    values.set('AI_TEXT_PROVIDER','GROQ')
    let release!: () => void
    const gate=new Promise<void>(resolve=>{ release=resolve })
    let writeStarted=false, fetched=0
    textAi.__setTextAiSettingStoreForTests({...store,compareAndSet:async(key,expected,next)=>{
      if(key.startsWith('AI_TEXT_INVENTORY:')) {writeStarted=true;await gate}
      return store.compareAndSet(key,expected,next)
    }})
    globalThis.fetch=mock(async(url: string|URL|Request)=>{
      expect(String(url)).toEndWith('/models')
      fetched++
      return Response.json({data:[{id:GROQ_MODELS[0],free:true}]})
    }) as any
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const result=await Promise.race([
        textAi.textAiFreeModelsForProvider('GROQ',{forceRefresh:true}),
        new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),150)}),
      ])
      expect(result?.models).toContain(GROQ_MODELS[0])
      expect(writeStarted).toBeTrue()
      expect(fetched).toBe(1)
    } finally {release();if(timer)clearTimeout(timer)}
    await new Promise(resolve=>setTimeout(resolve,0))
    expect((await textAi.textAiInventorySnapshot('GROQ'))?.models[0].model).toBe(GROQ_MODELS[0])
  })

  test('explicit provider scope does not override missing cost evidence', async () => {
    configureThreeProviders()
    mockProviderFetch()

    const result = await textAi.textAiCheckAllModelHealth({ maxMs: 30_000, provider: 'GROQ', models: GROQ_MODELS })
    expect(result.checked).toBe(0)
    expect(result.results.map((row) => row.provider)).toEqual(['GROQ', 'GROQ', 'GROQ'])
    expect(result.results.map((row) => row.model)).toEqual(GROQ_MODELS)
    expect(result.results.every(row => row.skipped === 'COST_NOT_PROVEN')).toBe(true)
  })

  test('only source-proven free rows call the model, and health stays bound to its actual key', async () => {
    process.env.GROQ_API_KEYS = 'health-test-key-a'
    const calls: string[] = []
    const auths: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url)
      calls.push(path)
      auths.push(String((init?.headers as Record<string, string> | undefined)?.Authorization || ''))
      if (path.endsWith('/models')) return new Response(JSON.stringify({ data: [
        { id: GROQ_MODELS[0], object: 'model', free: true },
        { id: GROQ_MODELS[1], object: 'model', free: true, pricing: { prompt: '0.01', completion: '0' } },
        { id: GROQ_MODELS[2], object: 'model' },
      ] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.endsWith('/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      throw new Error(`unexpected fetch: ${path}`)
    }) as any

    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models: GROQ_MODELS })
    expect(result.checked).toBe(1)
    expect(calls.filter(path => path.endsWith('/chat/completions'))).toHaveLength(1)
    expect(auths[calls.findIndex(path => path.endsWith('/models'))]).toBe('Bearer health-test-key-a')
    expect(auths[calls.findIndex(path => path.endsWith('/chat/completions'))]).toBe('Bearer health-test-key-a')
    expect(result.results[0].ok).toBe(true)
    expect(result.results.slice(1).every(row => row.skipped === 'COST_NOT_PROVEN')).toBe(true)
    expect(textAi.__testHealthFreeEvidenceFromCatalogForTests({ free: true, pricing: { prompt: 0.01, completion: 0 } })).toBeUndefined()
    const saved = JSON.parse(values.get(`AI_MODEL_HEALTH:GROQ:${GROQ_MODELS[0]}`) || '{}')
    expect(saved.checkedAt).toBeTruthy()
    expect(saved.catalogCheckedAt).toBeTruthy()
    expect(saved.freeEvidence).toBe('free_flag')
    expect(saved.keyScope).toBeTruthy()
    expect(saved.keyFingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(saved)).not.toContain('health-test-key-a')
    expect([...values.keys()].some(key => key.startsWith('AI_AUTO_READINESS:'))).toBe(false)
    const snapshot = await textAi.textAiModelHealthSnapshot()
    const visible = snapshot.find(row => row.provider === 'GROQ' && row.model === GROQ_MODELS[0])
    expect(visible?.health?.ok).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain('keyFingerprint')
    expect(JSON.stringify(snapshot)).not.toContain('keyScope')

    process.env.GROQ_API_KEYS = 'health-test-key-b'
    const afterKeyChange = await textAi.textAiModelHealthSnapshot()
    expect(afterKeyChange.find(row => row.provider === 'GROQ' && row.model === GROQ_MODELS[0])?.health).toBeNull()
  })

  const healthModel = GROQ_MODELS[0]
  const readinessKey = `AI_AUTO_READINESS:GROQ:${healthModel}`
  const response = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 })
  const freeCatalog = () => new Response(JSON.stringify({ data: [{ id: healthModel, object: 'model', free: true }] }), { status: 200 })
  function setupAutoHealth() {
    process.env.GROQ_API_KEYS = 'test-current-health-key'
    values.set('AI_AUTO_MODE_ENABLED', 'true')
    return readinessKeyScope(['test-current-health-key'])!
  }

  describe('pinned health generation respects router blocks', () => {
    const keys = ['synthetic-health-a', 'synthetic-health-b']
    const models = GROQ_MODELS.slice(0, 2)
    const block = (key: string, reason: string) => JSON.stringify({ until: new Date(Date.now() + 60_000).toISOString(), reason, keyFp: createHash('sha256').update(key).digest('hex').slice(0, 10) })
    function setup(keyList: string[], onCatalog?: () => void) {
      process.env.GROQ_API_KEYS = keyList.join(',')
      values.set('AI_AUTO_MODE_ENABLED', 'true')
      values.set('AI_PAID_USAGE_MODE', 'off')
      const calls: Array<{ catalog: boolean; key: string | null; model?: string }> = []
      globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization')
        if (String(url).endsWith('/models')) {
          calls.push({ catalog: true, key: auth })
          onCatalog?.()
          return Response.json({ data: models.map(id => ({ id, free: true })) })
        }
        if (String(url).endsWith('/chat/completions')) {
          calls.push({ catalog: false, key: auth, model: JSON.parse(String(init?.body)).model })
          return response(solveRequest(init))
        }
        throw new Error('unexpected mock fetch')
      }) as any
      return calls
    }

    for (const prefix of ['AI_COOLDOWN', 'AI_NO_BALANCE']) {
      test(`does not generate when every key has ${prefix}`, async () => {
        const calls = setup(keys)
        keys.forEach((key, index) => values.set(`${prefix}:GROQ:${index + 1}`, block(key, prefix)))
        const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
        expect(calls.filter(call => call.catalog)).toHaveLength(1)
        expect(calls.filter(call => !call.catalog)).toHaveLength(0)
        expect(result.checked).toBe(0)
        expect(result.results.map(row => row.skipped)).toEqual(['ACTIVE_BLOCK','ACTIVE_BLOCK'])
        expect([...values.keys()].some(name => name.startsWith('AI_AUTO_READINESS:'))).toBe(false)
      })
    }

    test('uses the catalog-pinned clean sibling key without extra calls', async () => {
      const calls = setup(keys)
      values.set('AI_NO_BALANCE:GROQ:1', block(keys[0], 'account balance'))
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
      expect(result.checked).toBe(2)
      expect(calls.map(call => call.key)).toEqual(Array(3).fill(`Bearer ${keys[1]}`))
    })

    test('blocks only the cooled model on an authorized single key', async () => {
      const calls = setup([keys[0]])
      values.set(`AI_COOLDOWN:GROQ:1:${models[0]}`, block(keys[0], 'model cooling'))
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
      expect(result.checked).toBe(1)
      expect(calls.filter(call => !call.catalog).map(call => call.model)).toEqual([models[1]])
      expect(result.results[0].skipped).toBe('ACTIVE_BLOCK')
    })

    test('checks a fresh key block written during catalog discovery', async () => {
      const calls = setup(keys, () => values.set('AI_COOLDOWN:GROQ:1', block(keys[0], 'new block')))
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
      expect(result.checked).toBe(0)
      expect(calls.filter(call => !call.catalog)).toHaveLength(0)
      expect(calls.filter(call => call.catalog)).toHaveLength(1)
    })

    test('checks the pinned key subscription block and leaves its other model eligible', async () => {
      const calls = setup(keys)
      values.set(`AI_COOLDOWN:GROQ:1:auto-subscription:${keyHashForRateLimit(keys[0])}:${models[0]}`, block(keys[0], 'model subscription'))
      // Both keys have a model-specific block, so discovery uses its existing
      // first-key fallback. Only the unblocked model can be generated on A.
      values.set(`AI_COOLDOWN:GROQ:2:${models[1]}`, block(keys[1], 'model cooling'))
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
      expect(result.checked).toBe(1)
      expect(calls.filter(call => !call.catalog)).toEqual([{ catalog: false, key: `Bearer ${keys[0]}`, model: models[1] }])
      expect(result.results[0].skipped).toBe('ACTIVE_BLOCK')
    })

    test('skips a dead model and ignores cooldown from a replaced key', async () => {
      const calls = setup([keys[0]])
      values.set(`AI_MODEL_DEAD:GROQ:${models[0]}`, block(keys[0], 'model gone'))
      values.set('AI_COOLDOWN:GROQ:1', block('former-key', 'old credential'))
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
      expect(result.checked).toBe(1)
      expect(calls.filter(call => !call.catalog).map(call => call.model)).toEqual([models[1]])
    })

    test('fails closed when fresh cooldown state cannot be read', async () => {
      const calls = setup([keys[0]])
      textAi.__setTextAiSettingStoreForTests({ ...store, async read(names: string[]) {
        if (names.some(name => name.startsWith('AI_COOLDOWN:'))) throw new Error('unavailable state')
        return store.read(names)
      } })
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', models })
      expect(result.checked).toBe(0)
      expect(result.results.map(row => row.skipped)).toEqual(['READINESS_UNAVAILABLE', 'READINESS_UNAVAILABLE'])
      expect(calls.filter(call => !call.catalog)).toHaveLength(0)
    })
  })

  test('a failed rediscovery may recover old inventory but authorizes zero generative requests', async () => {
    process.env.GROQ_API_KEYS = 'test-current-health-key'
    let discoveryOk = true
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) return discoveryOk ? freeCatalog() : new Response('unavailable', { status: 503 })
      if (String(url).endsWith('/chat/completions')) { generations++; return response('ok') }
      throw new Error('unexpected fetch')
    }) as any
    expect((await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })).checked).toBe(1)
    discoveryOk = false
    const second = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(second.checked).toBe(0)
    expect(second.results[0].skipped).toBe('COST_NOT_PROVEN')
    expect(generations).toBe(1)
  })

  test('a key change during a real catalog fetch does not authorize generation on the old or new key', async () => {
    process.env.GROQ_API_KEYS = 'test-current-health-key'
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) {
        process.env.GROQ_API_KEYS = 'test-rotated-health-key'
        return freeCatalog()
      }
      if (String(url).endsWith('/chat/completions')) { generations++; return response('ok') }
      throw new Error('unexpected fetch')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(result.checked).toBe(0)
    expect(result.results[0].skipped).toBe('KEY_CHANGED')
    expect(generations).toBe(0)
  })

  test('a successful CHAT challenge reuses one generative call and records only current CHAT evidence', async () => {
    const keyScope = setupAutoHealth()
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (String(url).endsWith('/chat/completions')) {
        generations++
        expect(String(init?.body)).not.toContain('Reply ONLY as JSON')
        expect(String(init?.body)).not.toContain('اكتب: ok')
        return response('Hello! How can I help?')
      }
      throw new Error('unexpected fetch')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(result.checked).toBe(1)
    expect(generations).toBe(1)
    expect(result.results[0]).toMatchObject({ ok: true, chatChallengePassed: true })
    const saved = JSON.parse(values.get(readinessKey) || '{}')
    expect(saved.state).toBe('READY')
    expect(saved.source).toBe('health')
    expect(saved.keyScope).toBe(keyScope)
    expect(saved.checks).toEqual({ CHAT: saved.at })
    expect(saved.checks.CHAT).toBeGreaterThan(0)
    expect(JSON.stringify(result)).not.toContain('keyFingerprint')
  })

  test('ordinary nonempty AUTO text proves CHAT without changing ANALYSIS evidence', async () => {
    const keyScope = setupAutoHealth()
    const at = Date.now() - 500
    values.set(readinessKey, JSON.stringify({ ...verdict('READY', 'task', at, undefined, keyScope), checks: { CHAT: at, ANALYSIS: at } }))
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (String(url).endsWith('/chat/completions')) { generations++; return response('ok') }
      throw new Error('unexpected fetch')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(generations).toBe(1)
    expect(result.results[0]).toMatchObject({ ok: true, chatChallengePassed: true })
    const updated = JSON.parse(values.get(readinessKey) || '{}')
    expect(updated.checks.CHAT).toBeGreaterThan(at)
    expect(updated.checks.ANALYSIS).toBe(at)
  })

  test('active quota and payment block do not run a health challenge or mutate readiness', async () => {
    const keyScope = setupAutoHealth()
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (String(url).endsWith('/chat/completions')) { generations++; return response(solveRequest(init)) }
      throw new Error('unexpected fetch')
    }) as any
    for (const state of ['PAYMENT_REQUIRED', 'QUOTA'] as const) {
      const blocked = JSON.stringify(verdict(state, 'task', Date.now() - 100, undefined, keyScope))
      values.set(readinessKey, blocked)
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
      expect(result.checked).toBe(0)
      expect(result.results[0].skipped).toBe('ACTIVE_BLOCK')
      expect(values.get(readinessKey)).toBe(blocked)
    }
    expect(generations).toBe(0)
  })

  test('concurrent payment block survives the later successful health response', async () => {
    const keyScope = setupAutoHealth()
    let blocked = ''
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (String(url).endsWith('/chat/completions')) {
        generations++
        blocked = JSON.stringify(verdict('PAYMENT_REQUIRED', 'task', Date.now(), undefined, keyScope))
        values.set(readinessKey, blocked)
        return response(solveRequest(init))
      }
      throw new Error('unexpected fetch')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(generations).toBe(1)
    expect(result.results[0].chatChallengePassed).toBe(true)
    expect(values.get(readinessKey)).toBe(blocked)
  })

  test('a failed health check on one key does not revoke the qualified model on another key', async () => {
    const a = 'test-health-key-a', b = 'test-health-key-b'
    process.env.GROQ_API_KEYS = `${a},${b}`
    values.set('AI_AUTO_MODE_ENABLED', 'true')
    values.set('AI_PAID_USAGE_MODE', 'off')
    const keyScope = readinessKeyScope([a, b])!
    const at = Date.now() - 500
    const previous = JSON.stringify({ ...verdict('READY', 'task', at, undefined, keyScope), checks: { CHAT: at } })
    values.set(readinessKey, previous)
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: healthModel, score: 1, costTier: 'free', costEvidence: 'free_flag' }]))
    let failedKey = '', healthCalls = 0, taskCalls = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected fetch')
      const auth = new Headers(init?.headers).get('authorization') || ''
      if (String(init?.body).includes('Say hello in one short plain-text sentence.')) {
        healthCalls++; failedKey = auth
        return Response.json({ error: { message: 'unauthorized' } }, { status: 401 })
      }
      taskCalls++
      if (auth === failedKey) return Response.json({ error: { message: 'unauthorized' } }, { status: 401 })
      return response('{"ok":true}')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(result.results[0].ok).toBe(false)
    expect(healthCalls).toBe(1)
    expect(values.get(readinessKey)).toBe(previous)
    const answer = await textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'synthetic health test', history: [{ role: 'user', text: 'student task' }], deadlineMs: Date.now() + 10000 })
    expect(JSON.parse(answer)).toEqual({ ok: true })
    expect(taskCalls).toBeGreaterThan(0)
  })

  test('fresh catalog and CHAT proof requalify a legacy unknown ranking on a cold worker', async () => {
    setupAutoHealth()
    values.set('AI_PAID_USAGE_MODE', 'off')
    const stale = new Date(Date.now() - 6 * 86400_000).toISOString()
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ purpose: 'CHAT', computedAt: stale, candidates: [
      { provider: 'GROQ', model: healthModel, score: 0.7, costTier: 'unknown', costEvidence: 'unverified', excludedReason: 'COST_NOT_PROVEN' },
      { provider: 'GROQ', model: GROQ_MODELS[1], score: 0.8, costTier: 'unknown', costEvidence: 'unverified', excludedReason: 'COST_NOT_PROVEN' },
    ] }))
    let catalogs = 0, healthCalls = 0, taskCalls = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        catalogs++
        return freeCatalog()
      }
      if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected fetch')
      if (String(init?.body).includes('Say hello in one short plain-text sentence.')) {
        healthCalls++
        return response(solveRequest(init))
      }
      taskCalls++
      return response('{"ok":true}')
    }) as any
    const outcome = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(outcome.results[0]).toMatchObject({ ok: true, chatChallengePassed: true })
    expect(healthCalls).toBe(1)
    expect(JSON.parse(values.get(readinessKey) || '{}').checks.CHAT).toBeGreaterThan(0)
    // A different serverless worker has only persistent settings, no warm
    // discovery cache. The deadline prohibits any additional inline probe.
    textAi.__resetTextAiStateForTests()
    const answer = await textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'synthetic task', history: [{ role: 'user', text: 'student task' }], deadlineMs: Date.now() + 10000 })
    expect(JSON.parse(answer)).toEqual({ ok: true })
    expect(catalogs).toBe(1)
    expect(healthCalls).toBe(1)
    expect(taskCalls).toBe(1)
    expect(JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '{}').candidates).toContainEqual(expect.objectContaining({ provider: 'GROQ', model: GROQ_MODELS[1] }))
  })

  test('fresh paid catalog blocks generation; unpriced catalog permits an unknown trial without inventing cost', async () => {
    for (const row of [{ id: healthModel, pricing: { prompt: 0.01, completion: 0.01 } }, { id: healthModel }]) {
      values.clear()
      textAi.__resetTextAiStateForTests()
      const scope = setupAutoHealth()
      values.set('AI_PAID_USAGE_MODE', 'off')
      values.set('AI_PAID_DAILY_LIMIT_USD', '100')
      values.set('AI_PAID_MONTHLY_LIMIT_USD', '100')
      const at = Date.now() - 1000
      values.set(readinessKey, JSON.stringify({ ...verdict('READY', 'task', at, undefined, scope), checks: { CHAT: at } }))
      values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt: new Date(at).toISOString(), candidates: [
        { provider: 'GROQ', model: healthModel, score: 1, costTier: 'free', costEvidence: 'free_flag' },
      ] }))
      let catalogs = 0, generations = 0
      globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).endsWith('/models')) { catalogs++; return Response.json({ data: [row] }) }
        if (String(url).endsWith('/chat/completions')) { generations++; return response(String(init?.body).includes('Say hello in one short plain-text sentence.') ? solveRequest(init) : '{"ok":true}') }
        throw new Error('unexpected fetch')
      }) as any
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
      const paid = 'pricing' in row
      if (paid) expect(result.results[0].skipped).toBe('PAID_BLOCKED')
      else expect(result.results[0]).toMatchObject({ ok: true, chatChallengePassed: true })
      const saved = JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '{}')
      expect(saved.computedAt).toBe(new Date(at).toISOString())
      expect(saved.candidates[0].costTier).toBe('pricing' in row ? 'paid' : 'unknown')
      expect(saved.candidates[0].costObservedAt).toBeGreaterThan(at)
      textAi.__resetTextAiStateForTests()
      const task = textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 })
      if (paid) await expect(task).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
      else expect(JSON.parse(await task)).toEqual({ ok: true })
      expect(catalogs).toBe(1)
      expect(generations).toBe(paid ? 0 : 2)
      expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:') || key.startsWith('AI_REPORTED_PAID:'))).toBe(false)
      if (paid) expect(JSON.parse(values.get(readinessKey) || '{}').checks.CHAT).toBe(at)
      else expect(JSON.parse(values.get(readinessKey) || '{}').checks.CHAT).toBeGreaterThan(at)
    }
  })

  test('a formerly known paid classification is not promoted by a manual free observation', async () => {
    setupAutoHealth()
    values.set('AI_PAID_USAGE_MODE', 'off')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: healthModel, costTier: 'paid', excludedReason: 'PAID_BLOCKED' }]))
    let catalogs = 0, generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) { catalogs++; return freeCatalog() }
      if (String(url).endsWith('/chat/completions')) { generations++; return response(solveRequest(init)) }
      throw new Error('unexpected fetch')
    }) as any
    const outcome = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(outcome.results[0].skipped).toBe('PAID_BLOCKED')
    expect(JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '[]')[0]).toMatchObject({ costTier: 'paid', excludedReason: 'PAID_BLOCKED' })
    expect(catalogs).toBe(1)
    expect(generations).toBe(0)
    expect(values.has(readinessKey)).toBe(false)
  })

  test('a scoped price update cannot erase unrelated concurrent inventory or survive scope change', async () => {
    setupAutoHealth()
    const oldTime = new Date(Date.now() - 1000).toISOString()
    const rank = { purpose: 'CHAT', computedAt: oldTime, candidates: [
      { provider: 'GROQ', model: healthModel, costEvidence: 'unverified', score: 1 },
    ] }
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify(rank))
    const concurrent = { provider: 'MISTRAL', model: 'another-model', costTier: 'unknown', arbitraryOldField: 'preserved' }
    let collided = false
    const cas = store.compareAndSet.bind(store)
    const concurrentStore = { ...store, async compareAndSet(key: string, expected: string, next: string) {
      if (key === 'AI_AUTO_RANKING:CHAT' && !collided) {
        collided = true
        values.set(key, JSON.stringify({ ...rank, candidates: [...rank.candidates, concurrent] }))
      }
      return cas(key, expected, next)
    } }
    textAi.__setTextAiSettingStoreForTests(concurrentStore)
    let generations = 0
    let catalogs = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) { catalogs++; return freeCatalog() }
      if (String(url).endsWith('/chat/completions')) { generations++; return response(String(init?.body).includes('Say hello in one short plain-text sentence.') ? solveRequest(init) : '{"ok":true}') }
      throw new Error('unexpected fetch')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(result.results[0].chatChallengePassed).toBe(true)
    expect(collided).toBe(true)
    const saved = JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '{}')
    expect(saved.computedAt).toBe(oldTime)
    expect(saved.candidates[1]).toEqual(concurrent)
    expect(saved.candidates[0].costEvidence).toBe('free_flag')
    process.env.GROQ_API_KEYS = 'rotated-synthetic-health-key'
    const newScope = readinessKeyScope(['rotated-synthetic-health-key'])!
    const at = Date.now()
    // Even an independently valid fresh task-purpose record on the new
    // key set cannot reuse the previous set's price observation. A trial
    // remains eligible, but it must be classified unknown, not free.
    values.set(readinessKey, JSON.stringify({ ...verdict('READY', 'task', at, undefined, newScope), checks: { CHAT: at } }))
    textAi.__resetTextAiStateForTests()
    expect((await textAi.textAiAutoMonitoringPolicy([saved.candidates[0]])).inspect(saved.candidates[0], 'CHAT').costTier).toBe('unknown')
    expect(JSON.parse(await textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 }))).toEqual({ ok: true })
    expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:') || key.startsWith('AI_REPORTED_PAID:'))).toBe(false)
    expect(catalogs).toBe(1)
    expect(generations).toBe(2)
  })

  test('older catalog observation cannot undo a newer paid ranking while its request was pending', async () => {
    setupAutoHealth()
    values.set('AI_PAID_USAGE_MODE', 'off')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt: new Date(Date.now() - 1000).toISOString(), candidates: [
      { provider: 'GROQ', model: healthModel, costEvidence: 'unverified', score: 1 },
    ] }))
    let release!: () => void
    let entered!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const start = new Promise<void>(resolve => { entered = resolve })
    let catalogCalls = 0, generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        if (++catalogCalls === 1) { entered(); await wait; return freeCatalog() }
        return Response.json({ data: [{ id: healthModel, pricing: { prompt: 0.01, completion: 0.01 } }] })
      }
      if (String(url).endsWith('/chat/completions')) { generations++; return response(solveRequest(init)) }
      throw new Error('unexpected fetch')
    }) as any
    const older = textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    await start
    await new Promise(resolve => setTimeout(resolve, 5))
    const newer = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(newer.results[0].skipped).toBe('PAID_BLOCKED')
    release()
    await older
    const rank = JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '{}')
    expect(rank.candidates[0].costTier).toBe('paid')
    expect(rank.candidates[0].costEvidence).toBeUndefined()
    // The older successful catalog has populated this worker's memory,
    // but even its pinned background probe must honor durable negative.
    const refresh = await import('../../src/lib/ai-auto-refresh')
    expect(await refresh.callPinnedAutoProbeModel({ ...refresh.taskProbe('CHAT'), provider: 'GROQ', model: healthModel })).toMatchObject({ ok: false, policyBlocked: true })
    textAi.__resetTextAiStateForTests()
    await expect(textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
    expect(catalogCalls).toBe(2)
    expect(generations).toBe(0)
  })

  test('a paid ranking written during final health block-state read prohibits generation', async () => {
    setupAutoHealth()
    values.set('AI_PAID_USAGE_MODE', 'off')
    const at = Date.now() - 1000
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt: new Date(at).toISOString(), candidates: [
      { provider: 'GROQ', model: healthModel, score: 1, costTier: 'free', costEvidence: 'free_flag' },
    ] }))
    let catalogs = 0, generations = 0, changed = false
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) { catalogs++; return freeCatalog() }
      if (String(url).endsWith('/chat/completions')) { generations++; return response(solveRequest(init)) }
      throw Error('unexpected fetch')
    }) as any
    textAi.__setTextAiSettingStoreForTests({ ...store, async read(names: string[]) {
      if (catalogs && !changed && names.includes(`AI_MODEL_DEAD:GROQ:${healthModel}`) &&
          names.includes('AI_COOLDOWN:GROQ:1')) {
        changed = true
        values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: healthModel, score: 1, costTier: 'paid' }]))
      }
      return store.read(names)
    } })
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(changed).toBe(true)
    expect(result.results[0].skipped).toBe('PAID_BLOCKED')
    expect(catalogs).toBe(1)
    expect(generations).toBe(0)
  })

  test('fresh APINEX paid catalog cannot reuse a stale free ranking or authorize a health request', async () => {
    const model = 'free/deepseek-v4.1-flash'
    process.env.APINEX_API_KEYS = 'synthetic-apinex-health-key'
    process.env.GROQ_API_KEYS = ''
    process.env.MISTRAL_API_KEYS = ''
    values.set('AI_AUTO_MODE_ENABLED', 'true')
    values.set('AI_PAID_USAGE_MODE', 'off')
    values.set('APINEX_BASE_URL', 'https://api.apinex.bond/v1')
    values.set('APINEX_TEXT_MODEL', model)
    const at = Date.now() - 1000
    const rank = { provider: 'APINEX', model, score: 1, costTier: 'free' as const, costEvidence: 'free_flag' as const }
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt: new Date(at).toISOString(), candidates: [rank] }))
    const keyScope = readinessKeyScope(['synthetic-apinex-health-key'])!
    values.set(`AI_AUTO_READINESS:APINEX:${model}`, JSON.stringify({ ...verdict('READY', 'task', at, undefined, keyScope), checks: { CHAT: at } }))
    let catalogs = 0, generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) { catalogs++; return Response.json({ data: [{ id: model, pricing: { prompt: 0.1, completion: 0.1 } }] }) }
      if (String(url).endsWith('/chat/completions')) { generations++; return response('{"ok":true}') }
      throw Error('unexpected fetch')
    }) as any
    const result = await textAi.textAiCheckAllModelHealth({ provider: 'APINEX', model })
    expect(result.results[0].skipped).toBe('PAID_BLOCKED')
    textAi.__resetTextAiStateForTests()
    expect((await textAi.textAiAutoMonitoringPolicy([rank])).inspect(rank, 'CHAT').costTier).toBe('paid')
    await expect(textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
    expect(catalogs).toBe(1)
    expect(generations).toBe(0)
  })

  test('scheduled health sweeps reach more than the fixed first three model names, with unchanged per-provider budget', async () => {
    // All other providers stay unconfigured in this test's synthetic settings.
    process.env.APINEX_API_KEYS = ''
    process.env.MISTRAL_API_KEYS = ''
    process.env.GROQ_API_KEYS = 'scheduled-key'
    values.set('AI_TEXT_PROVIDER', 'GROQ')
    values.set('AI_ROUTER_POLICY', 'fallback_only')
    const models = ['llama-1-model', 'llama-2-model', 'llama-3-model', 'llama-4-model', 'llama-5-model']
    values.set('GROQ_TEXT_MODEL', models[0])
    const generated: string[] = []
    let catalogs = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) {
        catalogs++
        return Response.json({ data: models.map(id => ({ id, free: true })) })
      }
      if (String(url).endsWith('/chat/completions')) {
        generated.push(JSON.parse(String(init?.body)).model)
        return response('ok')
      }
      throw new Error('unexpected fetch')
    }) as any
    const first = await textAi.textAiCheckAllModelHealth({ maxMs: 40_000, scheduled: true })
    expect(first.checked).toBe(3)
    const second = await textAi.textAiCheckAllModelHealth({ maxMs: 40_000, scheduled: true })
    expect(second.checked).toBe(3)
    expect(catalogs).toBe(2)
    expect(new Set(generated).size).toBe(5)
  })

  test('scheduled model bookmark follows the next name after a catalog retirement rather than a stale index', async () => {
    process.env.APINEX_API_KEYS = ''
    process.env.MISTRAL_API_KEYS = ''
    process.env.GROQ_API_KEYS = 'scheduled-key'
    values.set('AI_TEXT_PROVIDER', 'GROQ')
    values.set('AI_ROUTER_POLICY', 'fallback_only')
    values.set('GROQ_TEXT_MODEL', 'llama-1-model')
    values.set('AI_HEALTH_SWEEP_CURSOR', JSON.stringify({ provider: 'GROQ', models: { GROQ: 'llama-3-model' }, revision: 'old' }))
    const calls: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return Response.json({ data: [1, 2, 4, 5, 6].map(n => ({ id: 'llama-' + n + '-model', free: true })) })
      if (String(url).endsWith('/chat/completions')) {
        calls.push(JSON.parse(String(init?.body)).model)
        return response('ok')
      }
      throw new Error('unexpected fetch')
    }) as any
    expect((await textAi.textAiCheckAllModelHealth({ scheduled: true, maxMs: 40_000 })).checked).toBe(3)
    expect(calls).toEqual(['llama-4-model', 'llama-5-model', 'llama-6-model'])
    expect(JSON.parse(values.get('AI_HEALTH_SWEEP_CURSOR') || '{}').models.GROQ).toBe('llama-6-model')
  })

  test('scheduled fallback-only rotates allowed configured providers while inspecting only one per sweep', async () => {
    configureThreeProviders()
    values.set('AI_TEXT_PROVIDER', 'GROQ')
    values.set('AI_ROUTER_POLICY', 'fallback_only')
    const catalogs: string[] = [], generations: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      const path = String(url)
      const provider = path.includes('api.apinex') ? 'APINEX' : path.includes('api.groq') ? 'GROQ' : 'MISTRAL'
      if (path.endsWith('/models')) {
        catalogs.push(provider)
        const id = { APINEX: 'free/deepseek-v4.1-flash', GROQ: GROQ_MODELS[0], MISTRAL: MISTRAL_MODELS[0] }[provider]
        return Response.json({ data: [{ id, free: true }] })
      }
      if (path.endsWith('/chat/completions')) { generations.push(provider); return response('ok') }
      throw new Error('unexpected fetch')
    }) as any
    for (const expected of ['APINEX', 'GROQ', 'MISTRAL', 'APINEX']) {
      const result = await textAi.textAiCheckAllModelHealth({ maxMs: 40_000, scheduled: true })
      expect(result.checked).toBe(1)
      expect(result.results.map(row => row.provider)).toEqual([expected])
    }
    expect(catalogs).toEqual(['APINEX', 'GROQ', 'MISTRAL', 'APINEX'])
    expect(generations).toEqual(catalogs)
  })

  test('a provider that consumes the whole deadline does not starve later providers', async () => {
    configureThreeProviders()
    values.set('AI_TEXT_PROVIDER', 'APINEX')
    values.set('AI_ROUTER_POLICY', 'primary_first')
    const originalNow = Date.now
    let now = originalNow(), generations = 0
    const catalogs: string[] = []
    Date.now = () => now
    try {
      globalThis.fetch = mock(async (url: string | URL | Request) => {
        const path = String(url)
        const provider = path.includes('api.apinex') ? 'APINEX' : path.includes('api.groq') ? 'GROQ' : 'MISTRAL'
        if (path.endsWith('/models')) {
          catalogs.push(provider)
          now += 39_500
          const id = { APINEX: 'free/deepseek-v4.1-flash', GROQ: GROQ_MODELS[0], MISTRAL: MISTRAL_MODELS[0] }[provider]
          return Response.json({ data: [{ id, free: true }] })
        }
        if (path.endsWith('/chat/completions')) { generations++; return response('ok') }
        throw new Error('unexpected fetch')
      }) as any
      for (let i = 0; i < 3; i++) {
        const result = await textAi.textAiCheckAllModelHealth({ maxMs: 40_000, scheduled: true })
        expect(result.checked).toBe(0)
      }
      expect(catalogs).toEqual(['APINEX', 'GROQ', 'MISTRAL'])
      expect(generations).toBe(0)
    } finally { Date.now = originalNow }
  })

  test('identical single-provider/model bookmarks still invalidate a stale worker by CAS revision', async () => {
    process.env.APINEX_API_KEYS = ''
    process.env.MISTRAL_API_KEYS = ''
    process.env.GROQ_API_KEYS = 'scheduled-key'
    values.set('AI_TEXT_PROVIDER', 'GROQ')
    values.set('AI_ROUTER_POLICY', 'fallback_only')
    values.set('GROQ_TEXT_MODEL', healthModel)
    const cursorKey = 'AI_HEALTH_SWEEP_CURSOR'
    values.set(cursorKey, JSON.stringify({ provider: 'GROQ', models: { GROQ: healthModel }, revision: 'seed' }))
    let release!: () => void, entered!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const start = new Promise<void>(resolve => { entered = resolve })
    let catalogs = 0, generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) {
        if (++catalogs === 1) { entered(); await wait }
        return freeCatalog()
      }
      if (String(url).endsWith('/chat/completions')) { generations++; return response('ok') }
      throw new Error('unexpected fetch')
    }) as any
    const older = textAi.textAiCheckAllModelHealth({ scheduled: true, maxMs: 40_000 })
    await start
    const oldClaim = JSON.parse(values.get(cursorKey) || '{}')
    const newer = await textAi.textAiCheckAllModelHealth({ scheduled: true, maxMs: 40_000 })
    expect(newer.checked).toBe(1)
    const newRaw = values.get(cursorKey)!
    const newClaim = JSON.parse(newRaw)
    expect(newClaim.provider).toBe(oldClaim.provider)
    expect(newClaim.models).toEqual(oldClaim.models)
    expect(newClaim.revision).not.toBe(oldClaim.revision)
    release()
    expect((await older).checked).toBe(0)
    expect(values.get(cursorKey)).toBe(newRaw)
    expect(catalogs).toBe(2)
    expect(generations).toBe(1)
  })

  test('unknown and paid scheduled names advance the cursor without generation, manual checks leave it unchanged', async () => {
    process.env.APINEX_API_KEYS = ''
    process.env.MISTRAL_API_KEYS = ''
    process.env.GROQ_API_KEYS = 'scheduled-key'
    values.set('AI_TEXT_PROVIDER', 'GROQ')
    values.set('AI_ROUTER_POLICY', 'fallback_only')
    values.set('GROQ_TEXT_MODEL', GROQ_MODELS[0])
    const catalog = [
      { id: GROQ_MODELS[0], free: true },
      { id: GROQ_MODELS[1] },
      { id: GROQ_MODELS[2], pricing: { prompt: 0.1, completion: 0.1 } },
    ]
    const calls: string[] = []
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return Response.json({ data: catalog })
      if (String(url).endsWith('/chat/completions')) {
        calls.push(JSON.parse(String(init?.body)).model)
        return response('ok')
      }
      throw new Error('unexpected fetch')
    }) as any
    const scheduled = await textAi.textAiCheckAllModelHealth({ scheduled: true, maxMs: 40_000 })
    expect(scheduled.checked).toBe(1)
    expect(scheduled.results.filter(row => row.skipped === 'COST_NOT_PROVEN')).toHaveLength(2)
    expect(calls).toEqual([GROQ_MODELS[0]])
    const rawCursor = values.get('AI_HEALTH_SWEEP_CURSOR')!
    expect(JSON.parse(rawCursor).models.GROQ).toBe([...GROQ_MODELS].sort().at(-1))
    const manual = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: GROQ_MODELS[1] })
    expect(manual.checked).toBe(0)
    expect(manual.results[0].skipped).toBe('COST_NOT_PROVEN')
    expect(values.get('AI_HEALTH_SWEEP_CURSOR')).toBe(rawCursor)
    expect(calls).toEqual([GROQ_MODELS[0]])
    // The unscoped admin button also retains its original manual mode.
    const manualAll = await textAi.textAiCheckAllModelHealth({ maxMs: 40_000 })
    expect(manualAll.checked).toBe(1)
    expect(values.get('AI_HEALTH_SWEEP_CURSOR')).toBe(rawCursor)
    expect(calls).toEqual([GROQ_MODELS[0], GROQ_MODELS[0]])
  })

  test('health list shows the first 40 rows across all providers, not just the current one', () => {
    const root = join(import.meta.dir, '..', '..')
    const tab = readFileSync(join(root, 'src/components/aact/AdminSystemTab.tsx'), 'utf8')
    expect(tab).toContain('textModelHealth.health.slice(0, 40).map((item) => (')
    expect(tab).not.toContain('textModelHealth.health.filter((item) => item.provider === catalogProviderForModels)')
  })
})
