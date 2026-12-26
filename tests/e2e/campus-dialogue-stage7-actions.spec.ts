import { expect, test } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

const dbUrl = process.env.FLEXIBLE_LEARNING_TEST_DB || process.env.DATABASE_URL || ''
const allowedFixtureDatabase = process.env.BROWSER_JOURNEY_LOCAL === '1' ? ['academy_audit_browser', 'flexible_ci'] : ['flexible_ci']
const parsedDbUrl = (() => { try { return new URL(dbUrl) } catch { return null } })()
const dbName = parsedDbUrl?.pathname.slice(1) || ''
const isLoopbackDb = parsedDbUrl?.protocol === 'postgresql:' && parsedDbUrl.hostname === '127.0.0.1' &&
  parsedDbUrl.port === '5432' && !parsedDbUrl.search && !parsedDbUrl.hash && allowedFixtureDatabase.includes(dbName)
const prisma = new PrismaClient({
  datasources: { db: { url: isLoopbackDb ? dbUrl : 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})

const tag = 'stage7-e2e-' + randomBytes(5).toString('hex')
const progA = tag + '-waiting-a'
const progB = tag + '-active-b'
const unit1 = tag + '-u1'
const unit2 = tag + '-u2'
const unit3 = tag + '-u3'
const exam1 = tag + '-e1'
const exam2 = tag + '-e2'

const student1 = {
  id: tag + '-s1',
  name: 'طالب اختبار المرحلة السابعة',
  email: tag + '-s1@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const student2 = {
  id: tag + '-s2',
  name: 'طالب آخر للمقارنة',
  email: tag + '-s2@example.test',
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

const rawToken1 = randomBytes(24).toString('base64url')
const rawToken2 = randomBytes(24).toString('base64url')
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

let gradedAttemptId = ''
let otherAdmissionId = ''
const otherInvoiceNo = tag + '-INV-OTHER'
let s1EnrollmentBId = ''
let s1EnrollmentAId = ''
let verified = false

test.use({ ignoreHTTPSErrors: true }) // Only loopback fixtures pass beforeAll below.

function assertLoopback(baseURL: string | undefined) {
  if (!baseURL || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(baseURL)) {
    throw new Error('Stage 7 browser E2E requires a loopback-only preview server')
  }
}

test.beforeAll(async ({ baseURL }) => {
  assertLoopback(baseURL)
  if (!isLoopbackDb) {
    throw new Error('Stage 7 browser E2E requires an allowlisted loopback fixture database')
  }
  const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (row?.name !== dbName) throw new Error('Expected the selected disposable fixture database')
  verified = true

  await prisma.user.createMany({ data: [student1, student2] })
  await prisma.session.createMany({
    data: [
      { token: hashToken(rawToken1), userId: student1.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(rawToken2), userId: student2.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ],
  })

  await prisma.program.createMany({
    data: [
      {
        id: progA,
        slug: progA,
        titleAr: 'برنامج منتظر أ',
        category: 'DIPLOMA',
        description: 'Synthetic waiting programme A',
        active: true,
        registrationStatus: 'OPEN',
        price: 500,
        semestersCount: 1,
        maxStudyDays: 90,
      },
      {
        id: progB,
        slug: progB,
        titleAr: 'برنامج نشط ب',
        category: 'DIPLOMA',
        description: 'Synthetic active programme B',
        active: true,
        registrationStatus: 'OPEN',
        price: 600,
        semestersCount: 1,
        maxStudyDays: 90,
      },
    ],
  })

  const enrA = await prisma.enrollment.create({
    data: {
      userId: student1.id,
      programId: progA,
      status: 'WAITING_HUMAN_COHORT',
      studyMode: 'HUMAN_LECTURER',
    },
  })
  s1EnrollmentAId = enrA.id

  const adm1 = await prisma.admissionApplication.create({
    data: {
      userId: student1.id,
      reference: tag + '-ADM-B',
      fullName: student1.name,
      email: student1.email,
      phone: '0590001111',
      country: 'PS',
      education: 'BACHELOR',
      program: 'برنامج نشط ب',
      programId: progB,
      studyModeChoice: 'AI_SELF_STUDY',
      status: 'APPROVED',
    },
  })

  const enrB = await prisma.enrollment.create({
    data: {
      userId: student1.id,
      programId: progB,
      admissionId: adm1.id,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      createdAt: new Date(Date.now() - 45 * 86_400_000),
    },
  })
  s1EnrollmentBId = enrB.id

  await prisma.enrollmentSemesterState.create({
    data: {
      enrollmentId: enrB.id,
      semester: 1,
      status: 'OPEN',
      openedAt: new Date(Date.now() - 45 * 86_400_000),
      submissionDeadline: new Date(Date.now() + 45 * 86_400_000),
    },
  })

  await prisma.unit.createMany({
    data: [
      { id: unit1, programId: progB, order: 1, semester: 1, status: 'APPROVED', title: 'الوحدة الأولى منتهية النافذة', content: '[]' },
      { id: unit2, programId: progB, order: 2, semester: 1, status: 'APPROVED', title: 'الوحدة الثانية مصححة', content: '[]' },
      { id: unit3, programId: progB, order: 3, semester: 1, status: 'APPROVED', title: 'الوحدة الثالثة مفتوحة', content: '[]' },
    ],
  })

  await prisma.exam.createMany({
    data: [
      { id: exam1, unitId: unit1, title: 'امتحان الوحدة الأولى', status: 'READY', passScore: 60 },
      { id: exam2, unitId: unit2, title: 'امتحان الوحدة الثانية', status: 'READY', passScore: 60 },
    ],
  })

  await prisma.question.create({
    data: {
      examId: exam1,
      order: 1,
      type: 'MCQ',
      text: 'سؤال تجريبي لاختبار إعادة فتح نافذة الامتحان',
      options: JSON.stringify(['أ', 'ب', 'ج', 'د']),
      correctAnswer: '0',
      points: 10,
    },
  })

  const graded = await prisma.examAttempt.create({
    data: {
      userId: student1.id,
      examId: exam2,
      status: 'GRADED',
      score: 72,
      appealStatus: 'NONE',
      submittedAt: new Date(Date.now() - 5 * 86_400_000),
    },
  })
  gradedAttemptId = graded.id

  const adm2 = await prisma.admissionApplication.create({
    data: {
      userId: student2.id,
      reference: tag + '-ADM-OTHER',
      fullName: student2.name,
      email: student2.email,
      phone: '0590009999',
      country: 'PS',
      education: 'BACHELOR',
      program: 'برنامج نشط ب',
      programId: progB,
      studyModeChoice: 'AI_SELF_STUDY',
      status: 'AWAITING_TUITION',
    },
  })
  otherAdmissionId = adm2.id

  await prisma.payment.create({
    data: {
      userId: student2.id,
      admissionId: adm2.id,
      invoiceNo: otherInvoiceNo,
      purpose: 'TUITION',
      description: 'Other account invoice',
      amount: 600,
      amountCents: 60000,
      currency: 'USD',
      status: 'UNPAID',
    },
  })
})

test.afterAll(async () => {
  if (verified) {
    const users = [student1.id, student2.id]
    await prisma.reopenAppeal.deleteMany({ where: { userId: { in: users } } })
    await prisma.examAttempt.deleteMany({ where: { userId: { in: users } } })
    await prisma.auditLog.deleteMany({ where: { actorId: { in: users } } }).catch(() => null)
    await prisma.notificationOutbox.deleteMany({ where: { idempotencyKey: { contains: tag } } }).catch(() => null)
    await prisma.notification.deleteMany({ where: { userId: { in: users } } })
    await prisma.payment.deleteMany({ where: { userId: { in: users } } })
    await prisma.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: [s1EnrollmentAId, s1EnrollmentBId].filter(Boolean) } } })
    await prisma.enrollment.deleteMany({ where: { userId: { in: users } } })
    await prisma.admissionApplication.deleteMany({ where: { userId: { in: users } } })
    await prisma.exam.deleteMany({ where: { id: { in: [exam1, exam2] } } })
    await prisma.unit.deleteMany({ where: { id: { in: [unit1, unit2, unit3] } } })
    await prisma.program.deleteMany({ where: { id: { in: [progA, progB] } } })
    await prisma.session.deleteMany({ where: { userId: { in: users } } })
    await prisma.user.deleteMany({ where: { id: { in: users } } })
  }
  await prisma.$disconnect()
})

