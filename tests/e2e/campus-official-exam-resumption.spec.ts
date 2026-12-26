// Opt-in only. Use an empty disposable PostgreSQL cluster on loopback, schema
// pushed, Next on 127.0.0.1:3187 with the same DB and no mail/provider keys.
// Set AACT_EXAM_RESUMPTION_QA=1, E2E_BASE_URL and NEXT_PUBLIC_APP_URL to origin,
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
const enabled = process.env.AACT_EXAM_RESUMPTION_QA === '1'
test.skip(!enabled, 'requires disposable local exam QA')
test.use({
  ignoreHTTPSErrors: localTLS,
  trace: 'off',
  video: 'off',
  actionTimeout: 60000,
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  launchOptions: process.env.BROWSER_JOURNEY_ENGINE === 'webkit'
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
    throw Error('Only disposable exam QA is allowed')
  const [info] = await db.$queryRaw<
    { name: string; port: number }[]
  >`SELECT current_database() AS name, inet_server_port() AS port`
  expect(info).toEqual({ name: 'campus_exam_qa', port: 55497 })
  expect(await db.user.count({ where: { NOT: { email: { endsWith: '@example.invalid' } } } })).toBe(0)
})
test.afterAll(async () => {
  await db.$disconnect()
})

async function fixture(page: Page, semester: boolean) {
  const tag = 'resumption-' + crypto.randomUUID()
  const password = crypto.randomUUID()
  const user = await db.user.create({
    data: {
      email: tag + '@example.invalid',
      password: hashPassword(password),
      name: 'فحص استئناف',
      emailVerifiedAt: new Date(),
    },
  })
  const login = await page.request.post(origin + '/api/auth/login', { data: { email: user.email, password } })
  expect(login.status()).toBe(200)
  expect((await login.json()).user.id).toBe(user.id)
  page.on('dialog', (d) => d.accept())
  // Keep the dev server's hot reload from replacing the entire campus on reconnect.
  await page.routeWebSocket('**/_next/webpack-hmr*', () => {})
  await page.context().route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(origin + '/') && !route.request().url().includes('monitoring/csp')
      ? route.continue()
      : route.abort(),
  )
  return addProgram(user.id, semester)
}

async function addProgram(userId: string, semester: boolean) {
  const tag = 'resumption-' + crypto.randomUUID()
  const program = await db.program.create({
    data: {
      slug: tag,
      titleAr: 'برنامج اختبار',
      category: 'DIPLOMA',
      description: 'QA',
      semestersCount: 1,
      academicApproved: true,
      academicReadinessStatus: 'APPROVED',
    },
  })
  const programId = program.id
  const unit = await db.unit.create({
    data: { programId, title: 'وحدة اختبار', order: 1, status: 'APPROVED', content: '[]' },
  })
  await db.enrollment.create({
    data: {
      programId,
      userId,
      studyMode: 'AI_SELF_STUDY',
      examReadiness: '[1]',
      completedUnits: JSON.stringify([unit.id]),
    },
  })
  const question = {
    order: 1,
    text: 'اختر الخيار الأول',
    type: 'MCQ',
    options: JSON.stringify(['أ', 'ب', 'ج', 'د']),
    correctAnswer: '0',
    points: 10,
  }
  const exam = semester
    ? await db.programExam.create({
        data: {
          programId,
          title: 'اختبار الفصل',
          status: 'READY',
          totalPoints: 10,
          questions: { create: { ...question, status: 'PUBLISHED' } },
        },
      })
    : await db.exam.create({
        data: { unitId: unit.id, title: 'اختبار الوحدة', questions: { create: question } },
      })
  const where = { userId, examId: exam.id }
  const attempts = () =>
    semester ? db.programExamAttempt.findMany({ where }) : db.examAttempt.findMany({ where })
  return { programId, exam, where, attempts, unit }
}

