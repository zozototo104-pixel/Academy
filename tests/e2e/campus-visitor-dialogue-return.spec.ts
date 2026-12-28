/**
 * Visitor Dialogue & Official Service Return Closure E2E.
 *
 * Proves on real Next.js standalone + isolated loopback PostgreSQL + local synthetic
 * understanding server (zero live AI providers, zero external network):
 *  1. Complete Visitor journey (Desktop 1366x900 & Mobile 390x844, Chromium & WebKit):
 *     General question -> verified answer from published catalog -> explicit click opens
 *     official service (/apply?program=..., /verify, /contact) -> close ("العودة للمقر") ->
 *     returns directly to the SAME staff member, SAME transcript, SAME options, and SAME
 *     conversationId for natural follow-up turns, with zero silent execution and zero
 *     real admissions created.
 *  2. Error & network interruption handling:
 *     In-dialogue network error retains prior transcript and recovers via explicit retry;
 *     service-return verification failure (503) fails closed and never bypasses identity checks.
 *  3. Strict identity-boundary revocation (zero private leakage):
 *     GUEST -> STUDENT login, STUDENT -> GUEST logout/DB session expiry, and
 *     STUDENT A -> STUDENT B account switch immediately invalidate prior context.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const configuredOrigin = process.env.VISITOR_RETURN_ORIGIN || 'http://127.0.0.1:3197'
const parsedOrigin = new URL(configuredOrigin)
const isLoopbackOrigin =
  ['http:', 'https:'].includes(parsedOrigin.protocol) &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(parsedOrigin.hostname) &&
  !parsedOrigin.username && !parsedOrigin.password &&
  parsedOrigin.pathname === '/' && !parsedOrigin.search && !parsedOrigin.hash
const origin = parsedOrigin.origin
const providerPort = Number(process.env.VISITOR_RETURN_PROVIDER_PORT || '3198')
const dbUrl = process.env.DATABASE_URL || ''
const screenshotDir = process.env.VISITOR_RETURN_SCREENSHOT_DIR || ''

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
  dbName === 'campus_visitor_return_fixture' &&
  process.env.DIRECT_URL === dbUrl

// These fixtures belong to a dedicated local runner, not deployed QA smoke suites.
const visitorReturnRequested = process.env.VISITOR_RETURN_ORIGIN !== undefined || dbName === 'campus_visitor_return_fixture'
test.skip(!visitorReturnRequested, 'Dedicated disposable loopback visitor return runner only')
if (visitorReturnRequested && !isLoopbackOrigin) throw new Error('Disposable loopback visitor return server required')

const db = new PrismaClient({ datasources: { db: { url: dbUrl } } })
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

type Step = Record<string, unknown> | 'compose'
const queued: Step[] = []
const providerErrors: string[] = []
const capturedPrompts: Array<Record<string, unknown>> = []
let provider: Server | null = null

function composeReply(prompt: string) {
  const frames = [...prompt.matchAll(/\[\[C([A-Za-z0-9]+):(\d+)\]\]([\s\S]*?)\[\[\/C\1:\2\]\]/g)]
  if (!frames.length) throw new Error('Missing verified fact frames')
  return {
    nonce: frames[0][1],
    parts: frames.map(([, , index, body]) => ({
      index: Number(index),
      text: 'بحسب السجل الرسمي ' + (body.match(/\{\{F\d+\}\}/g)?.join(' و') ?? ''),
    })),
  }
}

const salt = randomUUID().slice(0, 8)
const pubProgId = `vis-pub-${salt}`
const privProgAId = `vis-priva-${salt}`
const privProgBId = `vis-privb-${salt}`

const stuA = {
  id: `vis-stua-${salt}`,
  name: `طالب معزول أ ${salt}`,
  email: `vis-stua-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const stuB = {
  id: `vis-stub-${salt}`,
  name: `طالب معزول ب ${salt}`,
  email: `vis-stub-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

const tokA1 = randomBytes(24).toString('base64url')
const tokA2 = randomBytes(24).toString('base64url')
const tokB = randomBytes(24).toString('base64url')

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
  const promptIdx = capturedPrompts.length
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
  return { request, reply, prompt: capturedPrompts[promptIdx] }
}

test.beforeAll(async () => {
  if (!isLoopbackOrigin || !isLoopbackDb) throw new Error('Isolated loopback visitor return server and campus_visitor_return_fixture DB required')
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
      let body = ''
      for await (const chunk of req) body += chunk
      const messages = JSON.parse(body).messages as { role: string; content: string }[]
      const prompt = messages.filter((m) => m.role === 'user').at(-1)!.content
      const step = queued.shift()
      if (!step) throw new Error('Unexpected extra completion call')
      if (step !== 'compose') {
        try {
          capturedPrompts.push(JSON.parse(prompt) as Record<string, unknown>)
        } catch {
          capturedPrompts.push({ raw: prompt })
        }
      }
      const content = JSON.stringify(step === 'compose' ? composeReply(prompt) : step)
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
    } catch (err) {
      providerErrors.push(String(err))
      res.statusCode = 400
      res.end('{}')
    }
  })
  await new Promise<void>((resolve, reject) => provider!.once('error', reject).listen(providerPort, '127.0.0.1', resolve))

  await db.user.createMany({ data: [stuA, stuB] })
  await db.session.createMany({
    data: [
      { token: hashToken(tokA1), userId: stuA.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokA2), userId: stuA.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokB), userId: stuB.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ],
  })

  await db.program.createMany({
    data: [
      {
        id: pubProgId,
        slug: pubProgId,
        titleAr: `دبلوم القبول المفتوح ${salt}`,
        category: 'DIPLOMA',
        description: 'برنامج منشور ومتاح للزوار',
        semestersCount: 1,
        maxStudyDays: 120,
        price: 150,
        active: true,
        registrationStatus: 'OPEN',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
      {
        id: privProgAId,
        slug: privProgAId,
        titleAr: `برنامج خاص طالب أ ${salt}`,
        category: 'DIPLOMA',
        description: 'برنامج مغلق للطلاب فقط أ',
        semestersCount: 1,
        maxStudyDays: 120,
        price: 210,
        active: true,
        registrationStatus: 'CLOSED',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
      {
        id: privProgBId,
        slug: privProgBId,
        titleAr: `برنامج خاص طالب ب ${salt}`,
        category: 'DIPLOMA',
        description: 'برنامج مغلق للطلاب فقط ب',
        semestersCount: 1,
        maxStudyDays: 120,
        price: 220,
        active: true,
        registrationStatus: 'CLOSED',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
    ],
  })

  const appA = await db.admissionApplication.create({
    data: {
      reference: `VISA-${salt}`,
      userId: stuA.id,
      programId: privProgAId,
      status: 'APPROVED',
      supervisionMode: 'AI',
      fullName: stuA.name,
      email: stuA.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `برنامج خاص طالب أ ${salt}`,
    },
  })
  const appB = await db.admissionApplication.create({
    data: {
      reference: `VISB-${salt}`,
      userId: stuB.id,
      programId: privProgBId,
      status: 'APPROVED',
      supervisionMode: 'AI',
      fullName: stuB.name,
      email: stuB.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `برنامج خاص طالب ب ${salt}`,
    },
  })

  await db.enrollment.createMany({
    data: [
      { userId: stuA.id, programId: privProgAId, admissionId: appA.id, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY' },
      { userId: stuB.id, programId: privProgBId, admissionId: appB.id, status: 'ACTIVE', studyMode: 'AI_SELF_STUDY' },
    ],
  })
})

test.afterAll(async () => {
  provider?.closeAllConnections()
  provider?.close()
  await db.$disconnect()
})

test.describe.serial('Visitor Dialogue & Official Service Return Closure (Desktop & Mobile, Chromium & WebKit)', () => {
  test.beforeEach(async ({ page, context }) => {
    queued.length = 0
    providerErrors.length = 0
    capturedPrompts.length = 0
    await disableWebGL(page)
    await context.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(origin + '/') && !url.includes('/api/monitoring/csp')) return route.continue()
      return route.abort()
    })
  })

  test('1. Desktop Visitor full journey: published info -> /apply -> return to SAME staff & transcript -> follow-up -> /verify -> /contact -> follow-up (zero silent execution)', async ({ page }, info) => {
    await setCookie(page, null)
    await openReceptionDialogue(page)
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')
    const staffHeading = page.getByRole('heading', { name: 'مسؤولة الاستقبال', level: 2 })
    const beforeApps = await db.admissionApplication.count()

    // Step 1: General question answered from published catalog
    const qCatalog = 'شو في دبلومات مفتوحة حاليًا للي بدّه يقدّم؟'
    const rCatalog = await ask(
      page,
      qCatalog,
      tools({
        index: 1,
        text: qCatalog,
        polarity: 'positive',
        owner: 'public',
        scope: 'public',
        service: 'programs.catalog',
        parameters: { aspect: 'overview', categories: ['DIPLOMA'] },
      }),
      'compose',
    )
    expect(rCatalog.reply.outcome).toBe('answer')
    expect(rCatalog.reply.answer).toContain(`دبلوم القبول المفتوح ${salt}`)
    expect(rCatalog.reply.answer).not.toContain(`برنامج خاص طالب أ ${salt}`)
    const convId = rCatalog.request.conversationId
    expect(typeof convId).toBe('string')

    // Confirm options tab is available before opening service
    await page.getByRole('tab', { name: 'خيارات الموظف' }).click()
    await expect(page.getByRole('tab', { name: 'خيارات الموظف' })).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()

    // Step 2: Request registration -> confirmation_required (zero silent open), explicit click opens /apply
    const qApply = `بدي أفتح نموذج التقديم لبرنامج دبلوم القبول المفتوح ${salt}`
    const rApply = await ask(
      page,
      qApply,
      tools({ index: 1, text: qApply, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program', programmeRef: 'named' } }),
    )
    expect(rApply.request.conversationId).toBe(convId)
    expect(rApply.reply.outcome).toBe('confirmation_required')
    expect(rApply.reply.parts[0].actions[0].href).toBe(`/apply?program=${pubProgId}`)
    await expect(modal).toHaveCount(0)
    expect(await db.admissionApplication.count()).toBe(beforeApps)

    await log.getByRole('link', { name: rApply.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', `/apply?program=${pubProgId}`)
    await expect(frame.contentFrame().getByRole('heading', { name: 'تقديم طلب برنامج دراسي أو خدمة مهنية' })).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '01-visitor-apply-open')

    // Close service -> MUST return directly to SAME staff & SAME transcript WITHOUT reopening
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(staffHeading).toBeVisible()
    await expect(page.getByLabel('سؤال للدليل', { exact: true })).toHaveAttribute('placeholder', 'تابع بسؤال آخر…')
    await expect(log).toContainText(qCatalog)
    await expect(log).toContainText(`دبلوم القبول المفتوح ${salt}`)
    await expect(log).toContainText(qApply)
    await expect(page.getByRole('tab', { name: 'خيارات الموظف' })).toBeVisible()
    expect(await db.admissionApplication.count()).toBe(beforeApps)
    await capture(page, info, '02-visitor-returned-after-apply')

    // Step 3: Natural follow-up right after closing /apply -> Certificate Verification (/verify)
    const qVerify = 'وكيف أتحقق من صحة شهادة أكاديمية قبل التقديم؟'
    const rVerify = await ask(
      page,
      qVerify,
      tools({ index: 1, text: qVerify, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    expect(rVerify.request.conversationId).toBe(convId)
    expect(rVerify.reply.outcome).toBe('confirmation_required')
    expect(rVerify.reply.parts[0].actions[0].href).toBe('/verify')
    await expect(modal).toHaveCount(0)

    await log.getByRole('link', { name: rVerify.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/verify')
    await expect(frame.contentFrame().getByRole('heading', { name: 'التحقق من الشهادات' })).toBeVisible({ timeout: 20_000 })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(staffHeading).toBeVisible()
    await expect(log).toContainText(qCatalog)
    await expect(log).toContainText(qApply)
    await expect(log).toContainText(qVerify)

    // Step 4: Official Contact (/contact via open_support_contact)
    const qContact = 'بدي بيانات التواصل الرسمية مع الأكاديمية'
    const rContact = await ask(
      page,
      qContact,
      tools({ index: 1, text: qContact, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_support_contact' } }),
    )
    expect(rContact.request.conversationId).toBe(convId)
    expect(rContact.reply.outcome).toBe('confirmation_required')
    expect(rContact.reply.parts[0].actions[0].href).toBe('/contact')
    await expect(modal).toHaveCount(0)

    await log.getByRole('link', { name: rContact.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/contact')
    await expect(frame.contentFrame().getByRole('heading', { name: 'تواصل معنا' })).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '03-visitor-contact-open')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(staffHeading).toBeVisible()
    await expect(log).toContainText(qCatalog)
    await expect(log).toContainText(qVerify)
    await expect(log).toContainText(qContact)

    // Step 5: Final natural follow-up turn proves conversation context & identity stayed intact across all 3 services
    const qFollow = 'بأي صفة عم أتابع المحادثة الآن؟'
    const rFollow = await ask(
      page,
      qFollow,
      tools({ index: 1, text: qFollow, polarity: 'positive', owner: 'public', scope: 'public', service: 'account.context', parameters: { focus: 'identity' } }),
      'compose',
    )
    expect(rFollow.request.conversationId).toBe(convId)
    expect(rFollow.reply.answer).toContain('زائر بلا تسجيل دخول')
    expect(await db.admissionApplication.count()).toBe(beforeApps)
  })

  test('2. Error & interruption recovery + Mobile (390x844) Visitor return journey', async ({ page }, info) => {
    await setCookie(page, null)
    await openReceptionDialogue(page)
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')

    // 2A) Network interruption during /api/campus/talk keeps prior turns and allows safe retry
    const qFirst = 'شو في دبلومات مفتوحة حاليًا؟'
    const rFirst = await ask(
      page,
      qFirst,
      tools({
        index: 1,
        text: qFirst,
        polarity: 'positive',
        owner: 'public',
        scope: 'public',
        service: 'programs.catalog',
        parameters: { aspect: 'overview', categories: ['DIPLOMA'] },
      }),
      'compose',
    )
    const convId = rFirst.request.conversationId

    const qRetry = 'بدي أتحقق من شهادة بعد انقطاع الشبكة'
    await page.route('**/api/campus/talk', (route) => route.abort('failed'), { times: 1 })
    await page.getByLabel('سؤال للدليل', { exact: true }).fill(qRetry)
    await page.getByRole('button', { name: 'إرسال', exact: true }).click()
    await expect(log).toContainText(qFirst)
    await expect(log).toContainText('تعذّر التحقق من بيانات الأكاديمية الآن. جرّب مرة ثانية.')
    const retryBtn = log.getByRole('button', { name: 'أعد محاولة نفس السؤال' })
    await expect(retryBtn).toBeVisible()

    // Click explicit retry -> succeeds in the SAME conversation
    queued.push(tools({ index: 1, text: qRetry, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } }))
    const retryResPromise = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/campus/talk' && r.request().method() === 'POST',
      { timeout: 30_000 },
    )
    await retryBtn.click()
    const retryRes = await retryResPromise
    expect(retryRes.status()).toBe(200)
    expect((retryRes.request().postDataJSON() as Record<string, unknown>).conversationId).toBe(convId)
    const retryReply = await retryRes.json()
    expect(retryReply.parts[0].actions[0].href).toBe('/verify')

    // 2B) Return-from-service verification failure (503 on /api/campus/context) MUST fail closed (never bypass identity check!)
    await log.getByRole('link', { name: retryReply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/verify')
    await page.route('**/api/campus/context', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"unavailable"}' }), { times: 1 })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    // Stale conversation MUST be revoked on failed verification — never silently kept without verified identity
    await expect(page.getByText(qFirst)).toHaveCount(0)
    await expect(page.getByText(qRetry)).toHaveCount(0)

    // 2C) Mobile (390x844) full Visitor return & follow-up journey
    await page.setViewportSize({ width: 390, height: 844 })
    await openReceptionDialogue(page)
    const qMobCat = 'شو البرامج المفتوحة للتقديم من الهاتف؟'
    const rMobCat = await ask(
      page,
      qMobCat,
      tools({
        index: 1,
        text: qMobCat,
        polarity: 'positive',
        owner: 'public',
        scope: 'public',
        service: 'programs.catalog',
        parameters: { aspect: 'overview', categories: ['DIPLOMA'] },
      }),
      'compose',
    )
    const mobConvId = rMobCat.request.conversationId

    const qMobApply = `افتحلي نموذج التقديم لبرنامج دبلوم القبول المفتوح ${salt}`
    const rMobApply = await ask(
      page,
      qMobApply,
      tools({ index: 1, text: qMobApply, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'apply_program', programmeRef: 'named' } }),
    )
    await log.getByRole('link', { name: rMobApply.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', `/apply?program=${pubProgId}`)
    await expect(frame.contentFrame().getByRole('heading', { name: 'تقديم طلب برنامج دراسي أو خدمة مهنية' })).toBeVisible({ timeout: 20_000 })
    const openOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(openOverflow).toBeLessThanOrEqual(2)
    await capture(page, info, '04-visitor-mobile-apply')

    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'مسؤولة الاستقبال', level: 2 })).toBeVisible()
    await expect(log).toContainText(qMobCat)
    await expect(log).toContainText(qMobApply)
    const returnOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(returnOverflow).toBeLessThanOrEqual(2)
    await capture(page, info, '05-visitor-mobile-returned')

    const qMobFollow = 'افتحلي التواصل الرسمي مع الأكاديمية'
    const rMobFollow = await ask(
      page,
      qMobFollow,
      tools({ index: 1, text: qMobFollow, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_support_contact' } }),
    )
    expect(rMobFollow.request.conversationId).toBe(mobConvId)
    await page.setViewportSize({ width: 1366, height: 900 })
  })

  test('3. Identity transitions (login, session expiry/logout, account switch) immediately invalidate prior dialogue with zero private leakage', async ({ page }) => {
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')

    // 3A) GUEST -> STUDENT login while service is open MUST invalidate old GUEST context
    await setCookie(page, null)
    await openReceptionDialogue(page)
    const qGuest = 'سؤال زائر قبل تسجيل الدخول'
    const rGuest = await ask(
      page,
      qGuest,
      tools({ index: 1, text: qGuest, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    const guestConvId = rGuest.request.conversationId
    await log.getByRole('link', { name: rGuest.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/verify')
    await setCookie(page, tokA1)
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(page.getByText(qGuest)).toHaveCount(0)

    // Open Reception as Student A and confirm brand-new conversationId + private data loaded
    await page.getByRole('button', { name: /مسؤولة الاستقبال/ }).first().click()
    await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
    const qPrivA = 'اعرضلي البرامج الخاصة المرتبطة بحسابي أ'
    const rPrivA = await ask(
      page,
      qPrivA,
      tools({ index: 1, text: qPrivA, polarity: 'positive', owner: 'self', scope: 'account', service: 'account.context', parameters: { focus: 'programs' } }),
      'compose',
    )
    expect(rPrivA.request.conversationId).not.toBe(guestConvId)
    expect(rPrivA.reply.answer).toContain(`برنامج خاص طالب أ ${salt}`)
    expect(rPrivA.reply.answer).not.toContain(`برنامج خاص طالب ب ${salt}`)

    // 3B) STUDENT A -> GUEST via real DB session expiry while service is open MUST wipe all private Student A text
    const qOpenVerA = 'افتح التحقق من الشهادات من حساب طالب أ'
    const rOpenVerA = await ask(
      page,
      qOpenVerA,
      tools({ index: 1, text: qOpenVerA, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    await log.getByRole('link', { name: rOpenVerA.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/verify')

    // Expire Student A's session in PostgreSQL (server-side expiry!)
    await db.session.update({ where: { token: hashToken(tokA1) }, data: { expiresAt: new Date(Date.now() - 60_000) } })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(page.getByText(qPrivA)).toHaveCount(0)
    await expect(page.getByText(`برنامج خاص طالب أ ${salt}`)).toHaveCount(0)

    // Confirm campus is now clean GUEST with zero Student A info
    await page.getByRole('button', { name: /مسؤولة الاستقبال/ }).first().click()
    await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
    const qAfterExpiry = 'ما صفتي الحالية بعد انتهاء الجلسة؟'
    const rAfterExpiry = await ask(
      page,
      qAfterExpiry,
      tools({ index: 1, text: qAfterExpiry, polarity: 'positive', owner: 'public', scope: 'public', service: 'account.context', parameters: { focus: 'identity' } }),
      'compose',
    )
    expect(rAfterExpiry.request.conversationId).not.toBe(rPrivA.request.conversationId)
    expect(rAfterExpiry.reply.answer).toContain('زائر بلا تسجيل دخول')
    expect(rAfterExpiry.reply.answer).not.toContain(`برنامج خاص طالب أ ${salt}`)

    // 3C) STUDENT A -> STUDENT B account switch while service is open MUST wipe Student A private context completely
    await setCookie(page, tokA2)
    await openReceptionDialogue(page)
    const qPrivA2 = 'اعرضلي البرامج الخاصة بحسابي قبل تبديل الحساب'
    const rPrivA2 = await ask(
      page,
      qPrivA2,
      tools({ index: 1, text: qPrivA2, polarity: 'positive', owner: 'self', scope: 'account', service: 'account.context', parameters: { focus: 'programs' } }),
      'compose',
    )
    expect(rPrivA2.reply.answer).toContain(`برنامج خاص طالب أ ${salt}`)

    const qVerA2 = 'افتح التحقق قبل تبديل الحساب'
    const rVerA2 = await ask(
      page,
      qVerA2,
      tools({ index: 1, text: qVerA2, polarity: 'positive', owner: 'public', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    await log.getByRole('link', { name: rVerA2.reply.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await setCookie(page, tokB)
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText('جارٍ التحقق من الحساب…')).toHaveCount(0)
    await expect(page.getByText(qPrivA2)).toHaveCount(0)
    await expect(page.getByText(`برنامج خاص طالب أ ${salt}`)).toHaveCount(0)

    // Student B opens dialogue and sees ONLY Student B's program with a brand-new conversationId
    await page.getByRole('button', { name: /مسؤولة الاستقبال/ }).first().click()
    await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
    const qPrivB = 'ما البرامج الخاصة بحسابي ب؟'
    const rPrivB = await ask(
      page,
      qPrivB,
      tools({ index: 1, text: qPrivB, polarity: 'positive', owner: 'self', scope: 'account', service: 'account.context', parameters: { focus: 'programs' } }),
      'compose',
    )
    expect(rPrivB.request.conversationId).not.toBe(rPrivA2.request.conversationId)
    expect(rPrivB.reply.answer).toContain(`برنامج خاص طالب ب ${salt}`)
    expect(rPrivB.reply.answer).not.toContain(`برنامج خاص طالب أ ${salt}`)

    // Confirm zero mutations occurred across the entire suite
    expect(await db.paymentProof.count()).toBe(0)
    expect(await db.assignmentSubmission.count()).toBe(0)
    expect(await db.examAttempt.count()).toBe(0)
    expect(await db.supervisorChannelMessage.count()).toBe(0)
  })
})
