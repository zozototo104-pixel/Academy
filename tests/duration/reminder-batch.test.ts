import { expect, mock, test } from 'bun:test'
import { settingStore } from '../helpers/setting-store'

const now = new Date('2026-11-30T08:00:00Z')
const notices = new Map<string, any>()
const rows = Array.from({ length: 3 }, (_, i) => ({
  id: `enr-${i}`, userId: `student-${i}`, programId: 'program', status: 'ACTIVE',
  createdAt: new Date('2026-11-01T08:00:00Z'),
  academicStartedAt: new Date('2026-11-01T08:00:00Z') as Date | null,
  renewedUntil: null as Date | null,
  extensionDays: 0, lastReminderAt: null as Date | null,
  program: { id: 'program', titleAr: 'برنامج اختبار', category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 1 },
  user: { name: 'طالب اختبار', email: `student-${i}@example.test` },
}))
let failingReminder = false
const sameValue = (actual: any, expected: any) => {
  if (actual instanceof Date || expected instanceof Date) {
    return actual instanceof Date && expected instanceof Date && actual.getTime() === expected.getTime()
  }
  return actual === expected
}
const db: any = {
  setting: settingStore(),
  enrollment: {
    findMany: async ({ where, take }: any) => rows
      .filter((r) => !where.status?.in || where.status.in.includes(r.status))
      .filter((r) => !where.id || r.id > where.id.gt)
      .slice(0, take),
    update: async ({ where, data }: any) => {
      const row = rows.find((r) => r.id === where.id)!
      Object.assign(row, data)
      return row
    },
    updateMany: async ({ where, data }: any) => {
      const row = rows.find((r) => Object.entries(where).every(([field, expected]) => sameValue((r as any)[field], expected)))
      if (!row) return { count: 0 }
      Object.assign(row, data)
      return { count: 1 }
    },
  },
  unit: { findMany: async () => [{ id: 'unit', title: 'وحدة', semester: 1, order: 1, status: 'APPROVED' }] },
  semesterResultApproval: { findMany: async () => [] },
  enrollmentSemesterState: { findMany: async () => [] },
  programExtensionRequest: { findMany: async () => [] },
  programAssignment: { findMany: async () => [] },
  assignmentSubmission: { findMany: async () => [] },
  exam: { findMany: async () => [] },
  examAttempt: { findMany: async () => [] },
  notificationOutbox: {
    create: async ({ data }: any) => {
      if (failingReminder && data.recipientUserId === 'student-2') throw new Error('outbox unavailable')
      if (notices.has(data.idempotencyKey)) throw Object.assign(new Error('duplicate'), { code: 'P2002' })
      notices.set(data.idempotencyKey, data)
      return data
    },
    findUnique: async ({ where }: any) => notices.get(where.idempotencyKey),
  },
  $transaction: async (work: any) => {
    const rowsBefore = structuredClone(rows)
    const noticesBefore = structuredClone([...notices])
    try {
      return await work(db)
    } catch (error) {
      rows.forEach((row, index) => {
        for (const field of Object.keys(row)) delete (row as any)[field]
        Object.assign(row, rowsBefore[index])
      })
      notices.clear()
      for (const [key, notice] of noticesBefore) notices.set(key, notice)
      throw error
    }
  },
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/notify', () => ({ audit: async () => {}, notify: async () => {}, notifyAdmins: async () => {} }))
mock.module('@/lib/mailer', () => ({ sendEmail: async () => true, sendEmailDetailed: async () => { throw new Error('worker must queue delivery') }, emailTemplate: () => '' }))
mock.module('@/lib/final-grade', () => ({ calculateFinalGrade: async () => ({ score: 75 }) }))

test('daily reminders resume a bounded batch and recover a failed queue write without duplicates', async () => {
  const claimWhere = {
    id: rows[0].id, status: rows[0].status, academicStartedAt: rows[0].academicStartedAt,
    renewedUntil: rows[0].renewedUntil, extensionDays: rows[0].extensionDays,
    lastReminderAt: rows[0].lastReminderAt,
  }
  expect(await db.enrollment.updateMany({
    where: { ...claimWhere, status: 'WAITING_HUMAN_COHORT' }, data: { lastReminderAt: now },
  })).toEqual({ count: 0 })
  expect(await db.enrollment.updateMany({
    where: { ...claimWhere, academicStartedAt: new Date('2026-11-02T08:00:00Z') }, data: { lastReminderAt: now },
  })).toEqual({ count: 0 })
  expect(rows[0].lastReminderAt).toBeNull()

  const { processDailyReminders } = await import('../../src/lib/student-reminders')
  const first = await processDailyReminders(now, { limit: 2 })
  expect(first).toMatchObject({ checked: 2, reminded: 2, errors: 0 })
  expect(first.progress?.complete).toBe(false)
  failingReminder = true
  const failed = await processDailyReminders(now)
  expect(failed.errors).toBe(1)
  expect(rows[2].lastReminderAt).toBeNull()
  failingReminder = false
  const next = await processDailyReminders(now)
  expect(next).toMatchObject({ checked: 3, reminded: 1, errors: 0 })
  expect(notices.size).toBe(3)
  expect([...notices.values()].every((r) => r.kind === 'STUDENT_REMINDER' && r.recipientUserId)).toBe(true)
  expect((await processDailyReminders(now)).reminded).toBe(0)
  expect(notices.size).toBe(3)
})