async function openCard(
  page: Page,
  semester: boolean,
  examId: string,
  attempts: () => Promise<unknown[]>,
  count: 0 | 1,
) {
  if (count === 0) await page.goto(origin + '/campus', { waitUntil: 'domcontentloaded' })
  else await page.reload({ waitUntil: 'domcontentloaded' })
  // WebKit can render the 3D lobby. Use its real directory switch before
  // tapping the same study-room button as in the WebGL-free fallback.
  const study = page.getByRole('button', { name: /^قاعة المذاكرة/ }).first()
  const directory = page.getByRole('button', { name: 'العرض الخفيف', exact: true })
  await directory.or(study).first().waitFor({ state: 'visible' })
  if (await directory.isVisible()) await directory.tap()
  await study.tap()
  await page.getByRole('button', { name: 'فتح الامتحانات' }).tap()
  const room = page.frameLocator('iframe[name="academy-campus-service"]')
  if (!semester) await room.getByText('اختبارات الوحدات والتماس إعادة الفتح').click()
  const link = room.locator('a[href^="/exam/' + examId + '"]')
  await expect(link).toBeVisible()
  expect(await attempts()).toHaveLength(count)

  const frame = room.frameLocator('iframe[name="academy-campus-service"]')
  const api = semester ? '/api/program-exam' : '/api/exam'
  if (semester) {
    const started = page.waitForResponse(r => r.url() === origin + api + '/start' && r.request().method() === 'POST')
    await link.click()
    const button = frame.getByRole('button', { name: /بدء الامتحان بدون/ })
    await expect(button).toBeVisible()
    expect(await attempts()).toHaveLength(count)
    await button.click()
    return { room, frame, api, started }
  }
  const preview = page.waitForResponse(r => r.url().startsWith(origin + api + '/detail?examId=' + examId) && r.request().method() === 'GET')
  let postCount=0
  const countPost=(r: import('@playwright/test').Request)=>{if(r.url()===origin+api+'/detail'&&r.method()==='POST')postCount++}
  page.on('request', countPost)
  try {
    await link.click()
    const before=await preview
    expect(before.status()).toBe(200)
    if (count===1) {
      await expect(frame.getByRole('radio').first()).toBeVisible()
      expect(await attempts()).toHaveLength(1)
      expect(postCount).toBe(0)
      return { room, frame, api, started: Promise.resolve(before) }
    }
    const body=await before.json()
    expect(body.exam.startedAt).toBeNull()
    expect(body.exam.draftScope).toBeNull()
    expect(body.questions).toEqual([])
    const button=frame.getByRole('button',{name:'ابدأ الامتحان',exact:true})
    await expect(button).toBeVisible()
    await expect(frame.getByRole('radio')).toHaveCount(0)
    await expect(frame.locator('span.font-mono.tabular-nums')).toHaveCount(0)
    expect(await attempts()).toHaveLength(0)
    expect(postCount).toBe(0)
    const started=page.waitForResponse(r=>r.url()===origin+api+'/detail'&&r.request().method()==='POST')
    await button.click()
    const response=await started
    await expect(frame.getByRole('radio').first()).toBeVisible()
    expect(postCount).toBe(1)
    expect(await attempts()).toHaveLength(1)
    return {room,frame,api,started:Promise.resolve(response)}
  } finally { page.off('request',countPost) }
}

async function launch(page: Page, semester: boolean) {
  const { programId, exam, where, attempts } = await fixture(page, semester)
  const { room, frame, api, started } = await openCard(page, semester, exam.id, attempts, 0)
  const response = await started
  expect(response.status()).toBe(200)
  const body = await response.json()
  const radio = frame.getByRole('radio')
  await expect(radio.first()).toBeVisible()
  const records = await attempts()
  expect(records).toHaveLength(1)
  const first = records[0]
  if (semester) expect(body.attempt.id).toBe(first.id)
  const start = semester ? body.attempt.startedAt : body.exam.startedAt
  expect(new Date(start)).toEqual('startedAt' in first ? first.startedAt : first.createdAt)
  expect(first.status).toBe('STARTED')
  return { frame, radio, first, body, attempts, api, programId, where, room, start }
}

