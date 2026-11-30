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
    if (Object.hasOwn(data, 'finalScore')) finalScore = data.finalScore
    return { count: 1 }
  } },
  program: { findUnique: async () => ({ titleAr: 'برنامج اختبار' }) },
  notificationOutbox: { create: async ({ data }: any) => { notices.push(data); return data } },
}
const db: any = { $transaction: async (work: any) => work(tx) }
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/notify', () => ({ notify: async () => {}, audit: async () => {}, notifyAdmins: async () => {} }))
mock.module('@/lib/final-grade', () => ({ calculateFinalGrade: async ({ userId }: any) => {
  if (unavailable && (userId === 'student' || userId === 'b')) throw new Error('temporary outage')
  return { score: calculated }
} }))

test('expiry retries grade failures, publishes zero once and preserves stored grades when incomplete', async () => {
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
  finalScore = 85
  calculated = null
  expect(await closeExpiredEnrollment({ ...row, id: 'incomplete' })).toEqual({ closed: true, finalScore: null })
  expect([status, finalScore, notices.length]).toEqual(['EXPIRED', 85, 2])
  expect(notices[1].body).toContain('لا توجد درجة نهائية مكتملة')
  expect(notices[1].body).not.toContain('(85)')

  status = 'ACTIVE'
  calculated = 92
  expect(await closeExpiredEnrollment({ ...row, id: 'complete' })).toEqual({ closed: true, finalScore: 92 })
  expect([status, finalScore, notices.length]).toEqual(['EXPIRED', 92, 3])
  expect(notices[2].body).toContain('(92)')
})

function expirySweepFixture() {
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
  return { now, rows, notices, client }
}

test('a failing grade does not block later students and is retried across sweeps', async () => {
  const { now, notices } = expirySweepFixture()
  const { processDailyReminders } = await import('../../src/lib/student-reminders')
  expect((await processDailyReminders(now)).gradeErrors).toBe(1)
  expect(notices).toEqual(['a', 'c'])
  expect((await processDailyReminders(now)).gradeErrors).toBe(1)
  unavailable = false
  expect((await processDailyReminders(now)).closed).toBe(1)
  expect(notices).toEqual(['a', 'c', 'b'])
})

test('bounded reminder stages remain failed until a quarantined grade recovers', async () => {
  const { now, rows, notices, client } = expirySweepFixture()
  const { processDailyReminders } = await import('../../src/lib/student-reminders')
  const { runCronStage } = await import('../../src/lib/cron-stage')
  const run = (limit: number) => runCronStage(db, 'bounded-grade', () => processDailyReminders(now, { limit }), result => result.errors)
  const scanState = () => JSON.parse(client.setting.values.get('CRON_SCAN:student-reminders')!)
  const stageState = () => JSON.parse(client.setting.values.get('CRON_STATUS:bounded-grade')!)

  const first = await run(2)
  expect(first).toMatchObject({ ok: false, errors: 1, lastSuccessAt: null })
  expect(first.result).toMatchObject({
    checked: 2, closed: 1, gradeErrors: 1, errors: 1,
    progress: { scanned: 2, cursor: 'b', failed: 1, errors: 1, quarantined: 1 },
  })
  expect(scanState().quarantine.map((entry: { id: string }) => entry.id)).toEqual(['b'])
  expect(notices).toEqual(['a'])

  const later = await run(1)
  expect(later).toMatchObject({ ok: false, errors: 1, lastSuccessAt: null })
  expect(later.result).toMatchObject({
    checked: 1, closed: 1, gradeErrors: 0, errors: 1,
    progress: { scanned: 1, cursor: 'c', failed: 0, errors: 1, quarantined: 1 },
  })
  expect(rows.map(row => row.status)).toEqual(['EXPIRED', 'ACTIVE', 'EXPIRED'])
  expect(notices).toEqual(['a', 'c'])
  expect(stageState()).toMatchObject({ ok: false, errors: 1, lastSuccessAt: null })

  const wrapped = await run(1)
  expect(wrapped.ok).toBe(false)
  expect(wrapped.result?.progress).toMatchObject({ complete: true, cursor: null, quarantined: 1, errors: 1 })
  const retry = await run(2)
  expect(retry).toMatchObject({ ok: false, errors: 2, lastSuccessAt: null })
  expect(retry.result).toMatchObject({ gradeErrors: 1, errors: 2, progress: { failed: 1, quarantined: 1, errors: 2 } })
  expect(scanState().quarantine[0].attempts).toBe(2)

  unavailable = false
  const recovered = await run(2)
  expect(recovered).toMatchObject({ ok: true, errors: 0 })
  expect(recovered.result).toMatchObject({ checked: 1, closed: 1, gradeErrors: 0, errors: 0,
    progress: { complete: true, cursor: null, failed: 0, errors: 0, quarantined: 0 } })
  expect(recovered.lastSuccessAt).not.toBeNull()
  expect(scanState().quarantine).toEqual([])
  expect(stageState()).toMatchObject({ ok: true, errors: 0 })
  expect(rows.every(row => row.status === 'EXPIRED')).toBe(true)
  expect(notices).toEqual(['a', 'c', 'b'])
})

test('a busy reminder scan preserves its signal and the last failed stage health', async () => {
  const { now, notices, client } = expirySweepFixture()
  const { processDailyReminders } = await import('../../src/lib/student-reminders')
  const { CronScanBusyError } = await import('../../src/lib/cron-scan')
  const { runCronStage } = await import('../../src/lib/cron-stage')
  client.setting.values.set('CRON_SCAN:student-reminders', JSON.stringify({
    cursor: null, lease: 'other-worker', leaseUntil: Date.now() + 120_000,
    lastSuccessAt: null, lastErrorAt: null, errors: 0,
    sweep: 0, sweepErrors: 0, quarantine: [], quarantineEvicted: 0,
  }))
  const stageKey = 'CRON_STATUS:busy-reminder'
  const lastSuccessAt = '2026-01-01T00:00:00.000Z'
  client.setting.values.set(stageKey, JSON.stringify({ ok: false, errors: 2, lastSuccessAt, lastRunAt: lastSuccessAt }))
  await expect(processDailyReminders(now)).rejects.toBeInstanceOf(CronScanBusyError)
  const stage = await runCronStage(db, 'busy-reminder', () => processDailyReminders(now), result => result.errors)
  expect(stage).toMatchObject({ ok: false, busy: true, errors: 2, lastSuccessAt, result: null })
  expect(JSON.parse(client.setting.values.get(stageKey)!)).toMatchObject({ ok: false, errors: 2, lastSuccessAt })
  expect(notices).toEqual([])
})
