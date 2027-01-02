/// <reference types="bun-types" />
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readinessKeyScope } from '../../src/lib/ai-auto-readiness'
import { keyHashForRateLimit } from '../../src/lib/secret-crypto'

// Step 8 — monitoring dashboard API: admin-only GET that composes
// EXISTING readers and makes ZERO live provider calls.
// - non-admin -> 403
// - payload shape: mode, per-purpose rankings (top + why chosen/excluded
//   + honest cost), health / router state / diagnostics, last refresh,
//   last capability check (honest null when nothing recorded), transitions
//   newest-first, failover history from AiPipelineOperationLog
//   fallbackUsed rows, plus optional AiAutoFailoverEvent rows when deployed.
// - ZERO provider calls on GET: a fetch stub counts every call; the
//   route must never touch the network.
const values = new Map<string, string>()
let failoverRows: Array<Record<string, unknown>> = []
let adminAllowed = true
let fetchCalls = 0
let rateRows: Array<{ keyHash: string; window: string; windowStart: Date; count: number }> = []
let rateReads = 0
const originalFetch = globalThis.fetch
const envKeys = ['GROQ_API_KEY', 'GROQ_API_KEYS', 'GEMINI_API_KEY', 'GEMINI_API_KEYS', 'ZAI_API_KEY', 'ZAI_API_KEYS', 'MISTRAL_API_KEY', 'MISTRAL_API_KEYS', 'DATABASE_URL', 'AI_AUTO_MODE_ENABLED', 'AI_PAID_USAGE_MODE', 'AI_PAID_DEFAULT_CALL_COST_USD'] as const
const envBefore = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
function restoreEnv() {
  for (const key of envKeys) {
    if (envBefore[key] === undefined) delete process.env[key]
    else process.env[key] = envBefore[key]
  }
}
function proof(provider: string, model: string, keys: string[], checks: Record<string, number>, at = Date.now() - 10) {
  values.set('AI_AUTO_READINESS:' + provider + ':' + model, JSON.stringify({
    state: 'READY', source: 'probe', at, until: at + 86_400_000, keyScope: readinessKeyScope(keys), checks,
  }))
}

const db: any = {
  setting: {
    findMany: async (args?: any) => {
      const whereKey = args?.where?.key || {}
      let rows = [...values.entries()].map(([key, value]) => ({ key, value }))
      if (Array.isArray(whereKey.in)) {
        const allowed = new Set<string>(whereKey.in)
        rows = rows.filter((row) => allowed.has(row.key))
      } else if (typeof whereKey.startsWith === 'string') {
        rows = rows.filter((row) => row.key.startsWith(whereKey.startsWith))
      }
      return typeof args?.take === 'number' ? rows.slice(0, args.take) : rows
    },
    findUnique: async ({ where }: any) =>
      values.has(where.key) ? { key: where.key, value: values.get(where.key) } : null,
    upsert: async ({ where, create, update }: any) => {
      const key = where.key
      const value = String(update?.value ?? create?.value ?? '')
      values.set(key, value)
      return { key, value }
    },
    deleteMany: async ({ where }: any) => {
      const key = where?.key
      let count = 0
      if (typeof key === 'string') {
        if (values.delete(key)) count = 1
      } else if (typeof key?.startsWith === 'string') {
        for (const k of [...values.keys()]) {
          if (k.startsWith(key.startsWith)) { values.delete(k); count++ }
        }
      }
      return { count }
    },
  },
  keyRateWindow: {
    findMany: async () => { rateReads++; return rateRows },
    upsert: async () => { throw new Error('dashboard must not consume a key slot') },
  },
  aiPipelineOperationLog: {
    findMany: async () => failoverRows,
  },
}
mock.module('@/lib/db', () => ({ db }))
// Sandbox note: the Prisma client is NOT generated here (node_modules
// has no .prisma/client), so any route importing '@prisma/client' at
// runtime fails to load — the pre-existing alborihi-admin-system test
// fails identically. The system route uses Prisma only for the
// TransactionIsolationLevel enum value (POST paths) and type positions,
// so the test stubs that one runtime value. CI (generated client) is
// the arbiter for the real import.
mock.module('@prisma/client', () => ({
  Prisma: { TransactionIsolationLevel: { Serializable: 'Serializable' } },
}))
mock.module('@/lib/auth', () => ({
  requireAdmin: async () => {
    if (!adminAllowed) throw new Error('UNAUTHORIZED')
    return { id: 'admin-1', email: 'admin@example.com', role: 'ADMIN' }
  },
}))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => values.get(key) || '' }))

const textAi = await import('../../src/lib/text-ai')
const { GET, POST } = await import('../../src/app/api/admin/ai-monitoring/route')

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

