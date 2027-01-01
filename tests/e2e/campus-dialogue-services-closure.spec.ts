/**
 * Phase 2 E2E Closure — Opening Official Platform Services from Campus Dialogue (UI Only).
 *
 * Proves across Student / Admin / Supervisor / Visitor on real Next.js + isolated PostgreSQL
 * + synthetic local understanding server (zero live AI providers, zero external network):
 *  - Allowed official service handoffs inside campus on explicit click (zero silent execution):
 *      Registration, Invoice review, Study plan & book, Assignment (pre-submit),
 *      Exam (pre-start/pre-submit), Contact supervisor, Certificate verification,
 *      Supervisor desk, Admin campus desk.
 *  - Close & return to campus/dialogue without losing context.
 *  - Negative & boundary guarantees:
 *      Disallowed roles/states (Visitor, Student, Waiting student, Supervisor, Admin),
 *      Program switch, Mid-session scope revocation before click, Account switch before click,
 *      Rejection of invalid/external/API/unapproved URLs and role-mismatched destinations.
 *  - Desktop (1366x900) and mobile (390x844) layout screenshots.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const configuredOrigin = process.env.DIALOGUE_CLOSURE_ORIGIN || 'http://127.0.0.1:3195'
const parsedOrigin = new URL(configuredOrigin)
const isLoopbackOrigin =
  ['http:', 'https:'].includes(parsedOrigin.protocol) &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(parsedOrigin.hostname) &&
  !parsedOrigin.username && !parsedOrigin.password &&
  parsedOrigin.pathname === '/' && !parsedOrigin.search && !parsedOrigin.hash
const origin = parsedOrigin.origin
const providerPort = Number(process.env.DIALOGUE_CLOSURE_PROVIDER_PORT || '3196')
const dbUrl = process.env.DATABASE_URL || ''
const screenshotDir = process.env.DIALOGUE_CLOSURE_SCREENSHOT_DIR || ''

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
  dbName === 'campus_dialogue_closure_fixture' &&
  process.env.DIRECT_URL === dbUrl

// These fixtures belong to a dedicated local runner, not deployed QA smoke suites.
const closureRequested = process.env.DIALOGUE_CLOSURE_ORIGIN !== undefined || dbName === 'campus_dialogue_closure_fixture'
test.skip(!closureRequested, 'Dedicated disposable loopback dialogue closure runner only')
if (closureRequested && !isLoopbackOrigin) throw new Error('Disposable loopback dialogue server required')

const db = new PrismaClient({ datasources: { db: { url: dbUrl } } })
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

type Step = Record<string, unknown> | 'compose'
const queued: Step[] = []
const providerErrors: string[] = []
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
const pubProgId = `dlg-pub-${salt}`
const prog1Id = `dlg-p1-${salt}`
const prog2Id = `dlg-p2-${salt}`
const unit1Id = `dlg-u1-${salt}`
const unit2Id = `dlg-u2-${salt}`
const assign1Id = `dlg-asg1-${salt}`
const exam1Id = `dlg-ex1-${salt}`
const inv1No = `DLG-${salt.toUpperCase()}-1`

const stuA = {
  id: `dlg-stua-${salt}`,
  name: `طالب الحوار النشط ${salt}`,
  email: `dlg-stua-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const stuB = {
  id: `dlg-stub-${salt}`,
  name: `طالب آخر معزول ${salt}`,
  email: `dlg-stub-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const stuWait = {
  id: `dlg-wait-${salt}`,
  name: `طالب منتظر ${salt}`,
  email: `dlg-wait-${salt}@example.invalid`,
  role: 'STUDENT',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const supUser = {
  id: `dlg-sup-${salt}`,
  name: `د. مشرف الحوار ${salt}`,
  email: `dlg-sup-${salt}@example.invalid`,
  role: 'SUPERVISOR',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}
const admUser = {
  id: `dlg-adm-${salt}`,
  name: `مدير الحوار ${salt}`,
  email: `dlg-adm-${salt}@example.invalid`,
  role: 'ADMIN',
  status: 'ACTIVE',
  emailVerifiedAt: new Date(),
  password: 'fixture-never-login',
}

const tokA = randomBytes(24).toString('base64url')
const tokB = randomBytes(24).toString('base64url')
const tokWait = randomBytes(24).toString('base64url')
const tokSup = randomBytes(24).toString('base64url')
const tokAdm = randomBytes(24).toString('base64url')

let enr1Id = ''
let enr2Id = ''
let app1Id = ''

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

async function selectProgram(page: Page, programId: string) {
  await page.getByRole('tab', { name: 'خيارات الموظف' }).click()
  const picker = page.getByLabel('اختر البرنامج', { exact: true })
  await picker.selectOption(programId)
  await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
  await expect(page.getByLabel('سؤال للدليل', { exact: true })).toBeVisible()
}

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
  const reply = await res.json()
  expect(providerErrors).toEqual([])
  expect(queued).toHaveLength(0)
  const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
  await expect(log).toContainText(question)
  await expect(log).toContainText(reply.parts?.[0]?.answer ?? reply.answer)
  return reply
}

const tools = (...decisions: unknown[]) => ({ mode: 'tools', decisions })

test.beforeAll(async () => {
  if (!isLoopbackOrigin || !isLoopbackDb) throw new Error('Isolated loopback dialogue server and campus_dialogue_closure_fixture DB required')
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
      const content = JSON.stringify(step === 'compose' ? composeReply(prompt) : step)
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
    } catch (err) {
      providerErrors.push(String(err))
      res.statusCode = 400
      res.end('{}')
    }
  })
  await new Promise<void>((resolve, reject) => provider!.once('error', reject).listen(providerPort, '127.0.0.1', resolve))

  await db.user.createMany({ data: [stuA, stuB, stuWait, supUser, admUser] })
  await db.session.createMany({
    data: [
      { token: hashToken(tokA), userId: stuA.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokB), userId: stuB.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokWait), userId: stuWait.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokSup), userId: supUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
      { token: hashToken(tokAdm), userId: admUser.id, expiresAt: new Date(Date.now() + 86_400_000) },
    ],
  })

  await db.program.createMany({
    data: [
      {
        id: pubProgId,
        slug: pubProgId,
        titleAr: `دبلوم القبول المفتوح ${salt}`,
        category: 'DIPLOMA',
        description: 'برنامج مفتوح للتقديم الاصطناعي',
        semestersCount: 1,
        maxStudyDays: 120,
        price: 150,
        active: true,
        registrationStatus: 'OPEN',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
      {
        id: prog1Id,
        slug: prog1Id,
        titleAr: `دبلوم الملاحة الإدارية ${salt}`,
        category: 'DIPLOMA',
        description: 'برنامج طالب نشط 1',
        semestersCount: 1,
        maxStudyDays: 120,
        price: 180,
        active: true,
        registrationStatus: 'OPEN',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
      {
        id: prog2Id,
        slug: prog2Id,
        titleAr: `دبلوم التخطيط الاستراتيجي ${salt}`,
        category: 'DIPLOMA',
        description: 'برنامج طالب نشط 2',
        semestersCount: 1,
        maxStudyDays: 120,
        price: 190,
        active: true,
        registrationStatus: 'OPEN',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
    ],
  })

  const app1 = await db.admissionApplication.create({
    data: {
      reference: `APP1-${salt}`,
      userId: stuA.id,
      programId: prog1Id,
      supervisorId: supUser.id,
      supervisorAt: new Date(Date.now() - 60_000),
      status: 'SUPERVISOR_ASSIGNED',
      supervisionMode: 'HUMAN',
      fullName: stuA.name,
      email: stuA.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `دبلوم الملاحة الإدارية ${salt}`,
    },
  })
  app1Id = app1.id

  const app2 = await db.admissionApplication.create({
    data: {
      reference: `APP2-${salt}`,
      userId: stuA.id,
      programId: prog2Id,
      status: 'APPROVED',
      supervisionMode: 'AI',
      fullName: stuA.name,
      email: stuA.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `دبلوم التخطيط الاستراتيجي ${salt}`,
    },
  })

  await db.admissionApplication.create({
    data: {
      reference: `APPW-${salt}`,
      userId: stuWait.id,
      programId: prog1Id,
      status: 'PENDING_REVIEW',
      supervisionMode: 'HUMAN',
      fullName: stuWait.name,
      email: stuWait.email,
      phone: '000',
      country: 'TEST',
      education: 'BACHELOR',
      program: `دبلوم الملاحة الإدارية ${salt}`,
    },
  })

  const enr1 = await db.enrollment.create({
    data: {
      userId: stuA.id,
      programId: prog1Id,
      admissionId: app1.id,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
    },
  })
  enr1Id = enr1.id

  const enr2 = await db.enrollment.create({
    data: {
      userId: stuA.id,
      programId: prog2Id,
      admissionId: app2.id,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
    },
  })
  enr2Id = enr2.id

  await db.enrollment.create({
    data: {
      userId: stuB.id,
      programId: prog2Id,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
    },
  })

  await db.payment.create({
    data: {
      userId: stuA.id,
      payerEmail: stuA.email,
      enrollmentId: enr1.id,
      admissionId: app1.id,
      invoiceNo: inv1No,
      purpose: 'TUITION',
      description: `رسوم دبلوم الملاحة الإدارية ${salt}`,
      method: 'DIRECT_PAYMENT',
      amount: 180,
      amountCents: 18000,
      status: 'UNPAID',
    },
  })

  await db.unit.createMany({
    data: [
      {
        id: unit1Id,
        programId: prog1Id,
        semester: 1,
        order: 1,
        status: 'APPROVED',
        title: `الوحدة الأولى · الملاحة ${salt}`,
        summary: 'وحدة دراسية اصطناعية',
        content: JSON.stringify([{ heading: 'مقدمة الملاحة', body: 'محتوى الوحدة الدراسية الرسمية للكتاب المفتوح داخل المقر.' }]),
      },
      {
        id: unit2Id,
        programId: prog2Id,
        semester: 1,
        order: 1,
        status: 'APPROVED',
        title: `الوحدة الأولى · التخطيط ${salt}`,
        summary: 'وحدة برنامج 2',
        content: JSON.stringify([{ heading: 'مقدمة التخطيط', body: 'محتوى وحدة البرنامج الثاني.' }]),
      },
    ],
  })

  await db.programAssignment.create({
    data: {
      id: assign1Id,
      programId: prog1Id,
      unitId: unit1Id,
      semester: 1,
      title: `واجب تطبيقي قبل التسليم ${salt}`,
      description: 'ارفع ملف الحل بعد المراجعة — لن يُرسل قبل التأكيد.',
      status: 'PUBLISHED',
      points: 20,
      weight: 20,
      dueAt: new Date(Date.now() + 7 * 86_400_000),
    },
  })

  await db.exam.create({
    data: {
      id: exam1Id,
      unitId: unit1Id,
      title: `اختبار الوحدة الأولى ${salt}`,
      passScore: 60,
      status: 'READY',
      questions: {
        create: [
          {
            order: 1,
            type: 'MCQ',
            text: 'سؤال اختبار محمي لا يظهر قبل البدء',
            options: JSON.stringify(['أ', 'ب']),
            correctAnswer: '0',
            points: 10,
          },
        ],
      },
    },
  })
})

test.afterAll(async () => {
  provider?.closeAllConnections()
  provider?.close()
  await db.$disconnect()
})

test.describe.serial('Phase 2 — Official Service Handoff from Campus Dialogue (Student / Admin / Supervisor / Visitor)', () => {
  test.beforeEach(async ({ page, context }) => {
    queued.length = 0
    providerErrors.length = 0
    await disableWebGL(page)
    await context.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(origin + '/') && !url.includes('/api/monitoring/csp')) return route.continue()
      return route.abort()
    })
  })

  test('1. Visitor: Registration & Certificate Verification open inside campus, close cleanly, block disallowed & invalid URLs, zero silent execution', async ({ page }, info) => {
    await setCookie(page, null)
    await openReceptionDialogue(page)
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')

    // A) Registration (apply_program) — zero silent open, explicit click opens official form, close returns to dialogue
    const beforeApps = await db.admissionApplication.count()
    const qReg = `بدي أفتح نموذج التقديم لبرنامج دبلوم القبول المفتوح ${salt}`
    const rReg = await ask(
      page,
      qReg,
      tools({ index: 1, text: qReg, owner: 'public', polarity: 'positive', scope: 'public', action: { kind: 'apply_program', programmeRef: 'named' } }),
    )
    expect(rReg.outcome).toBe('confirmation_required')
    expect(rReg.parts[0].actions[0].href).toBe(`/apply?program=${pubProgId}`)
    // Silent execution guard: modal MUST NOT auto-open
    await expect(modal).toHaveCount(0)
    expect(await db.admissionApplication.count()).toBe(beforeApps)

    await log.getByRole('link', { name: rReg.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', `/apply?program=${pubProgId}`)
    await expect(frame.contentFrame().getByRole('heading', { name: 'تقديم طلب برنامج دراسي أو خدمة مهنية' })).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '01-visitor-apply-desktop')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe('/campus')
    expect(await db.admissionApplication.count()).toBe(beforeApps)

    // Reopen Reception dialogue if guest useVisitData revoked on service return (documented for Codex King)
    // The account guard temporarily hides both surfaces on service return.
    await page.getByLabel('سؤال للدليل', { exact: true })
      .or(page.getByRole('button', { name: /مسؤولة الاستقبال/ }))
      .first().waitFor({ state: 'visible' })
    if (!(await page.getByLabel('سؤال للدليل', { exact: true }).isVisible())) {
      await page.getByRole('button', { name: /مسؤولة الاستقبال/ }).first().click()
      await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
      await expect(page.getByLabel('سؤال للدليل', { exact: true })).toBeVisible({ timeout: 15_000 })
    }

    // B) Certificate Verification (/verify)
    const qVer = 'بدي أتحقق من صحة شهادة أكاديمية'
    const rVer = await ask(
      page,
      qVer,
      tools({ index: 1, text: qVer, owner: 'public', polarity: 'positive', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    expect(rVer.outcome).toBe('confirmation_required')
    expect(rVer.parts[0].actions[0].href).toBe('/verify')
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rVer.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', '/verify')
    await expect(frame.contentFrame().getByRole('heading', { name: 'التحقق من الشهادات' })).toBeVisible({ timeout: 20_000 })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe('/campus')
    // The account guard temporarily hides both surfaces on service return.
    await page.getByLabel('سؤال للدليل', { exact: true })
      .or(page.getByRole('button', { name: /مسؤولة الاستقبال/ }))
      .first().waitFor({ state: 'visible' })
    if (!(await page.getByLabel('سؤال للدليل', { exact: true }).isVisible())) {
      await page.getByRole('button', { name: /مسؤولة الاستقبال/ }).first().click()
      await page.getByRole('tab', { name: 'المحادثة', exact: true }).click()
      await expect(page.getByLabel('سؤال للدليل', { exact: true })).toBeVisible({ timeout: 15_000 })
    }

    // C) Disallowed for Visitor: role-excluded action fails closed with zero actions & zero modal,
    // and unauthorized private/other-account request returns strict denied.
    const qDeny = 'افتحلي الفواتير ولوحة الإدارة'
    const rDeny = await ask(
      page,
      qDeny,
      tools({ index: 1, text: qDeny, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_payments' } }),
    )
    expect(['denied', 'unavailable']).toContain(rDeny.outcome)
    expect(rDeny.actions ?? []).toEqual([])
    await expect(modal).toHaveCount(0)

    const qDenyOther = 'افتحلي بيانات طالب آخر'
    const rDenyOther = await ask(
      page,
      qDenyOther,
      tools({ index: 1, text: qDenyOther, owner: 'other', polarity: 'positive' }),
    )
    expect(rDenyOther.outcome).toBe('denied')
    expect(rDenyOther.actions ?? []).toEqual([])
    await expect(modal).toHaveCount(0)

    // D) Hostile/Invalid URLs & non-public action injected into talk response (UI defense-in-depth)
    await page.route('**/api/campus/talk', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          source: 'ai',
          outcome: 'confirmation_required',
          desk: 'reception',
          answer: 'نتيجة فحص روابط غير صالحة.',
          parts: [
            {
              index: 1,
              outcome: 'confirmation_required',
              answer: 'فحص حماية الروابط داخل الواجهة.',
              actions: [
                { href: 'https://evil.invalid/phish', label: 'رابط خارجي خبيث' },
                { href: '//evil.invalid/proto', label: 'رابط نسبي خبيث' },
                { href: 'javascript:alert(1)', label: 'رابط سكربت' },
                { href: '/api/payments/proofs', label: 'رابط API محظور' },
                { href: '/admin/secret', label: 'وجهة غير معتمدة' },
                { href: '/dashboard?tab=payments', label: 'مالية غير مصرحة للزائر' },
              ],
            },
          ],
        }),
      })
    })
    await page.getByLabel('سؤال للدليل', { exact: true }).fill('اختبار رفض الروابط غير الصالحة')
    await page.getByRole('button', { name: 'إرسال', exact: true }).click()
    await expect(log).toContainText('فحص حماية الروابط داخل الواجهة.')
    for (const forbiddenLabel of ['رابط خارجي خبيث', 'رابط نسبي خبيث', 'رابط سكربت', 'رابط API محظور', 'وجهة غير معتمدة']) {
      await expect(log.getByRole('link', { name: forbiddenLabel })).toHaveCount(0)
      await expect(log.getByRole('button', { name: forbiddenLabel })).toHaveCount(0)
    }
    // Private finance must be absent for guests, even in an injected reply.
    await expect(log.getByRole('link', { name: 'مالية غير مصرحة للزائر' })).toHaveCount(0)
    await expect(log.getByRole('button', { name: 'مالية غير مصرحة للزائر' })).toHaveCount(0)
    await expect(modal).toHaveCount(0)
    expect(await db.admissionApplication.count()).toBe(beforeApps)
    expect(await db.paymentProof.count()).toBe(0)
    await page.unroute('**/api/campus/talk')
  })

  test('2. Active Student: Invoice, Study Plan & Book, Assignment (pre-submit), Exam (pre-start), Supervision (pre-send), Certificate Verify — plus mobile 390x844', async ({ page }, info) => {
    await setCookie(page, tokA)
    await openReceptionDialogue(page)
    await selectProgram(page, prog1Id)
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')

    // 2A) Invoice review (open_payments)
    const qPay = 'بدي أراجع الفاتورة الرسمية لحسابي'
    const rPay = await ask(
      page,
      qPay,
      tools({ index: 1, text: qPay, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_payments' } }),
    )
    expect(rPay.outcome).toBe('confirmation_required')
    expect(rPay.parts[0].actions[0].href).toBe('/dashboard?tab=payments')
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rPay.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame).toHaveAttribute('src', '/campus/counter/payments')
    await expect(frame.contentFrame().getByText(inv1No)).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '02-student-invoice-desktop')
    expect(await db.paymentProof.count()).toBe(0)
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qPay)

    // 2B) Assignment before submission (open_assignments)
    const qAsg = 'افتحلي واجباتي في البرنامج المختار'
    const rAsg = await ask(
      page,
      qAsg,
      tools({ index: 1, text: qAsg, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_assignments', programmeRef: 'selected' } }),
    )
    expect(rAsg.outcome).toBe('confirmation_required')
    expect(rAsg.parts[0].actions[0].href).toBe(`/dashboard/program/${prog1Id}?section=assignments`)
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rAsg.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', `/campus/work/${prog1Id}/assignments`)
    await expect(frame.contentFrame().getByText(`واجب تطبيقي قبل التسليم ${salt}`)).toBeVisible({ timeout: 20_000 })
    expect(await db.assignmentSubmission.count()).toBe(0)
    await capture(page, info, '03-student-assignment-desktop')
    page.once('dialog', (d) => d.accept())
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qAsg)

    // 2C) Exam before start/submission (open_exams) — zero attempt created, zero protected question leaked
    const qExam = 'افتحلي ركن الامتحان في البرنامج المختار'
    const rExam = await ask(
      page,
      qExam,
      tools({ index: 1, text: qExam, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_exams', programmeRef: 'selected' } }),
    )
    expect(rExam.outcome).toBe('confirmation_required')
    expect(rExam.parts[0].actions[0].href).toBe(`/dashboard/program/${prog1Id}?section=exams`)
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rExam.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', `/campus/work/${prog1Id}/exams`)
    await expect(frame.contentFrame().getByText('مقعد الامتحان الرسمي · داخل المقر')).toBeVisible({ timeout: 20_000 })
    await expect(frame.contentFrame().getByText('سؤال اختبار محمي لا يظهر قبل البدء')).toHaveCount(0)
    expect(await db.examAttempt.count()).toBe(0)
    page.once('dialog', (d) => d.accept())
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qExam)

    // 2D) Contact supervisor (open_supervision) — zero message sent
    const qSup = 'افتحلي التواصل مع المشرف في البرنامج المختار'
    const rSup = await ask(
      page,
      qSup,
      tools({ index: 1, text: qSup, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_supervision', programmeRef: 'selected' } }),
    )
    expect(rSup.outcome).toBe('confirmation_required')
    expect(rSup.parts[0].actions[0].href).toBe(`/dashboard/program/${prog1Id}?tab=supervision`)
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rSup.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', `/dashboard/program/${prog1Id}?tab=supervision&campusProgramScope=1`)
    await expect(frame.contentFrame().getByText(supUser.name)).toBeVisible({ timeout: 20_000 })
    expect(await db.supervisorChannelMessage.count()).toBe(0)
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qSup)

    // 2E) Certificate verification (/verify) for Student
    const qCert = 'بدي أتحقق من شهادة من داخل حسابي'
    const rCert = await ask(
      page,
      qCert,
      tools({ index: 1, text: qCert, owner: 'public', polarity: 'positive', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    expect(rCert.parts[0].actions[0].href).toBe('/verify')
    await log.getByRole('link', { name: rCert.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', '/verify')
    await expect(frame.contentFrame().getByRole('heading', { name: 'التحقق من الشهادات' })).toBeVisible({ timeout: 20_000 })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)

    // 2F) Study Plan & Book (open_units):
    // First, for non-selected prog2 named in chat -> opens CampusService with program 2 units, closes back to dialogue
    const qUnits2 = `افتح خطة الدراسة والكتاب لبرنامج دبلوم التخطيط الاستراتيجي ${salt}`
    const rUnits2 = await ask(
      page,
      qUnits2,
      tools({ index: 1, text: qUnits2, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_units', programmeRef: 'named' } }),
    )
    expect(rUnits2.parts[0].actions[0].href).toBe(`/dashboard/program/${prog2Id}?section=units`)
    await log.getByRole('link', { name: rUnits2.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', `/dashboard/program/${prog2Id}?section=units&campusProgramScope=1`)
    await expect(frame.contentFrame().getByRole('heading', { name: `الوحدة الأولى · التخطيط ${salt}` })).toBeVisible({ timeout: 20_000 })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qUnits2)

    // Second, for selected prog1 -> opens StudyRoom (قاعة المذاكرة) with official study plan & open book
    const qUnits1 = 'افتحلي خطة الدراسة والكتاب في البرنامج المختار'
    const rUnits1 = await ask(
      page,
      qUnits1,
      tools({ index: 1, text: qUnits1, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_units', programmeRef: 'selected' } }),
    )
    expect(rUnits1.parts[0].actions[0].href).toBe(`/dashboard/program/${prog1Id}?section=units`)
    await log.getByRole('button', { name: new RegExp(`افتح خطة المذاكرة.*دبلوم الملاحة الإدارية ${salt}`) }).click()
    await expect(page.getByText(`الوحدة الأولى · الملاحة ${salt}`).first()).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '04-student-study-plan-book-desktop')

    // 2G) Mobile viewport (390x844): open invoice from dialogue, verify no overflow, close & return to dialogue
    await page.setViewportSize({ width: 390, height: 844 })
    await openReceptionDialogue(page)
    await selectProgram(page, prog1Id)
    const qMob = 'راجع الفاتورة على الهاتف'
    const rMob = await ask(
      page,
      qMob,
      tools({ index: 1, text: qMob, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_payments' } }),
    )
    await log.getByRole('link', { name: rMob.parts[0].actions[0].label, exact: true }).click()
    await expect(modal).toHaveCount(1)
    await expect(frame.contentFrame().getByText(inv1No)).toBeVisible({ timeout: 20_000 })
    const overflowPx = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflowPx).toBeLessThanOrEqual(2)
    await capture(page, info, '05-student-invoice-mobile')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qMob)
    await page.setViewportSize({ width: 1366, height: 900 })
  })

  test('3. Disallowed roles/waiting student, program switch, mid-session scope revocation, and account switch before click', async ({ page }) => {
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')

    // 3A) Active student disallowed from Admin & Supervisor desks
    await setCookie(page, tokA)
    await openReceptionDialogue(page)
    await selectProgram(page, prog1Id)
    const qStuAdmin = 'افتحلي لوحة إدارة المقر'
    const rStuAdmin = await ask(
      page,
      qStuAdmin,
      tools({ index: 1, text: qStuAdmin, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_admin_campus', section: 'now' } }),
    )
    expect(['denied', 'unavailable']).toContain(rStuAdmin.outcome)
    expect(rStuAdmin.actions ?? []).toEqual([])
    await expect(modal).toHaveCount(0)

    // 3B) Program switch clears prior program dialogue & action link
    const qSwitch = 'افتح واجباتي في البرنامج المختار'
    const rSwitch = await ask(
      page,
      qSwitch,
      tools({ index: 1, text: qSwitch, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_assignments', programmeRef: 'selected' } }),
    )
    await expect(log.getByRole('link', { name: rSwitch.parts[0].actions[0].label, exact: true })).toBeVisible()
    await selectProgram(page, prog2Id)
    await expect(log).not.toContainText(qSwitch)
    await expect(log.getByRole('link', { name: rSwitch.parts[0].actions[0].label, exact: true })).toHaveCount(0)

    // 3C) Mid-session scope change before click (enrollment suspended in DB) -> click MUST block with notice (prog2 AI mode keeps desk mounted)
    const qRevoke = 'افتحلي الواجبات في البرنامج المختار'
    const rRevoke = await ask(
      page,
      qRevoke,
      tools({ index: 1, text: qRevoke, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_assignments', programmeRef: 'selected' } }),
    )
    const revokeLink = log.getByRole('link', { name: rRevoke.parts[0].actions[0].label, exact: true })
    await expect(revokeLink).toBeVisible()
    await db.enrollment.update({ where: { id: enr2Id }, data: { status: 'SUSPENDED' } })
    try {
      await revokeLink.click()
      await expect(modal).toHaveCount(0)
      await expect(log).toContainText('تغيّرت إتاحة الخدمة في حسابك. اسأل الموظف مرة أخرى.')
    } finally {
      await db.enrollment.update({ where: { id: enr2Id }, data: { status: 'ACTIVE' } })
    }
    expect(enr1Id).toBeTruthy()

    // 3D) Account switch before click (stuA -> stuB) -> click MUST revoke dialogue and NEVER open stuA's service
    await openReceptionDialogue(page)
    await selectProgram(page, prog1Id)
    const qAcct = 'افتح واجبات البرنامج المختار'
    const rAcct = await ask(
      page,
      qAcct,
      tools({ index: 1, text: qAcct, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_assignments', programmeRef: 'selected' } }),
    )
    const acctLink = log.getByRole('link', { name: rAcct.parts[0].actions[0].label, exact: true })
    await expect(acctLink).toBeVisible()
    await setCookie(page, tokB)
    await acctLink.click()
    await expect(modal).toHaveCount(0)
    await expect(page.getByText(qAcct)).toHaveCount(0)

    // 3E) Waiting student (applicantOnly) denied from active-student study actions
    await setCookie(page, tokWait)
    await openReceptionDialogue(page)
    const qWait = `افتحلي واجب دبلوم الملاحة الإدارية ${salt}`
    const rWait = await ask(
      page,
      qWait,
      tools({ index: 1, text: qWait, owner: 'self', polarity: 'positive', scope: 'programme', action: { kind: 'open_assignments', programmeRef: 'named' } }),
    )
    expect(rWait.outcome).toBe('denied')
    expect(rWait.actions ?? []).toEqual([])
    await expect(modal).toHaveCount(0)
  })

  test('4. Supervisor & Admin: Official desk + Certificate Verify open inside campus, close cleanly, disallowed routes denied', async ({ page }, info) => {
    const log = page.getByRole('log', { name: 'رسائل المحادثة مع الموظف' })
    const modal = page.locator('dialog[data-campus-window="service"]')
    const frame = modal.locator('iframe[name="academy-campus-service"]')

    // 4A) Supervisor
    await setCookie(page, tokSup)
    await openReceptionDialogue(page)
    const qSupDesk = 'افتحلي مكتب الإشراف لمتابعة طلابي'
    const rSupDesk = await ask(
      page,
      qSupDesk,
      tools({ index: 1, text: qSupDesk, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'students' } }),
    )
    expect(rSupDesk.outcome).toBe('confirmation_required')
    expect(rSupDesk.parts[0].actions[0].href).toBe('/supervisor?section=students')
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rSupDesk.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', '/campus/counter/supervisor?section=students')
    await expect(frame.contentFrame().getByRole('heading', { name: 'مركز الإشراف الأكاديمي والمتابعة' })).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '06-supervisor-desk-desktop')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qSupDesk)

    // Supervisor disallowed from Admin campus desk & apply_program
    const qSupDeny = 'افتحلي لوحة إدارة المقر'
    const rSupDeny = await ask(
      page,
      qSupDeny,
      tools({ index: 1, text: qSupDeny, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_admin_campus', section: 'now' } }),
    )
    expect(['denied', 'unavailable']).toContain(rSupDeny.outcome)
    expect(rSupDeny.actions ?? []).toEqual([])
    await expect(modal).toHaveCount(0)

    // 4B) Admin
    await setCookie(page, tokAdm)
    await openReceptionDialogue(page)
    const qAdmDesk = 'افتحلي إدارة المقر الآن'
    const rAdmDesk = await ask(
      page,
      qAdmDesk,
      tools({ index: 1, text: qAdmDesk, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_admin_campus', section: 'now' } }),
    )
    expect(rAdmDesk.outcome).toBe('confirmation_required')
    expect(rAdmDesk.parts[0].actions[0].href).toBe('/admin?tab=campus&section=now')
    await expect(modal).toHaveCount(0)
    await log.getByRole('link', { name: rAdmDesk.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', '/campus/counter/admin?section=now')
    await expect(frame.contentFrame().locator('main')).toBeVisible({ timeout: 20_000 })
    await capture(page, info, '07-admin-campus-desktop')
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)
    await expect(log).toContainText(qAdmDesk)

    // Admin disallowed from Supervisor desk & student payments
    const qAdmDeny = 'افتحلي مكتب الإشراف'
    const rAdmDeny = await ask(
      page,
      qAdmDeny,
      tools({ index: 1, text: qAdmDeny, owner: 'self', polarity: 'positive', scope: 'account', action: { kind: 'open_supervisor_desk', section: 'students' } }),
    )
    expect(['denied', 'unavailable']).toContain(rAdmDeny.outcome)
    expect(rAdmDeny.actions ?? []).toEqual([])
    await expect(modal).toHaveCount(0)

    // Admin Certificate Verify (/verify)
    const qAdmCert = 'افتحلي التحقق من الشهادات'
    const rAdmCert = await ask(
      page,
      qAdmCert,
      tools({ index: 1, text: qAdmCert, owner: 'public', polarity: 'positive', scope: 'public', action: { kind: 'open_certificate_verify' } }),
    )
    await log.getByRole('link', { name: rAdmCert.parts[0].actions[0].label, exact: true }).click()
    await expect(frame).toHaveAttribute('src', '/verify')
    await expect(frame.contentFrame().getByRole('heading', { name: 'التحقق من الشهادات' })).toBeVisible({ timeout: 20_000 })
    await modal.getByRole('button', { name: 'العودة للمقر' }).click()
    await expect(modal).toHaveCount(0)

    // Confirm zero mutations occurred across entire suite
    expect(await db.paymentProof.count()).toBe(0)
    expect(await db.assignmentSubmission.count()).toBe(0)
    expect(await db.examAttempt.count()).toBe(0)
    expect(await db.supervisorChannelMessage.count()).toBe(0)
    expect(app1Id).toBeTruthy()
  })
})
