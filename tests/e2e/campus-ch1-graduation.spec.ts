// Opt-in only. Use an empty disposable PostgreSQL cluster on loopback, schema
// pushed, Next on 127.0.0.1:3187 with the same DB, AACT_ALLOW_LOCAL_UPLOADS=true, ephemeral file signing
// secret and no mail, payment, AI or external storage credentials.
// Set AACT_CH1_QA=1, E2E_BASE_URL and NEXT_PUBLIC_APP_URL to origin,
// PGDIR must point to the verified disposable cluster data directory.
// DATABASE_URL=DIRECT_URL to the local campus_exam_qa DB. Run with Playwright.
import { test, expect, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '../../src/lib/password'

// Optional EXAM_CHROMIUM_PATH selects a system Chromium. No data cleanup:
// discard this test cluster after the run, including any failed assertions.
// For WebKit with a production build, terminate TLS locally so the
// browser can send the official Secure session cookie on loopback.
const localTLS = process.env.E2E_BASE_URL === 'https://127.0.0.1:3188'
const origin = localTLS ? 'https://127.0.0.1:3188' : 'http://127.0.0.1:3187'
const enabled = process.env.AACT_CH1_QA === '1'
test.skip(!enabled, 'requires disposable local CH1 QA')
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
      : {
          executablePath: process.env.EXAM_CHROMIUM_PATH,
          args: process.env.CH1_WEBGL ? ['--enable-unsafe-swiftshader'] : ['--disable-webgl'],
        },
  serviceWorkers: 'block',
})
const db = new PrismaClient()
test.beforeAll(async () => {
  if (!enabled) return
  const url = new URL(process.env.DATABASE_URL!)
  if (
    url.host !== '127.0.0.1:55497' ||
    url.pathname !== '/campus_exam_qa' ||
    url.search || !process.env.PGDIR ||
    url.protocol !== 'postgresql:' ||
    url.href !== process.env.DIRECT_URL ||
    process.env.E2E_BASE_URL !== origin ||
    process.env.NEXT_PUBLIC_APP_URL !== origin
  )
    throw Error('Only disposable CH1 QA is allowed')
  const [info] = await db.$queryRaw<
    { name: string; port: number; directory: string }[]
  >`SELECT current_database() AS name, inet_server_port() AS port, current_setting('data_directory') AS directory`
  expect(info).toEqual({ name: 'campus_exam_qa', port: 55497, directory: process.env.PGDIR })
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
      price: 0,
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
  if (!process.env.CH1_WEBGL)
    await page.context().addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        value: function (type: string, ...args: unknown[]) {
          return type.includes('webgl') ? null : Reflect.apply(original, this, [type, ...args])
        },
      })
    })
  await page.context().route('**/*', (r) => {
    const url = r.request().url()
    return url.startsWith(origin + '/') || url.startsWith('blob:' + origin + '/') ? r.continue() : r.abort()
  })
})
const ceremony = '/api/campus/graduation'
// Assert the server's decision on the exact invitation before checking
// what the hydrated page displays. A server error must not look like denial.
async function verifyInvite(page: Page, id: string, status: number, open: () => Promise<unknown>) {
  const [reply] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + ceremony + '?id=' + id && r.request().method() === 'GET'),
    open(),
  ])
  expect(reply.status()).toBe(status)
}
async function graduate(page: Page, legacy = false) {
  const user = await actor('خريج تجريبي')
  const p = await program('الدبلوم التجريبي')
  const serial = 'QA-' + crypto.randomUUID().slice(0, 8)
  const enrollment = await db.enrollment.create({
    data: { userId: user.id, programId: p.id, certificateNo: serial, status: 'COMPLETED', finalScore: 93 },
  })
  const cert = await db.certificate.create({
    data: {
      serial,
      legacy,
      userId: user.id,
      program: p.titleAr,
      enrollmentId: enrollment.id,
      qrToken: crypto.randomUUID(),
      grade: 'امتياز',
      holderName: user.name,
      type: 'PROGRAM_COMPLETION',
    },
  })
  await login(page, user)
  return { user, cert, p }
}
async function openHall(page: Page) {
  await directory(page)
  await page.getByRole('button', { name: 'خريطة المقر والقاعات', exact: true }).first().tap()
  await page.getByRole('searchbox').fill('قاعة التخرج')
  await page
    .getByRole('button', { name: /قاعة التخرج/ })
    .last()
    .tap()
  await page.getByRole('button', { name: 'انتقل الآن' }).tap()
  await page.getByRole('button', { name: 'الدبلوم التجريبي · خريج', exact: true }).tap()
}
test('graduate returns to the same hall after lost acknowledgements', async ({ page }) => {
  const { user, cert } = await graduate(page)
  const other = await program('برنامج مستمر')
  await db.enrollment.create({ data: { userId: user.id, programId: other.id } })
  const row = () => db.campusGraduation.findUnique({ where: { certificateId: cert.id } })
  await openHall(page)
  const url = page.url()
  await expect(page.getByText(new RegExp(cert.serial + '.*امتياز')).first()).toBeVisible()
  await page.getByText('عرض شهادة التخرّج', { exact: true }).tap()
  const link = page.getByRole('link', { name: /نسخة PDF رسمية/ })
  const href = await link.getAttribute('href')
  if (!href?.startsWith('/api/pdf/certificates/')) throw Error('missing official PDF')
  const pdf = await page.request.get(origin + href)
  expect(pdf.status()).toBe(200)
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')
  await page.keyboard.press('Escape')
  expect(await row()).toBeNull()
  await verifyInvite(page, cert.id, 200, () =>
    page.getByRole('link', { name: /^حفل تخرّجي/ }).first().tap(),
  )
  const room = page.frameLocator(frame)
  await expect(room.getByRole('heading', { name: user.name })).toBeVisible()
  await room.getByText('بدء بصمت').tap()
  const receive = room.getByText('استلام الشهادة', { exact: true })
  if (process.env.CH1_WEBGL) {
    await expect(room.getByText(/تقدّم إلى المنصة/)).toBeVisible()
    await page.keyboard.down('ArrowUp')
    try {
      await receive.waitFor({ timeout: 50000 })
    } finally {
      await page.keyboard.up('ArrowUp')
    }
  } else await expect(room.getByText(/العرض ثلاثي الأبعاد غير متاح/)).toBeVisible()
  let posts = 0
  await page.route('**/api/campus/graduation?*&action=receive', async (route) => {
    posts++
    if (posts === 1) return route.abort()
    const response = await route.fetch({
      headers: { ...(await route.request().allHeaders()), 'sec-fetch-site': 'same-origin' },
    })
    expect(response.status()).toBe(200)
    expect((await response.json()).events[0].completed).toBe(true)
    await route.abort()
  })
  await receive.tap()
  await expect(room.locator('p[role=alert]')).toContainText('لم يتأكد')
  expect((await row())?.completedAt).toBeNull()
  await receive.evaluate((el) => {
    ;(el as HTMLButtonElement).click()
    ;(el as HTMLButtonElement).click()
  })
  await expect(room.getByRole('heading', { name: /استلمت شهادة/ })).toBeVisible({ timeout: 30000 })
  expect(posts).toBe(2)
  const received = (await row())?.completedAt
  expect(received).toBeTruthy()
  await expect(room.getByRole('img', { name: /صورتك التذكارية/ })).toBeVisible()
  await room.getByText('العودة إلى المقر').tap()
  await expect(page.locator(frame)).toHaveCount(0)
  expect(page.url()).toBe(url)
  await page.getByText('استعادة صورة التخرّج', { exact: true }).tap()
  await expect(room.getByRole('img', { name: /صورتك التذكارية/ })).toBeVisible({ timeout: 30000 })
  await expect(room.getByText('بدء بصمت')).toHaveCount(0)
  expect((await row())?.completedAt).toEqual(received)
})
test('legacy award permits one tab, one receipt and photo only', async ({ page }) => {
  const { cert } = await graduate(page, true)
  const twin = await page.context().newPage()
  const url = origin + '/campus/graduation/' + cert.id
  await Promise.all([page.goto(url), twin.goto(url)])
  const claims = await Promise.all(
    [page, twin].map(async (p) => {
      const res = p.waitForResponse((r) => r.url().endsWith('&action=enter'))
      await p.getByText('بدء بصمت').tap()
      return (await res).status()
    }),
  )
  expect([...claims].sort()).toEqual([200, 409])
  const winner = claims[0] === 200 ? page : twin
  await expect((winner === page ? twin : page).locator('p[role=alert]')).toContainText('نافذة أخرى')
  const waiting = winner.waitForResponse((r) => r.url().endsWith('&action=receive'))
  await winner.getByText('استلام الشهادة', { exact: true }).tap()
  const receipt = await waiting
  expect(receipt.status()).toBe(200)
  const replay = await page.request.post(receipt.url(), {
    headers: {
      'sec-fetch-site': 'same-origin',
      'x-campus-ticket': receipt.request().headers()['x-campus-ticket'],
    },
  })
  expect(replay.status()).toBe(410)
  expect(await db.campusGraduation.count({ where: { certificateId: cert.id, completedAt: { not: null } } })).toBe(
    1,
  )
})
test('revoked and nonacademic awards cannot open a ceremony; distinguish outage and login', async ({ page }) => {
  const { cert, user } = await graduate(page, true)
  await db.certificate.update({ where: { id: cert.id }, data: { valid: false, revokedAt: new Date() } })
  const other = await db.certificate.create({
    data: {
      serial: crypto.randomUUID(),
      qrToken: crypto.randomUUID(),
      userId: user.id,
      type: 'ACCREDITATION',
      legacy: true,
      program: 'اعتماد',
      holderName: user.name,
    },
  })
  expect((await (await page.request.get(origin + ceremony)).json()).events).toEqual([])
  for (const id of [cert.id, other.id]) {
    await verifyInvite(page, id, 404, () => page.goto(origin + '/campus/graduation/' + id))
    await expect(page.getByText(/لا توجد شهادة/)).toBeVisible()
    await expect(page.getByText('تسجيل الدخول', { exact: true })).toHaveCount(0)
  }
  await page.route('**/api/campus/graduation?*', (r) => r.fulfill({ status: 503, json: {} }))
  await verifyInvite(page, other.id, 503, () => page.reload())
  await expect(page.getByText(/تعذّر فتح الحفل/)).toBeVisible()
  await expect(page.getByText('تسجيل الدخول', { exact: true })).toHaveCount(0)
  await page.unroute('**/api/campus/graduation?*')
  await page.context().clearCookies()
  await verifyInvite(page, other.id, 401, () => page.reload())
  await expect(page.getByText('تسجيل الدخول', { exact: true })).toBeVisible()
})

test('no certificate, unrelated student and signed-in visitor never start a ceremony', async ({page}) => {
  const {cert}=await graduate(page)
  const student=await actor('طالب آخر')
  await login(page,student)
  expect((await (await page.request.get(origin+ceremony)).json()).events).toEqual([])
  const url=origin+ceremony+'?id='+cert.id
  expect((await page.request.get(url)).status()).toBe(404)
  const visitor=await actor('زائر مسجل','VISITOR')
  await login(page,visitor)
  expect((await page.request.get(url)).status()).toBe(403)
  await verifyInvite(page, cert.id, 403, () => page.goto(origin + '/campus/graduation/' + cert.id))
  await expect(page.getByText(/هذه الدعوة تتطلب حساب طالب/)).toBeVisible()
  await expect(page.getByText('تسجيل الدخول',{exact:true})).toHaveCount(0)
  await expect(page.getByText('بدء بصمت',{exact:true})).toHaveCount(0)
  expect(await db.campusGraduation.count({where:{certificateId:cert.id}})).toBe(0)
})