async function setSessionCookie(page: import('@playwright/test').Page, baseURL: string | undefined, token: string) {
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
    },
  ])
}

test('real browser flow: open_appeals button -> scoped iframe -> cancel (0 DB writes) -> submit persists grade appeal', async ({ page, baseURL }) => {
  await setSessionCookie(page, baseURL, rawToken1)
  await page.route('**/api/campus/talk', route =>
    route.fulfill({
      json: {
        desk: 'exams-appeals',
        intent: 'exams',
        source: 'records',
        outcome: 'confirmation_required',
        answer: 'لإكمال طلبك، افتح «فتح اعتراضات الدرجات داخل المقر». هذا يفتح الخدمة الرسمية داخل المقر فقط؛ لن يُنفَّذ أي إرسال أو تعديل إلا بعد تأكيدك الصريح داخلها.',
        actions: [{ href: `/dashboard/program/${progB}?section=appeals`, label: 'فتح اعتراضات الدرجات داخل المقر' }],
      },
    }),
  )

  await page.goto('/campus#desk=exams-appeals', { waitUntil: 'domcontentloaded' })
  const input = page.getByLabel('سؤال للدليل')
  await input.fill('افتحلي اعتراضات الدرجات')
  await input.press('Enter')

  const openBtn = page.getByRole('link', { name: 'فتح اعتراضات الدرجات داخل المقر' })
  await expect(openBtn).toBeVisible()
  await expect(openBtn).toHaveAttribute('href', `/dashboard/program/${progB}?section=appeals&campusProgramScope=1`)
  await openBtn.click()

  const dialog = page.locator('dialog[data-campus-window="service"]')
  await expect(dialog).toBeVisible()
  const iframe = dialog.locator('iframe')
  await expect(iframe).toHaveAttribute('src', `/dashboard/program/${progB}?section=appeals&campusProgramScope=1`)

  const frame = page.frameLocator('dialog[data-campus-window="service"] iframe')
  await frame.getByRole('button', { name: 'نتائج الامتحانات والاعتراضات' }).click()
  await frame.getByRole('button', { name: 'التماس مراجعة درجة الوحدة' }).click()
  await frame.getByLabel('سبب الاعتراض على الدرجة').fill('سبب مؤقت للتجربة قبل الإلغاء')
  await frame.getByRole('button', { name: 'إلغاء' }).click()

  // Cancel must persist zero changes in PostgreSQL
  expect((await prisma.examAttempt.findUnique({ where: { id: gradedAttemptId } }))?.appealStatus).toBe('NONE')

  // Explicit submit inside the real component persists PENDING in PostgreSQL
  await frame.getByRole('button', { name: 'التماس مراجعة درجة الوحدة' }).click()
  await frame.getByLabel('سبب الاعتراض على الدرجة').fill('أرجو مراجعة درجة الوحدة الثانية في البرنامج النشط.')
  await frame.getByRole('button', { name: 'إرسال طلب المراجعة' }).click()

  await expect(frame.getByText('طلب المراجعة قيد الدراسة')).toBeVisible()
  expect((await prisma.examAttempt.findUnique({ where: { id: gradedAttemptId } }))?.appealStatus).toBe('PENDING')
})

