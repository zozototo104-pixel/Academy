import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest, NextResponse } from 'next/server'
const RequestClass = NextRequest
const ResponseClass = NextResponse

let providerStepsQueued = 0
let jobWrites = 0
let questions: Array<{ id: string; status: string; qualityFlags: string }> = []
const job = { id: 'fake-job', programId: 'fake-program', unitId: 'fake-unit', requested: 4, saved: 0, status: 'QUEUED', lockedUntil: null as Date | null }
let currentJob = { ...job }
let acquireLeaseOnWrite: Date | null = null
mock.module('next/server', () => ({ NextRequest: RequestClass, NextResponse: ResponseClass, after: () => { providerStepsQueued++ } }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'fake-admin' }) }))
mock.module('@/lib/db', () => ({ db: {
  questionBankGenerationJob: {
    findUnique: async () => ({ ...currentJob }),
    updateMany: async ({ where, data }: { where: Partial<typeof job>; data: Partial<typeof job> }) => {
      jobWrites++
      if (acquireLeaseOnWrite) currentJob = { ...currentJob, status: 'RUNNING', lockedUntil: acquireLeaseOnWrite }
      const matches = (Object.keys(where) as Array<keyof typeof job>).every((key) => currentJob[key] === where[key])
      if (matches) currentJob = { ...currentJob, ...data }
      return { count: matches ? 1 : 0 }
    },
  },
  questionBankItem: { findMany: async () => questions },
} }))
mock.module('@/lib/question-bank-job', () => ({
  questionBankJobCanRunStep: () => true,
  questionBankJobHasActiveLock: () => false,
  readQuestionBankJobTrace: async () => null,
  readUnitQuestionGenerationReadiness: async () => ({ state: 'NO_ELIGIBLE_SOURCE', eligibleKnowledgeItems: 0 }),
  runQuestionBankGenerationJobStep: async () => { throw new Error('a read-only request must never run a provider step') },
}))
const { GET } = await import('../../src/app/api/admin/question-bank-jobs/[id]/route')
const readJob = (readOnly: boolean) => GET(new NextRequest('http://localhost/api/admin/question-bank-jobs/fake-job' + (readOnly ? '?readOnly=1' : '')), { params: Promise.resolve({ id: job.id }) })

beforeEach(() => {
  providerStepsQueued = 0
  jobWrites = 0
  questions = []
  currentJob = { ...job }
  acquireLeaseOnWrite = null
})

test('read-only question job status reports eligible evidence without scheduling a step', async () => {
  const result = await readJob(true)
  expect(result.status).toBe(200)
  expect(result.headers.get('Cache-Control')).toBe('private, no-store')
  expect((await result.json()).job.generationReadiness).toEqual({ state: 'NO_ELIGIBLE_SOURCE', eligibleKnowledgeItems: 0 })
  expect(providerStepsQueued).toBe(0)
  expect(jobWrites).toBe(0)
  await readJob(false)
  expect(providerStepsQueued).toBe(1)
})

test('read-only question job status does not complete a job even when questions are ready', async () => {
  questions = Array.from({ length: 4 }, (_, i) => ({ id: String(i), status: 'APPROVED', qualityFlags: 'SOURCE_GROUNDED' }))
  const result = await readJob(true)
  expect((await result.json()).job.readyToBuild).toBe(true)
  expect(jobWrites).toBe(0)
  expect(providerStepsQueued).toBe(0)
  await readJob(false)
  expect(jobWrites).toBe(1)
})

test('normal status polling cannot complete a ready job after a worker acquires its lease', async () => {
  questions = Array.from({ length: 4 }, (_, i) => ({ id: String(i), status: 'APPROVED', qualityFlags: 'SOURCE_GROUNDED' }))
  acquireLeaseOnWrite = new Date(Date.now() + 60_000)
  const result = await readJob(false)
  expect(result.status).toBe(200)
  const response = await result.json()
  expect(response.job.status).toBe('RUNNING')
  expect(response.job.lockedUntil).toBe(acquireLeaseOnWrite.toISOString())
  expect(jobWrites).toBe(1)
  expect(providerStepsQueued).toBe(0)
})
