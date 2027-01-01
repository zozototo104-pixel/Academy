/// <reference types="bun-types" />
import { readyFixture } from './auto-ready-fixture'
import { createHash } from 'node:crypto'
import { readinessKeyScope, verdict } from '../../src/lib/ai-auto-readiness'
import { afterAll, afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test'

// Step 1 — Part 1 toggle + override contract. The router is driven for
// real with stubbed HTTP (same pattern as tests/ai/ai-apinex-provider.test.ts
// and tests/books/book-ocr-router-failover.test.ts); strict-provider keys
// (GROQ, OPENAI_COMPAT) come via process.env because plaintext Setting
// rows for those providers are dropped by decryptSettingValue
// (text-ai.ts:1156/1176 — step-0 spike finding).
const values = new Map<string, string>()
const originalFetch = globalThis.fetch
const originalEnv: Record<string, string | undefined> = {
  GROQ_API_KEY: process.env.GROQ_API_KEY,
  OPENAI_COMPAT_API_KEY: process.env.OPENAI_COMPAT_API_KEY,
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
const stageRunner = await import('../../src/lib/ai-stage-runner')
const stageProfiles = await import('../../src/lib/ai-stage-profiles')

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
const store = makeStore(values)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// Records every provider attempt (discovery /models calls excluded).
function installFetch() {
  const calls: Array<{ url: string; model: string }> = []
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    const urlText = String(url)
    if (urlText.includes('generativelanguage.googleapis.com/v1beta/models?')) {
      return jsonResponse({ models: [
        { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
      ] })
    }
    if (urlText.includes(':generateContent')) {
      const model = decodeURIComponent(urlText.split('/models/')[1].split(':')[0])
      calls.push({ url: urlText, model })
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"ok":"gemini"}' }] } }] })
    }
    if (urlText.endsWith('/models')) {
      return jsonResponse({ data: [{ id: 'llama-3.3-70b-versatile', context_length: 131072 }] })
    }
    if (urlText.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init?.body || '{}'))
      calls.push({ url: urlText, model: body.model })
      return jsonResponse({ choices: [{ message: { content: '{"ok":"groq"}' } }] })
    }
    throw new Error(`unexpected fetch: ${urlText}`)
  }) as any
  return calls
}

function configureTwoProviders() {
  values.set('AI_TEXT_PROVIDER', 'GEMINI')
  values.set('AI_PROVIDER_FALLBACK_ORDER', 'GEMINI,GROQ')
  values.set('GEMINI_API_KEY', 'test-gemini-key')
  values.set('GEMINI_TEXT_MODEL', 'gemini-3.5-flash-lite')
  values.set('GROQ_TEXT_MODEL', 'llama-3.3-70b-versatile')
  process.env.GROQ_API_KEY = 'gsk-test-key'
}

function configureReadyProviders() {
  configureTwoProviders()
  values.set('AI_PROVIDER_TIERS', 'GROQ:FREE,GEMINI:FREE')
  values.set('AI_AUTO_READINESS:GROQ:llama-3.3-70b-versatile', readyFixture('gsk-test-key'))
  values.set('AI_AUTO_READINESS:GEMINI:gemini-3.5-flash-lite', readyFixture('test-gemini-key'))
}

const MANUAL_KEYS = [
  'AI_TEXT_PROVIDER', 'AI_ROUTER_POLICY', 'AI_PROVIDER_FALLBACK_ORDER',
  'AI_PROVIDER_FALLBACK_ORDER_ENABLED', 'GEMINI_TEXT_MODEL', 'GROQ_TEXT_MODEL',
  'AI_PAID_USAGE_MODE', 'AI_PAID_MODELS',
]

beforeEach(() => {
  values.clear()
  globalThis.fetch = originalFetch
  delete process.env.GROQ_API_KEY
  delete process.env.OPENAI_COMPAT_API_KEY
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
})

afterEach(() => {
  globalThis.fetch = originalFetch
  stageProfiles.__setStageProfileStoreForTests(null)
})