function seedDashboard() {
  process.env.GROQ_API_KEY = 'fake-monitor-groq'
  process.env.GEMINI_API_KEY = 'fake-monitor-gemini'
  const at = Date.now() - 10
  proof('GROQ', 'llama-3.3-70b-versatile', ['fake-monitor-groq'], { CHAT: at }, at)
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_PROVIDER_TIERS', 'GROQ:FREE,ALBORIHI:PAID')
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({
    purpose: 'CHAT',
    computedAt: '2026-11-24T17:00:00.000Z',
    candidates: [
      {
        provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 0.9,
        components: { quality: 0.9, recentSuccess: 0.95, adherence: 0.9, latency: 0.8, quota: 1, cost: 1 },
      },
      { provider: 'GEMINI', model: 'gemini-3.5-flash-lite', score: 0.4, excludedReason: 'QUOTA_COOLDOWN' },
    ],
  }))
  values.set('AI_AUTO_RANKING:REVIEW', JSON.stringify({
    purpose: 'REVIEW',
    computedAt: '2026-11-24T17:00:00.000Z',
    candidates: [{ provider: 'ALBORIHI', model: 'claude-sonnet-5', score: 0.8 }],
  }))
  values.set('AI_AUTO_RANKING:VISION', JSON.stringify({ purpose: 'VISION', computedAt: '2026-11-24T17:00:00.000Z', candidates: [] }))
  values.set('AI_AUTO_LAST_REFRESH', JSON.stringify({
    lastProvider: 'GROQ',
    lastRunAt: 1793775600000,
    results: { GROQ: { discoveryOk: true, models: 2, at: 1793775600000 } },
  }))
  values.set('AI_AUTO_CAPABILITY_PROBES:GROQ', JSON.stringify({
    probedAt: '2026-11-24T10:00:00.000Z',
    source: 'probe',
  }))
  values.set('AI_AUTO_MODE_TRANSITIONS', JSON.stringify([
    { at: '2026-11-24T18:00:00.000Z', from: 'manual', to: 'auto' },
    { at: '2026-11-24T09:00:00.000Z', from: 'auto', to: 'manual' },
  ]))
  values.set('AI_MODEL_HEALTH:GROQ:llama-3.3-70b-versatile', JSON.stringify({ ok: true, latencyMs: 120, checkedAt: '2026-11-24T17:00:00.000Z' }))
  values.set('AI_MODEL_STATS:GROQ:llama-3.3-70b-versatile', JSON.stringify({ success: 10, fail: {}, avgMs: 800, jsonOk: 9, jsonTotal: 10, evidenceOk: 10, evidenceTotal: 10 }))
  values.set('AI_COOLDOWN:GEMINI:0:gemini-3.5-flash-lite', JSON.stringify({ until: '2099-01-01T00:00:00.000Z', reason: 'quota', status: 429 }))
  failoverRows = [
    {
      id: 'log-1', createdAt: new Date('2026-11-24T16:00:00.000Z'), stage: 'GENERATION',
      provider: 'GROQ', model: 'llama-3.3-70b-versatile', success: true,
      failureCategory: 'RATE_LIMIT', fallbackUsed: true, latencyMs: 1200, bookId: 'book-1', unitId: null,
    },
    {
      id: 'log-2', createdAt: new Date('2026-11-24T15:00:00.000Z'), stage: 'READING',
      provider: 'GEMINI', model: 'gemini-3.5-flash-lite', success: false,
      failureCategory: 'PROVIDER_ERROR', fallbackUsed: true, latencyMs: 3000, bookId: 'book-1', unitId: null,
    },
  ]
}

beforeEach(() => {
  values.clear()
  for (const key of envKeys) delete process.env[key]
  failoverRows = []
  adminAllowed = true
  fetchCalls = 0
  rateRows = []
  rateReads = 0
  globalThis.fetch = mock(async () => {
    fetchCalls += 1
    throw new Error('provider call forbidden on dashboard GET')
  }) as any
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
})

afterEach(() => {
  globalThis.fetch = originalFetch
  restoreEnv()
})

afterAll(() => {
  textAi.__setTextAiSettingStoreForTests(null)
  globalThis.fetch = originalFetch
})

describe('ai-monitoring GET auth', () => {
  test('non-admin gets 403 and no payload', async () => {
    adminAllowed = false
    const response = await GET()
    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body.error).toBeTruthy()
    expect(fetchCalls).toBe(0)
  })
})

