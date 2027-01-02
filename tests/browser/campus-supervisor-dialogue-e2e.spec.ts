import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'

const origin = process.env.CAMPUS_SUPERVISOR_E2E_ORIGIN || 'http://127.0.0.1:3258'
const providerPort = Number(process.env.CAMPUS_SUPERVISOR_E2E_PROVIDER_PORT || '3259')
const dbUrl = process.env.DATABASE_URL || ''

const db = new PrismaClient({ datasources: { db: { url: dbUrl } } })

const programAId = randomUUID()
const programBId = randomUUID()
const programATitle = 'دبلوم الإدارة التطبيقية'
const programBTitle = 'دبلوم القيادة التربوية'

const supAssignedId = randomUUID()
const supUnassignedId = randomUUID()
const student1Id = randomUUID()
const student2Id = randomUUID()

const tokens = {
  supAssigned: randomUUID(),
  supUnassigned: randomUUID(),
  student1: randomUUID(),
  student2: randomUUID(),
}

const slot1 = new Date(Math.ceil(Date.now() / 60000) * 60000 + 2 * 3600_000).toISOString()
const slot2 = new Date(Math.ceil(Date.now() / 60000) * 60000 + 4 * 3600_000).toISOString()
const slot3 = new Date(Math.ceil(Date.now() / 60000) * 60000 + 6 * 3600_000).toISOString()

let admission1Id = ''
let admission2Id = ''
let providerServer: Server | null = null
let ready = false

function officeLineId(visitor: string, host: string, scope: string, reference: string) {
  return createHash('sha256')
    .update(JSON.stringify([visitor, host, scope, reference]))
    .digest('hex')
}

function buildSyntheticProviderResponse(system: string, userText: string): string {
  if (system.includes('عقل فهم واحد مشترك')) {
    const parsed = JSON.parse(userText) as { question?: string }
    const question = parsed.question || ''

    if (question.includes('كم طلب موعد معلق عندي') && question.includes('افتحلي المكتب المباشر لمراجعة الموعد')) {
      return JSON.stringify({
        mode: 'tools',
        decisions: [
          {
            index: 1,
            text: 'كم طلب موعد معلق عندي',
            polarity: 'positive',
            owner: 'self',
            service: 'supervisor.students',
            scope: 'account',
            field: 'pendingOfficeRequests',
            counterScope: { topic: 'office_request', state: 'pending', period: null },
          },
          {
            index: 1,
            text: 'افتحلي المكتب المباشر لمراجعة الموعد',
            polarity: 'positive',
            owner: 'self',
            scope: 'account',
            action: { kind: 'open_supervisor_desk', section: 'office' },
          },
        ],
      })
    }

    if (question.includes('كم طلب موعد معلق عندي') && question.includes('افتحلي الموعد العام')) {
      return JSON.stringify({
        mode: 'tools',
        decisions: [
          {
            index: 1,
            text: 'كم طلب موعد معلق عندي',
            polarity: 'positive',
            owner: 'self',
            service: 'supervisor.students',
            scope: 'account',
            field: 'pendingOfficeRequests',
            counterScope: { topic: 'office_request', state: 'pending', period: null },
          },
          {
            index: 1,
            text: 'افتحلي الموعد العام',
            polarity: 'positive',
            owner: 'self',
            scope: 'account',
            action: { kind: 'open_supervisor_desk', section: 'office' },
          },
        ],
      })
    }

    if (question.includes('كم طلب موعد معلق عندي') && question.includes('افتح المكتب المباشر وطلابي والمتابعة')) {
      return JSON.stringify({
        mode: 'tools',
        decisions: [
          {
            index: 1,
            text: 'كم طلب موعد معلق عندي',
            polarity: 'positive',
            owner: 'self',
            service: 'supervisor.students',
            scope: 'account',
            field: 'pendingOfficeRequests',
            counterScope: { topic: 'office_request', state: 'pending', period: null },
          },
          {
            index: 1,
            text: 'افتح المكتب المباشر وطلابي والمتابعة',
            polarity: 'positive',
            owner: 'self',
            scope: 'account',
            action: { kind: 'open_supervisor_desk', section: 'office' },
          },
        ],
      })
    }

    return JSON.stringify({
      mode: 'clarification',
      reply: 'حدّد هل تريد مراجعة مواعيد الإشراف أم قسمًا آخر في مكتب المشرف؟',
    })
  }

  return 'تفضّل التفاصيل الرسمية من سجل الأكاديمية كما ظهرت في التحقق أعلاه.'
}

async function startSyntheticProvider(): Promise<Server> {
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<{ role: string; content: string }>
        }
        const system = body.messages?.find(m => m.role === 'system')?.content || ''
        const userMsg = body.messages?.filter(m => m.role === 'user').at(-1)?.content || ''
        const content = buildSyntheticProviderResponse(system, userMsg)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'chatcmpl-local-supervisor-fixture',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          }),
        )
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'bad local fixture request' }))
      }
    })
  })
  await new Promise<void>(resolve => srv.listen(providerPort, '127.0.0.1', () => resolve()))
  return srv
}

function projectContextOptions(info: TestInfo) {
  return {
    viewport: info.project.use.viewport,
    hasTouch: Boolean(info.project.use.hasTouch),
    isMobile: Boolean(info.project.use.isMobile),
    timezoneId: 'UTC',
  }
}

async function assertVisibleBox(locator: Locator, label: string, minWidth = 20, minHeight = 12) {
  await expect(locator, `${label} must be visible`).toBeVisible({ timeout: 20_000 })
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  expect(box, `${label} must have a non-null bounding box`).not.toBeNull()
  expect(box!.width, `${label} width >= ${minWidth}`).toBeGreaterThanOrEqual(minWidth)
  expect(box!.height, `${label} height >= ${minHeight}`).toBeGreaterThanOrEqual(minHeight)
}

