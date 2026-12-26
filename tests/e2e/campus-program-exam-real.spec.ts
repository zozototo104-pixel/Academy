import { expect, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

/**
 * Real UI -> API -> PostgreSQL end-to-end proof for Semester Final Exam (امتحان الفصل الشامل)
 * from inside the Campus (zero mocked business APIs, synthetic records only, zero live AI/SMTP/payment):
 *
 *  1) Desktop Campus -> Study Hall -> Exams corner -> "امتحان الفصل" (CampusService iframe /exam/[id]?kind=final):
 *     - Preview before explicit start hides questions & creates 0 DB attempts
 *     - Synthetic camera/proctoring consent:
 *       * Denied synthetic permission shows error & leaves 0 DB attempts
 *       * Granted synthetic MediaStream starts strictly 1 STARTED attempt with server startedAt & deadlineAt
 *     - Second browser tab & reload resume the exact same attemptId and server clock (no reset, no duplicate row)
 *     - Manual submit grades deterministically in PG (proctoringEnabled=true, score=100, passed=true),
 *       renders official result, and Campus refreshes official score on return
 *     - Lost-response replay with owned attemptId returns 409 ATTEMPT_SUBMITTED without duplicates or grade mutation
 *  2) Server-clock auto-submit at 00:00 inside official grace + non-mutating GET reopen + late expiry + negative accounts:
 *     - Attempt #1 aged to 3s before 00:00 -> browser countdown reaches 00:00 and auto-submits inside grace ->
 *       persists GRADED (50%, failed) without leaking correct answers while attempts remain
 *     - Reopen GET /detail after 00:00 on Attempt #2 hides questions & does NOT expire STARTED attempt
 *     - Submission past official +2 min grace returns 409 ATTEMPT_EXPIRED and marks EXPIRED (score=0) in PG
 *     - Unready (readyMarked=false), WAITING_HUMAN_COHORT, SUSPENDED, EXPIRED, unenrolled all blocked (403/401, 0 leaks)
 *  3) Mobile phone viewport (390x844, touch) Campus -> Exams -> Final Exam journey with zero horizontal overflow.
 */

const dbUrl = process.env.FLEXIBLE_LEARNING_TEST_DB || process.env.DATABASE_URL || ''
const allowedFixtureDbs = [
  'flexible_ci',
  'academy_audit_browser',
  'academy_campus_student_journey',
  'academy_audit_progexam',
]
const parsedDbUrl = (() => {
  try {
    return new URL(dbUrl)
  } catch {
    return null
  }
})()
const dbName = parsedDbUrl?.pathname.slice(1) || ''
const isLoopbackDb =
  (parsedDbUrl?.protocol === 'postgresql:' || parsedDbUrl?.protocol === 'postgres:') &&
  parsedDbUrl.hostname === '127.0.0.1' &&
  !parsedDbUrl.search &&
  !parsedDbUrl.hash &&
  (allowedFixtureDbs.includes(dbName) || /^academy_audit(_[a-z0-9]+)?$/.test(dbName))

const prisma = new PrismaClient({
  datasources: { db: { url: isLoopbackDb ? dbUrl : 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})

const tag = 'real-pe-' + randomBytes(4).toString('hex')
const progId = tag + '-prog'
const progUnreadyId = tag + '-prog-unready'
const unitId = tag + '-unit'
const unitUnreadyId = tag + '-unit-unready'
const finalExamDesktopId = tag + '-pe-desktop'
const finalExamAutoId = tag + '-pe-auto'
const finalExamMobileId = tag + '-pe-mobile'
const finalExamUnreadyId = tag + '-pe-unready'
const admActiveId = tag + '-adm-active'
const admMobileId = tag + '-adm-mobile'
const admUnreadyId = tag + '-adm-unready'

const studentActive = {
  id: tag + '-stu-active',
  name: 'طالب امتحان فصل نشط',
  email: tag + '-active@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentMobile = {
  id: tag + '-stu-mobile',
  name: 'طالب هاتف اصطناعي',
  email: tag + '-mobile@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentUnready = {
  id: tag + '-stu-unready',
  name: 'طالب غير مؤكد الجاهزية',
  email: tag + '-unready@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentWaiting = {
  id: tag + '-stu-wait',
  name: 'طالب منتظر اصطناعي',
  email: tag + '-wait@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentSuspended = {
  id: tag + '-stu-susp',
  name: 'طالب موقوف اصطناعي',
  email: tag + '-susp@example.test',
  role: 'STUDENT',
  status: 'SUSPENDED',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentExpired = {
  id: tag + '-stu-exp',
  name: 'طالب منتهي اصطناعي',
  email: tag + '-exp@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentUnenrolled = {
  id: tag + '-stu-unauth',
  name: 'طالب غير مسجل',
  email: tag + '-unauth@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

test.use({ ignoreHTTPSErrors: true })

function assertLoopback(baseURL?: string) {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Real campus program exam E2E requires a loopback-only Next.js server')
  }
}

async function disableWebGL(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'WebGL2RenderingContext', { value: undefined })
    const get = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: function (type: string, ...args: unknown[]) {
        return type.startsWith('webgl') ? null : Reflect.apply(get, this, [type, ...args])
      },
    })
  })
}

