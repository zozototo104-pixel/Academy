import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const id = 'manual-set-' + crypto.randomUUID()
const users = ['ADMIN', 'STUDENT', 'STUDENT'].map((role, i) => ({
  id: id + '-' + i, role, email: id + '-' + i + '@example.test', name: 'Synthetic actor', password: 'test-only',
}))
const [admin, first, second] = users
function signal<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
function session(user: typeof admin, pause = false) {
  return { user, pause, pid: signal<number>(), held: signal<void>(), release: signal<void>() }
}
const context = new AsyncLocalStorage<ReturnType<typeof session>>()
// Observe (never replace) the real row locks taken by the two HTTP handlers.
const routeDb = new Proxy(db, {
  get(client, key) {
    if (key !== '$transaction') return Reflect.get(client, key)
    return (run: (tx: unknown) => Promise<unknown>, options: object) => client.$transaction(async tx => {
      const s = context.getStore()!
      const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
      s.pid.resolve(row.pid)
      return run(new Proxy(tx, { get(inner, method) {
        if (method !== '$queryRaw') return Reflect.get(inner, method)
        return async (sql: TemplateStringsArray, ...values: unknown[]) => {
          const result = await inner.$queryRaw(sql, ...values)
          if (s.pause && sql.join('?').includes('FROM "ProgramExam"')) {
            s.held.resolve(); await s.release.promise
          }
          return result
        }
      } }))
    }, { ...options, timeout: 15000 })
  },
})
mock.module('@/lib/db', () => ({ db: routeDb }))
mock.module('@/lib/progression', () => ({ progressionGate: async () => ({ open: true }) }))
mock.module('@/lib/auth', () => ({ requireUser: async () => context.getStore()!.user }))
mock.module('@/lib/exam-attempt-notifications', () => ({ notifyAttemptNeedsReview: async () => {} }))
mock.module('@/lib/notify', () => ({ audit: async () => {}, notifyAdmins: async () => {} }))
mock.module('@/lib/tuition-installments', () => ({ enforceSemesterTuitionGate: async () => ({ ok: true }) }))
mock.module('@/lib/semester-readiness', () => ({ calculateSemesterReadiness: async () => ({ readyMarked: true }) }))
mock.module('@/lib/semester-lifecycle', () => ({ windowContextFor: async () => null, submissionWindowCheck: async () => ({ ok: true }) }))
mock.module('@/lib/exam-attempt-policy', () => ({ EXAM_ATTEMPT_POLICY_SINCE: new Date(0), getExamMaxAttempts: async () => 3 }))
const mutate = await import('../../src/app/api/supervisor/questions/route')
const start = await import('../../src/app/api/program-exam/start/route')
beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: users })
  await db.program.create({ data: { id, slug: id, titleAr: id, description: 'Question set fence QA', category: 'DIPLOMA' } })
  await db.enrollment.createMany({ data: [first, second].map(u => ({ userId: u.id, programId: id, status: 'ACTIVE' })) })
})
afterAll(async () => {
  if (url) {
    await db.programExamAttempt.deleteMany({ where: { exam: { programId: id } } })
    await db.enrollment.deleteMany({ where: { programId: id } })
    await db.program.deleteMany({ where: { id } })
    await db.user.deleteMany({ where: { id: { in: users.map(u => u.id) } } })
  }
  await db.$disconnect()
})
function fixture() {
  return db.programExam.create({ data: {
    programId: id, title: 'Synthetic exam', status: 'READY', totalPoints: 2,
    questions: { create: { order: 1, type: 'ESSAY', text: 'Original', modelAnswer: 'Answer', points: 2, status: 'PUBLISHED' } },
  }, include: { questions: true } })
}
const request = (path: string, method: string, body: unknown) => new NextRequest('http://localhost' + path, { method, body: JSON.stringify(body) })
const take = (s: ReturnType<typeof session>, examId: string) => context.run(s, () =>
  start.POST(request('/api/program-exam/start', 'POST', { examId })))
const add = (s: ReturnType<typeof session>, examId: string) => context.run(s, () =>
  mutate.POST(request('/api/supervisor/questions', 'POST', { kind: 'PROGRAM', examId, type: 'ESSAY', text: 'New', modelAnswer: 'Answer' })))
const remove = (s: ReturnType<typeof session>, questionId: string) => context.run(s, () =>
  mutate.DELETE(request('/api/supervisor/questions', 'DELETE', { kind: 'PROGRAM', questionId })))
async function assertWaiting(waiter: number, holder: number) {
  const end = Date.now() + 4000
  while (Date.now() < end) {
    const [row] = await db.$queryRaw<{ blocked: boolean }[]>`SELECT ${holder}::int = ANY(pg_blocking_pids(${waiter}::int)) AS blocked`
    if (row.blocked) return
    await new Promise(done => setTimeout(done, 10))
  }
  throw Error('Expected a database lock wait, not an accidental scheduling order')
}
async function afterLock(s: ReturnType<typeof session>, call: Promise<Response>) {
  await Promise.race([s.held.promise, call.then(r => { throw Error('Handler finished before taking lock: ' + r.status) })])
}
async function pidOf(s: ReturnType<typeof session>, call: Promise<Response>) {
  return Promise.race([s.pid.promise, call.then(r => { throw Error('Handler finished before transaction: ' + r.status) })])
}
pg('a first start locks out an addition; another student can start the same exam concurrently', async () => {
  const exam = await fixture()
  const holder = session(first, true), editor = session(admin)
  const opening = take(holder, exam.id)
  let adding: Promise<Response> | undefined
  try {
    await afterLock(holder, opening)
    expect((await take(session(second), exam.id)).status).toBe(200)
    adding = add(editor, exam.id)
    await assertWaiting(await pidOf(editor, adding), await holder.pid.promise)
  } finally { holder.release.resolve(); await Promise.allSettled([opening, adding]) }
  expect((await opening).status).toBe(200)
  expect((await adding!).status).toBe(409)
  expect(await db.programExamAttempt.count({ where: { examId: exam.id, status: 'STARTED' } })).toBe(2)
  expect(await db.programQuestion.count({ where: { examId: exam.id } })).toBe(1)
  expect((await db.programExam.findUniqueOrThrow({ where: { id: exam.id } })).totalPoints).toBe(2)
}, 20000)
pg('when deletion wins before first start, start rechecks question eligibility after the row lock', async () => {
  const exam = await fixture()
  const editor = session(admin, true), student = session(first)
  const removing = remove(editor, exam.questions[0].id)
  let beginning: Promise<Response> | undefined
  try {
    await afterLock(editor, removing)
    beginning = take(student, exam.id)
    await assertWaiting(await pidOf(student, beginning), await editor.pid.promise)
  } finally { editor.release.resolve(); await Promise.allSettled([removing, beginning]) }
  expect((await removing).status).toBe(200)
  const result = await beginning!
  expect(result.status).toBe(409)
  expect((await result.json()).code).toBe('EXAM_HAS_NO_QUESTIONS')
  expect(await db.programExamAttempt.count({ where: { examId: exam.id } })).toBe(0)
  expect((await db.programExam.findUniqueOrThrow({ where: { id: exam.id } })).totalPoints).toBe(0)
}, 20000)
