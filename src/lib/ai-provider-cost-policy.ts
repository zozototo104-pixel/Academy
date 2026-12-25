// Cost permission is separate from model suitability, availability and order.
// A successful request or a model's name never changes its billing category.
export const AI_PROVIDER_COST_POLICIES_KEY = 'AI_PROVIDER_COST_POLICIES'
export const AI_PROVIDER_COST_SETTING_KEYS = [AI_PROVIDER_COST_POLICIES_KEY, 'AI_PAID_USAGE_MODE', 'AI_PAID_DAILY_LIMIT_USD', 'AI_PAID_MONTHLY_LIMIT_USD'] as const

export type ProviderModelCost = 'free' | 'paid' | 'unknown'
export type ProviderPaidMode = 'off' | 'last_resort' | 'critical_first'

export interface ProviderCostPolicy {
  allowPaid: boolean
  allowUnknown: boolean
  // Explicit null means no provider-side estimated cap. Zero blocks charges.
  dailyLimitUsd: number | null
  monthlyLimitUsd: number | null
}

export interface ProviderCostPolicyUpdate {
  policies: Record<string, ProviderCostPolicy>
  paidMode: ProviderPaidMode
  globalDailyLimitUsd: number | null
  globalMonthlyLimitUsd: number | null
}

export type ProviderCostPolicies = {
  mode: 'legacy' | 'explicit'
  policies: ReadonlyMap<string, ProviderCostPolicy>
}

type DeniedReason = 'CONFIRMED_FREE_ONLY' | 'PAID_MODE_OFF' | 'PROVIDER_PAID_NOT_ALLOWED' |
  'PROVIDER_UNKNOWN_NOT_ALLOWED' | 'PROVIDER_ZERO_BUDGET' | 'UNKNOWN_REQUIRES_LIMIT'

// Saved cost exclusions are policy evidence, not permanent model failures.
// Re-evaluate them against the current permission; never clear evidence of
// other failures (capability, real provider balance, incompatible family).
const COST_EXCLUSIONS = new Set(['PAID_BLOCKED', 'CONFIRMED_FREE_ONLY', 'PAID_MODE_OFF', 'PROVIDER_PAID_NOT_ALLOWED', 'PROVIDER_UNKNOWN_NOT_ALLOWED', 'PROVIDER_ZERO_BUDGET', 'UNKNOWN_REQUIRES_LIMIT'])
export function reconcileProviderCostExclusion(existing: string | null | undefined, decision: ProviderCostDecision): string | undefined {
  if (existing && !COST_EXCLUSIONS.has(existing)) return existing
  // An unclassified legacy route has no new cost evidence. Do not clear a
  // previously blocked model merely because its current catalogue omitted price.
  if (existing && decision.allowed && decision.legacyUnverified) return existing
  return decision.allowed ? undefined : decision.reason === 'PAID_MODE_OFF' ? 'PAID_BLOCKED' : decision.reason
}

export function providerCostReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    PAID_BLOCKED: 'محظور بسياسة التكلفة الحالية',
    EXCLUDED_PROVIDER: 'مستبعد بإعداد المزود',
    EXCLUDED_FAMILY: 'مستبعد بإعداد عائلة النموذج',
    CONFIRMED_FREE_ONLY: 'هذا الفحص يقتصر على النماذج المثبتة مجانية',
    PAID_MODE_OFF: 'المدفوع متوقف',
    PROVIDER_PAID_NOT_ALLOWED: 'لا إذن مدفوع لهذا المزود',
    PROVIDER_UNKNOWN_NOT_ALLOWED: 'التكلفة غير معروفة ولم يؤذن بها لهذا المزود',
    PROVIDER_ZERO_BUDGET: 'سقف هذا المزود صفر',
    UNKNOWN_REQUIRES_LIMIT: 'التكلفة غير معروفة وتحتاج سقفًا محددًا',
    PROVIDER_BUDGET_EXHAUSTED: 'تعذّر حجز التكلفة المقدرة ضمن سقف الميزانية',
  }
  return labels[reason] || reason
}

export type ProviderCostDecision =
  | { allowed: false; reserve: false; reason: DeniedReason }
  | { allowed: true; reserve: boolean; policy?: ProviderCostPolicy; reason?: undefined; legacyUnverified?: true }

export type ProviderSpendCounter = { key: string; limitUsd: number | null }

// The existing router transaction will reserve the overall counters and
// THESE provider counters in a fixed order, then release the same counters
// only on an explicit unbilled rejection. Null is unlimited; zero is not.
export function providerSpendCounters(provider: string, utcDate: string, policy: ProviderCostPolicy): ProviderSpendCounter[] {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(provider) || !/^\d{4}-\d{2}-\d{2}$/.test(utcDate)) throw new Error('INVALID_PROVIDER_SPEND_SCOPE')
  return [
    { key: `AI_PAID_SPEND:PROVIDER:${provider}:DAY:${utcDate}`, limitUsd: policy.dailyLimitUsd },
    { key: `AI_PAID_SPEND:PROVIDER:${provider}:MONTH:${utcDate.slice(0, 7)}`, limitUsd: policy.monthlyLimitUsd },
  ]
}

