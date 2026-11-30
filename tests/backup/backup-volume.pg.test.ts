import { afterAll, expect, mock, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { PrismaClient } from '@prisma/client'

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) throw new Error('Dedicated local academy_audit database required')
}
const pgTest = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
const userId = 'audit-backup-volume-user'
let stored: Buffer | null = null
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/notify', () => ({ audit: async () => {} }))
mock.module('@/lib/storage', () => ({
  storeFileBuffer: async ({ buffer, mimeType }: any) => { stored = buffer; return { provider: 'local', key: 'audit-volume.enc', size: buffer.length, mimeType } },
  readStoredFile: async () => ({ buffer: stored!, mimeType: 'application/octet-stream' }),
  storageErrorMessage: () => 'test storage error',
}))
const { createDatabaseBackup, inspectStoredDatabaseBackup } = await import('../../src/lib/backups')
afterAll(async () => {
  if (url) {
    await db.notification.deleteMany({ where: { userId } })
    await db.user.deleteMany({ where: { id: userId } })
  }
  await db.$disconnect()
})

pgTest('measure a synthetic volume backup and verify its encrypted manifest', async () => {
  const rows = Math.min(50_000, Math.max(100, Number(process.env.AACT_BACKUP_SCALE_ROWS || 5_000)))
  process.env.AACT_BACKUP_ENCRYPTION_KEY = 'local-volume-test-only-encryption-key-0123456789'
  await db.user.create({ data: { id: userId, email: 'audit-backup-volume@example.test', name: 'Volume fixture', password: 'unused' } })
  for (let offset = 0; offset < rows; offset += 250) {
    await db.notification.createMany({ data: Array.from({ length: Math.min(250, rows - offset) }, (_, i) => ({
      id: `audit-volume-${offset + i}`, userId, type: 'GENERAL', title: 'Synthetic volume', body: randomBytes(3_072).toString('base64'),
    })) })
  }
  const baselineRss = process.memoryUsage().rss
  const backup = await createDatabaseBackup('cron')
  const exportPeakRssKiB = process.resourceUsage().maxRSS
  const inspection = await inspectStoredDatabaseBackup({ provider: 'local', key: 'audit-volume.enc' })
  expect(backup.ok).toBe(true)
  expect(backup.counts.Notification).toBe(rows)
  expect(inspection.integrity.valid).toBe(true)
  console.info('BACKUP_VOLUME_MEASUREMENT', JSON.stringify({
    synthetic: true, rows, tables: backup.tables, durationMs: backup.durationMs,
    uncompressedBytes: backup.checksum.uncompressedBytes, encryptedBytes: backup.checksum.encryptedBytes,
    baselineRss, exportPeakRssKiB,
  }))
}, 120_000)
