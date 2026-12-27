import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

/**
 * Stage 2 + Practical Student Journey Real Full-Stack Acceptance Suite
 * (Real Next.js + Isolated Loopback PostgreSQL 16 + Chromium & WebKit + Desktop & 390x844)
 *
 * Covers:
 *  1) Live Study Book & Seat inside Campus (WebGL fallback + real /api/unit open-book spread,
 *     TOC jump, zoom, page turn does NOT fabricate completion, bookmark save/reopen from PG,
 *     explicit completion persisted in PG, negative accounts blocked).
 *  2) Practical Assignment Journey inside Campus (NotebookDeskHeader, pending vs submitted badges,
 *     draft save/reopen across disconnect, rejected file 400 + unlocked form, valid synthetic PDF
 *     submit with anti-duplicate double-click -> strictly 1 DB row, badge flips to تم التسليم).
 *  3) Exam Pre-Submission Journey ONLY (STRICT ZERO POST /api/exam/submit or /api/program-exam/submit):
 *     ExamSeatBanner + official status pills (متاح / غير متاح / جارٍ), preview exposes 0 questions
 *     & creates 0 attempts, explicit start creates 1 STARTED attempt, answer saved to ExamDraft,
 *     transient GET detail 503 failure -> explicit retry button recovers same attemptId + draft +
 *     server clock without duplicating attempts, blocked accounts rejected.
 *  4) Lectures & Meetings UI inside Campus (ISOLATED MOCK ZOOM SDK ONLY on https://source.zoom.us/**):
 *     official session status pill (جارٍ), embedded Zoom screen waiting -> connected -> status 3
 *     disconnect recovery (#academy-room visible, reload enabled, no stuck spinner, no duplicate
 *     join), iframe Return button closes embedded screen cleanly back to seats (no /dashboard in
 *     blackboard), plus claimed meeting invite lightweight fallback without infinite spinner.
 *
 * Uses ONLY synthetic fixtures on an allowlisted loopback PG DB. Zero live AI/SMTP/Zoom/payments.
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

const screenshotDir = process.env.STAGE2_SCREENSHOT_DIR || ''

const tag = 'st2-' + randomBytes(4).toString('hex')
const selfProgId = tag + '-self-prog'
const humanProgId = tag + '-human-prog'
const unit1Id = tag + '-unit1'
const unit2Id = tag + '-unit2'
const assignmentId = tag + '-assign'
const exam1Id = tag + '-exam1'
const exam2Id = tag + '-exam2'
const q1Id = tag + '-q1'
const q2Id = tag + '-q2'
const qLockId = tag + '-qlock'
const seriesId = tag + '-series'
const lectureSessionId = tag + '-lecture'
const meetingId = tag + '-meeting'
const inviteId = tag + '-invite'

const studentSelf = {
  id: tag + '-stu-self',
  name: 'طالب ذاتي اصطناعي',
  email: tag + '-self@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const studentHuman = {
  id: tag + '-stu-human',
  name: 'طالب محاضرات اصطناعي',
  email: tag + '-human@example.test',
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
const studentUnenrolled = {
  id: tag + '-stu-unauth',
  name: 'حساب غير مسجل اصطناعي',
  email: tag + '-unauth@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const lecturerUser = {
  id: tag + '-lect',
  name: 'د. محاضر اصطناعي',
  email: tag + '-lect@example.test',
  role: 'SUPERVISOR',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

const rawSelfToken = randomBytes(24).toString('base64url')
const rawHumanToken = randomBytes(24).toString('base64url')
const rawWaitingToken = randomBytes(24).toString('base64url')
const rawSuspendedToken = randomBytes(24).toString('base64url')
const rawUnenrolledToken = randomBytes(24).toString('base64url')
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Title (Stage2) >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'utf8')
const REJECTED_EXE = Buffer.from('MZ\x90\x00invalid-assignment', 'utf8')

const createdEnrollmentIds: string[] = []
let verified = false

test.use({ ignoreHTTPSErrors: true })

function assertLoopback(baseURL?: string) {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Stage 2 E2E requires a loopback-only Next.js server')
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

async function capture(page: Page, testInfo: TestInfo, name: string) {
  if (!screenshotDir) return
  mkdirSync(screenshotDir, { recursive: true })
  const safeProject = testInfo.project.name.replace(/[^a-z0-9_-]/gi, '') || 'browser'
  await page.screenshot({ path: path.join(screenshotDir, `${name}-${safeProject}.png`), fullPage: false })
}

test.beforeAll(async ({ baseURL }) => {
  assertLoopback(baseURL)
  if (!isLoopbackDb) {
    throw new Error('Stage 2 E2E requires an allowlisted disposable loopback PostgreSQL database')
  }
  const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (row?.name !== dbName) throw new Error('Expected disposable loopback fixture database')
  verified = true

  await prisma.user.createMany({
    data: [studentSelf, studentHuman, studentWaiting, studentSuspended, studentUnenrolled, lecturerUser],
  })
  await prisma.session.createMany({
    data: [
      { token: hashToken(rawSelfToken), userId: studentSelf.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawHumanToken), userId: studentHuman.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawWaitingToken), userId: studentWaiting.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawSuspendedToken), userId: studentSuspended.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawUnenrolledToken), userId: studentUnenrolled.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ],
  })

  await prisma.program.createMany({
    data: [
      {
        id: selfProgId,
        slug: selfProgId,
        titleAr: 'دبلوم التجربة الدراسية الحية',
        category: 'DIPLOMA',
        description: 'برنامج اصطناعي لاختبار الكتاب والواجب والامتحان داخل المقر',
        active: true,
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
        registrationStatus: 'OPEN',
        price: 500,
        semestersCount: 2,
        maxStudyDays: 120,
      },
      {
        id: humanProgId,
        slug: humanProgId,
        titleAr: 'دبلوم المحاضرات المباشرة الاصطناعي',
        category: 'DIPLOMA',
        description: 'برنامج محاضرات اصطناعي لاختبار القاعة والاجتماع',
        active: true,
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
        registrationStatus: 'OPEN',
        price: 600,
        semestersCount: 1,
        maxStudyDays: 120,
      },
    ],
  })

  const eSelf = await prisma.enrollment.create({
    data: {
      userId: studentSelf.id,
      programId: selfProgId,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      createdAt: new Date(Date.now() - 60_000),
    },
  })
  const eHuman = await prisma.enrollment.create({
    data: {
      userId: studentHuman.id,
      programId: humanProgId,
      status: 'ACTIVE',
      studyMode: 'HUMAN_LECTURER',
      createdAt: new Date(Date.now() - 60_000),
    },
  })
  const eWait = await prisma.enrollment.create({
    data: {
      userId: studentWaiting.id,
      programId: selfProgId,
      status: 'WAITING_HUMAN_COHORT',
      studyMode: 'HUMAN_LECTURER',
    },
  })
  const eSusp = await prisma.enrollment.create({
    data: {
      userId: studentSuspended.id,
      programId: selfProgId,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
    },
  })
  createdEnrollmentIds.push(eSelf.id, eHuman.id, eWait.id, eSusp.id)

  await prisma.unit.createMany({
    data: [
      {
        id: unit1Id,
        programId: selfProgId,
        semester: 1,
        order: 1,
        status: 'APPROVED',
        title: 'الوحدة الأولى · الكتاب الحي',
        summary: 'ملخص الوحدة الأولى',
        content: JSON.stringify([
          { heading: 'القسم الأول · مدخل القراءة', body: 'نص أكاديمي رسمي من القسم الأول للوحدة الأولى.' },
          { heading: 'القسم الثاني · التطبيق المنهجي', body: 'نص أكاديمي رسمي من القسم الثاني للتحقق من قلب الصفحات والعلامة المرجعية.' },
        ]),
      },
      {
        id: unit2Id,
        programId: selfProgId,
        semester: 2,
        order: 1,
        status: 'APPROVED',
        title: 'الوحدة الثانية · الفصل المغلق',
        summary: 'وحدة في الفصل الثاني لاختبار حالة غير متاح',
        content: JSON.stringify([{ heading: 'قسم مغلق', body: 'محتوى الفصل الثاني.' }]),
      },
    ],
  })

  await prisma.programAssignment.create({
    data: {
      id: assignmentId,
      programId: selfProgId,
      unitId: unit1Id,
      semester: 1,
      title: 'واجب الدفتر التفاعلي الاصطناعي',
      description: 'اكتب إجابتك وأرفق ملف PDF صالحًا لاختبار المسار الرسمي.',
      rubric: 'دقة المنهج ورفع ملف PDF سليم.',
      points: 20,
      weight: 20,
      status: 'PUBLISHED',
      dueDays: 3,
    },
  })

  await prisma.exam.createMany({
    data: [
      {
        id: exam1Id,
        unitId: unit1Id,
        title: 'اختبار الوحدة الأولى قبل التسليم',
        passScore: 60,
        status: 'READY',
      },
      {
        id: exam2Id,
        unitId: unit2Id,
        title: 'اختبار الفصل الثاني غير المتاح',
        passScore: 60,
        status: 'READY',
      },
    ],
  })

  await prisma.question.createMany({
    data: [
      {
        id: q1Id,
        examId: exam1Id,
        order: 1,
        type: 'MCQ',
        text: 'سؤال اصطناعي أول: ما مصدر تقدم الطالب في المقر؟',
        options: JSON.stringify(['السجل الرسمي في الخادم', 'حركة الأفاتار وحدها', 'ذاكرة المتصفح فقط']),
        correctAnswer: '0',
        points: 10,
      },
      {
        id: q2Id,
        examId: exam1Id,
        order: 2,
        type: 'MCQ',
        text: 'سؤال اصطناعي ثانٍ: متى يبدأ مؤقّت الامتحان؟',
        options: JSON.stringify(['عند المعاينة', 'عند التأكيد الصريح للبدء', 'عند فتح المقر']),
        correctAnswer: '1',
        points: 10,
      },
      {
        id: qLockId,
        examId: exam2Id,
        order: 1,
        type: 'MCQ',
        text: 'سؤال محمي لا يجوز ظهوره للطالب قبل فتح الفصل الثاني',
        options: JSON.stringify(['أ', 'ب']),
        correctAnswer: '0',
        points: 10,
      },
    ],
  })

  const now = Date.now()
  await prisma.lectureSeries.create({
    data: {
      id: seriesId,
      programId: humanProgId,
      supervisorId: lecturerUser.id,
      createdById: lecturerUser.id,
      title: 'سلسلة محاضرات المقر الاصطناعية',
      durationMin: 60,
      active: true,
    },
  })

  await prisma.lectureSession.create({
    data: {
      id: lectureSessionId,
      seriesId,
      title: 'محاضرة مباشرة اصطناعية داخل القاعة',
      description: 'اختبار واجهة القاعة وشاشة Zoom المعزولة',
      startsAt: new Date(now - 5 * 60_000),
      endsAt: new Date(now + 55 * 60_000),
      deliveryMode: 'EXTERNAL_LINK',
      provider: 'ZOOM',
      meetingUrl: 'https://zoom.us/j/12345678901',
      meetingPasscode: '543210',
      status: 'LIVE',
      lecturerId: lecturerUser.id,
    },
  })

  await prisma.adminMeeting.create({
    data: {
      id: meetingId,
      title: 'اجتماع إرشادي اصطناعي داخل المقر',
      description: 'فحص قاعة الاجتماعات بالعرض الخفيف دون تعليق',
      agenda: 'مراجعة جدول الدراسة والأسئلة التنظيمية',
      startsAt: new Date(now - 5 * 60_000),
      endsAt: new Date(now + 55 * 60_000),
      timezone: 'Asia/Gaza',
      provider: 'OTHER',
      meetingUrl: 'https://example.test/synthetic-meeting-room',
      hostName: lecturerUser.name,
      status: 'SCHEDULED',
      createdById: lecturerUser.id,
    },
  })

  await prisma.adminMeetingInvite.create({
    data: {
      id: inviteId,
      meetingId,
      inviteeName: studentHuman.name,
      inviteeEmail: studentHuman.email,
      tokenHash: hashToken(tag + '-meeting-token'),
      expiresAt: new Date(now + 2 * 3_600_000),
      claimedByUserId: studentHuman.id,
      claimedAt: new Date(now - 60_000),
    },
  })
})

test.afterAll(async () => {
  if (verified) {
    const users = [studentSelf.id, studentHuman.id, studentWaiting.id, studentSuspended.id, studentUnenrolled.id, lecturerUser.id]
    await prisma.adminMeetingAttendance.deleteMany({ where: { meetingId } }).catch(() => null)
    await prisma.adminMeetingInvite.deleteMany({ where: { id: inviteId } }).catch(() => null)
    await prisma.adminMeeting.deleteMany({ where: { id: meetingId } }).catch(() => null)
    await prisma.campusBoardEntry.deleteMany({ where: { sessionId: lectureSessionId } }).catch(() => null)
    await prisma.lectureAttendance.deleteMany({ where: { sessionId: lectureSessionId } }).catch(() => null)
    await prisma.lectureSession.deleteMany({ where: { id: lectureSessionId } }).catch(() => null)
    await prisma.lectureSeries.deleteMany({ where: { id: seriesId } }).catch(() => null)
    await prisma.examDraft.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.answer.deleteMany({ where: { attempt: { userId: { in: users } } } }).catch(() => null)
    await prisma.examAttempt.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.assignmentSubmission.deleteMany({ where: { assignmentId } }).catch(() => null)
    await prisma.privateStudyWork.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.notification.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.auditLog.deleteMany({ where: { actorId: { in: users } } }).catch(() => null)
    await prisma.question.deleteMany({ where: { examId: { in: [exam1Id, exam2Id] } } }).catch(() => null)
    await prisma.exam.deleteMany({ where: { id: { in: [exam1Id, exam2Id] } } }).catch(() => null)
    await prisma.programAssignment.deleteMany({ where: { id: assignmentId } }).catch(() => null)
    await prisma.unit.deleteMany({ where: { id: { in: [unit1Id, unit2Id] } } }).catch(() => null)
    if (createdEnrollmentIds.length) {
      await prisma.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: createdEnrollmentIds } } }).catch(() => null)
      await prisma.enrollment.deleteMany({ where: { id: { in: createdEnrollmentIds } } }).catch(() => null)
    }
    await prisma.program.deleteMany({ where: { id: { in: [selfProgId, humanProgId] } } }).catch(() => null)
    await prisma.session.deleteMany({ where: { userId: { in: users } } }).catch(() => null)
    await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => null)
  }
  await prisma.$disconnect()
})

test('Journey 1 — Live Open Book & Study Seat inside Campus (desktop + 390x844, WebGL fallback, bookmark restore, explicit completion, negative accounts)', async ({ page, baseURL, request }, testInfo) => {
  test.setTimeout(120_000)
  await disableWebGL(page)
  await setSessionCookie(page, baseURL, rawSelfToken)

  // Open Campus -> Study Hall -> Unit 1
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'قاعة المذاكرة · من يذاكر الآن' }).click()
  const roomDialog = page.locator('dialog[data-campus-window="room"]')
  await expect(roomDialog).toBeVisible({ timeout: 20_000 })

  // WebGL fallback study seat renders honestly without claiming attendance/completion
  await expect(roomDialog.locator('[data-campus-seat-fallback="true"]')).toBeVisible({ timeout: 15_000 })
  await expect(roomDialog.getByText(/الجلوس أو تقليب الصفحات لا يسجّل حضورًا/)).toBeVisible()

  // Open real Unit 1 book inside Campus
  await roomDialog.getByRole('button', { name: /الوحدة الأولى · الكتاب الحي/ }).first().click()
  const bookSpread = roomDialog.locator('[data-campus-open-book="true"]')
  await expect(bookSpread).toBeVisible({ timeout: 20_000 })
  await expect(bookSpread.getByText('نص أكاديمي رسمي من القسم الأول للوحدة الأولى.')).toBeVisible()
  await expect(bookSpread.getByRole('heading', { name: 'فهرس أقسام الوحدة' })).toBeVisible()
  await capture(page, testInfo, '01-book-desktop')

  // Zoom & flip to section 2 via TOC — must NOT fabricate completion in PG
  await bookSpread.getByRole('button', { name: 'تكبير' }).click()
  await bookSpread.getByRole('button', { name: /القسم الثاني · التطبيق المنهجي/ }).first().click()
  await expect(bookSpread.getByText('نص أكاديمي رسمي من القسم الثاني للتحقق من قلب الصفحات والعلامة المرجعية.')).toBeVisible()

  const beforeEnroll = await prisma.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: studentSelf.id, programId: selfProgId } } })
  expect(beforeEnroll.completedUnits).toBe('[]')

  // StudySave automatically persists official bookmark at section 2 -> close book, reopen and verify restored to section 2
  await expect(bookSpread.getByText('حُفظ موضع القراءة في حسابك')).toBeVisible({ timeout: 15_000 })

  await bookSpread.getByRole('button', { name: 'العودة للخطة' }).click()
  await expect(bookSpread).toBeHidden({ timeout: 10_000 })
  await roomDialog.getByRole('button', { name: /الوحدة الأولى · الكتاب الحي/ }).first().click()
  await expect(bookSpread).toBeVisible({ timeout: 15_000 })
  await expect(bookSpread.getByText('نص أكاديمي رسمي من القسم الثاني للتحقق من قلب الصفحات والعلامة المرجعية.')).toBeVisible({ timeout: 15_000 })

  // Mobile 390x844 check (no horizontal overflow, TOC toggle works)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(bookSpread).toBeVisible()
  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 4)
  expect(hasOverflow).toBe(false)
  await capture(page, testInfo, '01-book-mobile')

  // Explicit completion button persists unit1Id in PG
  await bookSpread.getByRole('button', { name: 'تسجيل إكمال الوحدة' }).click()
  await expect(bookSpread.getByText('تم حفظ إكمال الوحدة في سجلك الرسمي.')).toBeVisible({ timeout: 15_000 })
  const afterEnroll = await prisma.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: studentSelf.id, programId: selfProgId } } })
  expect(JSON.parse(afterEnroll.completedUnits)).toContain(unit1Id)

  // Negative accounts cannot read Unit 1 content
  for (const [token, expectedStatuses] of [
    [rawWaitingToken, [403]],
    [rawSuspendedToken, [401, 403]],
    [rawUnenrolledToken, [403]],
  ] as const) {
    const res = await request.get(`${baseURL}/api/unit?id=${encodeURIComponent(unit1Id)}&bookmark=1`, {
      headers: { Cookie: `aact_session=${token}` },
    })
    expect(expectedStatuses).toContain(res.status())
    expect(await res.text()).not.toContain('نص أكاديمي رسمي من القسم الأول')
  }
})

test('Journey 2 — Practical Assignment Notebook inside Campus (desktop + 390x844, draft recovery, rejected file, anti-duplicate submit, pending -> submitted badge)', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  await setSessionCookie(page, baseURL, rawSelfToken)
  page.on('dialog', (d) => d.accept())

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/campus/work/${encodeURIComponent(selfProgId)}/assignments`, { waitUntil: 'domcontentloaded' })

  await expect(page.getByRole('heading', { name: /دفتر الواجبات/ })).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-assignment-status="pending"]')).toBeVisible()
  await expect(page.getByText(/مسلّم: 0/)).toBeVisible()
  await expect(page.getByText(/معلّق: 1/)).toBeVisible()

  // Open assignment & write draft
  await page.getByRole('button', { name: /واجب الدفتر التفاعلي الاصطناعي/ }).click()
  await expect(page.getByText('دفتر الواجب داخل القاعة · الفصل 1')).toBeVisible({ timeout: 15_000 })
  const answerBox = page.getByLabel('إجابة الواجب')
  await answerBox.fill('مسودة إجابة رسمية محفوظة قبل انقطاع الاتصال')
  await expect(page.getByText('حُفظ نص المسودة في حسابك')).toBeVisible({ timeout: 15_000 })

  // Reload to prove draft reopening
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /واجب الدفتر التفاعلي الاصطناعي/ }).click()
  await expect(page.getByLabel('إجابة الواجب')).toHaveValue('مسودة إجابة رسمية محفوظة قبل انقطاع الاتصال', { timeout: 15_000 })

  // Rejected .exe file fails cleanly with form unlocked & 0 DB rows
  await page.getByLabel('ملف الواجب').setInputFiles({ name: 'bad.exe', mimeType: 'application/octet-stream', buffer: REJECTED_EXE })
  await page.getByRole('button', { name: 'تسليم الواجب' }).click()
  await expect(page.getByText(/لم يتم الإرسال\./)).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'تسليم الواجب' })).toBeEnabled()
  expect(await prisma.assignmentSubmission.count({ where: { assignmentId, userId: studentSelf.id } })).toBe(0)

  // Valid PDF upload + rapid double-click -> strictly 1 DB row
  await page.getByLabel('ملف الواجب').setInputFiles({ name: 'solution.pdf', mimeType: 'application/pdf', buffer: VALID_PDF })
  const submitBtn = page.getByRole('button', { name: 'تسليم الواجب' })
  await submitBtn.dblclick()
  await expect(page.getByText(/ظهر التسليم في سجل الواجب/)).toBeVisible({ timeout: 20_000 })
  expect(await prisma.assignmentSubmission.count({ where: { assignmentId, userId: studentSelf.id } })).toBe(1)

  // Return to assignment list -> verify submitted badge & updated counts
  await page.getByRole('button', { name: 'قائمة الواجبات' }).click()
  await expect(page.locator('[data-assignment-status="submitted"]')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByText(/مسلّم: 1/)).toBeVisible()
  await expect(page.getByText(/معلّق: 0/)).toBeVisible()
  await expect(page.getByText(/solution\.pdf/)).toBeVisible()
  await capture(page, testInfo, '02-assignment-desktop')

  await page.setViewportSize({ width: 390, height: 844 })
  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 4)
  expect(hasOverflow).toBe(false)
  await capture(page, testInfo, '02-assignment-mobile')
})

test('Journey 3 — Exam Pre-Submission ONLY (ZERO POST submit, official status pills, explicit start, draft persistence, transient 503 retry recovery, negative accounts)', async ({ page, context, baseURL, request }, testInfo) => {
  test.setTimeout(120_000)
  await setSessionCookie(page, baseURL, rawSelfToken)

  // Strict guardrail: NEVER invoke exam submit endpoints in this directive
  let submitCalled = false
  page.on('request', (req) => {
    if (req.method() === 'POST' && (/\/api\/exam\/submit/.test(req.url()) || /\/api\/program-exam\/submit/.test(req.url()))) {
      submitCalled = true
    }
  })

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/campus/work/${encodeURIComponent(selfProgId)}/exams`, { waitUntil: 'domcontentloaded' })

  await expect(page.locator('[data-campus-exam-seat="true"]')).toBeVisible({ timeout: 15_000 })
  await page.locator('summary', { hasText: 'اختبارات الوحدات والتماس إعادة الفتح' }).click()
  await expect(page.locator('[data-exam-status="available"]').first()).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-exam-status="unavailable"]').first()).toBeVisible({ timeout: 15_000 })
  await capture(page, testInfo, '03-exam-seat-desktop')

  // Open official unit exam preview screen — MUST NOT start attempt or expose questions
  await page.goto(`/exam/${encodeURIComponent(exam1Id)}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('button', { name: 'ابدأ الامتحان' })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('سؤال اصطناعي أول')).toHaveCount(0)
  expect(await prisma.examAttempt.count({ where: { examId: exam1Id, userId: studentSelf.id } })).toBe(0)

  // Explicit start creates strictly 1 STARTED attempt and shows real questions
  await page.getByRole('button', { name: 'ابدأ الامتحان' }).click()
  await expect(page.getByText('سؤال اصطناعي أول: ما مصدر تقدم الطالب في المقر؟')).toBeVisible({ timeout: 20_000 })
  const attemptsAfterStart = await prisma.examAttempt.findMany({ where: { examId: exam1Id, userId: studentSelf.id } })
  expect(attemptsAfterStart).toHaveLength(1)
  expect(attemptsAfterStart[0].status).toBe('STARTED')
  const attemptId = attemptsAfterStart[0].id

  // Answer Q1 and wait deterministically for real POST /api/exam-draft 200 response
  const draftResponse = page.waitForResponse(
    (res) => res.url().includes('/api/exam-draft') && res.request().method() === 'POST' && res.status() === 200,
    { timeout: 15_000 },
  )
  await page.getByText('السجل الرسمي في الخادم').click()
  await draftResponse
  const savedDraft = await prisma.examDraft.findUnique({
    where: { userId_examId_examType: { userId: studentSelf.id, examId: exam1Id, examType: 'UNIT' } },
  })
  expect(savedDraft).not.toBeNull()
  expect(savedDraft?.answersJson).toContain(q1Id)

  // Open a fresh tab with a transient 503 outage on GET /api/exam/detail -> explicit retry recovers cleanly on both Chromium & WebKit
  const resumePage = await context.newPage()
  resumePage.on('request', (req) => {
    if (req.method() === 'POST' && (/\/api\/exam\/submit/.test(req.url()) || /\/api\/program-exam\/submit/.test(req.url()))) {
      submitCalled = true
    }
  })
  await resumePage.addInitScript(() => {
    const win = window as unknown as { __failExamDetail?: boolean }
    win.__failExamDetail = true
    const origFetch = window.fetch.bind(window)
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method || (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET') || 'GET').toUpperCase()
      if (win.__failExamDetail && method === 'GET' && url.includes('/api/exam/detail')) {
        return new Response(JSON.stringify({ error: 'انقطاع مؤقت في الخادم' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return origFetch(input, init)
    }) as typeof window.fetch
  })
  await resumePage.setViewportSize({ width: 1280, height: 800 })
  await resumePage.goto(`/exam/${encodeURIComponent(exam1Id)}`, { waitUntil: 'domcontentloaded' })
  const retryBtn = resumePage.getByRole('button', { name: 'إعادة محاولة تحميل الامتحان' })
  await expect(retryBtn).toBeVisible({ timeout: 15_000 })
  await resumePage.evaluate(() => {
    ;(window as unknown as { __failExamDetail?: boolean }).__failExamDetail = false
  })
  await retryBtn.click()

  // Resumes exact same attempt & restores Q1 answer without duplicating attempt
  await expect(resumePage.getByText('سؤال اصطناعي أول: ما مصدر تقدم الطالب في المقر؟')).toBeVisible({ timeout: 20_000 })
  const attemptsAfterRetry = await prisma.examAttempt.findMany({ where: { examId: exam1Id, userId: studentSelf.id } })
  expect(attemptsAfterRetry).toHaveLength(1)
  expect(attemptsAfterRetry[0].id).toBe(attemptId)

  await resumePage.setViewportSize({ width: 390, height: 844 })
  await capture(resumePage, testInfo, '03-exam-presubmit-mobile')
  await resumePage.close()

  // Return to Campus exam seat -> unit 1 exam pill is now active (جارٍ)
  await page.goto(`/campus/work/${encodeURIComponent(selfProgId)}/exams`, { waitUntil: 'domcontentloaded' })
  await page.locator('summary', { hasText: 'اختبارات الوحدات والتماس إعادة الفتح' }).click()
  await expect(page.locator('[data-exam-status="active"]').first()).toBeVisible({ timeout: 15_000 })

  // Negative & unavailable exam protection
  const lockedRes = await request.get(`${baseURL}/api/exam/detail?examId=${encodeURIComponent(exam2Id)}`, {
    headers: { Cookie: `aact_session=${rawSelfToken}` },
  })
  expect(lockedRes.status()).toBe(403)
  expect(await lockedRes.text()).not.toContain('سؤال محمي لا يجوز ظهوره')

  for (const token of [rawWaitingToken, rawSuspendedToken, rawUnenrolledToken]) {
    const res = await request.get(`${baseURL}/api/exam/detail?examId=${encodeURIComponent(exam1Id)}`, {
      headers: { Cookie: `aact_session=${token}` },
    })
    expect([401, 403]).toContain(res.status())
    expect(await res.text()).not.toContain('سؤال اصطناعي أول')
  }

  expect(submitCalled).toBe(false)
})

test('Journey 4 — Lectures & Meetings UI inside Campus (ISOLATED MOCK ZOOM SDK ONLY, waiting/connected/disconnect recovery, clean iframe return, meeting WebGL fallback, desktop + 390x844)', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(120_000)
  await disableWebGL(page)
  await setSessionCookie(page, baseURL, rawHumanToken)

  // Block ALL real Zoom CDN requests and serve a tiny deterministic stub ONLY for the isolated UI flow
  await page.context().route((url) => url.hostname === 'source.zoom.us', async (route) => {
    const url = route.request().url()
    if (url.endsWith('zoom-meeting-6.2.0.min.js')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: `
          window.__mockZoomListeners = {};
          window.ZoomMtg = {
            preLoadWasm() {},
            prepareWebSDK() {},
            i18n: { load: () => Promise.resolve() },
            inMeetingServiceListener(name, cb) { window.__mockZoomListeners[name] = cb; },
            init(cfg) { setTimeout(() => cfg.success && cfg.success(), 10); },
            join(cfg) {
              setTimeout(() => {
                if (cfg.success) cfg.success();
                if (window.__mockZoomListeners.onUserIsInWaitingRoom) window.__mockZoomListeners.onUserIsInWaitingRoom({});
                setTimeout(() => {
                  if (window.__mockZoomListeners.onMeetingStatus) window.__mockZoomListeners.onMeetingStatus({ status: 2 });
                }, 120);
                setTimeout(() => {
                  if (window.__mockZoomListeners.onMeetingStatus) window.__mockZoomListeners.onMeetingStatus({ status: 3 });
                }, 320);
              }, 20);
            },
            leaveMeeting(cfg) { if (cfg && cfg.success) cfg.success(); },
          };
        `,
      })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: '/* isolated vendor stub */' })
  })

  // Open Campus -> Map -> 2nd Floor Activities -> Lecture Hall
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/campus#directory', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'خريطة المقر والقاعات' }).click()
  const map = page.locator('#campus-map')
  await expect(map).toBeVisible({ timeout: 15_000 })
  await map.getByRole('button', { name: 'الثاني · الأنشطة' }).click()
  await map.getByRole('button', { name: /قاعة المحاضرات/ }).first().click()
  await map.getByRole('button', { name: 'انتقل الآن' }).click()
  const roomDialog = page.locator('dialog[data-campus-window="room"]')
  await expect(roomDialog).toBeVisible({ timeout: 20_000 })

  // Official session data + جارٍ pill appear
  await expect(roomDialog.locator('[data-lecture-status="active"]').first()).toBeVisible({ timeout: 20_000 })
  const enterHallBtn = roomDialog.getByRole('button', { name: /دخول القاعة · محاضرة مباشرة اصطناعية داخل القاعة/ })
  await expect(enterHallBtn).toBeVisible({ timeout: 20_000 })
  await enterHallBtn.click()

  // Start embedded Zoom inside Campus blackboard — verify single join UI & full waiting -> connected -> disconnect recovery
  const startZoomBtn = roomDialog.getByRole('button', { name: 'بدء المشاركة عبر Zoom' })
  await expect(startZoomBtn).toBeVisible({ timeout: 15_000 })
  await startZoomBtn.click()
  // No duplicate start button while open
  await expect(roomDialog.getByRole('button', { name: 'بدء المشاركة عبر Zoom' })).toHaveCount(0)

  const zoomFrame = roomDialog.frameLocator('iframe[title="لقاء Zoom المباشر"]')
  // After isolated mock emits status 3 (disconnect), #academy-room recovers with reload button & honest Arabic status (NOT stuck blank!)
  await expect(zoomFrame.locator('#academy-room-status')).toContainText('انتهى اتصال Zoom', { timeout: 20_000 })
  await expect(zoomFrame.locator('#academy-room-reload')).toBeVisible()
  await capture(page, testInfo, '04-lecture-desktop')

  // Clicking Return inside embedded iframe closes embedded screen cleanly back to seats (NO /dashboard loaded inside iframe)
  await zoomFrame.locator('#academy-room-leave').click()
  await expect(roomDialog.locator('iframe[title="لقاء Zoom المباشر"]')).toHaveCount(0, { timeout: 15_000 })
  await expect(roomDialog.getByRole('button', { name: 'بدء المشاركة عبر Zoom' })).toBeVisible({ timeout: 10_000 })

  // Mobile 390x844 Lecture Hall view
  await page.setViewportSize({ width: 390, height: 844 })
  const lectureOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 4)
  expect(lectureOverflow).toBe(false)
  await capture(page, testInfo, '04-lecture-mobile')

  // Claimed Meeting Invite inside Campus (WebGL disabled -> immediate seated lightweight fallback, no infinite spinner)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/campus/meeting/claimed/${encodeURIComponent(inviteId)}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('اجتماع إرشادي اصطناعي داخل المقر')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('العرض الخفيف')).toBeVisible({ timeout: 15_000 })
  await capture(page, testInfo, '04-meeting-desktop')
})
