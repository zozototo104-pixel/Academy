// Request-local soft headroom. Capacity measurements may change a near-tied
// eligible route's position, never its authorization, cost, health, readiness,
// or persistent ranking. No provider calls, database access or mutable state.
//
// Feed this only observations from a trusted server-side adapter: a locally
// configured atomic lease snapshot or a provider-specific *documented* and
// scope-verified rate-limit response. A source label is not a provenance proof;
// arbitrary provider JSON, client input and unverified identities must not be
// relabelled as these sources. Opaque scopeIds are exact identities, never API
// keys, provider names inferred to share a quota, or human account labels.
export const MAX_HEADROOM_PENALTY = 0.05
export const HEADROOM_PRESSURE_THRESHOLD = 0.25
const PROVIDER_OBSERVATION_MAX_AGE_MS = 60_000
const LEASE_OBSERVATION_MAX_AGE_MS = 10_000

export type QuotaHeadroomObservation = Readonly<{
  scopeId: string
  source: 'atomic_lease' | 'provider_rate_limit'
  dimension: 'requests' | 'tokens' | 'concurrency'
  window: 'second' | 'minute' | 'hour' | 'day' | 'inflight'
  observedAtMs: number
  validUntilMs: number
  limit: number
  remaining: number
}>

// One alternative per eligible credential. Every exact known scope on that
// path must constrain it. [] is an unknown path, not evidence of capacity;
// including it prevents speculative demotion of an entire provider.
export type QuotaHeadroomScopePaths = readonly (readonly string[])[]

export type HeadroomRankOptions<T> = {
  autoOverride: boolean
  purpose: string
  taskLevel: string
  bounded: boolean
  nowMs: number
  classify: (row: T) => {
    tier: string
    // The existing readiness/evidence priority, independently computed
    // by the router (autoPriority); headroom may never change this class.
    priorityClass: number
    score?: number
    excludedReason?: string
    // Sticky known-working or otherwise independently pinned candidate.
    locked?: boolean
    scopePaths: QuotaHeadroomScopePaths
  }
}

type Classification = ReturnType<HeadroomRankOptions<unknown>['classify']>

const opaqueScopeId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9:_\-.]{1,200}$/.test(value)

function observation(value: unknown, nowMs: number): QuotaHeadroomObservation | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (!opaqueScopeId(row.scopeId)) return null
  if (row.source !== 'atomic_lease' && row.source !== 'provider_rate_limit') return null
  const dimension = row.dimension
  const window = row.window
  if (dimension === 'concurrency') {
    if (window !== 'inflight') return null
  } else if (dimension === 'requests' || dimension === 'tokens') {
    if (window !== 'second' && window !== 'minute' && window !== 'hour' && window !== 'day') return null
  } else return null
  const { observedAtMs, validUntilMs, limit, remaining } = row
  // Do not coerce strings or booleans into claimed capacity. Both ends
  // of a measurement must be supplied and move forward in time.
  if (typeof observedAtMs !== 'number' || !Number.isFinite(observedAtMs) ||
      observedAtMs <= 0 || observedAtMs > nowMs ||
      typeof validUntilMs !== 'number' || !Number.isFinite(validUntilMs) || validUntilMs <= observedAtMs ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0 ||
      typeof remaining !== 'number' || !Number.isSafeInteger(remaining) || remaining < 0 || remaining > limit) return null
  return { scopeId: row.scopeId, source: row.source, dimension, window, observedAtMs, validUntilMs, limit, remaining }
}

type NewestObservation = { row: QuotaHeadroomObservation; contradictory: boolean }

