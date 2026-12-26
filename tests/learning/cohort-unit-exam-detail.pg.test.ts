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
const { GET, POST } = await import('@/app/api/exam/detail/route')
const startRequest = (examId: string, expectedProgramId?: string) => new NextRequest('http://localhost/api/exam/detail', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ examId, expectedProgramId }) })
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
    const detail = async (userId: string, examId: string, start = true) => {
      actor = { ...actor, id: userId }
      const res = start ? await POST(startRequest(examId, tag)) : await GET(new NextRequest('http://localhost/api/exam/detail?examId=' + examId))
      return { status: res.status, body: await res.json() }
    }
    for (let i = 0; i < 2; i++) {
      const preview = await detail(cohortStudent, oldA.id, false)
      expect(preview.status).toBe(200)
      expect(preview.body.questions).toEqual([])
      expect(preview.body.exam).toMatchObject({ startedAt: null, draftScope: null, hasActiveAttempt: false, questionsCount: 1 })
    }
    expect(await raw.examAttempt.count({ where: { userId: cohortStudent, examId: oldA.id } })).toBe(0)
    expect(await raw.examDraft.count({ where: { userId: cohortStudent, examId: oldA.id } })).toBe(0)
    const wrongProgram = await POST(startRequest(oldA.id, 'other-program'))
    expect(wrongProgram.status).toBe(409)
    expect((await wrongProgram.json()).code).toBe('UNIT_EXAM_CHANGED')
    expect(await raw.examAttempt.count({ where: { userId: cohortStudent, examId: oldA.id } })).toBe(0)
    const [first, duplicate] = await Promise.all([detail(cohortStudent, oldA.id), detail(cohortStudent, oldA.id)])
    expect(duplicate.status).toBe(200)
    expect(duplicate.body.exam.draftScope).toEqual(first.body.exam.draftScope)
    expect(duplicate.body.exam.startedAt).toBe(first.body.exam.startedAt)
    expect(await raw.examAttempt.count({ where: { userId: cohortStudent, examId: oldA.id } })).toBe(1)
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
    const resumed = await detail(cohortStudent, oldA.id, false)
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

pgTest('a shared progressive exam rechecks a withdrawn release before a new start and preserves an existing attempt', async () => {
  const programId = 'shared-exam-release-' + crypto.randomUUID()
  const student = programId + '-student'
  const supervisor = programId + '-supervisor'
  const now = new Date()
  try {
    await raw.user.createMany({ data: [student, supervisor].map(id => ({
      id, email: id + '@example.test', name: id, password: 'test-fixture', role: id === supervisor ? 'SUPERVISOR' : 'STUDENT',
    })) })
    await raw.program.create({ data: { id: programId, slug: programId, titleAr: 'Test programme', description: 'Synthetic', category: 'DIPLOMA', semestersCount: 1 } })
    await raw.programLearningPlan.create({ data: {
      programId, supervisorId: supervisor, status: 'APPROVED', approvedAt: now, teachingMode: 'HYBRID',
      contentPolicy: 'PROGRESSIVE', progressiveMaterialsEnabled: true,
    } })
    const cohort = await raw.learningCohort.create({ data: {
      programId, title: 'Active cohort', planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED',
      scheduledStartAt: now, activatedAt: now,
    } })
    const enrollment = await raw.enrollment.create({ data: { programId, userId: student, studyMode: 'HUMAN_LECTURER' } })
    await raw.learningCohortMember.create({ data: { cohortId: cohort.id, enrollmentId: enrollment.id } })
    const book = await raw.book.create({ data: { programId, title: 'Progressive source' } })
    const release = await raw.learningMaterialMilestone.create({ data: {
      programId, bookId: book.id, semester: 1, title: 'Authorized release', dueAt: now, status: 'CONFIRMED',
      releasedAt: now, releaseCohortId: cohort.id,
    } })
    const exams: { id: string }[] = []
    for (const order of [1, 2]) {
      const unit = await raw.unit.create({ data: {
        programId, title: 'Shared unit ' + order, content: '[]', order, status: 'APPROVED', sourceBookId: book.id,
      } })
      exams.push(await raw.exam.create({ data: {
        unitId: unit.id, title: unit.title, status: 'READY',
        questions: { create: { order: 1, type: 'MCQ', text: 'Shared question', points: 10, options: '["yes","no"]', correctAnswer: '0' } },
      } }))
    }
    actor = { ...actor, id: student }
    const open = (id: string, start = true) => start ? POST(startRequest(id)) : GET(new NextRequest('http://localhost/api/exam/detail?examId=' + id))
    const first = await open(exams[0].id)
    expect(first.status).toBe(200)
    const firstBody = await first.json()
    expect(firstBody.questions[0]).not.toHaveProperty('correctAnswer')
    const availablePreview = await open(exams[1].id, false)
    expect(availablePreview.status).toBe(200)
    expect((await availablePreview.json()).questions).toEqual([])
    expect(await raw.examAttempt.count({ where: { userId: student, examId: exams[1].id } })).toBe(0)
    beforeQuestionRead = async () => {
      await raw.learningMaterialMilestone.update({
        where: { id: release.id }, data: { releasedAt: null, releaseCohortId: null, revision: { increment: 1 } },
      })
    }
    const denied = await open(exams[1].id)
    expect(denied.status).toBe(403)
    const deniedBody = await denied.json()
    expect(deniedBody.code).toBe('UNIT_SOURCE_NOT_RELEASED')
    expect(deniedBody).not.toHaveProperty('questions')
    expect(await raw.examAttempt.count({ where: { userId: student, examId: exams[1].id } })).toBe(0)
    const resumed = await open(exams[0].id, false)
    expect(resumed.status).toBe(200)
    const resumedBody = await resumed.json()
    expect(resumedBody.exam.startedAt).toBe(firstBody.exam.startedAt)
    expect(resumedBody.questions).toEqual(firstBody.questions)
    expect(await raw.examAttempt.count({ where: { userId: student, examId: exams[0].id } })).toBe(1)

    // Releasing the unchanged source deliberately makes it available again.
    await raw.learningMaterialMilestone.update({
      where: { id: release.id }, data: { releasedAt: new Date(), releaseCohortId: cohort.id, revision: { increment: 1 } },
    })
    expect((await open(exams[1].id)).status).toBe(200)
    expect(await raw.examAttempt.count({ where: { userId: student, examId: exams[1].id } })).toBe(1)
  } finally {
    beforeQuestionRead = undefined
    await raw.examAttempt.deleteMany({ where: { userId: student, exam: { unit: { programId } } } })
    await raw.unit.deleteMany({ where: { programId } })
    await raw.learningMaterialMilestone.deleteMany({ where: { programId } })
    await raw.enrollment.deleteMany({ where: { programId } })
    await raw.program.deleteMany({ where: { id: programId } })
    await raw.user.deleteMany({ where: { id: { in: [student, supervisor] } } })
  }
}, 20000)

