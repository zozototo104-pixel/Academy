/// <reference types="bun-types" />
import { verdict } from '../../src/lib/ai-auto-readiness'
import { describe, expect, test } from 'bun:test'

// Step 5 — self-scoring engine (pure): scoreModelForTask /
// rankModelsForTask / stickyOrderUnderAuto / splitOcrBudget /
// buildAutoRankingPayload / isAutoRankingStale. No database, no fetch.
const autoMode = await import('../../src/lib/ai-auto-mode')

type Stats = Parameters<typeof autoMode.scoreModelForTask>[0]['stats']

function stats(partial: Partial<NonNullable<Stats>> = {}): NonNullable<Stats> {
  return {
    success: 0, fail: {}, avgMs: 0,
    jsonOk: 0, jsonTotal: 0, evidenceOk: 0, evidenceTotal: 0,
    ...partial,
  }
}

function base(overrides: Partial<Parameters<typeof autoMode.scoreModelForTask>[0]> = {}) {
  return {
    provider: 'GROQ', model: 'llama-3.3-70b-versatile', purpose: 'CHAT',
    capability: { vision: true, ocr: true, extraction: true, audit: true, contextLength: 131072, costTier: 'free' as const },
    ...overrides,
  }
}

describe('scoreModelForTask — real output quality beats raw success', () => {
  test('a 90%-success model failing validation scores below a 70%-success model passing it', () => {
    const flashy = autoMode.scoreModelForTask(base({
      model: 'flashy', stats: stats({ success: 90, fail: { other: 10 }, validateOk: 4, validateTotal: 10 }),
    }))
    const solid = autoMode.scoreModelForTask(base({
      model: 'solid', stats: stats({ success: 70, fail: { other: 30 }, validateOk: 19, validateTotal: 20 }),
    }))
    expect(solid.score).toBeGreaterThan(flashy.score)
    expect(solid.components.quality).toBeGreaterThan(flashy.components.quality)
  })

  test('HTTP 200 with garbage output is a failure: OCR-gate failures demote the VISION score', () => {
    const clean = autoMode.scoreModelForTask(base({
      purpose: 'VISION', model: 'clean',
      stats: stats({ success: 9, fail: { ocr_gate_failed: 1 }, validateOk: 9, validateTotal: 10, ocrGateOk: 9, ocrGateTotal: 10 }),
    }))
    const garbage = autoMode.scoreModelForTask(base({
      purpose: 'VISION', model: 'garbage',
      stats: stats({ success: 9, fail: { ocr_gate_failed: 9 }, validateOk: 9, validateTotal: 10, ocrGateOk: 1, ocrGateTotal: 10 }),
    }))
    expect(clean.score).toBeGreaterThan(garbage.score)
    expect(garbage.components.quality).toBeLessThan(clean.components.quality)
  })

  test('recent success outweighs all-time: a model that just recovered outranks a stale good one', () => {
    const recovering = autoMode.scoreModelForTask(base({
      model: 'recovering',
      stats: stats({ success: 50, fail: { other: 50 }, recentSuccess: 9, recentFail: 1 }),
    }))
    const stale = autoMode.scoreModelForTask(base({
      model: 'stale',
      stats: stats({ success: 90, fail: { other: 10 }, recentSuccess: 1, recentFail: 9 }),
    }))
    expect(recovering.components.recentSuccess).toBeGreaterThan(stale.components.recentSuccess)
    expect(recovering.score).toBeGreaterThan(stale.score)
  })
})

