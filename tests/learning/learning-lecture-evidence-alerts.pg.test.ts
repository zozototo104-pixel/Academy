import { afterAll, beforeAll, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { lectureEvidenceReviewWhere, recordLectureEvidenceReview } from '../../src/lib/learning-lecture-evidence-alerts'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const p = new URL(url)
  if (p.hostname !== '127.0.0.1' || p.pathname !== '/flexible_ci') throw Error('Local disposable flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const pgTest = url ? test : test.skip
const tag = 'lecture-evidence-' + crypto.randomUUID()
const pid = tag + '-program', cohortId = tag + '-cohort', seriesId = tag + '-series'
const user = (name: string, role: string) => ({ id: tag + '-' + name, name, role, status: 'ACTIVE', email: tag + '-' + name + '@example.test', password: 'disposable-test-only' })
const admin = user('admin', 'ADMIN'), supervisor = user('supervisor', 'SUPERVISOR'), other = user('other', 'SUPERVISOR'), student = user('student', 'STUDENT')
const users = [admin, supervisor, other, student]
const ids = ['missing', 'joined', 'present', 'absent', 'unconfirmed', 'video', 'cancelled'].map(name => tag + '-' + name)
const [missing, joined, present, absent, unconfirmed, video, cancelled] = ids
const now = new Date(), from = new Date(now.getTime() - 3600000)
const start = new Date(now.getTime() - 1800000), end = new Date(now.getTime() - 600000)
const kind = 'LEARNING_LECTURE_EVIDENCE_MISSING'
const oldEnabled = process.env.LECTURES_ENABLED, oldPilot = process.env.LECTURES_PILOT_PROGRAM_IDS

beforeAll(async () => {
  if (!url) return
  process.env.LECTURES_ENABLED = 'true'
  process.env.LECTURES_PILOT_PROGRAM_IDS = pid
  await db.user.createMany({ data: users })
  await db.program.create({ data: { id: pid, slug: pid, titleAr: pid, description: 'Isolated lecture evidence fixtures', category: 'DIPLOMA', active: true, maxStudyDays: 90 } })
  await db.programLearningPlan.create({ data: { programId: pid, supervisorId: supervisor.id, status: 'APPROVED', teachingMode: 'HUMAN_LED', startPolicy: 'MANUAL', approvedAt: from } })
  await db.learningCohort.create({ data: { id: cohortId, programId: pid, title: cohortId, planRevision: 1, startPolicy: 'MANUAL', status: 'SCHEDULE_APPROVED', scheduledStartAt: from, activatedAt: from } })
  const enrollment = await db.enrollment.create({ data: { userId: student.id, programId: pid, status: 'ACTIVE', createdAt: from } })
  await db.learningCohortMember.create({ data: { cohortId, enrollmentId: enrollment.id } })
  await db.lectureSeries.create({ data: { id: seriesId, programId: pid, cohortId, supervisorId: supervisor.id, createdById: supervisor.id, title: 'Evidence', durationMin: 20 } })
  await db.lectureSession.createMany({ data: ids.map(id => ({ id, seriesId, title: id, startsAt: start, endsAt: end, deliveryMode: 'EXTERNAL_LINK' as const, status: id === cancelled ? 'CANCELLED' as const : 'ENDED' as const })) })
  await db.lectureAttendance.createMany({ data: [
    { sessionId: joined, userId: student.id, status: 'JOINED' },
    { sessionId: present, userId: student.id, status: 'PRESENT', confirmedAt: end },
    { sessionId: absent, userId: student.id, status: 'ABSENT', confirmedAt: end },
    { sessionId: unconfirmed, userId: student.id, status: 'PRESENT' },
  ] })
  await db.lectureVideoResource.create({ data: { programId: pid, cohortId, sessionId: video, title: 'Recording', source: 'EXTERNAL', url: 'https://example.test/video', status: 'PUBLISHED' } })
})

afterAll(async () => {
  if (url) {
    await db.notification.deleteMany({ where: { type: kind, body: { contains: pid } } })
    await db.notificationOutbox.deleteMany({ where: { kind, idempotencyKey: { startsWith: 'learning-lecture-evidence:' + tag } } })
    await db.lectureVideoResource.deleteMany({ where: { programId: pid } })
    await db.lectureSeries.deleteMany({ where: { programId: pid } })
    await db.learningCohortMember.deleteMany({ where: { cohortId } })
    await db.enrollment.deleteMany({ where: { programId: pid } })
    await db.learningCohort.deleteMany({ where: { id: cohortId } })
    await db.programLearningPlan.deleteMany({ where: { programId: pid } })
    await db.program.deleteMany({ where: { id: pid } })
    await db.user.deleteMany({ where: { id: { in: users.map(u => u.id) } } })
  }
  await db.$disconnect()
  if (oldEnabled === undefined) delete process.env.LECTURES_ENABLED; else process.env.LECTURES_ENABLED = oldEnabled
  if (oldPilot === undefined) delete process.env.LECTURES_PILOT_PROGRAM_IDS; else process.env.LECTURES_PILOT_PROGRAM_IDS = oldPilot
})

pgTest('review missing or unconfirmed evidence, not confirmed attendance or recordings; notify once without changing attendance', async () => {
  const before = await db.lectureAttendance.findMany({ where: { sessionId: { in: ids } }, orderBy: { sessionId: 'asc' } })
  const candidates = await db.lectureSession.findMany({ where: { id: { in: ids }, ...lectureEvidenceReviewWhere(from, now) }, select: { id: true } })
  expect(candidates.map(row => row.id).sort()).toEqual([missing, joined, unconfirmed].sort())
  for (const id of ids) {
    const run = () => db.$transaction(tx => recordLectureEvidenceReview(tx, id, from, now))
    const count = await run()
    if ([missing, joined, unconfirmed].includes(id)) expect(count).toBeGreaterThanOrEqual(2)
    else expect(count).toBe(0)
    expect(await run()).toBe(0)
  }
  const recipients = await db.notificationOutbox.findMany({ where: { kind, idempotencyKey: { startsWith: 'learning-lecture-evidence:' + tag }, recipientUserId: { in: users.map(u => u.id) } } })
  expect(recipients).toHaveLength(6)
  expect(recipients.every(row => [admin.id, supervisor.id].includes(row.recipientUserId ?? '') && row.status === 'SENT' && row.emailStatus === 'SKIPPED')).toBe(true)
  const notices = await db.notification.findMany({ where: { type: kind, body: { contains: pid }, userId: { in: users.map(u => u.id) } } })
  expect(notices).toHaveLength(6)
  expect(await db.lectureAttendance.findMany({ where: { sessionId: { in: ids } }, orderBy: { sessionId: 'asc' } })).toEqual(before)
}, 30000)
