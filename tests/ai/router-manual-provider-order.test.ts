/// <reference types="bun-types" />
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// «ترتيب المزودات الاحتياطية» (2026-10-30): Haris's manual provider order is
// literal law — routing policies must NOT reshuffle it. These tests pin the
// manual branch of providerOrder() and the zero-change legacy default.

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
mock.module('@/lib/settings', () => ({ getSetting: async () => '' }))

const textAi = await import('../../src/lib/text-ai')
const { __testB2ProviderOrderForTests, __testParseProviderOrderForTests, __testPrimaryProviderOrder, __resetTextAiStateForTests } = textAi

// The manual chain for a saved [TOPTOOLS, OPENROUTER, GEMINI]: his three
// first, then every provider he did not list, in the coded primary order.
const COMPLETED_CHAIN = [
  'TOPTOOLS', 'OPENROUTER', 'GEMINI',
  'UNOROUTER', 'OPENAI', 'ANTHROPIC', 'ZAI', 'GROQ', 'RELAYROUTER',
  'DEEPINFRA', 'TOGETHER', 'OPENAI_COMPAT', 'ALBORIHI', 'MISTRAL',
  'CLOUDFLARE', 'APINEX', 'OXION',
]

describe('manual provider fallback order', () => {
  beforeEach(() => {
    __resetTextAiStateForTests()
  })

  test('parse drops unknown ids, AUTO and duplicates, and normalizes case', () => {
    expect(__testParseProviderOrderForTests('toptools, OPENROUTER,,toptools,NOPE,AUTO,GEMINI')).toEqual([
      'TOPTOOLS', 'OPENROUTER', 'GEMINI',
    ])
    expect(__testParseProviderOrderForTests('')).toEqual([])
    expect(__testParseProviderOrderForTests('AUTO')).toEqual([])
  })

  test('general chain walks the manual order literally — quality_first does not reshuffle it', () => {
    const order = __testB2ProviderOrderForTests({
      policy: 'quality_first',
      manualOrder: 'TOPTOOLS,OPENROUTER,GEMINI',
    })
    expect(order).toEqual(COMPLETED_CHAIN)
  })

  test('a concretely selected provider leads, then the manual order follows', () => {
    const order = __testB2ProviderOrderForTests({
      provider: 'ALBORIHI',
      manualOrder: 'TOPTOOLS,OPENROUTER',
    })
    expect(order.slice(0, 4)).toEqual(['ALBORIHI', 'TOPTOOLS', 'OPENROUTER', 'GEMINI'])
    expect(order).toHaveLength(17)
    expect(new Set(order).size).toBe(17)
  })

  test('fallback_only keeps its single-provider meaning under a manual order', () => {
    const order = __testB2ProviderOrderForTests({
      provider: 'TOPTOOLS',
      policy: 'fallback_only',
      manualOrder: 'GEMINI,OPENROUTER',
    })
    expect(order).toEqual(['TOPTOOLS'])
  })

  test('academic work: allowlist advances first in HIS relative order, and paid-first cannot jump the queue', () => {
    const order = __testB2ProviderOrderForTests({
      taskLevel: 'ACADEMIC_CRITICAL',
      allowlist: 'OPENROUTER:some/model,TOPTOOLS:top-tools-ai',
      providerTiers: 'GEMINI:PAID',
      paidFirst: true,
      manualOrder: 'GEMINI,TOPTOOLS,OPENROUTER',
    })
    // TOPTOOLS before OPENROUTER because that is HIS order (the allowlist
    // itself lists OPENROUTER first — the manual order wins), and GEMINI
    // stays third even though it is PAID with paidFirst on: no reshuffles.
    expect(order.slice(0, 4)).toEqual(['TOPTOOLS', 'OPENROUTER', 'GEMINI', 'UNOROUTER'])
    expect(order).toHaveLength(17)
  })

  test('balanced only rotates the start of his list, preserving his relative order', () => {
    const order = __testB2ProviderOrderForTests({
      policy: 'balanced',
      manualOrder: 'TOPTOOLS,OPENROUTER,GEMINI',
    })
    expect(order).toHaveLength(COMPLETED_CHAIN.length)
    const start = COMPLETED_CHAIN.indexOf(order[0])
    expect(start).toBeGreaterThanOrEqual(0)
    expect(order).toEqual([...COMPLETED_CHAIN.slice(start), ...COMPLETED_CHAIN.slice(0, start)])
  })

  test('switch OFF parks the saved order and restores the legacy policy ordering', () => {
    const order = __testB2ProviderOrderForTests({
      policy: 'quality_first',
      manualOrder: 'TOPTOOLS,OPENROUTER,GEMINI',
      manualOrderEnabled: false,
    })
    expect(order.slice(0, 5)).toEqual(['ANTHROPIC', 'OPENAI', 'GEMINI', 'UNOROUTER', 'OPENROUTER'])
  })

  test('switch OFF restores paid-first academic jumps; switch ON keeps his order on top', () => {
    const base = {
      policy: 'balanced' as const,
      taskLevel: 'ACADEMIC_CRITICAL' as const,
      allowlist: 'GROQ:gpt-oss-120b,ALBORIHI:claude-sonnet-5',
      providerTiers: 'ALBORIHI:PAID,GROQ:FREE',
      paidFirst: true,
      manualOrder: 'GROQ,ALBORIHI',
    }
    // ON (default): the allowlist pair walks in HIS order — GROQ first even
    // though ALBORIHI is the PAID one.
    expect(__testB2ProviderOrderForTests({ ...base })[0]).toBe('GROQ')
    __resetTextAiStateForTests()
    // OFF: the legacy paid-first jump is back — ALBORIHI leads.
    expect(__testB2ProviderOrderForTests({ ...base, manualOrderEnabled: false })[0]).toBe('ALBORIHI')
  })

  test('admin manual order can put Gemini first or reserve it after APINEX', () => {
    const geminiFirst = __testB2ProviderOrderForTests({ manualOrder: 'GEMINI,APINEX', policy: 'primary_first' })
    expect(geminiFirst.slice(0, 2)).toEqual(['GEMINI', 'APINEX'])
    const apinexFirst = __testB2ProviderOrderForTests({ manualOrder: 'APINEX,GEMINI', policy: 'primary_first' })
    expect(apinexFirst.slice(0, 2)).toEqual(['APINEX', 'GEMINI'])
  })

  test('no saved manual order keeps the legacy coded behavior bit-for-bit', () => {
    expect(__testB2ProviderOrderForTests({ policy: 'primary_first' })).toEqual(__testPrimaryProviderOrder())
    expect(__testB2ProviderOrderForTests({ policy: 'primary_first', manualOrder: '' })).toEqual(__testPrimaryProviderOrder())
  })
})

