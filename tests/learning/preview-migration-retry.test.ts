import { expect, test } from 'bun:test'
import { retryPreviewMigration } from '../../scripts/preview-migration-retry'

const busy = { status: 1, output: 'Error: P1002\nTimed out trying to acquire a postgres advisory lock (SELECT pg_advisory_lock(123))' }
const ok = { status: 0, output: 'Applied all migrations.' }

test('attested preview migration can finish after a real advisory lock timeout', async () => {
  const attempts = [busy, ok], delays: number[] = [], retries: number[] = []
  expect(await retryPreviewMigration(() => attempts.shift()!,async ms => { delays.push(ms) }, ms => retries.push(ms))).toEqual(ok)
  expect(delays).toEqual([2000])
  expect(retries).toEqual(delays)
})

test('preview retries are bounded and do not swallow repeated lock errors', async () => {
  const delays: number[] = []
  let attempts = 0
  expect(await retryPreviewMigration(() => { attempts++; return busy }, async ms => { delays.push(ms) }, () => {})).toEqual(busy)
  expect(attempts).toBe(3)
  expect(delays).toEqual([2000,4000])
})

test('invalid SQL, generic connectivity timeout and child termination are not retried', async () => {
  const unsafeToRetry = [
    { status:1, output:'Error: P3018\nA migration failed to apply' },
    { status:1, output:'Error: P1002\nThe database server was reached but timed out' },
    { status:null, output:busy.output },
    { status:0, output:busy.output },
  ]
  for (const result of unsafeToRetry) {
    let calls = 0
    expect(await retryPreviewMigration(() => { calls++; return result }, async () => { throw Error('unexpected retry') }, () => {})).toEqual(result)
    expect(calls).toBe(1)
  }
})