afterAll(() => {
  textAi.__setTextAiSettingStoreForTests(null)
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

describe('auto-mode toggle (pure helpers)', () => {
  test('toggle is OFF by default: empty, 0, false and garbage all read OFF', () => {
    expect(autoMode.isAutoModeEnabled(undefined)).toBe(false)
    expect(autoMode.isAutoModeEnabled({})).toBe(false)
    expect(autoMode.isAutoModeEnabled({ AI_AUTO_MODE_ENABLED: '' })).toBe(false)
    expect(autoMode.isAutoModeEnabled({ AI_AUTO_MODE_ENABLED: '0' })).toBe(false)
    expect(autoMode.isAutoModeEnabled({ AI_AUTO_MODE_ENABLED: 'false' })).toBe(false)
    expect(autoMode.isAutoModeEnabled({ AI_AUTO_MODE_ENABLED: 'nope' })).toBe(false)
    expect(autoMode.isAutoModeEnabled({ autoMode: false })).toBe(false)
  })

  test('toggle reads ON from 1 / true / the settings() shape', () => {
    expect(autoMode.isAutoModeEnabled({ AI_AUTO_MODE_ENABLED: '1' })).toBe(true)
    expect(autoMode.isAutoModeEnabled({ AI_AUTO_MODE_ENABLED: 'true' })).toBe(true)
    expect(autoMode.isAutoModeEnabled({ autoMode: true })).toBe(true)
    expect(autoMode.isAutoModeEnabled('1')).toBe(true)
  })

  test('config parse falls back to defaults per field on bad JSON', () => {
    expect(autoMode.parseAutoModeConfig('')).toEqual(autoMode.DEFAULT_AUTO_MODE_CONFIG)
    expect(autoMode.parseAutoModeConfig('not-json')).toEqual(autoMode.DEFAULT_AUTO_MODE_CONFIG)
    expect(autoMode.parseAutoModeConfig('{"explorationRate":2}')).toEqual({
      ...autoMode.DEFAULT_AUTO_MODE_CONFIG, explorationRate: 1,
    })
    expect(autoMode.parseAutoModeConfig('{"refreshIntervalMinutes":30}')).toEqual({
      ...autoMode.DEFAULT_AUTO_MODE_CONFIG, refreshIntervalMinutes: 30,
    })
  })

  test('ranking parse drops invalid rows and dedupes, never invents models', () => {
    const parsed = autoMode.parseAutoRanking(JSON.stringify({
      candidates: [
        { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 0.9 },
        { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
        { provider: 'GEMINI', model: 'gemini-3.5-flash-lite' },
        { provider: '', model: 'x' },
        { provider: 'GROQ', model: '' },
      ],
    }))
    expect(parsed).toEqual([
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 0.9 },
      { provider: 'GEMINI', model: 'gemini-3.5-flash-lite' },
    ])
    expect(autoMode.parseAutoRanking('garbage')).toEqual([])
    expect(autoMode.parseAutoRanking('')).toEqual([])
  })

  test('modelCapabilitiesFor returns null on a cold discovery cache', async () => {
    textAi.__resetTextAiStateForTests()
    expect(await textAi.__testModelCapabilitiesForTests('GROQ', 'llama-3.3-70b-versatile')).toBeNull()
  })

  test('auto ranking bypasses manual strict allowlists but normal routing keeps them', () => {
    const args = { provider: 'GROQ' as const, models: ['llama-3.3-70b-versatile'], taskLevel: 'ACADEMIC_CRITICAL' as const, academicAllowlist: 'GEMINI:gemini-2.5-pro', academicStrict: true }
    expect(textAi.__testStrictCandidateModelsForTests(args)).toEqual([])
    expect(textAi.__testStrictCandidateModelsForTests({ ...args, autoOverride: true })).toEqual(['llama-3.3-70b-versatile'])
    const verifierArgs = { ...args, verifierCall: true, verifierStrict: true, verifierPreferred: 'GEMINI:gemini-2.5-pro' }
    expect(textAi.__testStrictCandidateModelsForTests(verifierArgs)).toEqual([])
    expect(textAi.__testStrictCandidateModelsForTests({ ...verifierArgs, autoOverride: true })).toEqual(['llama-3.3-70b-versatile'])
  })
})

describe('resolveAutoCandidates (pure choke point)', () => {
  const ranking = [
    { provider: 'GROQ', model: 'llama-3.3-70b-versatile', costTier: 'free' as const },
    { provider: 'GEMINI', model: 'gemini-3.5-flash-lite', costTier: 'free' as const },
  ]
  test('OFF is a no-op passthrough', () => {
    const out = autoMode.resolveAutoCandidates({
      autoMode: false, ranking,
      preferredProviders: ['GEMINI'], preferredModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
      restrictToModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
    })
    expect(out.autoOverride).toBe(false)
    expect(out.preferredProviders).toEqual(['GEMINI'])
    expect(out.restrictToModels).toEqual([{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }])
  })

  test('ON replaces inputs with the ranking and ignores restrictToModels', () => {
    const out = autoMode.resolveAutoCandidates({
      autoMode: true, ranking,
      preferredProviders: ['GEMINI'], preferredModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
      restrictToModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
    })
    expect(out.autoOverride).toBe(true)
    expect(out.preferredProviders).toEqual(['GROQ', 'GEMINI'])
    expect(out.preferredModels).toEqual([
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
      { provider: 'GEMINI', model: 'gemini-3.5-flash-lite' },
    ])
    expect(out.restrictToModels).toBeUndefined()
    expect(out.overriddenRestrictToModels).toEqual([{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }])
  })

  test('ON with an empty ranking never reactivates manual inputs', () => {
    const out = autoMode.resolveAutoCandidates({
      autoMode: true, ranking: [],
      preferredProviders: ['GEMINI'], preferredModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
    })
    expect(out.autoOverride).toBe(true)
    expect(out.preferredProviders).toEqual([])
    expect(out.autoCandidates).toEqual([])
    expect(out.excludedReasons).toContain('AUTO_NO_QUALIFIED_CANDIDATES')
  })

  test('exclusions are never overridden by the ranking', () => {
    const out = autoMode.resolveAutoCandidates({
      autoMode: true, ranking,
      excludeProviders: ['GROQ'],
      excludeModelFamilies: ['gemini'],
      modelFamily: (_p, m) => (m.includes('gemini') ? 'gemini' : 'llama'),
    })
    expect(out.autoCandidates).toEqual([])
    expect(out.autoOverride).toBe(true)
    expect(out.excludedReasons).toContain('GROQ:llama-3.3-70b-versatile EXCLUDED_PROVIDER')
    expect(out.excludedReasons).toContain('GEMINI:gemini-3.5-flash-lite EXCLUDED_FAMILY')
  })

  test('paid-blocked models are dropped from the ranking', () => {
    const out = autoMode.resolveAutoCandidates({
      autoMode: true,
      ranking: [{ provider: 'OPENAI_COMPAT', model: 'gpt-5-pro' }, { provider: 'GROQ', model: 'llama-3.3-70b-versatile', costTier: 'free' as const }],
      paidBlockedModels: ['gpt-5-pro'],
    })
    expect(out.autoCandidates).toEqual([{ provider: 'GROQ', model: 'llama-3.3-70b-versatile', costTier: 'free' as const }])
    expect(out.excludedReasons).toContain('OPENAI_COMPAT:gpt-5-pro PAID_BLOCKED')
  })
})

describe('toggle OFF parity at the router', () => {
  test('OFF: manual order wins — Gemini first, Groq never attempted', async () => {
    configureTwoProviders()
    const calls = installFetch()
    const reply = await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    expect(reply).toBe('{"ok":"gemini"}')
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe('gemini-3.5-flash-lite')
    expect(calls[0].url).toContain('generativelanguage.googleapis.com')
  })

  test('OFF: a stage-profile restrictToModels still pins the provider', async () => {
    configureTwoProviders()
    const calls = installFetch()
    const reply = await textAi.textAiCompleteJson({
      system: 'test', history: [{ role: 'user', text: 'hi' }],
      restrictToModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
    })
    expect(reply).toBe('{"ok":"gemini"}')
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe('gemini-3.5-flash-lite')
  })
})

describe('toggle ON override at the router', () => {
  test('ON: the auto ranking beats the manual order (Groq first)', async () => {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
      { provider: 'GEMINI', model: 'gemini-3.5-flash-lite' },
    ] }))
    const calls = installFetch()
    const reply = await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    expect(reply).toBe('{"ok":"groq"}')
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe('llama-3.3-70b-versatile')
    expect(calls[0].url).toContain('api.groq.com')
  })

  test('ON: restrictToModels is ignored for ranking (Groq attempted, not Gemini)', async () => {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
    ] }))
    const calls = installFetch()
    const reply = await textAi.textAiCompleteJson({
      system: 'test', history: [{ role: 'user', text: 'hi' }],
      restrictToModels: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
    })
    expect(reply).toBe('{"ok":"groq"}')
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe('llama-3.3-70b-versatile')
  })

  test('ON with an empty ranking fails closed if the bounded catalog bootstrap cannot run', async () => {
    configureTwoProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [] }))
    const calls = installFetch()
    // Decision 3 (Haris 2026-11-24): the failure is a typed error with
    // a recorded cause, AND a pending event is persisted so the
    // monitoring dashboard can show Haris the choice.
    let caught: any = null
    try {
      await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    } catch (e) { caught = e }
    expect(caught).toBeTruthy()
    expect(caught.code).toBe('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
    expect(caught.cause).toBe('PROVEN_EMPTY')
    expect(caught.message).toBe('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK:CHAT')
    expect(caught.purpose).toBe('CHAT')
    expect(caught.pendingKey).toBe('AI_AUTO_NO_MODEL_PENDING:CHAT')
    expect(calls).toHaveLength(0)
    const pending = JSON.parse(values.get('AI_AUTO_NO_MODEL_PENDING:CHAT') || 'null')
    expect(pending).toMatchObject({
      purpose: 'CHAT',
      status: 'PENDING_CHOICE',
      cause: 'PROVEN_EMPTY',
      excludedReasons: ['AUTO_NO_QUALIFIED_CANDIDATES'],
      rankingComputedAt: null,
      bootstrap: null,
      choice: null,
      choiceAt: null,
    })
    expect(typeof pending.at).toBe('string')
    expect(typeof pending.updatedAt).toBe('string')
  })

  test('REVIEW: a stored media-only ranking records an empty verifier pool without probing', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:REVIEW', JSON.stringify({
      computedAt: new Date().toISOString(),
      candidates: [{ provider: 'GEMINI', model: 'lyria-2' }, { provider: 'GEMINI', model: 'veo-3.1' }],
    }))
    const unexpectedFetch = mock(async () => { throw new Error('no provider discovery or probe expected') })
    globalThis.fetch = unexpectedFetch as unknown as typeof fetch
    const reasons = ['GEMINI:lyria-2 VERIFIER_REQUIRES_TEXT_OUTPUT', 'GEMINI:veo-3.1 VERIFIER_REQUIRES_TEXT_OUTPUT', 'AUTO_NO_QUALIFIED_CANDIDATES']
    try {
      await textAi.textAiCompleteJson({
        system: 'verify', history: [{ role: 'user', text: 'probe' }], purpose: 'REVIEW', taskLevel: 'ACADEMIC_CRITICAL',
      })
      throw new Error('unexpected verifier success')
    } catch (error) {
      expect(error).toMatchObject({
        code: 'AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK', cause: 'PROVEN_EMPTY', pendingKey: 'AI_AUTO_NO_MODEL_PENDING:REVIEW', excludedReasons: reasons,
      })
    }
    expect(unexpectedFetch).toHaveBeenCalledTimes(0)
    expect(JSON.parse(values.get('AI_AUTO_NO_MODEL_PENDING:REVIEW') || 'null')).toMatchObject({
      purpose: 'REVIEW', cause: 'PROVEN_EMPTY', excludedReasons: reasons,
    })
  })

  test('a repeat failure refreshes updatedAt but keeps the first-seen at', async () => {
    configureTwoProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [] }))
    installFetch()
    await expect(textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK:CHAT')
    const first = JSON.parse(values.get('AI_AUTO_NO_MODEL_PENDING:CHAT') || 'null')
    await expect(textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })).rejects.toThrow('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK:CHAT')
    const second = JSON.parse(values.get('AI_AUTO_NO_MODEL_PENDING:CHAT') || 'null')
    expect(second.at).toBe(first.at)
    expect(Date.parse(second.updatedAt)).toBeGreaterThanOrEqual(Date.parse(first.updatedAt))
  })

  test('ON: a paid-listed model is never attempted while paid usage is off', async () => {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', 'off')
    values.set('AI_PAID_MODELS', 'gpt-5-pro')
    values.set('OPENAI_COMPAT_BASE_URL', 'https://compat.test/v1')
    process.env.OPENAI_COMPAT_API_KEY = 'compat-test-key'
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [
      { provider: 'OPENAI_COMPAT', model: 'gpt-5-pro' },
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
    ] }))
    const calls = installFetch()
    const reply = await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    expect(reply).toBe('{"ok":"groq"}')
    expect(calls.some((c) => c.model === 'gpt-5-pro')).toBe(false)
    expect(calls[0].model).toBe('llama-3.3-70b-versatile')
  })

  test('a background probe targets a provider missing from the manual order and never skews live stats', async () => {
    values.set('AI_PROVIDER_TIERS', 'GROQ:FREE')
    configureTwoProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PROVIDER_FALLBACK_ORDER', 'GEMINI')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }] }))
    const calls = installFetch()
    const result = await textAi.textAiCompleteWithMetadata({
      system: 'probe', history: [{ role: 'user', text: 'probe' }], purpose: 'CHAT',
      skipAutoSelection: true,
      restrictToModels: [{ provider: 'GROQ', model: 'llama-3.3-70b-versatile' }],
    })
    expect(result.provider).toBe('GROQ')
    expect(result.model).toBe('llama-3.3-70b-versatile')
    expect(calls.map((call) => call.model)).toEqual(['llama-3.3-70b-versatile'])
    expect(values.has('AI_MODEL_STATS:CHAT:GROQ:llama-3.3-70b-versatile')).toBe(false)
    expect([...values.keys()].some((key) => key.startsWith('AI_AUTO_STICKY:'))).toBe(false)
  })
})