describe('ai-monitoring GET payload shape', () => {
  test('shows the proven task-start winner above a higher-scored failed model without making provider calls', async () => {
    seedDashboard()
    values.set('AI_AUTO_RANKING:CHAT', JSON.stringify({
      purpose: 'CHAT', computedAt: '2026-11-24T17:00:00.000Z', candidates: [
        { provider: 'GROQ', model: 'fast-on-paper', score: 0.95 },
        { provider: 'GEMINI', model: 'proven-working', score: 0.70 },
        { provider: 'ZAI', model: 'blocked', score: 0.99, excludedReason: 'PAID_BLOCKED' },
      ],
    }))
    const at = Date.now()
    values.set('AI_PROVIDER_TIERS', 'GROQ:FREE,GEMINI:FREE')
    proof('GROQ', 'fast-on-paper', ['fake-monitor-groq'], { CHAT: at - 1000 }, at - 1000)
    proof('GEMINI', 'proven-working', ['fake-monitor-gemini'], { CHAT: at }, at)
    values.set('AI_AUTO_TASK_PREFLIGHT:CHAT', JSON.stringify({
      at, kind: 'json', verdicts: [
        { provider: 'GROQ', model: 'fast-on-paper', pass: false, available: false, latencyMs: 6000 },
        { provider: 'GEMINI', model: 'proven-working', pass: true, available: true, latencyMs: 900 },
      ],
    }))
    const body = await (await GET()).json()
    const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
    expect(chat.top).toMatchObject({ provider: 'GEMINI', model: 'proven-working', probe: { pass: true, latencyMs: 900 } })
    expect(chat.candidates.map((c: any) => c.model)).toEqual(['proven-working', 'fast-on-paper', 'blocked'])
    expect(chat.candidates[1].probe.pass).toBe(false)
    expect(chat.taskPreflightAt).toBe(new Date(at).toISOString())
    expect(fetchCalls).toBe(0)
  })

  test('returns mode, all purposes, health, router state, diagnostics, refresh, capability check, transitions and failovers', async () => {
    seedDashboard()
    const response = await GET()
    expect(response.status).toBe(200)
    const body = await response.json()

    expect(body.mode).toEqual({ auto: true, value: '1' })
    // One ranking per purpose, even when a purpose has no stored row.
    expect(body.rankings.map((r: any) => r.purpose)).toEqual(
      ['CHAT', 'ANALYSIS', 'GENERATION', 'GRADING', 'VISION', 'LONG_CONTEXT', 'REVIEW'],
    )
    const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
    expect(chat.computedAt).toBe('2026-11-24T17:00:00.000Z')
    expect(chat.top).toMatchObject({ provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: 0.9 })
    expect(chat.top.components).toEqual({ quality: 0.9, recentSuccess: 0.95, adherence: 0.9, latency: 0.8, quota: 1, cost: 1 })
    expect(chat.top.excludedReason).toBeNull()
    const excluded = chat.candidates.find((c: any) => c.provider === 'GEMINI')
    expect(excluded.excludedReason).toBe('QUOTA_COOLDOWN')
    const vision = body.rankings.find((r: any) => r.purpose === 'VISION')
    expect(vision.top).toBeNull()
    expect(vision.candidates).toEqual([])

    // Health / router state / diagnostics come from the existing readers.
    expect(body.health.some((h: any) => h.provider === 'GROQ' && h.model === 'llama-3.3-70b-versatile')).toBe(true)
    expect(body.routerState.some((s: any) => s.provider === 'GEMINI' && s.type === 'MODEL_COOLDOWN')).toBe(true)
    expect(body.diagnostics).toBeTruthy()
    expect(typeof body.diagnostics.message).toBe('string')

    expect(body.lastRefresh.lastProvider).toBe('GROQ')
    expect(body.lastRefresh.lastRunAt).toBe(1793775600000)
    expect(body.lastCapabilityCheck.at).toBe('2026-11-24T10:00:00.000Z')
    expect(body.lastCapabilityCheck.providers).toEqual([{ provider: 'GROQ', probedAt: '2026-11-24T10:00:00.000Z' }])

    // Transitions newest-first, exactly as stored.
    expect(body.transitions).toEqual([
      { at: '2026-11-24T18:00:00.000Z', from: 'manual', to: 'auto' },
      { at: '2026-11-24T09:00:00.000Z', from: 'auto', to: 'manual' },
    ])

    // Failover history: the two fallbackUsed pipeline rows, newest first.
    expect(body.failovers).toHaveLength(2)
    expect(body.failovers[0].id).toBe('log-1')
    expect(body.failovers[0].failureCategory).toBe('RATE_LIMIT')
    expect(body.failovers[0].createdAt).toBe('2026-11-24T16:00:00.000Z')
    expect(body.voiceNote).toContain('voice')
    expect(fetchCalls).toBe(0)
  })

  test('cost honesty: documented FREE/PAID vs undocumented unknown; balance always unknown', async () => {
    seedDashboard()
    const body = await (await GET()).json()
    const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
    const groq = chat.candidates.find((c: any) => c.provider === 'GROQ')
    const gemini = chat.candidates.find((c: any) => c.provider === 'GEMINI')
    const review = body.rankings.find((r: any) => r.purpose === 'REVIEW')
    const alborihi = review.candidates.find((c: any) => c.provider === 'ALBORIHI')
    // GROQ is documented FREE in AI_PROVIDER_TIERS; ALBORIHI documented
    // PAID; GEMINI has NO tier entry so it must be 'unknown', never free.
    expect(groq.costTier).toBe('free')
    expect(alborihi.costTier).toBe('paid')
    expect(gemini.costTier).toBe('unknown')
    for (const ranking of body.rankings) {
      for (const candidate of ranking.candidates) {
        expect(candidate.balance).toBe('unknown')
        if (candidate.provider === 'GEMINI') expect(candidate.costTier).toBe('unknown')
      }
    }
    expect(fetchCalls).toBe(0)
  })

  test('mode OFF reads manual and empty rankings stay honest', async () => {
    const body = await (await GET()).json()
    expect(body.mode).toEqual({ auto: false, value: '0' })
    for (const ranking of body.rankings) {
      expect(ranking.top).toBeNull()
      expect(ranking.candidates).toEqual([])
      expect(ranking.computedAt).toBeNull()
    }
    expect(body.lastRefresh).toEqual({})
    expect(body.lastCapabilityCheck).toBeNull()
    expect(body.transitions).toEqual([])
    expect(body.failovers).toEqual([])
    expect(body.health).toEqual([])
    expect(body.routerState).toEqual([])
    expect(fetchCalls).toBe(0)
  })

  test('last capability check is null when no probe row was ever recorded', async () => {
    seedDashboard()
    values.delete('AI_AUTO_CAPABILITY_PROBES:GROQ')
    const body = await (await GET()).json()
    // Honest "not recorded yet": no timestamp is invented.
    expect(body.lastCapabilityCheck).toBeNull()
    expect(fetchCalls).toBe(0)
  })

  test('a malformed ranking row is dropped, never invented', async () => {
    values.set('AI_AUTO_MODE_ENABLED', '1')
    values.set('AI_AUTO_RANKING:CHAT', 'not-json{{{')
    values.set('AI_AUTO_RANKING:VISION', JSON.stringify({ candidates: [{ provider: 'GROQ', model: 'llama-3.3-70b-versatile' }, { provider: '', model: 'x' }] }))
    const body = await (await GET()).json()
    const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
    expect(chat.candidates).toEqual([])
    expect(chat.computedAt).toBeNull()
    const vision = body.rankings.find((r: any) => r.purpose === 'VISION')
    expect(vision.candidates).toEqual([
      { provider: 'GROQ', model: 'llama-3.3-70b-versatile', score: null, components: null, excludedReason: 'NO_KEY', qualified: false, eligible: false, costTier: 'unknown', balance: 'unknown', probe: null },
    ])
    expect(fetchCalls).toBe(0)
  })

  test('noQualifiedModel is null when nothing is pending, and lists pending events otherwise', async () => {
    seedDashboard()
    expect((await (await GET()).json()).noQualifiedModel).toBeNull()
    values.set('AI_AUTO_NO_MODEL_PENDING:CHAT', JSON.stringify({
      at: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T12:00:00.000Z',
      purpose: 'CHAT', status: 'PENDING_CHOICE', cause: 'PROVEN_EMPTY',
      excludedReasons: ['AUTO_NO_QUALIFIED_CANDIDATES'], rankingComputedAt: null,
      bootstrap: { claimed: true, scanned: ['GEMINI'], ranked: [], failed: [] },
      choice: null, choiceAt: null,
    }))
    values.set('AI_AUTO_NO_MODEL_PENDING:VISION', JSON.stringify({
      at: '2026-11-24T09:00:00.000Z', updatedAt: '2026-11-24T11:00:00.000Z',
      purpose: 'VISION', status: 'PENDING_CHOICE', cause: 'NEVER_COMPUTED',
      excludedReasons: [], rankingComputedAt: null, bootstrap: null,
      choice: null, choiceAt: null,
    }))
    // A malformed pending row is dropped, never invented.
    values.set('AI_AUTO_NO_MODEL_PENDING:REVIEW', 'garbage{{{')
    const body = await (await GET()).json()
    expect(body.noQualifiedModel.pending).toBe(true)
    expect(body.noQualifiedModel.purposes).toEqual(['CHAT', 'VISION'])
    expect(body.noQualifiedModel.firstSeenAt).toBe('2026-11-24T09:00:00.000Z')
    expect(body.noQualifiedModel.lastSeenAt).toBe('2026-11-24T12:00:00.000Z')
    expect(body.noQualifiedModel.lastPurpose).toBe('CHAT')
    expect(body.noQualifiedModel.events).toHaveLength(2)
    expect(body.noQualifiedModel.events[0]).toMatchObject({
      purpose: 'CHAT', at: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T12:00:00.000Z',
      cause: 'PROVEN_EMPTY', excludedReasons: ['AUTO_NO_QUALIFIED_CANDIDATES'], choice: null, choiceAt: null,
    })
    expect(body.noQualifiedModel.events[1]).toMatchObject({ purpose: 'VISION', cause: 'NEVER_COMPUTED' })
    expect(fetchCalls).toBe(0)
  })
})