function parseLimit(value: unknown): number | null | undefined {
  if (value === null) return null
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

// Absence preserves the old configuration until the administrator adopts an
// explicit per-provider policy. A nonempty malformed setting must never fall
// back to legacy permission. Unknown/invalid provider rows deny charges.
export function parseProviderCostPolicies(raw: string | null | undefined): ProviderCostPolicies {
  const policies = new Map<string, ProviderCostPolicy>()
  if (raw == null || !raw.trim()) return { mode: 'legacy', policies }
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return { mode: 'explicit', policies } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { mode: 'explicit', policies }
  for (const [provider, value] of Object.entries(parsed)) {
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(provider) || !value || typeof value !== 'object' || Array.isArray(value)) continue
    const row = value as Record<string, unknown>
    const dailyLimitUsd = parseLimit(row.dailyLimitUsd)
    const monthlyLimitUsd = parseLimit(row.monthlyLimitUsd)
    if (typeof row.allowPaid !== 'boolean' || typeof row.allowUnknown !== 'boolean' ||
        dailyLimitUsd === undefined || monthlyLimitUsd === undefined) continue
    policies.set(provider, { allowPaid: row.allowPaid, allowUnknown: row.allowUnknown, dailyLimitUsd, monthlyLimitUsd })
  }
  return { mode: 'explicit', policies }
}

// Validate the entire proposed update. Unlike the fail-closed read parser,
// an admin save must reject (not silently drop) every invalid provider row.
export function validateProviderCostPolicyUpdate(input: unknown, allowedProviders: ReadonlySet<string>): ProviderCostPolicyUpdate | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const row = input as Record<string, unknown>
  if (row.paidMode !== 'off' && row.paidMode !== 'last_resort' && row.paidMode !== 'critical_first') return null
  const globalDailyLimitUsd = parseLimit(row.globalDailyLimitUsd)
  const globalMonthlyLimitUsd = parseLimit(row.globalMonthlyLimitUsd)
  // Global legacy counters store zero as uncapped; the UI must use null
  // explicitly instead. Choose the global off switch to stop paid calls.
  if (globalDailyLimitUsd === undefined || globalMonthlyLimitUsd === undefined || globalDailyLimitUsd === 0 || globalMonthlyLimitUsd === 0) return null
  if (!row.policies || typeof row.policies !== 'object' || Array.isArray(row.policies)) return null
  const entries = Object.entries(row.policies)
  if (entries.length > 64 || entries.some(([id]) => !allowedProviders.has(id))) return null
  const parsed = parseProviderCostPolicies(JSON.stringify(row.policies))
  if (parsed.policies.size !== entries.length) return null
  for (const policy of parsed.policies.values()) {
    if (policy.allowUnknown && (!policy.allowPaid || policy.dailyLimitUsd === 0 || policy.monthlyLimitUsd === 0 ||
      (policy.dailyLimitUsd === null && policy.monthlyLimitUsd === null))) return null
  }
  return { policies: Object.fromEntries(parsed.policies), paidMode: row.paidMode, globalDailyLimitUsd, globalMonthlyLimitUsd }
}

export function providerCostDecision(config: ProviderCostPolicies, provider: string, cost: ProviderModelCost,
  paidMode: ProviderPaidMode, confirmedFreeOnly = false): ProviderCostDecision {
  if (cost === 'free') return { allowed: true, reserve: false }
  const denied = (reason: DeniedReason): ProviderCostDecision => ({ allowed: false, reserve: false, reason })
  if (confirmedFreeOnly) return denied('CONFIRMED_FREE_ONLY')
  if (config.mode === 'legacy') {
    // Keep legacy unclassified requests observable. They are NOT verified
    // free and are not governed by provider-specific caps until configured.
    if (cost === 'unknown') return { allowed: true, reserve: false, legacyUnverified: true }
    if (paidMode === 'off') return denied('PAID_MODE_OFF')
    return { allowed: true, reserve: true }
  }
  if (paidMode === 'off') return denied('PAID_MODE_OFF')
  const policy = config.policies.get(provider)
  if (!policy?.allowPaid) return denied('PROVIDER_PAID_NOT_ALLOWED')
  if (cost === 'unknown' && !policy.allowUnknown) return denied('PROVIDER_UNKNOWN_NOT_ALLOWED')
  if (policy.dailyLimitUsd === 0 || policy.monthlyLimitUsd === 0) return denied('PROVIDER_ZERO_BUDGET')
  if (cost === 'unknown' && policy.dailyLimitUsd === null && policy.monthlyLimitUsd === null) return denied('UNKNOWN_REQUIRES_LIMIT')
  // Reserve estimated spend BEFORE calling. Actual provider billing may
  // differ; a positive estimate is not proof that a call is free.
  return { allowed: true, reserve: true, policy }
}