pgTest('preview never grants a later start after window closure, archival, or human waiting', async () => {
  const programId = 'unit-start-window-' + crypto.randomUUID()
  const student = programId + '-student'
  try {
    await raw.user.create({ data: { id: student, email: student + '@example.test', name: 'synthetic', password: 'test-fixture', role: 'STUDENT' } })
    await raw.program.create({ data: { id: programId, slug: programId, titleAr: 'synthetic window', description: 'fixture', category: 'DIPLOMA', semestersCount: 2, maxStudyDays: 90 } })
    const enrollment = await raw.enrollment.create({ data: { userId: student, programId, status: 'ACTIVE', academicStartedAt: new Date(), studyMode: 'AI_SELF_STUDY' } })
    const unit = await raw.unit.create({ data: { programId, title: 'First unit', content: '[]', order: 1, semester: 1, status: 'APPROVED' } })
    await raw.unit.create({ data: { programId, title: 'Second unit', content: '[]', order: 2, semester: 1, status: 'APPROVED' } })
    const exam = await raw.exam.create({ data: { unitId: unit.id, title: 'Unit exam', status: 'READY', questions: { create: { order: 1, type: 'MCQ', text: 'synthetic', options: '["أ","ب"]', correctAnswer: '0', points: 10 } } } })
    actor = { ...actor, id: student }
    const preview = await GET(new NextRequest('http://localhost/api/exam/detail?examId=' + exam.id))
    expect(preview.status).toBe(200)
    expect((await preview.json()).questions).toEqual([])
    await raw.enrollment.update({ where: { id: enrollment.id }, data: { academicStartedAt: new Date(Date.now() - 30 * 86400000) } })
    const ended = await POST(startRequest(exam.id))
    expect(ended.status).toBe(403)
    expect((await ended.json()).code).toBe('UNIT_WINDOW_ENDED')
    await raw.enrollment.update({ where: { id: enrollment.id }, data: { academicStartedAt: new Date(Date.now() - 100 * 86400000) } })
    const archived = await POST(startRequest(exam.id))
    expect(archived.status).toBe(403)
    expect((await archived.json()).code).toBe('ENROLLMENT_ARCHIVED')
    await raw.enrollment.update({ where: { id: enrollment.id }, data: { status: 'WAITING_HUMAN_COHORT', academicStartedAt: null } })
    const waiting = await POST(startRequest(exam.id))
    expect(waiting.status).toBe(403)
    expect(await raw.examAttempt.count({ where: { userId: student, examId: exam.id } })).toBe(0)
    expect(await raw.examDraft.count({ where: { userId: student, examId: exam.id } })).toBe(0)
  } finally {
    await raw.examAttempt.deleteMany({ where: { userId: student, exam: { unit: { programId } } } })
    await raw.unit.deleteMany({ where: { programId } })
    await raw.enrollment.deleteMany({ where: { programId } })
    await raw.program.deleteMany({ where: { id: programId } })
    await raw.user.deleteMany({ where: { id: student } })
  }
}, 20000)
