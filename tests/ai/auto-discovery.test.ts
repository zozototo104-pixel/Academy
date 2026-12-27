/// <reference types="bun-types" />
import { solveProbe, solveRequest } from './probe-answer-fixture'
import { readyFixture } from './auto-ready-fixture'
import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from 'bun:test'

// Step 3 — discovery + refresh + retirement detection. The router is
// driven for real with stubbed HTTP (same pattern as
// tests/ai/auto-mode-toggle.test.ts); ZAI is the generic-path provider
// under test (its key comes via env — ZAI accepts plaintext rows, but env
// matches the step-0 spike finding for strict providers).
const values = new Map<string, string>()
const originalFetch = globalThis.fetch
const originalEnv: Record<string, string | undefined> = {
  ZAI_API_KEY: process.env.ZAI_API_KEY,
}

const db: any = {
  aiUsageLog: { create: async () => ({}) },
  user: { findUnique: async () => null },
  keyRateWindow: { upsert: async () => ({}), findUnique: async () => ({ count: 1 }) },
  setting: { findMany: async () => [], findUnique: async () => null, upsert: async () => ({}) },
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => values.get(key) || '' }))

const textAi = await import('../../src/lib/text-ai')
const autoMode = await import('../../src/lib/ai-auto-mode')
const autoRefresh = await import('../../src/lib/ai-auto-refresh')

function makeStore(backing: Map<string, string>) {
  return {
    async read(keys: string[]) { return Object.fromEntries(keys.map((key) => [key, backing.get(key) || ''])) },
    async write(key: string, value: string) { backing.set(key, value) },
    async delete(key: string) { backing.delete(key) },
    async scan(prefix: string) { return Object.fromEntries([...backing.entries()].filter(([key]) => key.startsWith(prefix))) },
    async increment(key: string, amount: number) {
      const next = (Number(backing.get(key) || 0) || 0) + amount
      backing.set(key, String(next))
      return next
    },
  }
}
function recoveryStore(backing: Map<string, string>) {
  return {
    ...makeStore(backing),
    async compareAndSet(k: string, expected: string, next: string) {
      if ((backing.get(k) || '') !== expected) return false
      backing.set(k, next)
      return true
    },
  }
}

const store = makeStore(values)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function freeRow(id: string, extra: Record<string, unknown> = {}) {
  return { id, pricing: { prompt: 0, completion: 0 }, context_length: 131072, family: 'glm', ...extra }
}

// Mutable stub state: the ZAI /models payload and HTTP status per test.
let zaiRows: unknown[] = []
let zaiStatus = 200
let zaiThrow = false
let fetchCalls: string[] = []

function installFetch() {
  fetchCalls = []
  globalThis.fetch = mock(async (url: string | URL | Request) => {
    const urlText = String(url)
    fetchCalls.push(urlText)
    if (urlText.startsWith('https://zai.test/v1/models')) {
      if (zaiThrow) throw new Error('fetch failed: connection reset')
      return jsonResponse({ data: zaiRows }, zaiStatus)
    }
    throw new Error(`unexpected fetch: ${urlText}`)
  }) as any
}

beforeEach(() => {
  values.clear()
  process.env.ZAI_API_KEY = 'test-zai-key'
  values.set('ZAI_API_BASE', 'https://zai.test/v1')
  values.set('ZAI_TEXT_MODEL', 'glm-4.5')
  zaiRows = []
  zaiStatus = 200
  zaiThrow = false
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
  installFetch()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(null)
})

afterAll(() => {
  process.env.ZAI_API_KEY = originalEnv.ZAI_API_KEY
})

describe('discovery adapter table (one row per provider)', () => {
  test('the ten named generic providers are all in the table', () => {
    const providers = textAi.__testGenericDiscoveryProvidersForTests()
    for (const provider of ['ZAI', 'CLOUDFLARE', 'OXION', 'TOPTOOLS', 'DEEPINFRA', 'TOGETHER', 'RELAYROUTER', 'OPENROUTER', 'ALBORIHI', 'OPENAI_COMPAT']) {
      expect(providers).toContain(provider)
    }
  })

  test('CLOUDFLARE is static (no /models endpoint) and the rest are openai-compat', () => {
    expect(textAi.__testDiscoveryAdapterForTests('CLOUDFLARE')?.kind).toBe('static')
    expect(textAi.__testDiscoveryAdapterForTests('ZAI')?.kind).toBe('openai-compat')
    expect(textAi.__testDiscoveryAdapterForTests('ALBORIHI')?.freeFilter).toBe('alborihi')
    expect(textAi.__testDiscoveryAdapterForTests('GEMINI')).toBeNull()
  })

  test('CLOUDFLARE refresh returns the curated static list without any fetch', async () => {
    const result = await textAi.refreshDiscoveryForProvider('CLOUDFLARE')
    expect(result.discoveryOk).toBe(true)
    expect(result.models).toEqual(textAi.__testStaticTextModelsForTests('CLOUDFLARE'))
    expect(fetchCalls).toEqual([])
  })
})

describe('discovery refresh + reconciliation', () => {
  test('new provider models appear and the discovered list equals the stubbed list exactly', async () => {
    zaiRows = [freeRow('glm-4.5'), freeRow('glm-4.6-new'), freeRow('zai-weird-model-9')]
    const result = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(result.discoveryOk).toBe(true)
    expect(result.models).toEqual(['glm-4.5', 'glm-4.6-new', 'zai-weird-model-9'])
    // No invented names: nothing from the hardcoded list that the stub
    // did not return (e.g. glm-4.5-air) may appear.
    expect(result.models).not.toContain('glm-4.5-air')
    const entry = textAi.__testDiscoveryEntryForTests('ZAI')
    expect(entry?.discoveredAt).toBeGreaterThan(0)
    expect(entry?.lastError).toBeUndefined()
  })

  test('renamed model detected: same family + same context + stripped name match', async () => {
    zaiRows = [freeRow('glm-4.5'), freeRow('glm-4.5-air')]
    await textAi.refreshDiscoveryForProvider('ZAI')
    zaiRows = [freeRow('glm-4.5'), freeRow('glm-4.5-air-20261101')]
    const result = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(result.discoveryOk).toBe(true)
    expect(result.renamed).toEqual({ 'glm-4.5-air': 'glm-4.5-air-20261101' })
    expect(result.retired || []).not.toContain('glm-4.5-air')
    expect(result.models).toContain('glm-4.5-air-20261101')
  })

  test('a different-family model with the same stripped name is NOT a rename', async () => {
    zaiRows = [freeRow('glm-4.5'), freeRow('glm-4.5-air')]
    await textAi.refreshDiscoveryForProvider('ZAI')
    // Same stripped name, but a different family and different context:
    // this is a new model, not a rename of glm-4.5-air.
    zaiRows = [freeRow('glm-4.5'), { id: 'glm-4.5-air-20261101', pricing: { prompt: 0, completion: 0 }, context_length: 32768, family: 'qwen' }]
    const result = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(result.renamed || {}).toEqual({})
    expect(result.models).toContain('glm-4.5-air-20261101')
  })

  test('retired only after 2 consecutive successful refreshes', async () => {
    zaiRows = [freeRow('glm-4.5'), freeRow('glm-old')]
    await textAi.refreshDiscoveryForProvider('ZAI')
    zaiRows = [freeRow('glm-4.5')]
    const firstMiss = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(firstMiss.models).toEqual(['glm-4.5'])
    expect(firstMiss.retired || []).not.toContain('glm-old')
    expect(textAi.__testDiscoveryEntryForTests('ZAI')?.missedCounts).toEqual({ 'glm-old': 1 })
    const secondMiss = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(secondMiss.retired || []).toContain('glm-old')
    expect(secondMiss.models).toEqual(['glm-4.5'])
  })

  test('transient 500 keeps the old catalog + discoveryOk:false and never retires', async () => {
    zaiRows = [freeRow('glm-4.5'), freeRow('glm-4.6-new')]
    await textAi.refreshDiscoveryForProvider('ZAI')
    zaiStatus = 500
    const failed = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(failed.discoveryOk).toBe(false)
    expect(failed.models).toEqual(['glm-4.5', 'glm-4.6-new'])
    expect(failed.lastError).toMatch(/DISCOVERY_HTTP_500/)
    expect(failed.retired || []).toEqual([])
    const entry = textAi.__testDiscoveryEntryForTests('ZAI')
    expect(entry?.discoveryOk).toBe(false)
    expect(entry?.lastError).toMatch(/DISCOVERY_HTTP_500/)
    // A later good refresh with the same catalog clears the error and
    // still retires nothing (the failed refresh never counted as a miss).
    zaiStatus = 200
    const recovered = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(recovered.discoveryOk).toBe(true)
    expect(recovered.retired || []).toEqual([])
    expect(textAi.__testDiscoveryEntryForTests('ZAI')?.lastError).toBeUndefined()
  })

  test('transient network throw keeps the old catalog + discoveryOk:false', async () => {
    zaiRows = [freeRow('glm-4.5')]
    await textAi.refreshDiscoveryForProvider('ZAI')
    zaiThrow = true
    const failed = await textAi.refreshDiscoveryForProvider('ZAI')
    expect(failed.discoveryOk).toBe(false)
    expect(failed.models).toEqual(['glm-4.5'])
    expect(failed.retired || []).toEqual([])
  })
})

describe('reconciliation against hardcoded lists, admin choice and stage refs', () => {
  test('admin-chosen model missing from discovery warns but is never rewritten', () => {
    const warnings = autoMode.reconcileReferences({
      provider: 'ZAI',
      discovered: ['glm-4.5'],
      hardcoded: ['glm-4.5', 'glm-4.5-air'],
      adminChosen: 'glm-4.5-air',
      stageProfileModels: [],
    })
    expect(warnings.map((w) => w.kind)).toContain('ADMIN_MODEL_NOT_DISCOVERED')
    expect(warnings.map((w) => w.kind)).toContain('HARDCODED_MODEL_NOT_DISCOVERED')
  })

  test('stage-profile model that retired warns as retired, not silently dropped', () => {
    const warnings = autoMode.reconcileReferences({
      provider: 'ZAI',
      discovered: ['glm-4.5'],
      hardcoded: ['glm-4.5', 'glm-old'],
      retired: ['glm-old'],
      stageProfileModels: ['glm-old'],
    })
    expect(warnings.map((w) => w.kind)).toContain('STAGE_MODEL_RETIRED')
  })

  test('no warnings when everything discovered agrees', () => {
    expect(autoMode.reconcileReferences({
      provider: 'ZAI',
      discovered: ['glm-4.5', 'glm-4.5-air'],
      hardcoded: ['glm-4.5', 'glm-4.5-air'],
      adminChosen: 'glm-4.5',
      stageProfileModels: ['glm-4.5-air'],
    })).toEqual([])
  })
})