async function loginAs(page: Page, token: string) {
  await page.context().addCookies([{ name: 'aact_session', url: origin, httpOnly: true, value: token }])
  await page.route('**/*', route => {
    const reqOrigin = new URL(route.request().url()).origin
    return reqOrigin === origin ? route.continue() : route.abort()
  })
}

async function postOffice(page: Page, action: string, id = '', time = slot1) {
  return page.request.post(`${origin}/api/campus/office`, {
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    data: { action, id, time, tab: randomUUID(), view: 'campus' },
  })
}

const press = (el: Locator, info: TestInfo) => (info.project.use.hasTouch ? el.tap() : el.click())

async function openDialogueDesk(page: Page, info: TestInfo) {
  const ctxReady = page.waitForResponse(
    res => new URL(res.url()).pathname === '/api/campus/context' && res.request().method() === 'GET',
    { timeout: 30_000 },
  )
  await page.goto(`${origin}/campus?case=${randomUUID()}#directory`, { waitUntil: 'domcontentloaded' })
  expect((await ctxReady).status()).toBe(200)
  const deskButton = page.getByRole('button', { name: /المشرفة الأكاديمية|مكتب مشرف البرنامج/ }).first()
  await assertVisibleBox(deskButton, 'directory desk button', 40, 20)
  await press(deskButton, info)
  const chatTab = page.getByRole('tab', { name: 'المحادثة', exact: true })
  await assertVisibleBox(chatTab, 'dialogue tab', 40, 20)
  await press(chatTab, info)
  const dialogue = page.locator('#campus-dialogue-content')
  await expect(dialogue).toBeVisible({ timeout: 20_000 })
  const input = page.getByLabel('سؤال للدليل', { exact: true })
  await assertVisibleBox(input, 'dialogue question input', 120, 24)
  return { dialogue, input }
}

async function askInDialogue(page: Page, info: TestInfo, question: string) {
  const { dialogue, input } = await openDialogueDesk(page, info)
  await input.fill(question)
  const submitBtn = dialogue.getByRole('button', { name: 'إرسال', exact: true })
  await assertVisibleBox(submitBtn, 'dialogue send button', 40, 24)
  await expect(submitBtn).toBeEnabled({ timeout: 10_000 })
  const talkPromise = page.waitForResponse(
    res => new URL(res.url()).pathname === '/api/campus/talk' && res.request().method() === 'POST',
    { timeout: 30_000 },
  )
  await press(submitBtn, info)
  const talkRes = await talkPromise
  expect(talkRes.status()).toBe(200)
  const partsList = dialogue.getByRole('list', { name: 'نتائج أجزاء السؤال' })
  await expect(partsList).toBeVisible({ timeout: 20_000 })
  return { dialogue, partsList, payload: await talkRes.json() }
}

async function decideInOffice(page: Page, label: 'تأكيد الموعد' | 'إلغاء الموعد', accept: boolean) {
  const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
  const btn = officeDialog.getByRole('button', { name: label, exact: true })
  await assertVisibleBox(btn, `office button ${label}`, 40, 20)
  let prompt = ''
  page.once('dialog', async dialog => {
    prompt = dialog.message()
    if (accept) await dialog.accept()
    else await dialog.dismiss()
  })
  await btn.click()
  expect(prompt, `Expected explicit confirmation dialog for ${label}`).toContain(programATitle)
  return prompt
}

async function ensureFixtureSessions() {
  const pairs = [
    [supAssignedId, tokens.supAssigned],
    [supUnassignedId, tokens.supUnassigned],
    [student1Id, tokens.student1],
    [student2Id, tokens.student2],
  ] as const
  for (const [userId, rawToken] of pairs) {
    const hashed = createHash('sha256').update(rawToken).digest('hex')
    await db.user.update({ where: { id: userId }, data: { status: 'ACTIVE' } })
    await db.session.upsert({
      where: { token: hashed },
      create: { userId, token: hashed, expiresAt: new Date(Date.now() + 2 * 3600_000) },
      update: { expiresAt: new Date(Date.now() + 2 * 3600_000) },
    })
  }
}

async function seedPendingBookings(browser: import('@playwright/test').Browser, info: TestInfo, includeSecond: boolean) {
  await ensureFixtureSessions()
  await db.campusOfficeLine.deleteMany({ where: { visitor: { in: [student1Id, student2Id] } } })
  await db.supervisorChannelMessage.deleteMany({ where: { studentId: { in: [student1Id, student2Id] } } })
  await db.notification.deleteMany({ where: { userId: { in: [supAssignedId, supUnassignedId, student1Id, student2Id] } } })

  const line1 = officeLineId(student1Id, supAssignedId, 'advisor', admission1Id)
  const line2 = officeLineId(student2Id, supAssignedId, 'advisor', admission2Id)

  const stu1Ctx = await browser.newContext(projectContextOptions(info))
  try {
    const stu1Page = await stu1Ctx.newPage()
    await loginAs(stu1Page, tokens.student1)
    const book1 = await postOffice(stu1Page, 'book', line1, slot1)
    expect(book1.status()).toBe(200)
  } finally {
    await stu1Ctx.close()
  }

  if (includeSecond) {
    const stu2Ctx = await browser.newContext(projectContextOptions(info))
    try {
      const stu2Page = await stu2Ctx.newPage()
      await loginAs(stu2Page, tokens.student2)
      const book2 = await postOffice(stu2Page, 'book', line2, slot2)
      expect(book2.status()).toBe(200)
    } finally {
      await stu2Ctx.close()
    }
  }

  return { line1, line2 }
}

