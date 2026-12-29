import { describe, expect, test } from 'bun:test'
import {
  MAX_HEADROOM_PENALTY,
  orderByQuotaHeadroom,
  quotaHeadroomPenalty,
  type HeadroomRankOptions,
  type QuotaHeadroomObservation,
} from '../../src/lib/ai-quota-headroom'

const now = 1_800_000_000_000
const observe = (scopeId: string, remaining: number, extra: Partial<QuotaHeadroomObservation> = {}): QuotaHeadroomObservation => ({
  scopeId,
  source: 'provider_rate_limit',
  dimension: 'requests',
  window: 'minute',
  observedAtMs: now - 1000,
  validUntilMs: now + 20_000,
  limit: 100,
  remaining,
  ...extra,
})

type Row = {
  name: string
  tier: string
  priorityClass: number
  score?: number
  scopePaths: readonly (readonly string[])[]
  excludedReason?: string
  locked?: boolean
}

const candidate = (name: string, score = 0.8, extra: Partial<Row> = {}): Row =>
  ({ name, tier: 'free', priorityClass: 30, score, scopePaths: [[name]], ...extra })
const opts = (extra: Partial<HeadroomRankOptions<Row>> = {}): HeadroomRankOptions<Row> =>
  ({ autoOverride: true, purpose: 'CHAT', taskLevel: 'GENERAL', bounded: true, nowMs: now, classify: row => row, ...extra })
const names = (rows: readonly Row[]) => rows.map(r => r.name)

describe('headroom evidence — no fabricated limits or durable verdicts', () => {
  test('fresh bounded pressure: full=neutral, exhausted=maximum soft penalty', () => {
    expect(quotaHeadroomPenalty([['pool']], [observe('pool', 100)], now)).toBe(0)
    expect(quotaHeadroomPenalty([['pool']], [observe('pool', 0)], now)).toBe(MAX_HEADROOM_PENALTY)
    expect(quotaHeadroomPenalty([['pool']], [observe('pool', 10)], now)).toBeCloseTo(0.03, 7)
    expect(quotaHeadroomPenalty([['pool']], [observe('pool', 25)], now)).toBe(0)
  })

  test('exact scoped evidence only; missing, malformed, future or expired observations neutral', () => {
    const invalid = [
      observe('pool', 0, { source: 'unverified' } as unknown as Partial<QuotaHeadroomObservation>),
      observe('pool', 0, { limit: 0 }),
      observe('pool', -1),
      observe('pool', 101),
      observe('pool', 0, { limit: Infinity }),
      observe('pool', NaN),
      observe('pool', 0, { observedAtMs: now + 1 }),
      observe('pool', 0, { validUntilMs: now }),
      observe('pool', 0, { observedAtMs: now - 60_001, validUntilMs: now + 900_000 }),
      observe('pool', 0, { observedAtMs: now - 1001, validUntilMs: now - 1001 }),
      observe('pool', 0, { dimension: 'concurrency', window: 'minute' }),
      observe('pool', 0, { dimension: 'bad' } as unknown as Partial<QuotaHeadroomObservation>),
      { ...observe('pool', 0), remaining: '0' },
      null,
    ]
    for (const evidence of invalid)
      expect(quotaHeadroomPenalty([['pool']], [evidence], now)).toBe(0)
    expect(quotaHeadroomPenalty([['other']], [observe('pool', 0)], now)).toBe(0)
    expect(quotaHeadroomPenalty([['pool']], [], now)).toBe(0)
    expect(quotaHeadroomPenalty([[]], [observe('pool', 0)], now)).toBe(0)
    expect(quotaHeadroomPenalty([], [observe('pool', 0)], now)).toBe(0)
  })

  test('fresh atomic lease counts are independently trusted, expire more quickly', () => {
    const local = observe('pool', 0, { source: 'atomic_lease', dimension: 'concurrency', window: 'inflight' })
    expect(quotaHeadroomPenalty([['pool']], [local], now)).toBe(MAX_HEADROOM_PENALTY)
    expect(quotaHeadroomPenalty([['pool']], [{ ...local, observedAtMs: now - 10_001 }], now)).toBe(0)
  })

  test('latest same-dimension observation overrides stale state; equal-time contradictions are neutral', () => {
    const old = observe('pool', 0, { observedAtMs: now - 4000 })
    const current = observe('pool', 100)
    expect(quotaHeadroomPenalty([['pool']], [current, old], now)).toBe(0)
    expect(quotaHeadroomPenalty([['pool']], [old, current], now)).toBe(0)
    expect(quotaHeadroomPenalty([['pool']], [current, { ...current, remaining: 0 }], now)).toBe(0)
    expect(quotaHeadroomPenalty([['pool']], [old, { ...current, validUntilMs: now }], now)).toBe(0)
    expect(quotaHeadroomPenalty([['pool']], [current, { ...current, remaining: 0 }, { ...current, remaining: 0 }], now)).toBe(0)
  })

  test('same path constrained by worst dimension/scope; limits never added or double-counted', () => {
    const evidence = [observe('pool', 10), observe('pool', 15, { window: 'day' }),
      observe('key', 20, { dimension: 'tokens' })]
    expect(quotaHeadroomPenalty([['pool', 'key']], evidence, now)).toBeCloseTo(0.03, 7)
    expect(quotaHeadroomPenalty([['pool', 'key', 'pool']], [...evidence, ...evidence], now)).toBeCloseTo(0.03, 7)
  })

  test('multiple credential alternatives use least pressure; unknown route is neutral, not guessed full', () => {
    const evidence = [observe('poolA', 0), observe('poolB', 10)]
    expect(quotaHeadroomPenalty([['poolA'], ['poolB']], evidence, now)).toBeCloseTo(0.03, 7)
    expect(quotaHeadroomPenalty([['poolA'], ['unknownPool']], evidence, now)).toBe(0)
    expect(quotaHeadroomPenalty([['poolA'], []], evidence, now)).toBe(0)
    // Shared known pool constrains both credentials, even if one key is unknown.
    expect(quotaHeadroomPenalty([['poolA', 'keyA'], ['poolA', 'keyB']], evidence, now)).toBe(MAX_HEADROOM_PENALTY)
  })
})