describe('ai-monitoring POST (decision 3 choices)', () => {
  function postRequest(body: unknown) {
    return { json: async () => body } as any
  }

  function seedPendingChat() {
    values.set('AI_AUTO_NO_MODEL_PENDING:CHAT', JSON.stringify({
      at: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z',
      purpose: 'CHAT', status: 'PENDING_CHOICE', cause: 'PROVEN_EMPTY',
      excludedReasons: ['AUTO_NO_QUALIFIED_CANDIDATES'], rankingComputedAt: null,
      bootstrap: null, choice: null, choiceAt: null,
    }))
  }

  test('non-admin gets 403 on POST', async () => {
    adminAllowed = false
    const response = await POST(postRequest({ action: 'stay-auto', purpose: 'CHAT' }))
    expect(response.status).toBe(403)
  })

  test('unknown action and unknown purpose get 400', async () => {
    expect((await POST(postRequest({ action: 'nope' }))).status).toBe(400)
    expect((await POST(postRequest({ action: 'stay-auto', purpose: 'NOPE' }))).status).toBe(400)
    expect((await POST(postRequest({ action: 'stay-auto' }))).status).toBe(400)
    expect((await POST(postRequest({ action: 'resolve', purpose: 'NOPE' }))).status).toBe(400)
  })

  test('stay-auto records the choice WITHOUT clearing pending', async () => {
    seedPendingChat()
    const response = await POST(postRequest({ action: 'stay-auto', purpose: 'CHAT' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    const event = JSON.parse(values.get('AI_AUTO_NO_MODEL_PENDING:CHAT') || 'null')
    expect(event).toMatchObject({
      purpose: 'CHAT', status: 'PENDING_CHOICE', cause: 'PROVEN_EMPTY',
      choice: 'STAY_AUTO', at: '2026-11-24T10:00:00.000Z',
    })
    expect(typeof event.choiceAt).toBe('string')
    // The banner stays pending: GET still lists the event.
    const body = await (await GET()).json()
    expect(body.noQualifiedModel.purposes).toEqual(['CHAT'])
    expect(body.noQualifiedModel.events[0].choice).toBe('STAY_AUTO')
  })

  test('stay-auto on a purpose with no pending event gets 404', async () => {
    const response = await POST(postRequest({ action: 'stay-auto', purpose: 'CHAT' }))
    expect(response.status).toBe(404)
  })

  test('resolve deletes one purpose, or all pending when no purpose is given', async () => {
    seedPendingChat()
    values.set('AI_AUTO_NO_MODEL_PENDING:VISION', JSON.stringify({
      at: '2026-11-24T09:00:00.000Z', updatedAt: '2026-11-24T09:00:00.000Z',
      purpose: 'VISION', status: 'PENDING_CHOICE', cause: 'NEVER_COMPUTED',
      excludedReasons: [], rankingComputedAt: null, bootstrap: null, choice: null, choiceAt: null,
    }))
    expect((await POST(postRequest({ action: 'resolve', purpose: 'CHAT' }))).status).toBe(200)
    expect(values.has('AI_AUTO_NO_MODEL_PENDING:CHAT')).toBe(false)
    expect(values.has('AI_AUTO_NO_MODEL_PENDING:VISION')).toBe(true)
    const response = await POST(postRequest({ action: 'resolve' }))
    expect(response.status).toBe(200)
    expect(values.has('AI_AUTO_NO_MODEL_PENDING:VISION')).toBe(false)
    expect((await (await GET()).json()).noQualifiedModel).toBeNull()
  })
})

test('last automatic success is separate from the candidate and contains no raw request data', async () => {
  seedDashboard()
  values.set('AI_AUTO_LAST_SUCCESS:CHAT', JSON.stringify({
    provider: 'GEMINI', model: 'previous', at: '2026-11-24T12:00:00Z', reason: 'fallback', attempts: 2, tier: 'paid', prompt: 'private',
  }))
  const chat = (await (await GET()).json()).rankings.find((r: any) => r.purpose === 'CHAT')
  expect(chat.lastSuccess).toMatchObject({ model: 'previous', reason: 'fallback', attempts: 2 })
  expect(chat.lastSuccess.prompt).toBeUndefined()
  expect(chat.top.provider).toBe('GROQ')
  expect(fetchCalls).toBe(0)
})

test('dashboard prioritizes proven current-task success without relabeling the unknown route', async () => {
  seedDashboard()
  const now = Date.now()
  const working = { provider: 'ZAI', model: 'glm-4.5' }
  const other = { provider: 'GROQ', model: 'llama-3.3-70b-versatile' }
  process.env.ZAI_API_KEY = 'fake-monitor-zai'
  proof('ZAI', working.model, ['fake-monitor-zai'], { CHAT: now - 100 }, now - 100)
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ ...other, score: 1 }, { ...working, score: 0.6 }]))
  const getChat = async () => (await (await GET()).json()).rankings.find((r: any) => r.purpose === 'CHAT')
  values.set('AI_AUTO_LAST_SUCCESS:REVIEW', JSON.stringify({ ...working, at: new Date(now).toISOString() }))
  expect((await getChat()).top.model).toBe(other.model)
  values.set('AI_AUTO_LAST_SUCCESS:CHAT', JSON.stringify({ ...working, at: new Date(now - 90_000_000).toISOString() }))
  expect((await getChat()).top.model).toBe(other.model)
  values.set('AI_AUTO_LAST_SUCCESS:CHAT', JSON.stringify({ ...working, at: new Date(now - 1000).toISOString() }))
  expect((await getChat()).top.model).toBe(working.model)
  expect((await getChat()).candidates.find((c: any) => c.model === working.model)).toMatchObject({ qualified: true, eligible: true, excludedReason: null, costTier: 'unknown' })
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ ...other, score: 1 }, { ...working, score: 0.6, costTier: 'free', costEvidence: 'zero_price' }]))
  expect((await getChat()).top).toMatchObject({ ...working, costTier: 'free', qualified: true })
  values.set('AI_AUTO_TASK_PREFLIGHT:CHAT', JSON.stringify({
    at: now, kind: 'text', verdicts: [{ ...working, pass: false, available: false, latencyMs: 2000 }],
  }))
  expect((await getChat()).top.model).toBe(other.model)
  expect(fetchCalls).toBe(0)
})

