import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
import { inviteDeliveryKey, inviteMarkerPrefix, pendingInvitation } from '../../src/lib/campus-graduation-invites'

const certificates = (id: string, email = 'synthetic@example.test', extra = {}) => ({
  id, holderName: 'خريج تجريبي', program: 'برنامج تجريبي', serial: id, enrollmentId: null, admissionId: null,
  user: { id: 'synthetic-student', name: 'خريج تجريبي', email, role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() },
  ceremony: null, ...extra,
})
test('admin invite route claims across both send modes and fails closed when delivery is uncertain', async () => {
  const marks = new Map<string, string>()
  const rows = [certificates('one'), certificates('two', 'SYNTHETIC@example.test')]
  let role = 'ADMIN', calls = 0, cannotRead = false, cannotSave = false
  let outcome: 'SENT' | 'RETRYABLE' | 'UNKNOWN' = 'SENT'
  let start = () => {}
  let unblock = () => {}
  let wait = new Promise<void>((resolve) => { unblock = resolve })
  const started = new Promise<void>((resolve) => { start = resolve })
  mock.module('@/lib/campus-access', () => ({ accessUser: async () => ({ role }) }))
  mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
  mock.module('@/lib/mailer', () => ({
    sendCampusGraduationInviteEmail: async () => { calls++; start(); await wait; return outcome },
  }))
  mock.module('@/lib/db', () => ({ db: {
    certificate: { findMany: async ({ where }: {where: { type: string }}) => {
      expect(where.type).toBe('PROGRAM_COMPLETION')
      return rows
    } },
    setting: {
      findMany: async () => {
        if (cannotRead) throw new Error('read failed')
        return [...marks].map(([key, value]) => ({ key, value }))
      },
      createMany: async ({data: [{key,value}], skipDuplicates}: {data:{key:string;value:string}[];skipDuplicates:boolean}) => {
        expect(skipDuplicates).toBe(true)
        if (marks.has(key)) return { count: 0 }
        marks.set(key, value)
        return { count: 1 }
      },
      updateMany: async ({ where, data }: { where: { key:string;value:string }; data: { value:string } }) => {
        if (cannotSave) throw new Error('write failed')
        if (marks.get(where.key) !== where.value) return {count:0}
        marks.set(where.key, data.value); return {count:1}
      },
      deleteMany: async ({ where }: { where: { key:string;value:string } }) => {
        if (marks.get(where.key) !== where.value) return {count:0}
        marks.delete(where.key); return {count:1}
      },
    },
  } }))
  const { GET, POST } = await import('../../src/app/api/campus/graduation-invites/route')
  const url = 'https://academy.test/api/campus/graduation-invites'
  const post = (body: object) => POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type':'application/json', 'sec-fetch-site':'same-origin' } }))
  role = 'STUDENT'
  expect((await post({all:true})).status).toBe(403)
  role = 'ADMIN'
  cannotRead = true
  expect((await post({all:true})).status).toBe(503)
  expect((await GET(new NextRequest(url))).status).toBe(503)
  expect(calls).toBe(0)
  cannotRead = false
  const first = post({certificateId:'one'})
  await started
  expect((await post({all:true})).status).toBe(400)
  expect((await post({certificateId:'two'})).status).toBe(400)
  expect((await (await GET(new NextRequest(url))).json()).counts).toMatchObject({ review:2, sent:0 })
  unblock()
  expect(await (await first).json()).toMatchObject({ sent:1, unconfirmed:0 })
  expect((await (await GET(new NextRequest(url))).json()).counts).toMatchObject({ review:0, sent:2 })
  expect(calls).toBe(1)
  wait = Promise.resolve()
  marks.clear()
  marks.set(inviteMarkerPrefix + 'one', new Date().toISOString())
  expect((await post({certificateId:'two'})).status).toBe(400)
  expect(calls).toBe(1)
  marks.clear()
  outcome = 'RETRYABLE'
  expect(await (await post({all:true})).json()).toMatchObject({ sent:0, failed:1, unconfirmed:0 })
  expect(marks.size).toBe(0)
  outcome = 'SENT'
  cannotSave = true
  expect(await (await post({all:true})).json()).toMatchObject({ sent:0, unconfirmed:1 })
  expect(marks.get(inviteDeliveryKey('synthetic@example.test'))).toBe(pendingInvitation)
  expect((await post({all:true})).status).toBe(400)
  expect(calls).toBe(3)
})