test.beforeAll(async ({ baseURL }) => {
  if (
    baseURL !== origin ||
    process.env.CAMPUS_SUPERVISOR_E2E_LOCAL !== '1' ||
    !dbUrl.includes('campus_supervisor_e2e_fixture')
  ) {
    throw new Error('Refusing to run outside disposable local campus_supervisor_e2e_fixture database')
  }
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'campus_supervisor_e2e_fixture') {
    throw new Error(`Unexpected database: ${target?.name}`)
  }

  providerServer = await startSyntheticProvider()

  await db.program.upsert({
    where: { id: programAId },
    create: {
      id: programAId,
      slug: `sup-e2e-a-${programAId.slice(0, 8)}`,
      titleAr: programATitle,
      description: 'Synthetic E2E program A',
      category: 'DIPLOMA',
      active: true,
      registrationStatus: 'OPEN',
    },
    update: {},
  })
  await db.program.upsert({
    where: { id: programBId },
    create: {
      id: programBId,
      slug: `sup-e2e-b-${programBId.slice(0, 8)}`,
      titleAr: programBTitle,
      description: 'Synthetic E2E program B',
      category: 'DIPLOMA',
      active: true,
      registrationStatus: 'OPEN',
    },
    update: {},
  })

  const users = [
    { id: supAssignedId, name: 'د. سامر المشرف المعيّن', role: 'SUPERVISOR', token: tokens.supAssigned },
    { id: supUnassignedId, name: 'د. نادر مشرف غير معيّن', role: 'SUPERVISOR', token: tokens.supUnassigned },
    { id: student1Id, name: 'طارق الطالب الأول', role: 'STUDENT', token: tokens.student1 },
    { id: student2Id, name: 'ليلى الطالبة الثانية', role: 'STUDENT', token: tokens.student2 },
  ] as const

  for (const u of users) {
    await db.user.upsert({
      where: { id: u.id },
      create: {
        id: u.id,
        email: `${u.id}@fixture.invalid`,
        name: u.name,
        password: 'disabled',
        role: u.role,
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
      update: { status: 'ACTIVE', role: u.role },
    })
    await db.session.upsert({
      where: { token: createHash('sha256').update(u.token).digest('hex') },
      create: {
        userId: u.id,
        token: createHash('sha256').update(u.token).digest('hex'),
        expiresAt: new Date(Date.now() + 2 * 3600_000),
      },
      update: { expiresAt: new Date(Date.now() + 2 * 3600_000) },
    })
  }

  for (const student of [
    { id: student1Id, name: 'طارق الطالب الأول' },
    { id: student2Id, name: 'ليلى الطالبة الثانية' },
  ]) {
    await db.enrollment.upsert({
      where: { userId_programId: { userId: student.id, programId: programAId } },
      create: { userId: student.id, programId: programAId, status: 'ACTIVE' },
      update: { status: 'ACTIVE' },
    })
    const existingAdm = await db.admissionApplication.findFirst({
      where: { userId: student.id, programId: programAId },
      select: { id: true },
    })
    const admId =
      existingAdm?.id ??
      (
        await db.admissionApplication.create({
          data: {
            userId: student.id,
            email: `${student.id}@fixture.invalid`,
            programId: programAId,
            program: programATitle,
            reference: randomUUID(),
            fullName: student.name,
            education: 'HIGH_SCHOOL',
            country: 'TEST',
            phone: '000',
            supervisorId: supAssignedId,
            supervisionMode: 'HUMAN',
            status: 'SUPERVISOR_ASSIGNED',
            supervisorAt: new Date(),
          },
          select: { id: true },
        })
      ).id
    if (student.id === student1Id) admission1Id = admId
    else admission2Id = admId
  }

  ready = true
})

test.afterAll(async () => {
  try {
    if (providerServer) {
      await new Promise<void>(resolve => providerServer!.close(() => resolve()))
      providerServer = null
    }
    if (ready) {
      await db.campusOfficeLine.deleteMany({ where: { visitor: { in: [student1Id, student2Id] } } })
      await db.supervisorChannelMessage.deleteMany({ where: { studentId: { in: [student1Id, student2Id] } } })
      await db.notification.deleteMany({ where: { userId: { in: [supAssignedId, supUnassignedId, student1Id, student2Id] } } })
      await db.campusOfficeStatus.deleteMany({ where: { userId: { in: [supAssignedId, supUnassignedId, student1Id, student2Id] } } })
      await db.session.deleteMany({ where: { userId: { in: [supAssignedId, supUnassignedId, student1Id, student2Id] } } })
      await db.admissionApplication.deleteMany({ where: { userId: { in: [student1Id, student2Id] } } })
      await db.enrollment.deleteMany({ where: { userId: { in: [student1Id, student2Id] } } })
      await db.user.deleteMany({ where: { id: { in: [supAssignedId, supUnassignedId, student1Id, student2Id] } } })
      await db.program.deleteMany({ where: { id: { in: [programAId, programBId] } } })
    }
  } finally {
    await db.$disconnect()
  }
})