describe('round-robin background refresh (one provider per run)', () => {
  test('production refresh claim uses a quota-safe hourly interval', () => {
    expect(autoRefresh.__testAiAutoRefreshClaimConstants.AI_AUTO_REFRESH_INTERVAL_MS).toBe(60 * 60 * 1000)
  })

  test('pickNextRefreshProvider advances one step and wraps', () => {
    expect(autoRefresh.pickNextRefreshProvider(['A', 'B', 'C'], {})).toBe('A')
    expect(autoRefresh.pickNextRefreshProvider(['A', 'B', 'C'], { lastProvider: 'A' })).toBe('B')
    expect(autoRefresh.pickNextRefreshProvider(['A', 'B', 'C'], { lastProvider: 'C' })).toBe('A')
    expect(autoRefresh.pickNextRefreshProvider(['A', 'B', 'C'], { lastProvider: 'UNKNOWN' })).toBe('A')
  })

  test('persists per-purpose rankings, rotates probes and preserves other providers', async () => {
    values.set('GEMINI_API_KEY', 'synthetic-gemini-key')
    const backing = new Map<string, string>()
    const memStore = {
      async read(keys: string[]) { return Object.fromEntries(keys.map((key) => [key, backing.get(key) || ''])) },
      async write(key: string, value: string) { backing.set(key, value) },
    }
    const manualKey = 'AI_PROVIDER_FALLBACK_ORDER'
    backing.set(manualKey, 'GEMINI,GROQ')
    backing.set('AI_MODEL_STATS:CHAT:GEMINI:gemini-good', JSON.stringify({ success: 30, fail: {}, avgMs: 150 }))
    const probeCalls: Array<{ provider: string; model: string; kind: string }> = []
    const callModel = async (input: { prompt: string; provider: string; model: string; kind: string; planted?: string }) => {
      probeCalls.push({ provider: input.provider, model: input.model, kind: input.kind })
      return { ok: true, text: input.kind === 'ocr' ? String(input.planted || '') : solveProbe(input.prompt) }
    }
    const models = ['gemini-good', 'gemini-new', 'gemini-extra']
    const common = {
      store: memStore,
      providers: ['GEMINI'],
      discover: async () => ({ provider: 'GEMINI', models, discoveryOk: true }),
      callModel,
      probeProviders: ['GEMINI'],
      probeKinds: ['json' as const, 'ocr' as const],
      probeModelsPerRun: 1,
      capabilitiesForProvider: async () => Object.fromEntries(models.map((model) => [model, { vision: true, costTier: 'free' as const, costEvidence: 'zero_price' as const }])),
      rankAfterRefresh: true,
    }
    const first = await autoRefresh.runAutoRefresh({ ...common, nowMs: 1000 })
    expect(first.probedModels).toEqual(['gemini-good'])
    expect(first.rankedPurposes).toEqual([...autoMode.AUTO_PURPOSES])
    for (const purpose of autoMode.AUTO_PURPOSES) {
      const list = autoMode.parseAutoRanking(backing.get(`AI_AUTO_RANKING:${purpose}`))
      expect(list.length).toBe(3)
      expect(list.every((item) => item.provider === 'GEMINI')).toBe(true)
    }
    const previous = autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT'))
    backing.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [
      ...previous, { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 0.99 },
    ] }))
    const second = await autoRefresh.runAutoRefresh({ ...common, nowMs: 2000 })
    expect(second.probedModels).toEqual(['gemini-new'])
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT'))[0]).toMatchObject({ provider: 'GROQ', model: 'llama-3.3-70b-versatile' })
    expect(probeCalls.map((call) => `${call.model}:${call.kind}`)).toEqual(['gemini-good:text', 'gemini-good:ocr', 'gemini-new:text', 'gemini-new:ocr'])
    expect(backing.get(manualKey)).toBe('GEMINI,GROQ')
    expect(backing.get('AI_AUTO_PROBE_CURSOR:GEMINI')).toBe('2')
  })

  test('a later catalog refresh adds newly released models and removes retired ones without paid probes', async () => {
    const backing = new Map<string, string>()
    const memStore = makeStore(backing)
    let catalog = ['gemini-old']
    const input = {
      store: memStore,
      providers: ['GEMINI'],
      discover: async () => ({ provider: 'GEMINI', models: [...catalog], discoveryOk: true }),
      capabilitiesForProvider: async () => Object.fromEntries(catalog.map((model) => [model, { text: true, vision: true, costTier: 'free' as const, costEvidence: 'zero_price' as const }])),
      rankAfterRefresh: true,
    }
    await autoRefresh.runAutoRefresh({ ...input, nowMs: 1000 })
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT')).map((item) => item.model)).toContain('gemini-old')

    catalog = ['gemini-old', 'gemini-just-released']
    const changed = await autoRefresh.runAutoRefresh({ ...input, nowMs: 2000 })
    expect(changed.probes).toEqual([])
    for (const purpose of autoMode.AUTO_PURPOSES) {
      const models = autoMode.parseAutoRanking(backing.get(`AI_AUTO_RANKING:${purpose}`)).map((item) => item.model)
      expect(models).toContain('gemini-just-released')
    }

    catalog = ['gemini-just-released']
    await autoRefresh.runAutoRefresh({ ...input, nowMs: 3000 })
    const models = autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT')).map((item) => item.model)
    expect(models).toContain('gemini-just-released')
    expect(models).not.toContain('gemini-old')
  })

  test('pending older full catalog refresh cannot erase newer scoped negative price or another provider', async () => {
    const backing = new Map<string, string>()
    const memStore = { ...makeStore(backing), async compareAndSet(key: string, expected: string, value: string) {
      if ((backing.get(key) || '') !== expected) return false
      backing.set(key, value)
      return true
    } }
    const provider = 'GEMINI', model = 'gemini-price-changed'
    const key = 'AI_AUTO_RANKING:CHAT'
    backing.set(key, JSON.stringify({ computedAt: new Date(1000).toISOString(), candidates: [
      { provider, model, score: 1, costTier: 'free', costEvidence: 'zero_price' },
      { provider: 'GROQ', model: 'unrelated', score: 0.5 },
    ] }))
    let entered!: () => void, release!: () => void
    const start = new Promise<void>(resolve => { entered = resolve })
    const wait = new Promise<void>(resolve => { release = resolve })
    const old = autoRefresh.runAutoRefresh({
      store: memStore, providers: [provider], nowMs: 2000, rankAfterRefresh: true,
      discover: async () => { entered(); await wait; return { provider, models: [model], discoveryOk: true, autoCapabilities: {
        [model]: { costTier: 'free', costEvidence: 'zero_price' },
      } } },
    })
    await start
    await autoRefresh.persistObservedRankingCost({ store: memStore, provider, model, observedAt: 3000, scope: 'a'.repeat(64), capability: { costTier: 'paid' } })
    release()
    await old
    const result = () => autoMode.parseAutoRanking(backing.get(key) || '')
    expect(result().find(row => row.model === model)).toMatchObject({ costTier: 'paid', costObservedAt: 3000, excludedReason: 'PAID_BLOCKED' })
    expect(result().find(row => row.model === 'unrelated')).toMatchObject({ provider: 'GROQ', score: 0.5 })
    // Even a subsequent regular paid catalog cannot authorize paid usage
    // on the proof that was earned for a formerly free model.
    backing.set('AI_PAID_USAGE_MODE', 'last_resort')
    await autoRefresh.runAutoRefresh({ store: memStore, providers: [provider], nowMs: 4000, rankAfterRefresh: true,
      discover: async () => ({ provider, models: [model], discoveryOk: true, autoCapabilities: { [model]: { costTier: 'paid' } } }),
    })
    expect(result().find(row => row.model === model)).toMatchObject({ costTier: 'paid', excludedReason: 'PAID_BLOCKED', costObservedAt: 3000 })
  })

  test('runAutoRefresh discovers exactly one provider per run and advances the cursor', async () => {
    const seen: string[] = []
    const backing = new Map<string, string>()
    const memStore = {
      async read(keys: string[]) { return Object.fromEntries(keys.map((key) => [key, backing.get(key) || ''])) },
      async write(key: string, value: string) { backing.set(key, value) },
    }
    const discover = async (provider: string) => {
      seen.push(provider)
      return { provider, models: [`${provider.toLowerCase()}-model-1`], discoveryOk: true, sourceCount: 1 }
    }
    const first = await autoRefresh.runAutoRefresh({ store: memStore, discover, providers: ['ZAI', 'GROQ', 'OPENAI'] })
    expect(seen).toEqual(['ZAI'])
    expect(first.provider).toBe('ZAI')
    expect(first.models).toEqual(['zai-model-1'])
    const second = await autoRefresh.runAutoRefresh({ store: memStore, discover, providers: ['ZAI', 'GROQ', 'OPENAI'] })
    expect(seen).toEqual(['ZAI', 'GROQ'])
    expect(second.provider).toBe('GROQ')
    const state = JSON.parse(backing.get('AI_AUTO_LAST_REFRESH') || '{}')
    expect(state.lastProvider).toBe('GROQ')
    expect(state.results.GROQ.discoveryOk).toBe(true)
  })

  test('runAutoRefresh with a failed discovery still records the outcome and keeps going', async () => {
    const backing = new Map<string, string>()
    const memStore = {
      async read(keys: string[]) { return Object.fromEntries(keys.map((key) => [key, backing.get(key) || ''])) },
      async write(key: string, value: string) { backing.set(key, value) },
    }
    const result = await autoRefresh.runAutoRefresh({
      store: memStore,
      providers: ['ZAI'],
      discover: async (provider: string) => ({ provider, models: [], discoveryOk: false, lastError: 'DISCOVERY_HTTP_500' }),
    })
    expect(result.discoveryOk).toBe(false)
    expect(result.lastError).toBe('DISCOVERY_HTTP_500')
    const state = JSON.parse(backing.get('AI_AUTO_LAST_REFRESH') || '{}')
    expect(state.results.ZAI.discoveryOk).toBe(false)
  })
})

describe('first-task auto bootstrap (no synthetic model spend)', () => {
  test('discovers configured providers once, merges seven rankings, and reuses them on the next task', async () => {
    const backing = new Map<string, string>()
    const memStore = makeStore(backing)
    let claims = 0
    let discoveries = 0
    const common = {
      store: memStore,
      providers: ['GEMINI', 'GROQ', 'GEMINI'],
      claim: async () => ++claims === 1,
      discover: async (provider: string) => {
        discoveries++
        return { provider, models: [`${provider.toLowerCase()}-model`], discoveryOk: true }
      },
      capabilitiesForProvider: async () => ({ 'gemini-model': { vision: true, costTier: 'free' as const, costEvidence: 'zero_price' as const }, 'groq-model': { vision: false, costTier: 'free' as const, costEvidence: 'zero_price' as const } }),
    }
    const first = await autoRefresh.bootstrapAutoRankingsForTask(common)
    expect(first.claimed).toBe(true)
    expect(first.scanned).toEqual(['GEMINI', 'GROQ'])
    expect(first.ranked.sort()).toEqual(['GEMINI', 'GROQ'])
    expect(discoveries).toBe(2)
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT')).map((item) => item.provider).sort()).toEqual(['GEMINI', 'GROQ'])
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:VISION')).some((item) => item.provider === 'GEMINI' && !item.excludedReason)).toBe(true)
    const saved = backing.get('AI_AUTO_RANKING:CHAT')
    const second = await autoRefresh.bootstrapAutoRankingsForTask(common)
    expect(second.claimed).toBe(false)
    expect(discoveries).toBe(2)
    expect(backing.get('AI_AUTO_RANKING:CHAT')).toBe(saved)
  })

  test('one failed catalog cannot prevent an available provider from being ranked', async () => {
    const backing = new Map<string, string>()
    const result = await autoRefresh.bootstrapAutoRankingsForTask({
      store: makeStore(backing), providers: ['BROKEN', 'GOOD'], claim: async () => true,
      discover: async (provider) => provider === 'BROKEN'
        ? { provider, models: [], discoveryOk: false }
        : { provider, models: ['good-model'], discoveryOk: true },
    })
    expect(result.failed).toContain('BROKEN')
    expect(result.ranked).toEqual(['GOOD'])
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT')).map((item) => item.model)).toEqual(['good-model'])
  })

  test('a ranking that gains a qualified candidate clears that purpose’s pending no-model event', async () => {
    const backing = new Map<string, string>()
    // A ranked model also needs current proof under the configured keys.
    values.set('GEMINI_API_KEY', 'synthetic-recovery')
    backing.set('AI_AUTO_READINESS:GEMINI:gemini-model', readyFixture('synthetic-recovery'))
    backing.set('AI_AUTO_NO_MODEL_PENDING:CHAT', JSON.stringify({
      at: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z',
      purpose: 'CHAT', status: 'PENDING_CHOICE', cause: 'PROVEN_EMPTY',
      excludedReasons: ['AUTO_NO_QUALIFIED_CANDIDATES'], rankingComputedAt: null,
      bootstrap: null, choice: null, choiceAt: null,
    }))
    const result = await autoRefresh.bootstrapAutoRankingsForTask({
      store: recoveryStore(backing),
      providers: ['GEMINI'],
      claim: async () => true,
      discover: async (provider: string) => ({ provider, models: ['gemini-model'], discoveryOk: true }),
      capabilitiesForProvider: async () => ({ 'gemini-model': { vision: true, costTier: 'free' as const, costEvidence: 'zero_price' as const } }),
    })
    expect(result.ranked).toEqual(['GEMINI'])
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT')).some((item) => !item.excludedReason)).toBe(true)
    expect(backing.get('AI_AUTO_NO_MODEL_PENDING:CHAT')).toBe('')
  })

  test('an all-excluded ranking leaves the pending no-model event in place', async () => {
    const backing = new Map<string, string>()
    backing.set('AI_AUTO_NO_MODEL_PENDING:VISION', JSON.stringify({
      at: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z',
      purpose: 'VISION', status: 'PENDING_CHOICE', cause: 'PROVEN_EMPTY',
      excludedReasons: ['AUTO_NO_QUALIFIED_CANDIDATES'], rankingComputedAt: null,
      bootstrap: null, choice: null, choiceAt: null,
    }))
    const result = await autoRefresh.bootstrapAutoRankingsForTask({
      store: makeStore(backing),
      providers: ['GEMINI'],
      claim: async () => true,
      discover: async (provider: string) => ({ provider, models: ['gemini-model'], discoveryOk: true }),
      // Vision requires vision OR ocr: both explicitly false excludes it.
      capabilitiesForProvider: async () => ({ 'gemini-model': { vision: false, ocr: false, costTier: 'free' as const, costEvidence: 'zero_price' as const } }),
    })
    expect(result.ranked).toEqual(['GEMINI'])
    expect(autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:VISION')).some((item) => !item.excludedReason)).toBe(false)
    expect(backing.has('AI_AUTO_NO_MODEL_PENDING:VISION')).toBe(true)
  })

  test('the cold task itself waits for ranking before routing; its next call reuses the saved choice', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_TEXT_PROVIDER', 'ZAI')
    const oldQuery = db.$queryRawUnsafe
    let claims = 0
    db.$queryRawUnsafe = async (_sql: string, key?: string) => {
      claims++
      return key === 'AI_AUTO_TASK_PREFLIGHT:CLAIM:CHAT' || claims === 1 ? [{ key: key || 'AI_AUTO_TASK_BOOTSTRAP_LAST_RUN' }] : []
    }
    zaiRows = [freeRow('glm-4.5')]
    let realModelCalls = 0
    let probeModelCalls = 0
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const urlText = String(url)
      fetchCalls.push(urlText)
      if (urlText.startsWith('https://zai.test/v1/models')) return jsonResponse({ data: zaiRows })
      if (urlText.startsWith('https://zai.test/v1/chat/completions')) {
        const isProbe = String(init?.body || '').includes('Say hello in one short plain-text sentence.')
        if (isProbe) probeModelCalls++
        else realModelCalls++
        return jsonResponse({ choices: [{ message: { content: isProbe ? solveRequest(init) : 'ready' } }] })
      }
      throw new Error(`unexpected fetch: ${urlText}`)
    }) as any
    try {
      const request = { system: 'test', history: [{ role: 'user' as const, text: 'hello' }], purpose: 'CHAT' as const }
      expect(await textAi.textAiComplete(request)).toBe('ready')
      expect(claims).toBe(1) // Only the catalog lease; actual task, no extra probe.
      expect(autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:CHAT')).some((item) => item.provider === 'ZAI' && item.model === 'glm-4.5')).toBe(true)
      expect(values.has('AI_AUTO_TASK_PREFLIGHT:CHAT')).toBe(false)
      expect(await textAi.textAiComplete(request)).toBe('ready')
      expect(claims).toBe(1)
      expect(probeModelCalls).toBe(0)
      expect(realModelCalls).toBe(2)
    } finally {
      db.$queryRawUnsafe = oldQuery
    }
  })
})

