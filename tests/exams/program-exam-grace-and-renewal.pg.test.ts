import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// Real-PostgreSQL verification for:
//  1. Official renewalDeadlineFor strict enrollmentId + userId + programId ownership binding.
//  2. Semester Final Exam (ProgramExam) GET /detail after 00:00 hides questions & never mutates EXPIRED.
//  3. Concurrent GET /detail reopen + preflight latency never cancels a valid in-flight submit arriving inside grace.
//  4. Lost-response retry with owned attemptId returns 409 ATTEMPT_SUBMITTED without duplicate/grade mutation.
//  5. Late submission past official grace returns 409 ATTEMPT_EXPIRED and ineligible accounts are blocked.
//
// Isolated disposable loopback PostgreSQL only (ACADEMY_AUDIT_TEST_DB).
// Zero production/QA credentials, zero live AI/email/payment calls.

function parseDisposableDbUrl(raw: string, label: string) {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`${label} is not a valid database URL`)
  }
  if (parsed.search || parsed.hash) throw new Error(`${label} must not carry query/hash`)
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') throw new Error(`${label} must use postgresql`)
  if (parsed.hostname !== '127.0.0.1') throw new Error(`${label} must target loopback 127.0.0.1`)
  if (!/^\/academy_audit(_[a-z0-9]+)?$/.test(parsed.pathname)) {
    throw new Error(`${label} must target a disposable /academy_audit* database`)
  }
  return parsed
}

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (process.env.PROGRAM_EXAM_PG_REQUIRED === '1' && !url) {
  throw new Error('ACADEMY_AUDIT_TEST_DB is required when PROGRAM_EXAM_PG_REQUIRED=1')
}
if (url) {
  const target = parseDisposableDbUrl(url, 'ACADEMY_AUDIT_TEST_DB')
  for (const key of ['DATABASE_URL', 'DIRECT_URL'] as const) {
    const other = process.env[key]
    if (!other) continue
    const candidate = parseDisposableDbUrl(other, key)
    if (
      candidate.protocol !== target.protocol ||
      candidate.hostname !== target.hostname ||
      (candidate.port || '5432') !== (target.port || '5432') ||
      candidate.pathname !== target.pathname
    ) {
      throw new Error(`${key} must match ACADEMY_AUDIT_TEST_DB exactly`)
    }
  }
}

const pgTest = url ? test : test.skip

const raw = new PrismaClient({
  datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } },
})

// Optional hook fired during submit preflight to create a deterministic overlap
// where a valid submission arrived inside official grace, pauses briefly during
// preflight reads, and a concurrent GET /api/program-exam/detail runs after cutoff.
let preflightSubmitHook: (() => Promise<void>) | null = null

const db = new PrismaClient({
  datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } },
}).$extends({
  query: {
    programExamAttempt: {
      async findFirst({ args, query }: any) {
        const res = await query(args)
        if (preflightSubmitHook && args?.where?.status === 'STARTED' && args?.select === undefined) {
          const hook = preflightSubmitHook
          preflightSubmitHook = null
          await hook()
        }
        return res
      },
    },
  },
})

let activeUserId = ''
const tag = 'prog-exam-pg-' + crypto.randomUUID()
const uid = (s: string) => `${tag}-${s}`

mock.module('@/lib/db', () => ({ db }))
const originalAuth = await import('@/lib/auth')
const currentUser = async () => {
  if (!activeUserId) return null
  const u = await raw.user.findUnique({ where: { id: activeUserId } })
  return u?.status === 'ACTIVE' ? u : null
}
mock.module('@/lib/auth', () => ({
  ...originalAuth,
  getCurrentUser: currentUser,
  requireUser: async () => {
    const u = await currentUser()
    if (!u) throw new Error('UNAUTHORIZED')
    return u
  },
}))
const originalAi = await import('@/lib/ai')
mock.module('@/lib/ai', () => ({
  ...originalAi,
  generateOverallFeedback: async () => ({
    summary: 'ملخص تصحيح اصطناعي للاختبار المعزول',
    strengths: ['إجابة موضوعية صحيحة'],
    improvements: [],
  }),
}))
const originalMailer = await import('@/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...originalMailer,
  sendEmail: async () => false,
  sendEmailDetailed: async () => 'FAILED',
}))

const detailRoute = await import('@/app/api/program-exam/detail/route')
const startRoute = await import('@/app/api/program-exam/start/route')
const submitRoute = await import('@/app/api/program-exam/submit/route')
const { renewalDeadlineFor, submissionWindowCheck } = await import('@/lib/semester-lifecycle')

const studentId = uid('student')
const otherUserId = uid('other')
const waitingUserId = uid('waiting')
const suspendedUserId = uid('suspended')
const expiredUserId = uid('expired')
const unenrolledUserId = uid('unenrolled')