describe('decision 3 — no qualified model is a choice, not a silent failure', () => {
  test('lease lost: another worker holds the bootstrap claim → transient error, no pending event', async () => {
    configureTwoProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [] }))
    // The claim query returns no row: another worker holds the claim.
    const oldQuery = (db as any).$queryRawUnsafe
    ;(db as any).$queryRawUnsafe = async () => []
    const calls = installFetch()
    try {
      let caught: any = null
      try {
        await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
      } catch (e) { caught = e }
      expect(caught).toBeTruthy()
      expect(caught.code).toBe('AI_AUTO_BOOTSTRAP_IN_PROGRESS')
      expect(caught.cause).toBe('BOOTSTRAP_IN_PROGRESS')
      expect(caught.message).toBe('AI_AUTO_BOOTSTRAP_IN_PROGRESS:CHAT')
      expect(caught.pendingKey).toBeNull()
      expect(calls).toHaveLength(0)
      expect(values.has('AI_AUTO_NO_MODEL_PENDING:CHAT')).toBe(false)
    } finally {
      if (oldQuery === undefined) delete (db as any).$queryRawUnsafe
      else (db as any).$queryRawUnsafe = oldQuery
    }
  })

  test('discovery failed: every provider fails to answer → typed error, no pending event', async () => {
    configureTwoProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    const oldQuery = (db as any).$queryRawUnsafe
    ;(db as any).$queryRawUnsafe = async () => [{ key: 'AI_AUTO_TASK_BOOTSTRAP_LAST_RUN' }]
    // Every catalog fetch fails: Gemini's /models list and Groq's.
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      const urlText = String(url)
      if (urlText.includes('/models')) return jsonResponse({ error: { message: 'boom' } }, 500)
      throw new Error(`unexpected fetch: ${urlText}`)
    }) as any
    try {
      let caught: any = null
      try {
        await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
      } catch (e) { caught = e }
      expect(caught).toBeTruthy()
      expect(caught.code).toBe('AI_AUTO_DISCOVERY_FAILED')
      expect(caught.cause).toBe('DISCOVERY_FAILED')
      expect(caught.message).toBe('AI_AUTO_DISCOVERY_FAILED:CHAT')
      expect([...(caught.failedProviders as string[])].sort()).toEqual(['GEMINI', 'GROQ'])
      expect(caught.pendingKey).toBeNull()
      expect(values.has('AI_AUTO_NO_MODEL_PENDING:CHAT')).toBe(false)
    } finally {
      if (oldQuery === undefined) delete (db as any).$queryRawUnsafe
      else (db as any).$queryRawUnsafe = oldQuery
      globalThis.fetch = originalFetch
    }
  })

  test('never computed: auto ON with no provider configured → event with cause NEVER_COMPUTED', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    installFetch()
    let caught: any = null
    try {
      await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    } catch (e) { caught = e }
    expect(caught).toBeTruthy()
    expect(caught.code).toBe('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK')
    expect(caught.cause).toBe('NEVER_COMPUTED')
    expect(caught.message).toBe('AI_AUTO_NO_QUALIFIED_MODEL_FOR_TASK:CHAT')
    expect(caught.pendingKey).toBe('AI_AUTO_NO_MODEL_PENDING:CHAT')
    const pending = JSON.parse(values.get('AI_AUTO_NO_MODEL_PENDING:CHAT') || 'null')
    expect(pending).toMatchObject({
      purpose: 'CHAT',
      status: 'PENDING_CHOICE',
      cause: 'NEVER_COMPUTED',
      choice: null,
      choiceAt: null,
    })
  })
})

describe('toggle round-trip preserves manual keys', () => {
  test('ON then OFF writes nothing to manual keys', async () => {
    configureReadyProviders()
    values.set('AI_ROUTER_POLICY', 'primary_first')
    const before = new Map(values)
    // The admin save writes exactly one key: the toggle itself.
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: [
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile' },
    ] }))
    const onCalls = installFetch()
    await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    expect(onCalls[0].model).toBe('llama-3.3-70b-versatile')
    values.set('AI_AUTO_MODE_ENABLED', '0')
    textAi.__resetTextAiStateForTests()
    const offCalls = installFetch()
    await textAi.textAiCompleteJson({ system: 'test', history: [{ role: 'user', text: 'hi' }] })
    expect(offCalls[0].model).toBe('gemini-3.5-flash-lite')
    for (const key of MANUAL_KEYS) expect(values.get(key)).toBe(before.get(key))
    const changed = [...values.keys()].filter((key) => values.get(key) !== before.get(key))
    // Only the toggle/config keys may change, plus the router's own
    // pre-existing runtime writes (per-model stats + the persistent
    // discovery cache) — never a manual config key.
    expect(changed.every((key) => key.startsWith('AI_AUTO_') || key.startsWith('AI_MODEL_STATS:') || key.startsWith('AI_MODELS_AVAILABLE:'))).toBe(true)
    expect(changed).toContain('AI_AUTO_MODE_ENABLED')
  })
})

describe('stage-profile override telemetry', () => {
  const snapshot = {
    enabled: true, provider: 'GEMINI', policy: null,
    models: [{ provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }],
    allowGlobalFallback: true, verifier: null,
  }
  function installProfileStore() {
    stageProfiles.__setStageProfileStoreForTests({
      async loadCurrent() { return { profileId: 'profile-1', version: 2, snapshot } },
      async saveVersion() { return { profileId: 'profile-1', version: 3 } },
      async loadVersions() { return [] },
    })
  }

  test('OFF: no autoOverride is recorded', async () => {
    installProfileStore()
    const plan = await stageRunner.prepareStageRun('GENERATION')
    expect(plan.isStage).toBe(true)
    expect(plan.detail.autoOverride).toBeUndefined()
  })

  test('ON: the overridden stage list is recorded in detail.autoOverride', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    installProfileStore()
    const plan = await stageRunner.prepareStageRun('GENERATION')
    expect(plan.isStage).toBe(true)
    const override = plan.detail.autoOverride as Record<string, unknown>
    expect(override.autoOverride).toBe(true)
    expect(override.overriddenRestrictToModels).toEqual(['GEMINI:gemini-3.5-flash-lite'])
    expect(override.stageProfile).toEqual({ profileId: 'profile-1', version: 2 })
    // The profile itself is untouched: routing + stamp still carry it.
    expect(plan.profileStamp?.profileId).toBe('profile-1')
    expect(plan.profileStamp?.profileVersion).toBe('2')
  })
})

describe('automatic routing cost policy at the real call loop', () => {
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const }
  const paid = { provider: 'GEMINI', model: 'gemini-3.5-flash-lite', score: 1, costTier: 'paid' }
  const free = { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 0.6, costTier: 'free' }

  function setup(mode: string) {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', mode)
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([paid, free]))
    return installFetch()
  }

  test('a working paid pin cannot bypass free fallback priority on the next noncritical task', async () => {
    const calls = setup('critical_first')
    await textAi.textAiCompleteJson({ ...request, taskLevel: 'ACADEMIC_CRITICAL' })
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([paid.model, free.model])
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT') || '{}')).toMatchObject({ model: free.model, tier: 'free', attempts: 1 })
    expect([...values.keys()].some(key => key.startsWith('AI_PAID_SPEND:DAY:'))).toBe(true)
  })

  test('last resort respects a mixed catalog, validation failure and the daily cap', async () => {
    const calls = setup('last_resort')
    const second = { ...paid, model: 'gemini-3.8-flash', costTier: 'free' }
    values.set('AI_AUTO_READINESS:GEMINI:' + second.model, readyFixture('test-gemini-key'))
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([paid, second]))
    await textAi.textAiCompleteJson({ ...request, validate: (_text, meta) => {
      if (meta?.model === second.model) throw Object.assign(new Error('bad output'), { code: 'VALIDATION_REJECTED' })
    } })
    expect(calls.map(c => c.model)).toEqual([second.model, paid.model])
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT') || '{}')).toMatchObject({ reason: 'fallback', attempts: 2 })
    values.set('AI_PAID_DAILY_LIMIT_USD', '0.00001')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([paid]))
    await expect(textAi.textAiCompleteJson(request)).rejects.toThrow()
    expect(calls).toHaveLength(2)
  })

  test('live paid provider exclusion applies to stale rankings without rewriting manual settings', async () => {
    const calls = setup('off')
    values.set('AI_PROVIDER_TIERS', 'GEMINI:PAID,GROQ:FREE')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ ...paid, costTier: 'free' }, free]))
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([free.model])
    expect(values.get('AI_PROVIDER_FALLBACK_ORDER')).toBe('GEMINI,GROQ')
  })
})

describe('live cost eligibility takes precedence over historical availability', () => {
  const groq = { provider: 'GROQ', model: 'llama-3.3-70b-versatile' }
  const gemini = { provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const }

  for (const [working, other] of [[groq, gemini], [gemini, groq]]) {
    test(working.provider + ' keeps proven priority when cost becomes unknown across task scopes', async () => {
      configureReadyProviders()
      values.set('AI_AUTO_MODE_ENABLED', '1')
      values.set('AI_PAID_USAGE_MODE', 'last_resort')
      values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([working]))
      const calls = installFetch()
      await textAi.textAiCompleteJson(request)
      values.set('AI_PROVIDER_TIERS', other.provider + ':FREE')
      values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ ...other, costTier: 'free', score: 1 }, { ...working, score: 0.7 }]))
      await textAi.textAiCompleteJson(request)
      await textAi.textAiCompleteJson({ ...request, stickyScope: 'fresh-task' })
      expect(calls.map(c => c.model)).toEqual([working.model, working.model, working.model])
      expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT') || '{}').tier).toBe('unknown')
      expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:DAY:'))).toBe(false)
    })
  }

  test('a live paid classification overrides yesterday’s free success and sticky pin', async () => {
    configureReadyProviders()
    const calls = installFetch()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([groq, gemini]))
    await textAi.textAiCompleteJson(request)
    values.set('AI_PROVIDER_TIERS', 'GROQ:PAID,GEMINI:FREE')
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([groq.model, gemini.model])
  })
})

