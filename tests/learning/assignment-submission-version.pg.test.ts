import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'assignment-version-' + crypto.randomUUID()
const actor = { id: prefix + '-student', role: 'STUDENT', name: 'Student', email: prefix + '@example.test' }
const programId = prefix + '-program', assignmentId = prefix + '-assignment'
const oldKey = 'assignments/' + prefix + '/old.pdf', newKey = 'assignments/' + prefix + '/new.pdf'
const deleted: string[] = []
let afterRead: (() => Promise<unknown>) | undefined
const db = raw.$extends({ query: { assignmentSubmission: {
  async findUnique({ args, query }) {
    const result = await query(args)
    const change = afterRead
    afterRead = undefined
    await change?.()
    return result
  },
} } })

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor, requireAdmin: async () => ({ id: prefix + '-admin', name: 'Admin', role: 'ADMIN' }) }))
const notifications = await import('@/lib/notify')
mock.module('@/lib/notify', () => ({ ...notifications, notify: async () => null }))
const storage = await import('@/lib/storage')
mock.module('@/lib/storage', () => ({ ...storage,
  storeFileBuffer: async () => ({ provider: 'LOCAL', key: newKey, url: null }),
  deleteStoredFile: async (key: string) => { deleted.push(key); return true },
}))
const student = await import('../../src/app/api/assignments/route')
const admin = await import('../../src/app/api/admin/assignments/route')

beforeAll(async () => {
  if (!url) return
  await raw.user.create({ data: { ...actor, password: 'test-only' } })
  await raw.program.create({ data: { id: programId, slug: programId, titleAr: 'QA', description: 'QA', category: 'DIPLOMA' } })
  await raw.enrollment.create({ data: { programId, userId: actor.id } })
  await raw.programAssignment.create({ data: { id: assignmentId, programId, title: 'QA assignment', description: 'QA', semester: 1 } })
})
afterAll(async () => {
  if (url) {
    await raw.programAssignment.deleteMany({ where: { id: assignmentId } })
    await raw.enrollment.deleteMany({ where: { programId } })
    await raw.program.deleteMany({ where: { id: programId } })
    await raw.user.deleteMany({ where: { id: actor.id } })
  }
  await raw.$disconnect()
})
const where = { assignmentId_userId: { assignmentId, userId: actor.id } }
const submit = (body: BodyInit, json = false) => student.POST(new NextRequest('http://localhost/api/assignments', {
  method: 'POST', body, ...(json ? { headers: { 'content-type': 'application/json' } } : {}),
}))

pg('a grade committed during a student upload survives and only the unused new file is discarded', async () => {
  await raw.assignmentSubmission.create({ data: { assignmentId, userId: actor.id, answerText: 'Reviewed answer', fileStorageKey: oldKey } })
  afterRead = () => raw.assignmentSubmission.update({ where, data: { status: 'GRADED', score: 8, feedback: 'Reviewed', gradedAt: new Date() } })
  const form = new FormData()
  form.set('assignmentId', assignmentId)
  form.set('file', new File(['%PDF-1.4\n%%EOF'], 'replacement.pdf', { type: 'application/pdf' }))
  const response = await submit(form)
  expect(response.status).toBe(409)
  expect((await response.json()).code).toBe('SUBMISSION_CHANGED')
  expect(await raw.assignmentSubmission.findUniqueOrThrow({ where })).toMatchObject({
    status: 'GRADED', score: 8, feedback: 'Reviewed', answerText: 'Reviewed answer', fileStorageKey: oldKey,
  })
  expect(deleted).toEqual([newKey])
})

pg('concurrent first submissions keep the winning answer and a stale grading screen cannot grade its replacement', async () => {
  await raw.assignmentSubmission.deleteMany({ where: { assignmentId } })
  afterRead = () => raw.assignmentSubmission.create({ data: { assignmentId, userId: actor.id, answerText: 'First saved answer' } })
  const res = await submit(JSON.stringify({ assignmentId, answerText: 'Concurrent answer' }), true)
  expect(res.status).toBe(409)
  const original = await raw.assignmentSubmission.findUniqueOrThrow({ where })
  expect(original.answerText).toBe('First saved answer')
  const retry = await submit(JSON.stringify({ assignmentId, answerText: 'Revised answer' }), true)
  expect(retry.status).toBe(200)
  const revision = await raw.assignmentSubmission.findUniqueOrThrow({ where })
  expect(revision.submittedAt > original.submittedAt).toBe(true)
  const response = await admin.PATCH(new NextRequest('http://localhost/api/admin/assignments', {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ submissionId: original.id, expectedSubmittedAt: original.submittedAt.toISOString(), score: 8, status: 'GRADED' }),
  }))
  expect(response.status).toBe(409)
  expect((await response.json()).code).toBe('SUBMISSION_CHANGED')
  for (const score of [false, true, [8], {}, '']) {
    const invalid = await admin.PATCH(new NextRequest('http://localhost/api/admin/assignments', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ submissionId: revision.id, expectedSubmittedAt: revision.submittedAt.toISOString(), score, status: 'GRADED' }),
    }))
    expect(invalid.status).toBe(400)
  }
  expect(await raw.assignmentSubmission.findUniqueOrThrow({ where })).toMatchObject({ status: 'SUBMITTED', score: null, answerText: 'Revised answer' })
})