describe('quota-bounded real preflight on the first task', () => {
  const candidate = (provider: string, model: string) => ({ provider, model, score: 0.9, costTier: 'free' as const })

  test('probes at most two different providers, ranks a proven success first, and reuses it on later tasks', async () => {
    const backing = new Map<string, string>()
    const calls: string[] = []
    const candidates = [candidate('ZAI', 'unavailable'), candidate('ZAI', 'backup'), candidate('GROQ', 'fast')]
    const args = {
      store: makeStore(backing), purpose: 'ANALYSIS', candidates, nowMs: 1_000_000,
      claim: async () => true,
      callModel: async (input: { prompt: string; provider: string; model: string; kind: string }) => {
        calls.push(`${input.provider}:${input.model}:${input.kind}`)
        return input.model === 'fast'
          ? { ok: true, text: solveProbe(input.prompt) }
          : { ok: false, text: '', error: '429 quota reached' }
      },
    }
    const sorted = await autoRefresh.preflightAutoCandidatesForTask(args)
    expect(calls).toEqual(['ZAI:unavailable:text', 'GROQ:fast:text'])
    expect(sorted.map((entry) => entry.model)).toEqual(['fast', 'backup', 'unavailable'])
    expect((await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_060_000 })).map((entry) => entry.model)).toEqual(['fast', 'backup', 'unavailable'])
    expect(calls).toHaveLength(2)
    expect(backing.has(autoRefresh.taskPreflightKey('ANALYSIS'))).toBe(true)
  })

  test('a failed pool retries after ten minutes, but not on every new task', async () => {
    const backing = new Map<string, string>()
    let calls = 0
    const args = {
      store: makeStore(backing), purpose: 'GRADING', candidates: [candidate('ZAI', 'unstable')],
      claim: async () => true,
      callModel: async () => { calls++; return { ok: false, text: '', error: 'UNAVAILABLE' } },
    }
    await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_000_000 })
    await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_060_000 })
    expect(calls).toBe(1)
    await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_000_000 + autoRefresh.AI_AUTO_TASK_PREFLIGHT_RETRY_MS + 1 })
    expect(calls).toBe(2)
    await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_000_000 + 2 * autoRefresh.AI_AUTO_TASK_PREFLIGHT_RETRY_MS })
    expect(calls).toBe(2) // Consecutive failures now back off for 20 minutes.
  })

  test('after two failed models it explores newly discovered alternatives at the next retry', async () => {
    const backing = new Map<string, string>()
    const tried: string[] = []
    const args = {
      store: makeStore(backing), purpose: 'REVIEW',
      candidates: [candidate('ZAI', 'bad-1'), candidate('GROQ', 'bad-2'), candidate('GEMINI', 'good-3')],
      claim: async () => true,
      callModel: async (input: { prompt: string; model: string }) => {
        tried.push(input.model)
        return input.model === 'good-3'
          ? { ok: true, text: solveProbe(input.prompt) }
          : { ok: false, text: '', error: 'unavailable' }
      },
    }
    await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_000_000 })
    const ranked = await autoRefresh.preflightAutoCandidatesForTask({ ...args, nowMs: 1_000_000 + autoRefresh.AI_AUTO_TASK_PREFLIGHT_RETRY_MS + 1 })
    expect(tried).toEqual(['bad-1', 'bad-2', 'good-3', 'bad-1'])
    expect(ranked[0].model).toBe('good-3')
  })

  test('a genuine image-only OCR probe never leaks the answer in its prompt', async () => {
    const backing = new Map<string, string>()
    let calls = 0
    const sorted = await autoRefresh.preflightAutoCandidatesForTask({
      store: makeStore(backing), purpose: 'VISION', candidates: [candidate('GEMINI', 'vision-capable')],
      claim: async () => true,
      callModel: async (input) => {
        calls++
        expect(input.kind).toBe('ocr')
        expect(input.planted).toMatch(/^AUTO-PROBE-OCR-/)
        expect(input.prompt).not.toContain(input.planted!)
        return { ok: true, text: input.planted! }
      },
    })
    expect(sorted).toHaveLength(1)
    expect(calls).toBe(1)
    expect(JSON.parse(backing.get('AI_AUTO_TASK_PREFLIGHT:VISION') || '{}').verdicts[0].pass).toBe(true)
  })

  test('a new discovered model does not displace a still-working success until evidence changes', async () => {
    const backing = new Map<string, string>()
    const args = {
      store: makeStore(backing), purpose: 'GENERATION',
      candidates: [candidate('GROQ', 'proven')],
      nowMs: 1_000_000, claim: async () => true,
      callModel: async ({ prompt }) => ({ ok: true, text: solveProbe(prompt) }),
    }
    await autoRefresh.preflightAutoCandidatesForTask(args)
    let calls = 0
    const sorted = await autoRefresh.preflightAutoCandidatesForTask({
      ...args, nowMs: 1_050_000,
      candidates: [candidate('GEMINI', 'new'), candidate('GROQ', 'proven')],
      callModel: async () => { calls++; throw new Error('should reuse success') },
    })
    expect(sorted.map((entry) => entry.model)).toEqual(['proven', 'new'])
    expect(calls).toBe(0)
  })

  test('failed lease does not trigger calls or block real task; manual mode skips the preflight entirely', async () => {
    let calls = 0
    const candidates = [candidate('GROQ', 'good')]
    expect(await autoRefresh.preflightAutoCandidatesForTask({
      store: makeStore(new Map()), purpose: 'CHAT', candidates,
      claim: async () => false, callModel: async () => { calls++; return { ok: true, text: '{}' } },
    })).toEqual(candidates)
    expect(calls).toBe(0)
  })
})

test('background rotation excludes priced models and retains the catalog beyond three', async () => {
  const backing = new Map<string, string>([['AI_PAID_USAGE_MODE', 'last_resort']])
  const models = ['paid', 'first', 'second', 'third', 'fourth']
  const result = await autoRefresh.runAutoRefresh({
    store: makeStore(backing), providers: ['ZAI'], probeProviders: ['ZAI'], probeModelsPerRun: 1,
    discover: async () => ({ provider: 'ZAI', models, discoveryOk: true }),
    capabilitiesForProvider: async () => ({ paid: { costTier: 'paid' as const }, first: { costTier: 'free' as const, costEvidence: 'zero_price' as const } }),
    callModel: async ({ prompt }) => ({ ok: true, text: solveProbe(prompt) }),
    probeKinds: ['json'], rankAfterRefresh: true,
  })
  expect(result.probedModels).toEqual(['first'])
  const ranking = autoMode.parseAutoRanking(backing.get('AI_AUTO_RANKING:CHAT'))
  expect(ranking).toHaveLength(5)
  expect(ranking.find(c => c.model === 'paid')?.costTier).toBe('paid')
})

test('automatic discovery can use unmarked text models on a configured free account without broadening manual discovery', async () => {
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
  values.set('AI_PAID_MODELS', 'admin-paid')
  zaiRows = [
    { id: 'plain-model', context_length: 131072 },
    { id: 'offline', online: false },
    { id: 'admin-paid' },
    { id: 'priced', pricing: { prompt: 0.1, completion: 1 } },
    { id: 'denied', is_free: false },
    freeRow('regular'),
  ]
  const result = await textAi.refreshDiscoveryForProvider('ZAI', true)
  expect(result.models).toEqual(['regular', 'plain-model'])
  expect(result.autoCapabilities?.['plain-model']?.contextLength).toBe(131072)
  expect((await textAi.refreshDiscoveryForProvider('ZAI')).models).toEqual(['regular'])
  values.set('AI_PROVIDER_TIERS', '')
  const inventory = await textAi.refreshDiscoveryForProvider('ZAI', true)
  expect(inventory.models).toEqual(['regular', 'plain-model'])
  expect(inventory.autoCapabilities?.['plain-model']?.costTier).toBe('unknown')
  expect((await textAi.refreshDiscoveryForProvider('ZAI')).models).toEqual(['regular'])
})

test('automatic APINEX discovery accepts zero pricing without a free prefix and retains subscription exclusions', async () => {
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('APINEX_API_KEY', 'test-apinex-key')
  globalThis.fetch = mock(async () => jsonResponse({ data: [
    freeRow('plain-text-model'), freeRow('free/claude-sonnet-4.6'),
    { id: 'unknown' }, { id: 'priced', pricing: { prompt: 1, completion: 1 } },
  ] })) as any
  const result = await textAi.refreshDiscoveryForProvider('APINEX', true)
  expect(result.models).toEqual(['plain-text-model', 'unknown'])
  expect(result.autoCapabilities?.unknown?.costTier).toBe('unknown')
  expect(result.models).not.toContain('free/claude-sonnet-4.6')
  expect((await textAi.refreshDiscoveryForProvider('APINEX')).models).toEqual([])
})

