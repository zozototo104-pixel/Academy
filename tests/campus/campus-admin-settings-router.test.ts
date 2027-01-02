import { expect, test } from 'bun:test'

// Haris 2026-12-21 15:21: «انا ضفت المزودين وما بدي تحط اعدادات ثابتة
// بالكود لاستخدامهم بدي استخدامهم يكون وفق اعداداتي اللي باحطها بلوحة
// الادارة» + «لو حطيت تلقائي بالاعدادات يمشي وفق السيناريو التلقائي واذا
// حطيت يدوي واخترت مزود وكيف يبدا وحسب الترتيب يختار متل ما انا حاطط
// بالاعدادات» + «بديش تصنع شغله اصلا موجوده».
// Campus phrasing must ride the EXISTING auto/manual mechanism exactly as
// the other AI functions do — no campus-only free/ranking bypass, no coded
// provider/model/order imposed over the admin panel.

test('campus composer imposes no provider settings of its own', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent', () => ({ buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'نظام' }))
    let seenOpts = null
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async opts => {
      seenOpts = opts
      const tokens = [...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m => m[0])
      return 'بحسب سجلك ' + tokens.join('، ') + '.'
    } }))
    const { composeCampusReply } = await import('./src/lib/campus-agent')
    const out = await composeCampusReply(
      { desk: 'reception', question: 'شو وضع المقر اليوم' },
      { desk: 'reception', intent: 'staff', actions: [], answer: 'لا مشاكل مفتوحة ظاهرة في السجل' },
    )
    assert.equal(out.source, 'ai')
    // The panel decides auto/manual, providers, order, models, free/paid.
    assert.equal(seenOpts.confirmedFreeOnly, undefined)
    assert.equal(seenOpts.storedFreeRankingOnly, undefined)
    assert.equal(seenOpts.preferredProviders, undefined)
    assert.equal(seenOpts.preferredModels, undefined)
    assert.equal(seenOpts.restrictToModels, undefined)
    assert.equal(seenOpts.excludeProviders, undefined)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('manual panel settings start at the chosen provider and follow his order; auto panel settings follow the auto scenario', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { readyFixture } from './tests/ai/auto-ready-fixture'
    const db = {
      aiUsageLog: { create: async () => ({}) },
      user: { findUnique: async () => null },
      keyRateWindow: { upsert: async () => ({}), findUnique: async () => ({ count: 1 }) },
      setting: { findMany: async () => [], findUnique: async () => null, upsert: async () => ({}) },
    }
    mock.module('@/lib/db', () => ({ db }))
    process.env.AACT_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64')
    for (const k of ['GEMINI_API_KEY','APINEX_API_KEY','OPENROUTER_API_KEY']) delete process.env[k]
    const { encryptSecret } = await import('./src/lib/secret-crypto')
    const { textAiComplete, __setTextAiSettingStoreForTests, __resetTextAiStateForTests } = await import('./src/lib/text-ai')
    let calls = []
    let failHosts = new Set()
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (/\\/models(\\?|$)/.test(url)) return Response.json({ data: [] })
      const host = new URL(url).hostname
      const body = init?.body ? JSON.parse(init.body) : {}
      calls.push({ host, model: body.model || url })
      assert.ok(!JSON.stringify(init).includes('PRIVATE_FACT'))
      if (failHosts.has(host)) return Response.json({ error: { message: 'boom' } }, { status: 500 })
      if (host.includes('googleapis')) return Response.json({ candidates: [{ content: { parts: [{ text: 'صياغة ذكاء' }] } }] })
      return Response.json({ choices: [{ message: { content: 'صياغة ذكاء' } }] })
    }
    const opts = {
      system: 'نظام', history: [{ role: 'user', text: 'سؤال {{F1}}' }], purpose: 'CHAT',
      deadlineMs: Date.now() + 20000,
    }
    function setup(extra) {
      calls = []
      __resetTextAiStateForTests()
      const values = new Map(Object.entries({
        // Saved exactly as the admin panel saves them.
        OPENROUTER_API_KEY: encryptSecret('qa-openrouter-key'),
        APINEX_API_KEY: encryptSecret('qa-apinex-key'),
        GEMINI_API_KEY: 'qa-gemini-key',
        OPENROUTER_TEXT_MODEL: 'panel/openrouter-model',
        APINEX_TEXT_MODEL: 'panel/apinex-model',
        GEMINI_TEXT_MODEL: 'panel-gemini-model',
        ...extra,
      }))
      __setTextAiSettingStoreForTests({
        async read(keys) { return Object.fromEntries(keys.map(key => [key, values.get(key) || ''])) },
        async write(key, value) { values.set(key, value) },
        async delete(key) { values.delete(key) },
        async scan() { return {} },
      })
    }
    // MANUAL: Haris chose OpenRouter to start (not the coded first provider)
    // and ordered OpenRouter -> APINEX -> Gemini. OpenRouter fails, so the
    // next provider tried is APINEX with his panel model; Gemini untouched.
    failHosts = new Set(['openrouter.ai'])
    setup({
      AI_AUTO_MODE_ENABLED: '0',
      AI_TEXT_PROVIDER: 'OPENROUTER',
      AI_PROVIDER_FALLBACK_ORDER: 'OPENROUTER,APINEX,GEMINI',
    })
    assert.equal(await textAiComplete(opts), 'صياغة ذكاء')
    assert.equal(calls[0].host, 'openrouter.ai')
    assert.equal(calls[0].model, 'panel/openrouter-model')
    const apinexCall = calls.find(c => c.host.includes('apinex'))
    assert.ok(apinexCall, 'APINEX (next in his order) must be tried')
    assert.equal(apinexCall.model, 'panel/apinex-model')
    assert.ok(!calls.some(c => c.host.includes('googleapis')), 'Gemini must not jump the order')
    // Changing his saved order changes the start: Gemini first now.
    failHosts = new Set()
    setup({
      AI_AUTO_MODE_ENABLED: '0',
      AI_TEXT_PROVIDER: 'GEMINI',
      AI_PROVIDER_FALLBACK_ORDER: 'GEMINI,APINEX,OPENROUTER',
    })
    assert.equal(await textAiComplete(opts), 'صياغة ذكاء')
    assert.ok(calls[0].host.includes('googleapis'))
    assert.match(String(calls[0].model), /panel-gemini-model/)
    // Provider removed from the panel (key cleared): never used, even
    // though the code knows it and his order still names it.
    setup({
      AI_AUTO_MODE_ENABLED: '0',
      AI_TEXT_PROVIDER: 'APINEX',
      AI_PROVIDER_FALLBACK_ORDER: 'APINEX,GEMINI',
      APINEX_API_KEY: '',
    })
    assert.equal(await textAiComplete(opts), 'صياغة ذكاء')
    assert.ok(!calls.some(c => c.host.includes('apinex')))
    assert.ok(calls[0].host.includes('googleapis'))
    // AUTO: panel auto scenario wins over the manual selection/order.
    setup({
      AI_AUTO_MODE_ENABLED: '1',
      AI_TEXT_PROVIDER: 'GEMINI',
      AI_PROVIDER_FALLBACK_ORDER: 'GEMINI,APINEX',
      'AI_AUTO_READINESS:APINEX:panel/auto-model': readyFixture('qa-apinex-key'),
      'AI_AUTO_RANKING:CHAT': JSON.stringify([{ provider: 'APINEX', model: 'panel/auto-model', costTier: 'free', costEvidence: 'zero_price' }]),
    })
    assert.equal(await textAiComplete(opts), 'صياغة ذكاء')
    assert.ok(calls[0].host.includes('apinex'))
    assert.equal(calls[0].model, 'panel/auto-model')
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