describe('automatic readiness is enforced before calling a provider', () => {
  const first = { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 1 }
  const backup = { provider: 'GROQ', model: 'openai/gpt-oss-120b', score: 0.3 }
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const }
  const stateKey = (model: string) => 'AI_AUTO_READINESS:GROQ:' + model
  function setup() {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set(stateKey(backup.model), readyFixture('gsk-test-key'))
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([first, backup]))
  }
  function save(model: string, state: string, until: number) {
    values.set(stateKey(model), JSON.stringify({ state, at: Date.now() - 10000, until, source: 'probe', checks: { CHAT: Date.now() - 10001 }, keyScope: readinessKeyScope(['gsk-test-key']) }))
  }

  test('a proven route outranks untested candidates and a fresh block beats a working pin', async () => {
    setup()
    const calls = installFetch()
    values.delete(stateKey(first.model))
    save(backup.model, 'READY', Date.now() + 60000)
    await textAi.textAiCompleteJson(request)
    save(first.model, 'READY', Date.now() + 60000)
    save(backup.model, 'PAYMENT_REQUIRED', Date.now() + 60000)
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([backup.model, first.model])
  })

  for (const window of ['rpm', 'rpd'] as const) test('local ' + window + ' limit waits for reset without blocking a second key', async () => {
    setup()
    const calls = installFetch()
    const previousUrl = process.env.DATABASE_URL
    const previousLookup = db.keyRateWindow.findUnique
    try {
      process.env.DATABASE_URL = 'postgresql://127.0.0.1/mock'
      values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([first]))
      values.set('AI_KEY_LIMIT:GROQ', JSON.stringify({ [window]: 1 }))
      let reset = 0
      let lookups = 0
      db.keyRateWindow.findUnique = async ({ where }: { where: { keyHash_window_windowStart: { windowStart: Date } } }) => {
        reset = where.keyHash_window_windowStart.windowStart.getTime() + (window === 'rpm' ? 60000 : 86400000)
        return { count: ++lookups <= 2 ? 2 : 1 }
      }
      const error = await textAi.textAiCompleteJson(request).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'AI_AUTO_MODELS_COOLING_DOWN', reasons: ['QUOTA'], retryAt: new Date(reset).toISOString() })
      expect(calls).toHaveLength(0)
      expect(JSON.parse(values.get(stateKey(first.model))!).state).toBe('READY')
      process.env.GROQ_API_KEY = 'gsk-test-key,gsk-test-backup'
      values.set(stateKey(first.model), readyFixture('gsk-test-key', 'gsk-test-backup'))
      textAi.__resetTextAiStateForTests()
      textAi.__setTextAiSettingStoreForTests(store)
      await textAi.textAiCompleteJson(request)
      expect(lookups).toBe(3)
      expect(calls.map(c => c.model)).toEqual([first.model])
    } finally {
      db.keyRateWindow.findUnique = previousLookup
      if (previousUrl == null) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = previousUrl
    }
  })

  test('all blocked makes zero requests, returns earliest retry and recovers after expiry with real task', async () => {
    setup()
    const calls = installFetch()
    const retry = Date.now() + 60000
    save(first.model, 'UNAVAILABLE', retry)
    save(backup.model, 'QUOTA', retry + 60000)
    let error: unknown
    try { await textAi.textAiCompleteJson(request) } catch (e) { error = e }
    expect(error).toMatchObject({ code: 'AI_AUTO_MODELS_COOLING_DOWN', retryAt: new Date(retry).toISOString() })
    expect(calls).toHaveLength(0)
    save(first.model, 'UNAVAILABLE', Date.now() - 100)
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([first.model])
  })

  for (const status of [402, 403, 429, 503]) {
    test('persistent model-only fallback on HTTP ' + status, async () => {
      setup()
      const calls: string[] = []
      globalThis.fetch = mock(async (_url: string | URL | Request, init?: RequestInit) => {
        const model = JSON.parse(String(init?.body || '{}')).model
        calls.push(model)
        if (model === first.model) return jsonResponse({ error: { message: status === 429 ? 'per model rate limit' : status === 503 ? 'busy' : 'model requires a subscription' } }, status)
        return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] })
      }) as any
      await textAi.textAiCompleteJson(request)
      expect(JSON.parse(values.get(stateKey(first.model)) || '{}').state).toBe(status === 429 ? 'QUOTA' : status === 503 ? 'UNAVAILABLE' : 'PAYMENT_REQUIRED')
      values.set('AI_AUTO_RANKING:REVIEW', JSON.stringify([first, backup]))
      await textAi.textAiCompleteJson({ ...request, purpose: 'REVIEW' })
      expect(calls).toEqual([first.model, backup.model, backup.model])
    })
  }

  test('manual mode does not use automatic readiness exclusions', async () => {
    setup()
    values.set('AI_AUTO_MODE_ENABLED', '0')
    save(first.model, 'PAYMENT_REQUIRED', Date.now() + 60000)
    const calls = installFetch()
    await textAi.textAiCompleteJson({ ...request, restrictToModels: [{ provider: 'GROQ', model: first.model }] })
    expect(calls.map(c => c.model)).toEqual([first.model])
  })
})

describe('automatic multi-key and paid admission', () => {
  const model = 'llama-3.3-70b-versatile'
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const, maxOutputTokens: 100 }
  function setup() {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model, costTier: 'paid', score: 1 }]))
    values.set('AI_PAID_DAILY_LIMIT_USD', '0.002')
  }

  for (const status of [402, 403]) test('subscription refusal tries another key on the same model ' + status, async () => {
    setup()
    process.env.GROQ_API_KEY = 'gsk-test-one,gsk-test-two'
    values.set('AI_AUTO_READINESS:GROQ:' + model, readyFixture('gsk-test-one', 'gsk-test-two'))
    const calls: string[] = []
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      const key = new Headers(init?.headers).get('authorization') || ''
      calls.push(key)
      if (key.endsWith('one')) return jsonResponse({ error: { message: 'model requires a subscription' } }, status)
      return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] })
    }) as any
    await textAi.textAiCompleteJson(request)
    expect(calls).toEqual(['Bearer gsk-test-one', 'Bearer gsk-test-two'])
    expect(JSON.parse(values.get('AI_AUTO_READINESS:GROQ:' + model) || '{}').state).toBe('READY')
    expect([...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([,v]) => Number(v))).toEqual([0.002, 0.002])
  })

  test('a rejected key is skipped on later tasks while a sibling key remains usable', async () => {
    setup()
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    process.env.GROQ_API_KEY = 'gsk-test-one,gsk-test-two'
    values.set('AI_AUTO_READINESS:GROQ:' + model, readyFixture('gsk-test-one', 'gsk-test-two'))
    const calls: string[] = []
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      const key = new Headers(init?.headers).get('authorization') || ''
      calls.push(key)
      if (key.endsWith('one')) return jsonResponse({ error: { message: 'subscription required' } }, 402)
      return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] })
    }) as any
    await textAi.textAiCompleteJson(request)
    textAi.__resetTextAiStateForTests()
    textAi.__setTextAiSettingStoreForTests(store)
    await textAi.textAiCompleteJson(request)
    expect(calls).toEqual(['Bearer gsk-test-one', 'Bearer gsk-test-two', 'Bearer gsk-test-two'])
  })

  for (const limit of ['DAILY', 'MONTHLY']) test('two concurrent tasks share one remaining ' + limit + ' call', async () => {
    setup()
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_' + limit + '_LIMIT_USD', '0.002')
    const calls = installFetch()
    const fetch = globalThis.fetch
    globalThis.fetch = mock(async (...args: Parameters<typeof fetch>) => {
      await new Promise(resolve => setTimeout(resolve, 15))
      return fetch(...args)
    }) as any
    const results = await Promise.allSettled([textAi.textAiCompleteJson(request), textAi.textAiCompleteJson(request)])
    expect(calls).toHaveLength(1)
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect([...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([,v]) => Number(v))).toEqual([0.002, 0.002])
  })

  test('invalid paid JSON cannot trigger an unreserved repair', async () => {
    setup()
    let calls = 0
    globalThis.fetch = mock(async () => {
      calls++
      return jsonResponse({ choices: [{ message: { content: 'broken' } }] })
    }) as any
    await Promise.allSettled([textAi.textAiCompleteJson(request)])
    expect(calls).toBe(1)
  })
})

for (const status of [402, 403]) test('mixed catalog keeps free sibling on the same key after a paid refusal ' + status, async () => {
  configureReadyProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_PAID_USAGE_MODE', 'critical_first')
  const paid = { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 1, costTier: 'paid' }
  const free = { provider: 'GROQ', model: 'openai/gpt-oss-120b', score: 0.6, costTier: 'free' }
  values.set('AI_AUTO_READINESS:GROQ:' + free.model, readyFixture('gsk-test-key'))
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([paid, free]))
  const calls: string[] = []
  globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
    const model = JSON.parse(String(init?.body || '{}')).model
    calls.push(model)
    if (model === paid.model) return jsonResponse({ error: { message: 'Model requires a subscription. Insufficient credits, please top up.' } }, status)
    return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] })
  }) as any
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const, taskLevel: 'ACADEMIC_CRITICAL' as const }
  await textAi.textAiCompleteJson(request)
  await textAi.textAiCompleteJson(request)
  expect(calls).toEqual([paid.model, free.model, free.model])
  expect([...values.keys()].some(k => k.startsWith('AI_NO_BALANCE:') || k === 'AI_COOLDOWN:GROQ:1')).toBe(false)
  expect([...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([,v]) => Number(v))).toEqual([0, 0])
})

for (const sequence of [[429, 402], [402, 429]]) test('key order does not extend the next retry ' + sequence.join('/'), async () => {
  configureReadyProviders()
  process.env.GROQ_API_KEY = 'gsk-test-one,gsk-test-two'
  const model = 'llama-3.3-70b-versatile'
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_AUTO_READINESS:GROQ:' + model, readyFixture('gsk-test-one', 'gsk-test-two'))
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model, score: 1 }]))
  let calls = 0
  globalThis.fetch = mock(async () => {
    const status = sequence[calls++]
    return jsonResponse({ error: { message: status === 402 ? 'model requires a subscription' : 'per model rate limit' } }, status)
  }) as any
  const req = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const }
  for (let i = 0; i < 2; i++) {
    let code: string | undefined
    try { await textAi.textAiCompleteJson(req) } catch (e: any) { code = e.code }
    expect(code).toBe('AI_AUTO_MODELS_COOLING_DOWN')
  }
  expect(calls).toBe(2)
  const row = JSON.parse(values.get('AI_AUTO_READINESS:GROQ:' + model) || '{}')
  expect(row.state).toBe('QUOTA')
  expect(row.until - row.at).toBe(120000)
})