test('readiness rotates across trial models, respects TTL and skips known paid probes', async () => {
  const backing = new Map<string, string>()
  const calls: string[] = []
  const models = ['charged', 'limited', 'down', 'working', 'paid', 'unknown']
  const input = {
    store: makeStore(backing), providers: ['ZAI'], probeProviders: ['ZAI'], probeModelsPerRun: 3,
    discover: async () => ({ provider: 'ZAI', models, discoveryOk: true }),
    capabilitiesForProvider: async () => Object.fromEntries(models.slice(0, 5).map(id => [id, { costTier: id === 'paid' ? 'paid' as const : 'free' as const, costEvidence: id === 'paid' ? undefined : 'zero_price' as const }])),
    callModel: async ({ model, kind, planted, prompt }: { prompt: string; model: string; kind: string; planted?: string }) => {
      calls.push(model)
      if (model === 'working') return { ok: true, text: kind === 'ocr' ? String(planted) : solveProbe(prompt) }
      return { ok: false, status: model === 'charged' ? 402 : model === 'limited' ? 429 : 503, error: 'sensitive test error', text: '' }
    },
  }
  const nowMs = Date.now()
  const result = await autoRefresh.runAutoRefresh({ ...input, nowMs })
  expect(calls).toEqual(['charged', 'limited', 'down'])
  expect(JSON.stringify(result)).not.toContain('sensitive test error')
  const state = (model: string) => JSON.parse(backing.get('AI_AUTO_READINESS:ZAI:' + model) || '{}').state
  expect(models.slice(0, 3).map(state)).toEqual(['PAYMENT_REQUIRED', 'QUOTA', 'UNAVAILABLE'])
  await autoRefresh.runAutoRefresh({ ...input, nowMs: nowMs + 1_000 })
  expect(calls.slice(3)).toEqual(['working', 'working', 'unknown'])
  expect(state('working')).toBe('READY')
  expect(state('unknown')).toBe('UNAVAILABLE')
  await autoRefresh.runAutoRefresh({ ...input, nowMs: nowMs + 6 * 60_000 })
  expect(calls.slice(6)).toEqual(['down', 'working', 'unknown'])
  expect(state('unknown')).toBe('UNAVAILABLE')
  expect(state('paid')).toBeUndefined()
})

test('a real pinned background 402 keeps the model out of the following task, then rechecks after expiry', async () => {
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
  const models = ['glm-4.5', 'glm-4.6']
  const calls: string[] = []
  let recovered = false
  globalThis.fetch = mock(async (_url: string | URL | Request, init?: RequestInit) => {
    const model = JSON.parse(String(init?.body || '{}')).model
    calls.push(model)
    if (model === models[0] && !recovered) return jsonResponse({ error: { message: 'payment required' } }, 402)
    return jsonResponse({ choices: [{ message: { content: solveRequest(init) } }] })
  }) as any
  const input = {
    store, providers: ['ZAI'], probeProviders: ['ZAI'], probeModelsPerRun: 2, probeKinds: ['json' as const],
    discover: async () => ({ provider: 'ZAI', models, discoveryOk: true }),
    callModel: autoRefresh.callPinnedAutoProbeModel, rankAfterRefresh: true,
  }
  const now = Date.now()
  setSystemTime(new Date(now))
  try {
    await autoRefresh.runAutoRefresh({ ...input, nowMs: now })
    const key = 'AI_AUTO_READINESS:ZAI:glm-4.5'
    const cooldownKey = 'AI_COOLDOWN:ZAI:1:glm-4.5'
    const expiresAt = now + 6 * 60 * 60_000
    expect(JSON.parse(values.get(key) || '{}')).toMatchObject({ state: 'PAYMENT_REQUIRED', source: 'probe', until: expiresAt })
    expect(JSON.parse(values.get(cooldownKey) || '{}')).toMatchObject({ status: 402, until: new Date(expiresAt).toISOString() })
    await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hello' }], purpose: 'CHAT' })
    expect(calls).toEqual([models[0], models[1], models[1]])
    recovered = true
    // Advance both clocks: the injected refresh clock and the wall clock
    // used by the shared model+credential cooldown at dispatch.
    setSystemTime(new Date(expiresAt + 1))
    await autoRefresh.runAutoRefresh({ ...input, nowMs: expiresAt + 1 })
    expect(calls).toEqual([models[0], models[1], models[1], models[0], models[1]])
    expect(JSON.parse(values.get(key) || '{}').state).toBe('READY')
  } finally {
    setSystemTime()
  }
})

test('scheduled qualification rotates, rechecks quota and feeds per-purpose routing without user probes', async () => {
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const [model, reserve] = ['glm-4.5', 'glm-4.6']
  const models = [model, reserve, 'glm-unpriced:free', 'glm-paid']
  const probes: string[] = []
  const catalog = {
    [model]: { ...textAi.__testCapabilityFromModelRowForTests({ pricing: { input: 0, output: 0 } }), audit: false, contextLength: 8000 },
    [reserve]: { ...textAi.__testCapabilityFromModelRowForTests({ is_free: true }), audit: true, contextLength: 128000 },
    [models[2]]: textAi.__testCapabilityFromModelRowForTests({ id: models[2] }),
    [models[3]]: textAi.__testCapabilityFromModelRowForTests({ pricing: { input: 1, output: 1 } }),
  }
  // Conflicting histories must be interpreted within the correct purpose.
  for (const purpose of ['GENERATION', 'ANALYSIS']) {
    for (const id of [model, reserve]) {
      const good = (id === model) === (purpose === 'ANALYSIS')
      values.set('AI_MODEL_STATS:' + purpose + ':ZAI:' + id,
        JSON.stringify(good ? { success: 25 } : { success: 0, fail: { schemaFail: 25 } }))
    }
  }
  const refresh = (nowMs: number) => autoRefresh.runAutoRefresh({
    nowMs, store, providers: ['ZAI'], probeProviders: ['ZAI'], probeModelsPerRun: 1, rankAfterRefresh: true,
    discover: async () => ({ provider: 'ZAI', models, discoveryOk: true }),
    capabilitiesForProvider: async () => catalog,
    callModel: async ({ prompt, model: id, kind, planted }) => {
      probes.push(id + ':' + kind)
      if (probes.length === 1) return { ok: false, status: 429, text: '' }
      return { ok: true, text: kind === 'ocr' ? String(planted) : solveProbe(prompt) }
    },
  })
  const start = Date.now() - 20 * 60_000
  const ready = () => JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + model) || '{}')
  const calls: string[] = []
  globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)).model)
    return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] })
  }) as any
  const run = (purpose: 'GENERATION' | 'ANALYSIS' | 'REVIEW') => textAi.textAiCompleteJson({
    purpose, system: 'fixture', history: [{ role: 'user', text: 'sample' }], deadlineMs: Date.now() + 10_000,
  })
  expect((await refresh(start)).probedModels).toEqual([model])
  expect(ready().state).toBe('QUOTA')
  // The expired block and the untested free reserve may both be tried.
  // Keep the synthetic rotation itself independent of actual task calls.
  expect(calls).toHaveLength(0)
  expect((await refresh(start + 1000)).probedModels).toEqual([reserve])
  // The unpriced trial has its own bounded slot; the next visit to the
  // confirmed-free backup still rotates its task evidence to ANALYSIS.
  expect((await refresh(start + 2000)).probedModels).toEqual([models[2]])
  expect((await refresh(start + 3000)).probedModels).toEqual([reserve])
  await run('ANALYSIS')
  expect(calls).toEqual([reserve])
  expect((await refresh(Date.now() - 1000)).probedModels).toEqual([models[2]])
  expect((await refresh(Date.now())).probedModels).toEqual([model])
  expect(ready()).toMatchObject({ state: 'READY', source: 'probe' })
  // Advance the bounded cron rotation until the reserve has independent
  // GENERATION and REVIEW evidence. No user-triggered provider probes.
  for (let i = 0; i < 15; i++) {
    const before = probes.length
    await refresh(Date.now())
    expect(probes.length - before).toBeLessThanOrEqual(2)
  }
  const reserveReady = JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + reserve) || '{}')
  expect(reserveReady.checks).toHaveProperty('GENERATION')
  expect(reserveReady.checks).toHaveProperty('REVIEW')
  expect(reserveReady.checks).toHaveProperty('GRADING')
  expect(reserveReady.checks).toHaveProperty('LONG_CONTEXT')
  expect(reserveReady.checks).toHaveProperty('VISION')
  expect(ready().checks).toHaveProperty('ANALYSIS')
  expect(probes.some(row => /glm-unpriced/.test(row))).toBe(true)
  expect(probes.some(row => /glm-paid/.test(row))).toBe(false)
  const ranking = (purpose: string) => autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:' + purpose))
  expect(ranking('REVIEW').find(c => c.model === model)?.excludedReason).toBe('CAPABILITY_MISSING:audit')
  expect(ranking('LONG_CONTEXT').find(c => c.model === model)?.excludedReason).toBe('CONTEXT_TOO_SMALL')
  expect(ranking('ANALYSIS')[0].model).toBe(model)
  expect(ranking('GENERATION')[0].model).toBe(reserve)
  await run('REVIEW')
  await run('GENERATION')
  // A confirmed success stays pinned. Simulate the backup going offline.
  values.set('AI_AUTO_READINESS:ZAI:' + reserve, JSON.stringify({
    state: 'UNAVAILABLE', at: Date.now(), until: Date.now() + 60000, source: 'task',
  }))
  await run('ANALYSIS')
  expect(calls).toEqual([reserve, reserve, reserve, model])
})

test('task preflight can try unclassified routes but never known-paid or excluded routes', async () => {
  const calls: string[] = []
  await autoRefresh.preflightAutoCandidatesForTask({
    store, purpose: 'CHAT', claim: async () => true,
    candidates: [
      { provider: 'ZAI', model: 'unknown' },
      { provider: 'GROQ', model: 'paid', costTier: 'paid' },
      { provider: 'GEMINI', model: 'blocked', costTier: 'free', excludedReason: 'HEALTH_SKIP' },
      { provider: 'ZAI', model: 'confirmed', costTier: 'free' },
    ],
    callModel: async ({ prompt, model }) => { calls.push(model); return { ok: true, text: solveProbe(prompt) } },
  })
  expect(calls).toEqual(['unknown', 'confirmed'])
})

test('a real task tries an unknown mixed-catalog reserve once without calling known paid or fabricating a free label', async () => {
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_PAID_USAGE_MODE', 'off')
  const provider = 'ZAI'
  const [free, unknown, paid] = ['glm-4.5', 'glm-4.6', 'glm-4.7']
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([
    { provider, model: free, costTier: 'free', costEvidence: 'zero_price' },
    { provider, model: unknown, costTier: 'unknown', excludedReason: 'COST_NOT_PROVEN' },
    { provider, model: paid, costTier: 'paid' },
  ]))
  const calls: string[] = []
  globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
    const model = JSON.parse(String(init?.body)).model
    calls.push(model)
    if (model === free) return jsonResponse({ error: { message: 'quota exhausted' } }, 429)
    return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] })
  }) as any
  expect(JSON.parse(await textAi.textAiCompleteJson({
    purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: 'only this task' }],
    deadlineMs: Date.now() + 10000,
  }))).toEqual({ ok: true })
  expect(calls).toEqual([free, unknown])
  expect(JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + free)!).state).toBe('QUOTA')
  expect(JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + unknown)!).state).toBe('READY')
  expect(values.has('AI_AUTO_READINESS:ZAI:' + paid)).toBe(false)
  const row = autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:CHAT')).find(c => c.model === unknown)!
  expect(autoMode.autoCostTier(row, undefined, new Set())).toBe('unknown')
  expect(row.costEvidence).toBeUndefined()
  expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT')!)).toMatchObject({ model: unknown, tier: 'unknown' })
  expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
  expect(await store.scan('AI_AUTO_TASK_PREFLIGHT:')).toEqual({})
})

test('dispatch policy refusal writes neither readiness nor a failed task snapshot', async () => {
  const backing = new Map<string, string>()
  const scope = await textAi.textAiProviderKeyScope('ZAI')
  const candidate = { provider: 'ZAI', model: 'free-then-unpriced', costTier: 'free' as const }
  const result = await autoRefresh.preflightAutoCandidatesForTask({
    store: makeStore(backing), purpose: 'CHAT', candidates: [candidate],
    claim: async () => true, keyScopeForProvider: () => scope,
    callModel: async () => ({ ok: false, text: '', policyBlocked: true }),
  })
  expect(result).toEqual([candidate])
  expect(backing.has('AI_AUTO_READINESS:ZAI:free-then-unpriced')).toBe(false)
  expect(backing.has('AI_AUTO_TASK_PREFLIGHT:CHAT')).toBe(false)
})

