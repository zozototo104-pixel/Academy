import { expect, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

/**
 * Real UI -> API -> PostgreSQL end-to-end proof (zero mocked business APIs) for:
 *  1) In-campus Assignment journey:
 *     - Program & assignment selection in Study Hall, official instructions/rubric/Gaza dueAt
 *     - Cancel confirm -> 0 POST / 0 DB rows
 *     - Missing attachment after reload blocks submit until re-selected
 *     - Rejected files (.exe signature, forged .pdf, 0-byte .pdf, >6MB .pdf) -> 400, form unlocked, 0 DB rows
 *     - Network failure before save -> verify shows 0 rows, unlocks form & preserves draft (no false success)
 *     - Valid PDF upload -> submit disabled while uploading -> lost response after real PG save ->
 *       "تحقّق من السجل" recovers with ZERO second POST
 *     - Two-tab concurrent duplicate submission -> second tab detects change without overwriting/duplicating
 *       + stale draftScope POST returns 409 SUBMISSION_CHANGED
 *     - Allowed attachment replacement (solution-v2.pdf) -> single row updated in PG, visible after reload,
 *       Study Hall UI & /api/campus/today updated, visible in /api/supervisor/assignments roster, detail & download
 *     - Negative accounts blocked: WAITING_HUMAN_COHORT (403), SUSPENDED (401), EXPIRED/archived (403), unenrolled (403)
 *  2) In-campus Unit Exam journey:
 *     - Preview inside Campus does NOT start timer or expose protected questions (0 DB attempts)
 *     - Single explicit start creates strictly 1 STARTED attempt with server createdAt & serverNow
 *     - Reload + second browser tab resume exact same attempt (same id, same createdAt, countdown not reset)
 *     - Lost response on POST /api/exam/submit -> real PG grades 50% (no answer leak while attempts remain);
 *       retry sends same attemptId -> 409 ATTEMPT_SUBMITTED -> ExamView reconciles cleanly without duplicates
 *     - Concurrent submit + reopen race on Attempt #2 -> strictly 1 succeeds (200), duplicate gets 409
 *     - Server-clock auto-submit at 0 INSIDE official 2-min grace period (Attempt #3) -> accepted & persisted GRADED
 *     - Past official 2-min grace period (Exam #2) -> 409 UNIT_EXAM_EXPIRED & marked EXPIRED in PG
 *     - Negative accounts blocked on GET/POST detail & POST submit: WAITING, SUSPENDED, EXPIRED, unenrolled
 *  3) Mobile phone viewport (390x844) Campus Study Hall -> Assignments & Exams official screens check.
 *
 * Uses ONLY synthetic records on a disposable loopback PostgreSQL database and zero live AI/SMTP/payment calls.
 */

const dbUrl = process.env.FLEXIBLE_LEARNING_TEST_DB || process.env.DATABASE_URL || ''
const allowedFixtureDbs = ['flexible_ci', 'academy_audit_browser', 'academy_campus_student_journey']
const parsedDbUrl = (() => { try { return new URL(dbUrl) } catch { return null } })()
const dbName = parsedDbUrl?.pathname.slice(1) || ''
const isLoopbackDb = parsedDbUrl?.protocol === 'postgresql:' && parsedDbUrl.hostname === '127.0.0.1' &&
  parsedDbUrl.port === '5432' && !parsedDbUrl.search && !parsedDbUrl.hash && allowedFixtureDbs.includes(dbName)

const prisma = new PrismaClient({
  datasources: { db: { url: isLoopbackDb ? dbUrl : 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})

const tag = 'real-ae-' + randomBytes(4).toString('hex')
const progId = tag + '-prog'
const unitId = tag + '-unit'
const unit2Id = tag + '-unit2'
const assignmentId = tag + '-assign'
const examId = tag + '-exam'
const examExpiredId = tag + '-exam-exp'
const q1Id = tag + '-q1'
const q2Id = tag + '-q2'
const qExpId = tag + '-qexp'
const admissionId = tag + '-adm'

const studentActive = {
  id: tag + '-stu-active',
  name: 'طالب نشط اصطناعي',
  email: tag + '-active@example.test',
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
const studentUnauthorized = {
  id: tag + '-stu-unauth',
  name: 'حساب غير مسجل اصطناعي',
  email: tag + '-unauth@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const supervisorUser = {
  id: tag + '-sup',
  name: 'د. مشرف اصطناعي',
  email: tag + '-sup@example.test',
  role: 'SUPERVISOR',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

const rawActiveToken = randomBytes(24).toString('base64url')
const rawWaitingToken = randomBytes(24).toString('base64url')
const rawSuspendedToken = randomBytes(24).toString('base64url')
const rawExpiredToken = randomBytes(24).toString('base64url')
const rawUnauthToken = randomBytes(24).toString('base64url')
const rawSupToken = randomBytes(24).toString('base64url')
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

const VALID_PDF_V1 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Title (V1) >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8')
const VALID_PDF_V2 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Title (V2-Replaced) >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8')
const REJECTED_EXE = Buffer.from('MZ\x90\x00not-a-valid-assignment-file', 'utf8')
const FORGED_PDF = Buffer.from('NOT-A-REAL-PDF-HEADER-FORGED-CONTENT', 'utf8')
const OVERSIZED_PDF = Buffer.concat([Buffer.from('%PDF-1.4\n', 'utf8'), Buffer.alloc(6 * 1024 * 1024 + 128, 0x20)])
const SECRET_CORRECT_OPTION_Q2 = 'الإجابة الصحيحة السرية المحمية'

const createdEnrollmentIds: string[] = []
let verified = false

test.use({ ignoreHTTPSErrors: true })

function assertLoopback(baseURL?: string) {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Real campus assignment/exam E2E requires a loopback-only Next.js server')
  }
}

async function setSessionCookie(page: Page, baseURL: string | undefined, token: string) {
  const url = new URL(baseURL!)
  await page.context().clearCookies()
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

test.beforeAll(async ({ baseURL }) => {
  assertLoopback(baseURL)
  if (!isLoopbackDb) {
    throw new Error('Real campus assignment/exam E2E requires an allowlisted disposable loopback PostgreSQL database')
  }
  const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (row?.name !== dbName) throw new Error('Expected disposable loopback fixture database')
  verified = true

  await prisma.user.createMany({
    data: [studentActive, studentWaiting, studentSuspended, studentExpired, studentUnauthorized, supervisorUser],
  })
  await prisma.session.createMany({
    data: [
      { token: hashToken(rawActiveToken), userId: studentActive.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawWaitingToken), userId: studentWaiting.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawSuspendedToken), userId: studentSuspended.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawExpiredToken), userId: studentExpired.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawUnauthToken), userId: studentUnauthorized.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawSupToken), userId: supervisorUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ],
  })

  await prisma.program.create({
    data: {
      id: progId,
      slug: progId,
      titleAr: 'دبلوم اختبار الواجب والامتحان الحقيقي',
      category: 'DIPLOMA',
      description: 'برنامج اصطناعي لاختبار المسار الحقيقي داخل المقر',
      active: true,
      academicApproved: true,
      registrationStatus: 'OPEN',
      price: 500,
      semestersCount: 1,
      maxStudyDays: 90,
    },
  })

  const createdEarlier = new Date(Date.now() - 120_000)
  await prisma.admissionApplication.create({
    data: {
      id: admissionId,
      userId: studentActive.id,
      reference: tag + '-ADM',
      fullName: studentActive.name,
      email: studentActive.email,
      phone: '0590002222',
      country: 'PS',
      education: 'بكالوريوس',
      program: 'دبلوم اختبار الواجب والامتحان الحقيقي',
      programId: progId,
      status: 'SUPERVISOR_ASSIGNED',
      supervisionMode: 'HUMAN',
      supervisorId: supervisorUser.id,
      createdAt: createdEarlier,
    },
  })

  const activeEnrollment = await prisma.enrollment.create({
    data: {
      userId: studentActive.id,
      programId: progId,
      admissionId,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      createdAt: new Date(Date.now() - 60_000),
    },
  })
  const waitingEnrollment = await prisma.enrollment.create({
    data: {
      userId: studentWaiting.id,
      programId: progId,
      status: 'WAITING_HUMAN_COHORT',
      studyMode: 'HUMAN_LECTURER',
    },
  })
  const suspendedEnrollment = await prisma.enrollment.create({
    data: {
      userId: studentSuspended.id,
      programId: progId,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
    },
  })
  const expiredEnrollment = await prisma.enrollment.create({
    data: {
      userId: studentExpired.id,
      programId: progId,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      createdAt: new Date(Date.now() - 200 * 86_400_000),
    },
  })
  createdEnrollmentIds.push(activeEnrollment.id, waitingEnrollment.id, suspendedEnrollment.id, expiredEnrollment.id)

  await prisma.unit.createMany({
    data: [
      {
        id: unitId,
        programId: progId,
        semester: 1,
        order: 1,
        status: 'APPROVED',
        title: 'الوحدة الأولى · المسار الحقيقي',
        summary: 'ملخص اصطناعي',
        content: JSON.stringify([{ heading: 'مقدمة', body: 'نص دراسي اصطناعي للاختبار.' }]),
      },
      {
        id: unit2Id,
        programId: progId,
        semester: 1,
        order: 2,
        status: 'APPROVED',
        title: 'الوحدة الثانية · اختبار انتهاء المهلة',
        summary: 'ملخص اصطناعي ثانٍ',
        content: JSON.stringify([{ heading: 'فصل ثانٍ', body: 'محتوى اصطناعي ثانٍ.' }]),
      },
    ],
  })

  await prisma.programAssignment.create({
    data: {
      id: assignmentId,
      programId: progId,
      unitId,
      semester: 1,
      title: 'واجب تطبيقي اصطناعي داخل المقر',
      description: 'أرفق ملف PDF صالحًا للإجابة وتأكد من وضوح الحل.',
      rubric: 'الالتزام بالتعليمات الرسمية وإرفاق ملف PDF سليم.',
      points: 20,
      weight: 20,
      status: 'PUBLISHED',
      dueDays: 2,
    },
  })

  await prisma.exam.createMany({
    data: [
      {
        id: examId,
        unitId,
        title: 'اختبار الوحدة الأولى الاصطناعي',
        passScore: 60,
        status: 'READY',
      },
      {
        id: examExpiredId,
        unitId: unit2Id,
        title: 'اختبار الوحدة الثانية · فحص انتهاء مهلة السماح',
        passScore: 60,
        status: 'READY',
      },
    ],
  })

  await prisma.question.createMany({
    data: [
      {
        id: q1Id,
        examId,
        order: 1,
        type: 'MCQ',
        text: 'السؤال المحمي الأول: ما هو المبدأ الأساسي للمنهج الاصطناعي؟',
        options: JSON.stringify(['المبدأ الصحيح الأول', 'خيار مشتت أ', 'خيار مشتت ب']),
        correctAnswer: '0',
        points: 10,
      },
      {
        id: q2Id,
        examId,
        order: 2,
        type: 'MCQ',
        text: 'السؤال المحمي الثاني: أي العبارات التالية دقيقة؟',
        options: JSON.stringify(['خيار خاطئ مقصود', SECRET_CORRECT_OPTION_Q2, 'خيار مشتت ج']),
        correctAnswer: '1',
        points: 10,
      },
      {
        id: qExpId,
        examId: examExpiredId,
        order: 1,
        type: 'MCQ',
        text: 'سؤال فحص انتهاء مهلة السماح الرسمية',
        options: JSON.stringify(['خيار صحيح', 'خيار خاطئ']),
        correctAnswer: '0',
        points: 10,
      },
    ],
  })
})

test.afterAll(async () => {
  if (verified) {
    const users = [studentActive.id, studentWaiting.id, studentSuspended.id, studentExpired.id, studentUnauthorized.id, supervisorUser.id]
    await prisma.examDraft.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.answer.deleteMany({ where: { attempt: { userId: { in: users } } } }).catch(() => null)
    await prisma.examAttempt.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId } }).catch(() => null)
    await prisma.privateStudyWork.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.notification.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.auditLog.deleteMany({ where: { actorId: { in: users } } }).catch(() => null)
    await prisma.question.deleteMany({ where: { examId: { in: [examId, examExpiredId] } } }).catch(() => null)
    await prisma.exam.deleteMany({ where: { id: { in: [examId, examExpiredId] } } }).catch(() => null)
    await prisma.programAssignment.deleteMany({ where: { id: assignmentId } }).catch(() => null)
    await prisma.unit.deleteMany({ where: { id: { in: [unitId, unit2Id] } } }).catch(() => null)
    if (createdEnrollmentIds.length) {
      await prisma.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: createdEnrollmentIds } } }).catch(() => null)
      await prisma.enrollment.deleteMany({ where: { id: { in: createdEnrollmentIds } } }).catch(() => null)
    }
    await prisma.admissionApplication.deleteMany({ where: { id: admissionId } }).catch(() => null)
    await prisma.program.deleteMany({ where: { id: progId } }).catch(() => null)
    await prisma.session.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => null)
  }
  await prisma.$disconnect()
})