test('dashboard separates inventory from fresh scoped purpose eligibility, without network or writes', async () => {
  process.env.GROQ_API_KEYS = 'fake-monitor-key-one,fake-monitor-key-two'
  process.env.ZAI_API_KEY = 'fake-monitor-unknown-key'
  process.env.GEMINI_API_KEY = 'fake-monitor-vision-key'
  values.set('AI_AUTO_MODE_ENABLED', '1')
  const now = Date.now() - 10
  const scope = readinessKeyScope(['fake-monitor-key-one', 'fake-monitor-key-two'])
  const otherScope = readinessKeyScope(['fake-monitor-unknown-key'])
  const visionScope = readinessKeyScope(['fake-monitor-vision-key'])
  const known = (model: string) => ({ provider: 'GROQ', model, score: 1, costTier: 'free', costEvidence: 'zero_price' })
  const rows = [{ ...known('gemini-ocr-only'), provider: 'GEMINI' }, known('expired'), known('wrong-scope'), { provider: 'ZAI', model: 'unknown', score: 1 },
    { ...known('chat-ready'), score: 0.1 }, { ...known('no-key'), provider: 'MISTRAL' }]
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify(rows))
  values.set('AI_AUTO_RANKING:VISION', JSON.stringify([{ ...known('gemini-ocr-only'), provider: 'GEMINI' }]))
  for (const [provider, model, at, checks, keyScope] of [
    ['GEMINI', 'gemini-ocr-only', now, { VISION: now }, visionScope],
    ['GROQ', 'chat-ready', now, { CHAT: now }, scope],
    ['GROQ', 'expired', now - 86_400_001, { CHAT: now - 86_400_001 }, scope],
    ['GROQ', 'wrong-scope', now, { CHAT: now }, otherScope],
    ['ZAI', 'unknown', now, { CHAT: now }, otherScope],
  ] as const) values.set('AI_AUTO_READINESS:' + provider + ':' + model, JSON.stringify({
    state: 'READY', source: 'probe', at, until: at + 86_400_000, checks, keyScope,
  }))
  values.set('AI_AUTO_LAST_SUCCESS:CHAT', JSON.stringify({ provider: 'ZAI', model: 'unknown', at: new Date(now).toISOString() }))
  const before = [...values.entries()]
  const body = await (await GET()).json()
  const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
  expect(chat.top).toMatchObject({ model: 'unknown', qualified: true, costTier: 'unknown', readiness: { state: 'READY', at: now } })
  expect(chat.candidates.find((c: any) => c.model === 'chat-ready')).toMatchObject({ qualified: true, costTier: 'free' })
  expect(chat.candidates).toHaveLength(6)
  for (const model of ['gemini-ocr-only', 'expired', 'wrong-scope']) expect(chat.candidates.find((c: any) => c.model === model)).toMatchObject({ qualified: false, eligible: true, excludedReason: null })
  expect(chat.candidates.find((c: any) => c.model === 'unknown')).toMatchObject({ qualified: true, eligible: true, excludedReason: null, costTier: 'unknown' })
  expect(chat.candidates.find((c: any) => c.model === 'no-key')).toMatchObject({ qualified: false, excludedReason: 'NO_KEY' })
  expect(body.rankings.find((r: any) => r.purpose === 'VISION').top.model).toBe('gemini-ocr-only')
  expect(chat.lastSuccess.model).toBe('unknown')
  expect(JSON.stringify(body)).not.toContain('keyScope')
  expect(JSON.stringify(body)).not.toContain('"checks"')
  expect(fetchCalls).toBe(0)
  expect([...values.entries()]).toEqual(before)
})