describe('automatic book waits with mixed provider availability', () => {
  const free = { provider: 'GROQ', model: 'llama-3.3-70b-versatile', costTier: 'free', score: 1 }
  const other = { provider: 'GEMINI', model: 'gemini-3.5-flash-lite', score: 0.7 }
  const request = { system: 'book', history: [{ role: 'user' as const, text: 'test' }],
    purpose: 'ANALYSIS' as const, taskType: 'BOOK_ANALYSIS', taskLevel: 'ACADEMIC_DRAFT' as const }
  const key = 'AI_AUTO_READINESS:GROQ:' + free.model
  function arrange(backup: string) {
    configureReadyProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '0.00001')
    values.set('AI_AUTO_RANKING:ANALYSIS', JSON.stringify([free, { ...other, costTier: backup === 'cap' ? 'paid' : 'free' }]))
    const now = Date.now()
    const until = now + 120000
    values.set(key, JSON.stringify({ state: 'QUOTA', source: 'task', at: now, until }))
    if (backup === 'health') values.set('AI_MODEL_HEALTH:GEMINI:' + other.model, JSON.stringify({ ok: false, status: 404, checkedAt: new Date(now).toISOString() }))
    if (backup === 'unconfigured') values.delete('GEMINI_API_KEY')
    return new Date(until).toISOString()
  }

  for (const skip of ['cap', 'health', 'unconfigured']) test('retain retry deadline when backup skipped for ' + skip, async () => {
    const retryAt = arrange(skip)
    const calls = installFetch()
    const error = await textAi.textAiCompleteJson(request).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'AI_AUTO_MODELS_COOLING_DOWN', retryAt })
    expect(calls).toHaveLength(0)
    values.set(key, readyFixture('gsk-test-key'))
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([free.model])
  })

  test('a new 429 still pauses when the paid reserve cannot be used', async () => {
    arrange('cap')
    values.set(key, readyFixture('gsk-test-key'))
    let calls = 0
    globalThis.fetch = mock(async () => {
      calls++
      return jsonResponse({ error: { message: 'per model rate limit' } }, 429)
    }) as any
    const error = await textAi.textAiCompleteJson(request).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'AI_AUTO_MODELS_COOLING_DOWN', reasons: ['QUOTA'] })
    expect(calls).toBe(1)
    expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  test('a usable backup runs and genuine validation failures remain visible', async () => {
    arrange('ready')
    const calls = installFetch()
    await textAi.textAiCompleteJson(request)
    expect(calls.map(c => c.model)).toEqual([other.model])
    await expect(textAi.textAiCompleteJson({ ...request, validate: () => {
      throw Object.assign(new Error('BOOK_INVALID_CONTENT'), { code: 'VALIDATION_REJECTED' })
    } })).rejects.toThrow('BOOK_INVALID_CONTENT')
  })

  test('when both limits are full, the daily boundary wins without a second increment', async () => {
    arrange('cap')
    values.set(key, readyFixture('gsk-test-key'))
    const calls = installFetch()
    const previous = process.env.DATABASE_URL
    const { upsert, findUnique } = db.keyRateWindow
    try {
      process.env.DATABASE_URL = 'postgresql://127.0.0.1/mock'
      values.set('AI_KEY_LIMIT:GROQ', JSON.stringify({ rpm: 1, rpd: 2 }))
      let increments = 0
      let dayEnd = 0
      db.keyRateWindow.upsert = async () => { increments++ }
      db.keyRateWindow.findUnique = async ({ where }: any) => {
        const current = where.keyHash_window_windowStart
        if (current.window === 'rpd') dayEnd = current.windowStart.getTime() + 86400000
        return { count: 2 }
      }
      const error = await textAi.textAiCompleteJson(request).catch((e: unknown) => e)
      expect(error).toMatchObject({ code: 'AI_AUTO_MODELS_COOLING_DOWN', retryAt: new Date(dayEnd).toISOString() })
      expect(increments).toBe(1)
      expect(calls).toHaveLength(0)
    } finally {
      Object.assign(db.keyRateWindow, { upsert, findUnique })
      if (previous == null) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = previous
    }
  })
})

