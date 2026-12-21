import { expect, test } from 'bun:test'

// Haris 2026-12-21: provider keys (non-Gemini and Gemini) are saved in the
// Preview platform settings themselves. Campus phrasing must reach those
// saved providers in his manual order without a stored auto ranking row,
// an env key, or a forced provider — and never a paid/unknown catalog.
test('campus phrasing uses saved-settings providers in manual order without a stored ranking', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const db = {
      aiUsageLog: { create: async () => ({}) },
      user: { findUnique: async () => null },
      keyRateWindow: { upsert: async () => ({}), findUnique: async () => ({ count: 1 }) },
      setting: { findMany: async () => [], findUnique: async () => null, upsert: async () => ({}) },
    }
    mock.module('@/lib/db', () => ({ db }))
    process.env.AACT_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64')
    delete process.env.GEMINI_API_KEY
    delete process.env.APINEX_API_KEY
    const { encryptSecret } = await import('./src/lib/secret-crypto')
    const { textAiComplete, __setTextAiSettingStoreForTests, __resetTextAiStateForTests } = await import('./src/lib/text-ai')
    let seen = []
    globalThis.fetch = async (input, init) => {
      seen.push(String(input))
      assert.ok(!JSON.stringify(init).includes('PRIVATE_FACT'))
      assert.match(String(input), /apinex\\.bond\\/v1\\/chat\\/completions$/)
      assert.equal(init.headers.Authorization, 'Bearer qa-saved-apinex-key')
      assert.match(JSON.parse(init.body).model, /^free\\//)
      return Response.json({ choices: [{ message: { content: 'صياغة من مزود محفوظ' } }] })
    }
    const opts = {
      system: 'نظام', history: [{ role: 'user', text: 'سؤال {{F1}}' }], purpose: 'CHAT',
      confirmedFreeOnly: true, storedFreeRankingOnly: true, deadlineMs: Date.now() + 10000,
    }
    function setup(extra) {
      seen = []
      __resetTextAiStateForTests()
      const values = new Map(Object.entries({
        AI_TEXT_PROVIDER: 'AUTO',
        AI_PROVIDER_FALLBACK_ORDER: 'APINEX,GEMINI',
        // Saved exactly as the admin panel saves them: strict providers
        // encrypted, Gemini legacy plaintext row. No env keys, no ranking.
        APINEX_API_KEY: encryptSecret('qa-saved-apinex-key'),
        GEMINI_API_KEY: 'qa-saved-gemini-key',
        ...extra,
      }))
      __setTextAiSettingStoreForTests({
        async read(keys) { return Object.fromEntries(keys.map(key => [key, values.get(key) || ''])) },
        async write(key, value) { values.set(key, value) },
        async delete(key) { values.delete(key) },
        async scan() { return {} },
      })
    }
    for (const auto of ['1', '0']) {
      setup({ AI_AUTO_MODE_ENABLED: auto })
      assert.equal(await textAiComplete(opts), 'صياغة من مزود محفوظ')
      assert.equal(seen.length, 1)
    }
    // Paid tier on the saved provider: never called, honest failure.
    setup({ AI_AUTO_MODE_ENABLED: '0', AI_PROVIDER_TIERS: 'APINEX:PAID,GEMINI:PAID' })
    await assert.rejects(textAiComplete(opts), /NO_STORED_FREE_CANDIDATE/)
    assert.deepEqual(seen, [])
    // Unknown catalog only (saved OpenAI key, no FREE tier): never called.
    setup({
      AI_AUTO_MODE_ENABLED: '0', AI_PROVIDER_FALLBACK_ORDER: 'OPENAI',
      APINEX_API_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: 'qa-saved-openai-key',
    })
    await assert.rejects(textAiComplete(opts), /NO_STORED_FREE_CANDIDATE/)
    assert.deepEqual(seen, [])
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