test('S1. Assigned supervisor: compound dialogue -> official direct office -> cancel (0 writes) -> confirm (1 write) -> lost ack reconciliation (0 duplicates) -> explicit cancel', async ({
  page,
  browser,
}, info) => {
  const { line1, line2 } = await seedPendingBookings(browser, info, true)

  const beforeMsg1 = await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })
  const beforeMsg2 = await db.supervisorChannelMessage.count({ where: { studentId: student2Id } })
  expect(beforeMsg1).toBe(1)
  expect(beforeMsg2).toBe(1)

  let approvePosts = 0
  let cancelPosts = 0
  let dropNextApproveAck = false
  let droppedApproveServerStatus = 0

  await loginAs(page, tokens.supAssigned)
  await page.route('**/api/campus/office', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { action?: string }
      if (body?.action === 'approve') {
        approvePosts++
        if (dropNextApproveAck) {
          dropNextApproveAck = false
          const realRes = await route.fetch({
            headers: { ...route.request().headers(), 'sec-fetch-site': 'same-origin' },
          })
          droppedApproveServerStatus = realRes.status()
          await route.abort('failed')
          return
        }
      } else if (body?.action === 'cancelBooking') {
        cancelPosts++
      }
    }
    await route.fallback()
  })

  const question = 'كم طلب موعد معلق عندي، وافتحلي المكتب المباشر لمراجعة الموعد؟'
  const { dialogue, partsList } = await askInDialogue(page, info, question)

  // Official pending count (2) from PostgreSQL + confirmation-gated office action
  await expect(partsList).toContainText('2')
  const openOfficeBtn = partsList.getByRole('button', { name: /فتح المكتب المباشر للإشراف داخل المقر/ })
  await assertVisibleBox(openOfficeBtn, 'open direct office dialogue action', 80, 32)

  // Zero mutation POSTs & zero DB changes before confirmation
  expect(approvePosts).toBe(0)
  expect(cancelPosts).toBe(0)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
  expect((await db.campusOfficeLine.findUnique({ where: { id: line2 } }))?.booking).toBe('requested')

  // Click action -> opens existing Office.tsx modal inside Campus (still 0 mutations)
  await openOfficeBtn.click()
  const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
  await assertVisibleBox(officeDialog, 'direct office modal', 300, 220)
  expect(approvePosts).toBe(0)
  expect(cancelPosts).toBe(0)

  // Open Student 1 pending appointment card
  const stu1Card = officeDialog.getByRole('button', { name: /طارق الطالب الأول/ })
  await assertVisibleBox(stu1Card, 'student 1 appointment card', 200, 40)
  await expect(stu1Card).toContainText(programATitle)
  await expect(stu1Card).toContainText('طلب موعد')
  await stu1Card.click()

  // Cancel confirmation dialogs -> 0 POSTs, 0 DB writes
  await decideInOffice(page, 'تأكيد الموعد', false)
  await decideInOffice(page, 'إلغاء الموعد', false)
  expect(approvePosts).toBe(0)
  expect(cancelPosts).toBe(0)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(1)

  // Confirm Student 1 appointment -> exactly 1 POST, 1 DB save, 1 supervision channel record
  await decideInOffice(page, 'تأكيد الموعد', true)
  await expect(officeDialog.getByText(/موعد مؤكد ·/)).toBeVisible({ timeout: 15_000 })
  await expect(officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })).toHaveCount(0)
  expect(approvePosts).toBe(1)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('confirmed')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(2)

  // Replay of already-confirmed slot must be rejected (409) with 0 duplicate messages
  const replay = await postOffice(page, 'approve', line1, slot1)
  expect(replay.status()).toBe(409)
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(2)

  // Return to office inbox and open Student 2 for lost-acknowledgement after real DB commit
  const allOfficesBtn = officeDialog.getByRole('button', { name: 'كل المكاتب' })
  await assertVisibleBox(allOfficesBtn, 'all offices button', 40, 20)
  await allOfficesBtn.click()
  const stu2Card = officeDialog.getByRole('button', { name: /ليلى الطالبة الثانية/ })
  await assertVisibleBox(stu2Card, 'student 2 appointment card', 200, 40)
  await stu2Card.click()

  dropNextApproveAck = true
  await decideInOffice(page, 'تأكيد الموعد', true)
  await expect(officeDialog.getByText(/موعد مؤكد ·/)).toBeVisible({ timeout: 20_000 })
  await expect(officeDialog.getByRole('status').filter({ hasText: /تأكّد حفظ قرارك \(تأكيد الموعد\)/ })).toBeVisible({
    timeout: 15_000,
  })
  await expect(officeDialog.getByRole('alert')).toHaveCount(0)
  await expect(officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })).toHaveCount(0)
  expect(droppedApproveServerStatus).toBe(200)
  expect(approvePosts).toBe(2)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line2 } }))?.booking).toBe('confirmed')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student2Id } })).toBe(2)

  // Explicit cancellation of Student 2's confirmed appointment -> 1 cancel POST, booking=null, 1 cancel record
  await decideInOffice(page, 'إلغاء الموعد', true)
  await expect(officeDialog.getByText(/موعد مؤكد ·/)).toHaveCount(0, { timeout: 15_000 })
  expect(cancelPosts).toBe(1)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line2 } }))?.booking).toBeNull()
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student2Id } })).toBe(3)

  // Close Office modal -> dialogue remains visible with preserved context
  const closeOfficeBtn = officeDialog.getByRole('button', { name: 'إغلاق ×' })
  await assertVisibleBox(closeOfficeBtn, 'close office button', 30, 20)
  await closeOfficeBtn.click()
  await expect(officeDialog).not.toBeVisible()
  await expect(dialogue).toBeVisible()
  await expect(partsList).toBeVisible()
})