const programId = uid('program')
const renewalProgramId = uid('renewal-program')
const otherProgramId = uid('other-program')

async function createSyntheticProgramExam(suffix: string, durationMin = 1) {
  return raw.programExam.create({
    data: {
      id: uid(`exam-${suffix}`),
      programId,
      semester: 1,
      title: `امتحان فصل اصطناعي ${suffix}`,
      status: 'READY',
      passScore: 60,
      durationMin,
      totalPoints: 10,
      questions: {
        create: [
          {
            order: 1,
            type: 'MCQ',
            text: `سؤال اصطناعي ${suffix}`,
            options: JSON.stringify(['الإجابة الصحيحة', 'خيار خاطئ 1', 'خيار خاطئ 2']),
            correctAnswer: '0',
            points: 10,
            status: 'PUBLISHED',
          },
        ],
      },
    },
    include: { questions: true },
  })
}

beforeAll(async () => {
  if (!url) return
  const dbName = (await raw.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`)[0]?.name
  expect(dbName).toMatch(/^academy_audit/)

  await raw.user.createMany({
    data: [
      { id: studentId, email: `${studentId}@example.invalid`, name: 'طالب فصل نشط', password: 'fixture-only', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() },
      { id: otherUserId, email: `${otherUserId}@example.invalid`, name: 'طالب آخر', password: 'fixture-only', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() },
      { id: waitingUserId, email: `${waitingUserId}@example.invalid`, name: 'طالب منتظر', password: 'fixture-only', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() },
      { id: suspendedUserId, email: `${suspendedUserId}@example.invalid`, name: 'طالب موقوف', password: 'fixture-only', role: 'STUDENT', status: 'SUSPENDED', emailVerifiedAt: new Date() },
      { id: expiredUserId, email: `${expiredUserId}@example.invalid`, name: 'طالب منتهي', password: 'fixture-only', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() },
      { id: unenrolledUserId, email: `${unenrolledUserId}@example.invalid`, name: 'طالب غير مسجل', password: 'fixture-only', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date() },
    ],
  })

  await raw.program.createMany({
    data: [
      { id: programId, slug: programId, titleAr: 'برنامج امتحان الفصل الاصطناعي', description: 'Synthetic QA only', active: true, category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2, academicApproved: true, academicReadinessStatus: 'APPROVED' },
      { id: renewalProgramId, slug: renewalProgramId, titleAr: 'برنامج اختبار التجديد الاصطناعي', description: 'Synthetic QA only', active: true, category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2, academicApproved: true, academicReadinessStatus: 'APPROVED' },
      { id: otherProgramId, slug: otherProgramId, titleAr: 'برنامج آخر اصطناعي', description: 'Synthetic QA only', active: true, category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2, academicApproved: true, academicReadinessStatus: 'APPROVED' },
    ],
  })

  await raw.unit.createMany({
    data: [
      { id: uid('u1'), programId, order: 1, semester: 1, title: 'وحدة 1', status: 'APPROVED', content: '[]' },
      { id: uid('u2'), programId, order: 2, semester: 2, title: 'وحدة 2', status: 'APPROVED', content: '[]' },
      { id: uid('ru1'), programId: renewalProgramId, order: 1, semester: 1, title: 'وحدة تجديد 1', status: 'APPROVED', content: '[]' },
      { id: uid('ru2'), programId: renewalProgramId, order: 2, semester: 2, title: 'وحدة تجديد 2', status: 'APPROVED', content: '[]' },
      { id: uid('ou1'), programId: otherProgramId, order: 1, semester: 1, title: 'وحدة أخرى', status: 'APPROVED', content: '[]' },
    ],
  })

  await raw.enrollment.createMany({
    data: [
      { id: uid('enr-active'), userId: studentId, programId, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', examReadiness: '[1]', completedUnits: JSON.stringify([uid('u1')]) },
      { id: uid('enr-renewal'), userId: studentId, programId: renewalProgramId, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', createdAt: new Date(Date.now() - 60 * 86400000) },
      { id: uid('enr-other'), userId: otherUserId, programId: otherProgramId, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', examReadiness: '[1]' },
      { id: uid('enr-waiting'), userId: waitingUserId, programId, status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_SUPERVISOR', examReadiness: '[1]' },
      { id: uid('enr-suspended'), userId: suspendedUserId, programId, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY', examReadiness: '[1]' },
      { id: uid('enr-expired'), userId: expiredUserId, programId, status: 'EXPIRED', studyMode: 'AI_SELF_STUDY', examReadiness: '[1]', createdAt: new Date(Date.now() - 120 * 86400000) },
    ],
  })
})

afterAll(async () => {
  if (url) {
    const userIds = [studentId, otherUserId, waitingUserId, suspendedUserId, expiredUserId, unenrolledUserId]
    const programIds = [programId, renewalProgramId, otherProgramId]
    const enrIds = (await raw.enrollment.findMany({ where: { programId: { in: programIds } }, select: { id: true } })).map((e) => e.id)
    await raw.notification.deleteMany({ where: { userId: { in: userIds } } })
    await raw.examDraft.deleteMany({ where: { userId: { in: userIds } } })
    await raw.programAnswer.deleteMany({ where: { attempt: { userId: { in: userIds } } } })
    await raw.programExamAttempt.deleteMany({ where: { userId: { in: userIds } } })
    await raw.programQuestion.deleteMany({ where: { exam: { programId: { in: programIds } } } })
    await raw.programExam.deleteMany({ where: { programId: { in: programIds } } })
    await raw.programExtensionRequest.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { programId: { in: programIds } }] } })
    if (enrIds.length) await raw.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: enrIds } } })
    await raw.enrollment.deleteMany({ where: { programId: { in: programIds } } })
    await raw.unit.deleteMany({ where: { programId: { in: programIds } } })
    await raw.program.deleteMany({ where: { id: { in: programIds } } })
    await raw.user.deleteMany({ where: { id: { in: userIds } } })
    await raw.$disconnect()
    await db.$disconnect()
  }
})

const getDetail = (examId: string) =>
  detailRoute.GET(new NextRequest(`http://127.0.0.1/api/program-exam/detail?examId=${examId}`))

const postStart = (examId: string) =>
  startRoute.POST(
    new NextRequest('http://127.0.0.1/api/program-exam/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ examId }),
    }),
  )

const postSubmit = (body: Record<string, unknown>) =>
  submitRoute.POST(
    new NextRequest('http://127.0.0.1/api/program-exam/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

pgTest('1) renewalDeadlineFor enforces exact enrollmentId + userId + programId match against Enrollment', async () => {
  const enr = await raw.enrollment.findUniqueOrThrow({ where: { id: uid('enr-renewal') } })
  const futureWrongUser = new Date(Date.now() + 14 * 86400000)
  const futureWrongProgram = new Date(Date.now() + 21 * 86400000)
  const futureLegit = new Date(Date.now() + 7 * 86400000)

  await raw.programExtensionRequest.createMany({
    data: [
      {
        enrollmentId: enr.id,
        userId: otherUserId,
        programId: renewalProgramId,
        semester: 1,
        status: 'APPROVED',
        reason: 'mismatched userId synthetic row',
        requestedDays: 14,
        grantedDays: 14,
        validUntil: futureWrongUser,
      },
      {
        enrollmentId: enr.id,
        userId: studentId,
        programId: otherProgramId,
        semester: 1,
        status: 'APPROVED',
        reason: 'mismatched programId synthetic row',
        requestedDays: 21,
        grantedDays: 21,
        validUntil: futureWrongProgram,
      },
    ],
  })

  const invalidOnly = await renewalDeadlineFor(raw, enr.id, 1)
  expect(invalidOnly).toBeNull()

  const program = await raw.program.findUniqueOrThrow({ where: { id: renewalProgramId } })
  const closedVerdict = await submissionWindowCheck(raw, {
    enrollment: enr,
    program,
    semester: 1,
    now: new Date(),
  })
  expect(closedVerdict.ok).toBe(false)

  await raw.programExtensionRequest.create({
    data: {
      enrollmentId: enr.id,
      userId: studentId,
      programId: renewalProgramId,
      semester: 1,
      status: 'APPROVED',
      reason: 'legitimate matching grant',
      requestedDays: 7,
      grantedDays: 7,
      validUntil: futureLegit,
    },
  })

  const legit = await renewalDeadlineFor(raw, enr.id, 1)
  expect(legit?.getTime()).toBe(futureLegit.getTime())

  const openVerdict = await submissionWindowCheck(raw, {
    enrollment: enr,
    program,
    semester: 1,
    now: new Date(),
  })
  expect(openVerdict.ok).toBe(true)
})

pgTest('2) reopening GET /detail or POST /start after 00:00 hides questions without expiring the active attempt', async () => {
  activeUserId = studentId
  const exam = await createSyntheticProgramExam('reopen-after-zero', 1)

  const startedRes = await postStart(exam.id)
  expect(startedRes.status).toBe(200)
  const { attempt } = await startedRes.json()

  // 5 seconds past exact server 00:00 deadline (inside official +2 min submit grace)
  const fiveSecPastZero = new Date(Date.now() - (60_000 + 5_000))
  await raw.programExamAttempt.update({
    where: { id: attempt.id },
    data: { startedAt: fiveSecPastZero, createdAt: fiveSecPastZero },
  })

  const reopenDetail = await getDetail(exam.id)
  expect(reopenDetail.status).toBe(200)
  const reopenBody = await reopenDetail.json()
  expect(reopenBody.questions).toEqual([])
  expect(reopenBody.exam.hasActiveAttempt).toBe(false)

  const reopenStart = await postStart(exam.id)
  expect(reopenStart.status).toBe(409)
  expect((await reopenStart.json()).code).toBe('ATTEMPT_EXPIRED')

  // Crucial: neither reopen mutated STARTED -> EXPIRED during the submission grace window
  const stillStarted = await raw.programExamAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
  expect(stillStarted.status).toBe('STARTED')
})

pgTest('3) concurrent GET /detail reopen + preflight latency never cancels a valid submission received inside grace', async () => {
  activeUserId = studentId
  const exam = await createSyntheticProgramExam('reopen-submit-race', 1)

  const startedRes = await postStart(exam.id)
  expect(startedRes.status).toBe(200)
  const { attempt } = await startedRes.json()

  // Attempt is 350ms BEFORE the end of official +2 min grace; submit arrives ON TIME,
  // pauses 650ms during preflight (crossing past 180s), and a concurrent GET /detail runs.
  const almostGraceEnd = new Date(Date.now() - (180_000 - 350))
  await raw.programExamAttempt.update({
    where: { id: attempt.id },
    data: { startedAt: almostGraceEnd, createdAt: almostGraceEnd },
  })

  let concurrentDetailStatus = 0
  preflightSubmitHook = async () => {
    await new Promise((resolve) => setTimeout(resolve, 650))
    const detailDuringFlight = await getDetail(exam.id)
    concurrentDetailStatus = detailDuringFlight.status
  }

  const submitRes = await postSubmit({
    examId: exam.id,
    attemptId: attempt.id,
    answers: [{ questionId: exam.questions[0].id, selectedOption: 0 }],
    durationUsedMin: 1,
  })
  expect(concurrentDetailStatus).toBe(200)
  expect(submitRes.status).toBe(200)
  const gradedBody = await submitRes.json()
  expect(gradedBody).toMatchObject({ ok: true, attemptId: attempt.id, score: 100, passed: true })

  const row = await raw.programExamAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
  expect(row.status).toBe('GRADED')
  expect(row.score).toBe(100)
  expect(row.passed).toBe(true)

  // Lost-response retry with owned attemptId returns 409 ATTEMPT_SUBMITTED without duplicate/grade mutation
  const retryRes = await postSubmit({
    examId: exam.id,
    attemptId: attempt.id,
    answers: [{ questionId: exam.questions[0].id, selectedOption: 1 }],
    durationUsedMin: 1,
  })
  expect(retryRes.status).toBe(409)
  const retryBody = await retryRes.json()
  expect(retryBody.code).toBe('ATTEMPT_SUBMITTED')
  const attemptsAfterRetry = await raw.programExamAttempt.findMany({ where: { userId: studentId, examId: exam.id } })
  expect(attemptsAfterRetry).toHaveLength(1)
  expect(attemptsAfterRetry[0]).toMatchObject({ id: attempt.id, status: 'GRADED', score: 100, passed: true })
})

pgTest('4) late submission past official grace is rejected 409 ATTEMPT_EXPIRED and ineligible accounts are blocked', async () => {
  activeUserId = studentId
  const exam = await createSyntheticProgramExam('late-and-authz', 1)

  for (const [label, userId, expectedStatus] of [
    ['waiting', waitingUserId, 403],
    ['suspended', suspendedUserId, 401],
    ['expired', expiredUserId, 403],
    ['unenrolled', unenrolledUserId, 403],
  ] as const) {
    activeUserId = userId
    const d = await getDetail(exam.id)
    expect(d.status, `${label} detail status`).toBe(expectedStatus)
    const s = await postStart(exam.id)
    expect(s.status, `${label} start status`).toBe(expectedStatus)
  }

  activeUserId = studentId
  const s1 = await postStart(exam.id)
  expect(s1.status).toBe(200)
  const { attempt } = await s1.json()
  const pastGrace = new Date(Date.now() - (180_000 + 5_000))
  await raw.programExamAttempt.update({
    where: { id: attempt.id },
    data: { startedAt: pastGrace, createdAt: pastGrace },
  })
  const lateSubmit = await postSubmit({
    examId: exam.id,
    attemptId: attempt.id,
    answers: [{ questionId: exam.questions[0].id, selectedOption: 0 }],
    durationUsedMin: 4,
  })
  expect(lateSubmit.status).toBe(409)
  expect((await lateSubmit.json()).code).toBe('ATTEMPT_EXPIRED')
  const expiredRow = await raw.programExamAttempt.findUniqueOrThrow({ where: { id: attempt.id } })
  expect(expiredRow.status).toBe('EXPIRED')
  expect(expiredRow.score).toBe(0)
})
