import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const auditActions: string[] = []
const manualFlags: boolean[] = []
let examStatus = 'GENERATING'
let updates = 0
let result = { questionCount: 3, inserted: 0, done: false, status: 'GENERATING' }
mock.module('@/lib/auth', () => ({ requireAdmin: async () => ({ id: 'admin', name: 'QA administrator' }) }))
mock.module('@/lib/rate-limit', () => ({ enforceApiRateLimit: () => null }))
mock.module('@/lib/notify', () => ({ audit: async (_actor: unknown, action: string) => { auditActions.push(action) } }))
mock.module('@/lib/db', () => ({ db: {
  programQuestion: { count: async () => 3 },
  unit: { findMany: async () => [{ id: 'unit', title: 'Fixture', semester: 1, order: 1 }] },
  programExam: {
    findUnique: async () => ({ id: 'exam', programId: 'program', semester: 1, status: examStatus, _count: { attempts: 0, questions: 3 } }),
    update: async () => { updates++ },
  },
} }))
mock.module('@/lib/program-exam-assembly', () => ({
  PROGRAM_EXAM_TARGET: 80, backfillProgramExamAcademicFields: async () => {},
  advanceProgramExamFromVerifiedBank: async (_id: string, options: { manual: boolean }) => { manualFlags.push(options.manual); return result },
}))
const { POST } = await import('../../src/app/api/admin/program-exams/generate/route')
const advance = (action: string, target = { examId: 'exam' } as { examId?: string; programId?: string }) => POST(new NextRequest('http://localhost/api/admin/program-exams/generate', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...target, action }),
}))

beforeEach(() => {
  auditActions.length = 0
  manualFlags.length = 0
  examStatus = 'GENERATING'
  updates = 0
  result = { questionCount: 3, inserted: 0, done: false, status: 'GENERATING' }
})

test('a periodic no-op kick still returns progress but does not impersonate a manual resume in the audit', async () => {
  const response = await advance('kick')
  expect(response.status).toBe(200)
  expect((await response.json()).questionCount).toBe(3)
  expect(manualFlags).toEqual([false])
  expect(auditActions).toEqual([])
})

test('records meaningful automated progress and status transitions with a distinct action', async () => {
  result = { ...result, inserted: 1, questionCount: 4 }
  expect((await advance('kick')).status).toBe(200)
  result = { ...result, inserted: 0, status: 'PAUSED' }
  expect((await advance('kick')).status).toBe(200)
  expect(manualFlags).toEqual([false, false])
  expect(auditActions).toEqual(['ADVANCE_PROGRAM_EXAM_FROM_VERIFIED_BANK', 'ADVANCE_PROGRAM_EXAM_FROM_VERIFIED_BANK'])
})

test('preserves the administrator resume audit even when the attempt saves no questions', async () => {
  expect((await advance('resume')).status).toBe(200)
  expect(manualFlags).toEqual([true])
  expect(auditActions).toEqual(['RESUME_PROGRAM_EXAM_FROM_VERIFIED_BANK'])
})

test('late automatic kicks are read-only for paused, failed and partially reviewed exams', async () => {
  for (const status of ['PAUSED', 'FAILED', 'REVIEW']) {
    examStatus = status
    const response = await advance('kick')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status, questionCount: 3, inserted: 0, resumed: false })
  }
  expect(updates).toBe(0)
  expect(manualFlags).toEqual([])
  expect(auditActions).toEqual([])
})

test('an automatic kick cannot start by program id alone', async () => {
  expect((await advance('kick', { programId: 'program' })).status).toBe(400)
  expect(manualFlags).toEqual([])
  expect(updates).toBe(0)
})

test('an explicit resume can still reopen a paused exam', async () => {
  examStatus = 'PAUSED'
  expect((await advance('resume')).status).toBe(200)
  expect(updates).toBe(1)
  expect(manualFlags).toEqual([true])
})
