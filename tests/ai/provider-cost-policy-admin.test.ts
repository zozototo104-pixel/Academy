/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const settings = new Map<string, string>()
let isAdmin = true
let writes = 0
const db: any = {
  setting: {
    findMany: async ({ where }: any) => [...settings.entries()].filter(([key]) => where.key.in.includes(key)).map(([key, value]) => ({ key, value })),
    findUnique: async ({ where }: any) => settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null,
    upsert: async ({ where, create, update }: any) => { writes++; settings.set(where.key, String(update?.value ?? create.value)); return { key: where.key, value: settings.get(where.key) } },
  },
  $transaction: async (work: (tx: any) => Promise<unknown>) => work(db),
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => { if (!isAdmin) throw new Error('UNAUTHORIZED'); return { id: 'admin-1', name: 'QA' } } }))
mock.module('@/lib/notify', () => ({ audit: async () => ({}) }))
mock.module('@/lib/mailer', () => ({ sendEmail: async () => true, getSmtpConfig: async () => ({ enabled: false }), emailTemplate: () => '' }))
mock.module('@/lib/gemini', () => ({
  ensureGeminiKey: async () => {}, hasGemini: () => false, invalidateGeminiKeyCache: () => {}, normalizeGeminiModelName: (s: string) => s,
  geminiActiveLiveModel: async () => 'gemini-3.8-live', isValidGeminiLiveModel: () => true, geminiApiKey: async () => '',
  isQuotaError: () => false, isAuthError: () => false, isModelUnavailableError: () => false, isInvalidArgumentError: () => false,
  geminiKeyDiagnostics: async () => ({}), geminiTestConnection: async () => ({ ok: false }),
}))
mock.module('@/lib/open-source-llm', () => ({ localAgentDiagnostics: async () => ({}), testLocalAgentConnection: async () => ({}) }))
mock.module('@/lib/payments', () => ({ getGatewayConfig: async () => ({}), paymentDiagnostics: () => ({}) }))
const { POST } = await import('../../src/app/api/admin/system/route')

const request = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/admin/system', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const snapshot = async () => (await (await POST(request({ action: 'text-ai-cost-policy-read' }))).json())
const policy = { paidMode: 'last_resort', globalDailyLimitUsd: null, globalMonthlyLimitUsd: 20, policies: { GROQ: { allowPaid: true, allowUnknown: false, dailyLimitUsd: 1, monthlyLimitUsd: 10 } } }
beforeEach(() => { settings.clear(); isAdmin = true; writes = 0 })

describe('admin provider cost policy action', () => {
  test('read-only snapshot from legacy settings and explicit confirmed conversion', async () => {
    const prior = await snapshot()
    expect(prior.mode).toBe('legacy')
    expect(writes).toBe(0)
    const response = await POST(request({ action: 'text-ai-cost-policy-save', confirmed: true, revision: prior.revision, policy }))
    expect(response.status).toBe(200)
    const saved = await response.json()
    expect(saved.mode).toBe('explicit')
    expect(saved.policies).toEqual(policy.policies)
    expect(saved.paidMode).toBe('last_resort')
    expect(saved.globalDailyLimitUsd).toBeNull()
    expect(writes).toBe(4)
    expect(settings.get('AI_PAID_DAILY_LIMIT_USD')).toBe('0')
    expect(saved.revision).not.toBe(prior.revision)
  })

  test('missing confirmation, invalid provider, stale version and unauthorized never write', async () => {
    const prior = await snapshot()
    const save = { action: 'text-ai-cost-policy-save', revision: prior.revision, policy }
    expect((await POST(request(save))).status).toBe(400)
    expect((await POST(request({ ...save, confirmed: true, policy: { ...policy, policies: { FOREIGN: policy.policies.GROQ } } }))).status).toBe(400)
    expect((await POST(request({ ...save, confirmed: true, revision: 'outdated' }))).status).toBe(409)
    isAdmin = false
    expect((await POST(request({ ...save, confirmed: true }))).status).toBe(401)
    expect(writes).toBe(0)
    expect(settings.size).toBe(0)
  })
})