for (const semester of [false, true]) {
  const kind = semester ? 'semester' : 'unit'
  test(kind + ' official resumption', async ({ page }) => {
    test.setTimeout(180000)
    const { frame, radio, first, body, attempts, api, where, room, start, programId } = await launch(
      page,
      semester,
    )
    const draftURL = origin + '/api/exam-draft'
    const saved = page.waitForResponse((r) => r.url() === draftURL && r.request().method() === 'POST')
    await radio.first().check()
    expect((await saved).status()).toBe(200)
    const draft = await db.examDraft.findFirstOrThrow({ where })
    expect(JSON.parse(draft.answersJson)[0].selectedOption).toBe(0)
    const interrupted = page.waitForEvent('requestfailed', (r) => r.url() === draftURL && r.method() === 'POST')
    await page.context().setOffline(true)
    await radio.nth(1).check()
    await interrupted
    expect((await db.examDraft.findUniqueOrThrow({ where: { id: draft.id } })).answersJson).toBe(
      draft.answersJson,
    )
    await page.context().setOffline(false)
    const restored = page.waitForResponse((r) => r.url().startsWith(draftURL + '?examId=' + where.examId))
    const { started: resumed } = await openCard(page, semester, where.examId, attempts, 1)
    expect((await (await restored).json()).draft.answers[0].selectedOption).toBe(0)
    const next = await (await resumed).json()
    if (semester) expect(next.attempt.id).toBe(first.id)
    expect(semester ? next.attempt.startedAt : next.exam.startedAt).toBe(start)
    const duration = semester ? body.durationMin : body.exam.durationMin
    const left = (Date.parse(start) + duration * 60000 - Date.parse(next.serverNow)) / 1000
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(duration * 60 - 1)
    await expect(radio.first()).toBeChecked()
    const shown = await frame.locator('span.font-mono.tabular-nums').innerText()
    const seconds = shown.split(':').reduce((n, x) => n * 60 + Number(x), 0)
    expect(Math.abs(seconds - left)).toBeLessThan(6)
    expect(await attempts()).toEqual([first])
    console.log(kind, 'restored confirmed answer and original timer')
    const submitURL = origin + api + '/submit'
    const lost = page.waitForEvent('requestfailed', (r) => r.url() === submitURL)
    let official
    await page.route(
      submitURL,
      async (route) => {
        const response = await route.fetch()
        official = await response.json()
        await route.abort('connectionreset')
      },
      { times: 1 },
    )
    const submit = frame.getByRole('button', { name: 'تسليم وتصحيح آلي' })
    await submit.click()
    await lost
    expect(official).toMatchObject({ attemptId: first.id, score: 100 })
    const graded = await attempts()
    expect(graded).toMatchObject([{ id: first.id, status: 'GRADED', score: 100 }])
    // The existing endpoints reject replay differently. Neither may create another result.
    const retry = page.waitForResponse((r) => r.url() === submitURL)
    await submit.click()
    expect((await retry).status()).toBe(semester ? 400 : 409)
    const answers = semester
      ? await db.programAnswer.findMany({ where: { attemptId: first.id } })
      : await db.answer.findMany({ where: { attemptId: first.id } })
    expect(answers).toMatchObject([{ selectedOption: 0 }])
    expect(await attempts()).toEqual(graded)
    const progress = origin + '/api/progress?programId=' + programId
    const platform = await (await page.request.get(progress)).json()
    const refreshed = page.waitForResponse(
      (r) => r.url().startsWith(progress) && r.url().includes('examSummary=1'),
    )
    await room.getByRole('button', { name: 'إغلاق والعودة للمقر' }).click()
    const campus = await (await refreshed).json()
    for (const record of [platform, campus]) {
      const score = semester ? record.semesterExams[0].bestScore : record.units[0].bestScore
      expect(score).toBe(graded[0].score)
    }
    if (!semester) await room.getByText('اختبارات الوحدات والتماس إعادة الفتح').click()
    await expect(room.getByText(semester ? /أفضل علامة مسجّلة 100/ : /أفضل علامة معتمدة: 100/)).toBeVisible()
  })
}

