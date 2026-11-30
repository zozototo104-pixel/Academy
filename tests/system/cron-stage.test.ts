import { expect, spyOn, test } from 'bun:test'
import { runCronStage } from '../../src/lib/cron-stage'
import { runCursorScan } from '../../src/lib/cron-scan'
import { settingStore } from '../helpers/setting-store'

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

test('zero activity is healthy; a later failure keeps the real last success', async () => {
  const client = { setting: settingStore() }
  const first = await runCronStage(client, 'test', async () => 0)
  expect(first.ok).toBe(true)
  expect(first.busy).toBe(false)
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

test('a busy invocation does no work or health write while the owner later fails', async () => {
  const client = { setting: settingStore() }
  const processing = deferred()
  const finish = deferred()
  const owner = runCronStage(client, 'test', async () => {
    processing.release()
    await finish.promise
    throw new Error('permanent row failure')
  })
  await processing.promise
  const leased = client.setting.values.get('CRON_STATUS:test')!
  expect(JSON.parse(leased)).toMatchObject({ ok: false, errors: 0, lastSuccessAt: null })
  let duplicateCalls = 0
  expect(await runCronStage(client, 'test', async () => { duplicateCalls++; return 0 })).toMatchObject({
    ok: false, busy: true, errors: 0, lastSuccessAt: null, result: null,
  })
  expect(duplicateCalls).toBe(0)
  expect(client.setting.values.get('CRON_STATUS:test')).toBe(leased)
  finish.release()
  expect(await owner).toMatchObject({ ok: false, busy: false, errors: 1, lastSuccessAt: null })
  expect(JSON.parse(client.setting.values.get('CRON_STATUS:test')!)).toMatchObject({
    ok: false, errors: 1, lastSuccessAt: null, lease: null,
  })
})

test('a live stage lease preserves previous failure and its last genuine success', async () => {
  const client = { setting: settingStore() }
  const previousSuccess = '2026-01-01T00:00:00.000Z'
  const leased = JSON.stringify({
    ok: false, errors: 3, lastSuccessAt: previousSuccess,
    lease: 'active-owner', leaseUntil: Date.now() + 120_000,
  })
  client.setting.values.set('CRON_STATUS:test', leased)
  let calls = 0
  expect(await runCronStage(client, 'test', async () => { calls++; return 0 })).toMatchObject({
    ok: false, busy: true, errors: 3, lastSuccessAt: previousSuccess, result: null,
  })
  expect(calls).toBe(0)
  expect(client.setting.values.get('CRON_STATUS:test')).toBe(leased)
})

test('numeric workers preserve scan busy signals and cannot turn them into zero-activity success', async () => {
  for (const [priorErrors, scanErrors] of [[2, 0], [0, 3], [0, 0]]) {
    const client = { setting: settingStore() }
    const previousSuccess = '2026-01-01T00:00:00.000Z'
    client.setting.values.set('CRON_STATUS:test', JSON.stringify({
      ok: priorErrors === 0, errors: priorErrors, lastRunAt: previousSuccess, lastSuccessAt: previousSuccess,
    }))
    const scan = JSON.stringify({ errors: scanErrors, lease: 'direct-scan-owner', leaseUntil: Date.now() + 120_000 })
    client.setting.values.set('CRON_SCAN:child', scan)
    const value = await runCronStage(client, 'test', async () => {
      await runCursorScan(client, {
        key: 'child', batchSize: 1,
        load: async () => { throw new Error('busy scan must not load') }, process: async () => {},
      })
      return 0
    })
    expect(value).toMatchObject({
      ok: false, busy: true, result: null, errors: Math.max(priorErrors, scanErrors), lastSuccessAt: previousSuccess,
    })
    expect(JSON.parse(client.setting.values.get('CRON_STATUS:test')!)).toMatchObject({
      ok: Math.max(priorErrors, scanErrors) === 0, errors: Math.max(priorErrors, scanErrors),
      lastRunAt: previousSuccess, lastSuccessAt: previousSuccess, lease: null, leaseUntil: 0,
    })
    expect(client.setting.values.get('CRON_SCAN:child')).toBe(scan)
  }
})

test('a delayed stage acquisition loser reads the completed failure without writing over it', async () => {
  const client = { setting: settingStore() }
  const previousSuccess = '2026-01-01T00:00:00.000Z'
  client.setting.values.set('CRON_STATUS:test', JSON.stringify({ ok: true, errors: 0, lastSuccessAt: previousSuccess }))
  const read = client.setting.findUnique
  const bothRead = deferred()
  let reads = 0
  client.setting.findUnique = async (args: any) => {
    const snapshot = await read(args)
    if (reads < 2) {
      reads++
      if (reads === 2) bothRead.release()
      await bothRead.promise
    }
    return snapshot
  }
  const write = client.setting.updateMany
  const releaseLoser = deferred()
  let claims = 0
  client.setting.updateMany = async (args: any) => {
    if (JSON.parse(args.data.value).lease) {
      claims++
      if (claims === 2) await releaseLoser.promise
    }
    return write(args)
  }
  let calls = 0
  const work = async () => { calls++; throw new Error('owner failed') }
  const winner = runCronStage(client, 'test', work)
  const loser = runCronStage(client, 'test', work)
  expect(await winner).toMatchObject({ ok: false, busy: false, errors: 1 })
  const failed = client.setting.values.get('CRON_STATUS:test')
  releaseLoser.release()
  expect(await loser).toMatchObject({ ok: false, busy: true, errors: 1, lastSuccessAt: previousSuccess })
  expect(client.setting.values.get('CRON_STATUS:test')).toBe(failed)
  expect(calls).toBe(1)
})

for (const oldErrors of [0, 1]) {
  test(`an expired owner's delayed ${oldErrors ? 'failure' : 'success'} write cannot overwrite its successor`, async () => {
    const client = { setting: settingStore() }
    const previousSuccess = '2026-01-01T00:00:00.000Z'
    client.setting.values.set('CRON_STATUS:test', JSON.stringify({ ok: true, errors: 0, lastSuccessAt: previousSuccess }))
    let clock = 1000
    const now = spyOn(Date, 'now').mockImplementation(() => clock)
    const completionReached = deferred()
    const releaseCompletion = deferred()
    const write = client.setting.updateMany
    let completions = 0
    client.setting.updateMany = async (args: any) => {
      if (JSON.parse(args.where.value).lease && !JSON.parse(args.data.value).lease) {
        completions++
        if (completions === 1) {
          completionReached.release()
          await releaseCompletion.promise
        }
      }
      return write(args)
    }
    try {
      const old = runCronStage(client, 'test', async () => ({ errors: oldErrors }), (r) => r.errors)
      await completionReached.promise
      clock += 120_001
      const newErrors = oldErrors ? 0 : 1
      const successor = await runCronStage(client, 'test', async () => ({ errors: newErrors }), (r) => r.errors)
      expect(successor).toMatchObject({ ok: newErrors === 0, busy: false, errors: newErrors })
      const authoritative = client.setting.values.get('CRON_STATUS:test')
      releaseCompletion.release()
      expect(await old).toMatchObject({
        ok: false, busy: true, result: null, errors: newErrors, lastSuccessAt: successor.lastSuccessAt,
      })
      expect(client.setting.values.get('CRON_STATUS:test')).toBe(authoritative)
      expect(JSON.parse(authoritative!)).toMatchObject({ ok: newErrors === 0, errors: newErrors, lease: null, leaseUntil: 0 })
    } finally {
      releaseCompletion.release()
      now.mockRestore()
    }
  })
}

test('a health publication failure cannot return success and its fallback remains fenced', async () => {
  const client = { setting: settingStore() }
  const previousSuccess = '2026-01-01T00:00:00.000Z'
  client.setting.values.set('CRON_STATUS:test', JSON.stringify({ ok: true, errors: 0, lastSuccessAt: previousSuccess }))
  const write = client.setting.updateMany
  let failed = false
  client.setting.updateMany = async (args: any) => {
    if (!JSON.parse(args.data.value).lease && !failed) {
      failed = true
      throw new Error('health write unavailable')
    }
    return write(args)
  }
  expect(await runCronStage(client, 'test', async () => 0)).toMatchObject({
    ok: false, busy: false, errors: 1, lastSuccessAt: previousSuccess,
  })
  expect(JSON.parse(client.setting.values.get('CRON_STATUS:test')!)).toMatchObject({
    ok: false, errors: 1, lastSuccessAt: previousSuccess, lease: null,
  })
})

test('a lost response after committed completion cannot undo that health record', async () => {
  const client = { setting: settingStore() }
  const previousSuccess = '2026-01-01T00:00:00.000Z'
  client.setting.values.set('CRON_STATUS:test', JSON.stringify({ ok: true, errors: 0, lastSuccessAt: previousSuccess }))
  const write = client.setting.updateMany
  let committed: string | undefined
  client.setting.updateMany = async (args: any) => {
    const result = await write(args)
    if (!JSON.parse(args.data.value).lease && committed === undefined) {
      committed = client.setting.values.get('CRON_STATUS:test')!
      throw new Error('completion response lost')
    }
    return result
  }
  expect(await runCronStage(client, 'test', async () => 0)).toMatchObject({ ok: false, busy: false, errors: 1 })
  expect(client.setting.values.get('CRON_STATUS:test')).toBe(committed)
  expect(JSON.parse(committed!)).toMatchObject({ ok: true, errors: 0, lease: null })
  expect(JSON.parse(committed!).lastSuccessAt).not.toBe(previousSuccess)
})
