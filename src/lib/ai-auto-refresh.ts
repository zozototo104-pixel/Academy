// Auto AI background refresh (step 3) — discovery + capability probes.
//
// Quota-safe shape, enforced here and not left to callers:
// - ONE provider per hourly run, round-robin over built-in and enabled custom providers.
// - One tiny /models fetch per run (the provider's own discovery path).
// - Hourly capability probes capped (up to three per production run), rotated
//   per provider; a separate per-purpose first-task preflight has its own
//   persisted lease/cache and tests at most two models on a cold task.
// - A failed discovery refresh keeps the last good catalog (the transient
//   rule lives in text-ai.ts liveFreeModels); this module only records
//   the outcome in AI_AUTO_LAST_REFRESH.
// - Nothing here writes to manual keys (AI_PROVIDER_FALLBACK_ORDER,
//   {PROVIDER}_TEXT_MODEL, stage profiles) — discovery only reads them
//   for reconciliation warnings.
//
// Pure where it matters: provider picking, state parsing and the refresh
// summary are pure functions of the injected store/discover/probe deps,
// so tests run them with an in-memory store and stubbed fetch.
import { db } from '@/lib/db'
import { dbConnectionErrorCode } from '@/lib/db-connection-errors'
import { failureState, loadVerdicts, readVerdict, readinessForTask, readinessKey, saveVerdict, verdict } from './ai-auto-readiness'
import {
  AUTO_PURPOSES,
  autoCostTier,
  autoTierOrder,
  clearObsoleteCostReason,
  isTrialCostTier,
  capabilityHardFilterReason,
  recentAutoStats,
  autoRankingKey,
  buildAutoRankingPayload,
  noModelPendingKey,
  parseAutoRanking,
  rankModelsForTask,
  reconcileReferences,
  type AutoCandidate,
  type ReferenceWarning,
} from './ai-auto-mode'
import { buildLongContextProbe, buildOcrProbe, buildTextProbe, evaluateProbeResponse, runCapabilityProbes, type ProbeCallFn, type ProbeCallInput, type ProbeKind, type ProbeResult } from './ai-capability-probes'
import type { ModelCapability, TextAiProvider, TextAiPurpose } from './text-ai'

export const AI_AUTO_LAST_REFRESH_KEY = 'AI_AUTO_LAST_REFRESH'
export const AI_AUTO_REFRESH_LAST_RUN_KEY = 'AI_AUTO_REFRESH_LAST_RUN'
// One provider per hour, with a bounded rotating sample of free models.
export const AI_AUTO_REFRESH_INTERVAL_MS = 60 * 60 * 1000
export const AI_AUTO_TASK_BOOTSTRAP_LAST_RUN_KEY = 'AI_AUTO_TASK_BOOTSTRAP_LAST_RUN'
// A cold task may discover catalogs once. Concurrent/failed tasks cannot
// stampede all providers; hourly cron keeps refreshing after this warm-up.
export const AI_AUTO_TASK_BOOTSTRAP_COOLDOWN_MS = 10 * 60 * 1000
export const AI_AUTO_CAPABILITY_PROBES_KEY_PREFIX = 'AI_AUTO_CAPABILITY_PROBES:'
export const AI_AUTO_PROBE_CURSOR_KEY_PREFIX = 'AI_AUTO_PROBE_CURSOR:'
export const AI_AUTO_PROBE_PURPOSE_CURSOR_PREFIX = 'AI_AUTO_PROBE_PURPOSE_CURSOR:'
export const AI_AUTO_TASK_PREFLIGHT_KEY_PREFIX = 'AI_AUTO_TASK_PREFLIGHT:'
export const AI_AUTO_TASK_PREFLIGHT_VALID_MS = 24 * 60 * 60 * 1000
export const AI_AUTO_TASK_PREFLIGHT_RETRY_MS = 10 * 60 * 1000

// Built-in providers with a discovery path, in round-robin order. The cron
// appends enabled custom providers to this list at runtime.
export const ROUND_ROBIN_PROVIDERS: readonly string[] = [
  'GEMINI', 'ANTHROPIC', 'OPENAI', 'GROQ', 'OPENROUTER', 'DEEPINFRA',
  'TOGETHER', 'UNOROUTER', 'RELAYROUTER', 'TOPTOOLS', 'ALBORIHI',
  'MISTRAL', 'CLOUDFLARE', 'APINEX', 'OXION', 'OPENAI_COMPAT', 'ZAI',
]

export interface AutoRefreshStore {
  // Sample at recovery time, independently of the discovery/probe timestamp.
  decisionNow?(): number
  read(keys: string[]): Promise<Record<string, string>>
  write(key: string, value: string): Promise<void>
  compareAndSet?(key: string, expected: string, value: string): Promise<boolean>
  // Pending recovery requires compareAndSet, never an unconditional delete.
  delete?(key: string): Promise<void>
}

export interface DiscoveryResult {
  autoCapabilities?: Record<string, ModelCapability>
  provider: string
  models: string[]
  discoveryOk: boolean
  sourceCount?: number
  lastError?: string
  retired?: string[]
  renamed?: Record<string, string>
}

export interface LastRefreshState {
  lastProvider?: string
  lastRunAt?: number
  results?: Record<string, { discoveryOk: boolean; models: number; at: number; lastError?: string }>
}

export function parseLastRefreshState(raw: unknown): LastRefreshState {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw || 'null') : raw
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const record = value as Record<string, unknown>
    const results = record.results && typeof record.results === 'object' && !Array.isArray(record.results)
      ? (record.results as Record<string, { discoveryOk: boolean; models: number; at: number; lastError?: string }>)
      : undefined
    return {
      lastProvider: typeof record.lastProvider === 'string' ? record.lastProvider : undefined,
      lastRunAt: Number.isFinite(Number(record.lastRunAt)) ? Number(record.lastRunAt) : undefined,
      results,
    }
  } catch {
    return {}
  }
}

// Next provider in the rotation: the one after lastProvider, wrapping
// around. Unknown/missing lastProvider starts at the head of the list.
export function pickNextRefreshProvider(providers: readonly string[], state: LastRefreshState): string {
  const list = providers.length ? [...providers] : [...ROUND_ROBIN_PROVIDERS]
  const lastIndex = list.findIndex((p) => p.toUpperCase() === String(state.lastProvider || '').toUpperCase())
  return list[(lastIndex + 1) % list.length]
}

export function probeCapabilityKey(provider: string): string {
  return `${AI_AUTO_CAPABILITY_PROBES_KEY_PREFIX}${String(provider || '').toUpperCase()}`
}

type RawQueryClient = {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
}

// Same claim pattern as claimAiHealthRun (ai-health.ts): one winner per
// hour, so overlapping Vercel invocations never double-spend quota.
export async function claimAiAutoRefreshRun(client: RawQueryClient = db, nowMs = Date.now()): Promise<boolean> {
  const cutoffMs = nowMs - AI_AUTO_REFRESH_INTERVAL_MS
  const rows = await client.$queryRawUnsafe<Array<{ key: string }>>(
    `INSERT INTO "Setting" ("key", "value", "updatedAt")
     VALUES ('AI_AUTO_REFRESH_LAST_RUN', $1, CURRENT_TIMESTAMP)
     ON CONFLICT ("key") DO UPDATE
       SET "value" = EXCLUDED."value", "updatedAt" = CURRENT_TIMESTAMP
     WHERE CASE
       WHEN "Setting"."value" ~ '^[0-9]+$' THEN "Setting"."value"::bigint
       ELSE 0
     END < $2
     RETURNING "key"`,
    String(nowMs),
    cutoffMs,
  )
  return rows.length > 0
}