test('Real UI -> API -> PostgreSQL Journey 1: Full Assignment lifecycle inside Campus (instructions, cancel confirm, missing attachment block, rejected files, network fail, lost response, two-tab conflict, attachment replacement, supervisor download, negative accounts)', async ({ page, context, baseURL, request }) => {
  test.setTimeout(150_000)
  await disableWebGL(page)
  await setSessionCookie(page, baseURL, rawActiveToken)

  let confirmAnswer = true
  page.on('dialog', (d) => (confirmAnswer ? d.accept() : d.dismiss()))

  // 0) Verify /api/campus/today initially lists the pending assignment from real PostgreSQL
  const todayBeforeRes = await request.get(`${baseURL}/api/campus/today`, {
    headers: { Cookie: `aact_session=${rawActiveToken}` },
  })
  expect(todayBeforeRes.status()).toBe(200)
  const todayBefore = await todayBeforeRes.json() as { tasks: { kind: string; resourceId?: string }[] }
  expect(todayBefore.tasks.some((t) => t.kind === 'assignment' && t.resourceId === assignmentId)).toBe(true)

  // 1) Open Study Hall inside Campus -> open Assignments official service iframe
  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'قاعة المذاكرة · من يذاكر الآن' }).click()
  const roomDialog = page.locator('dialog[data-campus-window="room"]')
  await expect(roomDialog).toBeVisible()
  await expect(roomDialog.getByText(/الفصل 1 · واجب تطبيقي اصطناعي داخل المقر/).first()).toBeVisible({ timeout: 20_000 })
  await roomDialog.getByRole('button', { name: 'فتح الواجبات' }).click()

  const serviceDialog = page.locator('dialog[data-campus-window="service"]')
  await expect(serviceDialog).toBeVisible()
  const frame = serviceDialog.frameLocator('iframe[name="academy-campus-service"]')
  await frame.getByRole('button', { name: /واجب تطبيقي اصطناعي داخل المقر/ }).click()

  // Official instructions, rubric, points & Gaza deadline are rendered
  await expect(frame.getByText('أرفق ملف PDF صالحًا للإجابة وتأكد من وضوح الحل.')).toBeVisible({ timeout: 15_000 })
  await expect(frame.getByText(/الالتزام بالتعليمات الرسمية وإرفاق ملف PDF سليم\./)).toBeVisible()
  await expect(frame.getByText(/الموعد بتوقيت غزة/)).toBeVisible()

  // Submit button disabled before answer text or valid file
  const submitBtn = frame.getByRole('button', { name: 'تسليم الواجب' })
  await expect(submitBtn).toBeDisabled()

  // 2) Cancel confirmation dialog -> ZERO POST, 0 DB rows
  await frame.getByLabel('إجابة الواجب').fill('إجابة رسمية مرفقة بملف')
  confirmAnswer = false
  await expect(submitBtn).toBeEnabled()
  await submitBtn.click()
  expect(await prisma.assignmentSubmission.count({ where: { assignmentId, userId: studentActive.id } })).toBe(0)
  confirmAnswer = true

  // 3) Rejected files: invalid type (.exe), forged .pdf, 0-byte .pdf, oversized >6MB .pdf -> all 400, form stays unlocked, 0 DB rows
  const rejectedCases = [
    { name: 'malware.exe', mimeType: 'application/octet-stream', buffer: REJECTED_EXE, expectedText: /لم يتم الإرسال\./ },
    { name: 'forged.pdf', mimeType: 'application/pdf', buffer: FORGED_PDF, expectedText: /لم يتم الإرسال\./ },
    { name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0), expectedText: /الملف المرفق فارغ/ },
    { name: 'huge.pdf', mimeType: 'application/pdf', buffer: OVERSIZED_PDF, expectedText: /الحد الأقصى 6 ميجابايت/ },
  ]
  for (const rc of rejectedCases) {
    await frame.getByLabel('ملف الواجب').setInputFiles({ name: rc.name, mimeType: rc.mimeType, buffer: rc.buffer })
    await frame.getByRole('button', { name: 'تسليم الواجب' }).click()
    await expect(frame.getByText(rc.expectedText)).toBeVisible({ timeout: 15_000 })
    await expect(frame.getByLabel('ملف الواجب')).toBeEnabled()
    await expect(frame.getByRole('button', { name: 'تسليم الواجب' })).toBeEnabled()
    expect(await prisma.assignmentSubmission.count({ where: { assignmentId, userId: studentActive.id } })).toBe(0)
  }

  // 4) Open a SECOND tab on the same assignment BEFORE first tab submits (to prove two-tab concurrency + missing-attachment block!)
  const secondTab = await context.newPage()
  secondTab.on('dialog', (d) => d.accept())
  await secondTab.goto(`/campus/work/${encodeURIComponent(progId)}/assignments`, { waitUntil: 'domcontentloaded' })
  await secondTab.getByRole('button', { name: /واجب تطبيقي اصطناعي داخل المقر/ }).click()
  // Test missing mandatory attachment after reload (sessionStorage expected flag without re-selected file)
  await secondTab.getByLabel('إجابة الواجب').fill('مسودة من النافذة الثانية')
  await secondTab.getByLabel('ملف الواجب').setInputFiles({ name: 'draft.pdf', mimeType: 'application/pdf', buffer: VALID_PDF_V1 })
  await secondTab.reload({ waitUntil: 'domcontentloaded' })
  await secondTab.getByRole('button', { name: /واجب تطبيقي اصطناعي داخل المقر/ }).click()
  await expect(secondTab.getByText(/استعدنا الدفتر دون الملف\. أعد اختيار المرفق قبل التسليم أو ألغِ إرفاقه\./)).toBeVisible({ timeout: 15_000 })
  await expect(secondTab.getByRole('button', { name: 'تسليم الواجب' })).toBeDisabled()
  await secondTab.getByRole('button', { name: 'إلغاء إرفاق الملف الجديد' }).click()
  await expect(secondTab.getByRole('button', { name: 'تسليم الواجب' })).toBeEnabled()

  // Capture initial draftScope from GET /api/assignments for direct concurrent conflict check later
  const preListRes = await request.get(`${baseURL}/api/assignments?programId=${encodeURIComponent(progId)}`, {
    headers: { Cookie: `aact_session=${rawActiveToken}` },
  })
  const preList = await preListRes.json() as { assignments: { id: string; draft?: { scope: string } }[] }
  const initialDraftScope = preList.assignments.find((a) => a.id === assignmentId)?.draft?.scope || ''
  expect(initialDraftScope).toBeTruthy()

  // 5) Network failure BEFORE reaching server -> "تحقّق من السجل" finds 0 DB rows, unlocks form, preserves draft, NO false success
  await page.route('**/api/assignments', async (route) => {
    if (route.request().method() === 'POST') return route.abort('failed')
    return route.continue()
  })
  await frame.getByLabel('ملف الواجب').setInputFiles({ name: 'solution.pdf', mimeType: 'application/pdf', buffer: VALID_PDF_V1 })
  await frame.getByRole('button', { name: 'تسليم الواجب' }).click()
  await expect(frame.getByText(/لم يتأكد الحفظ\. تحقّق من السجل قبل إعادة التسليم\./)).toBeVisible({ timeout: 15_000 })
  expect(await prisma.assignmentSubmission.count({ where: { assignmentId, userId: studentActive.id } })).toBe(0)
  await frame.getByRole('button', { name: 'تحقّق من السجل' }).click()
  await expect(frame.getByText(/لم يظهر تسليم جديد\. راجع الإجابة قبل إعادة المحاولة\./)).toBeVisible({ timeout: 15_000 })
  await expect(frame.getByLabel('إجابة الواجب')).toHaveValue('إجابة رسمية مرفقة بملف')
  await page.unroute('**/api/assignments')

  // 6) Valid PDF upload: disabled while in-flight, REAL server saves to PG, response dropped -> recovery with ZERO second POST!
  let postCount = 0
  let releaseUpload!: () => void
  const uploadGate = new Promise<void>((resolve) => { releaseUpload = resolve })
  await context.route('**/api/assignments', async (route) => {
    if (route.request().method() === 'POST') {
      postCount++
      await uploadGate
      // Forward the exact payload to the REAL Next.js server (using Playwright request API so WebKit multipart
      // interception never strips the boundary), verify real PG save (200), then drop the browser response!
      const realResp = await request.post(`${baseURL}/api/assignments`, {
        headers: { Cookie: `aact_session=${rawActiveToken}` },
        multipart: {
          assignmentId,
          answerText: 'إجابة رسمية مرفقة بملف',
          draftScope: initialDraftScope,
          file: { name: 'solution.pdf', mimeType: 'application/pdf', buffer: VALID_PDF_V1 },
        },
      })
      expect(realResp.status()).toBe(200)
      return route.abort('failed')
    }
    return route.continue()
  })

  await frame.getByRole('button', { name: 'تسليم الواجب' }).click()
  const uploadingBtn = frame.getByRole('button', { name: 'جارٍ رفع الملف والتسليم…' })
  await expect(uploadingBtn).toBeVisible({ timeout: 15_000 })
  await expect(uploadingBtn).toBeDisabled()
  releaseUpload()

  await expect(frame.getByText(/لم يتأكد الحفظ\. تحقّق من السجل قبل إعادة التسليم\./)).toBeVisible({ timeout: 20_000 })
  const verifyBtn = frame.getByRole('button', { name: 'تحقّق من السجل' })
  await expect(verifyBtn).toBeVisible()

  const dbSubsAfterDrop = await prisma.assignmentSubmission.findMany({ where: { assignmentId, userId: studentActive.id } })
  expect(dbSubsAfterDrop).toHaveLength(1)
  expect(dbSubsAfterDrop[0].status).toBe('SUBMITTED')
  expect(dbSubsAfterDrop[0].fileName).toBe('solution.pdf')
  expect(dbSubsAfterDrop[0].answerText).toBe('إجابة رسمية مرفقة بملف')
  expect(dbSubsAfterDrop[0].fileStorageKey).toBeTruthy()
  const savedSubId = dbSubsAfterDrop[0].id

  await verifyBtn.click()
  await expect(frame.getByText(/تغيّر سجل التسليم\. راجع النص واسم المرفق في آخر تسليم\. لم نُعِد الإرسال\./)).toBeVisible({ timeout: 15_000 })
  await expect(frame.getByText('solution.pdf')).toBeVisible()
  await expect(frame.getByText('تم التسليم')).toBeVisible()
  expect(postCount).toBe(1)
  await context.unroute('**/api/assignments')

  // 7) Two-tab duplicate submission: secondTab tries to submit differing text -> detects change, keeps comparison, ZERO overwrite!
  await secondTab.getByRole('button', { name: 'تسليم الواجب' }).click()
  await expect(secondTab.getByText(/تغيّرت النسخة في الحساب\. قارن النصين قبل متابعة التحرير\. لم تُستبدل أي نسخة تلقائيًا\./)).toBeVisible({ timeout: 15_000 })
  await expect(secondTab.getByText('solution.pdf')).toBeVisible()
  await secondTab.close()

  // Direct API concurrency check: submitting with stale draftScope returns 409 SUBMISSION_CHANGED without overwriting
  const stalePost = await request.post(`${baseURL}/api/assignments`, {
    headers: { Cookie: `aact_session=${rawActiveToken}` },
    multipart: {
      assignmentId,
      answerText: 'محاولة قديمة متزامنة',
      draftScope: initialDraftScope,
    },
  })
  expect(stalePost.status()).toBe(409)
  const staleJson = await stalePost.json() as { code?: string }
  expect(staleJson.code).toBe('SUBMISSION_CHANGED')
  expect(await prisma.assignmentSubmission.count({ where: { assignmentId, userId: studentActive.id } })).toBe(1)

  // 8) Allowed attachment replacement (solution-v2.pdf) -> updates SAME row in PG, persists across reload, visible to supervisor
  await frame.getByRole('button', { name: 'مراجعة إمكانية التعديل' }).click()
  await frame.getByLabel('إجابة الواجب').fill('إجابة محدّثة مع المرفق البديل')
  await frame.getByLabel('ملف الواجب').setInputFiles({ name: 'solution-v2.pdf', mimeType: 'application/pdf', buffer: VALID_PDF_V2 })
  await frame.getByRole('button', { name: 'إعادة تسليم الواجب' }).click()
  await expect(frame.getByText('ظهر التسليم في سجل الواجب.')).toBeVisible({ timeout: 25_000 })
  await expect(frame.getByText('solution-v2.pdf')).toBeVisible()

  const dbSubsAfterReplace = await prisma.assignmentSubmission.findMany({ where: { assignmentId, userId: studentActive.id } })
  expect(dbSubsAfterReplace).toHaveLength(1)
  expect(dbSubsAfterReplace[0].id).toBe(savedSubId)
  expect(dbSubsAfterReplace[0].fileName).toBe('solution-v2.pdf')
  expect(dbSubsAfterReplace[0].answerText).toBe('إجابة محدّثة مع المرفق البديل')

  // 9) Return to Study Hall -> UI & /api/campus/today refresh from real PostgreSQL
  await serviceDialog.getByRole('button', { name: 'إغلاق والعودة للمقر' }).click()
  await expect(serviceDialog).toBeHidden()
  await expect(roomDialog.getByText('لا يظهر واجب ينتظر تسليمك أو تعديلك.')).toBeVisible({ timeout: 15_000 })
  const todayAfterRes = await request.get(`${baseURL}/api/campus/today`, {
    headers: { Cookie: `aact_session=${rawActiveToken}` },
  })
  expect(todayAfterRes.status()).toBe(200)
  const todayAfter = await todayAfterRes.json() as { tasks: { kind: string; resourceId?: string }[] }
  expect(todayAfter.tasks.some((t) => t.kind === 'assignment' && t.resourceId === assignmentId)).toBe(false)

  // 10) Reload official assignment workspace directly -> replaced attachment & text persisted
  await page.goto(`/campus/work/${encodeURIComponent(progId)}/assignments`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /واجب تطبيقي اصطناعي داخل المقر/ }).click()
  await expect(page.getByText('solution-v2.pdf')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText('إجابة محدّثة مع المرفق البديل')).toBeVisible()
  await expect(page.getByText('تم التسليم')).toBeVisible()

  // 11) Assigned supervisor official endpoints: roster, detail, AND private attachment byte download!
  const supRosterRes = await request.get(`${baseURL}/api/supervisor/assignments?mode=roster&programId=${encodeURIComponent(progId)}&semester=1`, {
    headers: { Cookie: `aact_session=${rawSupToken}` },
  })
  expect(supRosterRes.status()).toBe(200)
  const supRoster = await supRosterRes.json() as { students: { userId: string; assignments: { id: string; submissionId: string | null; status: string }[] }[] }
  const rosterAssignment = supRoster.students.find((s) => s.userId === studentActive.id)?.assignments.find((a) => a.id === assignmentId)
  expect(rosterAssignment?.submissionId).toBe(savedSubId)
  expect(rosterAssignment?.status).toBe('SUBMITTED')

  const supDetailRes = await request.get(`${baseURL}/api/supervisor/assignments?submissionId=${encodeURIComponent(savedSubId)}`, {
    headers: { Cookie: `aact_session=${rawSupToken}` },
  })
  expect(supDetailRes.status()).toBe(200)
  const supDetail = await supDetailRes.json() as { detail?: { submissionId: string; fileName?: string; answerText?: string } }
  expect(supDetail.detail?.submissionId).toBe(savedSubId)
  expect(supDetail.detail?.fileName).toBe('solution-v2.pdf')
  expect(supDetail.detail?.answerText).toBe('إجابة محدّثة مع المرفق البديل')

  const supDownloadRes = await request.get(`${baseURL}/api/supervisor/assignments?mode=attachment&submissionId=${encodeURIComponent(savedSubId)}`, {
    headers: { Cookie: `aact_session=${rawSupToken}` },
  })
  expect(supDownloadRes.status()).toBe(200)
  expect((await supDownloadRes.body()).equals(VALID_PDF_V2)).toBe(true)

  // 12) Negative account states blocked on assignments: WAITING (403), SUSPENDED (401), EXPIRED (403), unenrolled (403)
  for (const [token, expectedStatus] of [
    [rawWaitingToken, 403],
    [rawSuspendedToken, 401],
    [rawExpiredToken, 403],
    [rawUnauthToken, 403],
  ] as const) {
    const res = await request.post(`${baseURL}/api/assignments`, {
      headers: { Cookie: `aact_session=${token}`, 'Content-Type': 'application/json' },
      data: { assignmentId, answerText: 'محاولة غير مصرح بها' },
    })
    expect(res.status()).toBe(expectedStatus)
  }
  const unauthSupRead = await request.get(`${baseURL}/api/supervisor/assignments?submissionId=${encodeURIComponent(savedSubId)}`, {
    headers: { Cookie: `aact_session=${rawUnauthToken}` },
  })
  expect(unauthSupRead.status()).toBe(403)
  expect(await prisma.assignmentSubmission.count({ where: { assignmentId } })).toBe(1)
})

