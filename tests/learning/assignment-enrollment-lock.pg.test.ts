import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
// Second, independent session: the recovery side of the race.
const other = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'assignment-lock-' + crypto.randomUUID()
const actor = { id: prefix + '-student', role: 'STUDENT', name: 'Student', email: prefix + '@example.test' }
const programId = prefix + '-program', assignmentId = prefix + '-assignment'
const stagedKey = 'assignments/' + prefix + '/staged.pdf'
const deleted: string[] = []

mock.module('@/lib/db', () => ({ db: raw }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor, requireAdmin: async () => ({ id: prefix + '-admin', name: 'Admin', role: 'ADMIN' }) }))
const notifications = await import('@/lib/notify')
mock.module('@/lib/notify', () => ({ ...notifications, notify: async () => null }))
const storage = await import('@/lib/storage')
mock.module('@/lib/storage', () => ({ ...storage,
  storeFileBuffer: async () => ({ provider: 'LOCAL', key: stagedKey, url: null }),
  deleteStoredFile: async (key: string) => { deleted.push(key); return true },
}))
const student = await import('../../src/app/api/assignments/route')

beforeAll(async () => {
  if (!url) return
  await raw.user.create({ data: { ...actor, password: 'test-only' } })
  await raw.program.create({ data: { id: programId, slug: programId, titleAr: 'QA', description: 'QA', category: 'DIPLOMA' } })
  await raw.enrollment.create({ data: { programId, userId: actor.id } })
  await raw.programAssignment.create({ data: { id: assignmentId, programId, title: 'QA assignment', description: 'QA', semester: 1 } })
})
afterAll(async () => {
  if (url) {
    await raw.assignmentSubmission.deleteMany({ where: { assignmentId } })
    await raw.programAssignment.deleteMany({ where: { id: assignmentId } })
    await raw.enrollment.deleteMany({ where: { programId } })
    await raw.program.deleteMany({ where: { id: programId } })
    await raw.user.deleteMany({ where: { id: actor.id } })
  }
  await raw.$disconnect()
  await other.$disconnect()
})

pg('two real sessions: recovery to WAITING during upload rejects the save and cleans the staged file', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let locked!: () => void
  const lockedSignal = new Promise<void>((resolve) => { locked = resolve })
  // Session A holds the enrollment row lock, then flips it to WAITING.
  const sessionA = other.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Enrollment" WHERE "userId" = ${actor.id} AND "programId" = ${programId} FOR UPDATE`
    locked()
    await gate
    await tx.enrollment.updateMany({
      where: { userId: actor.id, programId },
      data: { status: 'WAITING_HUMAN_COHORT' },
    })
  })
  await lockedSignal
  // Session B (the route) passes its pre-checks on the still-ACTIVE row,
  // stages the file, then must block on the enrollment lock at save time.
  const form = new FormData()
  form.set('assignmentId', assignmentId)
  form.set('file', new File(['%PDF-1.4\n%%EOF'], 'answer.pdf', { type: 'application/pdf' }))
  const responsePromise = student.POST(new NextRequest('http://localhost/api/assignments', {
    method: 'POST', body: form,
  }))
  await new Promise((resolve) => setTimeout(resolve, 300))
  release()
  await sessionA
  const response = await responsePromise
  expect(response.status).toBe(403)
  expect((await response.json()).code).toBe('ENROLLMENT_NOT_ACTIVE')
  expect(await raw.assignmentSubmission.count({ where: { assignmentId } })).toBe(0)
  expect(deleted).toEqual([stagedKey])
})
