import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'queue-' + crypto.randomUUID()
const pid = tag + '-program', sid = tag + '-student', supervisor = tag + '-supervisor', admin = tag + '-admin', other = tag + '-other'
const inactiveAdmin = tag + '-inactive-admin'
const actors = [sid, supervisor, admin, other, inactiveAdmin]
let actor = { id: supervisor, role: 'SUPERVISOR', name: 'Assigned supervisor' }
mock.module('@/lib/db', () => ({ db: raw }))
mock.module('@/lib/auth', () => ({
  requireUser: async () => actor,
  requireAdmin: async () => { if (actor.role !== 'ADMIN') throw Error('FORBIDDEN'); return actor },
}))
mock.module('@/lib/notify', () => ({ audit: async () => {} }))
const recommendation = await import('../../src/app/api/supervisor/flexible-semester-recommendation/route')
const adminRoute = await import('../../src/app/api/admin/semester-approvals/route')
const queue = await import('../../src/app/api/learning-result-queue/route')
const { notifyOldResultRecommendation, notifyOverdueResultRecommendation, scanOverdueResultRecommendations } = await import('../../src/lib/learning-result-recommendation-notices')
const list = (query = '') => queue.GET(new NextRequest('http://localhost?programId=' + pid + '&' + query))
const semester = 1
const request = (data: object) => new NextRequest('http://localhost', { method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' } })
const endpoint = 'http://localhost?userId=' + sid + '&programId=' + pid + '&semester=1'

afterAll(async () => {
  if (url) {
    const enrollments = await raw.enrollment.findMany({ where: { programId: pid }, select: { id: true } })
    const enrollmentIds = enrollments.map(e => e.id)
    const recommendations = await raw.auditLog.findMany({ where: { actorId: { in: actors }, action: 'RECOMMEND_FLEXIBLE_SEMESTER_RESULT' }, select: { id: true } })
    await raw.notificationOutbox.deleteMany({ where: { OR: [{ recipientUserId: sid }, ...recommendations.flatMap(row => [
      { idempotencyKey: { startsWith: 'flexible-result-recommended:' + row.id + ':' } },
      { idempotencyKey: { startsWith: 'flexible-result-overdue:' + row.id + ':' } },
    ])] } })
    await raw.notification.deleteMany({ where: { userId: { in: actors }, type: { in: ['LEARNING_RESULT_RECOMMENDED','LEARNING_RESULT_RECOMMENDATION_OVERDUE'] } } })
    await raw.auditLog.deleteMany({ where: { actorId: { in: actors } } })
    await raw.gradeApproval.deleteMany({ where: { programId: pid } })
    await raw.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
    await raw.semesterDecision.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
    await raw.semesterResultApproval.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
    await raw.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
    await raw.examAttempt.deleteMany({ where: { userId: sid } })
    await raw.programExamAttempt.deleteMany({ where: { userId: sid } })
    await raw.enrollment.deleteMany({ where: { programId: pid } })
    await raw.program.deleteMany({ where: { id: pid } })
    await raw.user.deleteMany({ where: { id: { in: actors } } })
  }
  await raw.$disconnect()
})

pg('real result queue is scoped, read-only and version-bound, not a list of historic audit events', async () => {
  await raw.user.createMany({ data: actors.map(id => ({ id, name: 'Fixture', email: id + '@example.test', password: 'local-only',
    role: id === sid ? 'STUDENT' : id === admin || id === inactiveAdmin ? 'ADMIN' : 'SUPERVISOR', status: id === inactiveAdmin ? 'DISABLED' : 'ACTIVE' })) })
  await raw.program.create({ data: { id: pid, slug: pid, titleAr: 'QA version-bound result', category: 'MASTERS', description: 'QA isolated', semestersCount: 2, maxStudyDays: 100 } })
  await raw.programLearningPlan.create({ data: { programId: pid, supervisorId: supervisor, outline: 'Test learning', assessmentPlan: 'Current engine', status: 'APPROVED', approvedAt: new Date(), teachingMode: 'HYBRID', contentPolicy: 'MIXED' } })
  const cohort = await raw.learningCohort.create({ data: { programId: pid, title: 'QA', planRevision: 1,
    activatedAt: new Date('2020-01-01'), scheduledStartAt: new Date('2020-01-01'), plannedStartAt: new Date('2020-01-01'), status: 'SCHEDULE_APPROVED', startPolicy: 'DATE' } })
  const enrollment = await raw.enrollment.create({ data: { programId: pid, userId: sid, createdAt: new Date('2020-01-01') } })
  const membership = await raw.learningCohortMember.create({ data: { cohortId: cohort.id, enrollmentId: enrollment.id } })
  const approvals: Array<{ id: string; attemptId: string }> = []
  for (const [order, score] of [70, 90].entries()) {
    const unit = await raw.unit.create({ data: { programId: pid, semester, order, title: 'Unit ' + order, status: 'APPROVED', content: '[]' } })
    const exam = await raw.exam.create({ data: { unitId: unit.id, title: unit.title, status: 'READY' } })
    await raw.question.create({ data: { examId: exam.id, order: 0, type: 'ESSAY', text: 'Fixture quiz question' } })
    const attempt = await raw.examAttempt.create({ data: { userId: sid, examId: exam.id, score, status: 'GRADED', passed: true } })
    approvals.push(await raw.gradeApproval.create({ data: { targetType: 'UNIT_EXAM', attemptId: attempt.id,
      semester, userId: sid, programId: pid, score, approvedById: supervisor } }))
  }
  const exam = await raw.programExam.create({ data: { programId: pid, semester, title: 'QA exam', status: 'READY' } })
  const attempt = await raw.programExamAttempt.create({ data: { userId: sid, examId: exam.id, score: 80, finalScore: 80, status: 'GRADED', passed: true } })
  await raw.gradeApproval.create({ data: { targetType: 'PROGRAM_EXAM', attemptId: attempt.id, semester, userId: sid, programId: pid, score: 80, approvedById: supervisor } })

  const second = await raw.learningCohort.create({ data: { programId: pid, title: 'Other cohort', planRevision: 1,
    activatedAt: new Date('2020-01-01'), scheduledStartAt: new Date('2020-01-01'), plannedStartAt: new Date('2020-01-01'), status: 'SCHEDULE_APPROVED', startPolicy: 'DATE' } })
  const originalActor = actor
  const postRecommendation = async () => {
    const preview = await (await recommendation.GET(new NextRequest(endpoint))).json()
    expect(preview.eligible).toBe(true)
    const response = await recommendation.POST(request({ userId: sid, programId: pid, semester, version: preview.version }))
    expect(response.status).toBe(200)
    return (await response.json()).current.id as string
  }
  const rec = await postRecommendation()
  const review = 'recommendationId=' + rec
  actor = { ...actor, id: other }
  expect((await list()).status).toBe(404)
  actor = { ...actor, role: 'STUDENT', id: sid }
  expect((await list()).status).toBe(403)
  actor = originalActor
  expect((await list(review)).status).toBe(403)
  const scoped = await list('cohortId=' + cohort.id)
  expect(scoped.status).toBe(200)
  const first = await scoped.json()
  expect(first.items.map((r: {id: string}) => r.id)).toEqual([rec])
  expect(first.items[0].result).toBeUndefined()
  expect(first.admin).toBe(false)
  expect((await (await list('cohortId=' + second.id)).json()).items).toEqual([])
  expect((await list('cohortId=nonexistent')).status).toBe(404)
  // Invalid newer recommendations can yield an empty page; the cursor must
  // still reach older current results, including when timestamps tie.
  const noise = Array.from({ length: 5 }, (_, i) => ({
    id: tag + '-noise-' + i, createdAt: new Date('2099-01-01T00:00:00Z'), actorName: 'Fixture supervisor', actorId: supervisor, action: 'RECOMMEND_FLEXIBLE_SEMESTER_RESULT',
    entity: 'FlexibleSemesterResult', entityId: enrollment.id + ':' + (i + 2), details: '{}',
  }))
  await raw.auditLog.createMany({ data: noise })
  const empty = await (await list()).json()
  expect(empty.items).toEqual([])
  expect(empty.next).toBeTruthy()
  const older = await (await list(new URLSearchParams({ beforeTime: empty.next.at, beforeId: empty.next.id }).toString())).json()
  expect(older.items.map((r: { id: string }) => r.id)).toEqual([rec])
  expect(older.next).toBeNull()
  await raw.auditLog.deleteMany({ where: { id: { in: noise.map(n => n.id) } } })
  actor = { id: admin, role: 'ADMIN', name: 'Fixture admin' }
  const adminReview = await (await list(review)).json()
  expect(adminReview.items[0].result.average).toBe(80)
  expect(adminReview.items[0].result.components.length).toBeGreaterThan(0)
  const before = await raw.auditLog.count({ where: { actorId: { in: actors } } })
  expect((await (await list(review)).json()).items).toEqual(adminReview.items)
  expect(await raw.auditLog.count({ where: { actorId: { in: actors } } })).toBe(before)
  expect(await raw.semesterResultApproval.count({ where: { enrollmentId: enrollment.id } })).toBe(0)
  const marker = { idempotencyKey: { startsWith: 'flexible-result-recommended:' + rec + ':' } }
  const ownNotices = { type: 'LEARNING_RESULT_RECOMMENDED', userId: { in: actors } }
  expect(await notifyOldResultRecommendation(raw, rec, new Date())).toBe(0)
  await raw.notificationOutbox.deleteMany({ where: marker })
  await raw.notification.deleteMany({ where: ownNotices })
  const delivered = await Promise.all(Array.from({ length: 2 }, () => notifyOldResultRecommendation(raw, rec, new Date())))
  expect(delivered.filter(Boolean)).toHaveLength(1)
  expect(await raw.notification.findMany({ where: ownNotices, select: { userId: true } })).toEqual([{ userId: admin }])
  expect(await raw.notificationOutbox.findFirstOrThrow({ where: { ...marker, recipientUserId: admin } })).toMatchObject({ status: 'SENT', emailStatus: 'SKIPPED' })
  const overdue = { type: 'LEARNING_RESULT_RECOMMENDATION_OVERDUE', userId: { in: actors } }
  const overdueMarker = { idempotencyKey: { startsWith: 'flexible-result-overdue:' + rec + ':' } }
  const cutoff = new Date(Date.now() + 60_000), controlledNow = new Date(cutoff.getTime() + 60_000)
  expect(await notifyOverdueResultRecommendation(raw, rec, controlledNow, new Date(0))).toBe(0)
  // A just-backfilled initial notice is not itself overdue.
  await raw.notificationOutbox.updateMany({ where: marker, data: { sentAt: controlledNow } })
  expect(await notifyOverdueResultRecommendation(raw, rec, controlledNow, cutoff)).toBe(0)
  expect(await raw.notification.count({ where: overdue })).toBe(0)
  await raw.notificationOutbox.updateMany({ where: marker, data: { sentAt: new Date(cutoff.getTime() - 1000) } })
  const followUp = await scanOverdueResultRecommendations(raw, controlledNow, cutoff)
  expect(followUp.notices).toBe(2)
  expect((await scanOverdueResultRecommendations(raw, controlledNow, cutoff)).notices).toBe(0)
  expect(await raw.notification.findMany({ where: overdue, select: { userId:true }, orderBy: { userId:'asc' } }))
    .toEqual([admin,supervisor].sort().map(userId=>({userId})))
  expect(await raw.notificationOutbox.findMany({ where: overdueMarker, select: { status:true,emailStatus:true }, orderBy: { recipientUserId:'asc' } }))
    .toEqual(Array.from({length:2},()=>({status:'SENT',emailStatus:'SKIPPED'})))
  const activeMembers = raw.learningCohortMember
  await activeMembers.update({ where: { id: membership.id }, data: { releasedAt: new Date() } })
  const moved = await activeMembers.create({ data: { cohortId: second.id, enrollmentId: enrollment.id } })
  expect((await (await list(review)).json()).items).toEqual([])
  await activeMembers.delete({ where: { id: moved.id } })
  await activeMembers.update({ where: { id: membership.id }, data: { releasedAt: null } })
  await raw.enrollment.update({ where: { id: enrollment.id }, data: { certificateNo: 'FIXTURE' } })
  expect((await (await list()).json()).items).toEqual([])
  await raw.enrollment.update({ where: { id: enrollment.id }, data: { certificateNo: null } })
  expect((await adminRoute.POST(request({ enrollmentId: enrollment.id, semester, recommendationId: rec }))).status).toBe(200)
  expect((await (await list()).json()).items).toEqual([])
  // Verify the decision guard even when no overdue dedup marker remains.
  await raw.notificationOutbox.deleteMany({ where: overdueMarker })
  expect(await notifyOverdueResultRecommendation(raw, rec, controlledNow, cutoff)).toBe(0)
  expect(await raw.notificationOutbox.count({ where: overdueMarker })).toBe(0)
  await raw.notificationOutbox.deleteMany({ where: marker })
  expect(await notifyOldResultRecommendation(raw, rec, new Date())).toBe(0)
  expect(await raw.notificationOutbox.count({ where: marker })).toBe(0)
  // Equal aggregate and component averages do not preserve the grade evidence.
  await raw.$transaction(approvals.flatMap((a,i) => [
    raw.examAttempt.update({ where: { id: a.attemptId }, data: { score: i === 0 ? 75 : 85 } }),
    raw.gradeApproval.update({ where: { id: a.id }, data: { score: i === 0 ? 75 : 85 } }),
  ]))
  expect((await (await list(review)).json()).items).toEqual([])
  actor = originalActor
  const refreshed = await postRecommendation()
  expect(refreshed).not.toBe(rec)
  expect((await (await list()).json()).items.map((i: {id: string}) => i.id)).toEqual([refreshed])
  await raw.learningCohortMember.update({ where: { id: membership.id }, data: { releasedAt: new Date() } })
  expect((await (await list()).json()).items).toEqual([])
}, 30000)