test('periodic probes apply the same effective provider tier as dispatch', async () => {
  const calls: string[] = []
  for (const setting of ['ZAI:FREE,ZAI:PAID', 'ZAI:FREE:invalid']) {
    const before = calls.length
    values.clear()
    values.set('AI_PROVIDER_TIERS', setting)
    const result = await autoRefresh.runAutoRefresh({
      store, providers: ['ZAI'], probeProviders: ['ZAI'], probeModelsPerRun: 1,
      discover: async () => ({ provider: 'ZAI', models: ['glm-4.5'], discoveryOk: true }),
      callModel: async ({ model }) => { calls.push(model); return { ok: true, text: '' } },
    })
    expect(result.probedModels).toEqual(setting === 'ZAI:FREE,ZAI:PAID' ? [] : ['glm-4.5'])
    expect(calls.slice(before)).toEqual(setting === 'ZAI:FREE,ZAI:PAID' ? [] : ['glm-4.5', 'glm-4.5'])
  }
})

test('explicit positive prices or non-free flags are paid; incomplete noncharge metadata stays unknown', () => {
  const cases = [
    [{ pricing: { input: 0.0001 } }, 'paid'],
    [{ pricing: { input: 'invalid', output: 1 } }, 'paid'],
    [{ pricing: { unit: 1000 } }, 'unknown'],
    [{ free: false }, 'paid'],
    [{ pricing: { input: 0, output: 0, image: 'unknown' } }, 'unknown'],
  ] as const
  for (const [fields, tier] of cases) {
    const item = { provider: 'ZAI', model: 'unconfirmed:free', ...textAi.__testCapabilityFromModelRowForTests(fields) }
    expect(autoMode.autoCostTier(item, undefined, new Set())).toBe(tier)
    expect(autoMode.autoCostTier(item, 'FREE', new Set())).toBe(tier)
  }
})

test('nonzero per-request charges override zero token prices and free flags', () => {
  const row = { id: 'mock:free', free: true, pricing: { input: 0, output: 0, request: '0.001' } }
  expect(textAi.__testCapabilityFromModelRowForTests(row).costTier).toBe('paid')
})

describe('AUTO inventory and health are independent from pricing', () => {
  const provider = 'ZAI'
  const model = 'glm-4.5'
  const identity = { provider, model }
  const state = () => JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + model) || '{}')
  const rank = () => autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:CHAT')).find(c => c.model === model)
  const request = () => textAi.textAiCompleteJson({
    purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: 'only the student task' }], deadlineMs: Date.now() + 10000,
  })
  function configure() {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', 'off')
    zaiRows = [{ id: model }]
  }
  function responses() {
    const calls: string[] = []
    globalThis.fetch = mock(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/models')) return jsonResponse({ data: zaiRows })
      const body = JSON.parse(String(init?.body))
      calls.push(JSON.stringify(body).includes('only the student task') ? 'student' : 'health')
      return jsonResponse({ choices: [{ message: { content: solveRequest(init) } }] })
    }) as any
    return calls
  }
  const cycle = (nowMs = Date.now()) => autoRefresh.runAutoRefresh({
    nowMs, store, providers: [provider], probeProviders: [provider], probeModelsPerRun: 1,
    probeKinds: ['json'], callModel: autoRefresh.callPinnedAutoProbeModel, rankAfterRefresh: true,
    capabilitiesForProvider: textAi.textAiAutoCapabilitiesForProvider,
  })

  test('purpose contract: OCR proof does not qualify CHAT, but free real task can', async () => {
    configure()
    values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
    const b = 'glm-4.6'
    const probes: string[] = []
    await autoRefresh.runAutoRefresh({
      store, providers: [provider], probeProviders: [provider], probeModelsPerRun: 1, probeKinds: ['ocr'],
      discover: async () => ({ provider, models: [model], discoveryOk: true }), rankAfterRefresh: true,
      callModel: async ({ planted, kind }) => {
        probes.push(kind)
        return { ok: true, text: String(planted) }
      },
    })
    expect(probes).toEqual(['ocr'])
    expect(state().state).toBe('READY')
    expect(rank()).toMatchObject(identity)
    const calls: string[] = []
    let failB = false
    let failA = false
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      const id = JSON.parse(String(init?.body)).model
      calls.push(id)
      if (id === model && failA) return jsonResponse({ error: { message: 'busy' } }, 503)
      if (id === b && failB) return jsonResponse({ error: { message: 'quota exhausted' } }, 429)
      return jsonResponse({ choices: [{ message: { content: solveRequest(init) } }] })
    }) as any
    values.set('AI_AUTO_LAST_SUCCESS:CHAT', JSON.stringify({ ...identity, at: new Date().toISOString() }))
    expect(state().checks.CHAT).toBeUndefined()
    await request()
    expect(calls).toEqual([model])
    expect(state().checks.CHAT).toBeGreaterThan(0)
    failA = true
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([identity, { provider, model: b }]))
    const keyScope = await textAi.textAiProviderKeyScope(provider)
    await autoRefresh.preflightAutoCandidatesForTask({
      store, purpose: 'CHAT', candidates: [{ provider, model: b, costTier: 'free' }],
      claim: async () => true, keyScopeForProvider: () => keyScope,
      callModel: async ({ prompt }) => ({ ok: true, text: solveProbe(prompt) }),
    })
    await request()
    failB = true
    await expect(request()).rejects.toThrow()
    expect(calls).toContain(b)
    expect(calls.filter(id => id === b)).toHaveLength(2)
    expect(state().state).toBe('UNAVAILABLE')
  })

  test('purpose contract: ANALYSIS evidence stays separate from actual deadline CHAT', async () => {
    configure()
    values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
    for (const purpose of ['ANALYSIS', 'CHAT']) values.set('AI_AUTO_RANKING:' + purpose, JSON.stringify([identity]))
    const keyScope = await textAi.textAiProviderKeyScope(provider)
    await autoRefresh.preflightAutoCandidatesForTask({
      store, purpose: 'ANALYSIS', candidates: [{ ...identity, costTier: 'free' }],
      claim: async () => true, keyScopeForProvider: () => keyScope,
      callModel: async ({ prompt }) => ({ ok: true, text: solveProbe(prompt) }),
    })
    const calls = responses()
    await textAi.textAiCompleteJson({ purpose: 'ANALYSIS', system: 'fixture', history: [{ role: 'user', text: 'only the student task' }],
      deadlineMs: Date.now() + 5000 })
    expect(state().checks.CHAT).toBeUndefined()
    await request()
    expect(calls).toEqual(['student', 'student'])
    expect(state().checks.CHAT).toBeGreaterThan(0)
  })

  test('pinned unknown probe is allowed, but a paid cap is not a price or paid authorization', async () => {
    configure()
    values.set('AI_PAID_USAGE_MODE', 'critical_first')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([identity]))
    const calls = responses()
    await textAi.textAiCompleteJson({
      skipAutoSelection: true, restrictToModels: [{ provider: 'ZAI', model }],
      purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: 'synthetic probe' }],
      deadlineMs: Date.now() + 1000,
    })
    expect(calls).toEqual(['health'])
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('unknown')
    expect(state().state).toBeUndefined()
    expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  test('a rejected valid JSON output cannot refresh purpose evidence; an accepted validator can', async () => {
    configure()
    values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([identity]))
    const proofAt = Date.now() - 10000
    const scope = await textAi.textAiProviderKeyScope(provider)
    values.set('AI_AUTO_READINESS:ZAI:' + model, JSON.stringify({
      state: 'READY', source: 'probe', at: proofAt, until: proofAt + 86400000, keyScope: scope, checks: { CHAT: proofAt },
    }))
    const calls = responses()
    const requestWith = (validate: () => void) => textAi.textAiCompleteJson({
      purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: 'only the student task' }],
      deadlineMs: Date.now() + 5000, validate,
    })
    await expect(requestWith(() => {
      throw Object.assign(new Error('invalid domain record'), { code: 'VALIDATION_REJECTED' })
    })).rejects.toThrow()
    expect(state().checks.CHAT).toBe(proofAt)
    await requestWith(() => {})
    expect(state().checks.CHAT).toBeGreaterThan(proofAt)
    expect(state().checks.REVIEW).toBeUndefined()
    expect(calls).toEqual(['student', 'student'])
  })

  test('inventory tries a missing-price route without inventing free billing, then accepts explicit zero price', async () => {
    configure()
    const calls = responses()
    const result = await cycle()
    expect(result.models).toContain(model)
    expect(rank()).toMatchObject(identity)
    expect(state().state).toBe('READY')
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('unknown')
    await request()
    expect(calls).toEqual(['health', 'student'])
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('unknown')
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT')!).tier).toBe('unknown')
    zaiRows = [{ id: model, pricing: { input: '0', output: '0' } }]
    await cycle()
    expect(rank()?.costTier).toBe('free')
    expect(state().state).toBe('READY')
    await request()
    expect(calls).toEqual(['health', 'student', 'health', 'student'])
  })

  for (const mode of ['last_resort', 'critical_first']) test('unknown trials remain unknown and never reserve paid allowance in ' + mode, async () => {
    configure()
    const calls = responses()
    values.set('AI_PAID_USAGE_MODE', mode)
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    const refresh = await cycle()
    expect(refresh.models).toContain(model)
    expect(refresh.probedModels).toEqual([model])
    expect(state().state).toBe('READY')
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('unknown')
    await request()
    expect(calls).toEqual(['health', 'student'])
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('unknown')
    expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:'))).toBe(false)
    values.set('AI_PAID_USAGE_MODE', 'off')
    zaiRows = [{ id: model, pricing: { input: 0, output: 0 } }]
    await cycle()
    await request()
    expect(calls).toEqual(['health', 'student', 'health', 'student'])
    expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  test('stale nonempty CHAT reuses discovery lease and renews missing free task evidence once', async () => {
    configure()
    const old = db.$queryRawUnsafe
    const claims: string[] = []
    db.$queryRawUnsafe = async (sql: string) => {
      claims.push(sql.includes('AI_AUTO_TASK_BOOTSTRAP_LAST_RUN') ? 'catalog' : 'preflight')
      return [{ key: 'fixture' }]
    }
    try {
      const computedAt = new Date(Date.now() - 61 * 60_000).toISOString()
      values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ computedAt, candidates: [identity] }))
      zaiRows = [freeRow(model), { id: 'glm-extra:free' }]
      const calls = responses()
      const run = () => textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: 'only the student task' }] })
      await run()
      await run()
      expect(claims).toEqual(['catalog'])
      expect(calls).toEqual(['student', 'student'])
      expect(autoMode.isAutoRankingStale(values.get('AI_AUTO_RANKING:CHAT'), 60)).toBe(false)
      expect(state().checks.CHAT).toBeGreaterThan(0)
    } finally { db.$queryRawUnsafe = old }
  })

  test('published positive prices after classification require funded paid admission', async () => {
    configure()
    const calls = responses()
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    zaiRows = [freeRow(model)]
    await cycle()
    expect(calls).toEqual(['health'])
    const priced = textAi.__testCapabilityFromModelRowForTests({ pricing: { input: 0.01, output: 0.02 } })
    await autoRefresh.runAutoRefresh({
      store, providers: [provider], rankAfterRefresh: true,
      discover: async () => ({ provider, models: [model], discoveryOk: true, autoCapabilities: { [model]: priced } }),
    })
    expect(rank()?.costTier).toBe('paid')
    values.set('AI_PAID_USAGE_MODE', 'off')
    await expect(request()).rejects.toThrow()
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '0.00001')
    await expect(request()).rejects.toThrow()
    expect(calls).toEqual(['health'])
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    await request()
    expect(calls).toEqual(['health', 'student'])
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT')!).tier).toBe('paid')
  })

  test('an unknown trial does not fake paid billing when a paid budget is tiny', async () => {
    configure()
    const calls = responses()
    values.set('AI_PAID_USAGE_MODE', 'critical_first')
    expect((await cycle()).probedModels).toEqual([model])
    values.set('AI_PAID_DAILY_LIMIT_USD', '0.00001')
    const trial = await cycle()
    expect(trial.probedModels).toEqual([model])
    expect(rank()).toMatchObject(identity)
    expect(calls).toEqual(['health', 'health'])
    expect(state().state).toBe('READY')
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('unknown')
    expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  test('a check-in refusal is scoped to the tested route and can recover without relabeling the account', async () => {
    configure()
    const other = 'glm-4.6'
    const start = Date.now() - 7 * 60 * 60_000
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    const probes: string[] = []
    const check = (nowMs: number) => autoRefresh.runAutoRefresh({
      store, providers: [provider], probeProviders: [provider], probeModelsPerRun: 2, probeKinds: ['json'],
      rankAfterRefresh: true, nowMs, discover: async () => ({ provider, models: [model, other], discoveryOk: true, autoCapabilities: Object.fromEntries([model, other].map(id => [id, { costTier: 'free', costEvidence: 'zero_price' }])) }),
      callModel: async ({ prompt, model: id }) => {
        probes.push(id)
        return id === model && nowMs === start ? { ok: false, status: 402, error: 'daily check-in required', text: '' }
          : { ok: true, text: solveProbe(prompt) }
      },
    })
    await check(start)
    expect(state()).toMatchObject({ state: 'PAYMENT_REQUIRED', httpStatus: 402 })
    expect(JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + other)!).state).toBe('READY')
    await check(start + 60_000)
    expect(probes).toEqual([model, other, other])
    await check(Date.now())
    expect(probes).toEqual([model, other, other, model, other])
    expect(state().state).toBe('READY')
    expect(autoMode.autoCostTier(rank()!, undefined, new Set())).toBe('free')
    expect(values.has('AI_PROVIDER_TIERS')).toBe(false)
    expect(values.has('AI_PAID_MODELS')).toBe(false)
  })
})