describe('scoreModelForTask — hard filters', () => {
  test('capability hard filter: vision+ocr both false excludes from VISION', () => {
    const excluded = autoMode.scoreModelForTask(base({
      purpose: 'VISION', capability: { vision: false, ocr: false, contextLength: 100000 },
    }))
    expect(excluded.excludedReason).toBe('CAPABILITY_MISSING:vision/ocr')
    expect(excluded.score).toBe(0)
    const kept = autoMode.scoreModelForTask(base({
      purpose: 'VISION', capability: { vision: true, ocr: false, contextLength: 100000 },
    }))
    expect(kept.excludedReason).toBeUndefined()
  })

  test('capability hard filter: audit false excludes from REVIEW, extraction false from ANALYSIS', () => {
    expect(autoMode.scoreModelForTask(base({ purpose: 'REVIEW', capability: { audit: false } })).excludedReason).toBe('CAPABILITY_MISSING:audit')
    expect(autoMode.scoreModelForTask(base({ purpose: 'ANALYSIS', capability: { extraction: false } })).excludedReason).toBe('CAPABILITY_MISSING:extraction')
  })

  test('unknown capability is not proof of absence: no catalog row still qualifies', () => {
    const scored = autoMode.scoreModelForTask(base({ purpose: 'VISION', capability: null }))
    expect(scored.excludedReason).toBeUndefined()
  })

  test('quota-cooled model never ranks top', () => {
    const cooled = autoMode.scoreModelForTask(base({
      model: 'cooled', stats: stats({ success: 100, validateOk: 10, validateTotal: 10 }),
      quotaState: { cooldownUntilMs: Date.now() + 600_000, rate429Count: 12 },
    }))
    expect(cooled.excludedReason).toBe('QUOTA_COOLDOWN')
    const ranked = autoMode.rankModelsForTask([
      base({ model: 'cooled', stats: stats({ success: 100, validateOk: 10, validateTotal: 10 }), quotaState: { cooldownUntilMs: Date.now() + 600_000 } }),
      base({ model: 'plain', stats: stats({ success: 10, validateOk: 5, validateTotal: 10 }) }),
    ])
    expect(ranked[0].model).toBe('plain')
    expect(ranked[ranked.length - 1].model).toBe('cooled')
  })

  test('no-balance model is excluded, not merely demoted', () => {
    const scored = autoMode.scoreModelForTask(base({ quotaState: { noBalance: true } }))
    expect(scored.excludedReason).toBe('NO_BALANCE')
  })
})

describe('scoreModelForTask — paid, context, per-purpose rank', () => {
  test('paid model never ranks when allowPaid is false; ranks when explicitly allowed', () => {
    const blocked = autoMode.scoreModelForTask(base({
      capability: { costTier: 'paid' as const }, costState: { allowPaid: false, costTier: 'paid' },
    }))
    expect(blocked.excludedReason).toBe('PAID_BLOCKED')
    const allowed = autoMode.scoreModelForTask(base({
      capability: { costTier: 'paid' as const }, costState: { allowPaid: true, costTier: 'paid', budgetOk: true },
    }))
    expect(allowed.excludedReason).toBeUndefined()
    const budgetGone = autoMode.scoreModelForTask(base({
      capability: { costTier: 'paid' as const }, costState: { allowPaid: true, costTier: 'paid', budgetOk: false },
    }))
    expect(budgetGone.excludedReason).toBe('PAID_BUDGET_EXHAUSTED')
  })

  test('context too small excludes', () => {
    const scored = autoMode.scoreModelForTask(base({
      capability: { contextLength: 8000 }, contextNeededTokens: 20000,
    }))
    expect(scored.excludedReason).toBe('CONTEXT_TOO_SMALL')
    const fits = autoMode.scoreModelForTask(base({
      capability: { contextLength: 200000 }, contextNeededTokens: 20000,
    }))
    expect(fits.excludedReason).toBeUndefined()
  })

  test('same model ranks differently for VISION vs REVIEW vs CHAT given purpose stats', () => {
    const s = stats({ success: 9, fail: { other: 1 }, validateOk: 19, validateTotal: 20, ocrGateOk: 1, ocrGateTotal: 10 })
    const vision = autoMode.scoreModelForTask(base({ purpose: 'VISION', stats: s }))
    const review = autoMode.scoreModelForTask(base({ purpose: 'REVIEW', stats: s }))
    const chat = autoMode.scoreModelForTask(base({ purpose: 'CHAT', stats: s }))
    expect(vision.score).toBeLessThan(review.score)
    expect(review.score).toBeGreaterThan(chat.score - 0.2)
    expect(new Set([vision.score, review.score, chat.score]).size).toBeGreaterThan(1)
  })

  test('verifier exclusion holds: generator provider/family never ranks for REVIEW', () => {
    const ranked = autoMode.rankModelsForTask([
      base({ provider: 'GROQ', model: 'gen', purpose: 'REVIEW', excludeProviders: ['GROQ'], stats: stats({ success: 100, validateOk: 10, validateTotal: 10 }) }),
      base({ provider: 'GEMINI', model: 'ver', purpose: 'REVIEW', excludeProviders: ['GROQ'], stats: stats({ success: 10 }) }),
    ])
    expect(ranked[0].provider).toBe('GEMINI')
    expect(ranked.find((m) => m.provider === 'GROQ')?.excludedReason).toBe('EXCLUDED_PROVIDER')
  })

  test('balance is always unknown — never invented', () => {
    expect(autoMode.scoreModelForTask(base({})).balance).toBe('unknown')
    expect(autoMode.buildAutoRankingPayload({ purpose: 'CHAT', ranked: [autoMode.scoreModelForTask(base({}))] }).balance).toBe('unknown')
  })
})