function pressureIndex(values: readonly unknown[], nowMs: number): ReadonlyMap<string, number> {
  const pressure = new Map<string, number>()
  if (!Number.isFinite(nowMs) || nowMs <= 0) return pressure
  const newest = new Map<string, NewestObservation>()
  for (const value of values) {
    const row = observation(value, nowMs)
    if (!row) continue
    // Independent dimensions and reset windows are kept independent. If
    // both sources describe applicable limits, choose worst pressure,
    // never sum their estimates or treat duplicate observations as usage.
    const id = JSON.stringify([row.scopeId, row.source, row.dimension, row.window])
    const old = newest.get(id)
    if (!old || row.observedAtMs > old.row.observedAtMs) {
      newest.set(id, { row, contradictory: false })
    } else if (row.observedAtMs === old.row.observedAtMs &&
        (row.limit !== old.row.limit || row.remaining !== old.row.remaining || row.validUntilMs !== old.row.validUntilMs)) {
      // Same timestamp but incompatible evidence has no defensible winner.
      old.contradictory = true
    }
  }
  for (const { row, contradictory } of newest.values()) {
    if (contradictory) continue
    const maxAge = row.source === 'atomic_lease' ? LEASE_OBSERVATION_MAX_AGE_MS : PROVIDER_OBSERVATION_MAX_AGE_MS
    // A newer but expired measurement suppresses its older one instead
    // of accidentally resurrecting a previous pressure reading.
    if (nowMs >= row.validUntilMs || nowMs - row.observedAtMs >= maxAge) continue
    const remainingFraction = row.remaining / row.limit
    if (remainingFraction >= HEADROOM_PRESSURE_THRESHOLD) continue
    const penalty = MAX_HEADROOM_PENALTY * (1 - remainingFraction / HEADROOM_PRESSURE_THRESHOLD)
    pressure.set(row.scopeId, Math.max(pressure.get(row.scopeId) ?? 0, penalty))
  }
  return pressure
}

function pathPenalty(scopePaths: QuotaHeadroomScopePaths, pressure: ReadonlyMap<string, number>): number {
  if (!scopePaths.length) return 0
  // The least pressured *eligible* credential alternative wins; an
  // unknown path contributes zero penalty (not a claim it's available).
  let lowest = MAX_HEADROOM_PENALTY
  for (const path of scopePaths) {
    let highest = 0
    for (const scopeId of path) {
      highest = Math.max(highest, pressure.get(scopeId) ?? 0)
    }
    lowest = Math.min(lowest, highest)
    if (lowest === 0) break
  }
  return lowest
}

/** Zero means no fresh pressure evidence, not a guarantee of availability. */
export function quotaHeadroomPenalty(
  scopePaths: QuotaHeadroomScopePaths, observations: readonly unknown[], nowMs: number,
): number {
  return pathPenalty(scopePaths, pressureIndex(observations, nowMs))
}

function reorderable(c: Classification): boolean {
  return (c.tier === 'free' || c.tier === 'unknown') &&
    Number.isFinite(c.priorityClass) && !c.excludedReason && !c.locked &&
    typeof c.score === 'number' && Number.isFinite(c.score) && c.score >= 0 && c.score <= 1
}

function sameBand(a: Classification, b: Classification): boolean {
  return reorderable(a) && reorderable(b) && a.tier === b.tier && a.priorityClass === b.priorityClass
}

/**
 * Preserve the exact previous ordering (including preflight and stickiness)
 * except for contiguous eligible same-tier/same-priority groups.
 *
 * Example integration: rank provider rows in autoBatches after its existing
 * rankWithinClass sort, immediately before provider round rotation. Scope
 * paths must reflect the eligible actual credentials of the leading model
 * for each row, not every configured key. Give priorityClass=autoPriority
 * with the existing autoTierOrder, and locked=true for the usable sticky
 * model. Keep autoBatches' reserve alternation and dispatch filters intact.
 *
 * The monotone score envelope respects the pre-existing order even when
 * preflight chose a higher-ranked route with a smaller historic score.
 * A small penalty may reveal a near tie; it cannot create a preference
 * from fresh/equal/unknown evidence alone. Missing score is a barrier.
 */
export function orderByQuotaHeadroom<T>(
  rows: readonly T[], observations: readonly unknown[], options: HeadroomRankOptions<T>,
): T[] {
  if (!options.autoOverride || options.purpose !== 'CHAT' ||
      options.taskLevel !== 'GENERAL' || !options.bounded || rows.length < 2) return [...rows]
  const pressure = pressureIndex(observations, options.nowMs)
  if (!pressure.size) return [...rows]
  const classified = rows.map(row => ({ row, c: options.classify(row) }))
  const result: T[] = []
  let start = 0
  while (start < classified.length) {
    let end = start + 1
    while (end < classified.length && sameBand(classified[start].c, classified[end].c)) end++
    const band = classified.slice(start, end)
    if (band.length === 1) {
      result.push(band[0].row)
    } else {
      let baseline = 1
      const scored = band.map(({ row, c }, index) => {
        baseline = Math.min(baseline, c.score!)
        const penalty = pathPenalty(c.scopePaths, pressure)
        // Avoid floating-point noise reversing exact ties.
        const adjusted = Math.round((baseline - penalty) * 1e9) / 1e9
        return { row, index, adjusted }
      })
      scored.sort((a, b) => b.adjusted - a.adjusted || a.index - b.index)
      result.push(...scored.map(item => item.row))
    }
    start = end
  }
  return result
}
