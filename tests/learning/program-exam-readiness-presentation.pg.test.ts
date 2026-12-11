import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) {
  throw Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'exam-readiness-view-' + crypto.randomUUID()
const student = prefix + '-student', admin = prefix + '-admin'
const privateLabel = 'synthetic internal coursework record'
let marked = false

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  requireUser: async () => ({ id: student, name: 'Synthetic student' }),
  requireAdmin: async () => ({ id: admin, name: 'Synthetic admin' }),
}))
const frozen = await import('@/lib/semester-readiness')
mock.module('@/lib/semester-readiness', () => ({
  ...frozen,
  // Exercise the presentation boundary regardless of the exact composition
  // of the internal checklist. The frozen academic calculation is not changed.
  calculateSemesterReadiness: async () => ({
    readyMarked: marked, complete: false, maxExamScore: 100,
    missingUnitExams: [{ id: 'example-unit-exam', title: privateLabel }],
    missingAssignments: [{ id: 'example-assignment', title: privateLabel }],
    assignments: [{ id: 'example-assignment', title: privateLabel }],
  }),
}))
mock.module('@/lib/tuition-installments', () => ({ enforceSemesterTuitionGate: async () => ({ ok: true }) }))
mock.module('@/lib/exam-attempt-notifications', () => ({
  notifyAttemptGraded: async () => {}, notifyAttemptNeedsReview: async () => {}, notifyStudentReviewResolved: async () => {},
}))
mock.module('@/lib/supervisor-ai', () => ({
  buildSupervisorContext: async () => '', mergeContext: () => '', updateStudentAcademicMemory: async () => {},
}))
mock.module('@/lib/ai', () => ({
  generateOverallFeedback: async () => ({ summary: 'Synthetic score feedback', strengths: [], improvements: [] }),
}))
mock.module('@/lib/enrollment-completion', () => ({ registerGraduationRequest: async () => null }))
mock.module('@/lib/semester-raise-hooks', () => ({ matureSemesterRaisesAfterGrading: async () => {} }))
mock.module('@/lib/essay-source', () => ({ buildEssaySourceMap: async () => new Map() }))

const detailRoute = await import('@/app/api/program-exam/detail/route')
const startRoute = await import('@/app/api/program-exam/start/route')
const submitRoute = await import('@/app/api/program-exam/submit/route')
const reviewRoute = await import('@/app/api/admin/attempts-review/route')
const request = (path: string, body?: Record<string, unknown>, method = 'POST') => new NextRequest('http://localhost' + path,
  body ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined)
afterAll(() => db.$disconnect())

pg('exam confirmation exposes only its flag; new grading and manual review keep score metadata without readiness records', async () => {
  try {
    await db.user.createMany({ data: [student, admin].map(id => ({
      id, email: id + '@example.test', name: id, password: 'test-fixture', role: id === admin ? 'ADMIN' : 'STUDENT',
    })) })
    await db.program.create({ data: { id: prefix, slug: prefix, titleAr: 'Synthetic programme', description: 'Synthetic', category: 'DIPLOMA', semestersCount: 2 } })
    await db.enrollment.create({ data: { userId: student, programId: prefix, status: 'ACTIVE' } })
    const exam = await db.programExam.create({ data: {
      programId: prefix, title: 'Synthetic exam', durationMin: 30, status: 'READY', semester: 1,
      questions: { create: { type: 'MCQ', status: 'PUBLISHED', text: 'Synthetic question', points: 5, order: 1, options: '["yes","no"]', correctAnswer: '0' } },
    }, include: { questions: true } })
    const [question] = exam.questions

    const detail = () => detailRoute.GET(request('/api/program-exam/detail?examId=' + exam.id))
    const start = () => startRoute.POST(request('/api/program-exam/start', { examId: exam.id }))
    for (const res of [await detail(), await start()]) {
      expect(res.status).toBe(403)
      const data = await res.json()
      expect(data.code).toBe('EXAM_NOT_READY_MARKED')
      expect(data.readiness).toEqual({ readyMarked: false })
      expect(JSON.stringify(data)).not.toContain(privateLabel)
    }

    // A marked but incomplete checklist still follows the original exam gate.
    marked = true
    const header = await detail()
    expect(header.status).toBe(200)
    const details = await header.json()
    expect(details.exam.readiness).toEqual({ readyMarked: true })
    expect(details.questions).toEqual([])
    expect(JSON.stringify(details)).not.toContain(privateLabel)
    const started = await start()
    expect(started.status).toBe(200)
    const submit = await submitRoute.POST(request('/api/program-exam/submit', {
      examId: exam.id, answers: [{ questionId: question.id, selectedOption: 0 }],
    }))
    expect(submit.status).toBe(200)
    const result = await submit.json()
    expect(result.score).toBe(100)
    expect(result.rawScoreBeforeCourseworkCap).toBe(100)
    const attempt = await db.programExamAttempt.findUniqueOrThrow({ where: { id: result.attemptId } })
    expect(attempt.status).toBe('GRADED')
    const initial = JSON.parse(attempt.feedback!)
    expect(initial).toMatchObject({ rawScoreBeforeCourseworkCap: 100, maxExamScore: 100, gradeCapApplied: false })
    expect(initial).not.toHaveProperty('readiness')
    expect(JSON.stringify(initial)).not.toContain(privateLabel)

    const submittedAt = new Date('2026-12-09T09:30:00.000Z')
    const review = await db.programExamAttempt.create({ data: {
      examId: exam.id, userId: student, status: 'NEEDS_REVIEW', submittedAt,
      answers: { create: { questionId: question.id, selectedOption: 0, maxPoints: 5 } },
    }, include: { answers: true } })
    const approved = await reviewRoute.PATCH(request('/api/admin/attempts-review', {
      type: 'PROGRAM', attemptId: review.id, scores: { [review.answers[0].id]: 3 },
    }, 'PATCH'))
    expect(approved.status).toBe(200)
    const reviewed = await db.programExamAttempt.findUniqueOrThrow({ where: { id: review.id } })
    expect(reviewed.score).toBe(60)
    expect(reviewed.submittedAt?.toISOString()).toBe(submittedAt.toISOString())
    const saved = JSON.parse(reviewed.feedback!)
    expect(saved).toMatchObject({ rawScoreBeforeCourseworkCap: 60, maxExamScore: 100, gradeCapApplied: false })
    expect(saved).not.toHaveProperty('readiness')
    expect(JSON.stringify(saved)).not.toContain(privateLabel)
    expect((await db.programExamAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).feedback).toBe(attempt.feedback)
  } finally {
    marked = false
    await db.programExamAttempt.deleteMany({ where: { exam: { programId: prefix } } })
    await db.enrollment.deleteMany({ where: { programId: prefix } })
    await db.program.deleteMany({ where: { id: prefix } })
    await db.user.deleteMany({ where: { id: { in: [student, admin] } } })
  }
}, 30000)
