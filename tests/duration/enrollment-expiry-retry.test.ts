import { settingStore } from '../helpers/setting-store'
import { expect, mock, test } from 'bun:test'

const notices: any[] = []
let status = 'ACTIVE'
let finalScore: number | null = 85
let calculated: number | null = 0
let unavailable = true
const tx = {
  enrollment: { updateMany: async ({ data }: any) => {
    if (status !== 'ACTIVE') return { count: 0 }
    status = data.status
    finalScore = data.finalScore
    return { count: 1 }
  } },
  program: { findUnique: async () => ({ titleAr: 'برنامج اختبار' }) },
  notificationOutbox: { create: async ({ data }: any) => { notices.push(data); return data } },
}
const db: any = { $transaction: async (work: any) => work(tx) }
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/notify', () => ({ notify: async () => {}, audit: async () => {} }))
mock.module('@/lib/final-grade', () => ({ calculateFinalGrade: async ({ userId }: any) => {
  if (unavailable && (userId === 'student' || userId === 'b')) throw new Error('temporary outage')
  return { score: calculated }
} }))

test('expiry retries after grade failure, publishes zero once and describes incomplete grades accurately', async () => {
  const { closeExpiredEnrollment } = await import('../../src/lib/student-reminders')
  const row = { id: 'test', programId: 'program', userId: 'student', extensionDays: 0 }
  await expect(closeExpiredEnrollment(row)).rejects.toThrow('temporary outage')
  expect([status, finalScore, notices.length]).toEqual(['ACTIVE', 85, 0])
  unavailable = false
  await closeExpiredEnrollment(row)
  await closeExpiredEnrollment(row)
  expect([status, finalScore, notices.length]).toEqual(['EXPIRED', 0, 1])
  expect(notices[0].body).toContain('(0)')
  status = 'ACTIVE'
  calculated = null
  await closeExpiredEnrollment({ ...row, id: 'incomplete' })
  expect(finalScore).toBeNull()
  expect(notices[1].body).toContain('لا توجد درجة نهائية مكتملة')
})

test('a failing grade does not block later students and is retried across sweeps', async () => {
  const now = new Date('2026-11-30')
  const rows = ['a', 'b', 'c'].map(id => ({
    id, userId: id, programId: 'p', status: 'ACTIVE', createdAt: new Date('2025-01-01'),
    renewedUntil: new Date('2026-11-01'), extensionDays: 0, program: { titleAr: 'برنامج', maxStudyDays: 90 },
  }))
  const notices: string[] = []
  unavailable = true
  const empty = { findMany: async () => [] }
  const client = {
    setting: settingStore(), unit: empty, semesterResultApproval: empty, enrollmentSemesterState: empty,
    programExtensionRequest: empty, programAssignment: empty, assignmentSubmission: empty, exam: empty, examAttempt: empty,
    program: { findUnique: async () => rows[0].program },
    enrollment: {
      findMany: async ({ where, take }: any) => rows.filter(r => r.status === 'ACTIVE' && r.id > (where.id?.gt ?? '')).slice(0, take),
      updateMany: async ({ where }: any) => {
        const r = rows.find(row => row.id === where.id && row.status === 'ACTIVE')
        if (r) r.status = 'EXPIRED'
        return { count: r ? 1 : 0 }
      },
    },
    notificationOutbox: { create: async ({ data }: any) => { notices.push(data.recipientUserId); return data } },
    $transaction: async (fn: any) => fn(client),
  }
  Object.assign(db, client)
  const { processDailyReminders } = await import('../../src/lib/student-reminders')
  expect((await processDailyReminders(now)).gradeErrors).toBe(1)
  expect(notices).toEqual(['a', 'c'])
  expect((await processDailyReminders(now)).gradeErrors).toBe(1)
  unavailable = false
  expect((await processDailyReminders(now)).closed).toBe(1)
  expect(notices).toEqual(['a', 'c', 'b'])
})
