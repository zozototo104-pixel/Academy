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

mock.module('@prisma/client', () => ({ Prisma: { TransactionIsolationLevel: { Serializable: 'Serializable' } } }))
mock.module('@/lib/db', () => ({ db }))
let currentAdmin = 'admin-1'
mock.module('@/lib/auth', () => ({ requireAdmin: async () => { if (!currentAdmin) throw new Error('UNAUTHORIZED'); return { id: currentAdmin, email: 'admin@example.com', role: 'ADMIN' } } }))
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

const textAi = await import('../../src/lib/text-ai')
type Row = Awaited<ReturnType<typeof textAi.textAiCheckAllModelHealth>>['results'][number]
const health = mock(async (_opts: Parameters<typeof textAi.textAiCheckAllModelHealth>[0]) => ({
  checked: 0, results: [] as Row[], inventorySave: 'not_attempted' as const,
}))
mock.module('@/lib/text-ai', () => ({ ...textAi, textAiCheckAllModelHealth: health }))
const { POST } = await import('../../src/app/api/admin/system/route')
const action = 'text-ai-check-ranking-batch'
const call = (body: Record<string, unknown> = {}) => POST(new NextRequest('http://localhost/api/admin/system', {
  method: 'POST', body: JSON.stringify({ action, actorId: 'admin-1', provider: 'GEMINI', models: ['fixture/a'], ...body }),
}))

beforeEach(() => {
  currentAdmin = 'admin-1'
  settings.clear()
  settings.set('AI_AUTO_MODE_ENABLED', '1')
  settings.set('AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates: ['fixture/a', 'fixture/b', 'fixture/c', 'fixture/d'].map(model => ({ model, provider: 'GEMINI' })) }))
  health.mockReset()
  health.mockResolvedValue({ checked: 0, results: [], inventorySave: 'not_attempted' as const })
})

describe('bounded CHAT ranking batch', () => {
  test('exact roster, bounded batch, one shared health call, only sanitized results', async () => {
    health.mockResolvedValue({ checked: 2, inventorySave: 'not_attempted' as const, results: [
      { provider: 'GEMINI', model: 'fixture/a', ok: true, chatChallengePassed: true, error: 'do-not-expose' },
      { provider: 'GEMINI', model: 'fixture/b', ok: false, status: 429 },
      { provider: 'GEMINI', model: 'fixture/c', ok: false, skipped: 'PAID_BLOCKED' },
    ] })
    const response = await call({ models: ['fixture/a', 'fixture/b', 'fixture/c'] })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, complete: true, results: [
      { provider: 'GEMINI', model: 'fixture/a', outcome: 'success' },
      { provider: 'GEMINI', model: 'fixture/b', status: 429, outcome: 'cooldown' },
      { provider: 'GEMINI', model: 'fixture/c', skipped: 'PAID_BLOCKED', outcome: 'paid' },
    ] })
    expect(health).toHaveBeenCalledTimes(1)
    expect(health.mock.calls[0][0]).toEqual({ provider: 'GEMINI', models: ['fixture/a', 'fixture/b', 'fixture/c'], maxMs: 110000 })
  })
  test(' rejects cross-actor, unsigned, non-roster, non-exact and oversized requests before health', async () => {
    expect((await call({ actorId: 'admin-2' })).status).toBe(403)
    expect((await call({ provider: 'gemini' })).status).toBe(409)
    expect((await call({ models: ['fixture/A'] })).status).toBe(409)
    expect((await call({ models: ['fixture/a','fixture/a'] })).status).toBe(400)
    expect((await call({ models: ['fixture/a','fixture/b','fixture/c','fixture/d'] })).status).toBe(400)
    expect((await call({ models: [] })).status).toBe(400)
    settings.set('AI_AUTO_MODE_ENABLED', '0')
    expect((await call()).status).toBe(409)
    currentAdmin = ''
    expect((await call()).status).toBe(401)
    expect(health).not.toHaveBeenCalled()
  })
  test('nontext, invalid contractual reply, deadline stay distinct; partial result stops sweep', async () => {
    health.mockResolvedValue({ checked: 1, inventorySave: 'not_attempted' as const, results: [
      { provider: 'GEMINI', model: 'fixture/a', ok: false, skipped: 'UNSUPPORTED_TEXT_MODEL' },
      { provider: 'GEMINI', model: 'fixture/b', ok: true, chatChallengePassed: false },
    ] })
    const response = await call({ models: ['fixture/a','fixture/b','fixture/c'] })
    const result = await response.json()
    expect(result.complete).toBe(false)
    expect(result.results.map((row: Row & {outcome:string}) => row.outcome)).toEqual(['nontext', 'invalid'])
    expect(health).toHaveBeenCalledTimes(1)
  })
})
