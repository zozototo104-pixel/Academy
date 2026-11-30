import { expect, spyOn, test } from 'bun:test'
import { CronScanPartialFailureError, runCursorScan } from '../../src/lib/cron-scan'
import { runCronStage } from '../../src/lib/cron-stage'
import { settingStore } from '../helpers/setting-store'

function scanWorld(ids = ['1', '2', '3', '4', '5']) {
  const client = { setting: settingStore() }
  const rows = ids.map((id) => ({ id }))
  const processed: string[] = []
  const input = {
    key: 'test', batchSize: 2,
    load: async (after: string | null, take: number) => rows.filter((r) => !after || r.id > after).slice(0, take),
    process: async (row: { id: string }) => { processed.push(row.id) },
  }
  return { client, rows, processed, input }
}

test('bounded batches resume even after the checkpoint row is deleted', async () => {
  const w = scanWorld()
  expect((await runCursorScan(w.client, { ...w.input, limit: 2 })).cursor).toBe('2')
  w.rows.splice(1, 1)
  const next = await runCursorScan(w.client, w.input)
  expect(w.processed).toEqual(['1', '2', '3', '4', '5'])
  expect(next.complete).toBe(true)
  expect(next.cursor).toBeNull()
  expect(next.lastSuccessAt).not.toBeNull()
})

test('A and C execute while a permanently failing B is quarantined and retried next sweep', async () => {
  const w = scanWorld(['A', 'B', 'C'])
  const previousSuccess = '2026-01-01T00:00:00.000Z'
  w.client.setting.values.set('CRON_SCAN:test', JSON.stringify({ lastSuccessAt: previousSuccess }))
  let broken = true
  const input = { ...w.input, process: async (row: { id: string }) => {
    if (row.id === 'B' && broken) throw new Error('private-token-and-recipient@example.test')
    w.processed.push(row.id)
  } }
  const failure = await runCursorScan(w.client, input).catch((error) => error)
  expect(failure).toBeInstanceOf(CronScanPartialFailureError)
  expect(failure.message).not.toContain('private-token')
  expect(failure.progress).toMatchObject({ scanned: 3, failed: 1, errors: 1, complete: true, quarantined: 1 })
  expect(w.processed).toEqual(['A', 'C'])
  let state = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
  expect(state).toMatchObject({ cursor: null, errors: 1, lease: null, lastSuccessAt: previousSuccess })
  expect(state.quarantine).toEqual([expect.objectContaining({ id: 'B', attempts: 1, code: 'PROCESS_FAILED' })])
  expect(JSON.stringify(state)).not.toContain('private-token')
  await expect(runCursorScan(w.client, input)).rejects.toThrow('CRON_SCAN_PARTIAL_FAILURE')
  expect(w.processed).toEqual(['A', 'C', 'A', 'C'])
  state = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
  expect(state.quarantine[0].attempts).toBe(2)

  broken = false
  expect(await runCursorScan(w.client, input)).toMatchObject({ complete: true, errors: 0, quarantined: 0 })
  state = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
  expect(state.quarantine).toEqual([])
  expect(state.errors).toBe(0)
  expect(state.lastSuccessAt).not.toBe(previousSuccess)
})

test('a failed row and its advanced cursor share a durable checkpoint across bounded invocations', async () => {
  const w = scanWorld(['A', 'B', 'C'])
  const input = { ...w.input, process: async (row: { id: string }) => {
    if (row.id === 'B') throw new Error('permanent failure')
    w.processed.push(row.id)
  } }
  const failed = await runCursorScan(w.client, { ...input, limit: 2 }).catch((error) => error)
  expect(failed.progress).toMatchObject({ scanned: 2, cursor: 'B', complete: false, errors: 1 })
  const state = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
  expect(state.cursor).toBe('B')
  expect(state.quarantine[0].id).toBe('B')
  const resumed = await runCursorScan(w.client, { ...input, limit: 1 }).catch((error) => error)
  expect(resumed).toBeInstanceOf(CronScanPartialFailureError)
  expect(resumed.progress).toMatchObject({ scanned: 1, failed: 0, cursor: 'C', errors: 1, complete: false })
  expect(w.processed).toEqual(['A', 'C'])
  expect(JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!).lastSuccessAt).toBeNull()
})

