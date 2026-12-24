import { expect, test, mock } from 'bun:test'
import { PrismaClient } from '@prisma/client'

// Run only in the freshly migrated disposable database created by CI.
const url = process.env.RESEARCH_TEST_DB
const isolated = url && url === process.env.DATABASE_URL &&
  new URL(url).hostname === '127.0.0.1' && new URL(url).pathname === '/research_ci'
const pgTest = isolated ? test : test.skip

pgTest('automatic paid calls reserve global and provider-specific daily/monthly slots on PostgreSQL', async () => {
  const client = new PrismaClient()
  mock.module('@/lib/db', () => ({ db: client }))
  const original = globalThis.fetch
  const oldKey = process.env.GROQ_API_KEY
  const model = 'llama-3.3-70b-versatile'
  const request = { system: 'test', history: [{ role: 'user' as const, text: 'hi' }], purpose: 'CHAT' as const, maxOutputTokens: 100 }
  const settings: Record<string, string> = {
    AI_TEXT_PROVIDER: 'GROQ', GROQ_TEXT_MODEL: model, AI_AUTO_MODE_ENABLED: '1',
    'AI_AUTO_RANKING:CHAT': JSON.stringify([{ provider: 'GROQ', model, costTier: 'paid', score: 1 }]),
    AI_PAID_USAGE_MODE: 'last_resort', AI_PAID_DAILY_LIMIT_USD: '0.002', AI_PAID_MONTHLY_LIMIT_USD: '1',
  }
  const counters = { key: { startsWith: 'AI_PAID_SPEND:' } }
  const config = { key: { in: [...Object.keys(settings), 'AI_PROVIDER_COST_POLICIES'] } }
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
    for (const limit of ['daily', 'monthly', 'provider-daily', 'provider-monthly']) {
      settings.AI_PAID_DAILY_LIMIT_USD = limit === 'daily' ? '0.002' : '1'
      settings.AI_PAID_MONTHLY_LIMIT_USD = limit === 'monthly' ? '0.002' : '1'
      const providerLimited = limit.startsWith('provider-')
      if (providerLimited) settings.AI_PROVIDER_COST_POLICIES = JSON.stringify({ GROQ: {
        allowPaid: true, allowUnknown: false,
        dailyLimitUsd: limit === 'provider-daily' ? 0.002 : null,
        monthlyLimitUsd: limit === 'provider-monthly' ? 0.002 : null,
      } })
      else delete settings.AI_PROVIDER_COST_POLICIES
      await client.setting.createMany({ data: Object.entries(settings).map(([key, value]) => ({ key, value })) })
      router.__resetTextAiStateForTests()
      calls = 0
      const outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => router.textAiCompleteJson(request)))
      expect(calls).toBe(1)
      expect(outcomes.filter(item => item.status === 'fulfilled').length).toBe(1)
      const rows = await client.setting.findMany({ where: counters })
      expect(rows.map(row => Number(row.value))).toEqual(Array(providerLimited ? 4 : 2).fill(0.002))
      if (providerLimited) expect(rows.filter(row => row.key.includes(':PROVIDER:GROQ:'))).toHaveLength(2)
      await client.setting.deleteMany({ where: { OR: [counters, config] } })
    }
  } finally {
    globalThis.fetch = original
    if (oldKey == null) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = oldKey
    await client.$disconnect()
  }
})
