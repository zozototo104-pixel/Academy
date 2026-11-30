import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { runCursorScan } from '../../src/lib/cron-scan'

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
    await db.setting.deleteMany({ where: { key: { in: ['AUDIT_PG_AFTER_ENQUEUE', 'CRON_SCAN:audit-pg'] } } })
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
  const concurrent = await runCursorScan(db, input)
  release()
  await first
  expect(concurrent.busy).toBe(true)
  await runCursorScan(db, input)
  expect(processed).toEqual(['1', '2', '3'])
})
