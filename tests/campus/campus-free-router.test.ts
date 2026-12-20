import { expect, test } from 'bun:test'

test('campus free routing never discovers or calls a paid-only or unknown catalog', () => {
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
    const { textAiComplete, __setTextAiSettingStoreForTests, __resetTextAiStateForTests } = await import('./src/lib/text-ai')
    process.env.UNOROUTER_API_KEY = 'qa-mocked-key'
    process.env.AI_TEXT_PROVIDER = 'UNOROUTER'
    process.env.AI_ROUTER_POLICY = 'fallback_only'
    let seen = []
    globalThis.fetch = async (input, init) => {
      seen.push(String(input))
      assert.match(String(input), /chat\\/completions$/)
      assert.equal(JSON.parse(init.body).model, 'first-model:free')
      return Response.json({ choices: [{ message: { content: 'free response' } }] })
    }
    const opts = {
      system: 'public example', history: [{ role: 'user', text: 'example' }], purpose: 'CHAT',
      confirmedFreeOnly: true, storedFreeRankingOnly: true, deadlineMs: Date.now() + 10000,
    }
    function setup(auto, candidates) {
      seen = []
      __resetTextAiStateForTests()
      const values = new Map([
        ['AI_AUTO_MODE_ENABLED', auto ? '1' : '0'],
        ['AI_AUTO_RANKING:CHAT', JSON.stringify({ candidates })],
      ])
      __setTextAiSettingStoreForTests({
        async read(keys) { return Object.fromEntries(keys.map(key => [key, values.get(key) || ''])) },
        async write(key, value) { values.set(key, value) },
        async delete(key) { values.delete(key) },
        async scan() { return {} },
      })
    }
    const paid = { provider: 'UNOROUTER', model: 'paid-example', costTier: 'paid' }
    const unknown = { provider: 'UNOROUTER', model: 'other:free' }
    const free = { provider: 'UNOROUTER', model: 'first-model:free', costTier: 'free', availability: 'worked' }
    for (const auto of [true, false]) {
      for (const candidates of [[], [paid], [unknown]]) {
        setup(auto, candidates)
        await assert.rejects(textAiComplete(opts), /NO_STORED_FREE_CANDIDATE/)
        assert.deepEqual(seen, [])
      }
      setup(auto, [paid, free])
      assert.equal(await textAiComplete(opts), 'free response')
      assert.equal(seen.length, 1)
    }
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