test('dashboard shares fresh scoped price admission and does not expose pricing scope or extend other inventory age', async () => {
  const credential = 'synthetic-current-key'
  process.env.GROQ_API_KEY = credential
  const model = 'llama-3.3-70b-versatile'
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_PAID_USAGE_MODE', 'off')
  const now = Date.now() - 10
  const old = new Date(now - 6 * 86400_000).toISOString()
  const scope = createHash('sha256').update(JSON.stringify(['GROQ', 'https://api.groq.com/openai/v1', [credential]])).digest('hex')
  const rankingKey = 'AI_AUTO_RANKING:CHAT'
  const row = { provider: 'GROQ', model, costTier: 'free', costEvidence: 'free_flag', costObservedAt: now, costScope: scope }
  values.set(rankingKey, JSON.stringify({ computedAt: old, candidates: [row] }))
  proof('GROQ', model, [credential], { CHAT: now }, now)
  const read = async () => (await (await GET()).json()).rankings.find((entry: any) => entry.purpose === 'CHAT')
  const before = [...values]
  let chat = await read()
  expect(chat.top).toMatchObject({ provider: 'GROQ', model, costTier: 'free', qualified: true })
  expect(chat.computedAt).toBe(old)
  expect(JSON.stringify(chat)).not.toContain(scope)
  expect([...values]).toEqual(before)
  values.set(rankingKey, JSON.stringify({ computedAt: old, candidates: [{ ...row, costTier: 'unknown', costEvidence: 'unverified' }] }))
  chat = await read()
  expect(chat.top).toMatchObject({model,costTier:'unknown',qualified:true})
  expect(chat.candidates[0].excludedReason).toBeNull()
  values.set(rankingKey, JSON.stringify({ computedAt: old, candidates: [row] }))
  process.env.GROQ_API_KEY = 'synthetic-new-key'
  proof('GROQ', model, ['synthetic-new-key'], { CHAT: now }, now)
  chat = await read()
  expect(chat.top).toMatchObject({model,costTier:'unknown',qualified:true})
  expect(chat.candidates[0].excludedReason).toBeNull()
  expect(fetchCalls).toBe(0)
})