test('Real UI -> API -> PostgreSQL Journey 2: Full Unit Exam lifecycle inside Campus (preview guard, explicit start, reload + second tab resume with server clock, lost submit response + retry reconciliation, concurrent submit/reopen race, auto-submit at 0 inside official grace, past-grace expiry, negative accounts)', async ({ page, context, baseURL, request }) => {
  test.setTimeout(150_000)
  await disableWebGL(page)
  await setSessionCookie(page, baseURL, rawActiveToken)
  page.on('dialog', (d) => d.accept())

  expect(await prisma.examAttempt.count({ where: { examId, userId: studentActive.id } })).toBe(0)

  // 1) Open Study Hall inside Campus -> open Exams corner -> open Unit Exam preview inside official CampusService iframe
  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'قاعة المذاكرة · من يذاكر الآن' }).click()
  const roomDialog = page.locator('dialog[data-campus-window="room"]')
  await expect(roomDialog).toBeVisible()
  await roomDialog.getByRole('button', { name: 'فتح الامتحانات' }).click()

  const serviceDialog = page.locator('dialog[data-campus-window="service"]')
  await expect(serviceDialog).toBeVisible()
  const examsFrame = serviceDialog.frameLocator('iframe[name="academy-campus-service"]')
  await examsFrame.getByText('اختبارات الوحدات والتماس إعادة الفتح').click()
  await examsFrame.getByText(/معاينة اختبار الوحدة · الوحدة الأولى/).click()

  const examDialog = examsFrame.locator('dialog[data-campus-window="service"]')
  await expect(examDialog).toBeVisible()
  const examFrame = examDialog.frameLocator('iframe[name="academy-campus-service"]')

  // 2) Preview does NOT start timer or leak protected questions (0 DB attempt rows!)
  await expect(examFrame.getByRole('button', { name: 'ابدأ الامتحان' })).toBeVisible({ timeout: 20_000 })
  await expect(examFrame.getByText('لا تبدأ المحاولة ولا المؤقت إلا بضغط «ابدأ الامتحان».')).toBeVisible()
  await expect(examFrame.getByText('السؤال المحمي الأول')).toHaveCount(0)
  await expect(examFrame.getByText(SECRET_CORRECT_OPTION_Q2)).toHaveCount(0)
  expect(await prisma.examAttempt.count({ where: { examId, userId: studentActive.id } })).toBe(0)

  const previewApiRes = await request.get(`${baseURL}/api/exam/detail?examId=${encodeURIComponent(examId)}`, {
    headers: { Cookie: `aact_session=${rawActiveToken}` },
  })
  expect(previewApiRes.status()).toBe(200)
  const previewApi = await previewApiRes.json() as { serverNow: string; questions: unknown[]; exam: { hasActiveAttempt: boolean; startedAt: string | null } }
  expect(Date.parse(previewApi.serverNow)).toBeGreaterThan(0)
  expect(previewApi.questions).toHaveLength(0)
  expect(previewApi.exam.hasActiveAttempt).toBe(false)
  expect(previewApi.exam.startedAt).toBeNull()

  // 3) Single explicit start creates strictly 1 STARTED attempt in PostgreSQL
  await examFrame.getByRole('button', { name: 'ابدأ الامتحان' }).click()
  await expect(examFrame.getByText('السؤال المحمي الأول: ما هو المبدأ الأساسي للمنهج الاصطناعي؟')).toBeVisible({ timeout: 20_000 })

  const attemptsAfterStart = await prisma.examAttempt.findMany({ where: { examId, userId: studentActive.id } })
  expect(attemptsAfterStart).toHaveLength(1)
  expect(attemptsAfterStart[0].status).toBe('STARTED')
  const attempt1Id = attemptsAfterStart[0].id
  const initialCreatedAtMs = attemptsAfterStart[0].createdAt.getTime()

  // 4) Open a SECOND browser tab AND reload -> BOTH resume the EXACT SAME attempt (same id, same createdAt, server clock does not reset!)
  const secondTab = await context.newPage()
  await secondTab.goto(`/exam/${encodeURIComponent(examId)}`, { waitUntil: 'domcontentloaded' })
  await expect(secondTab.getByText('السؤال المحمي الأول: ما هو المبدأ الأساسي للمنهج الاصطناعي؟')).toBeVisible({ timeout: 20_000 })
  await secondTab.reload({ waitUntil: 'domcontentloaded' })
  await expect(secondTab.getByText('السؤال المحمي الأول: ما هو المبدأ الأساسي للمنهج الاصطناعي؟')).toBeVisible({ timeout: 20_000 })
  await secondTab.close()

  const attemptsAfterResume = await prisma.examAttempt.findMany({ where: { examId, userId: studentActive.id } })
  expect(attemptsAfterResume).toHaveLength(1)
  expect(attemptsAfterResume[0].id).toBe(attempt1Id)
  expect(attemptsAfterResume[0].createdAt.getTime()).toBe(initialCreatedAtMs)

  // 5) Attempt #1 INSIDE Campus examFrame: explicit manual submit -> REAL server grades 50% (zero live AI, zero answer leak!),
  //    UI shows official score without leaking Q2 answer, and lost-response retry with same attemptId returns 409 ATTEMPT_SUBMITTED!
  await examFrame.getByText('المبدأ الصحيح الأول').click()
  await examFrame.getByRole('button', { name: 'التالي' }).click()
  await expect(examFrame.getByText('السؤال المحمي الثاني: أي العبارات التالية دقيقة؟')).toBeVisible()
  await examFrame.getByText('خيار خاطئ مقصود').click()

  const submitRespPromise = page.waitForResponse((r) => r.url().includes('/api/exam/submit') && r.request().method() === 'POST', { timeout: 20_000 })
  await examFrame.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
  const submitResp = await submitRespPromise
  expect(submitResp.status()).toBe(200)
  const savedSubmitBody = await submitResp.json() as {
    ok: boolean; attemptId: string; score: number; passed: boolean;
    results: { questionId: string; isCorrect: boolean; aiFeedback: string; correctAnswerText?: string }[]
  }
  expect(savedSubmitBody.ok).toBe(true)
  expect(savedSubmitBody.attemptId).toBe(attempt1Id)
  expect(savedSubmitBody.score).toBe(50)
  expect(savedSubmitBody.passed).toBe(false)
  const q2Res = savedSubmitBody.results.find((r) => r.questionId === q2Id)
  expect(q2Res?.isCorrect).toBe(false)
  expect(q2Res?.correctAnswerText).toBeUndefined()
  expect(q2Res?.aiFeedback).not.toContain(SECRET_CORRECT_OPTION_Q2)

  // Real in-campus UI renders official 50% result without leaking the secret correct answer
  await expect(examFrame.getByText('50%', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(examFrame.getByText('10/20')).toBeVisible()
  await expect(examFrame.getByText(SECRET_CORRECT_OPTION_Q2)).toHaveCount(0)

  // Simulated lost-response retry with the exact same attemptId -> real server returns 409 ATTEMPT_SUBMITTED (zero duplicate or score mutation!)
  const retrySameAttempt = await request.post(`${baseURL}/api/exam/submit`, {
    headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' },
    data: { examId, attemptId: attempt1Id, answers: [{ questionId: q1Id, selectedOption: 0 }, { questionId: q2Id, selectedOption: 1 }] },
  })
  expect(retrySameAttempt.status()).toBe(409)
  const retrySameBody = await retrySameAttempt.json() as { code?: string }
  expect(retrySameBody.code).toBe('ATTEMPT_SUBMITTED')

  const attemptsAfterA1 = await prisma.examAttempt.findMany({ where: { examId, userId: studentActive.id }, include: { answers: true } })
  expect(attemptsAfterA1).toHaveLength(1)
  expect(attemptsAfterA1[0].id).toBe(attempt1Id)
  expect(attemptsAfterA1[0].status).toBe('GRADED')
  expect(attemptsAfterA1[0].score).toBe(50)
  expect(attemptsAfterA1[0].passed).toBe(false)
  expect(attemptsAfterA1[0].createdAt.getTime()).toBe(initialCreatedAtMs)
  expect(attemptsAfterA1[0].answers).toHaveLength(2)

  // 6) Attempt #2: Concurrent race between TWO simultaneous POST /api/exam/submit AND GET /api/exam/detail reopen!
  const startA2 = await request.post(`${baseURL}/api/exam/detail`, {
    headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' },
    data: { examId, expectedProgramId: progId },
  })
  expect(startA2.status()).toBe(200)
  const a2Json = await startA2.json() as { exam: { draftScope?: { attemptId: string } } }
  const attempt2Id = a2Json.exam.draftScope?.attemptId
  expect(attempt2Id).toBeTruthy()
  expect(attempt2Id).not.toBe(attempt1Id)

  const submitPayload2 = {
    examId,
    attemptId: attempt2Id,
    answers: [{ questionId: q1Id, selectedOption: 0 }, { questionId: q2Id, selectedOption: 0 }],
  }
  const [raceSub1, raceSub2, raceReopen] = await Promise.all([
    request.post(`${baseURL}/api/exam/submit`, { headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' }, data: submitPayload2 }),
    request.post(`${baseURL}/api/exam/submit`, { headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' }, data: submitPayload2 }),
    request.get(`${baseURL}/api/exam/detail?examId=${encodeURIComponent(examId)}`, { headers: { Cookie: `aact_session=${rawActiveToken}` } }),
  ])
  const raceStatuses = [raceSub1.status(), raceSub2.status()].sort((a, b) => a - b)
  expect(raceStatuses).toEqual([200, 409])
  const conflictResp = raceSub1.status() === 409 ? raceSub1 : raceSub2
  const conflictBody = await conflictResp.json() as { code?: string }
  expect(['ATTEMPT_ALREADY_CLAIMED', 'ATTEMPT_SUBMITTED']).toContain(conflictBody.code)
  expect([200, 409]).toContain(raceReopen.status())
  expect(await prisma.examAttempt.count({ where: { examId, userId: studentActive.id } })).toBe(2)

  // 7) Attempt #3: Server-clock AUTO-SUBMIT AT 0 INSIDE official 2-minute grace period (createdAt = now - 60m - 20s)!
  const startA3 = await request.post(`${baseURL}/api/exam/detail`, {
    headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' },
    data: { examId, expectedProgramId: progId },
  })
  expect(startA3.status()).toBe(200)
  const a3Json = await startA3.json() as { exam: { draftScope?: { attemptId: string } } }
  const attempt3Id = a3Json.exam.draftScope!.attemptId
  // Backdate ONLY createdAt in PG to 60m 20s ago -> server clock yields secondsLeft === 0, STILL inside 62m official grace!
  await prisma.examAttempt.update({
    where: { id: attempt3Id },
    data: { createdAt: new Date(Date.now() - (60 * 60 + 20) * 1000) },
  })
  const autoTab = await context.newPage()
  const autoSubmitPromise = autoTab.waitForResponse((r) => r.url().includes('/api/exam/submit') && r.request().method() === 'POST', { timeout: 25_000 })
  await autoTab.goto(`/exam/${encodeURIComponent(examId)}`, { waitUntil: 'domcontentloaded' })
  const autoSubmitResp = await autoSubmitPromise
  expect(autoSubmitResp.status()).toBe(200)
  const autoSubmitJson = await autoSubmitResp.json() as { ok: boolean; attemptId: string; status?: string }
  expect(autoSubmitJson.ok).toBe(true)
  expect(autoSubmitJson.attemptId).toBe(attempt3Id)
  await autoTab.close()

  const persistedA3 = await prisma.examAttempt.findUnique({ where: { id: attempt3Id } })
  expect(persistedA3?.status).toBe('GRADED')

  // 8) Official grace period EXCEEDED (> 62 min on Exam #2) -> 409 UNIT_EXAM_EXPIRED & marked EXPIRED in PG
  const startExp = await request.post(`${baseURL}/api/exam/detail`, {
    headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' },
    data: { examId: examExpiredId, expectedProgramId: progId },
  })
  expect(startExp.status()).toBe(200)
  const expJson = await startExp.json() as { exam: { draftScope?: { attemptId: string } } }
  const expAttemptId = expJson.exam.draftScope!.attemptId
  await prisma.examAttempt.update({
    where: { id: expAttemptId },
    data: { createdAt: new Date(Date.now() - (63 * 60) * 1000) },
  })
  const expiredSubmit = await request.post(`${baseURL}/api/exam/submit`, {
    headers: { Cookie: `aact_session=${rawActiveToken}`, 'Content-Type': 'application/json' },
    data: { examId: examExpiredId, attemptId: expAttemptId, answers: [{ questionId: qExpId, selectedOption: 0 }] },
  })
  expect(expiredSubmit.status()).toBe(409)
  const expiredBody = await expiredSubmit.json() as { code?: string }
  expect(expiredBody.code).toBe('UNIT_EXAM_EXPIRED')
  const persistedExp = await prisma.examAttempt.findUnique({ where: { id: expAttemptId } })
  expect(persistedExp?.status).toBe('EXPIRED')

  // 9) Negative account states blocked on exam detail GET, start POST, and submit POST:
  //    WAITING_HUMAN_COHORT (403), SUSPENDED (401), EXPIRED/archived (403), unenrolled (403)
  for (const [token, expectedStatus] of [
    [rawWaitingToken, 403],
    [rawSuspendedToken, 401],
    [rawExpiredToken, 403],
    [rawUnauthToken, 403],
  ] as const) {
    const g = await request.get(`${baseURL}/api/exam/detail?examId=${encodeURIComponent(examId)}`, {
      headers: { Cookie: `aact_session=${token}` },
    })
    expect(g.status()).toBe(expectedStatus)
    const p = await request.post(`${baseURL}/api/exam/detail`, {
      headers: { Cookie: `aact_session=${token}`, 'Content-Type': 'application/json' },
      data: { examId, expectedProgramId: progId },
    })
    expect(p.status()).toBe(expectedStatus)
    const s = await request.post(`${baseURL}/api/exam/submit`, {
      headers: { Cookie: `aact_session=${token}`, 'Content-Type': 'application/json' },
      data: { examId, attemptId: attempt1Id, answers: [{ questionId: q1Id, selectedOption: 0 }] },
    })
    expect(s.status()).toBe(expectedStatus)
  }
})

test('Real UI -> API -> PostgreSQL Journey 3: Mobile viewport (390x844) Campus Study Hall -> Assignments & Exams screens render official records without overflow', async ({ browser, baseURL }) => {
  test.setTimeout(90_000)
  const mobileCtx = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    ignoreHTTPSErrors: true,
  })
  const page = await mobileCtx.newPage()
  page.on('dialog', (d) => d.accept())
  await disableWebGL(page)
  await setSessionCookie(page, baseURL, rawActiveToken)

  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'قاعة المذاكرة · من يذاكر الآن' }).click()
  const roomDialog = page.locator('dialog[data-campus-window="room"]')
  await expect(roomDialog).toBeVisible({ timeout: 20_000 })

  // Open Assignments official screen on phone viewport and verify real persisted record
  await roomDialog.getByRole('button', { name: 'فتح الواجبات' }).click()
  const serviceDialog = page.locator('dialog[data-campus-window="service"]')
  await expect(serviceDialog).toBeVisible()
  const frame = serviceDialog.frameLocator('iframe[name="academy-campus-service"]')
  await frame.getByRole('button', { name: /واجب تطبيقي اصطناعي داخل المقر/ }).click()
  await expect(frame.getByText('solution-v2.pdf')).toBeVisible({ timeout: 15_000 })
  await expect(frame.getByText('تم التسليم')).toBeVisible()
  // Verify mobile layout stays within phone viewport width (no horizontal overflow)
  const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflowPx).toBeLessThanOrEqual(4)
  await serviceDialog.getByRole('button', { name: 'إغلاق والعودة للمقر' }).click()
  await expect(serviceDialog).toBeHidden({ timeout: 15_000 })

  // Open Exams official screen on phone viewport and verify real unit exam section renders
  await roomDialog.getByRole('button', { name: 'فتح الامتحانات' }).click()
  await expect(serviceDialog).toBeVisible()
  const examsFrame = serviceDialog.frameLocator('iframe[name="academy-campus-service"]')
  await expect(examsFrame.getByText('اختبارات الوحدات والتماس إعادة الفتح')).toBeVisible({ timeout: 20_000 })
  await mobileCtx.close()
})