// Independent real-browser proof of the official unit screen, even when
// navigation through the campus's nested iframe has an unrelated failure.
test('unit official direct page preview requires exactly one confirmed start',async({page})=>{
  test.setTimeout(180000)
  const {exam,attempts}=await fixture(page,false)
  const detailURL=origin+'/api/exam/detail'
  let starts=0
  page.on('request',r=>{if(r.url()===detailURL&&r.method()==='POST')starts++})
  const read=()=>page.waitForResponse(r=>r.url().startsWith(detailURL+'?examId='+exam.id)&&r.request().method()==='GET')
  const firstRead=read()
  await page.goto(origin+'/exam/'+exam.id,{waitUntil:'domcontentloaded'})
  const preview=await firstRead
  expect(preview.status()).toBe(200)
  expect(await preview.json()).toMatchObject({exam:{startedAt:null,draftScope:null},questions:[]})
  const button=page.getByRole('button',{name:'ابدأ الامتحان',exact:true})
  await expect(button).toBeVisible()
  await expect(page.getByRole('radio')).toHaveCount(0)
  await expect(page.locator('span.font-mono.tabular-nums')).toHaveCount(0)
  expect(await attempts()).toHaveLength(0)
  expect(starts).toBe(0)
  const started=page.waitForResponse(r=>r.url()===detailURL&&r.request().method()==='POST')
  await button.click()
  const posted=await started
  expect(posted.status()).toBe(200)
  const first=await posted.json()
  await expect(page.getByRole('radio').first()).toBeVisible()
  const records=await attempts()
  expect(records).toHaveLength(1)
  expect(first.exam.draftScope.attemptId).toBe(records[0].id)
  expect(starts).toBe(1)
  const resume=read()
  await page.reload({waitUntil:'domcontentloaded'})
  const resumed=await resume
  expect(resumed.status()).toBe(200)
  const body=await resumed.json()
  await expect(page.getByRole('radio').first()).toBeVisible()
  expect(body.exam.draftScope.attemptId).toBe(first.exam.draftScope.attemptId)
  expect(body.exam.startedAt).toBe(first.exam.startedAt)
  expect(await attempts()).toEqual(records)
  expect(starts).toBe(1)
})

