import { randomUUID } from 'crypto'
import { CronScanBusyError, CronScanPartialFailureError } from './cron-scan'

export type CronStageResult<T> = {
  ok: boolean
  busy: boolean
  errors: number
  lastSuccessAt: string | null
  result: T | null
}

type StageState = {
  ok: boolean
  errors: number
  lastRunAt: string | null
  lastSuccessAt: string | null
  lease: string | null
  leaseUntil: number
}

const STAGE_LEASE_MS = 120_000

/** Keep work and its health publication under one CAS lease. A skipped run
 * cannot claim a success, and an expired owner cannot overwrite its successor. */
export async function runCronStage<T>(
  client: any,
  name: string,
  work: () => Promise<T>,
  errorsOf: (result: T) => number = () => 0,
): Promise<CronStageResult<T>> {
  const key = `CRON_STATUS:${name}`
  const startedAt = new Date().toISOString()
  const initial: StageState = {
    ok: false, errors: 0, lastRunAt: null, lastSuccessAt: null,
    lease: null, leaseUntil: 0,
  }
  let state = initial
  let ownedRaw: string | null = null
  let result: T | null = null
  let errors = 0
  const skipped = (current: StageState): CronStageResult<T> => ({
    ok: false, busy: true, errors: current.errors,
    lastSuccessAt: current.lastSuccessAt, result: null,
  })
  const read = async () => {
    const record = await client.setting.findUnique({ where: { key } })
    if (!record) throw new Error(`CRON_STAGE_STATE_UNAVAILABLE:${name}`)
    return { raw: record.value, state: { ...initial, ...JSON.parse(record.value) } as StageState }
  }

  try {
    await client.setting.createMany({ data: [{ key, value: JSON.stringify(initial) }], skipDuplicates: true })
    const previous = await read()
    state = previous.state
    if (state.lease && state.leaseUntil > Date.now()) return skipped(state)

    const claimed = JSON.stringify({ ...state, lease: randomUUID(), leaseUntil: Date.now() + STAGE_LEASE_MS })
    const acquired = await client.setting.updateMany({
      where: { key, value: previous.raw }, data: { value: claimed },
    })
    if (acquired.count !== 1) return skipped((await read()).state)
    ownedRaw = claimed

    let busy = false
    try {
      result = await work()
      errors = errorsOf(result)
    } catch (error) {
      if (error instanceof CronScanBusyError) {
        busy = true
        // A scan may be owned by a direct worker or an expired stage. Its
        // failure remains authoritative; a healthy busy snapshot is no recovery.
        errors = Math.max(state.errors, error.progress.errors)
      } else {
        errors = error instanceof CronScanPartialFailureError ? Math.max(1, error.progress.errors) : 1
        console.error('cron stage failed', name, error)
      }
    }

    const completed: StageState = {
      ...state,
      ok: busy ? (errors ? false : state.ok) : errors === 0,
      errors,
      lastRunAt: busy ? state.lastRunAt : startedAt,
      lastSuccessAt: !busy && !errors ? new Date().toISOString() : state.lastSuccessAt,
      lease: null, leaseUntil: 0,
    }
    const saved = await client.setting.updateMany({
      where: { key, value: ownedRaw }, data: { value: JSON.stringify(completed) },
    })
    if (saved.count !== 1) return skipped((await read()).state)
    return {
      ok: !busy && errors === 0, busy, errors,
      lastSuccessAt: completed.lastSuccessAt, result: busy ? null : result,
    }
  } catch (error) {
    errors = Math.max(1, errors, state.errors)
    console.error('cron stage failed', name, error)
    if (ownedRaw !== null) {
      // Best-effort failure publication still requires ownership. In particular,
      // a lost response after a committed completion must not undo that write.
      const failed = JSON.stringify({ ...state, ok: false, errors, lastRunAt: startedAt, lease: null, leaseUntil: 0 })
      await client.setting.updateMany({ where: { key, value: ownedRaw }, data: { value: failed } }).catch(() => {})
    }
    return { ok: false, busy: false, errors, lastSuccessAt: state.lastSuccessAt, result }
  }
}