describe('stable successful models under auto ON', () => {
  const sticky = { provider: 'GROQ', model: 'llama-3.3-70b-versatile' }
  test('auto OFF: sticky goes first (today’s behaviour)', () => {
    expect(autoMode.stickyOrderUnderAuto({ autoMode: false, autoOverride: false, sticky })).toBe('sticky-first')
  })
  test('auto ON: a qualified sticky stays first even after the score ranking changes', () => {
    expect(autoMode.stickyOrderUnderAuto({
      autoMode: true, autoOverride: true,
      autoTop: { provider: 'GROQ', model: 'llama-3.3-70b-versatile' }, sticky,
    })).toBe('sticky-first')
    expect(autoMode.stickyOrderUnderAuto({
      autoMode: true, autoOverride: true,
      autoTop: { provider: 'GEMINI', model: 'gemini-3.5-flash-lite' }, sticky,
    })).toBe('sticky-first')
  })
  test('auto ON but ranking empty: sticky first (manual fallback)', () => {
    expect(autoMode.stickyOrderUnderAuto({ autoMode: true, autoOverride: false, sticky })).toBe('sticky-first')
  })
})

describe('ranking persistence + OCR budget', () => {
  test('persisted ranking keeps excluded entries with reasons; resolveAutoCandidates never re-admits them', () => {
    const ranked = autoMode.rankModelsForTask([
      base({ model: 'cooled', stats: stats({ success: 100 }), quotaState: { cooldownUntilMs: Date.now() + 600_000 } }),
      base({ model: 'plain', stats: stats({ success: 10 }) }),
    ])
    const payload = autoMode.buildAutoRankingPayload({ purpose: 'CHAT', ranked })
    const parsed = autoMode.parseAutoRanking(JSON.stringify(payload))
    expect(parsed.find((c) => c.model === 'cooled')?.excludedReason).toBe('QUOTA_COOLDOWN')
    const resolved = autoMode.resolveAutoCandidates({ autoMode: true, ranking: parsed })
    expect(resolved.autoCandidates.map((c) => c.model)).toEqual(['plain'])
    expect(resolved.excludedReasons.join(' ')).toContain('QUOTA_COOLDOWN')
  })

  test('stale ranking detection: older than the refresh interval is stale', () => {
    const fresh = autoMode.buildAutoRankingPayload({ purpose: 'CHAT', ranked: [], computedAtMs: Date.now() })
    const old = autoMode.buildAutoRankingPayload({ purpose: 'CHAT', ranked: [], computedAtMs: Date.now() - 61 * 60 * 1000 })
    expect(autoMode.isAutoRankingStale(fresh, 60)).toBe(false)
    expect(autoMode.isAutoRankingStale(old, 60)).toBe(true)
    expect(autoMode.isAutoRankingStale('not json', 60)).toBe(true)
  })

  test('OCR budget split leaves room for >= 2 attempts', () => {
    expect(autoMode.splitOcrBudget(120_000).perAttemptMs).toBe(60_000)
    expect(autoMode.splitOcrBudget(200_000).perAttemptMs).toBe(90_000)
    expect(autoMode.splitOcrBudget(120_000).perAttemptMs * 2).toBeLessThanOrEqual(120_000)
  })

  test('VISION latency preference: the fast model outranks an identical slow one for OCR', () => {
    const fast = autoMode.scoreModelForTask(base({ purpose: 'VISION', model: 'fast', stats: stats({ success: 10, avgMs: 1000 }) }))
    const slow = autoMode.scoreModelForTask(base({ purpose: 'VISION', model: 'slow', stats: stats({ success: 10, avgMs: 50000 }) }))
    expect(fast.score).toBeGreaterThan(slow.score)
    expect(fast.components.latency).toBeGreaterThan(slow.components.latency)
  })
})

