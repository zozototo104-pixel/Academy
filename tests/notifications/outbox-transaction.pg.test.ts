import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { CronScanBusyError, runCursorScan } from '../../src/lib/cron-scan'
import { runCronStage } from '../../src/lib/cron-stage'

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) throw new Error('A dedicated local academy_audit database is required')
}
const pgTest = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/mailer', () => ({ sendEmailDetailed: async () => { throw new Error('No real delivery in integration tests') }, emailTemplate: () => '' }))
const { enqueueOutbox } = await import('../../src/lib/outbox')
const event = { key: 'audit-pg:duplicate', kind: 'GENERAL', title: 'اختبار', body: 'اختبار' }
afterAll(async () => {
  if (url) {
    await db.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'audit-pg:' } } })
    await db.setting.deleteMany({ where: { key: { in: [
      'AUDIT_PG_AFTER_ENQUEUE', 'CRON_SCAN:audit-pg', 'CRON_STATUS:audit-pg:stage-overlap',
      'CRON_STATUS:audit-pg:late-success', 'CRON_STATUS:audit-pg:late-failure',
    ] } } })
  }
  await db.$disconnect()
})

pgTest('a duplicate enqueue does not abort the surrounding PostgreSQL transaction', async () => {
  const first = await enqueueOutbox(db, event)
  const second = await db.$transaction(async (tx) => {
    const result = await enqueueOutbox(tx, event)
    await tx.setting.upsert({ where: { key: 'AUDIT_PG_AFTER_ENQUEUE' }, create: { key: 'AUDIT_PG_AFTER_ENQUEUE', value: 'committed' }, update: { value: 'committed' } })
    return result
  })
  expect(second.id).toBe(first.id)
  expect((await db.setting.findUnique({ where: { key: 'AUDIT_PG_AFTER_ENQUEUE' } }))?.value).toBe('committed')
})

pgTest('an enclosing failure rolls back the outbox event with its business transaction', async () => {
  await expect(db.$transaction(async (tx) => {
    await enqueueOutbox(tx, { ...event, key: 'audit-pg:rollback' })
    throw new Error('rollback')
  })).rejects.toThrow('rollback')
  expect(await db.notificationOutbox.count({ where: { idempotencyKey: 'audit-pg:rollback' } })).toBe(0)
})

pgTest('database leases serialize two simultaneous scans and persist their next position', async () => {
  const processed: string[] = []
  const rows = ['1', '2', '3'].map((id) => ({ id }))
  let signalStarted!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => { signalStarted = resolve })
  const held = new Promise<void>((resolve) => { release = resolve })
  const input = {
    key: 'audit-pg', batchSize: 2, limit: 2,
    load: async (after: string | null, take: number) => rows.filter((row) => !after || row.id > after).slice(0, take),
    process: async (row: { id: string }) => {
      processed.push(row.id)
      if (row.id === '1') { signalStarted(); await held }
    },
  }
  const first = runCursorScan(db, input)
  await started
  const concurrent = await runCursorScan(db, input).catch((error) => error)
  release()
  await first
  expect(concurrent).toBeInstanceOf(CronScanBusyError)
  expect(concurrent.progress.busy).toBe(true)
  await runCursorScan(db, input)
  expect(processed).toEqual(['1', '2', '3'])
})

function deferred() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