async function createDbSession(userId: string) {
  const token = randomBytes(32).toString('hex')
  const tokenHash = createHash('sha256').update(token).digest('hex')
  await prisma.session.create({
    data: {
      userId,
      token: tokenHash,
      expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
    },
  })
  return token
}

async function setSessionCookie(page: Page, baseURL: string, token: string) {
  const url = new URL(baseURL)
  await page.context().addCookies([
    {
      name: 'aact_session',
      value: token,
      domain: url.hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: url.protocol === 'https:',
    },
  ])
}

async function openCampusStudyHall(page: Page, baseURL: string) {
  await page.goto(`${baseURL}/campus#directory`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'قاعة المذاكرة · من يذاكر الآن' }).click()
  const roomDialog = page.locator('dialog[data-campus-window="room"]')
  await expect(roomDialog).toBeVisible({ timeout: 20000 })
  return roomDialog
}

test.describe('Real Next.js + PostgreSQL in-campus Semester Final Exam journey (Chromium & WebKit)', () => {
  test.describe.configure({ mode: 'serial' })

  const allUserIds = [
    studentActive.id,
    studentMobile.id,
    studentUnready.id,
    studentWaiting.id,
    studentSuspended.id,
    studentExpired.id,
    studentUnenrolled.id,
  ]

  test.beforeAll(async ({ baseURL }) => {
    assertLoopback(baseURL)
    if (!isLoopbackDb) {
      throw new Error('Real campus program exam E2E requires an allowlisted disposable loopback PostgreSQL database')
    }
    const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
    if (row?.name !== dbName) throw new Error('Expected disposable loopback fixture database')
    await prisma.user.createMany({
      data: [
        studentActive,
        studentMobile,
        studentUnready,
        studentWaiting,
        studentSuspended,
        studentExpired,
        studentUnenrolled,
      ],
    })

    await prisma.program.createMany({
      data: [
        {
          id: progId,
          slug: progId,
          titleAr: 'برنامج امتحان الفصل الحقيقي ' + tag,
          description: 'Synthetic fixture only',
          active: true,
          category: 'DIPLOMA',
          price: 0,
          maxStudyDays: 90,
          semestersCount: 2,
          academicApproved: true,
          academicReadinessStatus: 'APPROVED',
        },
        {
          id: progUnreadyId,
          slug: progUnreadyId,
          titleAr: 'برنامج غير جاهز ' + tag,
          description: 'Synthetic fixture only',
          active: true,
          category: 'DIPLOMA',
          price: 0,
          maxStudyDays: 90,
          semestersCount: 2,
          academicApproved: true,
          academicReadinessStatus: 'APPROVED',
        },
      ],
    })

    await prisma.unit.createMany({
      data: [
        { id: unitId, programId: progId, order: 1, semester: 1, title: 'وحدة الفصل الأولى', status: 'APPROVED', content: '[]' },
        { id: unitUnreadyId, programId: progUnreadyId, order: 1, semester: 1, title: 'وحدة غير جاهزة', status: 'APPROVED', content: '[]' },
      ],
    })

    await prisma.admissionApplication.createMany({
      data: [
        {
          id: admActiveId,
          userId: studentActive.id,
          reference: admActiveId + '-ref',
          program: 'برنامج امتحان الفصل الحقيقي ' + tag,
          programId: progId,
          fullName: studentActive.name,
          email: studentActive.email,
          phone: '+970599000101',
          country: 'PS',
          education: 'BACHELORS',
          supervisionMode: 'AI',
          status: 'APPROVED',
        },
        {
          id: admMobileId,
          userId: studentMobile.id,
          reference: admMobileId + '-ref',
          program: 'برنامج امتحان الفصل الحقيقي ' + tag,
          programId: progId,
          fullName: studentMobile.name,
          email: studentMobile.email,
          phone: '+970599000102',
          country: 'PS',
          education: 'BACHELORS',
          supervisionMode: 'AI',
          status: 'APPROVED',
        },
        {
          id: admUnreadyId,
          userId: studentUnready.id,
          reference: admUnreadyId + '-ref',
          program: 'برنامج غير جاهز ' + tag,
          programId: progUnreadyId,
          fullName: studentUnready.name,
          email: studentUnready.email,
          phone: '+970599000103',
          country: 'PS',
          education: 'BACHELORS',
          supervisionMode: 'AI',
          status: 'APPROVED',
        },
      ],
    })

    await prisma.enrollment.createMany({
      data: [
        {
          userId: studentActive.id,
          programId: progId,
          admissionId: admActiveId,
          status: 'ACTIVE',
          studyMode: 'AI_SELF_STUDY',
          examReadiness: '[1]',
          completedUnits: JSON.stringify([unitId]),
        },
        {
          userId: studentMobile.id,
          programId: progId,
          admissionId: admMobileId,
          status: 'ACTIVE',
          studyMode: 'AI_SELF_STUDY',
          examReadiness: '[1]',
          completedUnits: JSON.stringify([unitId]),
        },
        {
          userId: studentUnready.id,
          programId: progUnreadyId,
          admissionId: admUnreadyId,
          status: 'ACTIVE',
          studyMode: 'AI_SELF_STUDY',
          examReadiness: '[]',
        },
        {
          userId: studentWaiting.id,
          programId: progId,
          status: 'WAITING_HUMAN_COHORT',
          studyMode: 'HUMAN_SUPERVISOR',
          examReadiness: '[1]',
        },
        {
          userId: studentSuspended.id,
          programId: progId,
          status: 'ACTIVE',
          studyMode: 'AI_SELF_STUDY',
          examReadiness: '[1]',
        },
        {
          userId: studentExpired.id,
          programId: progId,
          status: 'EXPIRED',
          studyMode: 'AI_SELF_STUDY',
          examReadiness: '[1]',
          createdAt: new Date(Date.now() - 120 * 86400000),
        },
      ],
    })

    // Deterministic MCQ/TF-only exams so grading needs zero live AI calls.
    await prisma.programExam.create({
      data: {
        id: finalExamDesktopId,
        programId: progId,
        semester: 1,
        title: 'امتحان الفصل الأول الشامل ' + tag,
        status: 'READY',
        passScore: 60,
        durationMin: 10,
        totalPoints: 20,
        questions: {
          create: [
            {
              order: 1,
              type: 'MCQ',
              text: 'سؤال فصل 1: أي خيار صحيح؟',
              options: JSON.stringify(['الخيار الصحيح الأول', 'خيار خاطئ أ', 'خيار خاطئ ب']),
              correctAnswer: '0',
              points: 10,
              status: 'PUBLISHED',
            },
            {
              order: 2,
              type: 'TF',
              text: 'سؤال فصل 2: التدقيق يحفظ السجل الرسمي.',
              options: JSON.stringify(['صح', 'خطأ']),
              correctAnswer: '0',
              points: 10,
              status: 'PUBLISHED',
            },
          ],
        },
      },
    })

    await prisma.programExam.create({
      data: {
        id: finalExamAutoId,
        programId: progId,
        semester: 1,
        title: 'امتحان التسليم التلقائي ' + tag,
        status: 'READY',
        passScore: 60,
        durationMin: 1,
        totalPoints: 20,
        questions: {
          create: [
            {
              order: 1,
              type: 'MCQ',
              text: 'سؤال تلقائي 1',
              options: JSON.stringify(['صحيح', 'خاطئ']),
              correctAnswer: '0',
              points: 10,
              status: 'PUBLISHED',
            },
            {
              order: 2,
              type: 'MCQ',
              text: 'سؤال تلقائي 2',
              options: JSON.stringify(['صحيح', 'خاطئ']),
              correctAnswer: '0',
              points: 10,
              status: 'PUBLISHED',
            },
          ],
        },
      },
    })

    await prisma.programExam.create({
      data: {
        id: finalExamMobileId,
        programId: progId,
        semester: 1,
        title: 'امتحان فصل هاتف ' + tag,
        status: 'READY',
        passScore: 60,
        durationMin: 10,
        totalPoints: 10,
        questions: {
          create: [
            {
              order: 1,
              type: 'MCQ',
              text: 'سؤال هاتف 1',
              options: JSON.stringify(['إجابة صحيحة', 'إجابة خاطئة']),
              correctAnswer: '0',
              points: 10,
              status: 'PUBLISHED',
            },
          ],
        },
      },
    })

    await prisma.programExam.create({
      data: {
        id: finalExamUnreadyId,
        programId: progUnreadyId,
        semester: 1,
        title: 'امتحان فصل غير جاهز ' + tag,
        status: 'READY',
        passScore: 60,
        durationMin: 10,
        totalPoints: 10,
        questions: {
          create: [
            {
              order: 1,
              type: 'MCQ',
              text: 'سؤال محمي قبل الجاهزية',
              options: JSON.stringify(['أ', 'ب']),
              correctAnswer: '0',
              points: 10,
              status: 'PUBLISHED',
            },
          ],
        },
      },
    })
  })

  test.afterAll(async () => {
    if (!isLoopbackDb) return
    const programIds = [progId, progUnreadyId]
    const enrIds = (await prisma.enrollment.findMany({ where: { programId: { in: programIds } }, select: { id: true } })).map((e) => e.id)
    await prisma.notification.deleteMany({ where: { userId: { in: allUserIds } } })
    await prisma.examDraft.deleteMany({ where: { userId: { in: allUserIds } } })
    await prisma.programAnswer.deleteMany({ where: { attempt: { userId: { in: allUserIds } } } })
    await prisma.programExamAttempt.deleteMany({ where: { userId: { in: allUserIds } } })
    await prisma.programQuestion.deleteMany({ where: { exam: { programId: { in: programIds } } } })
    await prisma.programExam.deleteMany({ where: { programId: { in: programIds } } })
    if (enrIds.length) {
      await prisma.semesterDecision.deleteMany({ where: { enrollmentId: { in: enrIds } } })
      await prisma.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: enrIds } } })
    }
    await prisma.enrollment.deleteMany({ where: { programId: { in: programIds } } })
    await prisma.admissionApplication.deleteMany({ where: { id: { in: [admActiveId, admMobileId, admUnreadyId] } } })
    await prisma.unit.deleteMany({ where: { programId: { in: programIds } } })
    await prisma.program.deleteMany({ where: { id: { in: programIds } } })
    await prisma.session.deleteMany({ where: { userId: { in: allUserIds } } })
    await prisma.user.deleteMany({ where: { id: { in: allUserIds } } })
    await prisma.$disconnect()
  })

  test('1) Desktop Campus -> Final Exam: preview gate, synthetic camera proctoring deny/allow, 2-tab resume, submit & 409 replay', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120000)
    const origin = baseURL!
    page.on('dialog', (d) => d.accept())
    await disableWebGL(page)
    const token = await createDbSession(studentActive.id)
    await setSessionCookie(page, origin, token)

    // Inject synthetic browser-only camera permission controller (never touches real hardware).
    await page.addInitScript(() => {
      ;(window as any).__SYNTH_CAM_MODE = 'deny'
      const fakeDevices = {
        getUserMedia: async () => {
          if ((window as any).__SYNTH_CAM_MODE === 'deny') {
            throw new DOMException('Permission denied (synthetic)', 'NotAllowedError')
          }
          try {
            const c = document.createElement('canvas')
            c.width = 64
            c.height = 48
            c.getContext('2d')?.fillRect(0, 0, 64, 48)
            if (typeof c.captureStream === 'function') return c.captureStream(1)
          } catch {
            // Fall back to empty real MediaStream below
          }
          return new MediaStream()
        },
      }
      try {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: fakeDevices,
        })
      } catch {
        // Fallback when mediaDevices exists as getter
        ;(navigator as any).mediaDevices = fakeDevices
      }
    })

    const roomDialog = await openCampusStudyHall(page, origin)
    await roomDialog.getByRole('button', { name: 'فتح الامتحانات' }).click()

    const serviceDialog = page.locator('dialog[data-campus-window="service"]')
    await expect(serviceDialog).toBeVisible({ timeout: 20000 })
    const room = serviceDialog.frameLocator('iframe[name="academy-campus-service"]')
    const finalLink = room.locator(`a[href="/exam/${finalExamDesktopId}?kind=final"]`)
    await expect(finalLink).toBeVisible({ timeout: 20000 })

    // Preview does NOT start attempt or expose questions
    const previewRes = page.waitForResponse(
      (r) => r.url().includes(`/api/program-exam/detail?examId=${finalExamDesktopId}`) && r.request().method() === 'GET',
    )
    await finalLink.click()
    const preview = await previewRes
    expect(preview.status()).toBe(200)
    const previewJson = await preview.json()
    expect(previewJson.questions).toEqual([])
    expect(previewJson.exam.hasActiveAttempt).toBe(false)
    expect(await prisma.programExamAttempt.count({ where: { userId: studentActive.id, examId: finalExamDesktopId } })).toBe(0)

    const examDialog = room.locator('dialog[data-campus-window="service"]')
    await expect(examDialog).toBeVisible({ timeout: 15000 })
    const examFrame = examDialog.frameLocator('iframe[name="academy-campus-service"]')
    await expect(examFrame.getByText('قبل بدء الامتحان — إشعار مسبق')).toBeVisible({ timeout: 15000 })
    await expect(examFrame.getByRole('radio')).toHaveCount(0)

    // Check proctoring consent with DENIED synthetic camera permission -> must NOT start attempt
    const consentCheckbox = examFrame.locator('input[type="checkbox"]').first()
    await consentCheckbox.check()
    const startWithProctorBtn = examFrame.getByRole('button', { name: /بدء الامتحان مع المراقبة الإلكترونية/ })
    await expect(startWithProctorBtn).toBeVisible()
    await startWithProctorBtn.click()
    await expect(examFrame.getByText('تعذر تشغيل الكاميرا', { exact: true })).toBeVisible({ timeout: 10000 })
    await expect(examFrame.getByText('قبل بدء الامتحان — إشعار مسبق')).toBeVisible()
    expect(await prisma.programExamAttempt.count({ where: { userId: studentActive.id, examId: finalExamDesktopId } })).toBe(0)

    // Switch synthetic camera permission to ALLOW inside the exam iframe -> explicit start succeeds
    const nestedIframeHandle = await examDialog.locator('iframe[name="academy-campus-service"]').elementHandle()
    const nestedFrame = await nestedIframeHandle?.contentFrame()
    expect(nestedFrame).toBeTruthy()
    await nestedFrame!.evaluate(() => {
      ;(window as any).__SYNTH_CAM_MODE = 'allow'
    })

    const startRes = page.waitForResponse(
      (r) => r.url().endsWith('/api/program-exam/start') && r.request().method() === 'POST',
    )
    await startWithProctorBtn.click()
    const started = await startRes
    expect(started.status()).toBe(200)
    const startedBody = await started.json()
    expect(startedBody.ok).toBe(true)
    expect(startedBody.deadlineAt).toBeTruthy()

    await expect(examFrame.getByRole('radio').first()).toBeVisible({ timeout: 15000 })
    const dbAttemptsAfterStart = await prisma.programExamAttempt.findMany({
      where: { userId: studentActive.id, examId: finalExamDesktopId },
    })
    expect(dbAttemptsAfterStart).toHaveLength(1)
    expect(dbAttemptsAfterStart[0].status).toBe('STARTED')
    const attemptId = dbAttemptsAfterStart[0].id
    expect(dbAttemptsAfterStart[0].startedAt).toBeTruthy()
    const originalStartedAtMs = dbAttemptsAfterStart[0].startedAt!.getTime()

    // Select Q1 answer (triggers cloud draft save)
    const draftSaved = page.waitForResponse(
      (r) => r.url().endsWith('/api/exam-draft') && r.request().method() === 'POST',
    )
    await examFrame.getByRole('radio').first().check()
    expect((await draftSaved).status()).toBe(200)

    // Second tab opens the same final exam -> must resume exact same attempt & server startedAt (no duplicate row)
    const tab2 = await page.context().newPage()
    const tab2DetailRes = tab2.waitForResponse(
      (r) => r.url().includes(`/api/program-exam/detail?examId=${finalExamDesktopId}`) && r.request().method() === 'GET',
    )
    await tab2.goto(`${origin}/exam/${finalExamDesktopId}?kind=final`, { waitUntil: 'domcontentloaded' })
    const tab2Detail = await (await tab2DetailRes).json()
    expect(tab2Detail.exam.hasActiveAttempt).toBe(true)
    expect(tab2Detail.exam.draftScope.attemptId).toBe(attemptId)
    expect(Date.parse(tab2Detail.exam.startedAt)).toBe(originalStartedAtMs)

    const tab2StartRes = tab2.waitForResponse(
      (r) => r.url().endsWith('/api/program-exam/start') && r.request().method() === 'POST',
    )
    await tab2.getByRole('button', { name: /بدء الامتحان بدون مراقبة/ }).click()
    const tab2StartJson = await (await tab2StartRes).json()
    expect(tab2StartJson.attempt.id).toBe(attemptId)
    expect(Date.parse(tab2StartJson.attempt.startedAt)).toBe(originalStartedAtMs)
    await expect(tab2.getByRole('radio').first()).toBeChecked({ timeout: 15000 })
    expect(await prisma.programExamAttempt.count({ where: { userId: studentActive.id, examId: finalExamDesktopId } })).toBe(1)
    await tab2.close()

    // Navigate to Q2 in tab 1 and answer it too -> 100%
    await examFrame.getByRole('button', { name: /التالي/ }).click()
    await examFrame.getByRole('radio').first().check()

    // Submit manually -> wait for real POST /api/program-exam/submit
    const submitRes = page.waitForResponse(
      (r) => r.url().endsWith('/api/program-exam/submit') && r.request().method() === 'POST',
    )
    await examFrame.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
    const submitted = await submitRes
    expect(submitted.status()).toBe(200)
    const submittedBody = await submitted.json()
    expect(submittedBody).toMatchObject({ ok: true, attemptId, score: 100, passed: true })
    await expect(examFrame.getByText('مبروك! اجتزت الاختبار')).toBeVisible({ timeout: 15000 })

    // Verify PostgreSQL persistence directly
    const gradedRow = await prisma.programExamAttempt.findUniqueOrThrow({ where: { id: attemptId } })
    expect(gradedRow).toMatchObject({
      status: 'GRADED',
      score: 100,
      finalScore: 100,
      passed: true,
      proctoringEnabled: true,
    })
    const savedAnswers = await prisma.programAnswer.findMany({ where: { attemptId } })
    expect(savedAnswers).toHaveLength(2)

    // Simulate lost-response retry with owned attemptId + different wrong answers -> 409 ATTEMPT_SUBMITTED, zero mutation
    const replay = await page.request.post(`${origin}/api/program-exam/submit`, {
      data: {
        examId: finalExamDesktopId,
        attemptId,
        answers: savedAnswers.map((a) => ({ questionId: a.questionId, selectedOption: 1 })),
        durationUsedMin: 2,
      },
    })
    expect(replay.status()).toBe(409)
    expect((await replay.json()).code).toBe('ATTEMPT_SUBMITTED')
    const afterReplay = await prisma.programExamAttempt.findMany({
      where: { userId: studentActive.id, examId: finalExamDesktopId },
    })
    expect(afterReplay).toHaveLength(1)
    expect(afterReplay[0].score).toBe(100)

    // Return to Campus and verify official score refresh
    const progressRefresh = page.waitForResponse(
      (r) => r.url().includes(`/api/progress?programId=${progId}`),
    )
    await examDialog.getByRole('button', { name: 'إغلاق والعودة للمقر' }).click()
    expect((await progressRefresh).status()).toBe(200)
    const officialProgress = await (await page.request.get(`${origin}/api/progress?programId=${progId}`)).json()
    const desktopEntry = officialProgress.semesterExams.find((e: any) => e.id === finalExamDesktopId)
    expect(desktopEntry?.bestScore).toBe(100)
  })

  test('2) Auto-submit at 00:00 inside grace, non-mutating reopen after 00:00, late 409 EXPIRED, and blocked accounts', async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120000)
    const origin = baseURL!
    const token = await createDbSession(studentActive.id)
    await setSessionCookie(page, origin, token)

    // Start Attempt #1 explicitly on 1-minute finalExamAutoId
    const start1 = await page.request.post(`${origin}/api/program-exam/start`, {
      data: { examId: finalExamAutoId },
    })
    expect(start1.status()).toBe(200)
    const attempt1Id = (await start1.json()).attempt.id as string

    // Backdate Attempt #1 BEFORE fetching draftScope, saving the cloud draft, and opening ExamView
    // so startedAtMs remains immutable across draft storage and ExamView's sameDraftScope check.
    // 15s headroom lets Chromium & WebKit hydrate cleanly while still auto-submitting at 00:00 inside grace.
    const nearZero = new Date(Date.now() - (60_000 - 15_000))
    await prisma.programExamAttempt.update({
      where: { id: attempt1Id },
      data: { startedAt: nearZero, createdAt: nearZero },
    })

    // Save cloud draft: Q1 right (0), Q2 wrong (1) -> deterministic 50% (fail, attempts remain)
    const d1 = await (await page.request.get(`${origin}/api/program-exam/detail?examId=${finalExamAutoId}`)).json()
    expect(d1.questions).toHaveLength(2)
    const saveDraft = await page.request.post(`${origin}/api/exam-draft`, {
      data: {
        ...d1.exam.draftScope,
        current: 0,
        answers: [
          { questionId: d1.questions[0].id, selectedOption: 0 },
          { questionId: d1.questions[1].id, selectedOption: 1 },
        ],
      },
    })
    expect(saveDraft.status()).toBe(200)

    await page.goto(`${origin}/exam/${finalExamAutoId}?kind=final`, { waitUntil: 'domcontentloaded' })
    const autoResumeBtn = page.getByRole('button', { name: /بدء الامتحان بدون مراقبة/ })
    await expect(autoResumeBtn).toBeVisible({ timeout: 20000 })

    const autoSubmitRes = page.waitForResponse(
      (r) => r.url().endsWith('/api/program-exam/submit') && r.request().method() === 'POST',
      { timeout: 30000 },
    )
    await autoResumeBtn.click()
    const autoSubmitted = await autoSubmitRes
    expect(autoSubmitted.status()).toBe(200)
    const autoJson = await autoSubmitted.json()
    expect(autoJson).toMatchObject({ ok: true, attemptId: attempt1Id, score: 50, passed: false })
    // Must NOT leak correct answers while attempts remain
    for (const r of autoJson.results) {
      expect(r.correctAnswerText).toBeUndefined()
    }
    const graded1 = await prisma.programExamAttempt.findUniqueOrThrow({ where: { id: attempt1Id } })
    expect(graded1).toMatchObject({ status: 'GRADED', score: 50, passed: false })

    // Attempt #2: reopen after 00:00 (inside grace) hides questions without expiring; past grace returns 409 ATTEMPT_EXPIRED
    const start2 = await page.request.post(`${origin}/api/program-exam/start`, {
      data: { examId: finalExamAutoId },
    })
    expect(start2.status()).toBe(200)
    const attempt2Id = (await start2.json()).attempt.id as string

    const fiveSecAfterZero = new Date(Date.now() - (60_000 + 5_000))
    await prisma.programExamAttempt.update({
      where: { id: attempt2Id },
      data: { startedAt: fiveSecAfterZero, createdAt: fiveSecAfterZero },
    })
    const reopenInGrace = await page.request.get(`${origin}/api/program-exam/detail?examId=${finalExamAutoId}`)
    expect(reopenInGrace.status()).toBe(200)
    const reopenInGraceJson = await reopenInGrace.json()
    expect(reopenInGraceJson.questions).toEqual([])
    expect(reopenInGraceJson.exam.hasActiveAttempt).toBe(false)
    expect((await prisma.programExamAttempt.findUniqueOrThrow({ where: { id: attempt2Id } })).status).toBe('STARTED')

    // Now age Attempt #2 past official +2 min grace -> submit rejected 409 ATTEMPT_EXPIRED & persisted EXPIRED (score 0)
    const pastGrace = new Date(Date.now() - (180_000 + 5_000))
    await prisma.programExamAttempt.update({
      where: { id: attempt2Id },
      data: { startedAt: pastGrace, createdAt: pastGrace },
    })
    const lateSubmit = await page.request.post(`${origin}/api/program-exam/submit`, {
      data: {
        examId: finalExamAutoId,
        attemptId: attempt2Id,
        answers: [{ questionId: d1.questions[0].id, selectedOption: 0 }],
        durationUsedMin: 4,
      },
    })
    expect(lateSubmit.status()).toBe(409)
    expect((await lateSubmit.json()).code).toBe('ATTEMPT_EXPIRED')
    expect(await prisma.programExamAttempt.findUniqueOrThrow({ where: { id: attempt2Id } })).toMatchObject({
      status: 'EXPIRED',
      score: 0,
    })

    // Negative accounts & unready student: NO questions leaked and NO attempts created
    const checks: Array<{ label: string; userId: string; examId: string; expectedStatus: number; expectedCode?: string }> = [
      { label: 'unready', userId: studentUnready.id, examId: finalExamUnreadyId, expectedStatus: 403, expectedCode: 'EXAM_NOT_READY_MARKED' },
      { label: 'waiting', userId: studentWaiting.id, examId: finalExamDesktopId, expectedStatus: 403, expectedCode: 'ENROLLMENT_NOT_ACTIVE' },
      { label: 'suspended', userId: studentSuspended.id, examId: finalExamDesktopId, expectedStatus: 401 },
      { label: 'expired', userId: studentExpired.id, examId: finalExamDesktopId, expectedStatus: 403, expectedCode: 'ENROLLMENT_ARCHIVED' },
      { label: 'unenrolled', userId: studentUnenrolled.id, examId: finalExamDesktopId, expectedStatus: 403 },
    ]
    for (const c of checks) {
      const negCtx = await page.context().browser()!.newContext({ baseURL: origin, ignoreHTTPSErrors: true })
      try {
        const negToken = await createDbSession(c.userId)
        const u = new URL(origin)
        await negCtx.addCookies([
          { name: 'aact_session', value: negToken, domain: u.hostname, path: '/', httpOnly: true, sameSite: 'Lax', secure: u.protocol === 'https:' },
        ])
        const getRes = await negCtx.request.get(`${origin}/api/program-exam/detail?examId=${c.examId}`)
        expect(getRes.status(), `${c.label} GET detail`).toBe(c.expectedStatus)
        const getJson = await getRes.json()
        expect(getJson.questions, `${c.label} must not leak questions`).toBeUndefined()
        if (c.expectedCode) expect(getJson.code, `${c.label} error code`).toBe(c.expectedCode)

        const postRes = await negCtx.request.post(`${origin}/api/program-exam/start`, { data: { examId: c.examId } })
        expect(postRes.status(), `${c.label} POST start`).toBe(c.expectedStatus)
        expect(await prisma.programExamAttempt.count({ where: { userId: c.userId, examId: c.examId } })).toBe(0)
      } finally {
        await negCtx.close()
      }
    }
  })

  test('3) Mobile 390x844 Campus -> Final Exam full flow with zero horizontal overflow', async ({ browser, baseURL }) => {
    test.setTimeout(120000)
    const origin = baseURL!
    const mobileCtx = await browser.newContext({
      baseURL: origin,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      ignoreHTTPSErrors: true,
    })
    const mobilePage = await mobileCtx.newPage()
    mobilePage.on('dialog', (d) => d.accept())
    await disableWebGL(mobilePage)
    try {
      const token = await createDbSession(studentMobile.id)
      await setSessionCookie(mobilePage, origin, token)

      const roomDialog = await openCampusStudyHall(mobilePage, origin)
      await roomDialog.getByRole('button', { name: 'فتح الامتحانات' }).click()

      const serviceDialog = mobilePage.locator('dialog[data-campus-window="service"]')
      await expect(serviceDialog).toBeVisible({ timeout: 20000 })
      const room = serviceDialog.frameLocator('iframe[name="academy-campus-service"]')
      const link = room.locator(`a[href="/exam/${finalExamMobileId}?kind=final"]`)
      await expect(link).toBeVisible({ timeout: 20000 })
      await link.click()

      const examDialog = room.locator('dialog[data-campus-window="service"]')
      await expect(examDialog).toBeVisible({ timeout: 15000 })
      const examFrame = examDialog.frameLocator('iframe[name="academy-campus-service"]')
      const startBtn = examFrame.getByRole('button', { name: /بدء الامتحان بدون مراقبة/ })
      await expect(startBtn).toBeVisible({ timeout: 15000 })

      const overflowOuter = await mobilePage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflowOuter).toBeLessThanOrEqual(2)

      await startBtn.click()
      await expect(examFrame.getByRole('radio').first()).toBeVisible({ timeout: 15000 })
      await examFrame.getByRole('radio').first().check()

      const submitRes = mobilePage.waitForResponse(
        (r) => r.url().endsWith('/api/program-exam/submit') && r.request().method() === 'POST',
      )
      await examFrame.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
      expect((await submitRes).status()).toBe(200)
      await expect(examFrame.getByText('مبروك! اجتزت الاختبار')).toBeVisible({ timeout: 15000 })

      const dbRows = await prisma.programExamAttempt.findMany({
        where: { userId: studentMobile.id, examId: finalExamMobileId },
      })
      expect(dbRows).toHaveLength(1)
      expect(dbRows[0]).toMatchObject({ status: 'GRADED', score: 100, passed: true })
    } finally {
      await mobileCtx.close()
    }
  })
})