describe('bounded Auto CHAT ranking — same-tier same-evidence soft ordering only', () => {
  test('near-tied same-tier reserve prefers available headroom without mutating original rows', () => {
    const a = Object.freeze(candidate('poolA', 0.81))
    const b = Object.freeze(candidate('poolB', 0.80))
    const rows = Object.freeze([a, b])
    const sorted = orderByQuotaHeadroom(rows, [observe('poolA', 0), observe('poolB', 100)], opts())
    expect(names(sorted)).toEqual(['poolB', 'poolA'])
    expect(sorted[0]).toBe(b)
    expect(sorted[1]).toBe(a)
    expect(names(rows)).toEqual(['poolA', 'poolB'])
    expect(a.score).toBe(0.81)
  })

  test('no suppression: a strong model can remain first even near exhaustion, and a lone route stays', () => {
    const rows = [candidate('poolA', 0.95), candidate('poolB', 0.81)]
    const evidence = [observe('poolA', 0), observe('poolB', 100)]
    expect(names(orderByQuotaHeadroom(rows, evidence, opts()))).toEqual(['poolA', 'poolB'])
    expect(orderByQuotaHeadroom([rows[0]], evidence, opts())).toEqual([rows[0]])
  })

  test('same exact tier and evidence class only; blocked, sticky, missing-score and paid rows form barriers', () => {
    const rows = [
      candidate('freeA', 0.83),
      candidate('freeB', 0.81),
      candidate('unknownA', 0.81, { tier: 'unknown' }),
      candidate('unknownB', 0.80, { tier: 'unknown' }),
      candidate('paidA', 0.9, { tier: 'paid' }),
      candidate('paidB', 0.89, { tier: 'paid' }),
      candidate('classA', 0.80, { priorityClass: 40 }),
      candidate('classB', 0.79, { priorityClass: 50 }),
      candidate('blocked', 0.9, { excludedReason: 'CAPABILITY_MISSING:vision' }),
      candidate('sticky', 0.9, { locked: true }),
      candidate('missing', 0, { score: undefined }),
      candidate('neutralLast', 0.9),
    ]
    const evidence = ['freeA', 'unknownA','paidA','classA','blocked','sticky'].map(id => observe(id, 0))
    expect(names(orderByQuotaHeadroom(rows, evidence, opts()))).toEqual([
      'freeB', 'freeA', 'unknownB', 'unknownA', 'paidA', 'paidB',
      'classA', 'classB', 'blocked', 'sticky', 'missing', 'neutralLast',
    ])
  })

  test('exact baseline order for missing evidence, equal penalties, equal adjusted score or disabled scope', () => {
    const rows = [candidate('a', 0.81), candidate('b', 0.82), candidate('c', 0.80)]
    expect(orderByQuotaHeadroom(rows, [], opts())).toEqual(rows)
    expect(orderByQuotaHeadroom(rows, rows.map(r => observe(r.name, 0)), opts())).toEqual(rows)
    expect(names(orderByQuotaHeadroom([candidate('a', 0.85), candidate('b', 0.80)], [observe('a', 0)], opts()))).toEqual(['a', 'b'])
    for (const override of [
      { autoOverride: false }, { purpose: 'ANALYSIS' }, { purpose: 'VISION' },
      { purpose: 'REVIEW' }, { taskLevel: 'ACADEMIC_CRITICAL' }, { bounded: false },
    ]) expect(orderByQuotaHeadroom(rows, [observe('a', 0)], opts(override))).toEqual(rows)
  })

  test('new order preserves roster identities and provider-neutral fallback when no scores exist', () => {
    const rows = [candidate('a', 0.81), candidate('b', 0.80), candidate('c', 0.79)]
    const sorted = orderByQuotaHeadroom(rows, [observe('a', 0)], opts())
    expect(new Set(sorted)).toEqual(new Set(rows))
    expect(names(sorted)).toEqual(['b', 'c', 'a'])
    const unscored = rows.map(r => ({ ...r, score: undefined }))
    expect(orderByQuotaHeadroom(unscored, [observe('a', 0)], opts())).toEqual(unscored)
  })

  test('fresh state expires without writes, finite-score boundaries are never crossed', () => {
    const rows = [candidate('a', 0.81), candidate('invalid', NaN), candidate('b', 0.80)]
    expect(orderByQuotaHeadroom(rows, [observe('a', 0)], opts())).toEqual(rows)
    const pair = [rows[0], rows[2]]
    const evidence = [observe('a', 0)]
    expect(names(orderByQuotaHeadroom(pair, evidence, opts()))).toEqual(['b', 'a'])
    expect(orderByQuotaHeadroom(pair, evidence, opts({ nowMs: now + 20_001 }))).toEqual(pair)
  })
})