// Independent from the campus UI so a rendering regression cannot mask a
// server-side timeout or cause a false positive for an unsubmitted attempt.
for (const semester of [false, true]) {
  const kind = semester ? 'semester' : 'unit'
  const api = origin + (semester ? '/api/program-exam' : '/api/exam')
  async function expireAttempt(page: Page, withDraft: boolean) {
    const { exam, attempts, programId } = await fixture(page, semester)
    const examId = exam.id
    if(!semester){
      const preview=await page.request.get(api+'/detail?examId='+examId)
      expect(preview.status()).toBe(200)
      expect(await preview.json()).toMatchObject({exam:{startedAt:null,draftScope:null},questions:[]})
      expect(await attempts()).toHaveLength(0)
    }
    const started = semester
      ? await page.request.post(api + '/start', { data: { examId } })
      : await page.request.post(api + '/detail', { data: { examId,expectedProgramId:programId } })
    expect(started.status()).toBe(200)
    const detail = await (await page.request.get(api + '/detail?examId=' + examId)).json()
    const [first] = await attempts()
    expect(first.status).toBe('STARTED')
    const examType = semester ? 'PROGRAM' : 'UNIT'
    const draftUrl = origin + '/api/exam-draft?examId=' + examId + '&examType=' + examType
    if (withDraft) {
      const saved = await page.request.post(origin + '/api/exam-draft', {
        data: {
          examId,
          examType,
          current: 0,
          startedAtMs: String((('startedAt' in first && first.startedAt) || first.createdAt).getTime()),
          answers: [{ questionId: detail.questions[0].id, selectedOption: 1 }],
        },
      })
      expect(saved.status()).toBe(200)
      const before = await page.request.get(draftUrl)
      expect((await before.json()).draft.answers[0].selectedOption).toBe(1)
    }
    const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
    // Age only this synthetic attempt past the published duration and grace.
    const old = new Date(now.getTime() - (detail.exam.durationMin + 10) * 60000)
    if (semester)
      await db.programExamAttempt.update({ where: { id: first.id }, data: { startedAt: old, createdAt: old } })
    else await db.examAttempt.update({ where: { id: first.id }, data: { createdAt: old } })
    const result = await page.request.post(api + '/submit', {
      data: {
        examId,
        durationUsedMin: 1,
        answers: [{ questionId: detail.questions[0].id, selectedOption: 0 }],
      },
    })
    expect(result.status()).toBe(409)
    expect((await result.json()).code).toBe(semester ? 'ATTEMPT_EXPIRED' : 'UNIT_EXAM_EXPIRED')
    expect(await attempts()).toMatchObject([{ id: first.id, status: 'EXPIRED' }])
    return { examId, draftUrl, first, attempts, programId }
  }

  test(kind + ' server expiry is distinct from a network failure', async ({ page }) => {
    await expireAttempt(page, false)
  })

  test(kind + ' fresh attempt must not inherit expired draft', async ({ page }) => {
    const { examId, draftUrl, first, attempts,programId } = await expireAttempt(page, true)
    if(!semester){
      const preview=await page.request.get(api+'/detail?examId='+examId)
      expect(preview.status()).toBe(200)
      expect(await preview.json()).toMatchObject({exam:{startedAt:null,draftScope:null},questions:[]})
      expect(await attempts()).toHaveLength(1)
    }
    const fresh = semester
      ? await page.request.post(api + '/start', { data: { examId } })
      : await page.request.post(api + '/detail', { data:{examId,expectedProgramId:programId} })
    expect(fresh.status()).toBe(200)
    const all = await attempts()
    expect(all).toHaveLength(2)
    const active = all.find((a) => a.status === 'STARTED')
    expect(active?.id).toBeTruthy()
    expect(active?.id).not.toBe(first.id)
    const read = await page.request.get(draftUrl)
    expect(read.status()).toBe(200)
    expect((await read.json()).draft, 'a new server attempt must start with a clean draft').toBeNull()
  })

  test(kind + ' stale tab cannot save, erase or submit the next attempt', async ({ page }) => {
    const { examId, draftUrl, first, attempts,programId } = await expireAttempt(page, true)
    expect((await page.request.post(api+(semester?'/start':'/detail'),{data:semester?{examId}:{examId,expectedProgramId:programId}})).ok()).toBeTruthy()
    const detail = await (await page.request.get(api + '/detail?examId=' + examId)).json()
    const scope = detail.exam.draftScope
    expect(scope.attemptId).not.toBe(first.id)
    const answers = [{ questionId: detail.questions[0].id, selectedOption: 0 }]
    const save = (data: object) => page.request.post(origin + '/api/exam-draft', { data: { ...data, answers } })
    const oldTime = String((('startedAt' in first && first.startedAt) || first.createdAt).getTime())
    const stale = { ...scope, attemptId: first.id, startedAtMs: oldTime }
    expect((await save(stale)).status()).toBe(409)
    expect((await save({ examId, examType: scope.examType })).status()).toBe(409)
    expect((await save({ examId, examType: scope.examType, startedAtMs: oldTime })).status()).toBe(409)
    expect((await (await page.request.get(draftUrl)).json()).draft).toBeNull()
    expect((await save(scope)).status()).toBe(200)
    const current = (await (await page.request.get(draftUrl)).json()).draft
    expect(current).toMatchObject({ ...scope, answers })
    const oldUrl = draftUrl + '&attemptId=' + first.id
    expect((await (await page.request.get(oldUrl)).json()).draft).toBeNull()
    const rejected = await save({ ...scope, attemptId: first.id, expectedUpdatedAt: current.updatedAt })
    expect(rejected.status()).toBe(409)
    expect(await rejected.json()).not.toHaveProperty('draft')
    expect((await page.request.delete(oldUrl)).status()).toBe(409)
    expect((await page.request.delete(draftUrl)).status()).toBe(409)
    const submit = await page.request.post(api + '/submit', {
      data: { examId, attemptId: first.id, durationUsedMin: 1, answers },
    })
    expect(submit.status()).toBe(409)
    expect((await submit.json()).code).toBe('ATTEMPT_CHANGED')
    expect((await (await page.request.get(draftUrl)).json()).draft).toEqual(current)
    expect((await attempts()).filter((a) => a.status === 'STARTED').map((a) => a.id)).toEqual([scope.attemptId])
  })

  test(kind + ' switch program then account in the same browser', async ({ page }) => {
    test.setTimeout(180000)
    const { exam, programId, where, attempts, unit } = await fixture(page, semester)
    const other = await addProgram(where.userId, semester)
    const open = async (id: string) => {
      const cloud = page.waitForResponse((r) => r.url().startsWith(origin + '/api/exam-draft?examId=' + id))
      await page.goto(origin + '/exam/' + id + (semester ? '?kind=final' : ''), {
        waitUntil: 'domcontentloaded',
      })
      if(!semester){
        const button=page.getByRole('button',{name:'ابدأ الامتحان',exact:true})
        await expect(button).toBeVisible()
        await expect(page.getByRole('radio')).toHaveCount(0)
        await button.click()
      }
      expect((await (await cloud).json()).draft).toBeNull()
      if (semester) await page.getByRole('button', { name: /بدء الامتحان بدون/ }).click()
      const choice = page.getByRole('radio').first()
      await expect(choice).toBeVisible()
      return choice
    }
    const choice = await open(exam.id)
    const ack = page.waitForResponse(
      (r) => r.url() === origin + '/api/exam-draft' && r.request().method() === 'POST',
    )
    await choice.check()
    expect((await ack).ok()).toBeTruthy()
    const [original] = await attempts()
    const otherChoice = await open(other.exam.id)
    await expect(otherChoice).not.toBeChecked()
    expect(await other.attempts()).toHaveLength(1)
    expect((await other.attempts())[0].id).not.toBe(original.id)
    expect(await attempts()).toEqual([original])
    await page.goto('about:blank')
    expect((await page.request.post(origin + '/api/auth/logout')).ok()).toBeTruthy()
    const pwd = crypto.randomUUID()
    const second = await db.user.create({
      data: {
        email: pwd + '@example.invalid',
        name: 'حساب ثان',
        password: hashPassword(pwd),
        emailVerifiedAt: new Date(),
      },
    })
    await db.enrollment.create({
      data: {
        userId: second.id,
        programId,
        studyMode: 'AI_SELF_STUDY',
        examReadiness: '[1]',
        completedUnits: JSON.stringify([unit.id]),
      },
    })
    const login = await page.request.post(origin + '/api/auth/login', {
      data: { email: second.email, password: pwd },
    })
    expect((await login.json()).user.id).toBe(second.id)
    // Observe beyond ExamView's autosave debounce, even if initially blank.
    const unexpectedSaves: string[] = []
    page.on('request', (request) => {
      if (request.url() === origin + '/api/exam-draft' && request.method() === 'POST')
        unexpectedSaves.push(request.postDataJSON().examId)
    })
    const secondChoice = await open(exam.id)
    const secondWhere = { userId: second.id, examId: exam.id }
    const current = semester
      ? await db.programExamAttempt.findMany({ where: secondWhere })
      : await db.examAttempt.findMany({ where: secondWhere })
    expect(current).toHaveLength(1)
    expect(current[0].id).not.toBe(original.id)
    expect(await attempts()).toEqual([original])
    await expect
      .soft(secondChoice, 'new account must never see the previous answer')
      .not.toBeChecked({ timeout: 3000 })
    // Negative assertion needs an observation period longer than the 1.8s debounce.
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect.soft(unexpectedSaves).toEqual([])

    expect(await db.examDraft.count({ where: secondWhere })).toBe(0)
  })
}