test('S2. Unassigned supervisor rejected & permission/reassignment change BEFORE confirmation blocks with 0 DB writes', async ({
  page,
  browser,
}, info) => {
  const { line1 } = await seedPendingBookings(browser, info, false)
  const question = 'كم طلب موعد معلق عندي، وافتحلي المكتب المباشر لمراجعة الموعد؟'

  // Part A: Unassigned supervisor sees 0 pending requests, sees NO Student 1 card, and gets 409 on direct approve/cancel
  const otherCtx = await browser.newContext(projectContextOptions(info))
  try {
    const otherPage = await otherCtx.newPage()
    await loginAs(otherPage, tokens.supUnassigned)
    const { partsList } = await askInDialogue(otherPage, info, question)
    await expect(partsList).toContainText('0')
    const btn = partsList.getByRole('button', { name: /فتح المكتب المباشر للإشراف داخل المقر/ })
    await assertVisibleBox(btn, 'unassigned supervisor office button', 80, 32)
    await btn.click()
    const officeDialog = otherPage.getByRole('dialog', { name: 'المكتب المباشر' })
    await assertVisibleBox(officeDialog, 'unassigned supervisor office dialog', 300, 180)
    await expect(officeDialog.getByText('لا توجد طلبات أو مكاتب متاحة حاليًا.')).toBeVisible({ timeout: 15_000 })
    await expect(officeDialog.getByText(/طارق الطالب الأول/)).toHaveCount(0)

    const forgedApprove = await postOffice(otherPage, 'approve', line1, slot1)
    expect(forgedApprove.status()).toBe(409)
    const forgedCancel = await postOffice(otherPage, 'cancelBooking', line1, slot1)
    expect(forgedCancel.status()).toBe(409)
    expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
    expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(1)
  } finally {
    await otherCtx.close()
  }

  // Part B: Student reassigned to another supervisor AFTER assigned supervisor opened appointment card, right BEFORE confirmation
  await loginAs(page, tokens.supAssigned)
  try {
    const { partsList } = await askInDialogue(page, info, question)
    await expect(partsList).toContainText('1')
    const openBtn = partsList.getByRole('button', { name: /فتح المكتب المباشر للإشراف داخل المقر/ })
    await assertVisibleBox(openBtn, 'assigned supervisor office button', 80, 32)
    await openBtn.click()
    const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
    await assertVisibleBox(officeDialog, 'assigned supervisor office dialog', 300, 220)
    const stu1Card = officeDialog.getByRole('button', { name: /طارق الطالب الأول/ })
    await assertVisibleBox(stu1Card, 'student 1 card before reassignment', 200, 40)
    await stu1Card.click()
    await expect(officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })).toBeVisible()

    // Reassign Student 1 away RIGHT BEFORE confirmation
    await db.admissionApplication.update({
      where: { id: admission1Id },
      data: { supervisorId: supUnassignedId },
    })

    const approveRespPromise = page.waitForResponse(
      res =>
        new URL(res.url()).pathname === '/api/campus/office' &&
        res.request().method() === 'POST' &&
        (res.request().postDataJSON() as { action?: string })?.action === 'approve',
      { timeout: 15_000 },
    )
    await decideInOffice(page, 'تأكيد الموعد', true)
    const approveResp = await approveRespPromise
    expect(approveResp.status()).toBe(409)
    await expect(officeDialog.getByRole('alert')).toBeVisible({ timeout: 15_000 })
    // 409 rejection MUST stay distinct from lost-ack confirmation
    await expect(officeDialog.getByRole('status').filter({ hasText: /تأكّد حفظ/ })).toHaveCount(0)
    await expect(officeDialog.getByText(/طارق الطالب الأول/)).toHaveCount(0, { timeout: 15_000 })
    expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
    expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(1)

    await officeDialog.getByRole('button', { name: 'إغلاق ×' }).click()
    await expect(officeDialog).not.toBeVisible()

    // Part C: Supervisor account suspended AFTER dialogue reply, RIGHT BEFORE clicking /campus#office button
    await db.admissionApplication.update({
      where: { id: admission1Id },
      data: { supervisorId: supAssignedId },
    })
    await db.user.update({ where: { id: supAssignedId }, data: { status: 'SUSPENDED' } })

    let unexpectedOfficeWrites = 0
    await page.route('**/api/campus/office', async route => {
      if (route.request().method() === 'POST') {
        const action = (route.request().postDataJSON() as { action?: string })?.action
        if (action === 'approve' || action === 'cancelBooking') unexpectedOfficeWrites++
      }
      await route.fallback()
    })

    await openBtn.click()
    // Fresh viewer check fails -> Office modal MUST NOT open and 0 office writes occur
    await expect(page.getByRole('dialog', { name: 'المكتب المباشر' })).toHaveCount(0, { timeout: 10_000 })
    expect(unexpectedOfficeWrites).toBe(0)
    expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
    expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(1)
  } finally {
    await ensureFixtureSessions()
    await db.admissionApplication.update({
      where: { id: admission1Id },
      data: { supervisorId: supAssignedId },
    })
  }
})