export const __testAiAutoRefreshClaimConstants = { AI_AUTO_REFRESH_LAST_RUN_KEY, AI_AUTO_REFRESH_INTERVAL_MS }

export async function claimAiAutoTaskBootstrapRun(client: RawQueryClient = db, nowMs = Date.now()): Promise<boolean> {
  const rows = await client.$queryRawUnsafe<Array<{ key: string }>>(
    `INSERT INTO "Setting" ("key", "value", "updatedAt")
     VALUES ('AI_AUTO_TASK_BOOTSTRAP_LAST_RUN', $1, CURRENT_TIMESTAMP)
     ON CONFLICT ("key") DO UPDATE
       SET "value" = EXCLUDED."value", "updatedAt" = CURRENT_TIMESTAMP
     WHERE CASE
       WHEN "Setting"."value" ~ '^[0-9]+$' THEN "Setting"."value"::bigint
       ELSE 0
     END < $2
     RETURNING "key"`,
    String(nowMs),
    nowMs - AI_AUTO_TASK_BOOTSTRAP_COOLDOWN_MS,
  )
  return rows.length > 0
}

// A per-purpose, cross-instance lease prevents two concurrent first tasks
// from spending the same probe quota. Values are parameters, never SQL text.
export async function claimAiAutoTaskPreflightRun(purpose: string, client: RawQueryClient = db, nowMs = Date.now()): Promise<boolean> {
  if (!AUTO_PURPOSES.includes(purpose as typeof AUTO_PURPOSES[number])) return false
  const key = `${AI_AUTO_TASK_PREFLIGHT_KEY_PREFIX}CLAIM:${purpose}`
  const rows = await client.$queryRawUnsafe<Array<{ key: string }>>(
    `INSERT INTO "Setting" ("key", "value", "updatedAt")
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT ("key") DO UPDATE
       SET "value" = EXCLUDED."value", "updatedAt" = CURRENT_TIMESTAMP
     WHERE CASE
       WHEN "Setting"."value" ~ '^[0-9]+$' THEN "Setting"."value"::bigint
       ELSE 0
     END < $3
     RETURNING "key"`,
    key, String(nowMs), nowMs - AI_AUTO_TASK_PREFLIGHT_RETRY_MS,
  )
  return rows.length > 0
}

export type PreflightVerdict = { provider: string; model: string; pass: boolean; available: boolean; latencyMs: number }
export type PreflightSnapshot = { at: number; kind: ProbeKind; verdicts: PreflightVerdict[]; consecutiveFailures?: number }

export function taskPreflightKey(purpose: string): string {
  return `${AI_AUTO_TASK_PREFLIGHT_KEY_PREFIX}${purpose}`
}

