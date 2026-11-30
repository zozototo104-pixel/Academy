import { randomUUID } from 'crypto'

type ScanState = {
  cursor: string | null
  lease: string | null
  leaseUntil: number
  lastSuccessAt: string | null
  lastErrorAt: string | null
  errors: number
}

export type ScanProgress = {
  scanned: number
  complete: boolean
  busy: boolean
  cursor: string | null
  lastSuccessAt: string | null
}

export type ScanOptions = { limit?: number; budgetMs?: number }

/** Bounded, resumable keyset scan using the existing private Setting store.
 * Each successful row advances a durable checkpoint. Failed rows are retried;
 * a crash replays at most one row, so process() must be idempotent. The lease
 * and compare-and-swap writes keep concurrent cron invocations from rewinding
 * another worker's progress. id > cursor also works after the row is deleted. */
export async function runCursorScan<Row extends { id: string }>(
  client: any,
  input: ScanOptions & {
    key: string
    batchSize: number
    load: (after: string | null, take: number) => Promise<Row[]>
    process: (row: Row) => Promise<void>
  },
): Promise<ScanProgress> {
  const key = `CRON_SCAN:${input.key}`
  const initial: ScanState = {
    cursor: null, lease: null, leaseUntil: 0,
    lastSuccessAt: null, lastErrorAt: null, errors: 0,
  }
  await client.setting.createMany({ data: [{ key, value: JSON.stringify(initial) }], skipDuplicates: true })
  const record = await client.setting.findUnique({ where: { key } })
  if (!record) throw new Error(`CRON_SCAN_STATE_UNAVAILABLE:${input.key}`)
  let raw = record.value
  const state: ScanState = { ...initial, ...JSON.parse(raw) }
  const progress: ScanProgress = {
    scanned: 0, complete: false, busy: false,
    cursor: state.cursor, lastSuccessAt: state.lastSuccessAt,
  }
  if (state.lease && state.leaseUntil > Date.now()) return { ...progress, busy: true }
  const token = randomUUID()
  const save = async () => {
    const value = JSON.stringify(state)
    const changed = await client.setting.updateMany({ where: { key, value: raw }, data: { value } })
    if (changed.count !== 1) throw new Error(`CRON_SCAN_LEASE_LOST:${input.key}`)
    raw = value
  }
  state.lease = token
  state.leaseUntil = Date.now() + 120_000
  try { await save() } catch (error) {
    if (String((error as Error).message).startsWith('CRON_SCAN_LEASE_LOST:')) return { ...progress, busy: true }
    throw error
  }
  const deadline = Date.now() + Math.max(1, input.budgetMs ?? 10_000)
  const limit = Math.min(5_000, Math.max(1, input.limit ?? 1_000))
  const batchSize = Math.min(200, Math.max(1, input.batchSize))
  try {
    while (progress.scanned < limit && Date.now() < deadline) {
      const take = Math.min(batchSize, limit - progress.scanned)
      const rows = await input.load(state.cursor, take)
      for (const row of rows) {
        if (Date.now() >= deadline) return progress
        if (!row.id || (state.cursor !== null && row.id <= state.cursor)) {
          throw new Error(`CRON_SCAN_INVALID_ORDER:${input.key}`)
        }
        await input.process(row)
        state.cursor = row.id
        state.leaseUntil = Date.now() + 120_000
        await save()
        progress.scanned++
        progress.cursor = state.cursor
      }
      if (rows.length < take) {
        state.cursor = null
        state.lastSuccessAt = new Date().toISOString()
        state.errors = 0
        progress.complete = true
        progress.cursor = null
        progress.lastSuccessAt = state.lastSuccessAt
        break
      }
    }
    return progress
  } catch (error) {
    state.errors++
    state.lastErrorAt = new Date().toISOString()
    throw error
  } finally {
    state.lease = null
    state.leaseUntil = 0
    await save()
  }
}