test('S3. Concurrent other-session decision, replacement slot without false attribution, and ambiguous/multi-section routing clarification', async ({
  page,
  browser,
}, info) => {
  const { line1, line2 } = await seedPendingBookings(browser, info, true)

  await loginAs(page, tokens.supAssigned)

  // Part A: Routing precision — ambiguous general appointment & multi-section clause MUST clarify (0 action links) while keeping official count
  {
    const { partsList: ambParts } = await askInDialogue(page, info, 'كم طلب موعد معلق عندي، وافتحلي الموعد العام؟')
    await expect(ambParts).toContainText('2')
    await expect(ambParts).toContainText('بحاجة لتوضيح')
    await expect(ambParts.getByRole('button', { name: /فتح المكتب المباشر|فتح مكتب الإشراف/ })).toHaveCount(0)
    await expect(ambParts.getByRole('link', { name: /فتح المكتب المباشر|فتح مكتب الإشراف/ })).toHaveCount(0)

    const { partsList: multiParts } = await askInDialogue(
      page,
      info,
      'كم طلب موعد معلق عندي، وافتح المكتب المباشر وطلابي والمتابعة؟',
    )
    await expect(multiParts).toContainText('2')
    await expect(multiParts).toContainText('بحاجة لتوضيح')
    await expect(multiParts.getByRole('button', { name: /فتح المكتب المباشر|فتح مكتب الإشراف/ })).toHaveCount(0)
    await expect(multiParts.getByRole('link', { name: /فتح المكتب المباشر|فتح مكتب الإشراف/ })).toHaveCount(0)
  }

  // Part B: Concurrent approval from ANOTHER session of the same supervisor while Tab A's approve fails in transport
  // Tab A MUST show the confirmed record honestly WITHOUT attributing success to Tab A's dropped request.
  let concurrentApproveIntercepts = 0
  let replacementCancelIntercepts = 0
  let mode: 'concurrent-approve' | 'replacement-cancel' | 'passthrough' = 'concurrent-approve'

  await page.route('**/api/campus/office', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as { action?: string }
      if (mode === 'concurrent-approve' && body?.action === 'approve') {
        concurrentApproveIntercepts++
        mode = 'passthrough'
        // Another supervisor session approves slot1 with a DIFFERENT requestKey BEFORE Tab A's request is dropped!
        const otherSession = await browser.newContext(projectContextOptions(info))
        try {
          const otherSup = await otherSession.newPage()
          await loginAs(otherSup, tokens.supAssigned)
          const res = await otherSup.request.post(`${origin}/api/campus/office`, {
            headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
            data: {
              action: 'approve', id: line1, time: slot1, requestKey: randomUUID(),
              expectedChanged: (await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })).changed.toISOString(),
              tab: randomUUID(), view: 'campus',
            },
          })
          expect(res.status()).toBe(200)
        } finally {
          await otherSession.close()
        }
        await route.abort('failed')
        return
      }
      if (mode === 'replacement-cancel' && body?.action === 'cancelBooking') {
        replacementCancelIntercepts++
        mode = 'passthrough'
        // Student 2 cancels slot2 and books a DIFFERENT replacement slot3 BEFORE supervisor's cancel is dropped!
        const stu2Session = await browser.newContext(projectContextOptions(info))
        try {
          const stu2Page = await stu2Session.newPage()
          await loginAs(stu2Page, tokens.student2)
          expect((await postOffice(stu2Page, 'cancelBooking', line2, slot2)).status()).toBe(200)
          expect((await postOffice(stu2Page, 'book', line2, slot3)).status()).toBe(200)
        } finally {
          await stu2Session.close()
        }
        await route.abort('failed')
        return
      }
    }
    await route.fallback()
  })

  const { partsList } = await askInDialogue(page, info, 'كم طلب موعد معلق عندي، وافتحلي المكتب المباشر لمراجعة الموعد؟')
  await expect(partsList).toContainText('2')
  const openBtn = partsList.getByRole('button', { name: /فتح المكتب المباشر للإشراف داخل المقر/ })
  await assertVisibleBox(openBtn, 'explicit office button in S3', 80, 32)
  await openBtn.click()

  const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
  await assertVisibleBox(officeDialog, 'office dialog in S3', 300, 220)
  await officeDialog.getByRole('button', { name: /طارق الطالب الأول/ }).click()
  await decideInOffice(page, 'تأكيد الموعد', true)

  // Must reconcile to confirmed record WITHOUT attributing success to Tab A's request, and zero auto-retry
  await expect(officeDialog.getByText(/موعد مؤكد ·/)).toBeVisible({ timeout: 20_000 })
  await expect(officeDialog.getByRole('status').filter({ hasText: /دون إثبات أن طلبك السابق هو الذي حُفظ/ })).toBeVisible({
    timeout: 15_000,
  })
  await expect(officeDialog.getByRole('status').filter({ hasText: /تأكّد حفظ قرارك/ })).toHaveCount(0)
  await expect(officeDialog.getByRole('alert')).toHaveCount(0)
  expect(concurrentApproveIntercepts).toBe(1)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('confirmed')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(2)

  // Part C: Replacement appointment (slot2 -> cancelled by student -> booked slot3) during supervisor's dropped cancelBooking
  await officeDialog.getByRole('button', { name: 'كل المكاتب' }).click()
  await officeDialog.getByRole('button', { name: /ليلى الطالبة الثانية/ }).click()
  mode = 'replacement-cancel'
  await decideInOffice(page, 'إلغاء الموعد', true)

  // Must detect replacement slot without attributing cancellation to supervisor's dropped request
  await expect(officeDialog.getByRole('status').filter({ hasText: /إلى وقت مختلف دون إثبات/ })).toBeVisible({
    timeout: 20_000,
  })
  await expect(officeDialog.getByRole('status').filter({ hasText: /تأكّد حفظ قرارك/ })).toHaveCount(0)
  await expect(officeDialog.getByRole('alert')).toHaveCount(0)
  // Replacement appointment slot3 is now visible as requested and actionable by the supervisor
  await expect(officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })).toBeVisible({ timeout: 15_000 })
  expect(replacementCancelIntercepts).toBe(1)
  const line2Row = await db.campusOfficeLine.findUnique({ where: { id: line2 } })
  expect(line2Row?.booking).toBe('requested')
  expect(line2Row?.appointment?.toISOString()).toBe(slot3)
})

