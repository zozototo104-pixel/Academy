import { expect, test } from 'bun:test'
import { runCronStage } from '../../src/lib/cron-stage'
import { settingStore } from '../helpers/setting-store'

test('zero activity is healthy; a later failure keeps the real last success', async () => {
  const client = { setting: settingStore() }
  const first = await runCronStage(client, 'test', async () => 0)
  expect(first.ok).toBe(true)
  expect(first.result).toBe(0)
  const failed = await runCronStage(client, 'test', async () => { throw new Error('database unavailable') })
  expect(failed).toMatchObject({ ok: false, errors: 1, result: null, lastSuccessAt: first.lastSuccessAt })
  expect(JSON.parse(client.setting.values.get('CRON_STATUS:test')!).ok).toBe(false)
})

test('reported delivery failures are partial failures even without an exception', async () => {
  const client = { setting: settingStore() }
  const result = await runCronStage(client, 'email', async () => ({ errors: 2 }), (r) => r.errors)
  expect(result).toMatchObject({ ok: false, errors: 2, lastSuccessAt: null })
})