pgTest('a busy PostgreSQL stage cannot publish health while its owner fails', async () => {
  const name = 'audit-pg:stage-overlap'
  const key = `CRON_STATUS:${name}`
  const lastSuccessAt = '2026-01-01T00:00:00.000Z'
  const initial = JSON.stringify({ ok: true, errors: 0, lastSuccessAt, lastRunAt: lastSuccessAt })
  await db.setting.upsert({ where: { key }, create: { key, value: initial }, update: { value: initial } })
  const started = deferred()
  const held = deferred()
  const owner = runCronStage(db, name, async () => {
    started.release()
    await held.promise
    throw new Error('synthetic stage failure')
  })
  try {
    await started.promise
    const before = (await db.setting.findUniqueOrThrow({ where: { key } })).value
    let duplicateWork = false
    const busy = await runCronStage(db, name, async () => { duplicateWork = true; return 0 })
    expect(busy).toMatchObject({ ok: false, busy: true, errors: 0, lastSuccessAt })
    expect(duplicateWork).toBe(false)
    expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe(before)
  } finally {
    held.release()
    await owner
  }
  expect(JSON.parse((await db.setting.findUniqueOrThrow({ where: { key } })).value))
    .toMatchObject({ ok: false, errors: 1, lastSuccessAt, lease: null, leaseUntil: 0 })
})

for (const oldFails of [false, true]) {
  pgTest(`PostgreSQL fences late ${oldFails ? 'failure' : 'success'} after stage lease takeover`, async () => {
    const name = `audit-pg:${oldFails ? 'late-failure' : 'late-success'}`
    const key = `CRON_STATUS:${name}`
    await db.setting.deleteMany({ where: { key } })
    const started = deferred()
    const held = deferred()
    const old = runCronStage(db, name, async () => {
      started.release()
      await held.promise
      if (oldFails) throw new Error('old owner failed')
      return 'old success'
    })
    let newestRaw = ''
    try {
      await started.promise
      const state = JSON.parse((await db.setting.findUniqueOrThrow({ where: { key } })).value)
      // Only this synthetic fixture lease is expired; no real clock or rows change.
      await db.setting.update({ where: { key }, data: { value: JSON.stringify({ ...state, leaseUntil: 0 }) } })
      const successor = await runCronStage(db, name, async () => {
        if (!oldFails) throw new Error('new owner failed')
        return 'new success'
      })
      expect(successor.ok).toBe(oldFails)
      newestRaw = (await db.setting.findUniqueOrThrow({ where: { key } })).value
    } finally {
      held.release()
      await old
    }
    expect((await old).busy).toBe(true)
    expect((await db.setting.findUniqueOrThrow({ where: { key } })).value).toBe(newestRaw)
  })
}

pgTest('a committed intent survives an interrupted local upload and reclaims its private file', async () => {
  const parsed = new URL(url!)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) throw Error('Dedicated local database required')
  const { storeFileBuffer, deleteStoredFile } = await import('../../src/lib/storage')
  const { reconcileProofUploads, PROOF_INTENT_PREFIX } = await import('../../src/lib/payment-proof-write')
  let storageKey = ''
  try {
    const object = await storeFileBuffer({
      namespace: 'payment-proofs/' + randomUUID(), fileName: 'fixture.txt',
      mimeType: 'text/plain', buffer: Buffer.from('fixture'),
      beforeWrite: async key => {
        storageKey = key
        await db.setting.create({ data: { key: PROOF_INTENT_PREFIX + storageKey, value: '' } })
        await expect(fs.stat(path.join('.data/private-uploads', storageKey))).rejects.toThrow()
      },
    })
    expect(object.provider).toBe('local')
    const file = path.join('.data/private-uploads', storageKey)
    expect(await fs.readFile(file, 'utf8')).toBe('fixture')
    const sweep = () => reconcileProofUploads(db, key => deleteStoredFile(key, true))
    expect((await sweep()).checked).toBe(0)
    await db.setting.update({ where: { key: PROOF_INTENT_PREFIX + storageKey }, data: { updatedAt: new Date(0) } })
    expect(await sweep()).toEqual({ checked: 1, failed: 0 })
    await expect(fs.stat(file)).rejects.toThrow()
    expect(await db.setting.count({ where: { key: PROOF_INTENT_PREFIX + storageKey } })).toBe(0)
  } finally {
    if (storageKey) {
      await deleteStoredFile(storageKey, true)
      await db.setting.deleteMany({ where: { key: PROOF_INTENT_PREFIX + storageKey } })
    }
  }
})
