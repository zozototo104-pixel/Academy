/**
 * Exact Official Section Routing E2E — Admin Campus (All 9 Sections) & Supervisor Desk.
 *
 * Proves on real Next.js standalone + isolated loopback PostgreSQL + local synthetic
 * understanding server (zero live AI providers, zero business POST mutations):
 *  1. Direct URLs `/admin?tab=campus&section=<sec>` open the EXACT requested section
 *     for all 9 authorized sections (now, study, requests, staff, announcements, voice,
 *     library, prices, graduation), never defaulting to «المقر الآن» when another section
 *     is requested; unknown section safely falls back to «المقر الآن».
 *  2. Opening all 9 Admin Campus sections from Campus dialogue opens
 *     `/campus/counter/admin?section=<sec>` inside the campus service modal on explicit
 *     click only (zero silent execution), renders the exact section, and closes back to
 *     the same dialogue & conversationId on Desktop (1366x900) and Mobile (390x844).
 *  3. Supervisor Desk direct URLs (`/supervisor?section=students|lectures|review`,
 *     `/supervisor`) and Campus dialogue modal handoffs (`/campus/counter/supervisor?section=...`),
 *     plus targeted student/review counter routes, open the exact requested section and
 *     return cleanly to the Supervisor dialogue on Desktop & Mobile.
 *  4. Role isolation: STUDENT cannot access `/campus/counter/admin?section=study` or
 *     `/campus/counter/supervisor?section=lectures`, and targeted supervisor routes reject
 *     unassigned students.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const configuredOrigin = process.env.EXACT_SECTIONS_ORIGIN || 'http://127.0.0.1:3199'
const parsedOrigin = new URL(configuredOrigin)
const isLoopbackOrigin =
  ['http:', 'https:'].includes(parsedOrigin.protocol) &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(parsedOrigin.hostname) &&
  !parsedOrigin.username && !parsedOrigin.password &&
  parsedOrigin.pathname === '/' && !parsedOrigin.search && !parsedOrigin.hash
const origin = parsedOrigin.origin
const providerPort = Number(process.env.EXACT_SECTIONS_PROVIDER_PORT || '3200')
const dbUrl = process.env.DATABASE_URL || ''
const screenshotDir = process.env.EXACT_SECTIONS_SCREENSHOT_DIR || ''

const parsedDb = (() => {
  try {
    return new URL(dbUrl)
  } catch {
    return null
  }
})()
const dbName = parsedDb?.pathname.replace(/^\//, '') || ''
const isLoopbackDb =
  parsedDb !== null &&
  ['127.0.0.1', 'localhost', '::1'].includes(parsedDb.hostname) &&
  dbName === 'campus_exact_sections_fixture' &&
  process.env.DIRECT_URL === dbUrl

// Only the isolated, explicitly selected local fixture runner may execute this suite.
const exactSectionsRequested = process.env.EXACT_SECTIONS_ORIGIN !== undefined || dbName === 'campus_exact_sections_fixture'
test.skip(!exactSectionsRequested, 'Dedicated disposable loopback exact-sections runner only')
if (exactSectionsRequested && !isLoopbackOrigin) throw new Error('Disposable loopback exact-sections server required')

const db = new PrismaClient({ datasources: { db: { url: dbUrl } } })
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

const ADMIN_SECTIONS = [
  { id: 'now', label: 'المقر الآن', marker: 'المقر الآن · آخر ٣٥ ثانية' },
  { id: 'study', label: 'قاعة المذاكرة', marker: 'قاعة المذاكرة · مراقبة الطلاب' },
  { id: 'requests', label: 'طلبات المراجعة', marker: 'طلبات المراجعة' },
  { id: 'staff', label: 'الموظفون والمكاتب', marker: 'الموظفون والمكاتب' },
  { id: 'announcements', label: 'الإعلانات والأسئلة', marker: 'الإعلانات والأسئلة' },
  { id: 'voice', label: 'الصوت الحي', marker: 'صلاحية حساب' },
  { id: 'library', label: 'المكتبة والكتب', marker: 'إتاحة الكتب والمواد' },
  { id: 'prices', label: 'الأسعار والاشتراكات', marker: 'الأسعار والاشتراكات' },
  { id: 'graduation', label: 'الخريجون السابقون', marker: 'دعوة الخريجين السابقين' },
] as const

const SUPERVISOR_SECTIONS = [
  { id: 'students', label: 'طلابي والمتابعة' },
  { id: 'lectures', label: 'محاضراتي' },
  { id: 'review', label: 'مراجعة الدرجات والالتماسات' },
] as const

type Step = Record<string, unknown>
const queued: Step[] = []
const providerErrors: string[] = []
let provider: Server | null = null

const salt = randomUUID().slice(0, 8)
const progId = `sec-prog-${salt}`

const admUser = {
  id: `sec-adm-${salt}`,
  name: `مدير الأقسام ${salt}`,
  email: `sec-adm-${salt}@example.invalid`,
  role: 'ADMIN',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const supUser = {
  id: `sec-sup-${salt}`,
  name: `د. مشرف الأقسام ${salt}`,
  email: `sec-sup-${salt}@example.invalid`,
  role: 'SUPERVISOR',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const stuAssigned = {
  id: `sec-stu1-${salt}`,
  name: `طالب مشرف عليه ${salt}`,
  email: `sec-stu1-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const stuOther = {
  id: `sec-stu2-${salt}`,
  name: `طالب غير مسند ${salt}`,
  email: `sec-stu2-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

const tokAdm = randomBytes(24).toString('base64url')
const tokSup = randomBytes(24).toString('base64url')
const tokStu = randomBytes(24).toString('base64url')

let assignedAdmissionId = ''
let otherAdmissionId = ''

async function setCookie(page: Page, token: string | null) {
  await page.context().clearCookies()
  if (!token) return
  const u = new URL(origin)
  await page.context().addCookies([
    {
      name: 'aact_session',
      value: token,
      domain: u.hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
      secure: u.protocol === 'https:',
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

async function capture(page: Page, info: TestInfo, name: string) {
  if (!screenshotDir) return
  mkdirSync(screenshotDir, { recursive: true })
  const proj = info.project.name.replace(/[^a-z0-9_-]/gi, '') || 'browser'
  await page.screenshot({ path: path.join(screenshotDir, `${name}-${proj}.png`), animations: 'disabled' })
}

async function openReceptionDialogue(page: Page) {
  await page.goto(`${origin}/campus?case=${randomUUID()}#directory`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: /مسؤولة الاستقبال/ }).first().click()
  await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
  await expect(page.getByLabel('سؤال للدليل', { exact: true })).toBeVisible({ timeout: 15_000 })
}

const tools = (...decisions: unknown[]) => ({ mode: 'tools', decisions })

async function ask(page: Page, question: string, ...steps: Step[]) {
  queued.push(...steps)
  const input = page.getByLabel('سؤال للدليل', { exact: true })
  await input.fill(question)
  const resPromise = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/campus/talk' && r.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await page.getByRole('button', { name: 'إرسال', exact: true }).click()
  const res = await resPromise
  expect(res.status()).toBe(200)
  const request = res.request().postDataJSON() as Record<string, unknown>
  const reply = await res.json()
  expect(providerErrors).toEqual([])
  expect(queued).toHaveLength(0)
  const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
  await expect(log).toContainText(question)
  await expect(log).toContainText(reply.parts?.[0]?.answer ?? reply.answer)
  return { request, reply }
}

test.beforeAll(async () => {
  if (!isLoopbackDb) throw new Error('Isolated loopback campus_exact_sections_fixture DB required')
  const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (row?.name !== dbName) throw new Error('Unexpected database: ' + row?.name)

  provider = createServer(async (req, res) => {
    try {
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile', active: true }] }))
        return
      }
      if (req.url !== '/v1/chat/completions' || req.method !== 'POST' || req.headers.authorization !== 'Bearer local-fixture-only') {
        throw new Error('Unexpected provider request: ' + req.url)
      }
      for await (const chunk of req) void chunk
      const step = queued.shift()
      if (!step) throw new Error('Unexpected extra completion call')
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(step) }, finish_reason: 'stop' }] }))
    } catch (err) {
      providerErrors.push(String(err))
      res.statusCode = 400
      res.end('{}')
    }
  })
  await new Promise<void>((resolve, reject) => provider!.once('error', reject).listen(providerPort, '127.0.0.1', resolve))

  await db.user.createMany({ data: [admUser, supUser, stuAssigned, stuOther] })
  await db.session.createMany({
    data: [
      { token: hashToken(tokAdm), userId: admUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokSup), userId: supUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokStu), userId: stuAssigned.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ],
  })

  await db.program.create({
    data: {
      id: progId,
      slug: progId,
      titleAr: `دبلوم الأقسام الرسمية ${salt}`,
      category: 'DIPLOMA',
      description: 'برنامج اصطناعي لاختبار الأقسام',
      semestersCount: 1,
      maxStudyDays: 120,
      price: 160,
      active: true,
      registrationStatus: 'OPEN',
      academicApproved: true,
      academicReadinessStatus: 'APPROVED',
    },
  })

  const appAssigned = await db.admissionApplication.create({
    data: {
      reference: `SECA-${salt}`,
      userId: stuAssigned.id,
      programId: progId,
      supervisorId: supUser.id,
      supervisorAt: new Date(Date.now() - 60_000),
      status: 'SUPERVISOR_ASSIGNED',
      supervisionMode: 'HUMAN',
      fullName: stuAssigned.name,
      email: stuAssigned.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `دبلوم الأقسام الرسمية ${salt}`,
    },
  })
  assignedAdmissionId = appAssigned.id

  const appOther = await db.admissionApplication.create({
    data: {
      reference: `SECB-${salt}`,
      userId: stuOther.id,
      programId: progId,
      status: 'APPROVED',
      supervisionMode: 'AI',
      fullName: stuOther.name,
      email: stuOther.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `دبلوم الأقسام الرسمية ${salt}`,
    },
  })
  otherAdmissionId = appOther.id

  await db.enrollment.createMany({
    data: [
      { userId: stuAssigned.id, programId: progId, admissionId: appAssigned.id, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY' },
      { userId: stuOther.id, programId: progId, admissionId: appOther.id, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY' },
    ],
  })
})

test.afterAll(async () => {
  provider?.closeAllConnections()
  provider?.close()
  await db.$disconnect()
})

test.describe.serial('Exact Section Routing — Admin Campus (9 sections) & Supervisor Desk (Chromium & WebKit, Desktop & Mobile)', () => {
  let businessPosts: string[] = []

  test.beforeEach(async ({ page, context }) => {
    queued.length = 0
    providerErrors.length = 0
    businessPosts = []
    await disableWebGL(page)
    page.on('request', (req) => {
      if (req.method() !== 'GET' && req.method() !== 'HEAD' && req.method() !== 'OPTIONS') {
        const pathname = new URL(req.url()).pathname
        if (
          pathname !== '/api/campus/talk' &&
          pathname !== '/api/campus/hub' &&
          pathname !== '/api/campus/presence' &&
          pathname !== '/api/campus/office' &&
          pathname !== '/api/monitoring/web-vitals' &&
          pathname !== '/api/monitoring/csp'
        ) {
          businessPosts.push(`${req.method()} ${pathname}`)
        }
      }
    })
    await context.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(origin + '/') && !url.includes('/api/monitoring/csp')) return route.continue()
      return route.abort()
    })
  })

  test('1. Admin Campus: Direct /admin?tab=campus&section=<sec> opens exact section for all 9 authorized sections (and safe fallback for invalid)', async ({ page }, info) => {
    await setCookie(page, tokAdm)

    for (const sec of ADMIN_SECTIONS) {
      await page.goto(`${origin}/admin?tab=campus&section=${sec.id}`, { waitUntil: 'domcontentloaded' })
      const nav = page.getByRole('navigation', { name: 'أقسام المقر الافتراضي' })
      await expect(nav).toBeVisible({ timeout: 25_000 })

      const activeBtn = nav.getByRole('button', { name: sec.label, exact: true })
      await expect(activeBtn).toHaveAttribute('aria-pressed', 'true')
      if (sec.id !== 'now') {
        await expect(nav.getByRole('button', { name: 'المقر الآن', exact: true })).toHaveAttribute('aria-pressed', 'false')
      }

      const panel = page.locator('#campus-panel')
      await expect(panel).toHaveAttribute('aria-label', sec.label)
      await expect(panel.getByRole('heading', { name: sec.label, level: 3, exact: true })).toBeVisible()
      await expect(panel).toContainText(sec.marker, { timeout: 20_000 })

      if (sec.id === 'study') {
        await capture(page, info, '01-admin-direct-study')
      }
    }

    // Live section switching inside mounted CampusAdmin (manual click + URL navigation + browser Back)
    await page.goto(`${origin}/admin?tab=campus&section=study`, { waitUntil: 'domcontentloaded' })
    const navSwitch = page.getByRole('navigation', { name: 'أقسام المقر الافتراضي' })
    const panelSwitch = page.locator('#campus-panel')
    await expect(panelSwitch.getByRole('heading', { name: 'قاعة المذاكرة', level: 3, exact: true })).toBeVisible({ timeout: 25_000 })
    await navSwitch.getByRole('button', { name: 'الأسعار والاشتراكات', exact: true }).click()
    await expect(navSwitch.getByRole('button', { name: 'الأسعار والاشتراكات', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panelSwitch.getByRole('heading', { name: 'الأسعار والاشتراكات', level: 3, exact: true })).toBeVisible()
    // Dispatch in-app aact-admin-tab campus section switch and verify actual heading changes
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('aact-admin-tab', { detail: { tab: 'campus', section: 'graduation' } }))
    })
    await expect(navSwitch.getByRole('button', { name: 'الخريجون السابقون', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panelSwitch.getByRole('heading', { name: 'الخريجون السابقون', level: 3, exact: true })).toBeVisible()
    await expect(panelSwitch).toContainText('دعوة الخريجين السابقين')
    // Browser Back returns to ?tab=campus&section=study and restores the actual "قاعة المذاكرة" heading
    await page.goBack()
    await expect(navSwitch.getByRole('button', { name: 'قاعة المذاكرة', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panelSwitch.getByRole('heading', { name: 'قاعة المذاكرة', level: 3, exact: true })).toBeVisible()

    // Invalid section falls back safely to "now" without error
    await page.goto(`${origin}/admin?tab=campus&section=invalid-xyz`, { waitUntil: 'domcontentloaded' })
    const nav = page.getByRole('navigation', { name: 'أقسام المقر الافتراضي' })
    await expect(nav.getByRole('button', { name: 'المقر الآن', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 25_000 })
    expect(businessPosts).toEqual([])
  })

  test('2. Admin Campus: Dialogue handoff opens all 9 sections in campus modal, preserves context on return, and works on Mobile 390x844', async ({ page }, info) => {
    await setCookie(page, tokAdm)
    await openReceptionDialogue(page)
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')
    let expectedConvId: string | undefined

    for (const sec of ADMIN_SECTIONS) {
      const q = `افتح قسم ${sec.label} في إدارة المقر`
      const { request, reply } = await ask(
        page,
        q,
        tools({ index: 1, text: q, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_admin_campus', section: sec.id } }),
      )
      if (!expectedConvId) expectedConvId = String(request.conversationId)
      else expect(request.conversationId).toBe(expectedConvId)

      expect(reply.outcome).toBe('confirmation_required')
      expect(reply.parts[0].actions[0].href).toBe(`/admin?tab=campus&section=${sec.id}`)
      // Zero silent execution
      await expect(modal).toHaveCount(0)

      await log.getByRole('link', { name: reply.parts[0].actions[0].label, exact: true }).last().click()
      await expect(modal).toHaveCount(1)
      await expect(frame).toHaveAttribute('src', `/campus/counter/admin?section=${sec.id}`)

      const inner = frame.contentFrame()
      const nav = inner.getByRole('navigation', { name: 'أقسام المقر الافتراضي' })
      await expect(nav.getByRole('button', { name: sec.label, exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 })
      if (sec.id !== 'now') {
        await expect(nav.getByRole('button', { name: 'المقر الآن', exact: true })).toHaveAttribute('aria-pressed', 'false')
      }
      await expect(inner.locator('#campus-panel')).toHaveAttribute('aria-label', sec.label)
      await expect(inner.locator('#campus-panel')).toContainText(sec.marker, { timeout: 20_000 })

      if (sec.id === 'study') await capture(page, info, '02-admin-modal-study')
      if (sec.id === 'prices') await capture(page, info, '03-admin-modal-prices')

      await modal.getByRole('button', { name: 'العودة للمقر' }).click()
      await expect(modal).toHaveCount(0)
      await expect(log).toContainText(q)
    }

    // Mobile 390x844: open study section from dialogue, verify no horizontal overflow, close & return to dialogue
    await page.setViewportSize({ width: 390, height: 844 })
    await openReceptionDialogue(page)
    const qMob = 'افتح قاعة المذاكرة بالإدارة من الهاتف'
    const rMob = await ask(
      page,
      qMob,
      tools({ index: 1, text: qMob, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_admin_campus', section: 'study' } }),
    )
    await log.getByRole('link', { name: rMob.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/campus/counter/admin?section=study')
    await expect(frame.contentFrame().locator('#campus-panel')).toHaveAttribute('aria-label', 'قاعة المذاكرة', { timeout: 20_000 })
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)
    await capture(page, info, '04-admin-mobile-study')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qMob)
    await page.setViewportSize({ width: 1366, height: 900 })
    expect(businessPosts).toEqual([])
  })

  test('3. Supervisor Desk: Direct URLs, dialogue modal sections (students/lectures/review), targeted student routes, mobile 390x844, and role isolation', async ({ page }, info) => {
    await setCookie(page, tokSup)

    // 3A) Direct URLs /supervisor?section=students|lectures|review + default /supervisor
    for (const sec of SUPERVISOR_SECTIONS) {
      await page.goto(`${origin}/supervisor?section=${sec.id}`, { waitUntil: 'domcontentloaded' })
      await expect(page.getByRole('heading', { name: 'مركز الإشراف الأكاديمي والمتابعة' })).toBeVisible({ timeout: 25_000 })
      await expect(page.getByRole('button', { name: sec.label, exact: true })).toHaveAttribute('aria-pressed', 'true')
      if (sec.id !== 'students') {
        await expect(page.getByRole('button', { name: 'طلابي والمتابعة', exact: true })).toHaveAttribute('aria-pressed', 'false')
      }
      if (sec.id === 'review') await capture(page, info, '05-supervisor-direct-review')
    }

    await page.goto(`${origin}/supervisor`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('button', { name: 'طلابي والمتابعة', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 25_000 })

    // 3B) Campus dialogue modal handoff for students, lectures, review -> exact iframe src & section -> clean return
    await openReceptionDialogue(page)
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')
    let supConvId: string | undefined

    for (const sec of SUPERVISOR_SECTIONS) {
      const q = `افتح قسم ${sec.label} في مكتب الإشراف`
      const { request, reply } = await ask(
        page,
        q,
        tools({ index: 1, text: q, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_supervisor_desk', section: sec.id } }),
      )
      if (!supConvId) supConvId = String(request.conversationId)
      else expect(request.conversationId).toBe(supConvId)

      expect(reply.outcome).toBe('confirmation_required')
      expect(reply.parts[0].actions[0].href).toBe(`/supervisor?section=${sec.id}`)
      await expect(modal).toHaveCount(0)

      await log.getByRole('link', { name: reply.parts[0].actions[0].label, exact: true }).last().click()
      await expect(modal).toHaveCount(1)
      await expect(frame).toHaveAttribute('src', `/campus/counter/supervisor?section=${sec.id}`)
      const inner = frame.contentFrame()
      await expect(inner.getByRole('heading', { name: 'مركز الإشراف الأكاديمي والمتابعة' })).toBeVisible({ timeout: 20_000 })
      await expect(inner.getByRole('button', { name: sec.label, exact: true })).toHaveAttribute('aria-pressed', 'true')
      if (sec.id !== 'students') {
        await expect(inner.getByRole('button', { name: 'طلابي والمتابعة', exact: true })).toHaveAttribute('aria-pressed', 'false')
      }
      if (sec.id === 'lectures') await capture(page, info, '06-supervisor-modal-lectures')

      await modal.getByRole('button', { name: 'العودة للمقر' }).click()
      await expect(modal).toHaveCount(0)
      await expect(log).toContainText(q)
    }

    // 3C) Targeted single-student counter routes (authorized vs unassigned rejection)
    await page.goto(
      `${origin}/campus/counter/supervisor?section=students&studentId=${encodeURIComponent(stuAssigned.id)}&programId=${encodeURIComponent(progId)}&admissionId=${encodeURIComponent(assignedAdmissionId)}`,
      { waitUntil: 'domcontentloaded' },
    )
    await expect(page.getByRole('button', { name: 'طلابي والمتابعة', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 })
    await expect(page.getByText(stuAssigned.name).first()).toBeVisible({ timeout: 20_000 })

    await page.goto(
      `${origin}/campus/counter/supervisor?section=review&studentId=${encodeURIComponent(stuAssigned.id)}&programId=${encodeURIComponent(progId)}&admissionId=${encodeURIComponent(assignedAdmissionId)}`,
      { waitUntil: 'domcontentloaded' },
    )
    await expect(page.locator('main')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('الطالب والبرنامج غير متاحين ضمن نطاق إشرافك الحالي.')).toHaveCount(0)

    await page.goto(
      `${origin}/campus/counter/supervisor?section=students&studentId=${encodeURIComponent(stuOther.id)}&programId=${encodeURIComponent(progId)}&admissionId=${encodeURIComponent(otherAdmissionId)}`,
      { waitUntil: 'domcontentloaded' },
    )
    await expect(page.getByText('الطالب والبرنامج غير متاحين ضمن نطاق إشرافك الحالي. أعد السؤال من المقر.')).toBeVisible({ timeout: 15_000 })

    // 3D) Mobile 390x844 Supervisor review section from dialogue + clean return
    await page.setViewportSize({ width: 390, height: 844 })
    await openReceptionDialogue(page)
    const qMobSup = 'افتح مراجعة الدرجات والالتماسات من الهاتف'
    const rMobSup = await ask(
      page,
      qMobSup,
      tools({ index: 1, text: qMobSup, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'review' } }),
    )
    await log.getByRole('link', { name: rMobSup.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/campus/counter/supervisor?section=review')
    await expect(frame.contentFrame().getByRole('button', { name: 'مراجعة الدرجات والالتماسات', exact: true })).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 })
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)
    await capture(page, info, '07-supervisor-mobile-review')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qMobSup)
    await page.setViewportSize({ width: 1366, height: 900 })

    // 3E) Role isolation: STUDENT blocked from both admin & supervisor counter routes
    await setCookie(page, tokStu)
    await page.goto(`${origin}/campus/counter/admin?section=study`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('إدارة المقر مخصصة للإدارة. ارجع إلى الاستقبال لخدمات حسابك.')).toBeVisible({ timeout: 15_000 })
    await page.goto(`${origin}/campus/counter/supervisor?section=lectures`, { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('مكتب المتابعة للمشرفين فقط. ارجع إلى الاستقبال لخدمات حسابك.')).toBeVisible({ timeout: 15_000 })

    expect(businessPosts).toEqual([])
  })
})
