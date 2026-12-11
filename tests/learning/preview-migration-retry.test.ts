import { expect, test } from 'bun:test'
import { directNeonPreviewMigrationUrl, retryPreviewMigration } from '../../scripts/preview-migration-retry'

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

test('isolated Neon migration uses the direct endpoint while preserving database identity and TLS', () => {
  const pooled = 'postgresql://test:p%40ss@ep-fixture-pooler.us-east-2.aws.neon.tech:5432/academy_qa?sslmode=require&pgbouncer=true&schema=public'
  const direct = new URL(directNeonPreviewMigrationUrl(pooled))
  expect(direct.hostname).toBe('ep-fixture.us-east-2.aws.neon.tech')
  expect(direct.pathname).toBe('/academy_qa')
  expect(direct.username).toBe('test')
  expect(direct.password).toBe('p%40ss')
  expect(direct.port).toBe('5432')
  expect(direct.searchParams.get('sslmode')).toBe('require')
  expect(direct.searchParams.get('schema')).toBe('public')
  expect(direct.searchParams.has('pgbouncer')).toBe(false)
})

test('does not rewrite direct, unrelated or malformed endpoints', () => {
  for (const value of [
    'postgresql://test@ep-fixture.us-east-2.aws.neon.tech/academy_qa',
    'postgresql://test@ep-fixture-pooler.us-east-2.aws.neon.tech.example.test/academy_qa',
    'postgresql://test@database-pooler.example.test/academy_qa',
    'https://ep-fixture-pooler.us-east-2.aws.neon.tech/academy_qa',
    'invalid',
  ]) {
    expect(directNeonPreviewMigrationUrl(value)).toBe(value)
  }
})
