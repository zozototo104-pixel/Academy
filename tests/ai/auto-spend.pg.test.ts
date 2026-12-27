import { readyFixture } from './auto-ready-fixture'
import { expect, test, mock } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { readinessKeyScope } from '../../src/lib/ai-auto-readiness'

// Run only in the freshly migrated disposable database created by CI.
const url = process.env.RESEARCH_TEST_DB
const isolated = url && url === process.env.DATABASE_URL &&
  new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/research_ci'
const pgTest = isolated ? test : test.skip

pgTest('automatic paid calls reserve the final daily and monthly slot on PostgreSQL', async () => {
  const client = new PrismaClient()
  mock.module('@/lib/db', () => ({ db: client }))
  const original = globalThis.fetch
  const oldKey = process.env.GROQ_API_KEY
  const model = 'llama-3.3-70b-versatile'
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const, maxOutputTokens: 100 }
  const settings = {
    AI_TEXT_PROVIDER: 'GROQ', GROQ_TEXT_MODEL: model, AI_AUTO_MODE_ENABLED: '1',
    ['AI_AUTO_READINESS:GROQ:' + model]: readyFixture('gsk-fake-database-test'),
    'AI_AUTO_RANKING:CHAT': JSON.stringify([{ provider: 'GROQ', model, costTier: 'paid', score: 1 }]),
    AI_PAID_USAGE_MODE: 'last_resort', AI_PAID_DAILY_LIMIT_USD: '0.002', AI_PAID_MONTHLY_LIMIT_USD: '1',
  }
  const counters = { key: { startsWith: 'AI_PAID_SPEND:' } }
  const config = { key: { in: Object.keys(settings) } }
  expect(await client.setting.count({ where: { OR: [counters, config] } })).toBe(0)
  let calls = 0
  try {
    process.env.GROQ_API_KEY = 'gsk-fake-database-test'
    globalThis.fetch = mock(async (input: unknown) => {
      if (String(input).endsWith('/models')) return Response.json({ data: [{ id: model }] })
      if (!String(input).endsWith('/chat/completions')) throw new Error('Unexpected network request')
      calls++
      await new Promise(resolve => setTimeout(resolve, 80))
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
    }) as any
    const router = await import('../../src/lib/text-ai')
    for (const limit of ['daily', 'monthly']) {
      if (limit === 'monthly') {
        settings.AI_PAID_DAILY_LIMIT_USD = '1'
        settings.AI_PAID_MONTHLY_LIMIT_USD = '0.002'
      }
      await client.setting.createMany({ data: Object.entries(settings).map(([key, value]) => ({ key, value })) })
      router.__resetTextAiStateForTests()
      calls = 0
      const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => router.textAiCompleteJson(request)))
      expect(calls).toBe(1)
      expect(outcomes.filter(item => item.status === 'fulfilled').length).toBe(1)
      const rows = await client.setting.findMany({ where: counters })
      expect(rows.map(row => Number(row.value))).toEqual([0.002, 0.002])
      await client.setting.deleteMany({ where: { OR: [counters, config] } })
    }
  } finally {
    globalThis.fetch = original
    if (oldKey == null) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = oldKey
    await client.$disconnect()
  }
})