// The hourly cron and first-task preflight share a single REAL, pinned
// provider/model call. The OCR answer is only present in the raster PNG;
// skipAutoSelection prevents probes recursively triggering preflights.
async function callPinnedProbe(input: ProbeCallInput & { provider: string; model: string }, timeoutMs: number, maxOutputTokens: number) {
  try {
    const attachments = input.kind === 'ocr' && input.planted
      ? [{ mimeType: 'image/png', base64: (await (await import('sharp')).default(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="820" height="240"><rect width="100%" height="100%" fill="white"/><text x="40" y="140" font-family="sans-serif" font-size="37" fill="black">${input.planted.replace(/[^A-Za-z0-9-]/g, '')}</text></svg>`)).png().toBuffer()).toString('base64') }]
      : undefined
    const { textAiCompleteWithMetadata } = await import('./text-ai')
    const purpose = input.kind === 'ocr' ? 'VISION' : input.kind === 'long-context' ? 'LONG_CONTEXT' : input.purpose || 'CHAT'
    const result = await textAiCompleteWithMetadata({
      history: [{ role: 'user', text: input.prompt }],
      purpose,
      // Count probe usage separately even when its response fails validation.
      taskType: `AUTO_PROBE_${purpose}`,
      system: 'Answer the prompt exactly as instructed, with nothing else.',
      restrictToModels: [{ provider: input.provider as Exclude<TextAiProvider, 'AUTO'>, model: input.model }],
      skipAutoSelection: true,
      deadlineMs: Date.now() + timeoutMs,
      attachments,
      json: input.kind === 'json',
      maxOutputTokens,
      timeoutMs,
    })
    if (result.provider !== input.provider || result.model !== input.model) return { text: '', ok: false, error: 'PROBE_MODEL_MISMATCH' }
    return { text: result.text, ok: true }
  } catch (error: any) {
    if (error?.code === 'AI_PROBE_NOT_FREE') return { text: '', ok: false, policyBlocked: true }
    return { text: '', ok: false, status: Number(error?.status) || undefined, retryAt: Number(error?.retryAt) || undefined, error: String(error?.message || 'PROBE_CALL_FAILED').slice(0, 120) }
  }
}

// Preserve the hourly cron's existing allowance; keep first tasks faster.
export const callPinnedAutoProbeModel: ProbeCallFn = (input) => callPinnedProbe(input, 5_000, 128)
export const callFastAutoProbeModel: ProbeCallFn = (input) => callPinnedProbe(input, 2_000, 128)

export function taskProbe(purpose: TextAiPurpose, seed?: number): ProbeCallInput {
  if (purpose === 'VISION') return { ...buildOcrProbe(Math.random().toString(36).slice(2, 10).toUpperCase()), purpose }
  // Short retrieval smoke test, not a full 64k-token stress test.
  const probe = purpose === 'LONG_CONTEXT' ? buildLongContextProbe(8_000, seed) : buildTextProbe(purpose)
  return { ...probe, purpose }
}

export function parseTaskPreflight(raw: string): PreflightSnapshot | null {
  try {
    const parsed = JSON.parse(raw || 'null') as PreflightSnapshot
    if (!parsed || !Number.isFinite(parsed.at) || parsed.at <= 0 || parsed.at > 8.64e15 || !Array.isArray(parsed.verdicts)
      || !['json', 'ocr', 'long-context', 'text'].includes(parsed.kind)) return null
    return parsed
  } catch { return null }
}

// An old successful JSON challenge is stronger than plain text evidence.
// Its failed format challenge is not a failed ordinary text response;
// leave active operational readiness blocks and the existing lease intact.
function compatibleTaskSnapshot(snapshot: PreflightSnapshot | null, purpose?: string): PreflightSnapshot | null {
  if (!purpose || purpose === 'VISION' || purpose === 'LONG_CONTEXT' || snapshot?.kind !== 'json') return snapshot
  const verdicts = snapshot.verdicts.filter(row => row.pass)
  return verdicts.length ? { ...snapshot, verdicts, consecutiveFailures: 0 } : null
}

export function orderByTaskPreflight(
  candidates: AutoCandidate[], snapshot: PreflightSnapshot | null,
  lastSuccess?: { provider: string; model: string; at: string } | null,
  purpose?: typeof AUTO_PURPOSES[number],
): AutoCandidate[] {
  snapshot = compatibleTaskSnapshot(snapshot, purpose)
  if (!snapshot && !lastSuccess) return candidates
  const now = Date.now()
  const at = Date.parse(lastSuccess?.at || '')
  const freshSuccess = at <= now && now - at < AI_AUTO_TASK_PREFLIGHT_VALID_MS
  const verdicts = new Map((snapshot?.verdicts || []).map(item => [`${item.provider}:${item.model}`, item]))
  const status = { worked: 0, passed: 1, untested: 2, failed: 3 }
  return candidates.map((item): AutoCandidate => {
    const verdict = verdicts.get(`${item.provider}:${item.model}`)
    const worked = freshSuccess && lastSuccess?.provider === item.provider && lastSuccess.model === item.model
    // Readiness is shared across purposes. A different task succeeding
    // cannot erase this task's failed check.
    if (snapshot && verdict && !verdict.pass && item.readiness?.state === 'READY') {
      const rechecked = purpose ? (item.readiness.checks?.[purpose] || 0) > snapshot.at
        : item.readiness.at > snapshot.at && (item.readiness.source === 'probe' || (worked && at > snapshot.at))
      if (!rechecked) return { ...item, availability: 'failed' }
      return worked && at > snapshot.at ? { ...item, availability: 'worked' } : item
    }
    if (worked && (!verdict || verdict.pass || at > (snapshot?.at || 0))) return { ...item, availability: 'worked' }
    return verdict ? { ...item, availability: verdict.pass ? 'passed' : 'failed' } : item
  }).sort((a, b) => status[a.availability || 'untested'] - status[b.availability || 'untested'])
}

export interface TaskPreflightInput {
  maxModels?: number
  renewMissingEvidence?: boolean
  store: AutoRefreshStore
  purpose: string
  candidates: AutoCandidate[] // Already filtered by paid/quota/verifier constraints.
  callModel: ProbeCallFn
  claim?: (purpose: string) => Promise<boolean>
  keyScopeForProvider?: (provider: string) => string | undefined
  nowMs?: number
  timeoutMs?: number
}

// At most TWO live, pinned calls on the first task per purpose (one per
// provider where possible). Success is reused for a day, across tasks and
// Vercel workers. Transient failures retry after a 10-minute lease; normal
// requests incur zero calls. Sorting never admits excluded candidates.
export async function preflightAutoCandidatesForTask(input: TaskPreflightInput): Promise<AutoCandidate[]> {
  let candidates = input.candidates.filter(item => isTrialCostTier(item.costTier) && !clearObsoleteCostReason(item.excludedReason)).map(item => ({ ...item, excludedReason: clearObsoleteCostReason(item.excludedReason) }))
  if (!AUTO_PURPOSES.includes(input.purpose as typeof AUTO_PURPOSES[number]) || !candidates.length) return candidates
  const nowMs = input.nowMs ?? Date.now()
  const key = taskPreflightKey(input.purpose)
  const purpose = input.purpose as TextAiPurpose
  const pending = noModelPendingKey(purpose)
  const rows = await input.store.read([key, pending])
  let saved = compatibleTaskSnapshot(parseTaskPreflight(rows[key] || ''), purpose)
  const scopeFor = input.keyScopeForProvider
  if (scopeFor) {
    // A saved pass is an ordering hint, never a replacement for the
    // corresponding task proof on this key set. Respect active blocks too.
    const scoped = candidates.map(c => ({ ...c, keyScope: scopeFor(c.provider) }))
    const records = await loadVerdicts(input.store, scoped, nowMs)
    const ready = new Set<string>()
    candidates = candidates.filter((c, index) => {
      if (!scoped[index].keyScope) return false
      const record = readinessForTask(records.get(readinessKey(c)), purpose, nowMs)
      if (record?.state === 'READY') ready.add(readinessKey(c))
      return !record || record.state === 'READY'
    })
    if (!candidates.length) return []
    if (saved?.verdicts.some(v => v.pass)) {
      const verdicts = saved.verdicts.filter(v => !v.pass || ready.has(readinessKey(v)))
      // Losing the only pass is not a failed round. The existing lease
      // still limits retries, including after a key or catalog change.
      saved = verdicts.some(v => v.pass) ? { ...saved, verdicts } : null
    }
  }
  const available = new Set(candidates.map((item) => `${item.provider}:${item.model}`))
  const passedStillEligible = saved?.verdicts.some((item) => item.pass && available.has(`${item.provider}:${item.model}`)) || false
  // Exponential backoff if an entire pool is down: 10, 20, 40 ... up
  // to 6h. A new candidate can be explored at the next allowed check.
  const failures = Math.max(0, Math.min(8, Number(saved?.consecutiveFailures) || 0))
  const retryMs = Math.min(6 * 60 * 60 * 1000, AI_AUTO_TASK_PREFLIGHT_RETRY_MS * 2 ** Math.max(0, failures - 1))
  const validFor = passedStillEligible ? AI_AUTO_TASK_PREFLIGHT_VALID_MS : retryMs
  if (saved && !(input.renewMissingEvidence && saved.verdicts.some(v => v.pass)) && nowMs >= saved.at && nowMs - saved.at < validFor) return orderByTaskPreflight(candidates, saved)
  if (!(await (input.claim || claimAiAutoTaskPreflightRun)(input.purpose))) {
    return saved && nowMs - saved.at < AI_AUTO_TASK_PREFLIGHT_VALID_MS
      ? orderByTaskPreflight(candidates, saved) : candidates
  }

  const chosen: AutoCandidate[] = []
  const limit = Math.max(0, Math.min(2, Math.floor(input.maxModels ?? 2)))
  const seenProviders = new Set<string>()
  const passedBefore = new Set((saved?.verdicts || []).filter((item) => item.pass).map((item) => `${item.provider}:${item.model}`))
  const failedBefore = new Set((saved?.verdicts || []).filter((item) => !item.pass).map((item) => `${item.provider}:${item.model}`))
  const candidatePool = [
    ...candidates.filter((item) => passedBefore.has(`${item.provider}:${item.model}`)).slice(0, 1),
    ...candidates.filter((item) => !passedBefore.has(`${item.provider}:${item.model}`) && !failedBefore.has(`${item.provider}:${item.model}`)),
    ...candidates.filter((item) => passedBefore.has(`${item.provider}:${item.model}`)).slice(1),
    ...candidates.filter((item) => failedBefore.has(`${item.provider}:${item.model}`)),
  ]
  for (const item of candidatePool) {
    if (chosen.length >= limit) break
    if (!seenProviders.has(item.provider)) { chosen.push(item); seenProviders.add(item.provider) }
  }
  for (const item of candidatePool) {
    if (chosen.length >= limit) break
    if (!chosen.includes(item)) chosen.push(item)
  }
  const probe = taskProbe(purpose)
  const timeoutMs = Math.max(1000, Math.min(8_000, input.timeoutMs ?? 6_500))
  const probeResults = await Promise.all(chosen.map(async ({ provider, model }): Promise<PreflightVerdict | null> => {
    const started = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const keyScope = input.keyScopeForProvider?.(provider)
    try {
      const result = await Promise.race([
        input.callModel({ ...probe, provider, model }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('PROBE_TIMEOUT')), timeoutMs) }),
      ])
      if (result.policyBlocked) return null
      const pass = evaluateProbeResponse(probe.kind, result, probe).pass
      const state = result.ok ? (pass ? 'READY' : undefined) : failureState(result.status, result.error)
      if (state) await saveVerdict(input.store, { provider, model, keyScope }, {
        ...verdict(state, 'probe', nowMs, result.retryAt ? result.retryAt - nowMs : undefined, undefined, result.ok ? undefined : { status: result.status, detail: result.error }),
        ...(pass ? { checks: { [input.purpose]: nowMs } } : {}),
      })
      return { provider, model, pass, available: result.ok, latencyMs: Date.now() - started }
    } catch (error) {
      const status = Number((error as { status?: number })?.status) || undefined
      const state = failureState(status, String(error))
      if (state) await saveVerdict(input.store, { provider, model, keyScope }, verdict(state, 'probe', nowMs, undefined, undefined, { status, detail: String(error) }))
      return { provider, model, pass: false, available: false, latencyMs: Date.now() - started }
    } finally { if (timer) clearTimeout(timer) }
  }))
  const verdicts = probeResults.filter((item): item is PreflightVerdict => item !== null)
  // A local refusal (e.g. changed cost evidence) is not a failed model
  // check and cannot create artificial provider/task failure evidence.
  if (!verdicts.length) return orderByTaskPreflight(candidates, saved)
  // Keep negative evidence from earlier bounded rounds so the next round
  // explores untested providers/models rather than paying for the same two.
  // Old passes are NOT rolled forward as fresh evidence.
  const sampled = new Set(verdicts.map((item) => `${item.provider}:${item.model}`))
  const oldFailures = nowMs - (saved?.at || 0) < 6 * 60 * 60 * 1000
    ? (saved?.verdicts || []).filter((item) => !item.pass && !sampled.has(`${item.provider}:${item.model}`)) : []
  const allVerdicts = [...verdicts, ...oldFailures].slice(0, 64)
  const snapshot: PreflightSnapshot = {
    at: nowMs, kind: probe.kind, verdicts: allVerdicts,
    consecutiveFailures: verdicts.some((item) => item.pass) ? 0 : failures + 1,
  }
  await input.store.write(key, JSON.stringify(snapshot))
  if (rows[pending] && verdicts.some(v => v.pass)) {
    await clearRecoveredPending(input.store, [purpose], rows)
  }
  return orderByTaskPreflight(candidates, snapshot)
}

export interface RunAutoRefreshInput {
  store: AutoRefreshStore
  // Defaults to text-ai refreshDiscoveryForProvider (real /models fetch).
  discover?: (provider: string) => Promise<DiscoveryResult>
  // Probe call for the refresh run. When omitted, probes are skipped and
  // the run only refreshes discovery. Production passes a router call
  // pinned to one model (see the cron route); tests inject a stub.
  callModel?: ProbeCallFn
  probeProviders?: string[]
  probeKinds?: ProbeKind[]
  probeModelsPerRun?: number
  probeTimeoutMs?: number
  // The catalog is already in the text-router cache after discover().
  // Read its provider-declared capabilities without another network call.
  capabilitiesForProvider?: (provider: string) => Promise<Record<string, ModelCapability>>
  rankAfterRefresh?: boolean
  providers?: readonly string[]
  // Reconciliation inputs (defaults: empty — warnings only, never writes).
  // Stage refs carry their provider so only refs for the refreshed
  // provider are compared against its catalog.
  hardcodedModels?: (provider: string) => string[]
  adminChosenModel?: (provider: string) => Promise<string | undefined> | string | undefined
  stageProfileModels?: Array<{ provider: string; model: string }>
  nowMs?: number
}

export interface RunAutoRefreshResult {
  provider: string
  discoveryOk: boolean
  models: string[]
  modelCount: number
  sourceCount?: number
  lastError?: string
  retired: string[]
  renamed: Record<string, string>
  warnings: ReferenceWarning[]
  probes: ProbeResult[]
  probedModels: string[]
  skippedProbeModels: string[]
  rankedPurposes?: string[]
}

function parseRecord(raw: unknown): Record<string, any> {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
  } catch { return {} }
}

// A changed provider replaces only its own entries. Other providers keep
// their most recent known-good scores until their round-robin turn arrives.
// First-pass limits belong to execution. Preserve every discovered reserve.
export function mergeProviderRanking(previous: AutoCandidate[], provider: string, fresh: AutoCandidate[]): AutoCandidate[] {
  const retained = previous.filter((item) => item.provider !== provider)
  const combined = [...retained, ...fresh]
  combined.sort((a, b) => {
    if (!!a.excludedReason !== !!b.excludedReason) return a.excludedReason ? 1 : -1
    return (b.score ?? 0) - (a.score ?? 0) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model)
  })
  return combined
}

// All ranking writers merge the latest value. This avoids replacing a
// concurrent provider's entries (or a newer scoped cost observation) with
// an old snapshot. Production stores provide compareAndSet.
async function updateRanking(store: AutoRefreshStore, key: string, update: (raw: string) => string | undefined): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = (await store.read([key]))[key] || ''
    const next = update(raw)
    if (next === undefined || next === raw) return false
    if (!store.compareAndSet) { await store.write(key, next); return true }
    if (await store.compareAndSet(key, raw, next)) return true
  }
  return false
}

// Manual health checked a single existing inventory model. Do not replace
// its provider's other entries, invent a purpose ranking, or touch the
// full-ranking computedAt. Only real catalog pricing is persisted here;
// task qualification remains the independent scoped readiness contract.
export async function persistObservedRankingCost(args: {
  store: AutoRefreshStore; provider: string; model: string; observedAt: number; scope: string; capability: ModelCapability
}): Promise<boolean> {
  const { store, provider, model, observedAt, scope, capability } = args
  if (!store.compareAndSet) return false
  const positive = capability.costTier === 'free' &&
    (capability.costEvidence === 'zero_price' || capability.costEvidence === 'free_flag')
  let canProbe = positive
  for (const purpose of AUTO_PURPOSES) {
    const key = autoRankingKey(purpose)
    let found = false, blocked = false
    const written = await updateRanking(store, key, raw => {
      const payload = parseRecord(raw)
      const previous = parseAutoRanking(raw)
      const row = previous.find(candidate => candidate.provider === provider && candidate.model === model)
      found = !!row
      blocked = false
      if (!row) return
      const previousAt = row.costObservedAt ?? Date.parse(String(payload.computedAt || ''))
      // A newer full ranking or scoped observation cannot be overwritten
      // by a slower catalog request. Ties retain negative over positive.
      if (Number.isFinite(previousAt) && (previousAt > observedAt ||
        (previousAt === observedAt && positive && row.costEvidence === 'unverified'))) { blocked = true; return }
      const paid = row.costTier === 'paid' || capability.costTier === 'paid'
      const costTier = paid ? 'paid' : positive ? 'free' : 'unknown'
      blocked = costTier !== 'free'
      const next: AutoCandidate = { ...row, costTier, costObservedAt: observedAt, costScope: scope,
        costEvidence: costTier === 'free' ? capability.costEvidence : !positive && capability.costTier !== 'paid' ? 'unverified' : undefined }
      if (costTier === 'free' && ['COST_NOT_PROVEN', 'COST_UNKNOWN'].includes(next.excludedReason || '')) delete next.excludedReason
      // The old free task proof cannot silently authorize a newly paid
      // path. Leave the normal full refresh to re-evaluate paid policy.
      if (costTier === 'paid' && row.costTier !== 'paid' && !next.excludedReason) next.excludedReason = 'PAID_BLOCKED'
      // Keep all stored fields on unrelated candidates and the old ranking
      // timestamp, including legacy bare arrays.
      let original: unknown
      try { original = JSON.parse(raw) } catch { return }
      const candidates = Array.isArray(original) ? original : payload.candidates
      if (!Array.isArray(candidates)) return
      const merged = candidates.map(item => typeof item?.provider === 'string' && item.provider.toUpperCase() === provider && item.model === model
        ? { ...item, costTier: next.costTier, costEvidence: next.costEvidence, costScope: scope, costObservedAt: observedAt,
          excludedReason: next.excludedReason } : item)
      return JSON.stringify(Array.isArray(original) ? merged : { ...payload, candidates: merged })
    })
    // A losing/stale positive observation must not proceed to generation
    // after a concurrent newer negative catalog or failed write.
    if (found && (blocked || !written)) canProbe = false
  }
  return canProbe
}

// The administrator's existing priced catalog can only refine UNKNOWN
// price in an already stored CHAT row. No readiness, new candidate, other
// purpose or ranking timestamp is written. One CAS per successful batch.
export async function persistExistingChatZeroPrice(args: {
  store: AutoRefreshStore; provider: string; scope: string; observedAt: number; models: readonly string[]
  currentModels: () => Promise<ReadonlySet<string> | null>
}): Promise<boolean> {
  const { store, provider, scope, observedAt } = args
  const fresh = () => Number.isSafeInteger(observedAt) && observedAt > 0 && Date.now() >= observedAt &&
    Date.now() - observedAt < 60_000
  if (!store.compareAndSet || provider !== 'OPENROUTER' || !/^[a-f0-9]{64}$/.test(scope) || !fresh()) return false
  const observed = new Set(args.models)
  const key = autoRankingKey('CHAT')
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = (await store.read([key]))[key]
    if (!raw) return false
    let payload: unknown
    try { payload = JSON.parse(raw) } catch { return false }
    const object = !Array.isArray(payload) && payload && typeof payload === 'object' ? payload as Record<string, unknown> : null
    const candidates = Array.isArray(payload) ? payload : object?.candidates
    if (!Array.isArray(candidates)) return false
    const current = await args.currentModels()
    if (!current || !fresh()) return false
    const computedAt = Date.parse(String(object?.computedAt || ''))
    const parsed = new Map(parseAutoRanking(raw).filter(row => row.provider === provider).map(row => [row.model, row]))
    const frequencies = new Map<string, number>()
    for (const candidate of candidates) {
      const id = typeof candidate?.provider === 'string' && candidate.provider.toUpperCase() === provider &&
        typeof candidate.model === 'string' ? candidate.model.toLowerCase() : ''
      if (id) frequencies.set(id, (frequencies.get(id) || 0) + 1)
    }
    let changed = false
    const merged = candidates.map(item => {
      if (typeof item?.provider !== 'string' || item.provider.toUpperCase() !== provider ||
          typeof item.model !== 'string' || frequencies.get(item.model.toLowerCase()) !== 1 ||
          !observed.has(item.model) || !current.has(item.model)) return item
      const candidate = parsed.get(item.model)
      if (!candidate || candidate.costTier || !['COST_UNKNOWN', 'COST_NOT_PROVEN'].includes(candidate.excludedReason || '')) return item
      // A newer or same-time observation wins; malformed explicit scope or
      // timestamp is not evidence we can repair. Unscoped legacy rows use
      // the original ranking time, never this catalog's completion time.
      if (item.costScope !== undefined && (!candidate.costScope || !candidate.costObservedAt)) return item
      if (item.costObservedAt !== undefined && !candidate.costObservedAt) return item
      const previousAt = candidate.costObservedAt ?? computedAt
      if (!Number.isFinite(previousAt) || previousAt >= observedAt) return item
      const next = { ...item, costTier: 'free', costEvidence: 'zero_price', costScope: scope, costObservedAt: observedAt }
      delete next.excludedReason
      changed = true
      return next
    })
    if (!changed || !fresh()) return false
    const next = JSON.stringify(Array.isArray(payload) ? merged : { ...object, candidates: merged })
    if (await store.compareAndSet(key, raw, next)) return true
  }
  return false
}

const AUTO_COST_KEYS = ['AI_PAID_USAGE_MODE', 'AI_PROVIDER_TIERS', 'AI_PROVIDER_TIER_OPENAI_COMPAT', 'AI_PAID_MODELS']

async function refreshCostPolicy(rows: Record<string, string>, provider: string) {
  const value = (key: string) => rows[key] || process.env[key] || ''
  const { parseProviderTiers } = await import('./text-ai')
  const tiers: Record<string, string | undefined> = parseProviderTiers(value('AI_PROVIDER_TIERS'))
  const paid = new Set(value('AI_PAID_MODELS').toLowerCase().split(/[\n,]+/).map(item => item.trim()))
  return (model: string, capability?: ModelCapability | null) =>
    autoCostTier({ provider, model, costTier: capability?.costTier, costEvidence: capability?.costEvidence }, tiers[provider], paid, value('AI_PROVIDER_TIER_OPENAI_COMPAT'))
}

// Discovery can rank a model before any task proof exists. Revisit only
// pending purposes, using the same read-only admission checks as the dashboard.
async function clearRecoveredPending(store: AutoRefreshStore, purposes: TextAiPurpose[], initial: Record<string, string>) {
  if (!purposes.length || !store.compareAndSet) return
  try {
    const keys = purposes.map(autoRankingKey)
    const rows = await store.read(keys)
    const pools = purposes.map(purpose => ({
      purpose, candidates: parseAutoRanking(rows[autoRankingKey(purpose)]).filter(c => !clearObsoleteCostReason(c.excludedReason)),
    }))
    const inventory = pools.flatMap(pool => pool.candidates)
    if (!inventory.length) return
    const { textAiAutoMonitoringPolicy } = await import('./text-ai')
    const policy = await textAiAutoMonitoringPolicy(inventory)
    const clock = () => store.decisionNow?.() ?? Date.now()
    const admittedScope = (current: typeof policy, c: AutoCandidate, purpose: TextAiPurpose) => {
      const { costTier, keyScope, excludedReason } = current.inspect(c, purpose)
      if (excludedReason || !autoTierOrder(current.paidMode, false).includes(costTier) ||
          (costTier === 'paid' && !current.budgetAvailable)) return
      return keyScope
    }
    const admitted = pools.map(({ purpose, candidates }) => ({
      purpose,
      candidates: candidates.flatMap(c => {
        const keyScope = admittedScope(policy, c, purpose)
        return keyScope ? [{ ...c, keyScope }] : []
      }),
    }))
    const records = await loadVerdicts(store, admitted.flatMap(pool => pool.candidates), clock())
    for (const { purpose, candidates } of admitted) {
      const pending = noModelPendingKey(purpose)
      const ranking = autoRankingKey(purpose)
      const check = taskPreflightKey(purpose)
      const possible = candidates.filter(c => records.get(readinessKey(c))?.state === 'READY')
      if (!initial[pending] || !possible.length) continue
      // Refresh policy after reading proof: keys or health can change during
      // that read. Retain the report if evidence changes during policy lookup.
      const keys = [pending, ranking, check, ...possible.map(readinessKey)]
      const latest = await store.read(keys)
      if (latest[pending] !== initial[pending] || latest[ranking] !== rows[ranking]) continue
      const current = await textAiAutoMonitoringPolicy(possible)
      const confirmed = await store.read(keys)
      if (keys.some(k => latest[k] !== confirmed[k])) continue
      const snapshot = parseTaskPreflight(latest[check] || '')
      const now = clock()
      if (!Number.isFinite(now)) continue
      const fresh = snapshot && now >= snapshot.at && now - snapshot.at < AI_AUTO_TASK_PREFLIGHT_VALID_MS ? snapshot : null
      const eligible = possible.flatMap(c => {
        if (admittedScope(current, c, purpose) !== c.keyScope) return []
        const proof = readVerdict(latest[readinessKey(c)], now, c.keyScope)
        const readiness = readinessForTask(proof, purpose, now)
        return readiness?.state === 'READY' ? [{ ...c, readiness }] : []
      })
      const ordered = orderByTaskPreflight(eligible, fresh, null, purpose)
      const decision = clock()
      if (!Number.isFinite(decision) || decision < now ||
          !ordered.some(c => c.availability !== 'failed' && readinessForTask(c.readiness, purpose, decision)?.state === 'READY')) continue
      // CAS guards the report only. The policy and evidence are separate reads.
      await store.compareAndSet(pending, initial[pending], '')
    }
  } catch { /* Diagnostic recovery cannot fail a refresh or a successful preflight. */ }
}

async function computeAndPersistRankings(args: {
  store: AutoRefreshStore
  provider: string
  models: string[]
  capabilities: Record<string, ModelCapability>
  nowMs: number
  observationStartedAt?: number
}): Promise<string[]> {
  const { store, provider, models, capabilities, nowMs } = args
  if (!models.length) return []
  const rankingKeys = AUTO_PURPOSES.map(autoRankingKey)
  const statsKeys = models.flatMap((model) => [
    `AI_MODEL_STATS:${provider}:${model}`,
    `AI_MODEL_HEALTH:${provider}:${model}`,
    ...AUTO_PURPOSES.map((purpose) => `AI_MODEL_STATS:${purpose}:${provider}:${model}`),
  ])
  const rows = await store.read([...rankingKeys, ...statsKeys, ...AUTO_COST_KEYS, ...AUTO_PURPOSES.map(noModelPendingKey)])
  const pending: TextAiPurpose[] = []
  const policy = await refreshCostPolicy(rows, provider)
  const keyState = await import('./text-ai').then(m => m.textAiMonitoringKeyState(provider)).catch(() => undefined)
  const allowPaid = ['last_resort', 'critical_first'].includes(String(rows.AI_PAID_USAGE_MODE || process.env.AI_PAID_USAGE_MODE || '').toLowerCase())
  for (const purpose of AUTO_PURPOSES) {
    const ranked = rankModelsForTask(models.map((model) => {
      const global = parseRecord(rows[`AI_MODEL_STATS:${provider}:${model}`])
      const specific = parseRecord(rows[`AI_MODEL_STATS:${purpose}:${provider}:${model}`])
      const count = (Number(specific.success) || 0) + Object.values(specific.fail || {}).reduce((n: number, v) => n + (Number(v) || 0), 0)
      const rawStats = count >= 5 ? specific : global
      const stats = {
        ...recentAutoStats(rawStats.autoRecent, nowMs),
        success: Number(rawStats.success) || 0,
        fail: parseRecord(rawStats.fail),
        avgMs: Number(rawStats.avgMs) || 0,
        jsonOk: Number(rawStats.jsonOk) || 0,
        jsonTotal: Number(rawStats.jsonTotal) || 0,
        evidenceOk: Number(rawStats.evidenceOk) || 0,
        evidenceTotal: Number(rawStats.evidenceTotal) || 0,
      }
      const storedHealth = parseRecord(rows[`AI_MODEL_HEALTH:${provider}:${model}`])
      const health = (storedHealth.keyScope && storedHealth.keyScope !== keyState?.scope) ||
        (storedHealth.ok === false && storedHealth.keyFingerprint && !keyState?.singleKey) ? {} : storedHealth
      const capability = capabilities[model] || null
      const costTier = policy(model, capability)
      // A recent explicit provider 402 is useful negative evidence. An
      // unknown balance stays unknown; 429 only reduces the quota score.
      const noBalance = health.status === 402 && nowMs - Date.parse(String(health.checkedAt || '')) < 24 * 60 * 60_000 &&
        /balance|credit|quota|insufficient/i.test(String(health.error || ''))
      return {
        provider, model, purpose, stats,
        health: typeof health.ok === 'boolean'
          ? {
            ok: health.ok as boolean,
            latencyMs: Number(health.latencyMs) || undefined,
            checkedAt: typeof health.checkedAt === 'string' ? health.checkedAt : undefined,
            status: Number(health.status) || undefined,
            error: typeof health.error === 'string' ? health.error : undefined,
          } : null,
        capability,
        quotaState: { noBalance, rate429Count: health.status === 429 ? 1 : 0 },
        contextNeededTokens: purpose === 'LONG_CONTEXT' ? 64_000 : undefined,
        costState: { costTier, allowPaid },
      }
    }))
    const key = autoRankingKey(purpose)
    const fresh = buildAutoRankingPayload({ purpose, ranked, computedAtMs: nowMs }).candidates as AutoCandidate[]
    let combined: AutoCandidate[] = []
    const written = await updateRanking(store, key, raw => {
      const previous = parseAutoRanking(raw)
      const observationAt = args.observationStartedAt ?? nowMs
      // A refresh that started before a manual observation may finish
      // afterwards; its stale snapshot must never erase that price verdict.
      const newer = previous.filter(row => row.provider === provider && (row.costObservedAt || 0) >= observationAt)
      const retained = new Set(newer.map(row => row.model))
      const eligibleFresh = fresh.filter(row => !retained.has(row.model)).map(row => {
        const prior = previous.find(old => old.provider === provider && old.model === row.model)
        // A newly paid model was blocked because its existing proof was
        // earned for free. An ordinary paid catalog refresh cannot turn
        // that old task proof into paid authorization.
        if (prior?.costScope && prior.costTier === 'paid' && prior.excludedReason === 'PAID_BLOCKED' &&
          !(row.costTier === 'free' && (row.costEvidence === 'zero_price' || row.costEvidence === 'free_flag'))) {
          return { ...row, costTier: 'paid' as const, costEvidence: row.costTier === 'paid' ? row.costEvidence : 'unverified' as const,
            excludedReason: 'PAID_BLOCKED', costObservedAt: prior.costObservedAt, costScope: prior.costScope }
        }
        return row
      })
      combined = mergeProviderRanking(previous, provider, [...eligibleFresh, ...newer])
      return JSON.stringify({ purpose, computedAt: new Date(nowMs).toISOString(), candidates: combined })
    })
    if (written && rows[noModelPendingKey(purpose)]) pending.push(purpose)
  }
  await clearRecoveredPending(store, pending, rows)
  return [...AUTO_PURPOSES]
}

async function defaultDiscover(provider: string, preserveDbError = false): Promise<DiscoveryResult> {
  const textAi = await import('./text-ai')
  return textAi.refreshDiscoveryForProvider(provider, true, preserveDbError)
}

export interface AutoTaskBootstrapInput {
  store: AutoRefreshStore
  providers: readonly string[]
  claim?: () => Promise<boolean>
  discover?: (provider: string) => Promise<DiscoveryResult>
  capabilitiesForProvider?: (provider: string) => Promise<Record<string, ModelCapability>>
  nowMs?: number
  timeBudgetMs?: number
  // Checkpointed jobs only: a classified database connection error is not
  // a failed provider, an empty pool or a partial success. Other callers
  // keep the historical best-effort summary.
  preserveDbConnectionError?: boolean
}

export interface AutoTaskBootstrapResult {
  claimed: boolean
  scanned: string[]
  ranked: string[]
  failed: string[]
}

// First actual task with an empty auto ranking: discover configured providers
// in a bounded, three-way catalog scan, then persist their purpose rankings.
// This discovery step itself makes no synthetic calls. The router invokes
// preflightAutoCandidatesForTask after filtering the discovered ranking;
// future tasks reuse the saved live evidence and stable pin.
export async function bootstrapAutoRankingsForTask(input: AutoTaskBootstrapInput): Promise<AutoTaskBootstrapResult> {
  const providers = [...new Set(input.providers.map((item) => String(item || '').toUpperCase()).filter(Boolean))]
  const summary: AutoTaskBootstrapResult = { claimed: false, scanned: [], ranked: [], failed: [] }
  const claimNowMs = Date.now()
  if (!providers.length || !(await (input.claim || (() => claimAiAutoTaskBootstrapRun(db, claimNowMs)))())) return summary
  summary.claimed = true
  const preserveDbError = input.preserveDbConnectionError === true
  const discover = input.discover || ((provider: string) => defaultDiscover(provider, preserveDbError))
  const timeBudgetMs = Math.max(1000, Math.min(15_000, input.timeBudgetMs ?? 10_000))
  const deadline = Date.now() + timeBudgetMs
  let index = 0
  let rankWrites: Promise<void> = Promise.resolve()
  // First classified connection error wins. In-flight workers and the
  // serialized write chain are still awaited below (no unhandled
  // rejection, no write landing after this call returns), but nothing
  // new is started or ranked once it is known.
  let dbError: unknown
  const captureDbError = (error: unknown) => {
    if (!preserveDbError || !dbConnectionErrorCode(error)) return false
    dbError ??= error
    return true
  }

  const worker = async () => {
    while (!dbError && index < providers.length && Date.now() < deadline) {
      const provider = providers[index++]
      summary.scanned.push(provider)
      let timer: ReturnType<typeof setTimeout> | undefined
      const observationStartedAt = input.nowMs ?? Date.now()
      let discovery: DiscoveryResult | null = null
      try {
        discovery = await Promise.race([
          discover(provider),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('CATALOG_TIMEOUT')), Math.min(4000, Math.max(1000, deadline - Date.now()))) }),
        ])
      } catch (error) {
        // CATALOG_TIMEOUT and ordinary provider failures stay failures.
        if (!captureDbError(error)) summary.failed.push(provider)
      } finally {
        if (timer) clearTimeout(timer)
      }
      if (dbError) return
      if (!discovery?.discoveryOk || !discovery.models.length) {
        if (!summary.failed.includes(provider)) summary.failed.push(provider)
        continue
      }
      // Discovery may run concurrently; ranking writes are serialized so
      // each provider merges with the previous one, without lost updates.
      const result = discovery
      const write = rankWrites.then(async () => {
        if (dbError) return
        const catalog = { ...await input.capabilitiesForProvider?.(provider), ...result.autoCapabilities }
        const probeKey = probeCapabilityKey(provider)
        const probes = parseRecord((await input.store.read([probeKey]))[probeKey])
        const capabilities = Object.fromEntries(result.models.map((model) => [
          model, { ...(catalog[model] || {}), ...(probes[model] || {}) } as ModelCapability,
        ]))
        await computeAndPersistRankings({ store: input.store, provider, models: result.models, capabilities, nowMs: input.nowMs ?? Date.now(), observationStartedAt })
        summary.ranked.push(provider)
      }).catch((error) => { if (!captureDbError(error)) summary.failed.push(provider) })
      rankWrites = write
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, providers.length) }, () => worker()))
  await rankWrites
  if (dbError) {
    // Our own production claim must not turn the interruption into ten
    // minutes of BOOTSTRAP_IN_PROGRESS for the resuming checkpoint. No
    // other worker could have claimed inside that window, so clearing it
    // cannot steal a live claim. Best effort only: if the database is
    // still unreachable the original error, not this cleanup, is thrown.
    if (!input.claim) {
      try {
        // Conditional on our own claim value: even a bootstrap that ran
        // past the cooldown can never delete a successor's claim.
        await db.$executeRawUnsafe(
          'DELETE FROM "Setting" WHERE "key" = $1 AND "value" = $2',
          AI_AUTO_TASK_BOOTSTRAP_LAST_RUN_KEY, String(claimNowMs),
        )
      } catch { /* original connection error below */ }
    }
    throw dbError
  }
  return summary
}

export async function runAutoRefresh(input: RunAutoRefreshInput): Promise<RunAutoRefreshResult> {
  const nowMs = input.nowMs ?? Date.now()
  const store = input.store
  const stateRaw = (await store.read([AI_AUTO_LAST_REFRESH_KEY]))[AI_AUTO_LAST_REFRESH_KEY] || ''
  const state = parseLastRefreshState(stateRaw)
  const provider = pickNextRefreshProvider(input.providers || ROUND_ROBIN_PROVIDERS, state)
  const discover = input.discover || defaultDiscover
  const result = await discover(provider)
  const warnings = reconcileReferences({
    provider,
    discovered: result.models,
    hardcoded: input.hardcodedModels?.(provider) || [],
    retired: result.retired || [],
    adminChosen: await input.adminChosenModel?.(provider),
    stageProfileModels: (input.stageProfileModels || [])
      .filter((ref) => String(ref.provider || '').toUpperCase() === provider.toUpperCase())
      .map((ref) => ref.model),
  })
  // Probes are enabled by the cron for every configured provider and
  // capped inside runCapabilityProbes; unit tests may opt into a subset.
  // The probe call is the caller's responsibility (router call pinned to
  // one model); without it, discovery still refreshes and probes report
  // nothing — a missing probe caller must never fail the refresh.
  let probes: ProbeResult[] = []
  let probedModels: string[] = []
  let skippedProbeModels: string[] = []
  const probeOptIn = (input.probeProviders || []).map((p) => p.toUpperCase())
  const catalogCapabilities: Record<string, ModelCapability> = result.models.length
    ? { ...await input.capabilitiesForProvider?.(provider), ...result.autoCapabilities } : {}
  if (input.callModel && result.discoveryOk && probeOptIn.includes(provider.toUpperCase()) && result.models.length) {
    const policy = await refreshCostPolicy(await store.read(AUTO_COST_KEYS), provider)
    // Discovery is inventory. A configured spending ceiling never prices a model.
    const keyScope = await import('./text-ai').then((m) => m.textAiProviderKeyScope?.(provider)).catch(() => undefined)
    const probePool = keyScope ? result.models.filter(model => isTrialCostTier(policy(model, catalogCapabilities[model]))) : []
    const records = await loadVerdicts(store, probePool.map(model => ({ provider, model, keyScope })), nowMs)
    const cursorKey = `${AI_AUTO_PROBE_CURSOR_KEY_PREFIX}${provider}`
    const purposeCursorKey = `${AI_AUTO_PROBE_PURPOSE_CURSOR_PREFIX}${provider}`
    const cursorRows = await store.read([cursorKey, purposeCursorKey])
    const oldCursor = Number(cursorRows[cursorKey]) || 0
    const purposeCursors = parseRecord(cursorRows[purposeCursorKey])
    const slots = [...new Set(input.probeKinds?.length ? input.probeKinds : ['json', 'ocr'])] as ProbeKind[]
    // One existing text-call slot rotates among missing task smoke checks.
    // Its cursor persists even after proof expiry, so a provider visited
    // infrequently cannot qualify CHAT forever while starving other tasks.
    const textPurposes = AUTO_PURPOSES.filter(p => p !== 'VISION' && (p !== 'LONG_CONTEXT' || !slots.includes('long-context')))
    const plans = new Map<string, { [slot in ProbeKind]?: TextAiPurpose }>()
    const desiredText = new Map<string, TextAiPurpose>()
    const size = probePool.length || 1
    const start = ((oldCursor % size) + size) % size
    const rotated = [...probePool.slice(start), ...probePool.slice(0, start)].filter(model => {
      const current = records.get(readinessKey({ provider, model }))
      if (current && current.state !== 'READY') return false
      const cap = catalogCapabilities[model]
      const missing = (purpose: TextAiPurpose) => !readinessForTask(current, purpose, nowMs) &&
        !capabilityHardFilterReason(purpose, cap) &&
        !(purpose === 'LONG_CONTEXT' && Number.isFinite(cap?.contextLength) && Number(cap.contextLength) < 64_000)
      const plan: { [slot in ProbeKind]?: TextAiPurpose } = {}
      if (slots.includes('json') && textPurposes.length) {
        const savedIndex = Math.max(0, Math.floor(Number(purposeCursors[model]) || 0)) % textPurposes.length
        for (let offset = 0; offset < textPurposes.length; offset++) {
          const purpose = textPurposes[(savedIndex + offset) % textPurposes.length]
          if (missing(purpose)) { plan.json = purpose; break }
        }
      }
      if (slots.includes('ocr') && missing('VISION')) plan.ocr = 'VISION'
      if (slots.includes('long-context') && missing('LONG_CONTEXT')) plan['long-context'] = 'LONG_CONTEXT'
      plans.set(model, plan)
      if (plan.json) desiredText.set(model, plan.json)
      return Object.keys(plan).length > 0
    })
    const probeRun = await runCapabilityProbes({
      provider,
      models: rotated,
      kinds: slots,
      probeFor: (model, slot) => {
        const purpose = plans.get(model)?.[slot]
        return purpose ? taskProbe(purpose) : null
      },
      callModel: input.callModel,
      maxModelsPerRun: input.probeModelsPerRun ?? 2,
      timeoutMs: input.probeTimeoutMs ?? 8_000,
    })
    probes = probeRun.results
    probedModels = probeRun.probedModels
    skippedProbeModels = [...result.models.filter(model => !probePool.includes(model)), ...probeRun.skipped]
    // The model cursor advances even if dispatch refused a price change.
    const last = probeRun.lastConsidered
    if (last) await store.write(cursorKey, String((probePool.indexOf(last) + 1) % size))
    // Persist only inventory-model cursors. Never increment beyond the
    // existing call budget, and rotate only when a text slot was attempted.
    for (const model of probedModels) {
      const checks = probes.filter(probe => probe.model === model)
      const attemptedText = desiredText.get(model)
      // 402/429 are global for this model/key-set even if the failed slot
      // is OCR or long-context; an image-specific unsupported error is not.
      const operational = checks.find(p => p.readiness === 'PAYMENT_REQUIRED' || p.readiness === 'QUOTA') ||
        checks.find(p => (p.kind === 'json' || p.kind === 'text') && p.readiness && p.readiness !== 'READY')
      if (!operational && attemptedText && checks.some(check => check.purpose === attemptedText)) {
        purposeCursors[model] = (textPurposes.indexOf(attemptedText) + 1) % textPurposes.length
      }
      const evidence = Object.fromEntries(checks.filter(p => p.purpose).map(p => [p.purpose!, p.pass ? nowMs : 0]))
      const state = operational?.readiness || (checks.some(p => p.pass) ? 'READY' : undefined)
      if (state) await saveVerdict(store, { provider, model, keyScope }, {
        ...verdict(state, 'probe', nowMs, operational?.retryAt ? operational.retryAt - nowMs : undefined),
        ...(state === 'READY' ? { checks: evidence } : {}),
        ...(state !== 'READY' && operational?.reason ? { ...(operational.httpStatus ? { httpStatus: operational.httpStatus } : {}), reason: operational.reason } : {}),
      })
    }
    if (probedModels.length) await store.write(purposeCursorKey, JSON.stringify(Object.fromEntries(
      probePool.filter(model => Object.hasOwn(purposeCursors, model)).map(model => [model, purposeCursors[model]]))))
    if (Object.keys(probeRun.capabilityUpdates).length) {
      const previousRaw = (await store.read([probeCapabilityKey(provider)]))[probeCapabilityKey(provider)] || ''
      let previous: Record<string, unknown> = {}
      try { previous = JSON.parse(previousRaw || '{}') || {} } catch { previous = {} }
      await store.write(probeCapabilityKey(provider), JSON.stringify({
        ...previous,
        ...Object.fromEntries(Object.entries(probeRun.capabilityUpdates).map(([model, flags]) =>
          [model, { ...parseRecord(previous[model]), ...flags }])),
        probedAt: new Date(nowMs).toISOString(),
        source: 'probe',
      }))
    }
  }
  let rankedPurposes: string[] = []
  if (input.rankAfterRefresh && result.discoveryOk && result.models.length) {
    const probeRow = parseRecord((await store.read([probeCapabilityKey(provider)]))[probeCapabilityKey(provider)])
    const capabilities = Object.fromEntries(result.models.map((model) => [
      model,
      { ...(catalogCapabilities[model] || {}), ...(probeRow[model] || {}) } as ModelCapability,
    ]))
    rankedPurposes = await computeAndPersistRankings({ store, provider, models: result.models, capabilities, nowMs })
  }
  const nextState: LastRefreshState = {
    lastProvider: provider,
    lastRunAt: nowMs,
    results: {
      ...(state.results || {}),
      [provider]: {
        discoveryOk: result.discoveryOk,
        models: result.models.length,
        at: nowMs,
        ...(result.lastError ? { lastError: result.lastError } : {}),
      },
    },
  }
  await store.write(AI_AUTO_LAST_REFRESH_KEY, JSON.stringify(nextState))
  return {
    provider,
    discoveryOk: result.discoveryOk,
    models: result.models,
    modelCount: result.models.length,
    sourceCount: result.sourceCount,
    lastError: result.lastError,
    retired: result.retired || [],
    renamed: result.renamed || {},
    warnings,
    probes,
    probedModels,
    skippedProbeModels,
    rankedPurposes,
  }
}

// Manual "refresh now" for one provider (admin action): same discovery
// path as the cron, without advancing the round-robin cursor.
export async function refreshProviderNow(
  provider: string,
  deps: { store: AutoRefreshStore; discover?: (provider: string) => Promise<DiscoveryResult> },
): Promise<DiscoveryResult> {
  const id = String(provider || '').toUpperCase()
  if (deps.discover) return deps.discover(id)
  return (await import('./text-ai')).refreshDiscoveryForProvider(id)
}