describe('automatic reliability and reserve policy', () => {
  test('timeouts provide no evidence of perfect output quality', () => {
    const result = autoMode.scoreModelForTask(base({ stats: stats({ fail: { timeout: 10 } }) }))
    expect(result.components.quality).toBe(0.5)
    expect(result.components.recentSuccess).toBe(0)
  })

  test('only the last 32 attempts within a day affect recent reliability', () => {
    const now = 200_000_000
    expect(autoMode.recentAutoStats([1, -1, now, -now, now + 1], now)).toEqual({ recentSuccess: 1, recentFail: 1 })
    expect(autoMode.recentAutoStats(Array(50).fill(now), now).recentSuccess).toBe(32)
  })

  test('all eligible reserves survive parsing and come before paid, across providers and sticky pins', () => {
    const free = Array.from({ length: 80 }, (_, i) => ({ provider: 'ZAI', model: 'free-' + i, costTier: 'free' }))
    const pin = { provider: 'ZAI', model: 'paid', costTier: 'paid' }
    const pool = autoMode.parseAutoRanking([pin, ...free, { provider: 'GROQ', model: 'backup', costTier: 'free' }]).map(c => ({ ...c, readiness: verdict('READY', 'probe') }))
    const plan = autoMode.autoBatches(['ZAI', 'GROQ'], pool, 'last_resort', false, pin)
    expect(plan.map(b => b.models.length)).toEqual([3, 1, 77, 1])
    expect(plan[3].models).toEqual(['paid'])
    expect(autoMode.autoBatches(['ZAI'], pool, 'off', true, pin).flatMap(b => b.models)).not.toContain('paid')
  })
})

test('mixed-provider batches keep true tier metadata and paid priority rules', () => {
  const pool = autoMode.parseAutoRanking([
    { provider: 'CUSTOM_TEST', model: 'premium', costTier: 'paid' },
    { provider: 'CUSTOM_TEST', model: 'fast' },
    { provider: 'CUSTOM_TEST', model: 'other', costTier: 'free' },
    { provider: 'CUSTOM_TEST', model: 'reserve' },
  ]).map(c => ({ ...c, readiness: verdict('READY', 'probe') }))
  const plan = autoMode.autoBatches(['CUSTOM_TEST'], pool, 'last_resort', false)
  expect(plan.map(b => [b.tier, ...b.models])).toEqual([
    ['free', 'other'], ['unknown', 'fast', 'reserve'], ['paid', 'premium'],
  ])
  expect(autoMode.autoBatches(['CUSTOM_TEST'], pool, 'critical_first', true)[0].tier).toBe('paid')
  expect(autoMode.autoBatches(['CUSTOM_TEST'], pool, 'off', false).flatMap(b => b.models)).not.toContain('premium')
})