describe('administrator-registered OpenAI-compatible providers', () => {
  afterEach(() => {
    textAi.__setTextAiSettingStoreForTests(null)
    __resetTextAiStateForTests()
  })

  test('optional knowledge repair worker accepts only enabled dynamic providers without changing built-ins', () => {
    const worker = readFileSync('src/lib/book-knowledge-v2-scheduler.ts', 'utf8')
    expect(worker).toContain('CUSTOM_AI_PROVIDERS_SETTING,')
    expect(worker).toContain('parseCustomTextAiProviders(config[CUSTOM_AI_PROVIDERS_SETTING])')
    expect(worker).toContain('.filter((entry) => entry.enabled)')
    expect(worker).toContain('REPAIR_SUPPORTED_PROVIDERS.has(repairProvider)')
    expect(worker).toContain('customRepairProviders.some((entry) => entry.id === repairProvider)')
    expect(worker).toContain("return { status: 'INVALID_REPAIR_MODEL_CONFIGURATION' }")
    // Owner-ordered contract (PR #212): the chosen model goes first via
    // preferredModels, then eligible router fallbacks — restrictToModels
    // would forbid the fallback the owner ordered.
    expect(worker).toContain('preferredModels: chosenModel')
    expect(worker).not.toContain('restrictToModels: chosenModel')
  })

  test('registry is isolated, validated and cannot overwrite built-in providers', () => {
    const id = 'CUSTOM_EXTRAA'
    const registry = JSON.stringify([
      { id, name: 'My Gateway', baseUrl: 'https://api.real-gateway.ai/v1', enabled: true, selectedModel: 'sample-model:free' },
      { id, name: 'Duplicate', baseUrl: 'https://api.real-gateway.ai/v1', enabled: true },
      { id: 'GEMINI', name: 'Built-in collision', baseUrl: 'https://api.real-gateway.ai/v1', enabled: true },
      { id: 'CUSTOM_LOCAL', name: 'Unsafe', baseUrl: 'http://127.0.0.1/v1', enabled: true },
    ])
    expect(textAi.parseCustomTextAiProviders(registry)).toEqual([{
      id, name: 'My Gateway', baseUrl: 'https://api.real-gateway.ai/v1', enabled: true, selectedModel: 'sample-model:free', allowPaid: false,
    }])
    expect(textAi.customTextAiKeySetting(id)).toBe('AI_CUSTOM_KEY_CUSTOM_EXTRAA')
    expect(textAi.isCustomTextAiProviderId('OPENAI')).toBe(false)
    expect(textAi.isCustomTextAiProviderId(id)).toBe(true)
  })

  test('custom URL validator blocks internal targets, HTTP and token-in-URL forms', () => {
    expect(textAi.normalizeCustomTextAiUrl('https://api.real-gateway.ai/v1/models')).toBe('https://api.real-gateway.ai/v1')
    for (const bad of [
      'http://api.real-gateway.ai/v1',
      'https://localhost/v1',
      'https://169.254.169.254/latest/meta-data',
      'https://user:password@api.real-gateway.ai/v1',
      'https://api.real-gateway.ai/v1?token=secret',
      'https://api.real-gateway.ai:8080/v1',
    ]) {
      expect(() => textAi.normalizeCustomTextAiUrl(bad)).toThrow()
    }
  })

  test('custom provider socket DNS allows public addresses but rejects rebinding and private aliases', () => {
    const check = textAi.__testCustomProviderPublicDnsForTests
    expect(check([{ address: '8.8.8.8' }])).toBe(true)
    expect(check([{ address: '2606:4700:4700::1111' }])).toBe(true)
    expect(check([])).toBe(false)
    for (const blocked of [
      '127.0.0.1', '10.1.2.3', '169.254.169.254', '172.16.0.1',
      '192.168.1.10', '100.64.0.1', '192.0.0.8',
      '::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254',
      'fc00::1', 'fe80::1', '2002:c0a8:101::', '2001:db8::1',
    ]) {
      expect(check([{ address: blocked }])).toBe(false)
      // A single private DNS answer invalidates the entire A/AAAA set.
      expect(check([{ address: '8.8.8.8' }, { address: blocked }])).toBe(false)
    }
  })

  test('only dynamically added providers use socket-pinned HTTPS, not a second unchecked fetch', () => {
    const source = readFileSync(new URL('../../src/lib/text-ai.ts', import.meta.url), 'utf8')
    const start = source.indexOf('async function fetchCustomTextAiWithPinnedDns(')
    const end = source.indexOf('export async function __testFetchWithTimeout(', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const guarded = source.slice(start, end)
    expect(guarded).toContain('httpsRequest(url, {')
    expect(guarded).toContain('agent: false')
    expect(guarded).toContain('lookup: (hostname, options, callback) => {')
    expect(guarded).toContain('lookup(hostname, { all: true })')
    expect(guarded).toContain('__testCustomProviderPublicDnsForTests(addresses)')
    expect(guarded).toContain("typeof options === 'object' && options.all")
    expect(guarded).toContain('(null, [pinned])')
    expect(guarded).toContain('callback(null, pinned.address, pinned.family)')
    expect(guarded).toContain('CUSTOM_PROVIDER_REDIRECT_DENIED')
    expect(guarded).toContain('servername: new URL(url).hostname')
    expect(guarded).toContain('clearTimeout(timeout)')
    expect(source).toContain('if (isCustomTextAiProviderId(provider)) return fetchCustomTextAiWithPinnedDns(provider, url, init, timeoutMs, deadlineMs)')
    expect(source).toContain('return await fetch(url, { ...init, signal })')
  })

  test('free model recognition requires declared zero input AND output pricing', () => {
    const free = textAi.__testCustomProviderFreeMetadataForTests
    expect(free({ pricing: { prompt: '0', completion: '0' } }, 'open-free-model')).toBe(true)
    expect(free({ is_free: true }, 'some-model')).toBe(true)
    expect(free({}, 'some-model:free')).toBe(true)
    expect(free({ pricing: { prompt: '0.00001', completion: '0' } }, 'paid-model')).toBe(false)
    expect(free({ pricing: { prompt: '0' } }, 'unverified-model')).toBe(false)
    // A misleading free suffix or provider flag MUST NOT override paid pricing.
    expect(free({ pricing: { prompt: '0.01', completion: '0.02' } }, 'example:free')).toBe(false)
    expect(free({ is_free: true, pricing: { prompt: '0.01', completion: '0' } }, 'example-free')).toBe(false)
    expect(free({ free: true, pricing: { prompt: '0' } }, 'example:free')).toBe(false)
    expect(free({ pricing: { prompt: 'free', completion: '0' } }, 'example:free')).toBe(false)
    expect(free({ pricing: { prompt: '0', completion: 'unknown' } }, 'example:free')).toBe(false)
    expect(free({ pricing: { prompt: 0, completion: 0 } }, 'zero-cost-model')).toBe(true)
    expect(free({ pricing: { prompt: '0e-6', completion: '0.000' } }, 'zero-cost-model')).toBe(true)
    expect(free({}, 'unknown-model')).toBe(false)
  })

  test('admin test-connection redacts an exact custom API key before logging or returning errors', () => {
    const key = 'gateway_verySensitiveCustomToken_987654321'
    const raw = `HTTP 401 Authorization Bearer ${key}; echoed again: ${key}`
    const safe = textAi.__testRedactCustomTextAiErrorForTests('CUSTOM_TEST1234', key, raw)
    expect(safe).toBe('HTTP 401 Authorization Bearer [redacted]; echoed again: [redacted]')
    expect(safe).not.toContain(key)
    // Provider-controlled request IDs are diagnostics too, not trusted data.
    expect(textAi.__testRedactCustomTextAiErrorForTests('CUSTOM_TEST1234', key, key)).toBe('[redacted]')
    // Treat the key as a literal string, including punctuation that would
    // have special meaning in a regular expression.
    const punctuatedKey = 'gateway.a+b$secret?test*'
    expect(textAi.__testRedactCustomTextAiErrorForTests(
      'CUSTOM_TEST1234', punctuatedKey, `invalid ${punctuatedKey} ${punctuatedKey}`,
    )).toBe('invalid [redacted] [redacted]')
    // Built-in providers retain their existing diagnostic behaviour.
    expect(textAi.__testRedactCustomTextAiErrorForTests('GEMINI', key, raw)).toBe(raw)

    const source = readFileSync(new URL('../../src/lib/text-ai.ts', import.meta.url), 'utf8')
    const connection = source.slice(source.indexOf('export async function textAiTestConnection()'))
    expect(connection).toContain('const msg = __testRedactCustomTextAiErrorForTests(provider, key, String(e?.message || e)).slice(0, 260)')
    expect(connection).toContain('__testRedactCustomTextAiErrorForTests(provider, key, rawRequestId)')
    expect(connection.indexOf('const msg = __testRedactCustomTextAiErrorForTests')).toBeLessThan(
      connection.indexOf('lastResult = { provider, model, ok: false'),
    )
    expect(connection).toContain('recordAttempt({ provider, model, keyIndex, ok: false, ms, status, error: msg')
    expect(connection).toContain('errors.push(`${provider}/${model}/key#${keyIndex}: ${msg}`)')
    const routed = source.slice(source.indexOf('const rawError = String(e?.message || e)'), source.indexOf('export async function textAiTestConnection()'))
    expect(routed).toContain('__testRedactCustomTextAiErrorForTests(provider, currentKey, rawRequestId)')
  })

  test('AUTO detects enabled custom provider keys without rewriting the legacy order', async () => {
    const id = 'CUSTOM_EXTRAA'
    const rows: Record<string, string> = {
      AI_TEXT_PROVIDER: 'AUTO',
      AI_CUSTOM_PROVIDERS: JSON.stringify([{ id, name: 'Gateway', baseUrl: 'https://api.real-gateway.ai/v1', enabled: true, selectedModel: 'sample:free' }]),
      [textAi.customTextAiKeySetting(id)]: 'test-custom-secret',
    }
    textAi.__setTextAiSettingStoreForTests({
      read: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, rows[key] || ''])),
      write: async () => {},
      delete: async () => {},
    })
    const enabled = await textAi.textAiDiagnostics()
    expect(enabled.keyCounts[id]).toBe(1)
    expect(enabled.activeProvider).toBe(id)
    expect(enabled.selectedProvider).toBe('AUTO')
    rows.AI_CUSTOM_PROVIDERS = JSON.stringify([{ id, name: 'Gateway', baseUrl: 'https://api.real-gateway.ai/v1', enabled: false, selectedModel: 'sample:free' }])
    const disabled = await textAi.textAiDiagnostics()
    expect(disabled.activeProvider).toBeNull()
  })

  test('deleting a registered provider removes only its model lists and resets its selections', () => {
    const id = 'CUSTOM_EXTRAA'
    const saved = {
      AI_TEXT_PROVIDER: id,
      AI_KNOWLEDGE_REPAIR_PROVIDER: id,
      AI_KNOWLEDGE_REPAIR_MODEL: 'special-free-model',
      AI_PROVIDER_FALLBACK_ORDER: `GEMINI,${id},OPENROUTER`,
      AI_ACADEMIC_ALLOWLIST: `GEMINI:gemini-3.8-flash,${id}:special-free-model,OPENAI:gpt-5`,
      AI_VERIFIER_PREFERRED: `${id}:special-free-model,GEMINI:gemini-3.8-flash`,
      AI_PROVIDER_TIERS: `GEMINI:FREE,${id}:FREE,OPENAI:PAID`,
    }
    const removed = textAi.settingsAfterCustomTextAiProviderDeletion(id, saved)
    expect(removed).toEqual({
      AI_TEXT_PROVIDER: 'AUTO',
      AI_KNOWLEDGE_REPAIR_PROVIDER: 'AUTO',
      AI_KNOWLEDGE_REPAIR_MODEL: '',
      AI_PROVIDER_FALLBACK_ORDER: 'GEMINI,OPENROUTER',
      AI_ACADEMIC_ALLOWLIST: 'GEMINI:gemini-3.8-flash,OPENAI:gpt-5',
      AI_VERIFIER_PREFERRED: 'GEMINI:gemini-3.8-flash',
      AI_PROVIDER_TIERS: 'GEMINI:FREE,OPENAI:PAID',
    })
    expect(saved.AI_TEXT_PROVIDER).toBe(id)
    const unrelated = textAi.settingsAfterCustomTextAiProviderDeletion(id, {
      AI_TEXT_PROVIDER: 'GEMINI',
      AI_PROVIDER_FALLBACK_ORDER: 'GEMINI,OPENROUTER',
      AI_KNOWLEDGE_REPAIR_PROVIDER: 'OPENAI',
      AI_KNOWLEDGE_REPAIR_MODEL: 'gpt-5',
      AI_PROVIDER_TIERS: 'GEMINI:FREE,OPENAI:PAID',
    })
    expect(unrelated).toEqual({
      AI_TEXT_PROVIDER: 'GEMINI',
      AI_PROVIDER_FALLBACK_ORDER: 'GEMINI,OPENROUTER',
      AI_KNOWLEDGE_REPAIR_PROVIDER: 'OPENAI',
      AI_KNOWLEDGE_REPAIR_MODEL: 'gpt-5',
      AI_PROVIDER_TIERS: 'GEMINI:FREE,OPENAI:PAID',
    })
    expect(() => textAi.settingsAfterCustomTextAiProviderDeletion('GEMINI', saved)).toThrow('INVALID_CUSTOM_PROVIDER_ID')
  })

  test('all registry mutations use serializable retries instead of reading stale lists', () => {
    const source = readFileSync(new URL('../../src/app/api/admin/system/route.ts', import.meta.url), 'utf8')
    expect(source).toContain('async function mutateCustomTextAiProviders<T>')
    expect(source).toContain('Prisma.TransactionIsolationLevel.Serializable')
    expect(source).toContain("['P2034', 'P2002'].includes(String(error?.code || ''))")
    expect(source).toContain('attempt < 4')
    for (const action of [
      'save-custom-ai-provider', 'toggle-custom-ai-provider',
      'select-custom-ai-model', 'delete-custom-ai-provider',
    ]) {
      const start = source.indexOf(`if (action === '${action}')`)
      expect(start).toBeGreaterThan(-1)
      const end = source.indexOf("    if (action === '", start + 1)
      const body = source.slice(start, end < 0 ? undefined : end)
      expect(body).toContain('await mutateCustomTextAiProviders(async (tx) => {')
      expect(body).toContain('await tx.setting.findUnique({ where: { key: CUSTOM_AI_PROVIDERS_SETTING } })')
    }
  })

  test('custom vision routing probes known model families as PNG, but never infers PDF or overrides text-only metadata', () => {
    const supports = textAi.__testVisionSupportForTests
    const custom = { provider: 'CUSTOM_EXTRAA', model: 'gpt-4o-vision' }
    expect(supports({ ...custom, vision: true, modalities: ['text', 'image'] })).toBe(true)
    expect(supports({ ...custom, vision: true, modalities: [] })).toBe(true)
    expect(supports({ provider: 'CUSTOM_EXTRAA', model: 'free/gemini-3.8-flash', vision: false, modalities: [] })).toBe(true)
    expect(supports({ provider: 'CUSTOM_EXTRAA', model: 'gemini-3-8-flash' })).toBe(true)
    expect(supports({ provider: 'CUSTOM_EXTRAA', model: 'free/claude-opus-4.6' })).toBe(true)
    expect(supports({ provider: 'CUSTOM_EXTRAA', model: 'free/deepseek-v4.1-flash' })).toBe(false)
    expect(supports({ ...custom, vision: false, modalities: ['text'] })).toBe(false)
    expect(supports({ ...custom, vision: false, modalities: [], pdf: true })).toBe(false)
    expect(supports({ ...custom, vision: true, modalities: ['text', 'image'], pdf: true })).toBe(false)
    expect(supports({ ...custom, vision: true, modalities: ['text', 'image', 'document'], pdf: true })).toBe(true)
    // Existing provider handling remains unchanged.
    expect(supports({ provider: 'OPENAI', model: 'gpt-4o', vision: true, modalities: ['text', 'image'] })).toBe(true)
  })

  test('deleted custom provider stats stay stored but disappear from live health diagnostics', async () => {
    const existing = 'CUSTOM_EXISTING'
    const deleted = 'CUSTOM_DELETED'
    const store: Record<string, string> = {
      AI_CUSTOM_PROVIDERS: JSON.stringify([{ id: existing, name: 'Active', baseUrl: 'https://api.gateway.test-provider.ai/v1', enabled: true }]),
      [`AI_MODEL_STATS:${existing}:free-model`]: '{"success":1,"fail":{},"avgMs":20}',
      [`AI_MODEL_STATS:${deleted}:old-model`]: '{"success":1,"fail":{},"avgMs":10}',
      'AI_MODEL_STATS:GEMINI:gemini-test': '{"success":1,"fail":{},"avgMs":5}',
    }
    textAi.__setTextAiSettingStoreForTests({
      read: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, store[key] || ''])),
      write: async () => {},
      delete: async (key: string) => { delete store[key] },
      scan: async (prefix: string) => Object.fromEntries(Object.entries(store).filter(([key]) => key.startsWith(prefix))),
    })
    const health = await textAi.textAiModelHealthSnapshot()
    expect(health.some((row) => row.provider === existing)).toBe(true)
    expect(health.some((row) => row.provider === deleted)).toBe(false)
    expect(health.some((row) => row.provider === 'GEMINI')).toBe(true)
    textAi.forgetCustomTextAiProviderRuntimeState(deleted)
    expect(store[`AI_MODEL_STATS:${deleted}:old-model`]).toBeTruthy()
  })

  test('deletion is admin-gated, audited and atomic; existing providers have no delete button', () => {
    const code = readFileSync(new URL('../../src/app/api/admin/system/route.ts', import.meta.url), 'utf8')
    const ui = readFileSync(new URL('../../src/components/aact/AdminSystemTab.tsx', import.meta.url), 'utf8')
    expect(code).toContain("if (action === 'delete-custom-ai-provider')")
    expect(code).toContain('const admin = await requireAdmin()')
    expect(code).toContain('if (!isCustomTextAiProviderId(id))')
    expect(code).toContain('const cleanedSettings = await mutateCustomTextAiProviders(async (tx) => {')
    expect(code).toContain('await tx.setting.deleteMany({ where: { key: customTextAiKeySetting(id) } })')
    expect(code).toContain('settingsAfterCustomTextAiProviderDeletion(id, before)')
    expect(code).toContain('AI_CUSTOM_PROVIDER_DELETED')
    expect(code).toContain('Prisma.TransactionIsolationLevel.Serializable')
    expect(ui).toContain('setCustomDeleteTarget(entry)')
    expect(ui).toContain('تأكيد حذف المزوّد')
    expect(ui).toContain('action: \'delete-custom-ai-provider\'')
    expect(ui).toContain('setTextModelCatalog((prev) => {')
    expect(ui).toContain('setForm((prev) => ({ ...prev, ...result.clearedSettings }))')
  })

  test('admin API uses encrypted storage and exposes only metadata; UI includes manual ordering', () => {
    const apiRoute = readFileSync(new URL('../../src/app/api/admin/system/route.ts', import.meta.url), 'utf8')
    const ui = readFileSync(new URL('../../src/components/aact/AdminSystemTab.tsx', import.meta.url), 'utf8')
    expect(apiRoute).toContain("if (action === 'save-custom-ai-provider')")
    expect(apiRoute).toContain('await assertPublicCustomTextAiUrl(')
    expect(apiRoute).toContain('const value = encryptSecret(key)')
    expect(apiRoute).toContain('customProviders: await adminCustomTextAiProviders()')
    expect(apiRoute).toContain("if (action === 'refresh-custom-ai-models')")
    expect(apiRoute).toContain("if (action === 'select-custom-ai-model')")
    expect(ui).toContain('allTextProviderChoices')
    expect(ui).toContain('...(data.customProviders || []).map((entry) => entry.id)')
    expect(ui).toContain('إضافة مزوّد ذكاء اصطناعي جديد')
    expect(ui).toContain('تحديث النماذج المجانية')
  })

  test('connection test stops at the first account-scope 429 instead of burning the minute quota', () => {
    // Haris's production screenshot 2026-12-18: APINEX account cap hit on the
    // first model, then repeated identically for the next three models.
    const apinex = 'Rate limit exceeded. Max 5 requests per minute for this account. Retry in 22s. Upgrade to 30-200 RPM: https://apinex.bond/subscriptions'
    const stop = textAi.accountRateLimitStopMessage({ provider: 'CUSTOM_F5A79D3C013C', model: 'free/glm-5.3', message: apinex, status: 429 })
    expect(stop).toContain('حد الطلبات على مستوى الحساب')
    expect(stop).toContain('5 طلبات بالدقيقة')
    expect(stop).toContain('انتظر 22 ثانية')
    expect(stop).toContain('لم تُجرَّب باقي النماذج')
    // Same verdict when the provider error carries no numeric status.
    expect(textAi.accountRateLimitStopMessage({ provider: 'CUSTOM_F5A79D3C013C', model: 'free/glm-5.3', message: apinex })).toContain('انتظر 22 ثانية')
    // Model-scope failures keep the locked behaviour: try the next model.
    expect(textAi.accountRateLimitStopMessage({ provider: 'CUSTOM_X', model: 'free/glm-5.3', message: 'This model is currently available only with a subscription', status: 402 })).toBeNull()
    expect(textAi.accountRateLimitStopMessage({ provider: 'CUSTOM_X', model: 'free/glm-5.3', message: 'Service unavailable: model overloaded', status: 503 })).toBeNull()
    expect(textAi.accountRateLimitStopMessage({ provider: 'CUSTOM_X', model: 'free/glm-5.3', message: 'Gateway timeout', status: 504 })).toBeNull()
    expect(textAi.accountRateLimitStopMessage({ provider: 'OPENROUTER', model: 'qwen-sea-lion-v4-32b-it:free', message: 'api_key account rate limit: 1 request every 1 min per account on qwen-sea-lion-v4-32b-it:free', status: 429 })).toBeNull()
    // The stop breaks only the model/key loops of the capped provider; the
    // provider loop continues, because other providers have separate quotas
    // (fallback_only with a selected provider is the single-provider case).
    // The wait message stays first in the final result if everything fails.
    const source = readFileSync(new URL('../../src/lib/text-ai.ts', import.meta.url), 'utf8')
    const connection = source.slice(source.indexOf('export async function textAiTestConnection()'))
    expect(connection).toContain('const stopMessage = accountRateLimitStopMessage({ provider, model, message: msg, status })')
    expect(connection).toContain('modelLoop: for (const model of providerModels)')
    expect(connection).toContain('break modelLoop')
    expect(connection).not.toContain('error: accountStop')
    expect(connection).toContain('[accountStop?.message, ...otherErrors].filter(Boolean).join')
    expect(connection.indexOf('accountRateLimitStopMessage')).toBeLessThan(connection.indexOf('isNvidiaHardModelFailure(e, msg, status)'))
  })
})