test('S4. Unmarked proxy response with delayed delivery: unchanged official snapshot is not proof of non-delivery; other line remains usable', async ({ page, browser }, info) => {
  const { line1, line2 } = await seedPendingBookings(browser, info, true)
  await loginAs(page, tokens.supAssigned)
  let submitted: Record<string, unknown> | undefined
  let approvePosts = 0
  await page.route('**/api/campus/office', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      if (body.action === 'approve') {
        approvePosts++
        submitted = body
        // A proxy 425 is not an official known rejection: defer the exact original request
        // and return an unrelated intermediary response to the browser.
        await route.fulfill({ status: 425, contentType: 'text/plain', body: 'intermediary response' })
        return
      }
    }
    await route.fallback()
  })
  const { partsList } = await askInDialogue(page, info, 'كم طلب موعد معلق عندي، وافتحلي المكتب المباشر لمراجعة الموعد؟')
  await partsList.getByRole('button', { name: /فتح المكتب المباشر للإشراف داخل المقر/ }).click()
  const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
  await officeDialog.getByRole('button', { name: /طارق الطالب الأول/ }).click()
  await decideInOffice(page, 'تأكيد الموعد', true)
  const approval = officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })
  await expect(officeDialog.getByRole('alert')).toContainText('لا يمكن الجزم بأن الطلب لم يصل', { timeout: 20_000 })
  await expect(approval).toBeDisabled()
  expect(approvePosts).toBe(1)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')

  // The pending verification is not a lock on another line, and navigating back does not forget it.
  await officeDialog.getByRole('button', { name: 'كل المكاتب' }).click()
  await officeDialog.getByRole('button', { name: /ليلى الطالبة الثانية/ }).click()
  await expect(approval).toBeEnabled()
  expect((await db.campusOfficeLine.findUnique({ where: { id: line2 } }))?.booking).toBe('requested')
  await officeDialog.getByRole('button', { name: 'كل المكاتب' }).click()
  await officeDialog.getByRole('button', { name: /طارق الطالب الأول/ }).click()
  await expect(approval).toBeDisabled()

  // Deliver the intercepted original request once to the actual server. This simulates late
  // delivery of an in-flight request, not a new browser mutation or automatic resend.
  expect(submitted?.requestKey).toBeTruthy()
  const committed = await page.request.post(`${origin}/api/campus/office`, {
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    data: submitted,
  })
  expect(committed.status()).toBe(200)
  await expect(officeDialog.getByRole('status').filter({ hasText: /تأكّد حفظ قرارك/ })).toBeVisible({ timeout: 20_000 })
  expect(approvePosts).toBe(1)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('confirmed')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(2)
})

test('S5. A cancelled and re-requested identical appointment cannot be approved by a stale prior decision', async ({ request }) => {
  const line1 = officeLineId(student1Id, supAssignedId, 'advisor', admission1Id)
  await db.campusOfficeLine.deleteMany({ where: { visitor: student1Id } })
  await db.supervisorChannelMessage.deleteMany({ where: { studentId: student1Id } })
  const post = (actor: string, action: string, params: Record<string, string> = {}) => request.post(`${origin}/api/campus/office`, {
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', cookie: 'aact_session=' + actor },
    data: { action, id: line1, time: slot1, tab: randomUUID(), view: 'campus', ...params },
  })
  expect((await post(tokens.student1, 'book')).status()).toBe(200)
  const before = await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })
  expect((await post(tokens.student1, 'cancelBooking')).status()).toBe(200)
  expect((await post(tokens.student1, 'book')).status()).toBe(200)
  const replacement = await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })
  expect(replacement.appointment?.toISOString()).toBe(before.appointment?.toISOString())
  expect(replacement.booking).toBe('requested')
  expect(replacement.changed.getTime()).toBeGreaterThan(before.changed.getTime())
  const recordsBefore = await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })
  const notificationsBefore = await db.notification.count({ where: { userId: student1Id } })
  expect((await post(tokens.supAssigned, 'approve', { requestKey: randomUUID() })).status()).toBe(409)
  expect((await post(tokens.supAssigned, 'approve', { expectedChanged: before.changed.toISOString(), requestKey: randomUUID() })).status()).toBe(409)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(recordsBefore)
  expect(await db.notification.count({ where: { userId: student1Id } })).toBe(notificationsBefore)

  // Ordinary polling may refresh presence or state, but never invalidates the booking decision token.
  expect((await post(tokens.supAssigned, 'poll')).status()).toBe(200)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.changed.toISOString()).toBe(replacement.changed.toISOString())
  expect((await post(tokens.supAssigned, 'approve', { expectedChanged: replacement.changed.toISOString(), requestKey: randomUUID() })).status()).toBe(200)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('confirmed')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(recordsBefore + 1)
  expect(await db.notification.count({ where: { userId: student1Id } })).toBe(notificationsBefore + 1)

  // A prior confirmed appointment is likewise not a valid cancellation token for a later,
  // independently requested booking at the same time.
  const confirmed = await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })
  expect((await post(tokens.student1, 'cancelBooking')).status()).toBe(200)
  expect((await post(tokens.student1, 'book')).status()).toBe(200)
  const rebooked = await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })
  const recordsBeforeCancel = await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })
  const notificationsBeforeCancel = await db.notification.count({ where: { userId: student1Id } })
  expect((await post(tokens.supAssigned, 'cancelBooking', { expectedChanged: confirmed.changed.toISOString(), requestKey: randomUUID() })).status()).toBe(409)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBe('requested')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(recordsBeforeCancel)
  expect(await db.notification.count({ where: { userId: student1Id } })).toBe(notificationsBeforeCancel)
  expect((await post(tokens.supAssigned, 'cancelBooking', { expectedChanged: rebooked.changed.toISOString(), requestKey: randomUUID() })).status()).toBe(200)
  expect((await db.campusOfficeLine.findUnique({ where: { id: line1 } }))?.booking).toBeNull()
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(recordsBeforeCancel + 1)
  expect(await db.notification.count({ where: { userId: student1Id } })).toBe(notificationsBeforeCancel + 1)
})

