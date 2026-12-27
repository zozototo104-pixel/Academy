import { createHash } from 'crypto'
import { AUTO_PURPOSES } from './ai-auto-mode'

// Automatic routing only. Store a bounded verdict per provider/model (scoped by
// active key-set inside the JSON payload), never a prompt, response, API key,
// balance or vendor error string.
export const READINESS_PREFIX = 'AI_AUTO_READINESS:'
const ttl = {
  READY: 24 * 60 * 60_000,
  PAYMENT_REQUIRED: 6 * 60 * 60_000,
  QUOTA: 15 * 60_000,
  UNAVAILABLE: 5 * 60_000,
} as const
export type ReadinessState = keyof typeof ttl
// Fixed diagnostic codes only — never a vendor error string, which can echo
// keys or account details. PERMISSION_DENIED means the provider explicitly
// said this key/account may not use the model; a bare 403 (WAF, region,
// unspecified) stays FORBIDDEN so the two are never confused.
export const READINESS_REASONS = ['PERMISSION_DENIED', 'FORBIDDEN', 'AUTH_REJECTED', 'PAYMENT_REQUIRED', 'QUOTA', 'NOT_FOUND', 'TIMEOUT', 'PROVIDER_ERROR', 'UNAVAILABLE'] as const
export type ReadinessReason = typeof READINESS_REASONS[number]
// A health response proves reachability. Keep independent timestamps for
// the tasks actually checked. Text proof requires the task's JSON contract.
type Evidence = Partial<Record<typeof AUTO_PURPOSES[number], number>>
export type Readiness = { state: ReadinessState; at: number; until: number; source: 'probe' | 'task' | 'health'; checks?: Evidence; keyScope?: string; httpStatus?: number; reason?: ReadinessReason }
type Identity = { provider: string; model: string; keyScope?: string }
type Store = {
  read(keys: string[]): Promise<Record<string, string>>
  write(key: string, value: string): Promise<void>
  compareAndSet?(key: string, expected: string, value: string): Promise<boolean>
}

export function readinessKeyScope(keys: string[]): string | undefined {
  const normalized = [...new Set(keys.map(k => String(k || '').trim()).filter(Boolean))].sort()
  if (!normalized.length) return undefined
  return createHash('sha256').update(normalized.join('\n')).digest('hex').slice(0, 8)
}

export function readinessKey(item: Identity) {
  return READINESS_PREFIX + item.provider.toUpperCase() + ':' + item.model
}

export function failureReason(state: ReadinessState, status?: number, detail = ''): ReadinessReason {
  if (state === 'PAYMENT_REQUIRED' || state === 'QUOTA') return state
  if (status === 401) return 'AUTH_REJECTED'
  if (status === 403) {
    return /permission|access denied|not allowed|model_not_allowed|key_disabled|key_expired|key_pending_approval|account_suspended|does not have access|not authorized to|insufficient (?:scope|privilege)/i.test(detail)
      ? 'PERMISSION_DENIED' : 'FORBIDDEN'
  }
  if (status === 404) return 'NOT_FOUND'
  if (status === 408 || status === 504 || /timeout|timed out/i.test(detail)) return 'TIMEOUT'
  if (status && status >= 500) return 'PROVIDER_ERROR'
  return 'UNAVAILABLE'
}

export function verdict(state: ReadinessState, source: Readiness['source'], at = Date.now(), retryMs?: number, keyScope?: string, failure?: { status?: number; detail?: string }): Readiness {
  // A pinned probe reports the dispatcher's absolute payment cooldown as
  // retryAt minus probe start. A local skip may have only milliseconds left.
  // Keep the normal TTL without a valid interval in the persisted range.
  const paymentRetry = source === 'probe' && state === 'PAYMENT_REQUIRED' &&
    retryMs !== undefined && retryMs > 0 && retryMs <= 86_400_000 ? retryMs : undefined
  const duration = state === 'QUOTA' && retryMs && Number.isFinite(retryMs)
    ? Math.min(86_400_000, Math.max(60_000, retryMs)) : paymentRetry ?? ttl[state]
  const httpStatus = Number.isInteger(failure?.status) && Number(failure?.status) >= 100 && Number(failure?.status) <= 599
    ? Number(failure?.status) : undefined
  return {
    state, source, at, until: at + duration, ...(keyScope ? { keyScope } : {}),
    // Diagnostics only: state and blocking duration are unchanged.
    ...(state !== 'READY' && failure ? { ...(httpStatus ? { httpStatus } : {}), reason: failureReason(state, httpStatus, failure.detail || '') } : {}),
  }
}

export function readVerdict(raw?: string, now = Date.now(), expectedKeyScope?: string): Readiness | undefined {
  try {
    const row = JSON.parse(raw || 'null')
    if (!row || typeof row.state !== 'string' || !Object.prototype.hasOwnProperty.call(ttl, row.state) ||
        !['task', 'probe', 'health'].includes(row.source) || !Number.isFinite(row.at) || row.at <= 0 ||
        row.at > now || !Number.isFinite(row.until) || row.until <= now || row.until - row.at > 86_400_000) return
    const rowScope = typeof row.keyScope === 'string' && row.keyScope.trim() ? row.keyScope.trim() : undefined
    if (expectedKeyScope && rowScope !== expectedKeyScope && (rowScope || row.state === 'READY')) return
    const httpStatus = Number.isInteger(row.httpStatus) && row.httpStatus >= 100 && row.httpStatus <= 599 ? row.httpStatus : undefined
    const reason = (READINESS_REASONS as readonly string[]).includes(row.reason) ? row.reason as ReadinessReason : undefined
    const checks: Evidence = {}
    for (const name of AUTO_PURPOSES) {
      const at = row.checks?.[name]
      if (row.state === 'READY' && Number.isFinite(at) && at > 0 && at <= row.at && now - at < ttl.READY) checks[name] = at
    }
    return { state: row.state, source: row.source, ...(Object.keys(checks).length ? { checks } : {}), at: row.at, until: row.until, ...(rowScope ? { keyScope: rowScope } : {}), ...(httpStatus ? { httpStatus } : {}), ...(reason ? { reason } : {}) }
  } catch { return }
}

