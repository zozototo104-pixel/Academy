import { expect, test } from 'bun:test'
import { runCursorScan } from '../../src/lib/cron-scan'
import { settingStore } from '../helpers/setting-store'

function scanWorld() {
  const client = { setting: settingStore() }
  const rows = Array.from({ length: 5 }, (_, i) => ({ id: String(i + 1) }))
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

test('failed row stays eligible and last success is not advanced', async () => {
  const w = scanWorld()
  let broken = true
  const input = { ...w.input, process: async (row: { id: string }) => {
    if (row.id === '3' && broken) throw new Error('temporary outage')
    w.processed.push(row.id)
  } }
  await expect(runCursorScan(w.client, input)).rejects.toThrow('temporary outage')
  const state = JSON.parse(w.client.setting.values.get('CRON_SCAN:test')!)
  expect(state).toMatchObject({ cursor: '2', errors: 1, lease: null, lastSuccessAt: null })
  broken = false
  await runCursorScan(w.client, input)
  expect(w.processed).toEqual(['1', '2', '3', '4', '5'])
})

test('overlapping runs cannot process the same leased batch', async () => {
  const w = scanWorld()
  const results = await Promise.all([runCursorScan(w.client, w.input), runCursorScan(w.client, w.input)])
  expect(results.filter((r) => r.busy)).toHaveLength(1)
  expect(w.processed).toEqual(['1', '2', '3', '4', '5'])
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