test('S6. Pending same-time re-request unlocks only after observing a new fenced version; no false success', async ({ page, browser }, info) => {
  const { line1 } = await seedPendingBookings(browser, info, false)
  await loginAs(page, tokens.supAssigned)
  let oldDecision: Record<string, unknown> | undefined
  let approvePosts = 0
  let pausePoll: Promise<void> | undefined
  let resumePoll: (() => void) | undefined
  await page.route('**/api/campus/office', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      if (body.action === 'poll' && pausePoll) await pausePoll
      if (body.action === 'approve') {
        approvePosts++
        if (approvePosts === 1) {
          oldDecision = body
          await route.abort('failed')
          return
        }
      }
    }
    await route.fallback()
  })
  const { partsList } = await askInDialogue(page, info, 'كم طلب موعد معلق عندي، وافتحلي المكتب المباشر لمراجعة الموعد؟')
  await partsList.getByRole('button', { name: /فتح المكتب المباشر للإشراف داخل المقر/ }).click()
  const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
  await officeDialog.getByRole('button', { name: /طارق الطالب الأول/ }).click()
  await decideInOffice(page, 'تأكيد الموعد', true)
  const approval = officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })
  await expect(officeDialog.getByRole('alert')).toContainText('لا يمكن الجزم بأن الطلب لم يصل', { timeout: 20_000 })
  await expect(approval).toBeDisabled()
  expect(approvePosts).toBe(1)

  // The next official poll must see the replacement, not the transient cancelled state.
  pausePoll = new Promise<void>(resolve => { resumePoll = resolve })
  const studentContext = await browser.newContext(projectContextOptions(info))
  try {
    const student = await studentContext.newPage()
    await loginAs(student, tokens.student1)
    expect((await postOffice(student, 'cancelBooking', line1, slot1)).status()).toBe(200)
    expect((await postOffice(student, 'book', line1, slot1)).status()).toBe(200)
  } finally {
    await studentContext.close()
    resumePoll?.()
    pausePoll = undefined
  }
  const current = await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })
  expect(current.appointment?.toISOString()).toBe(slot1)
  expect(current.changed.toISOString()).not.toBe(oldDecision?.expectedChanged)
  await expect(officeDialog.getByRole('status').filter({ hasText: /تغيّر سجل الموعد في السجل الرسمي دون إثبات/ })).toBeVisible({ timeout: 20_000 })
  await expect(approval).toBeEnabled()
  await expect(officeDialog.getByRole('status').filter({ hasText: /تأكّد حفظ قرارك/ })).toHaveCount(0)
  const records = await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })

  // A late original delivery is fenced despite having the same line/time; it cannot mutate the new request.
  expect((await page.request.post(`${origin}/api/campus/office`, {
    headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, data: oldDecision,
  })).status()).toBe(409)
  expect((await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })).booking).toBe('requested')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(records)

  // The user sees the new request, explicitly confirms it, and only then does the new version commit.
  await decideInOffice(page, 'تأكيد الموعد', true)
  await expect(officeDialog.getByText(/موعد مؤكد ·/)).toBeVisible({ timeout: 20_000 })
  expect(approvePosts).toBe(2)
  expect((await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line1 } })).booking).toBe('confirmed')
  expect(await db.supervisorChannelMessage.count({ where: { studentId: student1Id } })).toBe(records + 1)
})

test('S7. Non-advisor booking preserves the ordinary office action flow; failed acknowledgement does not wait for an impossible supervision receipt', async ({ page, browser }, info) => {
  const adminId = randomUUID()
  const adminToken = randomUUID()
  const line = officeLineId(student1Id, adminId, 'admin', admission1Id)
  await db.user.create({ data: { id: adminId, name: 'إدارة الاختبار', email: adminId + '@fixture.invalid', password: 'disabled', role: 'ADMIN', status: 'ACTIVE', emailVerifiedAt: new Date() } })
  await db.session.create({ data: { userId: adminId, token: createHash('sha256').update(adminToken).digest('hex'), expiresAt: new Date(Date.now() + 7200_000) } })
  try {
    const studentContext = await browser.newContext(projectContextOptions(info))
    try {
      const student = await studentContext.newPage()
      await loginAs(student, tokens.student1)
      expect((await postOffice(student, 'book', line, slot1)).status()).toBe(200)
    } finally {
      await studentContext.close()
    }
    await loginAs(page, adminToken)
    let attempts = 0
    await page.route('**/api/campus/office', async route => {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON() as Record<string, unknown>
        if (body.action === 'approve') {
          attempts++
          expect(body.requestKey).toBeUndefined()
          expect(body.expectedChanged).toBeUndefined()
          if (attempts === 1) {
            await route.abort('failed')
            return
          }
        }
      }
      await route.fallback()
    })
    await page.goto(`${origin}/campus?case=${randomUUID()}#directory`, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: /^المكتب المباشر(?: · \d+)?$/ }).first().click({ timeout: 20_000 })
    const officeDialog = page.getByRole('dialog', { name: 'المكتب المباشر' })
    await officeDialog.getByRole('button', { name: /طارق الطالب الأول/ }).click()
    const approve = officeDialog.getByRole('button', { name: 'تأكيد الموعد', exact: true })
    await approve.click()
    await expect(officeDialog.getByRole('alert')).toContainText('تحقق من حالة المكتب الرسمية', { timeout: 15_000 })
    await expect(approve).toBeEnabled()
    expect(attempts).toBe(1)
    expect((await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line } })).booking).toBe('requested')
    await approve.click()
    await expect(officeDialog.getByText(/موعد مؤكد ·/)).toBeVisible({ timeout: 20_000 })
    expect(attempts).toBe(2)
    expect((await db.campusOfficeLine.findUniqueOrThrow({ where: { id: line } })).booking).toBe('confirmed')
  } finally {
    await db.campusOfficeLine.deleteMany({ where: { host: adminId } })
    await db.notification.deleteMany({ where: { userId: adminId } })
    await db.campusOfficeStatus.deleteMany({ where: { userId: adminId } })
    await db.session.deleteMany({ where: { userId: adminId } })
    await db.user.deleteMany({ where: { id: adminId } })
  }
})
