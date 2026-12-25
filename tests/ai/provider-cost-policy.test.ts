/// <reference types="bun-types" />
import { describe, expect, test } from 'bun:test'
import { parseProviderCostPolicies, providerCostDecision, providerSpendCounters, validateProviderCostPolicyUpdate, reconcileProviderCostExclusion } from '../../src/lib/ai-provider-cost-policy'

const approved = { allowPaid: true, allowUnknown: false, dailyLimitUsd: 1, monthlyLimitUsd: 10 }
const policies = (entries: Record<string, unknown>) => parseProviderCostPolicies(JSON.stringify(entries))

describe('provider-specific AI cost permission', () => {
  test('free is independent of paid permission, but paid cannot inherit it from another provider', () => {
    const config = policies({ GROQ: approved })
    expect(providerCostDecision(config, 'GROQ', 'paid', 'last_resort')).toMatchObject({ allowed: true, reserve: true })
    expect(providerCostDecision(config, 'GEMINI', 'paid', 'last_resort')).toMatchObject({ allowed: false, reason: 'PROVIDER_PAID_NOT_ALLOWED' })
    expect(providerCostDecision(config, 'GEMINI', 'free', 'off')).toMatchObject({ allowed: true, reserve: false })
  })

  test('global enable alone cannot authorize paid or unknown models in explicit policy mode', () => {
    const config = policies({})
    expect(providerCostDecision(config, 'GROQ', 'paid', 'critical_first').allowed).toBe(false)
    expect(providerCostDecision(config, 'GROQ', 'unknown', 'last_resort').allowed).toBe(false)
  })

  test('explicit global kill switch and confirmed-free request remain hard constraints', () => {
    const config = policies({ GROQ: { ...approved, allowUnknown: true } })
    expect(providerCostDecision(config, 'GROQ', 'paid', 'off').allowed).toBe(false)
    expect(providerCostDecision(config, 'GROQ', 'unknown', 'off').allowed).toBe(false)
    expect(providerCostDecision(config, 'GROQ', 'paid', 'last_resort', true).allowed).toBe(false)
    expect(providerCostDecision(config, 'GROQ', 'free', 'off', true).allowed).toBe(true)
  })

  test('an unknown label needs separate permission and a bounded estimated reservation', () => {
    expect(providerCostDecision(policies({ GROQ: approved }), 'GROQ', 'unknown', 'last_resort').reason).toBe('PROVIDER_UNKNOWN_NOT_ALLOWED')
    const config = policies({ GROQ: { ...approved, allowUnknown: true } })
    expect(providerCostDecision(config, 'GROQ', 'unknown', 'last_resort')).toMatchObject({ allowed: true, reserve: true })
    const unlimited = policies({ GROQ: { ...approved, allowUnknown: true, dailyLimitUsd: null, monthlyLimitUsd: null } })
    expect(providerCostDecision(unlimited, 'GROQ', 'unknown', 'last_resort').reason).toBe('UNKNOWN_REQUIRES_LIMIT')
  })

  test('zero is a hard cap, not unlimited; explicit null permits known-paid under authorization', () => {
    const zero = policies({ GROQ: { ...approved, dailyLimitUsd: 0 } })
    expect(providerCostDecision(zero, 'GROQ', 'paid', 'last_resort').reason).toBe('PROVIDER_ZERO_BUDGET')
    const unlimited = policies({ GROQ: { ...approved, dailyLimitUsd: null, monthlyLimitUsd: null } })
    expect(providerCostDecision(unlimited, 'GROQ', 'paid', 'last_resort')).toMatchObject({ allowed: true, reserve: true })
  })

  test('malformed or missing caps fail closed for paid and leave the free path working', () => {
    for (const invalid of ['{invalid', JSON.stringify({ GROQ: { ...approved, dailyLimitUsd: -1 } }), JSON.stringify({ GROQ: { allowPaid: true } })]) {
      const config = parseProviderCostPolicies(invalid)
      expect(config.mode).toBe('explicit')
      expect(providerCostDecision(config, 'GROQ', 'paid', 'last_resort').allowed).toBe(false)
      expect(providerCostDecision(config, 'GROQ', 'free', 'last_resort').allowed).toBe(true)
    }
  })

  test('absent configuration keeps legacy decisions visible, not silently reclassified as free', () => {
    const legacy = parseProviderCostPolicies('')
    expect(legacy.mode).toBe('legacy')
    expect(providerCostDecision(legacy, 'GROQ', 'unknown', 'off')).toMatchObject({ allowed: true, reserve: false, legacyUnverified: true })
    expect(providerCostDecision(legacy, 'GROQ', 'paid', 'off').allowed).toBe(false)
    expect(providerCostDecision(legacy, 'GROQ', 'unknown', 'off', true).allowed).toBe(false)
  })

  test('provider spend scopes are independent, retain zero, and follow a fixed day/month order', () => {
    expect(providerSpendCounters('GROQ', '2026-12-24', { ...approved, dailyLimitUsd: 0 })).toEqual([
      { key: 'AI_PAID_SPEND:PROVIDER:GROQ:DAY:2026-12-24', limitUsd: 0 },
      { key: 'AI_PAID_SPEND:PROVIDER:GROQ:MONTH:2026-12', limitUsd: 10 },
    ])
    expect(providerSpendCounters('GEMINI', '2026-12-24', approved).map(c => c.key)).not.toEqual(providerSpendCounters('GROQ', '2026-12-24', approved).map(c => c.key))
    expect(() => providerSpendCounters('GROQ:DAY', '2026-12-24', approved)).toThrow('INVALID_PROVIDER_SPEND_SCOPE')
  })

  test('admin save validation rejects unknown providers or ambiguous global/provider limits', () => {
    const base = { policies: { GROQ: approved }, paidMode: 'last_resort' as const, globalDailyLimitUsd: null, globalMonthlyLimitUsd: 20 }
    const providers = new Set(['GROQ', 'GEMINI'])
    expect(validateProviderCostPolicyUpdate(base, providers)).toEqual(base)
    expect(validateProviderCostPolicyUpdate({ ...base, globalDailyLimitUsd: 0 }, providers)).toBeNull()
    expect(validateProviderCostPolicyUpdate({ ...base, policies: { UNREGISTERED: approved } }, providers)).toBeNull()
    expect(validateProviderCostPolicyUpdate({ ...base, policies: { GROQ: { ...approved, dailyLimitUsd: '1' } } }, providers)).toBeNull()
    expect(validateProviderCostPolicyUpdate({ ...base, policies: { GROQ: { ...approved, allowPaid: false, allowUnknown: true } } }, providers)).toBeNull()
    expect(validateProviderCostPolicyUpdate({ ...base, policies: { GROQ: { ...approved, allowUnknown: true, dailyLimitUsd: null, monthlyLimitUsd: null } } }, providers)).toBeNull()
  })

  test('a current cost grant can clear its old exclusion but cannot clear academic/health exclusions', () => {
    const allowed = providerCostDecision(policies({ GROQ: approved }), 'GROQ', 'paid', 'last_resort')
    const denied = providerCostDecision(policies({}), 'GROQ', 'paid', 'last_resort')
    expect(reconcileProviderCostExclusion('PAID_BLOCKED', allowed)).toBeUndefined()
    expect(reconcileProviderCostExclusion('PROVIDER_PAID_NOT_ALLOWED', allowed)).toBeUndefined()
    expect(reconcileProviderCostExclusion('EXCLUDED_FAMILY', allowed)).toBe('EXCLUDED_FAMILY')
    expect(reconcileProviderCostExclusion('NO_BALANCE', allowed)).toBe('NO_BALANCE')
    expect(reconcileProviderCostExclusion(undefined, denied)).toBe('PROVIDER_PAID_NOT_ALLOWED')
    expect(reconcileProviderCostExclusion('PAID_BLOCKED', providerCostDecision(parseProviderCostPolicies(''), 'GROQ', 'unknown', 'off'))).toBe('PAID_BLOCKED')
  })
})
