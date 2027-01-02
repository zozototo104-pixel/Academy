import { randomUUID } from 'crypto'

const QUARANTINE_LIMIT = 100

type QuarantinedRow = {
  id: string
  attempts: number
  firstFailedAt: string
  lastFailedAt: string
  sweep: number
  code: 'PROCESS_FAILED'
}

type ScanState = {
  cursor: string | null
  lease: string | null
  leaseUntil: number
  lastSuccessAt: string | null
  lastErrorAt: string | null
  errors: number
  sweep: number
  sweepErrors: number
  quarantine: QuarantinedRow[]
  quarantineEvicted: number
}

export type ScanProgress = {
  scanned: number
  complete: boolean
  busy: boolean
  cursor: string | null
  lastSuccessAt: string | null
  failed: number
  errors: number
  quarantined: number
  quarantineEvicted: number
}

export type ScanOptions = { limit?: number; budgetMs?: number }

/** A leased scan did no work. Keep this distinct from a successful empty scan,
 * including through workers whose public return value is only an activity count. */
export class CronScanBusyError extends Error {
  readonly progress: ScanProgress

  constructor(key: string, progress: ScanProgress) {
    super(`CRON_SCAN_BUSY:${key}`)
    this.name = 'CronScanBusyError'
    this.progress = { ...progress }
  }
}

/** Delayed until the batch checkpoint is durable; callers still report failure
 * without logging arbitrary messages, row payloads or secrets from process(). */
export class CronScanPartialFailureError extends Error {
  readonly progress: ScanProgress

  constructor(key: string, progress: ScanProgress) {
    super(`CRON_SCAN_PARTIAL_FAILURE:${key}:errors=${progress.errors}:quarantined=${progress.quarantined}:evicted=${progress.quarantineEvicted}`)
    this.name = 'CronScanPartialFailureError'
    this.progress = { ...progress }
  }
}

/** Bounded, resumable keyset scan using the existing private Setting store.
 * A failed row is quarantined atomically with advancing the checkpoint, so it
 * cannot starve later IDs. The next full sweep retries eligible failed rows;
 * success removes their marker, and a completed sweep drops markers for rows
 * no longer eligible. The newest 100 markers are retained; evictions remain
 * visible until a clean full sweep, and never remove a row from the source.
 * A crash replays at most one row, so process() must be idempotent. The lease
 * and compare-and-swap writes prevent stale workers from overwriting progress.
 * id > cursor also works after the checkpoint row is deleted. */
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
    sweep: 0, sweepErrors: 0, quarantine: [], quarantineEvicted: 0,
  }
  await client.setting.createMany({ data: [{ key, value: JSON.stringify(initial) }], skipDuplicates: true })
  const record = await client.setting.findUnique({ where: { key } })
  if (!record) throw new Error(`CRON_SCAN_STATE_UNAVAILABLE:${input.key}`)
  let raw = record.value
  const state: ScanState = { ...initial, ...JSON.parse(raw) }
  const progress: ScanProgress = {
    scanned: 0, complete: false, busy: false,
    cursor: state.cursor, lastSuccessAt: state.lastSuccessAt,
    failed: 0, errors: state.errors,
    quarantined: state.quarantine.length, quarantineEvicted: state.quarantineEvicted,
  }
  const result = () => {
    if (progress.busy) throw new CronScanBusyError(input.key, progress)
    if (progress.errors) throw new CronScanPartialFailureError(input.key, progress)
    return progress
  }
  if (state.lease && state.leaseUntil > Date.now()) {
    progress.busy = true
    return result()
  }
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
    if (String((error as Error).message).startsWith('CRON_SCAN_LEASE_LOST:')) {
      // The winner may already have quarantined a row before this CAS returns.
      // Never let the loser's stale healthy snapshot overwrite stage health.
      const latest = await client.setting.findUnique({ where: { key } })
      if (!latest) throw new Error(`CRON_SCAN_STATE_UNAVAILABLE:${input.key}`)
      const current: ScanState = { ...initial, ...JSON.parse(latest.value) }
      progress.busy = true
      progress.cursor = current.cursor
      progress.lastSuccessAt = current.lastSuccessAt
      progress.errors = current.errors
      progress.quarantined = current.quarantine.length
      progress.quarantineEvicted = current.quarantineEvicted
      return result()
    }
    throw error
  }
  const deadline = Date.now() + Math.max(1, input.budgetMs ?? 10_000)
  const limit = Math.min(5_000, Math.max(1, input.limit ?? 1_000))
  const batchSize = Math.min(200, Math.max(1, input.batchSize))
  let threw = false
  try {
    scan: while (progress.scanned < limit && Date.now() < deadline) {
      const take = Math.min(batchSize, limit - progress.scanned)
      const rows = await input.load(state.cursor, take)
      for (const row of rows) {
        if (progress.scanned >= limit || Date.now() >= deadline) break scan
        if (!row.id || (state.cursor !== null && row.id <= state.cursor)) {
          throw new Error(`CRON_SCAN_INVALID_ORDER:${input.key}`)
        }
        try {
          await input.process(row)
          state.quarantine = state.quarantine.filter((entry) => entry.id !== row.id)
        } catch {
          const now = new Date().toISOString()
          state.errors++
          state.sweepErrors++
          state.lastErrorAt = now
          progress.failed++
          const previous = state.quarantine.find((entry) => entry.id === row.id)
          state.quarantine = state.quarantine.filter((entry) => entry.id !== row.id)
          if (state.quarantine.length === QUARANTINE_LIMIT) {
            state.quarantine.shift()
            state.quarantineEvicted++
          }
          state.quarantine.push({
            id: row.id, attempts: (previous?.attempts ?? 0) + 1,
            firstFailedAt: previous?.firstFailedAt ?? now, lastFailedAt: now,
            sweep: state.sweep, code: 'PROCESS_FAILED',
          })
        }
        // One CAS persists both quarantine and cursor. If this fails, stop;
        // never consume a later row without a durable checkpoint for this one.
        state.cursor = row.id
        state.leaseUntil = Date.now() + 120_000
        await save()
        progress.scanned++
        progress.cursor = state.cursor
      }
      if (rows.length < take) {
        state.cursor = null
        state.quarantine = state.quarantine.filter((entry) => entry.sweep === state.sweep)
        if (!state.sweepErrors) {
          state.lastSuccessAt = new Date().toISOString()
          state.errors = 0
          state.quarantineEvicted = 0
        }
        state.sweep++
        state.sweepErrors = 0
        progress.complete = true
        progress.cursor = null
        progress.lastSuccessAt = state.lastSuccessAt
        break
      }
    }
  } catch (error) {
    threw = true
    state.errors++
    state.lastErrorAt = new Date().toISOString()
    throw error
  } finally {
    state.lease = null
    state.leaseUntil = 0
    try {
      await save()
    } catch (saveError) {
      if (!threw) throw saveError
      console.error('cron scan lease release failed after error:', saveError)
    }
    progress.errors = state.errors
    progress.quarantined = state.quarantine.length
    progress.quarantineEvicted = state.quarantineEvicted
  }
  return result()
}
