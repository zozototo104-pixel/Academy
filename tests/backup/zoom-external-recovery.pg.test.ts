/// <reference types="bun-types" />
import { afterAll, expect, mock, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const from = process.env.ACADEMY_ZOOM_RECOVERY_SOURCE
const to = process.env.ACADEMY_ZOOM_RECOVERY_TARGET

if (!from || !to) {
  test.skip('Zoom recovery requires two disposable loopback PostgreSQL instances', () => {})
} else {
  const sourceUrl = new URL(from)
  const targetUrl = new URL(to)
  if (sourceUrl.hostname !== '127.0.0.1' || targetUrl.hostname !== '127.0.0.1' ||
      !sourceUrl.port || !targetUrl.port || sourceUrl.port === targetUrl.port) {
    throw new Error('Zoom recovery requires distinct explicit loopback ports')
  }
  const source = new PrismaClient({ datasourceUrl: from })
  const target = new PrismaClient({ datasourceUrl: to })
  const admin = { id: 'rollback-admin', name: 'Synthetic administrator', role: 'ADMIN' }
  const student = { id: 'rollback-student', name: 'Synthetic student', role: 'STUDENT' }
  let actor = admin
  let database = source
  let snapshot: Buffer | undefined
  const routedDb = new Proxy(source, {
    get(_source, key) {
      const value = Reflect.get(database, key, database)
      return typeof value === 'function' ? value.bind(database) : value
    },
  })
  mock.module('@/lib/db', () => ({ db: routedDb }))
  mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
  mock.module('@/lib/notify', () => ({ audit: async () => {}, notify: async () => {} }))
  mock.module('@/lib/mailer', () => ({ sendEmail: async () => { throw new Error('No external mail in this test') } }))
  mock.module('@/lib/storage', () => ({
    storeFileBuffer: async ({ buffer, mimeType }: { buffer: Buffer; mimeType: string }) => {
      snapshot = buffer
      return { provider: 'local', key: 'zoom-recovery.enc', size: buffer.length, mimeType }
    },
    readStoredFile: async () => snapshot ? { buffer: snapshot, mimeType: 'application/octet-stream' } : null,
    storageErrorMessage: () => 'TEST_STORAGE_ERROR',
  }))
  const { GET: listAdmin } = await import('../../src/app/api/admin/lectures/sessions/list/route')
  const { PATCH: edit } = await import('../../src/app/api/admin/lectures/sessions/[id]/route')
  const { GET: listStudent } = await import('../../src/app/api/my/lectures/route')
  const { POST: join } = await import('../../src/app/api/my/lectures/[sessionId]/join/route')
  const { createDatabaseBackup, inspectStoredDatabaseBackup, restoreStoredDatabaseBackup } = await import('../../src/lib/backups')

  afterAll(async () => { await Promise.all([source.$disconnect(), target.$disconnect()]) })

  test('recovery preserves a saved external lecture and attendance through encrypted backup and isolated restore', async () => {
    expect(await source.user.count()).toBe(0)
    expect(await target.user.count()).toBe(0)
    process.env.LECTURES_ENABLED = 'true'
    delete process.env.LECTURES_PILOT_PROGRAM_IDS
    process.env.AACT_BACKUP_ENCRYPTION_KEY = randomBytes(32).toString('hex')
    process.env.AACT_RESTORE_ISOLATED_TARGET = 'YES'
    const programId = 'rollback-program'
    const seriesId = 'rollback-series'
    const meetingUrl = 'https://example.zoom.us/j/123456789'
    await source.user.createMany({ data: [admin, student].map(u => ({ ...u, email: u.id + '@example.test', password: 'synthetic-only' })) })
    await source.program.create({ data: { id: programId, slug: programId, titleAr: 'Synthetic', description: 'Test', category: 'DIPLOMA' } })
    await source.enrollment.create({ data: { userId: student.id, programId } })
    await source.lectureSeries.create({ data: { id: seriesId, programId, supervisorId: admin.id, createdById: admin.id, title: 'Synthetic series', durationMin: 30 } })
    const time = { startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 30 * 60_000) }
    await source.lectureSession.createMany({ data: [
      { ...time, seriesId, id: 'rollback-external', title: 'External Zoom', provider: 'ZOOM_EXTERNAL', meetingUrl },
      { ...time, seriesId, id: 'rollback-legacy', title: 'Legacy link', provider: 'OTHER', meetingUrl: 'https://example.test/legacy' },
    ] })
    await source.lectureAttendance.create({ data: { sessionId: 'rollback-external', userId: student.id, status: 'PRESENT', confirmedById: admin.id, confirmedAt: new Date() } })

    const qr = new NextRequest('http://localhost/?programId=' + programId)
    const params = { params: Promise.resolve({ sessionId: 'rollback-external', id: 'rollback-external' }) }
    const byProvider = ['OTHER', 'ZOOM_EXTERNAL']
    async function assertLists() {
      actor = admin
      let res: Response = await listAdmin(qr)
      expect(res.status).toBe(200)
      expect((await res.json()).sessions.map((row: { provider: string }) => row.provider).sort()).toEqual(byProvider)
      actor = student
      res = await listStudent(qr)
      expect(res.status).toBe(200)
      const rows = (await res.json()).sessions
      expect(rows.map((row: { provider: string }) => row.provider).sort()).toEqual(byProvider)
      expect(rows.every((row: object) => !('meetingUrl' in row) && !('meetingPasscode' in row))).toBe(true)
    }
    await assertLists()
    const blocked = await join(new NextRequest('http://localhost/api/my/lectures/rollback-external/join', { method: 'POST' }), params)
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).code).toBe('ZOOM_EXTERNAL_PAUSED_FOR_RECOVERY')
    const legacy = await join(new NextRequest('http://localhost/api/my/lectures/rollback-legacy/join', { method: 'POST' }), { params: Promise.resolve({ sessionId: 'rollback-legacy' }) })
    expect(legacy.status).toBe(200)
    expect((await legacy.json()).meetingUrl).toBe('https://example.test/legacy')
    actor = admin
    const protectedEdit = await edit(new NextRequest('http://localhost/api/admin/lectures/sessions/rollback-external', {
      method: 'PATCH', body: JSON.stringify({ provider: 'OTHER', meetingUrl: 'https://example.test/changed' }),
    }), params)
    expect(protectedEdit.status).toBe(409)

    expect((await createDatabaseBackup('cron')).counts.LectureSession).toBe(2)
    const descriptor = { provider: 'local', key: 'zoom-recovery.enc', confirm: 'RESTORE' }
    expect((await inspectStoredDatabaseBackup(descriptor)).integrity.valid).toBe(true)
    expect(snapshot?.includes(Buffer.from(meetingUrl))).toBe(false)
    database = target
    const restore = await restoreStoredDatabaseBackup(descriptor)
    expect(restore.encrypted).toBe(true)
    expect(restore.errors).toEqual([])
    const row = await target.lectureSession.findUniqueOrThrow({ where: { id: 'rollback-external' }, include: { series: true, attendances: true } })
    expect(row).toMatchObject({
      provider: 'ZOOM_EXTERNAL', meetingUrl, series: { id: seriesId, programId, supervisorId: admin.id },
      attendances: [{ userId: student.id, status: 'PRESENT', confirmedById: admin.id }],
    })
    await assertLists()
  }, 120_000)
}