// Never promote an old untyped success, a plain "ok", OCR alone, or
// another purpose's dedicated preflight into proof of this task.
export function readinessForTask(record: Readiness | undefined, purpose: typeof AUTO_PURPOSES[number], now = Date.now()) {
  if (!record || record.state !== 'READY') return record
  const at = record.checks?.[purpose]
  if (!record.keyScope || !at || at > now || now >= Math.min(record.until, at + ttl.READY)) return
  return { ...record, until: Math.min(record.until, at + ttl.READY) }
}

export function failureState(status?: number, detail = ''): Exclude<ReadinessState, 'READY'> | undefined {
  if (status === 402 || /payment.required|requires? (?:a )?(?:paid plan|subscription)|subscription.required|only with a subscription/i.test(detail)) return 'PAYMENT_REQUIRED'
  if (status === 429 || /rate.?limit|too many requests|quota (?:exceeded|exhausted)|resource.exhausted/i.test(detail)) return 'QUOTA'
  if (status === 401 || status === 403 || status === 404 || status === 408 || (status && status >= 500) ||
      /timeout|timed out|temporarily unavailable|fetch failed|ECONNRESET|ENOTFOUND|ECONNREFUSED/i.test(detail)) return 'UNAVAILABLE'
}

export async function saveVerdict(store: Store, item: Identity, record: Readiness) {
  try {
    const key = readinessKey(item)
    const scopedRecord: Readiness = item.keyScope && !record.keyScope ? { ...record, keyScope: item.keyScope } : record
    // Scope-less successes cannot qualify a task or replace an operational
    // negative. Compare timestamps even across rotated key sets.
    if (scopedRecord.state === 'READY' && !scopedRecord.keyScope) return
    // Production stores implement CAS, so a simultaneous probe/task cannot
    // overwrite a newer verdict between the read and write. No new provider
    // calls occur on retries. Test/diagnostic stores can remain sequential.
    for (let attempt = 0; attempt < 3; attempt++) {
      const raw = (await store.read([key]))[key] || ''
      const now = Date.now()
      const latest = readVerdict(raw, now)
      if (latest && latest.at > scopedRecord.at) return
      const current = readVerdict(raw, now, scopedRecord.keyScope)
      // 402/429 are active operational blocks, never erased by a delayed
      // response or generic health ping. Requalification starts after expiry.
      if (scopedRecord.state === 'READY' && current && current.state !== 'READY' && scopedRecord.at < current.until) return
      const next = { ...scopedRecord }
      if (next.state === 'READY' && current?.state === 'READY' && current.keyScope === next.keyScope) {
        next.checks = { ...current.checks, ...next.checks }
      }
      // Evidence that arrived before the expiry of a prior block cannot
      // revive it even if writing happened only after the block expired.
      if (!latest && next.state === 'READY') {
        try {
          const old = JSON.parse(raw)
          if (old?.state && old.state !== 'READY' && Number.isFinite(old.until) &&
              (!old.keyScope || old.keyScope === next.keyScope) && next.at < old.until) return
        } catch { /* no persisted valid block */ }
      }
      const value = JSON.stringify(next)
      if (!store.compareAndSet) { await store.write(key, value); return }
      if (await store.compareAndSet(key, raw, value)) return
    }
    // Prefer losing a new positive to reviving stale evidence on contention.
    // A failed write cannot trigger another completion.
  } catch { /* A monitoring failure cannot turn a successful task into a retry. */ }
}

export async function loadVerdicts(store: Store, candidates: Identity[], now = Date.now()) {
  const scopeByKey = new Map<string, string | undefined>()
  for (const c of candidates) {
    const k = readinessKey(c)
    if (!scopeByKey.has(k) || c.keyScope) scopeByKey.set(k, c.keyScope)
  }
  const keys = [...scopeByKey.keys()]
  const records = new Map<string, Readiness>()
  if (!keys.length) return records
  const rows = await store.read(keys)
  for (const key of keys) {
    const record = readVerdict(rows[key], now, scopeByKey.get(key))
    if (record) records.set(key, record)
  }
  return records
}

export function readinessWaitError(records: Readiness[], now = Date.now()) {
  const first = records.reduce((a, b) => a.until <= b.until ? a : b)
  const retryAt = new Date(first.until).toISOString()
  const reasons = [...new Set(records.map(record => record.state))]
  const labels = { QUOTA: 'نفاد الحصة', PAYMENT_REQUIRED: 'اشتراط الدفع', UNAVAILABLE: 'تعذر الاتصال', READY: 'متاح' }
  const minutes = Math.max(1, Math.ceil((first.until - now) / 60_000))
  return Object.assign(new Error(`TEXT_AI_ROUTER: لا يوجد نموذج متاح الآن بسبب ${reasons.map(reason => labels[reason]).join(' أو ')}. أقرب فرصة لإعادة المحاولة بعد ${minutes} دقيقة.`),
    { code: 'AI_AUTO_MODELS_COOLING_DOWN', retryAt, reasons })
}