test('fresh task evidence beats catalog labels; expired and failed proof never gains priority', () => {
  const now = Date.now()
  const expired = { ...verdict('READY', 'probe', now - 86_400_001), until: now - 1 }
  const rows = autoMode.parseAutoRanking([
    { provider: 'GROQ', model: 'untested-free', costTier: 'free' },
    { provider: 'GROQ', model: 'expired-free', costTier: 'free' },
    { provider: 'GROQ', model: 'failed-free', costTier: 'free' },
    { provider: 'ZAI', model: 'working-unknown' },
  ]).map(c => c.model === 'working-unknown' ? { ...c, readiness: verdict('READY', 'probe', now) }
    : c.model === 'expired-free' ? { ...c, readiness: expired, availability: 'worked' as const }
    : c.model === 'failed-free' ? { ...c, readiness: verdict('READY', 'probe', now), availability: 'failed' as const } : c)
  const plan = autoMode.autoBatches(['GROQ', 'ZAI'], rows, 'off', false, {provider:'GROQ',model:'expired-free',at:now})
  expect(plan[0].models).toEqual(['working-unknown'])
  expect(plan[plan.length - 1].models).toEqual(['failed-free'])
})

test('bounded CHAT first pass sends one model per similarly proven provider before reserves', () => {
  const pool = autoMode.parseAutoRanking([
    { provider: 'GROQ', model: 'a' }, { provider: 'GROQ', model: 'b' },
    { provider: 'ZAI', model: 'c' }, { provider: 'ZAI', model: 'd' },
  ]).map(c => ({ ...c, readiness: verdict('READY', 'probe') }))
  expect(autoMode.autoBatches(['GROQ','ZAI'], pool, 'off', false, null, 1).flatMap(b => b.models)).toEqual(['a','c','b','d'])
  expect(autoMode.autoBatches(['GROQ','ZAI'], pool, 'off', false).flatMap(b => b.models)).toEqual(['a','b','c','d'])
})

test('bounded CHAT cannot exhaust one provider free reserves before an equally proven unknown provider', () => {
  const pool = autoMode.parseAutoRanking([
    { provider:'ZAI',model:'different',costTier:'unknown' },
    ...['a','b','c','d'].map(model=>({provider:'GROQ',model,costTier:'free'})),
  ]).map(c=>({...c,readiness:verdict('READY','probe')}))
  const plan = autoMode.autoBatches(['GROQ','ZAI'],pool,'off',false,null,1)
  expect(plan.flatMap(b=>b.models)).toEqual(['a','different','b','c','d'])
  expect(plan.map(b=>b.tier)).toEqual(['free','unknown','free'])
})

test('123 equally qualified models alternate independent providers in every bounded CHAT reserve round', () => {
  const providers = ['GROQ','ZAI','OPENAI']
  const pool = autoMode.parseAutoRanking(providers.flatMap(provider =>
    Array.from({length:41},(_,i)=>({provider,model:provider.toLowerCase()+'-fixture-'+i,costTier:'free'}))
  )).map(c=>({...c,readiness:verdict('READY','probe')}))
  const plan = autoMode.autoBatches(providers,pool,'off',false,null,1)
    .flatMap(b=>b.models.map(model=>({provider:b.provider,model})))
  expect(plan).toHaveLength(123)
  expect(new Set(plan.map(x=>x.provider+':'+x.model)).size).toBe(123)
  expect(plan.map(x=>x.provider)).toEqual(Array.from({length:123},(_,i)=>providers[i%3]))
})

test('bounded CHAT tries a different eligible untested provider before exhausting proven reserves', () => {
  const pool = autoMode.parseAutoRanking([
    ...Array.from({length:40},(_,i)=>({provider:'GROQ',model:'a-'+i,costTier:'free'})),
    {provider:'ZAI',model:'independent-unknown',costTier:'unknown'},
  ]).map(c=>c.provider==='GROQ'?{...c,readiness:verdict('READY','probe')}:c)
  const plan = autoMode.autoBatches(['GROQ','ZAI'],pool,'off',false,null,1).flatMap(b=>b.models)
  expect(plan.slice(0,3)).toEqual(['a-0','independent-unknown','a-1'])
})
