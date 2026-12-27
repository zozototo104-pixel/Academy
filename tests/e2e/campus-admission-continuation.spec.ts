// Dedicated synthetic admission continuation in the official campus iframe.
// Deliberately separate from the existing mixed-journey suite.
import { test, expect, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '../../src/lib/password'

const origin = 'https://127.0.0.1:3188'
const expectedDatabase = 'postgresql://campus_admission_local@127.0.0.1:55549/campus_admission_fixture'
const enabled = process.env.CAMPUS_ADMISSION_CONTINUATION_LOCAL === '1'
test.skip(!enabled, 'requires the dedicated disposable admission continuation runner')
const db = new PrismaClient({ datasources: { db: { url: expectedDatabase } } })
test.use({
  ignoreHTTPSErrors: true, trace: 'off', video: 'off',
  viewport: { width: 390, height: 844 }, hasTouch: true,
  actionTimeout: 20000, serviceWorkers: 'block',
})
test.beforeAll(async () => {
  expect(process.env.CAMPUS_ADMISSION_CONTINUATION_LOCAL).toBe('1')
  expect([process.env.E2E_BASE_URL, process.env.NEXT_PUBLIC_APP_URL, process.env.DATABASE_URL, process.env.DIRECT_URL]).toEqual([origin, origin, expectedDatabase, expectedDatabase])
  expect(process.env.AACT_ALLOW_LOCAL_UPLOADS).toBe('true')
  expect(process.env.AI_AUTO_MODE_ENABLED).toBe('false')
  for (const key of ['SMTP_HOST', 'AACT_S3_ENDPOINT', 'AACT_S3_ACCESS_KEY_ID', 'AACT_S3_SECRET_ACCESS_KEY', 'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'VERCEL_AUTOMATION_BYPASS_SECRET']) {
    expect(process.env[key], 'No external credential: ' + key).toBeFalsy()
  }
  const [identity] = await db.$queryRaw<{ name: string; username: string }[]>`SELECT current_database() AS name, current_user AS username`
  expect(identity).toEqual({ name: 'campus_admission_fixture', username: 'campus_admission_local' })
  expect(await db.user.count()).toBe(0)
})
test.afterAll(async () => { if (enabled) await db.$disconnect() })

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
async function services(page: Page) {
  const list = page
    .locator('details')
    .filter({ has: page.locator('summary').filter({ hasText: /^الخدمات المتاحة/ }) })
    .last()
  if ((await list.getAttribute('open')) === null) await list.locator('summary').first().tap()
}
test('incomplete admission from campus resumes saved files and commits once after lost responses', async ({ page }) => {
  const owner = await actor('طالب اختبار محلي')
  const other = await actor('طالب آخر تجريبي')
  const p = await program('برنامج الاستكمال التجريبي')
  await db.program.update({ where: { id: p.id }, data: {
    registrationStatus: 'OPEN', active: true, admissionRules: { requiredDocuments: ['PHOTO', 'ID'], minAge: 16 },
  } })
  const context = async () => {
    const response = await page.request.get(origin + '/api/campus/context')
    expect(response.status()).toBe(200)
    return response.json()
  }
  const api = origin + '/api/admissions'
  const file = {
    name: 'fixture.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0i8AAAAASUVORK5CYII=', 'base64'),
  }
  await login(page, owner)
  const staged = await page.request.post(api, { multipart: {
    fullName: owner.name, email: owner.email, phone: '+970599000000', country: 'فلسطين',
    programId: p.id, program: p.titleAr, nationalId: 'AUDIT-123456', birthDate: '1995-01-01',
    education: 'HIGH_SCHOOL', acknowledged: 'true', stagedUpload: 'true', doc_PHOTO: file,
  } })
  expect(staged.status()).toBe(200)
  const { applicationId, reference } = await staged.json()
  const decision = { applicationId, reference, resume: true }
  const mine = async () => (await (await page.request.get(api + '?mine=1')).json()).applications
  const counts = () => Promise.all([
    db.payment.count({ where: { admissionId: applicationId } }),
    db.auditLog.count({ where: { entityId: applicationId, action: 'SUBMIT_ADMISSION' } }),
    db.notification.count({ where: { userId: owner.id, type: 'ADMISSION' } }),
    db.enrollment.count({ where: { userId: owner.id, programId: p.id } }),
  ])
  const applicationList = await mine()
  expect(applicationList).toHaveLength(1)
  const [first] = applicationList
  expect(first).toMatchObject({ id: applicationId, reference, status: 'UPLOADING_DOCUMENTS', canResumeDocumentUpload: true })
  expect(first.documents.map(d => d.docType)).toEqual(['PHOTO'])
  expect(first.pendingUploadDocs.map(d => d.type)).toEqual(['ID'])
  expect((await page.request.post(api + '/finalize', { data: decision })).status()).toBe(400)
  await login(page, other)
  expect(await mine()).toEqual([])
  const hidden = await context()
  expect(hidden.programs.some(item => item.id === p.id)).toBe(false)
  expect(hidden.cards.some(item => item.programId === p.id && item.href === '/apply?tab=track')).toBe(false)
  const limited = (await (await page.request.get(api + '?ref=' + reference)).json()).application
  expect(limited).toMatchObject({ publicTracking: true, documents: [], payments: [] })
  expect(limited).not.toHaveProperty('id')
  expect((await page.request.post(api + '/files', { multipart: { applicationId, docType: 'ID', file } })).status()).toBe(403)
  expect((await page.request.post(api + '/finalize', { data: decision })).status()).toBe(403)
  expect(await counts()).toEqual([0, 0, 0, 0])
  await login(page, owner)

  const checkScope = async () => {
    const data = await context()
    expect(data.programs.find(item => item.id === p.id)).toMatchObject({ applicantOnly: true, supervisor: null })
    expect(data.programs.some(item => item.id === p.id && (item.study || item.humanSupervisor))).toBe(false)
    expect(data.cards.some(item => item.programId === p.id && ['advisor', 'lecturer'].includes(item.desk))).toBe(false)
    return data.cards.find(item => item.programId === p.id && item.desk === 'admissions-officer' && item.href === '/apply?tab=track')
  }
  const partial = await checkScope()
  expect(partial.detail).toContain(first.pendingUploadDocs[0].label)

  let uploads = 0
  const submissions: boolean[] = []
  // Let the browser send its native multipart body. WebKit cannot reliably
  // replay a file via route.fetch(). Lose only the committed response.
  await page.addInitScript(url => {
    const send = window.fetch.bind(window)
    // A Proxy preserves the original fetch's callable type and properties
    // (including Bun's ambient fetch extensions at compile time).
    window.fetch = new Proxy(window.fetch, {
      async apply(_target, _receiver, args: Parameters<typeof fetch>) {
        const response = await send(...args)
        if (response.url === url && response.ok && args[1]?.method === 'POST') {
          await response.arrayBuffer()
          throw new TypeError('Failed to fetch')
        }
        return response
      },
    })
  }, api + '/files')
  page.on('request', req => {
    if (req.url() === api + '/files' && req.method() === 'POST') uploads++
  })
  await page.route(api + '/finalize', async route => {
    expect(route.request().postDataJSON()).toMatchObject(decision)
    const saved = await route.fetch()
    expect(saved.status()).toBe(200)
    submissions.push((await saved.json()).newStudySubmission)
    if (submissions.length === 1) return route.abort()
    await route.fulfill({ response: saved })
  })
  await directory(page)
  await page.getByRole('button', { name: /مسؤولة القبول/ }).first().tap()
  await page.getByRole('tab', { name: 'خيارات الموظف' }).tap()
  await services(page)
  const card = page.getByText(partial.detail, { exact: true })
  await expect(card).toContainText(first.pendingUploadDocs[0].label)
  await page.getByText('تتبّع الطلب', { exact: true }).first().tap()
  const view = page.frameLocator(frame)
  await expect(view.getByPlaceholder('AACT-2026-...')).toBeVisible({ timeout: 60000 })
  expect(new URL(page.url()).pathname).toBe('/campus')
  await expect(page.locator(frame)).toHaveCount(1)
  const referenceInput = view.getByPlaceholder('AACT-2026-...')
  // The authenticated applicant has exactly one incomplete application.
  // The official mine reader pre-fills its reference asynchronously.
  // Assert the real prefill instead of typing into that same field while
  // the official source is loading; the following GET must still use it.
  await expect(referenceInput, 'official applicant reference before submitting').toHaveValue(reference)
  const tracked = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.origin === origin && url.pathname === '/api/admissions' &&
      url.searchParams.has('ref') && response.request().method() === 'GET'
  })
  await view.getByRole('button', { name: 'بحث', exact: true }).tap()
  const trackingResponse = await tracked
  const submittedRef = new URL(trackingResponse.url()).searchParams.get('ref')
  console.log('ADMISSION_TRACKING_DISPOSABLE', JSON.stringify({
    expectedLength: reference.length, submittedLength: submittedRef?.length ?? null,
    same: submittedRef === reference, status: trackingResponse.status(),
  }))
  expect(submittedRef, 'browser must submit the exact synthetic reference').toBe(reference)
  expect(trackingResponse.status(), 'official tracking must locate the staged record').toBe(200)
  expect((await trackingResponse.json()).application).toMatchObject({ id: applicationId, canResumeDocumentUpload: true })
  const recovery = view.getByRole('region', { name: 'استكمال مستندات الطلب' })
  await expect(recovery).toBeVisible()
  await expect(recovery.locator('[id$="-PHOTO"]')).toHaveCount(0)
  await recovery.getByLabel(first.pendingUploadDocs[0].label).setInputFiles(file)
  const complete = recovery.getByRole('button', { name: 'إكمال تقديم الطلب' })
  const upload = page.waitForResponse(res => res.url() === api + '/files' && res.request().method() === 'POST')
  await complete.tap()
  const saved = await upload
  expect(saved.status()).toBe(200)
  expect((await saved.json()).document.docType).toBe('ID')
  await expect(recovery.getByRole('alert')).toContainText('لم يكتمل تقديم الطلب')
  await expect(recovery.getByText('جميع المستندات المطلوبة محفوظة. أكمل تقديم الطلب.')).toBeVisible()
  expect(uploads).toBe(1)
  expect(submissions).toEqual([])
  expect(await counts()).toEqual([0, 0, 0, 0])
  expect((await checkScope()).detail).not.toContain('الوثائق الناقصة')
  await complete.tap()
  await expect(view.getByRole('heading', { name: 'فواتير الطلب' })).toBeVisible()
  expect(submissions).toEqual([true, false])
  expect(uploads).toBe(1)
  const rows = await mine()
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ id: applicationId, reference, status: 'AWAITING_FEE', supervisorName: null })
  expect(rows[0].documents.map(d => d.docType).sort()).toEqual(['ID', 'PHOTO'])
  expect(rows[0].documents).toContainEqual(expect.objectContaining({ id: first.documents[0].id }))
  expect(rows[0].payments).toHaveLength(1)
  expect(rows[0].payments[0]).toMatchObject({ purpose: 'APPLICATION_FEE', status: 'UNPAID' })
  await expect(view.getByText(rows[0].payments[0].invoiceNo, { exact: true })).toBeVisible()
  expect(await counts()).toEqual([1, 1, 1, 0])
  expect((await checkScope()).detail).toContain('بانتظار رسوم التقديم')
  expect(await db.emailLog.count({ where: { to: owner.email, status: 'SENT' } })).toBe(0)
  expect(new URL(page.url()).pathname).toBe('/campus')
  console.log('ADMISSION_CONTINUATION_DISPOSABLE: official campus iframe, saved documents, duplicate-free fee and audit, owner isolation passed')
})