describe('checkpointed database interruptions (PR 246 gaps)', () => {
  const dbError = (code: string) => Object.assign(new Error('isolated connection failure'), { code })

  test('the second paid reservation, for JSON repair, preserves a classified error only for checkpointed jobs', async () => {
    for (const preserve of [true, false]) {
      values.clear()
      textAi.__resetTextAiStateForTests()
      const error = dbError('P1017')
      const increments: [string, number][] = []
      const base = makeStore(values)
      textAi.__setTextAiSettingStoreForTests({
        ...base,
        async increment(key: string, amount: number) {
          increments.push([key, amount])
          // Day + month of the first reservation succeed; the fault is
          // inside the second reservation itself, after invalid JSON.
          if (increments.length === 3) throw error
          return base.increment(key, amount)
        },
      })
      values.set('AI_AUTO_MODE_ENABLED', '1')
      values.set('AI_PAID_USAGE_MODE', 'last_resort')
      values.set('GEMINI_API_KEY', 'fixture-paid-key-not-a-real-credential')
      values.set('AI_AUTO_READINESS:GEMINI:gemini-2.5-flash', readyFixture('fixture-paid-key-not-a-real-credential'))
      values.set('AI_AUTO_RANKING:ANALYSIS', JSON.stringify([{ provider: 'GEMINI', model: 'gemini-2.5-flash', costTier: 'paid', score: 100 }]))
      let completions = 0
      globalThis.fetch = mock(async (url: string | URL | Request) => {
        const urlText = String(url)
        if (urlText.includes(':generateContent')) {
          completions++
          return jsonResponse({ candidates: [{ content: { parts: [{ text: 'not json at all' }] } }] })
        }
        if (urlText.includes('/v1beta/models')) return jsonResponse({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] })
        throw new Error(`unexpected fetch: ${urlText}`)
      }) as any
      const request = {
        system: 'test', history: [{ role: 'user' as const, text: 'hello' }],
        purpose: 'ANALYSIS' as const, preserveDbSettingsConnectionError: preserve,
      }
      if (preserve) {
        // Same object and code, never a NO_BALANCE router verdict, and
        // no immediate repair call was issued.
        await expect(textAi.textAiCompleteJson(request)).rejects.toBe(error)
      } else {
        const caught = await textAi.textAiCompleteJson(request).catch((e: unknown) => e)
        expect(caught).not.toBe(error)
        expect(String((caught as Error).message)).toContain('TEXT_AI_ROUTER_FAILED')
      }
      expect(completions).toBe(1) // the first call really happened
      expect(increments).toHaveLength(3)
      expect(increments[2][0]).toBe(increments[0][0])
      // Only the completed first reservation is counted in this fixture,
      // where the second increment is known not to have applied.
      expect(Number(values.get(increments[0][0]))).toBe(increments[0][1])
      expect(Number(values.get(increments[1][0]))).toBe(increments[1][1])
    }
  })

  test('a concurrent discovery connection error settles in-flight workers and ranks nothing after it', async () => {
    const backing = new Map<string, string>()
    const error = dbError('P1017')
    const finished: string[] = []
    await expect(autoRefresh.bootstrapAutoRankingsForTask({
      store: makeStore(backing), providers: ['DBDOWN', 'SLOWGOOD', 'ORDINARY'], claim: async () => true,
      preserveDbConnectionError: true,
      discover: async (provider) => {
        if (provider === 'SLOWGOOD') await new Promise((resolve) => setTimeout(resolve, 25))
        finished.push(provider)
        if (provider === 'DBDOWN') throw error
        if (provider === 'ORDINARY') throw new Error('provider 500')
        return { provider, models: ['slow-model'], discoveryOk: true }
      },
    })).rejects.toBe(error)
    expect(finished.sort()).toEqual(['DBDOWN', 'ORDINARY', 'SLOWGOOD'])
    expect([...backing.keys()].filter((key) => key.startsWith('AI_AUTO_RANKING:'))).toEqual([])
  })

  test('probe, ranking/stats and ranking-write connection errors all escape the serialized write chain', async () => {
    for (const stage of ['capabilities', 'probes', 'stats', 'write'] as const) {
      const backing = new Map<string, string>()
      const base = makeStore(backing)
      const error = dbError(stage === 'write' ? 'P2024' : 'P1017')
      let faults = 0
      const store = {
        ...base,
        async read(keys: string[]) {
          const hit = stage === 'probes' ? keys.includes('AI_AUTO_CAPABILITY_PROBES:GEMINI')
            : stage === 'stats' && keys.some((key) => key.startsWith('AI_MODEL_STATS:'))
          if (hit) { faults++; throw error }
          return base.read(keys)
        },
        async write(key: string, value: string) {
          if (stage === 'write' && key.startsWith('AI_AUTO_RANKING:')) { faults++; throw error }
          return base.write(key, value)
        },
      }
      await expect(autoRefresh.bootstrapAutoRankingsForTask({
        store, providers: ['GEMINI'], claim: async () => true, preserveDbConnectionError: true,
        discover: async (provider) => ({ provider, models: ['gemini-model'], discoveryOk: true }),
        capabilitiesForProvider: async () => { if (stage === 'capabilities') { faults++; throw error } return {} },
      })).rejects.toBe(error)
      expect(faults).toBe(1)
    }
  })

  test('a queued ranking write never runs after an earlier connection error', async () => {
    const backing = new Map<string, string>()
    const base = makeStore(backing)
    const error = dbError('P1017')
    const probeReads: string[] = []
    await expect(autoRefresh.bootstrapAutoRankingsForTask({
      store: {
        ...base,
        async read(keys: string[]) {
          const probe = keys.find((key) => key.startsWith('AI_AUTO_CAPABILITY_PROBES:'))
          if (probe) { probeReads.push(probe); throw error }
          return base.read(keys)
        },
      },
      providers: ['FIRST', 'SECOND'], claim: async () => true, preserveDbConnectionError: true,
      discover: async (provider) => ({ provider, models: [`${provider.toLowerCase()}-model`], discoveryOk: true }),
    })).rejects.toBe(error)
    expect(probeReads).toHaveLength(1)
  })

  test('unprotected callers, ordinary failures and catalog timeouts keep the best-effort summary', async () => {
    const backing = new Map<string, string>()
    const base = makeStore(backing)
    const unprotected = await autoRefresh.bootstrapAutoRankingsForTask({
      store: { ...base, async write(key: string, value: string) {
        if (key.startsWith('AI_AUTO_RANKING:')) throw dbError('P1017')
        return base.write(key, value)
      } },
      providers: ['GEMINI'], claim: async () => true,
      discover: async (provider) => ({ provider, models: ['gemini-model'], discoveryOk: true }),
    })
    expect(unprotected).toMatchObject({ claimed: true, ranked: [], failed: ['GEMINI'] })

    const ordinaryBacking = new Map<string, string>()
    const ordinary = await autoRefresh.bootstrapAutoRankingsForTask({
      store: makeStore(ordinaryBacking), providers: ['BROKEN', 'GOOD'], claim: async () => true,
      preserveDbConnectionError: true, timeBudgetMs: 1000,
      discover: async (provider) => {
        if (provider === 'BROKEN') throw new Error('provider 500')
        return { provider, models: ['good-model'], discoveryOk: true }
      },
    })
    expect(ordinary.failed).toEqual(['BROKEN'])
    expect(ordinary.ranked).toEqual(['GOOD'])

    const timedOut = await autoRefresh.bootstrapAutoRankingsForTask({
      store: makeStore(new Map()), providers: ['SLOW'], claim: async () => true,
      preserveDbConnectionError: true, timeBudgetMs: 1000,
      discover: async (provider) => {
        await new Promise((resolve) => setTimeout(resolve, 1100))
        return { provider, models: ['late-model'], discoveryOk: true }
      },
    })
    expect(timedOut).toMatchObject({ claimed: true, ranked: [], failed: ['SLOW'] })
  })
})