describe('AUTO execution eligibility', () => {
  const request = {
    system: 'fixture', purpose: 'CHAT' as const, taskLevel: 'GENERAL' as const,
    history: [{ role: 'user' as const, text: 'synthetic' }], maxOutputTokens: 100,
  }
  const model = 'llama-3.3-70b-versatile'
  const provider = 'GROQ'
  const readyKey = 'AI_AUTO_READINESS:GROQ:' + model
  const identity = { provider, model }
  function setup(costTier?: string) {
    configureTwoProviders()
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ ...identity, costTier, costEvidence: costTier === 'free' ? 'zero_price' : undefined }]))
    return installFetch()
  }
  const call = () => textAi.textAiCompleteJson({ ...request, deadlineMs: Date.now() + 10_000 })
  function ready() {
    const at = Date.now() - 1000
    values.set(readyKey, JSON.stringify({ ...verdict('READY', 'probe', at, undefined, readinessKeyScope(['gsk-test-key'])), checks: { CHAT: at } }))
  }

  for (const mode of ['off', 'last_resort', 'critical_first']) test('unknown cost can answer but is not relabelled free or prepaid in ' + mode, async () => {
    const calls = setup('unknown')
    ready()
    const last = JSON.stringify({ ...identity, at: new Date().toISOString(), tier: 'free' })
    values.set('AI_AUTO_LAST_SUCCESS:CHAT', last)
    values.set('AI_AUTO_STICKY:' + createHash('sha256').update('CHAT:gen').digest('hex').slice(0, 24), JSON.stringify({ ...identity, at: Date.now() }))
    values.set('AI_PAID_USAGE_MODE', mode)
    values.set('AI_PAID_DAILY_LIMIT_USD', '5')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '10')
    await call()
    expect(calls.map(c=>c.model)).toEqual([model])
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT')!)).toMatchObject({model,tier:'unknown'})
    expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  test('name, incomplete prices and invalid zeroes do not prove free eligibility', () => {
    const tier = (row: object) => textAi.__testCapabilityFromModelRowForTests({ id: 'mock:free', ...row }).costTier
    for (const row of [{}, { pricing: { input: 0 } }, { pricing: { input: '', output: '$' } },
      { free: true, pricing: { input: 0, output: null } }]) expect(tier(row)).toBe('unknown')
    expect(tier({ is_free: true })).toBe('free')
    expect(tier({ pricing: { prompt: '0.0', completion: 0 } })).toBe('free')
    expect(tier({ free: true, pricing: { prompt: '0', completion: 1 } })).toBe('paid')
  })

  test('a suffix alone does not classify a stored model free, but allows an unknown trial', async () => {
    const calls = setup()
    const old = model + ':free'
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model: old, costTier: 'free' }]))
    values.set(readyKey + ':free', readyFixture('gsk-test-key'))
    await call()
    expect(calls.map(c=>c.model)).toEqual([old])
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT')!)).toMatchObject({tier:'unknown'})
  })

  for (const state of ['absent', 'expired', 'wrong-keys', 'unscoped', 'failed-probe']) test('free can attempt a real task without current purpose confirmation: ' + state, async () => {
    const calls = setup('free')
    const at = Date.now() - (state === 'expired' ? 86_401_000 : 5000)
    const scope = state === 'unscoped' ? undefined : readinessKeyScope([state === 'wrong-keys' ? 'retired' : 'gsk-test-key'])
    if (state !== 'absent') values.set(readyKey, JSON.stringify({ ...verdict('READY', 'probe', at, undefined, scope), checks: { CHAT: at } }))
    values.set('AI_AUTO_LAST_SUCCESS:CHAT', JSON.stringify({ ...identity, at: new Date(at).toISOString() }))
    if (state === 'failed-probe') values.set('AI_AUTO_TASK_PREFLIGHT:CHAT', JSON.stringify({
      at: at + 100, kind: 'json', verdicts: [{ ...identity, pass: false, available: false, latencyMs: 5 }],
    }))
    await call()
    expect(calls.map(c => c.model)).toEqual([model])
  })

  test('a cold unknown CHAT ranking sends exactly one real question, not a synthetic probe or manual fallback', async () => {
    const calls = setup()
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify(Array.from({ length: 112 }, (_, n) => ({
      provider, model: 'discovered-' + n, costTier: 'unknown',
    }))))
    await call()
    expect(calls.map(c=>c.model)).toEqual(['discovered-0'])
    expect((globalThis.fetch as any).mock.calls).toHaveLength(1)
    expect(values.has('AI_AUTO_TASK_PREFLIGHT:CHAT')).toBe(false)
  })

  test('a paid model in another purpose remains paid when the current task rank is unknown', async () => {
    const calls = setup('paid')
    values.set('AI_PAID_USAGE_MODE','off')
    values.set('AI_AUTO_RANKING:ANALYSIS',JSON.stringify([{...identity,costTier:'unknown',excludedReason:'COST_UNKNOWN'}]))
    await expect(textAi.textAiCompleteJson({...request,purpose:'ANALYSIS',deadlineMs:Date.now()+10000})).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  test('a mixed 123-model inventory tries only the free model with no synthetic preflight', async () => {
    const calls = setup('free')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([
      ...Array.from({length:119}, (_,n) => ({provider,model:'unknown-'+n,costTier:'unknown'})),
      ...Array.from({length:3}, (_,n) => ({provider,model:'paid-'+n,costTier:'paid'})),
      {...identity,costTier:'free', costEvidence:'zero_price'},
    ]))
    await call()
    expect(calls.map(c => c.model)).toEqual([model])
    expect(values.has('AI_AUTO_TASK_PREFLIGHT:CHAT')).toBe(false)
    expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  for (const purpose of ['CHAT', 'ANALYSIS', 'GENERATION', 'REVIEW', 'GRADING', 'LONG_CONTEXT'] as const) {
    test(purpose + ' preferred model fails and free untested reserve executes the validated actual task', async () => {
      const calls = setup('free'), backup = 'llama-3.1-8b-instant'
      values.set('AI_AUTO_RANKING:' + purpose, JSON.stringify([
        {...identity, costTier:'free',costEvidence:'zero_price'},
        {provider,model:backup,costTier:'free',costEvidence:'zero_price'},
      ]))
      const at = Date.now() - 1000
      values.set(readyKey, JSON.stringify({...verdict('READY','probe',at,undefined,readinessKeyScope(['gsk-test-key'])),checks:{[purpose]:at}}))
      const sent: string[] = []
      globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
        const id = JSON.parse(String(init?.body)).model
        sent.push(id)
        return jsonResponse({choices:[{message:{content:JSON.stringify({grounded:id === backup})}}]})
      }) as any
      await textAi.textAiCompleteJson({...request,purpose, deadlineMs:Date.now()+10000,validate:(raw) => {
        if (JSON.parse(raw).grounded !== true) throw new Error('fixture domain validation failed')
      }})
      expect(sent).toEqual([model,backup])
      expect(values.has('AI_AUTO_TASK_PREFLIGHT:'+purpose)).toBe(false)
      expect(JSON.parse(values.get('AI_AUTO_READINESS:'+provider+':'+backup)!).checks[purpose]).toBeGreaterThan(0)
      expect(calls).toHaveLength(0)
    })
  }

  test('an expired paid check remains blocked even when payment is enabled', async () => {
    const calls = setup('paid')
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    const at = Date.now() - 86_401_000
    values.set(readyKey, JSON.stringify({...verdict('READY','probe',at,undefined,readinessKeyScope(['gsk-test-key'])),checks:{CHAT:at}}))
    await expect(call()).rejects.toThrow()
    expect(calls).toHaveLength(0)
    expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })

  for (const state of ['UNAVAILABLE', 'PAYMENT_REQUIRED', 'QUOTA'] as const) test('current ' + state + ' blocks until expiry', async () => {
    const calls = setup('free')
    const scope = readinessKeyScope(['gsk-test-key'])
    values.set(readyKey, JSON.stringify(verdict(state, 'probe', Date.now(), undefined, scope)))
    await expect(call()).rejects.toMatchObject({ code: 'AI_AUTO_MODELS_COOLING_DOWN' })
    expect(calls).toHaveLength(0)
    values.set(readyKey, JSON.stringify(verdict(state, 'probe', Date.now() - 86_401_000, undefined, scope)))
    await call()
    expect(calls.map(c => c.model)).toEqual([model])
  })

  test('a paid model needs confirmation, explicit permission and budget before dispatch', async () => {
    const calls = setup('paid')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    await expect(call()).rejects.toThrow()
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    await expect(call()).rejects.toThrow()
    ready()
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '0.00001')
    await expect(call()).rejects.toThrow()
    expect(calls).toHaveLength(0)
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    await call()
    expect(calls.map(c => c.model)).toEqual([model])
    expect([...values.keys()].filter(k => k.startsWith('AI_PAID_SPEND:'))).toHaveLength(2)
  })

  test('a free reserve whose purpose evidence expires can still attempt the request', async () => {
    const start = Date.now()
    const models = ['gemini-one', 'gemini-two', 'gemini-three', 'gemini-expiring', 'gemini-healthy']
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_PROVIDER_TIERS', 'GEMINI:FREE')
    values.set('GEMINI_API_KEY', 'fixture-rotation')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify(models.map(model => ({ provider: 'GEMINI', model }))))
    const requests: string[] = []
    for (const id of models) {
      const at = id === 'gemini-expiring' ? start - 86_399_000 : start
      values.set('AI_AUTO_READINESS:GEMINI:' + id,
        JSON.stringify({ ...verdict('READY', 'probe', at, undefined, readinessKeyScope(['fixture-rotation'])), checks: { CHAT: at } }))
    }
    globalThis.fetch = mock(async (url: string) => {
      const id = String(url).split('/models/')[1]?.split(':')[0]
      requests.push(id)
      setSystemTime(new Date(start + 2000))
      return jsonResponse({ candidates: [{ content: { parts: [{ text: requests.length > 3 ? '{"ok":true}' : '' }] } }] })
    }) as any
    try {
      await textAi.textAiCompleteJson({ ...request, skipModelOnEmptyOrOversized: true, deadlineMs: start + 10_000 })
      expect(requests).toEqual(['gemini-one', 'gemini-two', 'gemini-three', 'gemini-expiring'])
    } finally { setSystemTime() }
  })

  test('a failed synthetic preflight does not exclude a free candidate', async () => {
    const calls = setup('free')
    const at = Date.now() - 10_000
    values.set('AI_AUTO_TASK_PREFLIGHT:CHAT', JSON.stringify({
      at, kind: 'json', verdicts: [{ ...identity, pass: false, available: true, latencyMs: 3 }],
    }))
    values.set(readyKey, JSON.stringify({ ...verdict('READY', 'task', at + 1000, undefined, readinessKeyScope(['gsk-test-key'])), checks: { REVIEW: at + 1000 } }))
    values.set('AI_AUTO_LAST_SUCCESS:REVIEW', JSON.stringify({ ...identity, at: new Date(at + 1000).toISOString() }))
    await call()
    await call()
    expect(calls.map(c => c.model)).toEqual([model, model])
  })

  for (const purpose of autoMode.AUTO_PURPOSES) test(purpose + ' primary and reserve share cost, readiness and purpose exclusions', async () => {
    // Four confirmed models on one provider exercise both passes of autoBatches.
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('GEMINI_API_KEY', 'fake-primary')
    const rows = ['one', 'two', 'three', 'unknown', 'blocked', 'new', 'wrong-task', 'paid', 'reserve'].map(name => ({
      provider: 'GEMINI', model: 'gemini-' + name,
      ...(name === 'unknown' ? {} : name === 'paid' ? { costTier: 'paid' } : { costTier: 'free', costEvidence: 'zero_price' }),
      ...(name === 'wrong-task' ? { excludedReason: 'CAPABILITY_MISSING' } : {}),
    }))
    values.set('AI_AUTO_RANKING:' + purpose, JSON.stringify(rows))
    for (const row of rows) {
      if (row.model === 'gemini-new') continue
      const state = row.model === 'gemini-blocked' ? 'PAYMENT_REQUIRED' : 'READY'
      values.set('AI_AUTO_READINESS:GEMINI:' + row.model, state === 'READY' ? readyFixture('fake-primary') : JSON.stringify(verdict(state, 'probe', Date.now(), undefined, readinessKeyScope(['fake-primary']))))
    }
    const requests: string[] = []
    globalThis.fetch = mock(async (url: string) => {
      const name = String(url).split('/models/')[1]?.split(':')[0]
      requests.push(name)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: name === 'gemini-reserve' ? '{"ok":true}' : '' }] } }] })
    }) as any
    await textAi.textAiCompleteJson({ ...request, purpose, skipModelOnEmptyOrOversized: true,
      taskLevel: purpose === 'CHAT' ? 'GENERAL' : 'ACADEMIC_CRITICAL',
      deadlineMs: Date.now() + 10_000 })
    expect(requests).toEqual(['gemini-one', 'gemini-two', 'gemini-three', 'gemini-reserve'])
  })
})

describe('AUTO task dispatch acceptance', () => {
  const provider = 'GROQ'
  const [a, b] = ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b']
  const user = 'synthetic task only'
  const row = (model: string) => ({ provider, model, costTier: 'free', costEvidence: 'zero_price' })
  const key = (model: string) => 'AI_AUTO_READINESS:GROQ:' + model
  const run = (deadlineMs = Date.now() + 10000) => textAi.textAiCompleteJson({
    system: 'fixture', purpose: 'CHAT', history: [{ role: 'user', text: user }], deadlineMs, maxOutputTokens: 80,
    validate: text => {
      if (JSON.parse(text).result !== 42) throw Object.assign(new Error('wrong answer'), { code: 'VALIDATION_REJECTED' })
    },
  })
  function prepare(failure: string, onFirst?: () => void) {
    process.env.GROQ_API_KEY = 'gsk-synthetic-only'
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([row(a), { provider, model: 'unknown:free' }, row(b)]))
    for (const model of [a, b, 'unknown:free']) values.set(key(model), readyFixture('gsk-synthetic-only'))
    const calls: string[] = []
    globalThis.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      const model = JSON.parse(String(init?.body)).model
      calls.push(model)
      if (model === a) {
        onFirst?.()
        if (failure === 'timeout') throw new Error('provider timeout')
        if (failure === '402' || failure === '429') return jsonResponse({ error: { message: failure === '402' ? 'subscription required' : 'model quota exceeded' } }, Number(failure))
      }
      const content = model !== a || !failure ? '{"result":42}' : failure === 'invalid' ? '{"truncated":' : '{"result":7}'
      return jsonResponse({ choices: [{ message: { content } }] })
    }) as any
    return calls
  }

  for (const failure of ['', '402', '429', 'timeout', 'invalid', 'contract']) test('same-provider bounded failover ' + (failure || 'success'), async () => {
    const calls = prepare(failure)
    const before = values.get(key(a))
    expect(JSON.parse(await run())).toEqual({ result: 42 })
    expect(calls).toEqual(!failure ? [a] : failure === 'invalid' ? [a, a, b] : [a, b])
    if (failure === 'invalid' || failure === 'contract') expect(values.get(key(a))).toBe(before)
    if (['402', '429', 'timeout'].includes(failure)) {
      expect(JSON.parse(values.get(key(a))!).state).toBe(failure === '402' ? 'PAYMENT_REQUIRED' : failure === '429' ? 'QUOTA' : 'UNAVAILABLE')
      await run()
      expect(calls).toEqual([a, b, b])
    }
    expect(JSON.parse(values.get('AI_AUTO_LAST_SUCCESS:CHAT')!).model).toBe(failure ? b : a)
  })

  test('a rotated key and an unrelated purpose permit a free real-task reserve', async () => {
    const calls = prepare('402')
    values.set(key(a), readyFixture('retired'))
    const other = JSON.parse(values.get(key(b))!)
    delete other.checks.CHAT
    values.set(key(b), JSON.stringify(other))
    // Without current task-scope evidence, trial reserves remain eligible.
    values.set(key('unknown:free'), readyFixture('retired'))
    await run()
    expect(calls).toEqual([a, b])
  })

  test('no paid repair reservation after deadline', async () => {
    const start = Date.now()
    const calls = prepare('invalid', () => setSystemTime(new Date(start + 11000)))
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model: a, costTier: 'paid' }]))
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    try {
      await expect(run(start + 10000)).rejects.toThrow()
      expect(calls).toEqual([a])
      const spend = [...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([,v]) => Number(v))
      expect(spend).toEqual([0.002, 0.002])
    } finally { setSystemTime() }
  })

  test('expiry during reservation releases the unsent call without cooling the model', async () => {
    const start = Date.now()
    const calls = prepare('')
    const before = values.get(key(a))
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model: a, costTier: 'paid' }]))
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    textAi.__setTextAiSettingStoreForTests({
      ...store,
      async increment(k: string, amount: number) {
        const total = await store.increment(k, amount)
        if (k.startsWith('AI_PAID_SPEND:MONTH:')) setSystemTime(new Date(start + 11000))
        return total
      },
    })
    try {
      await expect(run(start + 10000)).rejects.toMatchObject({ code: autoMode.TEXT_AI_RUN_TIMEOUT })
      expect(calls).toEqual([])
      expect([...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([, v]) => Number(v))).toEqual([0, 0])
      expect(values.get(key(a))).toBe(before)
    } finally {
      setSystemTime()
      textAi.__setTextAiSettingStoreForTests(store)
    }
  })

  test('ambiguous timeout after dispatch keeps the paid reservation', async () => {
    const calls = prepare('timeout')
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model: a, costTier: 'paid' }]))
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    await expect(run()).rejects.toThrow()
    expect(calls).toEqual([a])
    expect([...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([, v]) => Number(v))).toEqual([0.002, 0.002])
  })

  test('preflight cannot infer a per-model price from a paid label and caps', async () => {
    const calls = prepare('')
    values.delete(key(a))
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider, model: a, costTier: 'paid' }]))
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    await expect(textAi.textAiCompleteJson({ purpose: 'CHAT', system: 'fixture', history: [{ role: 'user', text: user }] }))
      .rejects.toMatchObject({ code: 'AI_AUTO_READINESS_REQUIRED' })
    expect(calls).toEqual([])
    expect(values.has(key(a))).toBe(false)
    expect([...values.keys()].some(k => k.startsWith('AI_PAID_SPEND:'))).toBe(false)
  })
})

