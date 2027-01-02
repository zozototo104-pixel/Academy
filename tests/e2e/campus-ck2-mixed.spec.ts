// Opt-in only. Use an empty disposable PostgreSQL cluster on loopback, schema
// pushed, Next on 127.0.0.1:3187 with the same DB, AACT_ALLOW_LOCAL_UPLOADS=true, ephemeral file signing
// secret and no mail, payment, AI or external storage credentials.
// Set AACT_CK2_QA=1, E2E_BASE_URL and NEXT_PUBLIC_APP_URL to origin,
// DATABASE_URL=DIRECT_URL to the local campus_exam_qa DB. Run with Playwright.
import { readFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { test, expect, type FrameLocator, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '../../src/lib/password'

// Optional EXAM_CHROMIUM_PATH selects a system Chromium. No data cleanup:
// discard this test cluster after the run, including any failed assertions.
// For WebKit with a production build, terminate TLS locally so the
// browser can send the official Secure session cookie on loopback.
const localTLS = process.env.E2E_BASE_URL === 'https://127.0.0.1:3188'
const origin = localTLS ? 'https://127.0.0.1:3188' : 'http://127.0.0.1:3187'
const enabled = process.env.AACT_CK2_QA === '1'
test.skip(!enabled, 'requires disposable local CK2 QA')
test.use({
  ignoreHTTPSErrors: localTLS,
  trace: 'off',
  video: 'off',
  actionTimeout: 20000,
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  launchOptions:
    process.env.BROWSER_JOURNEY_ENGINE === 'webkit'
      ? { executablePath: process.env.EXAM_WEBKIT_PATH }
      : { executablePath: process.env.EXAM_CHROMIUM_PATH, args: ['--disable-webgl'] },
  serviceWorkers: 'block',
})
const db = new PrismaClient()
test.beforeAll(async () => {
  if (!enabled) return
  const url = new URL(process.env.DATABASE_URL!)
  if (
    url.host !== '127.0.0.1:55497' ||
    url.pathname !== '/campus_exam_qa' ||
    url.search ||
    url.protocol !== 'postgresql:' ||
    url.href !== process.env.DIRECT_URL ||
    process.env.E2E_BASE_URL !== origin ||
    process.env.NEXT_PUBLIC_APP_URL !== origin
  )
    throw Error('Only disposable CK2 QA is allowed')
  const [info] = await db.$queryRaw<
    { name: string; port: number }[]
  >`SELECT current_database() AS name, inet_server_port() AS port`
  expect(info).toEqual({ name: 'campus_exam_qa', port: 55497 })
  expect(await db.user.count({ where: { NOT: { email: { endsWith: '@example.invalid' } } } })).toBe(0)
})
test.afterAll(async () => {
  await db.$disconnect()
})

const password = crypto.randomUUID()
async function actor(name: string, role = 'STUDENT') {
  return db.user.create({
    data: {
      role,
      name,
      password: hashPassword(password),
      email: crypto.randomUUID() + '@example.invalid',
      emailVerifiedAt: new Date(),
    },
  })
}
type Actor = Awaited<ReturnType<typeof actor>>
async function login(page: Page, user: Actor) {
  await page.goto('about:blank')
  await page.context().clearCookies()
  const res = await page.request.post(origin + '/api/auth/login', { data: { email: user.email, password } })
  expect(res.status()).toBe(200)
  expect((await res.json()).user.id).toBe(user.id)
}
async function program(titleAr: string) {
  return db.program.create({
    data: {
      slug: crypto.randomUUID(),
      titleAr,
      category: 'DIPLOMA',
      description: 'QA',
      semestersCount: 1,
      academicApproved: true,
      academicReadinessStatus: 'APPROVED',
    },
  })
}
async function directory(page: Page) {
  await page.goto(origin + '/campus?qa=' + crypto.randomUUID() + '#directory', { waitUntil: 'domcontentloaded' })
  const map = page.getByRole('button', { name: 'خريطة المقر والقاعات', exact: true })
  await map.first().waitFor()
}
const frame = 'iframe[name="academy-campus-service"]'
test.beforeEach(async ({ page }) => {
  test.setTimeout(180000)
  await page.context().route('**/*', (r) => {
    const url = r.request().url()
    return url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/') ? r.continue() : r.abort()
  })
})
async function assign(student: Actor, supervisor: Actor, title: string) {
  const p = await program(title)
  await db.enrollment.create({ data: { programId: p.id, userId: student.id, studyMode: 'AI_SELF_STUDY' } })
  return db.admissionApplication.create({
    data: {
      createdAt: new Date(Date.now() - 60000),
      reference: crypto.randomUUID(),
      fullName: student.name,
      email: student.email,
      phone: '000',
      country: 'QA',
      education: 'BACHELOR',
      program: title,
      programId: p.id,
      userId: student.id,
      supervisorId: supervisor.id,
      status: 'SUPERVISOR_ASSIGNED',
      supervisionMode: 'HUMAN',
    },
  })
}
const files = '/api/supervisor/messages/file'
const summary = 'ملف خاص بين الطالب والمشرف البشري'
const downloads = 'تنزيل ملف الإشراف'
type App = Awaited<ReturnType<typeof assign>>
const options = (page: Page) => page.getByRole('tab', { name: 'خيارات الموظف' }).tap()
async function office(page: Page, a?: App, switchInPlace = false) {
  if (!switchInPlace) await directory(page)
  const tab = page.getByRole('tab', { name: 'خيارات الموظف' })
  const entry = page.getByRole('button', { name: a ? /مكتب مشرف البرنامج/ : /مسؤولة الاستقبال/ }).first()
  // Closing the embedded view refreshes context. The office can still be
  // open or the lightweight directory can be visible again.
  await tab.or(entry).first().waitFor()
  if (!(await tab.isVisible())) await entry.tap()
  await tab.waitFor()
  if ((await tab.getAttribute('aria-selected')) !== 'true') await options(page)
  if (a) {
    await page.getByLabel('اختر البرنامج', { exact: true }).selectOption(a.programId!)
    await options(page)
    await page
      .locator('a[href="/dashboard/program/' + a.programId + '?tab=supervision"]')
      .first()
      .tap()
  } else await page.getByRole('button', { name: 'متابعة طلابي' }).first().tap()
  const room = page.frameLocator(frame)
  if (!a) await room.getByRole('tab', { name: 'محادثة الطالب' }).tap()
  else await expect(room.getByText(a.reference, { exact: true })).toBeVisible()
  await expect(room.getByText(summary)).toBeVisible()
  return room
}
async function send(page: Page, room: FrameLocator, a: App, actor: Actor, peer: Actor) {
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText(crypto.randomUUID())
  const buffer = Buffer.from(await pdf.save())
  await room.getByText(summary).tap()
  await room
    .locator('input[accept=".pdf,application/pdf"]')
    .setInputFiles({ name: 'qa.pdf', mimeType: 'application/pdf', buffer })
  const pending = page.waitForResponse((r) => r.url() === origin + files && r.request().method() === 'POST')
  await room.getByText('إرسال الملف للمحادثة الخاصة').tap()
  const response = await pending
  expect(response.status()).toBe(200)
  const { id } = await response.json()
  expect(id).toMatch(/^sf_/)
  const request = response.request().headers()
  expect(request['x-admission']).toBe(a.id)
  expect(request['x-recipient']).toBe(peer.id)
  const replay = await page.request.post(origin + files, {
    headers: {
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/pdf',
      'x-request-id': request['x-request-id'],
      'x-admission': a.id,
      'x-recipient': peer.id,
    },
    data: buffer,
  })
  expect(replay.status()).toBe(200)
  expect(await replay.json()).toEqual({ ok: true, id })
  const rows = await db.supervisorChannelMessage.findMany({ where: { admissionId: a.id, senderId: actor.id } })
  expect(rows).toMatchObject([
    { id, mode: 'FILE_LOCAL', scope: 'SUPERVISION', studentId: a.userId, supervisorId: a.supervisorId },
  ])
  return { id, buffer }
}
async function verify(page: Page, view: Page | FrameLocator, items: Awaited<ReturnType<typeof send>>[]) {
  const buttons = view.getByText(downloads, { exact: true })
  await expect(buttons).toHaveCount(items.length)
  const remaining = new Map(items.map((x) => [x.id, x.buffer]))
  for (let i = 0; i < items.length; i++) {
    // Keep testing the rest of the matrix after a missing event. An authenticated
    // re-read can prove file integrity but never counts as a successful download.
    const downloaded = page.waitForEvent('download', { timeout: view === page ? 10000 : 5000 }).catch(() => null)
    const pending = page.waitForResponse((r) => r.url().startsWith(origin + files + '?id='))
    await buttons.nth(i).tap()
    const res = await pending
    expect(res.status()).toBe(200)
    const id = new URL(res.url()).searchParams.get('id')!
    expect(remaining.has(id)).toBe(true)
    const download = await downloaded
    expect.soft(Boolean(download), (view === page ? 'platform' : 'campus') + ' download ' + (i + 1)).toBe(true)
    if (download) expect(await readFile(await download.path())).toEqual(remaining.get(id))
    else {
      const again = await page.request.get(res.url())
      expect(await again.body()).toEqual(remaining.get(id))
    }
    remaining.delete(id)
  }
}
test('CH1 exchanges private PDFs in both directions, restores each thread and denies unrelated accounts', async ({
  page,
}) => {
  const student = await actor('طالب تجريبي')
  const teacher = await actor('مشرف تجريبي', 'SUPERVISOR')
  const other = await actor('مشرف ثان', 'SUPERVISOR')
  const a = await assign(student, teacher, 'برنامج المرفق')
  const b = await assign(student, other, 'برنامج آخر')
  await login(page, student)
  const sent = await send(page, await office(page, a), a, student, teacher)
  await login(page, teacher)
  const room = await office(page)
  await verify(page, room, [sent])
  const reply = await send(page, room, a, teacher, student)
  const both = [sent, reply]
  await page.goto(origin + '/supervisor?section=students')
  await page.getByRole('tab', { name: 'محادثة الطالب' }).tap()
  await verify(page, page, both)
  await verify(page, await office(page), both)
  await login(page, student)
  await page.goto(origin + '/dashboard/program/' + a.programId + '?tab=supervision')
  await verify(page, page, both)
  await verify(page, await office(page, a), both)
  await page.getByRole('button', { name: 'إغلاق والعودة للمقر' }).tap()
  await expect(page.locator(frame)).toHaveCount(0)
  const second = await office(page, b, true)
  await expect(second.getByText(a.reference, { exact: true })).toHaveCount(0)
  await expect(second.getByText(downloads)).toHaveCount(0)
  for (const user of [other, await actor('طالب آخر')]) {
    await login(page, user)
    if (user === other) {
      const isolated = await office(page)
      await expect(isolated.getByText(downloads)).toHaveCount(0)
      await expect(isolated.getByText(b.program, { exact: true }).first()).toBeVisible()
    }
    for (const item of both) expect((await page.request.get(origin + files + '?id=' + item.id)).status()).toBe(403)
  }
})

async function mixed(page: Page) {
  const user = await actor('متعدد البرامج')
  const userId = user.id
  const active = await program('نشط تجريبي'),
    grad = await program('خريج تجريبي'),
    pending = await program('قبول تجريبي')
  const enrollment = await db.enrollment.create({
    data: { userId, programId: active.id, studyMode: 'AI_SELF_STUDY' },
  })
  await db.enrollment.create({
    data: { userId, programId: grad.id, status: 'CERTIFIED', certificateNo: 'QA-' + crypto.randomUUID() },
  })
  await db.programExtensionRequest.create({
    data: { userId, programId: active.id, enrollmentId: enrollment.id, requestedDays: 17, reason: 'QA' },
  })
  const app = await db.admissionApplication.create({
    data: {
      reference: 'AACT-2026-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
      fullName: user.name,
      email: user.email,
      phone: '000',
      country: 'QA',
      education: 'BACHELOR',
      program: pending.titleAr,
      programId: pending.id,
      userId,
      status: 'DOCUMENTS_NEED_REPLACEMENT',
    },
  })
  const fee = await program('ملف رسوم')
  const bill = await db.admissionApplication.create({
    data: {
      reference: 'AACT-2026-' + crypto.randomUUID().slice(0, 8).toUpperCase(),
      fullName: user.name,
      email: user.email,
      phone: '000',
      country: 'QA',
      education: 'BACHELOR',
      program: fee.titleAr,
      programId: fee.id,
      userId,
      status: 'AWAITING_FEE',
    },
  })
  // Only the existing proof status is under test. No transfer or receipt download.
  const invoice = await db.payment.create({
    data: {
      userId,
      admissionId: bill.id,
      purpose: 'APPLICATION_FEE',
      description: 'رسم تجريبي',
      amount: 30,
      amountCents: 3000,
      invoiceNo: 'QA-' + crypto.randomUUID().slice(0, 8),
      proofs: {
        create: {
          uploadedById: userId,
          fileName: 'qa.pdf',
          mimeType: 'application/pdf',
          fileSize: 1,
          checksum: 'qa',
          storageProvider: 'local',
          storageKey: 'payment-proofs/qa/' + crypto.randomUUID(),
        },
      },
    },
  })
  await login(page, user)
  return { active, grad, pending, invoice, app, fee, bill }
}
async function desk(page: Page, name: RegExp, id: string) {
  await directory(page)
  await page.getByRole('button', { name }).first().tap()
  const options = page.getByRole('tab', { name: 'خيارات الموظف' })
  await options.tap()
  await page.getByLabel('اختر البرنامج', { exact: true }).selectOption(id)
  await options.tap()
}
async function services(page: Page) {
  const list = page
    .locator('details')
    .filter({ has: page.locator('summary').filter({ hasText: /^الخدمات المتاحة/ }) })
    .last()
  if ((await list.getAttribute('open')) === null) await list.locator('summary').first().tap()
}
test('mixed doors and programme isolation', async ({ page }) => {
  const { active, grad, fee } = await mixed(page)
  const study = async (title: string) => {
    await directory(page)
    await page
      .getByRole('button', { name: /^قاعة المذاكرة/ })
      .first()
      .tap()
    await page.getByRole('button', { name: title, exact: true }).tap()
  }
  await study(grad.titleAr)
  await expect(page.getByText(/أنت تخرجت وتم إنهاء برنامجك «خريج تجريبي»/)).toBeVisible()
  await page.getByRole('button', { name: 'الانتقال لقاعة الخريجين' }).tap()
  await expect(page.locator('dialog[open]').getByRole('heading', { name: 'قاعة التخرج' })).toBeVisible()
  await study(active.titleAr)
  await expect(page.getByRole('button', { name: 'فتح الامتحانات' })).toBeVisible()
  await study(fee.titleAr)
  await expect(page.getByRole('dialog', { name: 'دخول القاعة' })).toContainText('إثبات الدفع قيد مراجعة الإدارة')
  await directory(page)
  await page.getByRole('button', { name: 'خريطة المقر والقاعات', exact: true }).first().tap()
  await page.getByRole('searchbox').fill('قاعة التخرج')
  await page
    .getByRole('button', { name: /قاعة التخرج/ })
    .last()
    .tap()
  await page.getByRole('button', { name: 'انتقل الآن' }).tap()
  await page.getByRole('button', { name: active.titleAr, exact: true }).tap()
  await expect(page.getByText(/هاي للخريجين.*نشط تجريبي/)).toBeVisible()
  await page.getByRole('button', { name: /افتح خطة المذاكرة/ }).tap()
  await expect(page.getByRole('button', { name: 'فتح الامتحانات' })).toBeVisible()
})
test('request, missing documents and pending proof', async ({ page }) => {
  const { pending, app, invoice, fee, bill } = await mixed(page)
  const embedded = page.frameLocator(frame)
  const state = 'مطلوب استبدال مستندات'
  await desk(page, /مسؤولة القبول/, pending.id)
  await services(page)
  await expect(page.getByText(/مطلوب استبدال مستندات.*الوثائق الناقصة/)).toBeVisible()
  await page.getByText('تتبّع الطلب', { exact: true }).first().tap()
  for (const view of [embedded, page]) {
    if (view === page) await page.goto(origin + '/apply?tab=track')
    await view.getByPlaceholder('AACT-2026-...').fill(app.reference)
    await view.getByRole('button', { name: 'بحث', exact: true }).tap()
    await expect(view.getByText(app.reference, { exact: true }).filter({ visible: true }).first()).toBeVisible()
    await expect(view.getByText(state, { exact: true }).filter({ visible: true }).first()).toBeVisible()
  }
  await desk(page, /مسؤولة الدفع/, fee.id)
  const proof = 'إثبات الدفع قيد مراجعة الإدارة'
  await expect(page.getByText('فاتورة ' + invoice.invoiceNo, { exact: true })).toBeVisible()
  await expect(page.getByText(/ملف رسوم · 30\.00 USD · إثبات الدفع قيد مراجعة الإدارة/)).toBeVisible()
  await page.getByText('مراجعة الفاتورة', { exact: true }).first().tap()
  for (const view of [embedded, page]) {
    if (view === page) await page.goto(origin + '/dashboard?tab=payments&invoice=' + invoice.invoiceNo)
    await expect(
      view.getByText(invoice.invoiceNo, { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible()
    await expect(view.getByText(new RegExp(bill.reference)).filter({ visible: true }).first()).toBeVisible()
    await expect(view.getByText(proof, { exact: true }).filter({ visible: true }).first()).toBeVisible()
    await expect(
      view.getByText('لم يُعتمد السداد بعد', { exact: true }).filter({ visible: true }).first(),
    ).toBeVisible()
  }
})
test('extension duration and pending status agree at the desk, embedded and standalone', async ({ page }) => {
  const { active } = await mixed(page)
  await desk(page, /مسؤولة القبول/, active.id)
  await services(page)
  await expect(page.getByText(/طلب تجديد أو تمديد البرنامج.*قيد مراجعة الإدارة.*17/)).toBeVisible()
  await expect(page.getByText(/الوثائق الناقصة/)).toHaveCount(0)
  await page.getByText('حالة طلب التجديد أو التمديد', { exact: true }).first().tap()
  await expect(
    page
      .frameLocator(frame)
      .getByText(/17 يومًا.*معلق/)
      .first(),
  ).toBeVisible()
  await page.goto(origin + '/dashboard/program/' + active.id)
  await expect(page.getByText(/17 يومًا.*معلق/).first()).toBeVisible()
})

test('document replacement door must name the required action', async ({ page }) => {
  const { pending } = await mixed(page)
  await directory(page)
  await page
    .getByRole('button', { name: /^قاعة المذاكرة/ })
    .first()
    .tap()
  await page.getByRole('button', { name: pending.titleAr, exact: true }).tap()
  const gate = page.getByRole('dialog', { name: 'دخول القاعة' })
  await expect(gate).toContainText(pending.titleAr)
  await expect(gate.getByText('تتبّع الطلب')).toBeVisible()
  await expect(gate).toContainText(/استبدال|استبدل/, { timeout: 3000 })
})
test('unavailable account context offers retry without guessing ineligibility', async ({ page }) => {
  const { pending } = await mixed(page)
  const url = '**/api/campus/context'
  await page.route(url, (r) => r.fulfill({ status: 503, json: {} }))
  await directory(page)
  await page
    .getByRole('button', { name: /مسؤولة القبول/ })
    .first()
    .tap()
  const retry = page.getByRole('button', { name: /تعذّر تحديث الخدمات/ })
  await expect(retry).toBeVisible()
  await expect(page.getByText(/طلب القبول قيد الدراسة|مطلوب استبدال مستندات/)).toHaveCount(0)
  await page.unroute(url)
  await retry.tap()
  const options = page.getByRole('tab', { name: 'خيارات الموظف' })
  await options.tap()
  await page.getByLabel('اختر البرنامج', { exact: true }).selectOption(pending.id)
  await options.tap()
  await services(page)
  await expect(page.getByText(/مطلوب استبدال مستندات.*الوثائق الناقصة/)).toBeVisible()
})
