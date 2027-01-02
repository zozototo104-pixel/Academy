import { createHash } from 'node:crypto'

export type InventoryPrice = 'free' | 'paid' | 'unknown'
export type InventoryEvidence = 'zero_price' | 'free_flag' | 'positive_price' | 'not_free' | 'unverified' | 'conflict'
export type InventoryItem = { model: string; price: InventoryPrice; evidence: InventoryEvidence; available: boolean | null }
export type InventorySnapshot = { observedAt: number; models: InventoryItem[]; partial?: boolean }
export type InventorySave = 'saved' | 'unconfirmed' | 'deferred' | 'not_attempted'
type Store = { read(keys: string[]): Promise<Record<string, string>>; compareAndSet?(key: string, expected: string, value: string): Promise<boolean> }
type Row = Record<string, unknown>
type Price = { costTier?: InventoryPrice; costEvidence?: string }
const prices = new Set(['free', 'paid', 'unknown'])
const evidence = new Set(['zero_price', 'free_flag', 'positive_price', 'not_free', 'unverified', 'conflict'])

// This inventory is for diagnostics only: no raw response, key, description, or URL in the record.
export function inventorySettingKey(provider: string, base: string, key: string) {
  return `AI_TEXT_INVENTORY:${provider}:${createHash('sha256').update(JSON.stringify([provider, base, key])).digest('hex')}`
}
function safeModel(id: unknown, keys: string[]): id is string {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9_.\/:\-]{1,180}$/i.test(id) && !id.includes('://') &&
    !/(?:^|[:/])(?:sk-|AIza|gsk_|ghp_|Bearer)/i.test(id) && !keys.some(key => key && id.includes(key))
}
function isRecord(value: unknown): value is Row { return !!value && typeof value === 'object' && !Array.isArray(value) }
function arrayOfModels(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload
  if (!isRecord(payload) || payload.error || payload.success === false || payload.ok === false ||
      (Array.isArray(payload.errors) ? payload.errors.length > 0 : Boolean(payload.errors)) ||
      /^(error|failed|failure)$/i.test(String(payload.status)) || Number(payload.status) >= 400) return null
  for (const name of ['models', 'data', 'results']) if (Array.isArray(payload[name])) return payload[name] as unknown[]
  return null
}
const lower = (v: unknown) => String(v ?? '').toLowerCase()

export function projectInventory(payload: unknown, observedAt: number, provider: string, keys: string[], classify: (row: Row) => Price): InventorySnapshot | null {
  const rows = arrayOfModels(payload)
  if (!rows || !Number.isSafeInteger(observedAt) || observedAt < 0) return null
  const models = new Map<string, InventoryItem>()
  let safeNames = 0, omittedUnsafe = false
  for (const source of rows) {
    const row: Row | null = typeof source === 'string' ? { id: source } : isRecord(source) ? source : null
    const raw = row?.id ?? row?.model_name ?? row?.model ?? row?.name
    if (!row || typeof raw !== 'string' || !raw.trim()) return null
    const model = provider === 'GEMINI' ? raw.trim().replace(/^models\//, '') : raw.trim()
    if (!safeModel(model, keys)) { omittedUnsafe = true; continue }
    safeNames++
    const architecture = isRecord(row.architecture) ? row.architecture : {}
    const output = row.output_modalities ?? architecture.output_modalities
    const methods = row.supportedGenerationMethods
    if (Array.isArray(output) && output.length && !output.some(x => lower(x) === 'text')) continue
    if (Array.isArray(methods) && methods.length && !methods.includes('generateContent')) continue
    if ((!Array.isArray(output) || !output.includes('text')) && /embedding|moderation|rerank|audio-only|image-only|video-only|tts|whisper/.test(lower(model + ' ' + String(row.type ?? row.modality ?? '')))) continue
    const cost = classify(row)
    const price = cost.costTier ?? 'unknown'
    const sourceEvidence: InventoryEvidence = price === 'paid' ? 'positive_price' :
      cost.costEvidence === 'zero_price' || cost.costEvidence === 'free_flag' ? cost.costEvidence :
      row.free === false || row.is_free === false ? 'not_free' : 'unverified'
    const disabled = [row.active, row.online, row.enabled, row.available].includes(false) || /^(offline|disabled|unavailable|retired|inactive)$/i.test(String(row.status))
    const enabled = [row.active, row.online, row.enabled, row.available].includes(true) || /^(online|active|available)$/i.test(String(row.status))
    const old = models.get(model)
    const conflict = old && (old.price !== price || old.evidence !== sourceEvidence)
    models.set(model, { model, price: conflict ? 'unknown' : price, evidence: conflict ? 'conflict' : sourceEvidence,
      available: disabled || old?.available === false ? false : enabled || old?.available === true ? true : null })
  }
  if (rows.length && safeNames === 0) return null
  const partial = omittedUnsafe || isRecord(payload) && Boolean(payload.nextPageToken || payload.next_page_token || payload.has_more || payload.next || payload.next_cursor)
  return { observedAt, models: [...models.values()].sort((a, b) => a.model.localeCompare(b.model)), ...(partial ? { partial: true } : {}) }
}
export function parseInventory(raw: string, keys: string[]): InventorySnapshot | null {
  try {
    const value = JSON.parse(raw)
    if (!Number.isSafeInteger(value?.observedAt) || value.observedAt < 0 || !Array.isArray(value.models)) return null
    const models: InventoryItem[] = []
    for (const item of value.models) {
      if (!safeModel(item?.model, keys) || !prices.has(item.price) || !evidence.has(item.evidence) || ![true, false, null].includes(item.available)) return null
      models.push({model:item.model,price:item.price,evidence:item.evidence,available:item.available})
    }
    return {observedAt:value.observedAt, models, ...(value.partial === true ? {partial:true} : {})}
  } catch { return null }
}
// A late response can never replace a newer committed observation. No unconditional fallback.
export async function persistInventory(store: Store, key: string, snapshot: InventorySnapshot): Promise<boolean> {
  if (!store.compareAndSet) return false
  try {
    const next = JSON.stringify(snapshot)
    for (let attempt=0; attempt<3; attempt++) {
      const before = (await store.read([key]))[key] || ''
      if (before) {
        const previous = JSON.parse(before)
        if (!Number.isSafeInteger(previous?.observedAt)) return false
        if (previous.observedAt >= snapshot.observedAt) return parseInventory(before, []) !== null // only a valid newer/equal snapshot counts
      }
      if (await store.compareAndSet(key, before, next)) return true
    }
  } catch { /* Best effort diagnostic; do not change health or routing. */ }
  return false
}
export async function settleInventory(saves: Promise<boolean>[], deadline: number): Promise<InventorySave> {
  if (!saves.length) return 'not_attempted'
  const budget = Math.min(1000, deadline - Date.now() - 100)
  if (budget <= 0) return 'deferred'
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const outcome = await Promise.race([Promise.all(saves), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), budget) })])
    if (outcome === null || Date.now() >= deadline) return 'deferred'
    return outcome.every(Boolean) ? 'saved' : 'unconfirmed'
  } catch { return 'unconfirmed' }
  finally { if (timer !== undefined) clearTimeout(timer) }
}