test('real browser flow: open_reopen_exam_appeal button -> CampusExam iframe -> cancel (0 DB writes) -> submit persists ReopenAppeal', async ({ page, baseURL }) => {
  await setSessionCookie(page, baseURL, rawToken1)
  await page.route('**/api/campus/talk', route =>
    route.fulfill({
      json: {
        desk: 'exams-appeals',
        intent: 'exams',
        source: 'records',
        outcome: 'confirmation_required',
        answer: 'لإكمال طلبك، افتح «فتح التماس إعادة فتح الامتحان داخل المقر». هذا يفتح الخدمة الرسمية داخل المقر فقط.',
        actions: [{ href: `/dashboard/program/${progB}?section=exams`, label: 'فتح التماس إعادة فتح الامتحان داخل المقر' }],
      },
    }),
  )

  await page.goto('/campus#desk=exams-appeals', { waitUntil: 'domcontentloaded' })
  const input = page.getByLabel('سؤال للدليل')
  await input.fill('افتحلي التماس إعادة فتح الامتحان')
  await input.press('Enter')

  const openBtn = page.getByRole('link', { name: 'فتح التماس إعادة فتح الامتحان داخل المقر' })
  await expect(openBtn).toBeVisible()
  await openBtn.click()

  const dialog = page.locator('dialog[data-campus-window="service"]')
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('iframe')).toHaveAttribute('src', `/campus/work/${progB}/exams`)

  const frame = page.frameLocator('dialog[data-campus-window="service"] iframe')
  await frame.getByText('اختبارات الوحدات والتماس إعادة الفتح').click()
  await frame.getByRole('button', { name: 'التماس إعادة فتح الامتحان' }).click()
  await frame.locator('textarea').fill('عذر قبل الإلغاء')
  await frame.getByRole('button', { name: 'إلغاء' }).click()

  expect(await prisma.reopenAppeal.count({ where: { userId: student1.id, unitId: unit1 } })).toBe(0)

  await frame.getByRole('button', { name: 'التماس إعادة فتح الامتحان' }).click()
  await frame.locator('textarea').fill('ظرف طارئ منعني من أداء امتحان الوحدة الأولى قبل انتهاء النافذة.')
  await frame.getByRole('button', { name: 'تقديم الالتماس' }).click()

  await expect(frame.getByText(/التماس إعادة فتحك قيد البتّ/)).toBeVisible()
  expect(await prisma.reopenAppeal.count({ where: { userId: student1.id, unitId: unit1, status: 'PENDING' } })).toBe(1)
})