test('qualified paid model still requires enabled policy and minimum budget, read-only', async () => {
  process.env.GROQ_API_KEY = 'fake-paid-monitor-key'
  const at = Date.now() - 100
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model: 'paid-ready', costTier: 'paid' }]))
  proof('GROQ', 'paid-ready', ['fake-paid-monitor-key'], { CHAT: at }, at)
  const getChat = async () => {
    const before = [...values.entries()]
    const result = (await (await GET()).json()).rankings.find((r: any) => r.purpose === 'CHAT')
    expect([...values.entries()]).toEqual(before)
    return result
  }
  expect((await getChat()).candidates[0]).toMatchObject({ qualified: false, excludedReason: 'PAID_BLOCKED' })
  values.set('AI_PAID_USAGE_MODE', 'last_resort')
  values.set('AI_PAID_DAILY_LIMIT_USD', '0.00001')
  expect((await getChat()).candidates[0]).toMatchObject({ qualified: false, excludedReason: 'PAID_BUDGET_EXHAUSTED' })
  values.set('AI_PAID_DAILY_LIMIT_USD', '1')
  values.set('AI_PAID_MONTHLY_LIMIT_USD', '1')
  const day = new Date().toISOString().slice(0, 10)
  const month = day.slice(0, 7)
  values.set('AI_PAID_SPEND:DAY:' + day, '1')
  expect((await getChat()).top).toBeNull()
  values.set('AI_PAID_SPEND:DAY:' + day, '0')
  values.set('AI_PAID_SPEND:MONTH:' + month, '1')
  expect((await getChat()).top).toBeNull()
  values.set('AI_PAID_SPEND:MONTH:' + month, '0')
  expect((await getChat()).top).toMatchObject({ costTier: 'paid', qualified: true, model: 'paid-ready' })
  expect(fetchCalls).toBe(0)
})

test('a partially cooled key set can qualify, all cooled keys cannot, and rotation needs new proof', async () => {
  process.env.GROQ_API_KEYS = 'fake-key-one,fake-key-two'
  const at = Date.now() - 1000
  const ends = at + 300_000
  const model = 'scoped-model'
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model, costTier: 'free', costEvidence: 'zero_price' }]))
  proof('GROQ', model, ['fake-key-one', 'fake-key-two'], { CHAT: at }, at)
  values.set('AI_COOLDOWN:GROQ:1:' + model, JSON.stringify({ until: new Date(ends).toISOString(), reason: '429 quota', status: 429 }))
  const getChat = async () => (await (await GET()).json()).rankings.find((r: any) => r.purpose === 'CHAT')
  expect((await getChat()).top).toMatchObject({ qualified: true, model })
  values.set('AI_COOLDOWN:GROQ:2:' + model, JSON.stringify({ until: new Date(ends + 10_000).toISOString(), reason: '429 quota', status: 429 }))
  const blocked = await getChat()
  expect(blocked.top).toBeNull()
  expect(blocked.retryAt).toBe(new Date(ends).toISOString())
  expect(blocked.candidates[0]).toMatchObject({ qualified: false, excludedReason: 'QUOTA_COOLDOWN' })
  values.set('AI_AUTO_READINESS:GROQ:' + model, JSON.stringify({
    state: 'QUOTA', source: 'task', at, until: ends + 30_000, keyScope: readinessKeyScope(['fake-key-one', 'fake-key-two']),
  }))
  expect((await getChat()).retryAt).toBe(new Date(ends + 30_000).toISOString())
  proof('GROQ', model, ['fake-key-one', 'fake-key-two'], { CHAT: at }, at)
  values.delete('AI_COOLDOWN:GROQ:1:' + model)
  values.delete('AI_COOLDOWN:GROQ:2:' + model)
  process.env.GROQ_API_KEYS = 'fake-key-one,fake-key-rotated'
  expect((await getChat()).candidates[0]).toMatchObject({ qualified: false, eligible: true, excludedReason: null })
  proof('GROQ', model, ['fake-key-one', 'fake-key-rotated'], { CHAT: at }, at)
  expect((await getChat()).top).toMatchObject({ qualified: true, model })
  expect(fetchCalls).toBe(0)
})