describe('deadline boundary review', () => {
  let initialize: () => void
  let dispatch: () => void
  mock.module('@/lib/ai', () => ({
    getZAI: async () => {
      initialize()
      return { chat: { completions: { createVision: async () => {
        dispatch()
        return { choices: [{ message: { content: '{"ok":true}' } }] }
      } } } }
    },
  }))

  for (const stage of ['reservation', 'initialization', 'transport']) test('paid ZAI vision expiry at ' + stage, async () => {
    const start = Date.now()
    const expire = () => setSystemTime(new Date(start + 12000))
    const events: string[] = []
    const model = 'glm-4.5v'
    const key = 'AI_AUTO_READINESS:ZAI:' + model
    const original = readyFixture('synthetic-zai-key')
    values.set('ZAI_API_KEY', 'synthetic-zai-key')
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:VISION', JSON.stringify([{ provider: 'ZAI', model, costTier: 'paid' }]))
    values.set(key, original)
    values.set('AI_PAID_USAGE_MODE', 'last_resort')
    values.set('AI_PAID_DAILY_LIMIT_USD', '1')
    values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
    initialize = () => {
      events.push('init')
      if (stage === 'initialization') expire()
    }
    dispatch = () => {
      events.push('sent')
      if (stage === 'transport') {
        expire()
        throw Object.assign(new Error('SDK timeout'), { status: 504 })
      }
    }
    textAi.__setTextAiSettingStoreForTests({
      ...store,
      async increment(k: string, amount: number) {
        const total = await store.increment(k, amount)
        if (stage === 'reservation' && k.startsWith('AI_PAID_SPEND:MONTH:') && amount > 0) expire()
        return total
      },
    })
    try {
      const outcome = await textAi.textAiCompleteJson({
        purpose: 'VISION', system: 'fixture', history: [{ role: 'user', text: 'test' }],
        attachments: [{ mimeType: 'image/png', base64: 'aGVsbG8=' }],
        deadlineMs: start + 10000, maxOutputTokens: 80,
      }).catch((error: unknown) => error)
      expect(events).toEqual(stage === 'reservation' ? [] : stage === 'initialization' ? ['init'] : ['init', 'sent'])
      expect(outcome).toMatchObject({ code: autoMode.TEXT_AI_RUN_TIMEOUT, status: 504 })
      const sum = [...values].filter(([k]) => k.startsWith('AI_PAID_SPEND:')).map(([, v]) => Number(v))
      if (stage === 'transport') {
        expect(sum).toEqual([0.002, 0.002])
        expect((outcome as Error).constructor).toBe(Error)
      } else {
        expect(sum).toEqual([0, 0])
        expect(values.get(key)).toBe(original)
      }
    } finally {
      setSystemTime()
      textAi.__setTextAiSettingStoreForTests(store)
    }
  })

  test('health deadline before transport never records an outage', async () => {
    const refresh = await import('../../src/lib/ai-auto-refresh')
    const challenge = refresh.taskProbe('CHAT')
    const start = Date.now()
    const model = 'llama-3.3-70b-versatile'
    const key = 'AI_AUTO_READINESS:GROQ:' + model
    const original = readyFixture('gsk-health-fixture')
    values.set(key, original)
    textAi.__setTextAiSettingStoreForTests({
      ...store,
      async compareAndSet(k: string, expected: string, value: string) {
        if ((values.get(k) || '') !== expected) return false
        values.set(k, value)
        return true
      },
    })
    process.env.GROQ_API_KEY = 'gsk-health-fixture'
    values.set('AI_AUTO_MODE_ENABLED', '1')
    let calls = 0
    globalThis.fetch = mock(async (url: unknown) => {
      if (String(url).endsWith('/models')) return jsonResponse({ data: [{ id: model, object: 'model', free: true }] })
      calls++
      throw new Error('unexpected generation')
    }) as any
    const probe = spyOn(refresh, 'taskProbe').mockImplementation(() => {
      setSystemTime(new Date(start + 10000))
      return challenge
    })
    try {
      const result = await textAi.textAiCheckAllModelHealth({ provider: 'GROQ', model, maxMs: 5000 })
      expect(probe).toHaveBeenCalledTimes(1)
      expect(calls).toBe(0)
      expect(values.has('AI_MODEL_HEALTH:GROQ:' + model)).toBe(false)
      expect(values.get(key)).toBe(original)
      expect(result.checked).toBe(0)
      expect(result.results[0]?.skipped).toBe('DEADLINE')
    } finally {
      textAi.__setTextAiSettingStoreForTests(store)
      probe.mockRestore()
      setSystemTime()
    }
  })
})

// Reproduces the hosted CHAT regression: recently proven routes must beat
// merely price-labelled reserves after the first proven free route fails.
test('AUTO CHAT uses a proven unknown-cost alternate before an untested free reserve', async () => {
  configureTwoProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const first = 'llama-3.3-70b-versatile'
  const reserve = 'openai/gpt-oss-120b'
  const alternate = 'gemini-3.5-flash-lite'
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([
    { provider: 'GROQ', model: first, costTier: 'free', costEvidence: 'zero_price' },
    { provider: 'GROQ', model: reserve, costTier: 'free', costEvidence: 'zero_price' },
    { provider: 'GEMINI', model: alternate },
  ]))
  values.set(`AI_AUTO_READINESS:GROQ:${first}`, readyFixture('gsk-test-key'))
  values.set(`AI_AUTO_READINESS:GEMINI:${alternate}`, readyFixture('test-gemini-key'))
  const sent: string[] = []
  globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
    if (String(url).includes(':generateContent')) {
      sent.push(alternate)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"answer":"alternate"}' }] } }] })
    }
    const model = JSON.parse(String(init?.body)).model
    sent.push(model)
    if (model === first) return jsonResponse({ choices: [{ message: { content: '' } }] })
    return jsonResponse({ choices: [{ message: { content: '{"answer":"untested"}' } }] })
  }) as any
  const result = await textAi.textAiCompleteJson({ system: 'fixture', history: [{ role: 'user', text: 'synthetic question' }], purpose: 'CHAT', deadlineMs: Date.now() + 32000, skipModelOnEmptyOrOversized: true })
  expect(JSON.parse(result)).toEqual({ answer: 'alternate' })
  expect(sent).toEqual([first, alternate])
})

test('bounded AUTO CHAT gives a slow primary only its route slice and reaches another provider without global cooldown', async () => {
  configureTwoProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const first = 'llama-3.3-70b-versatile', alternate = 'gemini-3.5-flash-lite'
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: first, costTier: 'free', costEvidence: 'zero_price' }, { provider: 'GEMINI', model: alternate }]))
  const key = `AI_AUTO_READINESS:GROQ:${first}`
  values.set(key, readyFixture('gsk-test-key'))
  values.set(`AI_AUTO_READINESS:GEMINI:${alternate}`, readyFixture('test-gemini-key'))
  const before = values.get(key), sent: string[] = []
  globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
    if (String(url).includes(':generateContent')) {
      sent.push(alternate)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })
    }
    sent.push(JSON.parse(String(init?.body)).model)
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('route slice expired', 'AbortError')), { once: true })
    })
  }) as any
  const result = await textAi.textAiCompleteJson({ system: 'fixture', history: [{ role: 'user', text: 'synthetic question' }], purpose: 'CHAT', deadlineMs: Date.now() + 1800 })
  expect(JSON.parse(result)).toEqual({ ok: true })
  expect(sent).toEqual([first, alternate])
  expect(values.get(key)).toBe(before)
  expect([...values.keys()].some(k => k.startsWith('AI_COOLDOWN:GROQ:'))).toBe(false)
}, 5000)