pgTest('concurrent validated purposes preserve scoped task checks with the real PostgreSQL CAS', async () => {
  const prisma = new PrismaClient()
  const originalFetch = globalThis.fetch
  const originalNow = Date.now
  const oldKey = process.env.GROQ_API_KEY
  const model = 'llama-3.1-8b-instant'
  const key = 'AI_AUTO_READINESS:GROQ:' + model
  const syntheticKey = 'gsk-fake-purpose-cas-test'
  const fixed = originalNow()
  const keyScope = readinessKeyScope([syntheticKey])!
  const initial = JSON.stringify({
    state: 'READY', source: 'probe', keyScope, at: fixed - 10_000,
    until: fixed - 10_000 + 86_400_000, checks: { CHAT: fixed - 20_000, ANALYSIS: fixed - 10_000 },
  })
  const candidate = { provider: 'GROQ', model, costTier: 'free', costEvidence: 'zero_price', score: 1 }
  const settings = {
    AI_TEXT_PROVIDER: 'GROQ', GROQ_TEXT_MODEL: model, AI_AUTO_MODE_ENABLED: '1',
    AI_PROVIDER_TIERS: 'GROQ:FREE', AI_PAID_USAGE_MODE: 'off',
    [key]: initial,
    'AI_AUTO_RANKING:CHAT': JSON.stringify([candidate]),
    'AI_AUTO_RANKING:ANALYSIS': JSON.stringify([candidate]),
  }
  const config = { key: { in: Object.keys(settings) } }
  const counts: number[] = []
  const expectedValues: string[] = []
  let arrive = 0
  let release!: () => void
  const bothFirstUpdates = new Promise<void>(resolve => { release = resolve })
  // This only synchronizes the two real updateMany calls. Both have already
  // read the same Setting value; Prisma sends each query to PostgreSQL.
  // The losing conditional UPDATE must return zero, then retry with the
  // winning JSON. No emulated store or replacement of query semantics.
  const client = prisma.$extends({
    query: {
      setting: {
        async updateMany({ args, query }) {
          if (args.where?.key === key && typeof args.where.value === 'string') {
            expectedValues.push(args.where.value)
            const index = ++arrive
            if (index <= 2) {
              if (index === 2) release()
              let timer: ReturnType<typeof setTimeout> | undefined
              try {
                await Promise.race([bothFirstUpdates, new Promise<never>((_, reject) => {
                  timer = setTimeout(() => reject(new Error('CAS_CONTENDERS_DID_NOT_ARRIVE')), 10_000)
                })])
              } finally { if (timer) clearTimeout(timer) }
            }
            const result = await query(args)
            counts.push(result.count)
            return result
          }
          return query(args)
        },
      },
    },
  })
  mock.module('@/lib/db', () => ({ db: client }))
  let seeded = false
  const calls: string[] = []
  try {
    expect(await prisma.setting.count({ where: config })).toBe(0)
    await prisma.setting.createMany({ data: Object.entries(settings).map(([key, value]) => ({ key, value })) })
    seeded = true
    process.env.GROQ_API_KEY = syntheticKey
    // Same start timestamp represents simultaneous task attempts, rather
    // than allowing an older task to masquerade as a later observation.
    Date.now = () => fixed
    globalThis.fetch = mock(async (input: unknown, init?: RequestInit) => {
      if (String(input).endsWith('/models')) return Response.json({ data: [{ id: model, pricing: { prompt: 0, completion: 0 } }] })
      if (!String(input).endsWith('/chat/completions')) throw new Error('Unexpected network request')
      const body = JSON.parse(String(init?.body))
      expect(body.model).toBe(model)
      const lastMessage = body.messages.at(-1)?.content
      calls.push(String(lastMessage))
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
    }) as any
    const router = await import('../../src/lib/text-ai')
    router.__setTextAiSettingStoreForTests(null)
    router.__resetTextAiStateForTests()
    const purposes = ['CHAT', 'ANALYSIS'] as const
    const outputs = await Promise.all(purposes.map(purpose => router.textAiCompleteJson({
      purpose, system: 'isolated fixture', history: [{ role: 'user', text: 'test ' + purpose }], deadlineMs: fixed + 15_000,
      validate: text => { expect(JSON.parse(text)).toEqual({ ok: true }) },
    })))
    expect(outputs.map(text => JSON.parse(text))).toEqual([{ ok: true }, { ok: true }])
    expect(calls.sort()).toEqual(['test ANALYSIS', 'test CHAT'])
    expect(expectedValues.slice(0, 2)).toEqual([initial, initial])
    expect(expectedValues).toHaveLength(3)
    expect(expectedValues[2]).not.toBe(initial)
    expect(counts.sort((a, b) => a - b)).toEqual([0, 1, 1])
    const result = JSON.parse((await prisma.setting.findUniqueOrThrow({ where: { key } })).value)
    expect(result).toMatchObject({ state: 'READY', source: 'task', keyScope, at: fixed, checks: { CHAT: fixed, ANALYSIS: fixed } })
    expect(Object.keys(result.checks).sort()).toEqual(['ANALYSIS', 'CHAT'])
    expect(await prisma.setting.count({ where: { key: { startsWith: 'AI_PAID_SPEND:' } } })).toBe(0)
  } finally {
    Date.now = originalNow
    globalThis.fetch = originalFetch
    if (oldKey == null) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = oldKey
    if (seeded) await prisma.setting.deleteMany({ where: config })
    await prisma.$disconnect()
  }
})