test('a budget exit still reports the failed row after saving its checkpoint', async () => {
  const w = scanWorld(['A', 'B', 'C'])
  let clock = 1000
  const now = spyOn(Date, 'now').mockImplementation(() => clock)
  try {
    const failed = await runCursorScan(w.client, { ...w.input, budgetMs: 10, process: async (row) => {
      if (row.id === 'B') { clock += 20; throw new Error('failure at the deadline') }
      w.processed.push(row.id)
    } }).catch((error) => error)
    expect(failed).toBeInstanceOf(CronScanPartialFailureError)
    expect(failed.progress).toMatchObject({ scanned: 2, failed: 1, cursor: 'B', complete: false, errors: 1 })
    expect(w.processed).toEqual(['A'])
    expect(JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!).quarantine[0].id).toBe('B')
  } finally {
    now.mockRestore()
  }
})

test('quarantine is bounded, its evictions remain visible, and all source rows remain retryable', async () => {
  const w = scanWorld(Array.from({ length: 101 }, (_, i) => String(i).padStart(3, '0')))
  const failed = await runCursorScan(w.client, { ...w.input, process: async () => {
    throw new Error('sensitive raw provider response'.repeat(1000))
  } }).catch((error) => error)
  expect(failed.progress).toMatchObject({ scanned: 101, failed: 101, errors: 101, quarantined: 100, quarantineEvicted: 1 })
  expect(failed.message).toContain('evicted=1')
  const state = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
  expect(state.quarantine).toHaveLength(100)
  expect(state.quarantineEvicted).toBe(1)
  expect(state.lastSuccessAt).toBeNull()
  expect(JSON.stringify(state).length).toBeLessThan(32_000)
  expect(JSON.stringify(state)).not.toContain('sensitive raw provider response')
  expect(await runCursorScan(w.client, w.input)).toMatchObject({ scanned: 101, complete: true, errors: 0, quarantined: 0, quarantineEvicted: 0 })
  expect(w.processed).toEqual(w.rows.map((row) => row.id))
})

test('a completed clean sweep clears markers for rows that are no longer eligible', async () => {
  const w = scanWorld(['A', 'B', 'C'])
  await expect(runCursorScan(w.client, { ...w.input, process: async (row) => {
    if (row.id === 'B') throw new Error('failure')
  } })).rejects.toThrow('CRON_SCAN_PARTIAL_FAILURE')
  w.rows.splice(1, 1)
  expect(await runCursorScan(w.client, w.input)).toMatchObject({ complete: true, errors: 0, quarantined: 0 })
  expect(JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!).quarantine).toEqual([])
})

test('losing the lease while quarantining stops before the next row and cannot overwrite the successor', async () => {
  const w = scanWorld(['A', 'B', 'C'])
  let successor = ''
  await expect(runCursorScan(w.client, { ...w.input, process: async (row) => {
    if (row.id === 'B') {
      const current = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
      successor = JSON.stringify({ ...current, cursor: 'B', lease: 'successor', leaseUntil: Date.now() + 120_000 })
      w.client.setting.values.set('CRON_SCAN:test', successor)
      throw new Error('failure in the expired worker')
    }
    w.processed.push(row.id)
  } })).rejects.toThrow('CRON_SCAN_LEASE_LOST')
  expect(w.processed).toEqual(['A'])
  expect(w.client.setting.values.get('CRON_SCAN:test')).toBe(successor)
})