describe('scope recovery', () => {
  const provider = 'ZAI'
  const model = 'glm-4.5'
  const reserve = 'glm-4.6'
  const pending = (purpose: string) => autoMode.noModelPendingKey(purpose)
  const key = 'AI_AUTO_READINESS:ZAI:' + model
  const row = (id: string) => ({ provider, model: id, costTier: 'free' as const, costEvidence: 'zero_price' as const })
  const seed = (purpose: string) => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    const at = new Date().toISOString()
    values.set(pending(purpose), JSON.stringify({ at, updatedAt: at, purpose, status: 'PENDING_CHOICE', cause: 'PROVEN_EMPTY' }))
  }
  let tick = 0
  const refresh = (models = [model], storage: typeof store = recoveryStore(values)) => autoRefresh.runAutoRefresh({
    nowMs: Date.now() + tick++, store: storage, providers: [provider], rankAfterRefresh: true,
    discover: async () => ({ provider, models, discoveryOk: true }),
    capabilitiesForProvider: async () => Object.fromEntries(models.map(id => [id, { ...row(id), vision: true, audit: true, contextLength: 128000 }])),
  })

  for (const purpose of autoMode.AUTO_PURPOSES) test('only fresh, scoped task evidence clears ' + purpose, async () => {
    seed(purpose)
    const saved = values.get(pending(purpose))
    const ready = JSON.parse(readyFixture('test-zai-key'))
    values.set(key, JSON.stringify({ ...ready, checks: { ...ready.checks, [purpose]: Date.now() - 86401000 } }))
    await refresh()
    expect(values.get(pending(purpose))).toBe(saved)
    values.set(key, readyFixture('previous-key'))
    await refresh()
    expect(values.get(pending(purpose))).toBe(saved)
    values.set(key, JSON.stringify(ready))
    await refresh()
    expect(values.get(pending(purpose))).toBe('')
    expect(fetchCalls).toEqual([])
  })

  for (const change of ['expiry', 'rotation', 'quota', 'health', 'lost proof', 'failed check', 'late rotation', 'stable']) {
    test('decision boundary during readiness read: ' + change, async () => {
      seed('CHAT')
      const event = pending('CHAT')
      const original = values.get(event)
      const ready = JSON.parse(readyFixture('test-zai-key'))
      const expires = ready.at + 60000
      ready.checks.CHAT = expires - 86400000
      values.set(key, JSON.stringify(ready))
      let now = expires - 1
      let proofReads = 0
      let changed = false
      let clears = 0
      const controlled = {
        ...store,
        decisionNow: () => now,
        async read(keys: string[]) {
          const result = await store.read(keys)
          if (keys.includes(key) && ++proofReads === (change === 'late rotation' ? 2 : 1)) {
            changed = true
            if (change === 'expiry') now = expires
            if (change === 'rotation' || change === 'late rotation') process.env.ZAI_API_KEY = 'different-key'
            if (change === 'quota') values.set(key, JSON.stringify({ ...ready, state: 'QUOTA', until: expires + 60000 }))
            if (change === 'health') values.set('AI_MODEL_HEALTH:ZAI:' + model, JSON.stringify({
              ok: false, checkedAt: new Date().toISOString(), status: 403, keyScope: ready.keyScope,
            }))
            if (change === 'lost proof') values.delete(key)
            if (change === 'failed check') values.set(autoRefresh.taskPreflightKey('CHAT'), JSON.stringify({
              at: ready.at, kind: 'text', verdicts: [{ provider, model, pass: false, available: true, latencyMs: 1 }],
            }))
          }
          return result
        },
        async compareAndSet(k: string, expected: string, next: string) {
          if (k === event) clears++
          if ((values.get(k) || '') !== expected) return false
          values.set(k, next)
          return true
        },
      }
      await refresh([model], controlled)
      expect(changed).toBe(true)
      expect(clears).toBe(change === 'stable' ? 1 : 0)
      expect(values.get(event)).toBe(change === 'stable' ? '' : original)
      expect(fetchCalls).toEqual([])
    })
  }

  test('decision boundary without CAS cannot erase a pending report', async () => {
    seed('CHAT')
    const original = values.get(pending('CHAT'))
    values.set(key, readyFixture('test-zai-key'))
    await refresh([model], makeStore(values))
    expect(values.get(pending('CHAT'))).toBe(original)
  })

  test('decision boundary after a slow successful preflight keeps expired pending', async () => {
    seed('CHAT')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([row(model)]))
    const at = Date.now()
    let now = at
    const controlled = { ...recoveryStore(values), decisionNow: () => now }
    const scope = await textAi.textAiProviderKeyScope(provider)
    const event = pending('CHAT')
    const original = values.get(event)
    await autoRefresh.preflightAutoCandidatesForTask({
      store: controlled, purpose: 'CHAT', candidates: [row(model)], keyScopeForProvider: () => scope,
      nowMs: at, claim: async () => true, callModel: async ({ prompt }) => {
        now += 86400000
        return { ok: true, text: solveProbe(prompt) }
      },
    })
    expect(JSON.parse(values.get(key)!)).toMatchObject({ state: 'READY', until: now })
    expect(values.get(event)).toBe(original)
  })

  test('a concurrent report survives recovery until the next verified refresh', async () => {
    seed('CHAT')
    const event = pending('CHAT')
    const newer = JSON.stringify({ ...JSON.parse(values.get(event)!), cause: 'NEVER_COMPUTED' })
    const cas = {
      ...store,
      async compareAndSet(k: string, expected: string, next: string) {
        if (k === event) values.set(k, newer)
        if ((values.get(k) || '') !== expected) return false
        values.set(k, next)
        return true
      },
    }
    values.set(key, readyFixture('test-zai-key'))
    await refresh([model], cas)
    expect(values.get(event)).toBe(newer)
    await refresh([model], cas)
    expect(autoMode.parseNoModelPendingEvent(values.get(event))).toBeNull()
    expect(values.get(event)).toBe('')
  })

  for (const status of [402, 429]) test('scoped block survives a saved pass until expiry ' + status, async () => {
    const now = Date.now()
    const scope = await textAi.textAiProviderKeyScope(provider)
    const calls: number[] = []
    const check = (nowMs: number) => autoRefresh.preflightAutoCandidatesForTask({
      store, purpose: 'CHAT', candidates: [row(model)], keyScopeForProvider: () => scope,
      nowMs, claim: async () => true, callModel: async ({ prompt }) => {
        calls.push(nowMs)
        return { ok: true, text: solveProbe(prompt) }
      },
    })
    await check(now)
    const until = now + (status === 402 ? 360 : 15) * 60000
    values.set(key, JSON.stringify({ keyScope: scope, source: 'task', state: status === 402 ? 'PAYMENT_REQUIRED' : 'QUOTA', at: now, until }))
    expect(await check(until - 1)).toEqual([])
    expect(calls).toEqual([now])
    await check(until)
    expect(calls).toEqual([now, until])
    expect(JSON.parse(values.get(key)!)).toMatchObject({ state: 'READY', checks: { CHAT: until } })
  })

  test('removal of the proven model and a later failed check keep the event', async () => {
    seed('CHAT')
    values.set(key, readyFixture('test-zai-key'))
    await refresh([reserve])
    expect(values.has(pending('CHAT'))).toBe(true)
    values.set(autoRefresh.taskPreflightKey('CHAT'), JSON.stringify({
      at: Date.now(), kind: 'json', verdicts: [{ provider, model, pass: false, available: true, latencyMs: 1 }],
    }))
    await refresh()
    expect(values.has(pending('CHAT'))).toBe(true)
    values.set('AI_AUTO_READINESS:ZAI:' + reserve, readyFixture('test-zai-key'))
    await refresh([model, reserve])
    expect(values.get(pending('CHAT'))).toBe('')
  })

  test('a scoped preflight does not reuse a pass after key rotation or lost proof', async () => {
    const calls: string[] = []
    const check = async () => {
      const scope = await textAi.textAiProviderKeyScope(provider)
      await autoRefresh.preflightAutoCandidatesForTask({
        store, purpose: 'CHAT', candidates: [row(model)], keyScopeForProvider: () => scope,
        claim: async () => true, callModel: async ({ prompt }) => {
          calls.push('probe')
          return { ok: true, text: solveProbe(prompt) }
        },
      })
    }
    await check()
    await check()
    expect(calls).toHaveLength(1)
    process.env.ZAI_API_KEY = 'rotated-fixture'
    await check()
    expect(calls).toHaveLength(2)
    values.delete(key)
    await check()
    expect(calls).toHaveLength(3)
  })

  test('real task follows catalog after rotation, background refresh clears pending after success', async () => {
    seed('CHAT')
    values.set('AI_AUTO_MODE_CONFIG', JSON.stringify({ probeBudgetPerRun: 1 }))
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([row(reserve), row(model)]))
    values.set(key, readyFixture('previous-key'))
    values.set(autoRefresh.taskPreflightKey('CHAT'), JSON.stringify({
      at: Date.now() - 1000, kind: 'json', verdicts: [{ provider, model, pass: true, available: true, latencyMs: 1 }],
    }))
    const old = db.$queryRawUnsafe
    const calls: string[] = []
    textAi.__setTextAiSettingStoreForTests(recoveryStore(values))
    db.$queryRawUnsafe = async () => [{ key: 'lease' }]
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      const id = JSON.parse(String(init?.body)).model
      const probe = String(init?.body).includes('Say hello in one short plain-text sentence.')
      calls.push(id + (probe ? ':probe' : ':task'))
      return jsonResponse({ choices: [{ message: { content: probe ? solveRequest(init) : '{"result":42}' } }] })
    }) as any
    try {
      await textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: 'synthetic' }] })
      expect(calls).toEqual([model + ':task'])
      await refresh([model, reserve])
      expect(values.get(pending('CHAT'))).toBe('')
    } finally { db.$queryRawUnsafe = old }
  })
})

describe('payment retry boundary', () => {
  const model = 'glm-4.5'
  const key = 'AI_AUTO_READINESS:ZAI:' + model
  const sixHours = 6 * 60 * 60_000
  const read = () => JSON.parse(values.get(key) || '{}')
  const refresh = () => autoRefresh.runAutoRefresh({
    store, providers: ['ZAI'], probeProviders: ['ZAI'], probeKinds: ['json'],
    discover: async () => ({ provider: 'ZAI', models: [model], discoveryOk: true }),
    callModel: autoRefresh.callPinnedAutoProbeModel,
  })

  for (const legacy of [false, true]) test(legacy ? 'legacy gap is not a second subscription failure' : 'delayed HTTP 402 ends at the dispatch cooldown', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
    const start = Date.now()
    const end = start + sixHours + 1000
    const calls: number[] = []
    const increments: string[] = []
    textAi.__setTextAiSettingStoreForTests({
      ...store, async increment(k: string, amount: number) {
        increments.push(k)
        return store.increment(k, amount)
      },
    })
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      calls.push(Date.now())
      if (calls.length === 1) {
        setSystemTime(new Date(start + 1000))
        return jsonResponse({ error: { message: 'model requires a subscription' } }, 402)
      }
      return jsonResponse({ choices: [{ message: { content: solveRequest(init) } }] })
    }) as any
    try {
      setSystemTime(new Date(start))
      await refresh()
      const block = values.get('AI_COOLDOWN:ZAI:1:' + model)!
      expect(JSON.parse(block)).toMatchObject({ status: 402, until: new Date(end).toISOString() })
      expect(read()).toMatchObject({ state: 'PAYMENT_REQUIRED', httpStatus: 402 })
      if (legacy) values.set(key, JSON.stringify({ ...read(), until: end - 1000 }))
      else expect(read().until).toBe(end)
      setSystemTime(new Date(end - 500))
      increments.length = 0
      const gap = await refresh()
      expect(gap.probes.length).toBe(legacy ? 1 : 0)
      expect(calls).toEqual([start])
      expect(increments.filter(k => k.startsWith('AI_PAID_SPEND:'))).toEqual([])
      expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
      expect(values.get('AI_COOLDOWN:ZAI:1:' + model)).toBe(block)
      expect(read().until).toBe(end)
      setSystemTime(new Date(end))
      await refresh()
      expect(calls).toEqual([start, end])
      expect(read()).toMatchObject({ state: 'READY', at: end })
    } finally { setSystemTime() }
  })

  test('preflight keeps the exact remaining 402 time and the existing 429 floor', async () => {
    const now = Date.now()
    const scope = await textAi.textAiProviderKeyScope('ZAI')
    for (const [status, wait, duration] of [[402, 500, 500], [402, 0, sixHours], [429, 500, 60000], [429, 90000, 90000]]) {
      values.delete(key)
      values.delete(autoRefresh.taskPreflightKey('CHAT'))
      await autoRefresh.preflightAutoCandidatesForTask({
        store, purpose: 'CHAT', nowMs: now, keyScopeForProvider: () => scope,
        candidates: [{ provider: 'ZAI', model, costTier: 'free', costEvidence: 'zero_price' }],
        claim: async () => true,
        callModel: async () => ({ ok: false, status, text: '', retryAt: wait ? now + wait : undefined }),
      })
      expect(read().until).toBe(now + duration)
    }
  })
})