test('strict scope lock: waiting programme A never falls back to active B; foreign plan/invoice refused; switched account rejected', async ({ page, baseURL }) => {
  await setSessionCookie(page, baseURL, rawToken1)

  // Waiting programme A under campusProgramScope=1 must NOT display active programme B
  await page.goto(`/dashboard/program/${progA}?section=appeals&campusProgramScope=1`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[role="alert"]')).toBeVisible()
  await expect(page.getByText('برنامج نشط ب')).toHaveCount(0)
  await expect(page.locator('[data-grade-appeals]')).toHaveCount(0)

  // Foreign ?plan= must NOT substitute another plan
  await page.goto(`/dashboard?tab=payments&plan=${otherAdmissionId}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('تعذّر فتح خطة هذا الطلب من حسابك')).toBeVisible()

  // Foreign ?invoice= on counter must render missing-invoice alert
  await page.goto(`/campus/counter/payments?invoice=${otherInvoiceNo}`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('الفاتورة المحددة غير متاحة ضمن حسابك الحالي')).toBeVisible()

  // Switch account to Student 2: accessing Student 1's programme/work/APIs must be denied with 0 DB changes
  await setSessionCookie(page, baseURL, rawToken2)
  await page.goto(`/dashboard/program/${progB}?section=appeals&campusProgramScope=1`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[role="alert"]')).toBeVisible()
  await expect(page.locator('[data-grade-appeals]')).toHaveCount(0)

  await page.goto(`/campus/work/${progB}/exams`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('لا يظهر تسجيل متاح للدراسة في هذا البرنامج')).toBeVisible()

  const apiGradeRes = await page.request.post('/api/unit-exam/appeal', {
    data: { attemptId: gradedAttemptId, reason: 'Unauthorized cross-account attempt' },
  })
  expect(apiGradeRes.status()).toBe(404)

  const apiReopenRes = await page.request.post('/api/reopen-appeals', {
    data: { unitId: unit1, programId: progB, semester: 1, reason: 'Unauthorized cross-account reopen' },
  })
  expect([403, 404]).toContain(apiReopenRes.status())
})

test('Stage 8 browser proof: lost network response after ReopenAppeal save reconciles official PG state with zero duplicates', async ({ page, baseURL }) => {
  await prisma.reopenAppeal.deleteMany({ where: { userId: student1.id, unitId: unit1 } })
  await setSessionCookie(page, baseURL, rawToken1)

  let droppedOnce = false
  await page.route('**/api/reopen-appeals', async route => {
    if (route.request().method() === 'POST' && !droppedOnce) {
      droppedOnce = true
      const serverResponse = await route.fetch()
      expect(serverResponse.ok()).toBe(true)
      await route.abort('connectionreset')
      return
    }
    await route.continue()
  })

  await page.goto(`/campus/work/${progB}/exams`, { waitUntil: 'domcontentloaded' })
  await page.getByText('اختبارات الوحدات والتماس إعادة الفتح').click()
  await page.getByRole('button', { name: 'التماس إعادة فتح الامتحان' }).click()
  await page.locator('textarea').fill('انقطع الاتصال بعد الحفظ الرسمي وأريد التأكد من عدم التكرار.')
  await page.getByRole('button', { name: 'تقديم الالتماس' }).click()

  await expect(page.getByText(/التماس إعادة فتحك قيد البتّ/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'تقديم الالتماس' })).toHaveCount(0)
  expect(await prisma.reopenAppeal.count({ where: { userId: student1.id, unitId: unit1, status: 'PENDING' } })).toBe(1)
})

test('Stage 8 browser proof: suggested question shortcut and manual typing both enter the exact same /api/campus/talk path', async ({ page, baseURL }) => {
  await setSessionCookie(page, baseURL, rawToken1)
  const seenTalkBodies: Array<{ desk?: string; question?: string; conversationId?: string }> = []
  await page.route('**/api/campus/talk', async route => {
    const body = route.request().postDataJSON() as { desk?: string; question?: string; conversationId?: string }
    seenTalkBodies.push(body)
    await route.fulfill({
      json: {
        desk: body.desk ?? 'reception',
        intent: 'unknown',
        source: 'ai',
        outcome: 'answer',
        answer: 'رد تجريبي موحد لمسار الذكاء: ' + (body.question ?? ''),
        actions: [],
      },
    })
  })

  await page.goto('/campus#desk=reception', { waitUntil: 'domcontentloaded' })
  const manualInput = page.getByLabel('سؤال للدليل')
  await expect(manualInput).toBeVisible()

  // 1. Click a suggested ready-question shortcut button (in options/shortcuts or visible suggestions)
  const optionsTab = page.getByRole('tab', { name: /خيارات|أسئلة|الخدمات/ }).first()
  if (await optionsTab.isVisible().catch(() => false)) {
    await optionsTab.click()
  }
  const shortcutBtn = page.locator('button').filter({ hasText: /؟$/ }).first()
  await expect(shortcutBtn).toBeVisible()
  const shortcutText = (await shortcutBtn.textContent())?.trim() ?? ''
  await shortcutBtn.click()
  await expect(page.getByText('رد تجريبي موحد لمسار الذكاء: ' + shortcutText)).toBeVisible()

  // 2. Type a brand-new manual question in the same desk
  const customQuestion = 'شو وضع خطتي هالفصل بدون ما أفتح قوائم قديمة؟'
  await manualInput.fill(customQuestion)
  await manualInput.press('Enter')
  await expect(page.getByText('رد تجريبي موحد لمسار الذكاء: ' + customQuestion)).toBeVisible()

  expect(seenTalkBodies.length).toBe(2)
  expect(seenTalkBodies[0]?.desk).toBe('reception')
  expect(seenTalkBodies[1]?.desk).toBe('reception')
  expect(seenTalkBodies[0]?.question).toBe(shortcutText)
  expect(seenTalkBodies[1]?.question).toBe(customQuestion)
  expect(typeof seenTalkBodies[0]?.conversationId).toBe('string')
  expect(seenTalkBodies[1]?.conversationId).toBe(seenTalkBodies[0]?.conversationId)
})

