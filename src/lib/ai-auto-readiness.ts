import { createHash } from 'crypto'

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
export type Readiness = { state: ReadinessState; at: number; until: number; source: 'probe' | 'task'; keyScope?: string }
type Identity = { provider: string; model: string; keyScope?: string }
type Store = {
  read(keys: string[]): Promise<Record<string, string>>
  write(key: string, value: string): Promise<void>
}

export function readinessKeyScope(keys: string[]): string | undefined {
  const normalized = [...new Set(keys.map(k => String(k || '').trim()).filter(Boolean))].sort()
  if (!normalized.length) return undefined
  return createHash('sha256').update(normalized.join('\n')).digest('hex').slice(0, 8)
}

export function readinessKey(item: Identity) {
  return READINESS_PREFIX + item.provider.toUpperCase() + ':' + item.model
}

export function verdict(state: ReadinessState, source: Readiness['source'], at = Date.now(), retryMs?: number, keyScope?: string): Readiness {
  const duration = state === 'QUOTA' && retryMs && Number.isFinite(retryMs)
    ? Math.min(86_400_000, Math.max(60_000, retryMs)) : ttl[state]
  return { state, source, at, until: at + duration, ...(keyScope ? { keyScope } : {}) }
}

export function readVerdict(raw?: string, now = Date.now(), expectedKeyScope?: string): Readiness | undefined {
  try {
    const row = JSON.parse(raw || 'null')
    if (!row || typeof row.state !== 'string' || !Object.prototype.hasOwnProperty.call(ttl, row.state) ||
        !['task', 'probe'].includes(row.source) || !Number.isFinite(row.at) || row.at <= 0 ||
        row.at > now || !Number.isFinite(row.until) || row.until <= now || row.until - row.at > 86_400_000) return
    const rowScope = typeof row.keyScope === 'string' && row.keyScope.trim() ? row.keyScope.trim() : undefined
    if (rowScope && expectedKeyScope && rowScope !== expectedKeyScope) return
    return { state: row.state, source: row.source, at: row.at, until: row.until, ...(rowScope ? { keyScope: rowScope } : {}) }
  } catch { return }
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
    // A delayed background result must not replace newer live evidence for the same key-set.
    if (scopedRecord.source === 'probe') {
      const current = readVerdict((await store.read([key]))[key], Date.now(), scopedRecord.keyScope)
      if (current && current.at > scopedRecord.at) return
    }
    await store.write(key, JSON.stringify(scopedRecord))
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