test('AUTO CHAT JSON repair stays inside its local route slice rather than stealing the next provider time', async () => {
  configureTwoProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const first = 'llama-3.3-70b-versatile', alternate = 'gemini-3.5-flash-lite'
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: first, costTier: 'free', costEvidence: 'zero_price' }, { provider: 'GEMINI', model: alternate }]))
  values.set(`AI_AUTO_READINESS:GROQ:${first}`, readyFixture('gsk-test-key'))
  values.set(`AI_AUTO_READINESS:GEMINI:${alternate}`, readyFixture('test-gemini-key'))
  const sent: string[] = [], start = Date.now()
  globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
    if (String(url).includes(':generateContent')) {
      sent.push(alternate)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })
    }
    sent.push(JSON.parse(String(init?.body)).model)
    setSystemTime(new Date(start + 12000))
    return jsonResponse({ choices: [{ message: { content: '{"broken":' } }] })
  }) as any
  try {
    const result = await textAi.textAiCompleteJson({ system: 'fixture', history: [{ role: 'user', text: 'synthetic question' }], purpose: 'CHAT', deadlineMs: start + 32000 })
    expect(JSON.parse(result)).toEqual({ ok: true })
    expect(sent).toEqual([first, alternate])
  } finally { setSystemTime() }
})

test('bounded CHAT still envelopes JSON repair when the configured attempt cap is shorter than 10 seconds', async () => {
  configureTwoProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const first = 'llama-3.3-70b-versatile', alternate = 'gemini-3.5-flash-lite'
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: first, costTier: 'free', costEvidence: 'zero_price' }, { provider: 'GEMINI', model: alternate }]))
  values.set(`AI_AUTO_READINESS:GROQ:${first}`, readyFixture('gsk-test-key'))
  values.set(`AI_AUTO_READINESS:GEMINI:${alternate}`, readyFixture('test-gemini-key'))
  const previous = process.env.AI_PROVIDER_TIMEOUT_MS, start = Date.now(), sent: string[] = []
  process.env.AI_PROVIDER_TIMEOUT_MS = '3000'
  globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
    if (String(url).includes(':generateContent')) {
      sent.push(alternate)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })
    }
    sent.push(JSON.parse(String(init?.body)).model)
    setSystemTime(new Date(start + 3500))
    return jsonResponse({ choices: [{ message: { content: '{"broken":' } }] })
  }) as any
  try {
    const result = await textAi.textAiCompleteJson({ system: 'fixture', history: [{role:'user',text:'synthetic'}], purpose: 'CHAT', deadlineMs:start+32000 })
    expect(JSON.parse(result)).toEqual({ok:true})
    expect(sent).toEqual([first, alternate])
  } finally {
    setSystemTime()
    if (previous === undefined) delete process.env.AI_PROVIDER_TIMEOUT_MS
    else process.env.AI_PROVIDER_TIMEOUT_MS = previous
  }
})

test('an AUTO CHAT body abort at the local slice boundary does not degrade model health', async () => {
  configureTwoProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const first = 'llama-3.3-70b-versatile', alternate = 'gemini-3.5-flash-lite'
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: first, costTier: 'free', costEvidence: 'zero_price' }, { provider: 'GEMINI', model: alternate }]))
  const key = `AI_AUTO_READINESS:GROQ:${first}`
  values.set(key, readyFixture('gsk-test-key'))
  values.set(`AI_AUTO_READINESS:GEMINI:${alternate}`, readyFixture('test-gemini-key'))
  const before = values.get(key), sent: string[] = []
  globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
    if (String(url).includes(':generateContent')) {
      sent.push(alternate)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })
    }
    sent.push(JSON.parse(String(init?.body)).model)
    const stream = new ReadableStream({ start(controller) {
      init?.signal?.addEventListener('abort', () => controller.error(new DOMException('body aborted', 'AbortError')), {once:true})
    } })
    return new Response(stream, {status:200,headers:{'Content-Type':'application/json'}})
  }) as any
  const result = await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+1800})
  expect(JSON.parse(result)).toEqual({ok:true})
  expect(sent).toEqual([first,alternate])
  expect(values.get(key)).toBe(before)
  expect([...values.keys()].some(k => k.startsWith('AI_COOLDOWN:GROQ:'))).toBe(false)
  expect((await textAi.textAiDiagnostics()).recentAttempts.some(a=>a.error==='CHAT_ROUTE_SLICE_EXHAUSTED')).toBe(true)
},5000)

// A caller-side deadline shorter than the normal provider timeout cannot prove
// that a model is unhealthy. Preserve prior readiness, including for the last
// eligible route, while returning the actual whole-run deadline to the caller.
test('bounded campus CHAT ending at the shared caller deadline does not poison a previously ready final model', async () => {
  configureReadyProviders()
  values.set('AI_AUTO_MODE_ENABLED','1')
  const model='llama-3.3-70b-versatile', key='AI_AUTO_READINESS:GROQ:'+model
  values.set('AI_AUTO_RANKING:CHAT',JSON.stringify([{provider:'GROQ',model,costTier:'free',costEvidence:'zero_price'}]))
  const before=values.get(key), start=Date.now(), sent:string[]=[]
  const deadlineMs=start+800
  globalThis.fetch=mock(async (url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    // Browser request budget has ended at 800ms, not the ordinary provider timeout.
    setSystemTime(new Date(deadlineMs+1))
    throw new DOMException('caller budget elapsed','AbortError')
  }) as any
  try {
    await expect(textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs})).rejects.toMatchObject({code:autoMode.TEXT_AI_RUN_TIMEOUT,status:504})
    expect(sent).toEqual([model]);expect(values.get(key)).toBe(before)
    expect([...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:GROQ:'))).toEqual([])
    expect((await textAi.textAiDiagnostics()).cooldowns.filter(c=>c.provider==='GROQ')).toEqual([])
  } finally {setSystemTime()}
})

test('a genuine full provider timeout with caller time remaining still cools only that model', async () => {
  configureReadyProviders()
  values.set('AI_AUTO_MODE_ENABLED','1')
  const model='llama-3.3-70b-versatile', key='AI_AUTO_READINESS:GROQ:'+model
  values.set('AI_AUTO_RANKING:CHAT',JSON.stringify([{provider:'GROQ',model,costTier:'free',costEvidence:'zero_price'}]))
  const start=Date.now(), sent:string[]=[]
  globalThis.fetch=mock(async (url:string,init?:RequestInit)=>{
    if (!String(url).endsWith('/chat/completions')) throw new Error('unexpected mock URL '+String(url))
    sent.push(JSON.parse(String(init?.body)).model)
    setSystemTime(new Date(start+1200))
    throw new DOMException('provider attempt timed out','AbortError')
  }) as any
  try {
    await expect(textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',timeoutMs:1000,deadlineMs:start+20_000})).rejects.toThrow()
    expect(sent).toEqual([model])
    expect(JSON.parse(values.get(key)??'{}')).toMatchObject({state:'UNAVAILABLE',reason:'TIMEOUT'})
    const cooldowns=(await textAi.textAiDiagnostics()).cooldowns.filter(c=>c.provider==='GROQ')
    expect(cooldowns.length).toBeGreaterThan(0)
    const persisted = [...values.keys()].filter(k=>k.startsWith('AI_COOLDOWN:GROQ:'))
    expect(persisted).toEqual([`AI_COOLDOWN:GROQ:1:${model}`])
    const sibling = 'llama-3.1-8b-instant'
    values.set('AI_AUTO_RANKING:CHAT',JSON.stringify([{provider:'GROQ',model:sibling,costTier:'free',costEvidence:'zero_price'}]))
    values.set('AI_AUTO_READINESS:GROQ:'+sibling,readyFixture('gsk-test-key'))
    globalThis.fetch=mock(async (_url:string,init?:RequestInit)=>{
      sent.push(JSON.parse(String(init?.body)).model)
      return jsonResponse({choices:[{message:{content:'{"ok":true}'}}]})
    }) as any
    expect(JSON.parse(await textAi.textAiCompleteJson({system:'fixture',history:[{role:'user',text:'synthetic'}],purpose:'CHAT',deadlineMs:Date.now()+20_000}))).toEqual({ok:true})
    expect(sent).toEqual([model,sibling])
  } finally {setSystemTime()}
})

test('campus budget: eligible free reserve precedes unknown', async () => {
  configureTwoProviders()
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const first = 'llama-3.3-70b-versatile'
  const reserve = 'openai/gpt-oss-120b'
  const alternate = 'gemini-3.5-flash-lite'
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([
    { provider: 'GROQ', model: first, costTier: 'free', costEvidence: 'zero_price' },
    { provider: 'GROQ', model: reserve, costTier: 'free', costEvidence: 'zero_price' },
    { provider: 'GEMINI', model: alternate },
  ]))
  values.set(`AI_AUTO_READINESS:GROQ:${first}`, readyFixture('gsk-test-key'))
  values.set(`AI_AUTO_READINESS:GEMINI:${alternate}`, readyFixture('test-gemini-key'))
  const sent: string[] = []
  globalThis.fetch = mock(async (url: string, init?: RequestInit) => {
    if (String(url).includes(':generateContent')) {
      sent.push(alternate)
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"answer":"alternate"}' }] } }] })
    }
    const model = JSON.parse(String(init?.body)).model
    sent.push(model)
    if (model === first) return jsonResponse({ choices: [{ message: { content: '' } }] })
    return jsonResponse({ choices: [{ message: { content: '{"answer":"untested"}' } }] })
  }) as any
  const {withCampusChatBudget} = await import('../../src/lib/campus-chat-budget')
  const result = await withCampusChatBudget(Date.now()+32000, () => textAi.textAiCompleteJson({ system: 'fixture', history: [{ role: 'user', text: 'synthetic question' }], purpose: 'CHAT', deadlineMs: Date.now() + 32000, skipModelOnEmptyOrOversized: true }))
  expect(JSON.parse(result)).toEqual({ answer: 'untested' })
  expect(sent).toEqual([first, reserve])
})