test('overlapping runs cannot process the same leased batch', async () => {
  const w = scanWorld()
  const results = await Promise.all([runCursorScan(w.client, w.input), runCursorScan(w.client, w.input)])
  expect(results.filter((r) => r.busy)).toHaveLength(1)
  expect(w.processed).toEqual(['1', '2', '3', '4', '5'])
})

test('a delayed acquisition CAS loser reads the winner failure instead of overwriting stage health', async () => {
  const w = scanWorld(['A', 'B', 'C'])
  const previousSuccess = '2026-01-01T00:00:00.000Z'
  w.client.setting.values.set('CRON_SCAN:test', JSON.stringify({ lastSuccessAt: previousSuccess }))
  w.client.setting.values.set('CRON_STATUS:test', JSON.stringify({ ok: true, errors: 0, lastSuccessAt: previousSuccess }))
  const findUnique = w.client.setting.findUnique
  const updateMany = w.client.setting.updateMany
  let initialReads = 0
  let releaseReads!: () => void
  const bothRead = new Promise<void>((resolve) => { releaseReads = resolve })
  w.client.setting.findUnique = async (args: any) => {
    const snapshot = await findUnique(args)
    if (args.where.key === 'CRON_SCAN:test' && initialReads < 2) {
      initialReads++
      if (initialReads === 2) releaseReads()
      await bothRead
    }
    return snapshot
  }
  let acquisitions = 0
  let releaseLoser!: () => void
  const loserGate = new Promise<void>((resolve) => { releaseLoser = resolve })
  w.client.setting.updateMany = async (args: any) => {
    if (!JSON.parse(args.where.value).lease && JSON.parse(args.data.value).lease) {
      acquisitions++
      if (acquisitions === 2) await loserGate
    }
    return updateMany(args)
  }
  const busyFailures: CronScanPartialFailureError[] = []
  const work = async () => {
    try {
      return await runCursorScan(w.client, { ...w.input, limit: 2, process: async (row) => {
        if (row.id === 'B') throw new Error('permanent row failure')
        w.processed.push(row.id)
      } })
    } catch (error) {
      if (error instanceof CronScanPartialFailureError && error.progress.busy) busyFailures.push(error)
      throw error
    }
  }
  const winner = runCronStage(w.client, 'test', work)
  const loser = runCronStage(w.client, 'test', work)
  expect((await winner).ok).toBe(false)
  expect(JSON.parse(w.client.setting.values.get('CRON_STATUS:test')!).ok).toBe(false)
  releaseLoser()
  expect(await loser).toMatchObject({ ok: false, errors: 1, lastSuccessAt: previousSuccess })
  expect(busyFailures).toHaveLength(1)
  expect(busyFailures[0].progress).toMatchObject({ busy: true, cursor: 'B', scanned: 0, errors: 1, quarantined: 1, lastSuccessAt: previousSuccess })
  expect(JSON.parse(w.client.setting.values.get('CRON_STATUS:test')!)).toMatchObject({ ok: false, errors: 1, lastSuccessAt: previousSuccess })
  expect(w.processed).toEqual(['A'])
  expect(acquisitions).toBe(2)
})

test('an expired worker can be resumed from the last durable item', async () => {
  const w = scanWorld()
  w.client.setting.values.set('CRON_SCAN:test', JSON.stringify({ cursor: '2', lease: 'old', leaseUntil: 1 }))
  await runCursorScan(w.client, w.input)
  expect(w.processed).toEqual(['3', '4', '5'])
})

test('a time budget stops after the in-flight item and resumes the next item', async () => {
  const w = scanWorld()
  const first = await runCursorScan(w.client, { ...w.input, budgetMs: 10, process: async (row) => {
    w.processed.push(row.id)
    await new Promise((resolve) => setTimeout(resolve, 20))
  } })
  expect(first.complete).toBe(false)
  expect(first.cursor).toBe('1')
  await runCursorScan(w.client, w.input)
  expect(w.processed).toEqual(['1', '2', '3', '4', '5'])
})
