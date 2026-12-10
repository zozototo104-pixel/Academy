import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const target = new URL(url)
  if (target.hostname !== '127.0.0.1' || target.pathname !== '/flexible_ci') throw Error('Disposable local flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'amend-min-' + crypto.randomUUID()
const programId = tag + '-program'
const admin = { id: tag + '-admin', name: 'QA Admin', role: 'ADMIN' }
const supervisor = { id: tag + '-supervisor', name: 'QA Supervisor', role: 'SUPERVISOR' }
const students = [1, 2, 3, 4].map(n => ({ id: tag + '-student-' + n, name: 'QA Student ' + n, role: 'STUDENT' }))
const users = [admin, supervisor, ...students]
const userIds = users.map(user => user.id)
const crossing = { id: tag + '-eligible', title: 'دفعة اكتملت باعتماد الحد' }
const below = { id: tag + '-below', title: 'دفعة بقيت أقل من الحد' }
let actor = admin
const staff = [admin.id, supervisor.id].sort()
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const { PATCH } = await import('../../src/app/api/learning-cohorts/route')
const update = (cohortId: string, action: string, extra: Record<string, unknown>) => PATCH(new NextRequest(
  'http://localhost/api/learning-cohorts', { method: 'PATCH', body: JSON.stringify({ cohortId, revision: 1, action, ...extra }) },
))
const decisionNotices = (title: string) => db.notification.findMany({
  where: { userId: { in: userIds }, title: 'اعتماد تعديل الدفعة', body: { contains: 'دفعة «' + title + '»' } },
  orderBy: { userId: 'asc' }, select: { userId: true, body: true },
})

afterAll(async () => {
  if (url) {
    await db.notification.deleteMany({ where: { userId: { in: userIds } } })
    await db.auditLog.deleteMany({ where: { actorId: { in: userIds } } })
    await db.learningCohortAmendment.deleteMany({ where: { cohort: { programId } } })
    await db.learningCohortMember.deleteMany({ where: { cohort: { programId } } })
    await db.learningCohort.deleteMany({ where: { programId } })
    await db.programLearningPlan.deleteMany({ where: { programId } })
    await db.enrollment.deleteMany({ where: { programId } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.user.deleteMany({ where: { id: { in: userIds } } })
  }
  await db.$disconnect()
})

;(url ? test : test.skip)('approved lower minimum is reported in the existing notice only when eligible students meet it', async () => {
  await db.user.createMany({ data: users.map(user => ({ ...user, email: user.id + '@example.test', password: 'unused-fixture', status: 'ACTIVE' })) })
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج تجريبي', description: 'QA', category: 'DIPLOMA', active: true } })
  await db.programLearningPlan.create({ data: { programId, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: new Date(),
    startPolicy: 'MINIMUM', minimumStudents: 3, maximumStudents: 4 } })
  await db.learningCohort.createMany({ data: [crossing, below].map(cohort => ({
    ...cohort, programId, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 3, maximumStudents: 4, planRevision: 1, revision: 1,
  })) })
  await db.enrollment.createMany({ data: students.map((student, index) => ({
    id: student.id + '-enrollment', userId: student.id, programId, status: index === 3 ? 'PENDING_PAYMENT' : 'ACTIVE',
  })) })
  await db.learningCohortMember.createMany({ data: students.map((student, index) => ({
    cohortId: index < 2 ? crossing.id : below.id, enrollmentId: student.id + '-enrollment',
  })) })

  for (const cohort of [crossing, below]) {
    actor = supervisor
    expect((await update(cohort.id, 'proposeAmendment', { title: cohort.title, minimumStudents: 2, maximumStudents: 4, reason: 'QA proposal' })).status).toBe(200)
    expect(await decisionNotices(cohort.title)).toEqual([])
    const amendment = await db.learningCohortAmendment.findFirstOrThrow({ where: { cohortId: cohort.id, status: 'PENDING' } })
    actor = admin
    const approve = () => update(cohort.id, 'decideAmendment', { amendmentId: amendment.id, decision: 'APPROVED', reason: 'QA approval' })
    expect((await approve()).status).toBe(200)
    expect((await approve()).status).toBe(409)
    const notices = await decisionNotices(cohort.title)
    expect(notices.map(notice => notice.userId)).toEqual(staff)
    expect(notices.every(notice => notice.body.includes('اكتمل الحد الأدنى'))).toBe(cohort.id === crossing.id)
    expect(await db.learningCohort.findUniqueOrThrow({ where: { id: cohort.id } }))
      .toMatchObject({ minimumStudents: 2, activatedAt: null, status: 'COLLECTING' })
  }
  expect(await db.notification.count({ where: { userId: { in: userIds }, title: 'اكتمل الحد الأدنى للدفعة' } })).toBe(0)
  expect(await db.payment.count({ where: { userId: { in: userIds } } })).toBe(0)
})
