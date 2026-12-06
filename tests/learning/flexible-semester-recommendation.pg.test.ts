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
const tag = 'result-' + crypto.randomUUID()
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
const { semesterApprovalState } = await import('../../src/lib/semester-approval')
const semester = 1
const request = (data: object) => new NextRequest('http://localhost', { method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' } })
const endpoint = 'http://localhost?userId=' + sid + '&programId=' + pid + '&semester=1'

afterAll(async () => {
  if (url) {
    const enrollments = await raw.enrollment.findMany({ where: { programId: pid }, select: { id: true } })
    const enrollmentIds = enrollments.map(e => e.id)
    const recommendations = await raw.auditLog.findMany({ where: { actorId: { in: actors }, action: 'RECOMMEND_FLEXIBLE_SEMESTER_RESULT' }, select: { id: true } })
    await raw.notificationOutbox.deleteMany({ where: { OR: [{ recipientUserId: sid }, ...recommendations.map(row => ({ idempotencyKey: { startsWith: 'flexible-result-recommended:' + row.id + ':' } }))] } })
    await raw.notification.deleteMany({ where: { userId: { in: actors }, type: 'LEARNING_RESULT_RECOMMENDED' } })
    await raw.auditLog.deleteMany({ where: { actorId: { in: actors } } })
    await raw.certificate.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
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

pg('same-average item changes stale the supervisor and admin versions; only admin can approve', async () => {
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
  actor = { ...actor, id: other }
  expect((await recommendation.GET(new NextRequest(endpoint))).status).toBe(404)
  actor = { ...actor, id: supervisor }
  // A grade appeal on the scored attempt and a separate attempt awaiting
  // review are independent blockers; same-value reads must return both.
  await raw.programExamAttempt.update({ where: { id: attempt.id }, data: { appealStatus: 'PENDING' } })
  const awaitingReview = await raw.programExamAttempt.create({ data: {
    userId: sid, examId: exam.id, status: 'NEEDS_REVIEW',
  } })
  const blockedA = await recommendation.GET(new NextRequest(endpoint))
  const blockedB = await recommendation.GET(new NextRequest(endpoint))
  expect([blockedA.status, blockedB.status]).toEqual([200, 200])
  const left = await blockedA.json()
  const right = await blockedB.json()
  const programBlockers = [
    { code: 'PROGRAM_EXAM_REVIEW_PENDING', count: 1 },
    { code: 'PROGRAM_EXAM_APPEAL_PENDING', count: 1 },
  ]
  expect(left.eligible).toBe(false)
  expect(left.blockers).toEqual(expect.arrayContaining(programBlockers))
  expect(right.blockers).toEqual(left.blockers)
  expect(right.version).toBe(left.version)
  expect((await recommendation.POST(request({ userId: sid, programId: pid, semester, version: left.version }))).status).toBe(409)
  await raw.programExamAttempt.delete({ where: { id: awaitingReview.id } })
  const onlyAppeal = await (await recommendation.GET(new NextRequest(endpoint))).json()
  expect(onlyAppeal.eligible).toBe(false)
  expect(onlyAppeal.blockers).toContainEqual(programBlockers[1])
  expect(onlyAppeal.blockers).not.toContainEqual(programBlockers[0])
  await raw.programExamAttempt.update({ where: { id: attempt.id }, data: { appealStatus: 'NONE' } })
  const first = await recommendation.GET(new NextRequest(endpoint))
  const preview = await first.json()
  expect(first.status).toBe(200)
  expect(preview.eligible).toBe(true)
  expect(preview.average).toBe(80)
  const payload = { userId: sid, programId: pid, semester, version: preview.version }
  const save = await recommendation.POST(request(payload))
  const saved = await save.json()
  expect(save.status).toBe(200)
  expect(saved.current.id).toBeTruthy()
  expect((await recommendation.POST(request(payload))).status).toBe(200)
  const outbox = await raw.notificationOutbox.findMany({ where: { idempotencyKey: { startsWith: 'flexible-result-recommended:' + saved.current.id + ':' } } })
  expect(outbox.filter(row => actors.includes(row.recipientUserId ?? '')).map(row => [row.recipientUserId, row.status, row.emailStatus]))
    .toEqual([[admin, 'SENT', 'SKIPPED']])
  const notifications = await raw.notification.findMany({ where: { userId: { in: actors }, type: 'LEARNING_RESULT_RECOMMENDED' } })
  expect(notifications.map(n => [n.userId, n.link])).toEqual([[admin, '/?view=admin&tab=certs']])
  expect(notifications[0].body).not.toContain(sid)

  const adminInput = { enrollmentId: enrollment.id, semester, recommendationId: saved.current.id }
  expect((await adminRoute.POST(request(adminInput))).status).toBe(403)
  actor = { id: admin, name: 'QA admin', role: 'ADMIN' }
  expect((await adminRoute.POST(request({ enrollmentId: enrollment.id, semester }))).status).toBe(409)
  expect((await adminRoute.POST(request(adminInput))).status).toBe(200)
  expect((await adminRoute.POST(request(adminInput))).status).toBe(200)
  expect(await semesterApprovalState(raw, enrollment, semester)).toBe('APPROVED')

  // Different source results with the SAME canonical quiz component and semester averages.
  await raw.$transaction(approvals.flatMap((approval, i) => [
    raw.examAttempt.update({ where: { id: approval.attemptId }, data: { score: i === 0 ? 75 : 85 } }),
    raw.gradeApproval.update({ where: { id: approval.id }, data: { score: i === 0 ? 75 : 85 } }),
  ]))
  expect(await semesterApprovalState(raw, enrollment, semester)).toBe('STALE')
  expect((await adminRoute.POST(request(adminInput))).status).toBe(409)
  actor = { ...actor, id: supervisor, role: 'SUPERVISOR' }
  const changed = await (await recommendation.GET(new NextRequest(endpoint))).json()
  expect(changed.average).toBe(preview.average)
  expect(changed.components).toEqual(preview.components)
  expect(changed.version).not.toBe(preview.version)
  expect(changed.current).toBeNull()
  expect((await recommendation.POST(request(payload))).status).toBe(409)
  const newerInput = { ...payload, version: changed.version }
  const fresh = await recommendation.POST(request(newerInput))
  expect(fresh.status).toBe(200)
  const freshId = (await fresh.json()).current.id
  // The linked record is definitive even when the legacy serial field is empty
  // and when a once-issued certificate has been revoked.
  const historical = await raw.certificate.create({ data: {
    serial: 'CERT-' + tag, qrToken: 'VERIFY-' + tag, type: 'PROGRAM_COMPLETION',
    holderName: 'QA Fixture', program: 'QA program', enrollmentId: enrollment.id, userId: sid,
    valid: false, revokedAt: new Date(),
  } })
  expect((await (await recommendation.GET(new NextRequest(endpoint))).json()).historicalResultLocked).toBe(true)
  expect((await recommendation.POST(request(newerInput))).status).toBe(409)
  actor = { id: admin, name: 'QA admin', role: 'ADMIN' }
  const issued = await (await adminRoute.GET(new NextRequest('http://localhost?enrollmentId='+enrollment.id+'&semester=1'))).json()
  expect(issued.historicalResultLocked).toBe(true)
  expect(issued.canApprove).toBe(false)
  const frozen = await raw.semesterResultApproval.findFirstOrThrow({ where: { enrollmentId: enrollment.id, semester } })
  const protectedDecision = await adminRoute.POST(request({ ...adminInput, recommendationId: freshId }))
  expect(protectedDecision.status).toBe(409)
  expect((await protectedDecision.json()).code).toBe('FLEXIBLE_RESULT_ALREADY_ISSUED')
  expect(await raw.semesterResultApproval.findUnique({ where: { id: frozen.id } })).toEqual(frozen)
  expect(await raw.certificate.findUnique({ where: { id: historical.id } })).toEqual(historical)
  actor = { ...actor, id: supervisor, role: 'SUPERVISOR' }
  await raw.learningCohortMember.update({ where: { id: membership.id }, data: { releasedAt: new Date() } })
  expect((await recommendation.GET(new NextRequest(endpoint))).status).toBe(404)
  expect((await recommendation.POST(request({ ...payload, version: changed.version }))).status).toBe(404)
})
