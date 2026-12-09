import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/flexible_ci') {
    throw Error('Dedicated local flexible_ci database required')
  }
}
const pgTest = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
let actor = { id: '', name: 'synthetic student' }
let beforeQuestionRead: (() => Promise<void>) | undefined
const routeDb = raw.$extends({
  query: {
    question: {
      async findMany({ args, query }) {
        const before = beforeQuestionRead
        beforeQuestionRead = undefined
        if (before) await before()
        return query(args)
      },
    },
  },
})
mock.module('@/lib/db', () => ({ db: routeDb }))
mock.module('@/lib/exam-attempt-notifications', () => ({ notifyAttemptNeedsReview: async () => {} }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const { GET } = await import('@/app/api/exam/detail/route')
afterAll(() => raw.$disconnect())

pgTest('unit question delivery preserves an owned start but only starts fresh work in the current curriculum', async () => {
  const tag = 'unit-exam-scope-' + crypto.randomUUID()
  const cohortStudent = tag + '-cohort'
  const traditional = tag + '-legacy'
  const selfStudy = tag + '-self-study'
  const supervisor = tag + '-supervisor'
  const users = [cohortStudent, traditional, selfStudy, supervisor]
  try {
    await raw.user.createMany({ data: users.map(id => ({ id, email: id + '@example.test', name: id, password: 'test-fixture', role: id === supervisor ? 'SUPERVISOR' : 'STUDENT' })) })
    await raw.program.create({
      data: { id: tag, slug: tag, titleAr: tag, description: 'test fixture', category: 'DIPLOMA', semestersCount: 1 },
    })
    await raw.programLearningPlan.create({
      data: { programId: tag, supervisorId: supervisor, teachingMode: 'HYBRID' },
    })
    const launchedAt = new Date()
    const [a, b] = await Promise.all(['A', 'B'].map(title => raw.learningCohort.create({
      data: { programId: tag, title, planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED', scheduledStartAt: launchedAt, activatedAt: launchedAt },
    })))
    const [versionA, versionB] = await Promise.all([a, b].map(cohort => raw.cohortCurriculumVersion.create({
      data: { cohortId: cohort.id, planRevision: 1, revision: 1, manifest: {}, createdById: supervisor, activatedAt: new Date() },
    })))
    const cohortEnrollment = await raw.enrollment.create({
      data: { userId: cohortStudent, programId: tag, studyMode: 'HUMAN_LECTURER', cohortCurriculumVersionId: versionA.id },
    })
    await raw.enrollment.createMany({ data: [
      { userId: traditional, programId: tag },
      { userId: selfStudy, programId: tag, studyMode: 'AI_SELF_STUDY' },
    ] })
    const membership = await raw.learningCohortMember.create({
      data: { enrollmentId: cohortEnrollment.id, cohortId: a.id },
    })
    const [shared, oldA, newA, unrelatedB] = await Promise.all([null, versionA.id, versionA.id, versionB.id].map(
      async (cohortCurriculumVersionId, order) => {
        const unit = await raw.unit.create({
          data: { programId: tag, title: 'Synthetic unit ' + order, content: '[]', order, status: 'APPROVED', cohortCurriculumVersionId },
        })
        return raw.exam.create({ data: {
          unitId: unit.id, status: 'READY', title: unit.title,
          questions: { create: { order: 1, type: 'MCQ', text: 'synthetic question', points: 10, options: '["yes","no"]', correctAnswer: '0' } },
        } })
      },
    ))
    const detail = async (userId: string, examId: string) => {
      actor = { ...actor, id: userId }
      const res = await GET(new NextRequest('http://localhost/api/exam/detail?examId=' + examId))
      return { status: res.status, body: await res.json() }
    }
    const first = await detail(cohortStudent, oldA.id)
    expect(first.status).toBe(200)
    expect(first.body.questions).toHaveLength(1)
    expect(first.body.questions[0]).not.toHaveProperty('correctAnswer')
    expect(first.body.previousAttempts).toEqual([])
    const originalStart = await raw.examAttempt.findFirstOrThrow({ where: { userId: cohortStudent, examId: oldA.id } })
    expect(first.body.exam.startedAt).toBe(originalStart.createdAt.toISOString())

    // Model an authorized transfer after the HTTP entry check, but before
    // the locked start branch. This must not grant a stale start.
    beforeQuestionRead = async () => {
      await raw.$transaction([
        raw.learningCohortMember.update({ where: { id: membership.id }, data: { releasedAt: new Date() } }),
        raw.learningCohortMember.create({ data: { enrollmentId: cohortEnrollment.id, cohortId: b.id } }),
      ])
    }
    const stale = await detail(cohortStudent, newA.id)
    expect(stale.status).toBe(403)
    expect(stale.body.code).toBe('UNIT_COHORT_NOT_AVAILABLE')
    expect(stale.body).not.toHaveProperty('questions')
    expect(await raw.examAttempt.count({ where: { examId: newA.id } })).toBe(0)
    const resumed = await detail(cohortStudent, oldA.id)
    expect(resumed.status).toBe(200)
    expect(resumed.body.exam.startedAt).toBe(first.body.exam.startedAt)
    expect(resumed.body.questions).toEqual(first.body.questions)
    expect(await raw.examAttempt.count({ where: { userId: cohortStudent, examId: oldA.id } })).toBe(1)

    // An exercise already started keeps its clock. It does not entitle the
    // same account to new exercises from either an old or a different version.
    for (const [userId, examId] of [
      [cohortStudent, newA.id], [cohortStudent, unrelatedB.id],
      [traditional, oldA.id], [selfStudy, oldA.id],
    ]) {
      const denied = await detail(userId, examId)
      expect(denied.status).toBe(403)
      expect(denied.body.code).toBe('UNIT_COHORT_NOT_AVAILABLE')
      expect(denied.body).not.toHaveProperty('questions')
      expect(await raw.examAttempt.count({ where: { userId, examId } })).toBe(0)
    }
    expect((await detail(traditional, shared.id)).status).toBe(200)
    expect((await detail(selfStudy, shared.id)).status).toBe(200)
  } finally {
    beforeQuestionRead = undefined
    await raw.examAttempt.deleteMany({ where: { userId: { in: users }, exam: { unit: { programId: tag } } } })
    await raw.unit.deleteMany({ where: { programId: tag } })
    await raw.enrollment.deleteMany({ where: { programId: tag } })
    await raw.cohortCurriculumVersion.deleteMany({ where: { cohort: { programId: tag } } })
    await raw.program.deleteMany({ where: { id: tag } })
    await raw.user.deleteMany({ where: { id: { in: users } } })
  }
}, 20000)
