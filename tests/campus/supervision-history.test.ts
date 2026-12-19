import { expect, test } from 'bun:test'
import { reconcileLatestSupervisionPage } from '@/lib/supervision-message-order'

test('supervision shows message 101+ and pages older ties only within the authorized thread', () => {
  const child = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    import { NextRequest } from 'next/server'

    const createdAt = new Date('2026-12-19T12:00:00.000Z')
    const fixtures = Array.from({ length: 102 }, (_, index) => ({
      id: 'msg-' + String(index).padStart(3, '0'), admissionId: 'target',
      scope: 'SUPERVISION', createdAt
    }))
    fixtures.push({ id: 'admin-only', admissionId: 'target', scope: 'ADMIN', createdAt })
    fixtures.push({ id: 'foreign', admissionId: 'another', scope: 'SUPERVISION', createdAt })
    let reads = 0
    const inScope = (row, where) => row.admissionId === where.admissionId && row.scope === where.scope
    let actor = { id: 'student', role: 'STUDENT' }
    mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
    mock.module('@/lib/db', () => ({ db: {
      admissionApplication: { findUnique: async ({ where }) => ({
        id: where.id, userId: where.id === 'target' ? 'student' : 'another-student'
      }) },
      supervisorChannelMessage: {
        findFirst: async ({ where }) => fixtures.find(row => inScope(row, where) && row.id === where.id),
        findMany: async ({ where, orderBy, take }) => {
          reads++
          const rows = fixtures.filter(row => inScope(row, where))
          if (where.scope === 'ADMIN') {
            assert.deepEqual(orderBy, { createdAt: 'asc' })
            return rows.slice(0, take)
          }
          assert.deepEqual(orderBy, [{ createdAt: 'desc' }, { id: 'desc' }])
          assert.equal(take, 101)
          return rows.filter(row => !where.OR || row.createdAt < where.OR[0].createdAt.lt ||
            (+row.createdAt === +where.OR[1].createdAt && row.id < where.OR[1].id.lt))
            .sort((a, b) => b.id.localeCompare(a.id)).slice(0, take)
        }
      }
    } }))
    mock.module('@/lib/notify', () => ({ notify: async () => {}, notifyAdmins: async () => {} }))
    mock.module('@/lib/supervisor-thread-ai', () => ({ generateSupervisorThreadReply: async () => null }))
    const { supervisionMessagePage } = await import('./src/lib/supervision-message-page')
    const { GET } = await import('./src/app/api/supervisor/messages/route')
    const get = (admission, scope, before) => GET(new NextRequest('https://example.invalid/api/supervisor/messages?' +
      new URLSearchParams({ admissionId: admission, scope, ...(before === undefined ? {} : {before}) })))

    const latest = await supervisionMessagePage('target')
    assert.equal(latest.messages.length, 100)
    assert.equal(latest.messages.at(-1).id, 'msg-101')
    assert.equal(latest.olderMessagesBefore, 'msg-002')
    const first = await get('target', 'SUPERVISION')
    assert.equal((await first.json()).messages.at(-1).id, 'msg-101')
    const res = await get('target', 'SUPERVISION', latest.olderMessagesBefore)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    const older = await res.json()
    assert.deepEqual(older.messages.map(row => row.id), ['msg-000', 'msg-001'])
    assert.equal(older.olderMessagesBefore, null)
    assert.equal(new Set([...older.messages, ...latest.messages].map(row => row.id)).size, 102)
    assert.equal((await get('target', 'SUPERVISION', 'admin-only')).status, 404)
    assert.equal((await get('target', 'SUPERVISION', 'foreign')).status, 404)
    assert.equal((await get('another', 'SUPERVISION', 'foreign')).status, 403)
    actor = { id: 'admin', role: 'ADMIN' }
    assert.equal((await get('target', 'SUPERVISION', 'msg-002')).status, 403)
    const admin = await get('target', 'ADMIN', 'msg-002')
    assert.deepEqual((await admin.json()).messages.map(row => row.id), ['admin-only'])
    assert.equal(reads, 4)
  `], { stderr: 'pipe' })
  if (child.exitCode !== 0) throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})

test('refresh retains a continuous history, but exposes a new cursor after a disconnected batch', () => {
  const row = (id: string) => ({ id, createdAt: '2026-12-19T12:00:00.000Z' })
  const previous = { messages: [row('001'), row('002')], olderMessagesBefore: null }
  const overlap = { messages: [row('002'), row('003')], olderMessagesBefore: '002' }
  expect(reconcileLatestSupervisionPage(previous, overlap)).toEqual({
    messages: [row('001'), row('002'), row('003')], olderMessagesBefore: null,
  })
  const gap = { messages: [row('201'), row('202')], olderMessagesBefore: '201' }
  expect(reconcileLatestSupervisionPage(previous, gap)).toEqual(gap)
  expect(reconcileLatestSupervisionPage(previous, { messages: [], olderMessagesBefore: null }).messages).toEqual([])
})