for (const semester of [false, true]) {
  test((semester ? 'semester' : 'unit') + ' offline choice and concurrent revision keep the same attempt', async ({ page }) => {
    test.setTimeout(150000)
    const { exam, attempts, where } = await fixture(page, semester)
    const draftURL = origin + '/api/exam-draft'
    const open = async () => {
      const read = page.waitForResponse(r => r.url().startsWith(draftURL + '?examId=' + exam.id))
      await page.goto(origin + '/exam/' + exam.id + (semester ? '?kind=final' : ''), { waitUntil: 'domcontentloaded' })
      if(!semester){
        const button=page.getByRole('button',{name:'ابدأ الامتحان',exact:true})
        const radio=page.getByRole('radio').first()
        await button.or(radio).first().waitFor({state:'visible'})
        if(await button.isVisible())await button.click()
      }
      expect((await read).ok()).toBeTruthy()
      if (semester) await page.getByRole('button', { name: /بدء الامتحان بدون/ }).click()
      await expect(page.getByRole('radio').first()).toBeVisible()
    }
    await open()
    const [first] = await attempts()
    const response = () => page.waitForResponse(r => r.url() === draftURL && r.request().method() === 'POST')
    const radio = page.getByRole('radio')
    const ack = response()
    await radio.first().check()
    expect((await ack).status()).toBe(200)
    const failed = page.waitForEvent('requestfailed', r => r.url() === draftURL)
    await page.context().setOffline(true)
    await radio.nth(1).check()
    await failed
    await page.context().setOffline(false)
    await open()
    await expect(radio.first()).toBeChecked()
    const choice = page.getByRole('button', { name: 'استخدام إجابات الجهاز وحفظها' })
    await expect(choice).toBeVisible()
    const record = () => db.examDraft.findFirstOrThrow({ where })
    expect(JSON.parse((await record()).answersJson)[0].selectedOption).toBe(0)
    const saved = response()
    await choice.click()
    expect((await saved).status()).toBe(200)
    await expect(radio.nth(1)).toBeChecked()
    const revision = await record()
    expect(JSON.parse(revision.answersJson)[0].selectedOption).toBe(1)

    // A second client saves while this page still has the previous revision.
    const read = await page.request.get(draftURL + '?examId=' + exam.id + '&examType=' + revision.examType)
    const { draft } = await read.json()
    const other = await page.request.post(draftURL, {
      data: { ...draft, expectedUpdatedAt: draft.updatedAt, answers: [{ ...draft.answers[0], selectedOption: 2 }] },
    })
    expect(other.status()).toBe(200)
    const conflict = response()
    await radio.first().check()
    expect((await conflict).status()).toBe(409)
    await page.getByRole('button', { name: 'اعتماد النسخة السحابية' }).click()
    await expect(radio.nth(2)).toBeChecked()
    expect(JSON.parse((await record()).answersJson)[0].selectedOption).toBe(2)
    expect(await attempts()).toEqual([first])
  })
}