test('read-only local rate windows exclude exhausted keys without spending a slot', async () => {
  process.env.GROQ_API_KEY = 'fake-local-rate-key'
  // The db module above is mocked; no actual connection is used.
  process.env.DATABASE_URL = 'postgresql://fake@127.0.0.1:9/local_monitoring_mock'
  const now = Date.now() - 10
  const model = 'rate-model'
  values.set('AI_AUTO_MODE_ENABLED', '1')
  values.set('AI_AUTO_RANKING:CHAT', JSON.stringify([{ provider: 'GROQ', model, costTier: 'free', costEvidence: 'zero_price' }]))
  values.set('AI_KEY_LIMIT:GROQ', JSON.stringify({ rpm: 1 }))
  proof('GROQ', model, ['fake-local-rate-key'], { CHAT: now }, now)
  const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000)
  rateRows = [windowStart, new Date(windowStart.getTime() + 60000)].map(start => ({ keyHash: keyHashForRateLimit('fake-local-rate-key'), window: 'rpm', windowStart: start, count: 1 }))
  const before = [...values.entries()]
  const body = await (await GET()).json()
  const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
  expect(chat.top).toBeNull()
  expect(chat.candidates[0]).toMatchObject({ qualified: false, excludedReason: 'QUOTA_COOLDOWN' })
  expect(rateReads).toBe(1)
  expect(JSON.stringify(body)).not.toContain(rateRows[0].keyHash)
  expect([...values.entries()]).toEqual(before)
  expect(fetchCalls).toBe(0)
})

test('health, cooldown and purpose snapshots never disclose internal fingerprints or other task check timestamps', async () => {
  seedDashboard()
  const at = Date.now() - 1000
  const model = 'llama-3.3-70b-versatile'
  const fingerprint = 'private-fingerprint-fixture'
  const scope = readinessKeyScope(['fake-monitor-groq'])
  proof('GROQ', model, ['fake-monitor-groq'], { CHAT: at, REVIEW: at - 1 }, at)
  values.set('AI_MODEL_HEALTH:GROQ:' + model, JSON.stringify({ ok: true, checkedAt: new Date(at).toISOString(), keyScope: scope, keyFingerprint: fingerprint }))
  values.set('AI_COOLDOWN:GROQ:1:auto-subscription:' + fingerprint + ':' + model,
    JSON.stringify({ until: new Date(at + 300_000).toISOString(), status: 429, reason: 'quota' }))
  values.set('AI_COOLDOWN:GROQ:1:expired-model', JSON.stringify({ until: new Date(at - 1).toISOString(), reason: 'expired' }))
  const before = [...values.entries()]
  const body = await (await GET()).json()
  const chat = body.rankings.find((r: any) => r.purpose === 'CHAT')
  expect(chat.top).toMatchObject({ qualified: true, readiness: { at } })
  expect(body.routerState.some((row: any) => row.model === model)).toBe(true)
  expect(JSON.stringify(body)).not.toContain(fingerprint)
  expect(JSON.stringify(body)).not.toContain(scope!)
  expect(JSON.stringify(body)).not.toContain('"checks"')
  expect(JSON.stringify(body)).not.toContain('keyFingerprint')
  expect([...values.entries()]).toEqual(before)
  expect(fetchCalls).toBe(0)
})

test('dashboard hides blocked winners, reports the next retry and makes no network call', async () => {
  seedDashboard()
  const at = Date.now() - 1000
  const until = at + 300000
  values.set('AI_AUTO_READINESS:GROQ:llama-3.3-70b-versatile', JSON.stringify({
    state: 'PAYMENT_REQUIRED', at, until, source: 'task', raw: 'private error',
  }))
  const chat = (await (await GET()).json()).rankings.find((r: any) => r.purpose === 'CHAT')
  expect(chat.top).toBeNull()
  expect(chat.retryAt).toBe(new Date(until).toISOString())
  expect(chat.candidates[0].readiness).toEqual({ state: 'PAYMENT_REQUIRED', at, until, source: 'task' })
  expect(fetchCalls).toBe(0)
})