describe('periodic task contracts', () => {
  const primary = 'glm-4.5'
  const backup = 'glm-4.6'
  const answer = '{"probe":true,"value":42}'
  const run = (purpose: 'CHAT' | 'ANALYSIS' | 'REVIEW' | 'LONG_CONTEXT') => textAi.textAiCompleteJson({
    purpose, system: 'fixture', history: [{ role: 'user', text: 'synthetic' }], deadlineMs: Date.now() + 10000,
  })
  const proof = (model: string) => JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + model) || '{}').checks || {}

  for (const [purpose, malformed] of [
    ['ANALYSIS', '{"probe":true,"value":[42]}'],
    ['LONG_CONTEXT', 'NOT ACCEPTED'],
  ] as const) test('HTTP 200 cannot qualify ' + purpose + ' with a mismatched answer', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
    const calls: string[] = []
    let response = answer
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)).model)
      return jsonResponse({ choices: [{ message: { content: response === answer ? solveRequest(init) : response } }] }, 200)
    }) as any
    const cycle = (kind: 'json' | 'long-context') => autoRefresh.runAutoRefresh({
      store, providers: ['ZAI'], probeProviders: ['ZAI'], probeKinds: [kind], rankAfterRefresh: true,
      discover: async () => ({ provider: 'ZAI', models: [primary], discoveryOk: true }),
      callModel: autoRefresh.callPinnedAutoProbeModel,
    })
    await cycle('json')
    expect(Object.keys(proof(primary))).toEqual(['CHAT'])
    response = malformed
    const result = await cycle(purpose === 'ANALYSIS' ? 'json' : 'long-context')
    expect(result.probes[0].purpose).toBe(purpose)
    expect(calls).toEqual([primary, primary])
    expect(result.probes[0].pass).toBe(false)
    expect(proof(primary)[purpose]).toBeFalsy()
    response = answer
    await run(purpose)
    await run('CHAT')
    expect(calls).toHaveLength(4)
    expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
  })

  test('mixed inventory rotates and renews only verified purposes after expiry', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    const models = [primary, 'anonymous:free', backup]
    const free = { costTier: 'free' as const, costEvidence: 'zero_price' as const }
    const catalog = {
      [primary]: { ...free, audit: false, vision: false, ocr: false },
      [backup]: { ...free, audit: true, vision: true },
    }
    const routed: string[] = []
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      routed.push(JSON.parse(String(init?.body)).model)
      return jsonResponse({ choices: [{ message: { content: answer } }] })
    }) as any
    const visits: string[] = []
    const cycle = async () => {
      const result = await autoRefresh.runAutoRefresh({
        store, providers: ['ZAI'], probeProviders: ['ZAI'], probeModelsPerRun: 1,
        probeKinds: ['json', 'ocr'], rankAfterRefresh: true,
        discover: async () => ({ provider: 'ZAI', models, discoveryOk: true }),
        capabilitiesForProvider: async () => catalog,
        callModel: async ({ prompt, model, purpose, planted, kind }) => {
          visits.push(model + '/' + purpose)
          if (kind === 'ocr') return { ok: true, text: String(planted) }
          if (kind === 'long-context') return { ok: true, text: solveProbe(prompt) }
          return { ok: true, text: model === primary && purpose !== 'CHAT' ? '{}' : solveProbe(prompt) }
        },
      })
      expect(result.probedModels.length).toBeLessThanOrEqual(1)
      expect(result.probes.length).toBeLessThanOrEqual(2)
    }
    const start = Date.now()
    try {
      setSystemTime(new Date(start))
      await cycle()
      await cycle()
      await cycle()
      expect(visits).toEqual([primary + '/CHAT', 'anonymous:free/CHAT', 'anonymous:free/VISION', backup + '/CHAT', backup + '/VISION'])
      expect(Object.keys(proof(backup)).sort()).toEqual(['CHAT', 'VISION'])
      expect(proof(backup).ANALYSIS).toBeFalsy()
      expect(routed).toEqual([])
      for (let i = 0; i < 15; i++) await cycle()
      expect(visits).not.toContain(primary + '/REVIEW')
      expect(visits).not.toContain(primary + '/VISION')
      expect(visits.some(v => v.startsWith('anonymous:free/'))).toBe(true)
      const anonymous = autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:CHAT')).find(row => row.model === 'anonymous:free')!
      expect(autoMode.autoCostTier(anonymous, undefined, new Set())).toBe('unknown')
      expect(proof(primary).ANALYSIS).toBeFalsy()
      await run('ANALYSIS')
      await run('REVIEW')
      expect(routed).toEqual([backup, backup])
      setSystemTime(new Date(start + 86400000))
      await run('REVIEW')
      expect(routed).toEqual([backup, backup, backup])
      for (let i = 0; i < 12 && !(proof(backup).REVIEW > start); i++) await cycle()
      expect(proof(backup).REVIEW).toBeGreaterThan(start)
      await run('REVIEW')
      expect(routed).toEqual([backup, backup, backup, backup])
      expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
    } finally { setSystemTime() }
  })
})

for (const purpose of autoMode.AUTO_PURPOSES.filter(p => p !== 'VISION' && p !== 'CHAT')) {
  test('constant reply cannot qualify ' + purpose, async () => {
    const scope = await textAi.textAiProviderKeyScope('ZAI')
    let calls = 0
    await autoRefresh.preflightAutoCandidatesForTask({
      store, purpose, keyScopeForProvider: () => scope, claim: async () => true,
      candidates: [{ provider: 'ZAI', model: 'glm-4.5', costTier: 'free', costEvidence: 'zero_price' }],
      callModel: async ({ kind }) => {
        calls++
        return { ok: true, text: kind === 'json' ? '{"probe":true,"value":42}' : 'ACCEPTED' }
      },
    })
    expect(calls).toBe(1)
    const snapshot = JSON.parse(values.get(autoRefresh.taskPreflightKey(purpose))!)
    expect(snapshot.verdicts[0].pass).toBe(false)
    expect(values.has('AI_AUTO_READINESS:ZAI:glm-4.5')).toBe(false)
  })
}

test('CHAT qualifies a model that returns ordinary nonempty text without testing extraction', async () => {
  const { evaluateProbeResponse, probeCapabilityUpdate } = await import('../../src/lib/ai-capability-probes')
  const probe = autoRefresh.taskProbe('CHAT', 710)
  expect(probe.kind).toBe('text')
  expect(probe.prompt).not.toContain('JSON')
  expect(evaluateProbeResponse(probe.kind, {ok:true,text:'أهلًا، كيف أساعدك؟'}, probe).pass).toBe(true)
  expect(evaluateProbeResponse(probe.kind, {ok:true,text:'  '}, probe).pass).toBe(false)
  expect(evaluateProbeResponse(probe.kind, {ok:false,text:'hello',status:429}, probe).pass).toBe(false)
  expect(probeCapabilityUpdate(probe.kind, true)).toEqual({})
})

test('simple specialized task examples use text, not arithmetic or JSON; retrieval stays bounded', async () => {
  const { evaluateProbeResponse } = await import('../../src/lib/ai-capability-probes')
  for (const purpose of autoMode.AUTO_PURPOSES.filter(p => p !== 'VISION' && p !== 'CHAT')) {
    const first = autoRefresh.taskProbe(purpose, 710)
    const reply = { ok: true, text: solveProbe(first.prompt) }
    expect(evaluateProbeResponse(first.kind, reply, first).pass).toBe(true)
    expect(evaluateProbeResponse(first.kind, {ok:true,text:'unrelated'}, first).pass).toBe(false)
    if (first.planted) expect(evaluateProbeResponse(first.kind, {ok:true,text:first.planted + ' is wrong'}, first).pass).toBe(false)
    expect(first.prompt).not.toContain('Reply ONLY as JSON')
    if (purpose === 'LONG_CONTEXT') {
      expect(first.inputChars).toBe(8000)
      expect(first.prompt.indexOf(reply.text)).toBeGreaterThan(7900)
      expect(first.prompt.length).toBeLessThan(8100)
    } else expect(first.kind).toBe('text')
  }
})

test('legacy CHAT evidence keeps its own expiry without acquiring any other purpose', async () => {
  const { readVerdict, readinessForTask } = await import('../../src/lib/ai-auto-readiness')
  const keyScope = await textAi.textAiProviderKeyScope('ZAI')
  const at = Date.now()
  const until = at + 86400000
  const raw = JSON.stringify({ state: 'READY', source: 'probe', at, until, keyScope, checks: { CHAT: at } })
  const record = readVerdict(raw, until - 1, keyScope)
  expect(readinessForTask(record, 'CHAT', until - 1)?.until).toBe(until)
  expect(readinessForTask(record, 'ANALYSIS', until - 1)).toBeUndefined()
  expect(readinessForTask(record, 'CHAT', until)).toBeUndefined()
  expect(fetchCalls).toEqual([])
})

describe('pinned usage', () => {
  const provider = 'ZAI'
  const model = 'glm-4.5'
  const candidate = { provider, model, costTier: 'free' as const, costEvidence: 'zero_price' as const }
  const originalCreate = db.aiUsageLog.create
  const usage: string[] = []
  const sent: string[] = []
  mock.module('@/lib/ai', () => ({
    getZAI: async () => ({ chat: { completions: {
      createVision: async (body: { model: string; messages: unknown[] }) => {
        sent.push(body.model + (JSON.stringify(body.messages).includes('image/png') ? ':image' : ':text'))
        return { choices: [{ message: { content: 'unreadable' } }] }
      },
    } } }),
  }))
  beforeEach(() => {
    usage.length = sent.length = 0
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PROVIDER_TIERS', 'ZAI:FREE')
    db.aiUsageLog.create = async ({ data }: { data: { taskType: string } }) => { usage.push(data.taskType); return {} }
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      const vision = String(init?.body).includes('image/png')
      sent.push(body.model + (vision ? ':image' : ':text'))
      return jsonResponse({ choices: [{ message: { content: vision ? 'unreadable' : solveRequest(init) } }] })
    }) as any
  })
  afterEach(() => { db.aiUsageLog.create = originalCreate })

  for (const purpose of autoMode.AUTO_PURPOSES) test('fast probe is distinct from task success for ' + purpose, async () => {
    const scope = await textAi.textAiProviderKeyScope(provider)
    await autoRefresh.preflightAutoCandidatesForTask({
      store, purpose, candidates: [candidate], claim: async () => true,
      keyScopeForProvider: () => scope, callModel: autoRefresh.callFastAutoProbeModel,
    })
    expect(sent).toEqual([model + (purpose === 'VISION' ? ':image' : ':text')])
    expect(await store.scan('AI_MODEL_STATS:')).toEqual({})
    expect(await store.scan('AI_AUTO_LAST_SUCCESS:')).toEqual({})
    expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
    const record = JSON.parse(values.get('AI_AUTO_READINESS:ZAI:' + model) || '{}')
    if (purpose === 'VISION') expect(record.checks).toBeUndefined()
    else {
      expect(record.source).toBe('probe')
      expect(Object.keys(record.checks)).toEqual([purpose])
    }
    expect(usage).toEqual(['AUTO_PROBE_' + purpose])
  })

  test('pinned unknown is tried once without relabeling or reserving paid spend', async () => {
    values.set('AI_PROVIDER_TIERS', '')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model, costTier: 'unknown' }]))
    const result = await autoRefresh.callPinnedAutoProbeModel({ ...autoRefresh.taskProbe('REVIEW'), provider, model })
    expect(result.policyBlocked).not.toBe(true)
    expect(sent).toEqual([model + ':text'])
    expect(usage).toEqual(['AUTO_PROBE_REVIEW'])
    expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
    const row = autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:CHAT'))[0]
    expect(autoMode.autoCostTier(row, undefined, new Set())).toBe('unknown')
  })

  test('pinned exclusion at dispatch for paid', async () => {
    values.set('AI_PROVIDER_TIERS', '')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model, costTier: 'paid' }]))
    const result = await autoRefresh.callPinnedAutoProbeModel({ ...autoRefresh.taskProbe('REVIEW'), provider, model })
    expect(result.policyBlocked).toBe(true)
    expect(sent).toEqual([])
    expect(usage).toEqual([])
    expect(await store.scan('AI_PAID_SPEND:')).toEqual({})
  })

  test('scheduled analysis stays pinned despite an unrelated review exclusion', async () => {
    const cycle = () => autoRefresh.runAutoRefresh({
      store, providers: [provider], probeProviders: [provider], probeKinds: ['json'], rankAfterRefresh: true,
      discover: async () => ({ provider, models: [model], discoveryOk: true }),
      capabilitiesForProvider: async () => ({ [model]: { ...candidate, audit: false, extraction: true } }),
      callModel: autoRefresh.callPinnedAutoProbeModel,
    })
    await cycle()
    await cycle()
    const ranking = autoMode.parseAutoRanking(values.get('AI_AUTO_RANKING:REVIEW'))
    expect(ranking[0].excludedReason).toBe('CAPABILITY_MISSING:audit')
    expect(await store.scan('AI_MODEL_STATS:')).toEqual({})
    expect(await store.scan('AI_AUTO_LAST_SUCCESS:')).toEqual({})
    await textAi.textAiCompleteJson({ purpose: 'ANALYSIS', system: 'fixture', history: [{ role: 'user', text: 'sample' }], deadlineMs: Date.now() + 10000 })
    expect(sent).toEqual(Array(3).fill(model + ':text'))
    expect(values.has('AI_AUTO_LAST_SUCCESS:ANALYSIS')).toBe(true)
    expect(values.has('AI_AUTO_LAST_SUCCESS:CHAT')).toBe(false)
    expect(usage).toEqual(['AUTO_PROBE_CHAT', 'AUTO_PROBE_ANALYSIS', 'ANALYSIS'])
  })
})