test('account-bound comprehensive invitation only starts on confirmation and resumes in the corner', async ({ page }) => {
  test.setTimeout(120000)
  const { where, programId } = await fixture(page, false)
  const userId = where.userId
  const enrollment = await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId, programId } } })
  const exam = await db.comprehensiveExam.create({ data: {
    programId, status: 'READY', level: 'DIPLOMA', title: 'اختبار المعادلة الوهمي',
    questions: { create: { order: 1, type: 'MCQ', text: 'سؤال اصطناعي', source: 'MANUAL', status: 'APPROVED',
      options: JSON.stringify(['أ', 'ب', 'ج', 'د']), correctAnswer: '0' } },
  } })
  const candidate = await db.comprehensiveExamCandidate.create({ data: {
    userId, examId: exam.id, status: 'APPROVED', submittedBy: 'ADMIN', fullName: 'مرشح وهمي',
    email: crypto.randomUUID() + '@example.invalid', nationalId: crypto.randomUUID(),
    idDocumentFileKey: 'qa', idDocumentFileName: 'qa', externalCertificateFileKey: 'qa', externalCertificateFileName: 'qa',
  } })
  const invitation = await db.comprehensiveExamInvitation.create({ data: {
    candidateId: candidate.id, token: crypto.randomUUID().replaceAll('-', '').repeat(2),
    expiresAt: new Date(Date.now() + 3600000),
  } })
  const url = origin + '/api/campus/exam-invitations?programId=' + programId + '&enrollmentId=' + enrollment.id
  const list = await (await page.request.get(url)).json()
  expect(list.invitations).toMatchObject([{ id: invitation.id, status: 'PENDING' }])
  expect(JSON.stringify(list)).not.toContain(invitation.token)
  expect((await page.request.get(url + 'x')).status()).toBe(403)
  const attempts = () => db.comprehensiveExamAttempt.findMany({ where: { invitationId: invitation.id } })
  const work = origin + '/campus/work/' + programId + '/exams'
  const enter = async () => {
    await page.goto(work, { waitUntil: 'domcontentloaded' })
    await page.getByText('دعوات الامتحان الشامل للمعادلة', { exact: true }).click()
  }
  await enter()
  expect(await attempts()).toHaveLength(0)
  const opened = page.waitForResponse(r => r.url() === url && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'بدء الامتحان الشامل' }).click()
  const body = await (await opened).json()
  expect(body.status).toBe('STARTED')
  expect(body.questions[0]).not.toHaveProperty('correctAnswer')
  expect(JSON.stringify(body)).not.toContain(invitation.token)
  const [first] = await attempts()
  await page.getByRole('radio').first().check()
  await enter()
  await page.getByRole('button', { name: 'استئناف الامتحان الشامل' }).click()
  await expect(page.getByRole('radio').first()).toBeChecked()
  expect(await attempts()).toEqual([first])
  const send = page.waitForResponse(r => r.url() === url && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'تسليم الامتحان', exact: true }).click()
  expect((await send).ok()).toBeTruthy()
  expect(await attempts()).toMatchObject([{ id: first.id, status: 'GRADED' }])
  const other = await fixture(page, false)
  expect(other.where.userId).not.toBe(userId)
  expect((await page.request.get(url)).status()).toBe(403)
  for (const action of ['open', 'submit']) {
    expect((await page.request.post(url, { data: { action, invitationId: invitation.id, attemptId: first.id, answers: [] } })).status()).toBe(403)
  }
})

