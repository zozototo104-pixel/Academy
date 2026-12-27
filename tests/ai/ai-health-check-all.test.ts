/// <reference types="bun-types" />
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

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
        expect(String(init?.body)).toContain('6 multiplied by 7')
        expect(String(init?.body)).not.toContain('اكتب: ok')
        return response('{"probe":true,"value":42}')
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

  test('generic ok in AUTO is a response but not task success, invalidates CHAT alone', async () => {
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
    expect(result.results[0]).toMatchObject({ ok: true, chatChallengePassed: false })
    expect(JSON.parse(values.get(readinessKey) || '{}').checks).toEqual({ CHAT: 0, ANALYSIS: at })
  })

  test('active quota and payment block do not run a health challenge or mutate readiness', async () => {
    const keyScope = setupAutoHealth()
    let generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (String(url).endsWith('/chat/completions')) { generations++; return response('{"probe":true,"value":42}') }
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
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) return freeCatalog()
      if (String(url).endsWith('/chat/completions')) {
        generations++
        blocked = JSON.stringify(verdict('PAYMENT_REQUIRED', 'task', Date.now(), undefined, keyScope))
        values.set(readinessKey, blocked)
        return response('{"probe":true,"value":42}')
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
      if (String(init?.body).includes('6 multiplied by 7')) {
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
      if (String(init?.body).includes('6 multiplied by 7')) {
        healthCalls++
        return response('{"probe":true,"value":42}')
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

  test('fresh paid or unpriced catalog revokes old free CHAT eligibility without another generation', async () => {
    for (const row of [{ id: healthModel, pricing: { prompt: 0.01, completion: 0.01 } }, { id: healthModel }]) {
      values.clear()
      textAi.__resetTextAiStateForTests()
      const scope = setupAutoHealth()
      values.set('AI_PAID_USAGE_MODE', 'last_resort')
      values.set('AI_PAID_DAILY_LIMIT_USD', '100')
      values.set('AI_PAID_MONTHLY_LIMIT_USD', '100')
      const at = Date.now() - 1000
      values.set(readinessKey, JSON.stringify({ ...verdict('READY', 'task', at, undefined, scope), checks: { CHAT: at } }))
      values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt: new Date(at).toISOString(), candidates: [
        { provider: 'GROQ', model: healthModel, score: 1, costTier: 'free', costEvidence: 'free_flag' },
      ] }))
      let catalogs = 0, generations = 0
      globalThis.fetch = mock(async (url: string | URL | Request) => {
        if (String(url).endsWith('/models')) { catalogs++; return Response.json({ data: [row] }) }
        if (String(url).endsWith('/chat/completions')) { generations++; return response('{"ok":true}') }
        throw new Error('unexpected fetch')
      }) as any
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
      expect(result.results[0].skipped).toBe('COST_NOT_PROVEN')
      const saved = JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '{}')
      expect(saved.computedAt).toBe(new Date(at).toISOString())
      expect(saved.candidates[0].costTier).toBe('pricing' in row ? 'paid' : 'unknown')
      expect(saved.candidates[0].costObservedAt).toBeGreaterThan(at)
      textAi.__resetTextAiStateForTests()
      await expect(textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
      expect(catalogs).toBe(1)
      expect(generations).toBe(0)
      expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:'))).toBe(false)
      expect(JSON.parse(values.get(readinessKey) || '{}').checks.CHAT).toBe(at)
    }
  })

  test('a formerly known paid classification is not promoted by a manual free observation', async () => {
    setupAutoHealth()
    values.set('AI_PAID_USAGE_MODE', 'off')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: healthModel, costTier: 'paid', excludedReason: 'PAID_BLOCKED' }]))
    let catalogs = 0, generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) { catalogs++; return freeCatalog() }
      if (String(url).endsWith('/chat/completions')) { generations++; return response('{"probe":true,"value":42}') }
      throw new Error('unexpected fetch')
    }) as any
    const outcome = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(outcome.results[0].skipped).toBe('COST_NOT_PROVEN')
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
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) { catalogs++; return freeCatalog() }
      if (String(url).endsWith('/chat/completions')) { generations++; return response('{"probe":true,"value":42}') }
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
    // Even a independently valid fresh task-purpose record on the new
    // key set cannot reuse the previous set's price observation.
    values.set(readinessKey, JSON.stringify({ ...verdict('READY', 'task', at, undefined, newScope), checks: { CHAT: at } }))
    textAi.__resetTextAiStateForTests()
    await expect(textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
    expect(catalogs).toBe(1)
    expect(generations).toBe(1)
  })

  test('older catalog observation cannot undo a newer negative ranking while its request was pending', async () => {
    setupAutoHealth()
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt: new Date(Date.now() - 1000).toISOString(), candidates: [
      { provider: 'GROQ', model: healthModel, costEvidence: 'unverified', score: 1 },
    ] }))
    let release!: () => void
    let entered!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const start = new Promise<void>(resolve => { entered = resolve })
    let catalogCalls = 0, generations = 0
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url).endsWith('/models')) {
        if (++catalogCalls === 1) { entered(); await wait; return freeCatalog() }
        return Response.json({ data: [{ id: healthModel }] })
      }
      if (String(url).endsWith('/chat/completions')) { generations++; return response('{"probe":true,"value":42}') }
      throw new Error('unexpected fetch')
    }) as any
    const older = textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    await start
    await new Promise(resolve => setTimeout(resolve, 5))
    const newer = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model: healthModel })
    expect(newer.results[0].skipped).toBe('COST_NOT_PROVEN')
    release()
    await older
    const rank = JSON.parse(values.get('AI_AUTO_RANKING:CHAT') || '{}')
    expect(rank.candidates[0].costTier).toBe('unknown')
    expect(rank.candidates[0].costEvidence).toBe('unverified')
    // The older successful catalog has populated this worker's memory,
    // but even its pinned background probe must honor durable negative.
    const refresh = await import('../../src/lib/ai-auto-refresh')
    expect(await refresh.callPinnedAutoProbeModel({ ...refresh.taskProbe('CHAT'), provider: 'GROQ', model: healthModel })).toMatchObject({ ok: false, policyBlocked: true })
    textAi.__resetTextAiStateForTests()
    await expect(textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'test', history: [{ role: 'user', text: 'task' }], deadlineMs: Date.now() + 10000 })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
    expect(catalogCalls).toBe(2)
    expect(generations).toBe(0)
  })

  test('health list shows the first 40 rows across all providers, not just the current one', () => {
    const root = join(import.meta.dir, '..', '..')
    const tab = readFileSync(join(root, 'src/components/aact/AdminSystemTab.tsx'), 'utf8')
    expect(tab).toContain('textModelHealth.health.slice(0, 40).map((item) => (')
    expect(tab).not.toContain('textModelHealth.health.filter((item) => item.provider === catalogProviderForModels)')
  })
})