test('semester appeal from the official result has one owner and no duplicate', async ({ page }) => {
  test.setTimeout(150000)
  const { frame, radio, attempts, first, programId } = await launch(page, true)
  await radio.nth(1).check()
  await frame.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
  await frame.getByRole('button', { name: 'اعتراض على النتيجة' }).click()
  const reason = 'طلب مراجعة اصطناعي لتصحيح سؤال الفصل'
  await frame.getByPlaceholder(/اكتب سبب الاعتراض بالتفصيل/).fill(reason)
  const url = origin + '/api/program-exam/appeal'
  const response = page.waitForResponse(r => r.url() === url && r.request().method() === 'POST')
  await frame.getByRole('button', { name: 'إرسال الاعتراض للمراجعة اليدوية' }).click()
  expect((await response).ok()).toBeTruthy()
  expect(await attempts()).toMatchObject([{ id: first.id, appealStatus: 'PENDING', appealReason: reason }])
  const official = await page.request.get(url + '?programId=' + programId)
  expect((await official.json()).attempts).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: first.id, kind: 'SEMESTER', status: 'PENDING' }),
  ]))
  const repeat = await page.request.post(url, { data: { attemptId: first.id, reason } })
  expect(repeat.status()).toBe(409)
  expect(await attempts()).toHaveLength(1)
})

test('semester raise requires consent and round-trips to the official decision', async ({ page }) => {
  test.setTimeout(150000)
  const { frame, radio, room, programId } = await launch(page, true)
  await radio.first().check()
  const result = page.waitForResponse(r => r.url() === origin + '/api/program-exam/submit')
  await frame.getByRole('button', { name: 'تسليم وتصحيح آلي' }).click()
  expect((await result).ok()).toBeTruthy()
  await room.getByRole('button', { name: 'إغلاق والعودة للمقر' }).click()
  await room.getByRole('button', { name: /مراجعة ورفع نتيجة الفصل/ }).click()
  const confirm = room.getByRole('button', { name: /تأكيد طلب رفع نتيجة الفصل/ })
  await expect(confirm).toBeDisabled()
  await room.getByRole('checkbox', { name: /أطلب إنهاء هذا/ }).check()
  const decision = page.waitForResponse(r => r.url() === origin + '/api/progress' && r.request().method() === 'POST')
  await confirm.click()
  const response = await decision
  expect(response.ok()).toBeTruthy()
  const { status } = (await response.json()).decision
  expect(['INTENT', 'RAISED']).toContain(status)
  const progress = await (await page.request.get(origin + '/api/progress?programId=' + programId)).json()
  expect(progress.semesterExams[0].decisionBrief.decision.status).toBe(status)
  expect(await db.semesterDecision.count({ where: { enrollmentId: progress.enrollmentId, semester: 1 } })).toBe(1)
})
