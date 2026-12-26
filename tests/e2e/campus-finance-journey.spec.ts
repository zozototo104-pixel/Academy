import { expect, request as apiRequest, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

const required = process.env.CAMPUS_FINANCE_E2E_REQUIRED === '1'
const dbUrl = process.env.CAMPUS_FINANCE_TEST_DB || ''
const parsed = (() => { try { return new URL(dbUrl) } catch { return null } })()
const dbName = 'academy_campus_finance'
const safeDb = parsed?.protocol === 'postgresql:' && parsed.hostname === '127.0.0.1' &&
  parsed.port === '5432' && parsed.pathname === '/' + dbName && !parsed.search && !parsed.hash
const db = new PrismaClient({ datasources: { db: { url: safeDb ? dbUrl : 'postgresql://unused@127.0.0.1:1/academy_campus_finance' } } })
const tag = 'finance-e2e-' + randomBytes(5).toString('hex')
const student = { id: tag+'-student', name: 'طالب المالية التجريبي', email: tag+'@example.test', role: 'STUDENT', status: 'ACTIVE', emailVerifiedAt: new Date(), password: 'fixture-only' }
const foreign = { ...student, id: tag+'-foreign', email: tag+'-foreign@example.test' }
const token = randomBytes(24).toString('base64url')
const otherToken = randomBytes(24).toString('base64url')
const program = tag+'-program'
const secondProgram = tag+'-program-b'
const request = tag+'-request'
const approved = tag+'-approved'
const other = tag+'-other'
const concurrentAppeal = tag+'-concurrent-appeal'
const concurrentInvoice = tag+'-concurrent-invoice'
const admissionIds = [request, approved, other, concurrentAppeal, concurrentInvoice]
const proofInvoice = tag+'-proof'
const secondInvoice = tag+'-second'
const foreignInvoice = tag+'-foreign-invoice'
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
let verified = false

test.skip(!required, 'Dedicated disposable finance browser job only')

test.beforeAll(async ({ baseURL }) => {
  if (!safeDb || process.env.DATABASE_URL !== dbUrl || process.env.DIRECT_URL !== dbUrl || !baseURL || !/^https?:\/\/127\.0\.0\.1:\d+\/?$/.test(baseURL)) throw new Error('Disposable loopback finance DB/server required')
  const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (row?.name !== dbName) throw new Error('Incorrect fixture database')
  if (await db.user.count({ where: { role: 'ADMIN' } })) throw new Error('Finance fixture DB must not contain administrators')
  verified = true
  await db.user.createMany({ data: [student, foreign] })
  await db.session.createMany({ data: [
    { token: sha(token), userId: student.id, expiresAt: new Date(Date.now()+3600000) },
    { token: sha(otherToken), userId: foreign.id, expiresAt: new Date(Date.now()+3600000) },
  ] })
  for (const id of [program, secondProgram]) await db.program.create({ data: { id, slug: id, titleAr: 'برنامج المالية التجريبي '+id, category: 'DIPLOMA', description: 'QA', active: true, price: 400, maxStudyDays: 90 } })
  for (const [id, owner] of [[request, student], [approved, student], [other, foreign], [concurrentAppeal, student], [concurrentInvoice, student]] as const) {
    await db.admissionApplication.create({ data: { id, reference: id, fullName: owner.name, email: owner.email, userId: owner.id, phone: '000', country: 'TEST', education: 'BACHELOR', program: id, programId: id === approved ? secondProgram : program, status: 'AWAITING_TUITION' } })
    await db.payment.create({ data: { invoiceNo: id+'-fee', description: 'Synthetic fee', purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', userId: owner.id, payerEmail: owner.email, admissionId: id, receiptNo: id+'-receipt', paidAt: new Date() } })
    await db.payment.create({ data: { invoiceNo: id+'-tuition', description: 'Synthetic tuition', purpose: 'TUITION', amount: 400, amountCents: 40000, status: 'UNPAID', userId: owner.id, payerEmail: owner.email, admissionId: id } })
  }
  await db.tuitionInstallmentAppeal.create({ data: { admissionId: approved, userId: student.id, programId: secondProgram, status: 'APPROVED', requestedInitialAmount: 100, approvedInitialAmount: 100 } })
  await db.tuitionInstallmentAppeal.create({ data: { admissionId: concurrentInvoice, userId: student.id, programId: program, status: 'APPROVED', requestedInitialAmount: 100, approvedInitialAmount: 100 } })
  await db.payment.create({ data: { invoiceNo: concurrentInvoice+'-paid-first', description: 'Synthetic paid initial installment', purpose: 'TUITION_INSTALLMENT', amount: 100, amountCents: 10000, status: 'PAID', userId: student.id, payerEmail: student.email, admissionId: concurrentInvoice, receiptNo: concurrentInvoice+'-paid-receipt', paidAt: new Date() } })
  for (const [id, owner] of [[proofInvoice, student], [secondInvoice, student], [foreignInvoice, foreign]] as const) {
    await db.payment.create({ data: { id, invoiceNo: id, description: 'Synthetic manual receipt', purpose: 'OTHER', amount: 45, amountCents: 4500, status: 'UNPAID', method: 'DIRECT_PAYMENT', userId: owner.id, payerEmail: owner.email } })
  }
})

test.afterAll(async () => {
  if (verified) {
    await db.paymentProof.deleteMany({ where: { paymentId: { in: [proofInvoice, secondInvoice, foreignInvoice] } } })
    await db.payment.deleteMany({ where: { userId: { in: [student.id, foreign.id] } } })
    await db.tuitionInstallmentAppeal.deleteMany({ where: { admissionId: { in: admissionIds } } })
    await db.admissionApplication.deleteMany({ where: { id: { in: admissionIds } } })
    await db.program.deleteMany({ where: { id: { in: [program, secondProgram] } } })
    await db.session.deleteMany({ where: { userId: { in: [student.id, foreign.id] } } })
    await db.user.deleteMany({ where: { id: { in: [student.id, foreign.id] } } })
  }
  await db.$disconnect()
})

async function login(page: Page, baseURL: string, value: string) {
  await page.context().clearCookies()
  await page.context().addCookies([{ name: 'aact_session', value, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Lax' }])
  // Block all external browser requests, but use the real local application and API.
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL).origin ? route.continue() : route.abort())
}
// Create the reviewer only after student writes, in a separate cookie jar.
async function readAsAdmin(baseURL: string, path: '/api/admin/payments' | '/api/admin/admissions') {
  const id = tag+'-reviewer'
  const session = randomBytes(24).toString('base64url')
  const client = await apiRequest.newContext({ baseURL, extraHTTPHeaders: { cookie: 'aact_session='+session } })
  try {
    await db.user.create({ data: { ...student, id, email: id+'@example.test', role: 'ADMIN' } })
    await db.session.create({ data: { token: sha(session), userId: id, expiresAt: new Date(Date.now()+60000) } })
    const response = await client.get(path, { maxRedirects: 0 })
    expect(response.status()).toBe(200)
    expect(await db.notification.count({ where: { userId: id } })).toBe(0)
    return await response.json()
  } finally {
    await client.dispose()
    await db.session.deleteMany({ where: { userId: id } })
    await db.user.deleteMany({ where: { id } })
  }
}

async function dropCommittedResponse(page: Page, endpoint: string) {
  let calls = 0
  await page.route('**'+endpoint, async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    calls++
    const response = await route.fetch({ maxRetries: 0 })
    expect(response.ok()).toBeTruthy()
    return route.abort('failed')
  })
  return () => calls
}

test('real counter: invoice selection, cancel, explicit receipt confirmation, lost response and duplicate, foreign account denied', async ({ page, baseURL }) => {
  await login(page, baseURL!, token)
  await page.goto('/campus/counter/payments?invoice='+encodeURIComponent(proofInvoice))
  const selected = page.locator('[data-waiver-invoice="'+proofInvoice+'"]')
  const second = page.locator('[data-waiver-invoice="'+secondInvoice+'"]')
  await expect(selected).toBeVisible()
  await expect(second).toBeVisible()
  await expect(selected.getByRole('button', { name: 'تأكيد وإرسال الإثبات' })).toHaveCount(0)
  const missing = await page.request.post('/api/payments/proofs', { multipart: { paymentId: proofInvoice, amount: '45' } })
  expect(missing.status()).toBe(400)
  const buffer = Buffer.from('Synthetic receipt; no transfer occurred. '+tag)
  const file = { name: 'synthetic-proof.txt', mimeType: 'text/plain', buffer }
  await selected.locator('input[type=file]').setInputFiles(file)
  await expect(selected.getByRole('button', { name: 'تأكيد وإرسال الإثبات' })).toBeVisible()
  expect(await db.paymentProof.count({ where: { paymentId: proofInvoice } })).toBe(0)
  await selected.getByRole('button', { name: 'إلغاء الإثبات' }).click()
  expect(await db.paymentProof.count({ where: { paymentId: proofInvoice } })).toBe(0)
  await selected.locator('input[type=file]').setInputFiles(file)
  const confirm = selected.getByRole('button', { name: 'تأكيد وإرسال الإثبات' })
  const failedCalls = await abortBeforeCommit(page, '/api/payments/proofs')
  await confirm.click()
  await expect.poll(failedCalls).toBe(1)
  await expect(confirm).toBeEnabled()
  expect(await db.paymentProof.count({ where: { paymentId: proofInvoice } })).toBe(0)
  await page.unroute('**/api/payments/proofs')
  // WebKit route.fetch can omit file bytes. Keep the native multipart upload
  // intact and discard its response before the caller can consume it.
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = Object.assign(async (input: Parameters<typeof original>[0], init?: Parameters<typeof original>[1]) => {
      if (init?.method !== 'POST' || String(input) !== '/api/payments/proofs') return original(input, init)
      window.fetch = original
      await original(input, init)
      document.documentElement.dataset.receiptResponseDropped = 'true'
      throw new TypeError('Simulated lost receipt response')
    }, original)
  })
  const statuses: number[] = []
  page.on('response', response => {
    if (response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/payments/proofs') {
      statuses.push(response.status())
    }
  })
  await confirm.click()
  await expect(selected.getByText('إثبات الدفع قيد مراجعة الإدارة').first()).toBeVisible()
  await expect(selected.getByRole('button', { name: 'تأكيد وإرسال الإثبات' })).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-receipt-response-dropped', 'true')
  expect(statuses).toEqual([200])
  const saved = await db.paymentProof.findMany({ where: { paymentId: proofInvoice } })
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ checksum: sha(buffer), uploadedById: student.id, declaredAmountCents: 4500, status: 'PENDING' })
  expect(await db.paymentProof.count({ where: { paymentId: secondInvoice } })).toBe(0)
  expect(await db.payment.findUniqueOrThrow({ where: { id: proofInvoice } })).toMatchObject({ status: 'UNPAID', receiptNo: null })
  await selected.locator('input[type=file]').setInputFiles(file)
  await selected.getByRole('button', { name: 'تأكيد وإرسال الإثبات' }).click()
  await expect(selected.getByRole('button', { name: 'تأكيد وإرسال الإثبات' })).toHaveCount(0)
  expect(await db.paymentProof.count({ where: { paymentId: proofInvoice } })).toBe(1)
  const conflicting = await page.request.post('/api/payments/proofs', { multipart: { paymentId: proofInvoice, amount: '46', file: { name: file.name, mimeType: file.mimeType, buffer } } })
  expect(conflicting.status()).toBe(409)
  expect(await db.paymentProof.findUniqueOrThrow({ where: { id: saved[0].id } })).toMatchObject({ declaredAmountCents: 4500, checksum: sha(buffer) })
  await page.goto('/campus/counter/payments?invoice='+encodeURIComponent(foreignInvoice))
  await expect(page.getByRole('alert').getByText('الفاتورة المحددة غير متاحة', { exact: false })).toBeVisible()
  // Direct authenticated API must independently refuse a different account.
  const rejected = await page.request.post('/api/payments/proofs', { multipart: { paymentId: foreignInvoice, amount: '45', file: { name: file.name, mimeType: file.mimeType, buffer } } })
  expect(rejected.status()).toBe(404)
  expect(await db.paymentProof.count({ where: { paymentId: foreignInvoice } })).toBe(0)
  const { payments } = await readAsAdmin(baseURL!, '/api/admin/payments')
  expect(payments).toContainEqual(expect.objectContaining({
    id: proofInvoice, status: 'UNPAID', userId: student.id,
    proofs: [expect.objectContaining({ id: saved[0].id, status: 'PENDING', checksum: sha(buffer), declaredAmountCents: 4500 })],
  }))
  await login(page, baseURL!, otherToken)
  expect((await page.request.get('/api/admin/payments')).status()).toBe(403)
  await page.goto('/campus/counter/payments?invoice='+encodeURIComponent(proofInvoice))
  await expect(page.getByRole('alert').getByText('الفاتورة المحددة غير متاحة', { exact: false })).toBeVisible()
})

test('installment appeal and partial invoice: explicit confirmation, recover committed POST, no repeat and no second account', async ({ page, baseURL }) => {
  await login(page, baseURL!, token)
  await page.goto('/campus/counter/payments?plan='+request)
  await page.getByRole('button', { name: 'طلب تقسيط الرسوم' }).click()
  await page.getByPlaceholder('المبلغ الذي تستطيع دفعه الآن').fill('100')
  await page.getByPlaceholder('سبب الالتماس أو ظرف الدفع').fill('Synthetic QA')
  page.once('dialog', d => d.dismiss())
  await page.getByRole('button', { name: 'إرسال الالتماس' }).click()
  expect(await db.tuitionInstallmentAppeal.count({ where: { admissionId: request } })).toBe(0)
  const appealCalls = await dropCommittedResponse(page, '/api/tuition-appeals')
  page.once('dialog', d => d.accept())
  await page.getByRole('button', { name: 'إرسال الالتماس' }).click()
  await expect(page.getByText('التماس التقسيط قيد دراسة الإدارة.', { exact: false })).toBeVisible()
  await expect(page.locator('[data-finance-recovery=appeal]')).toContainText('لم نتمكن من إثبات نتيجة الإرسال')
  expect(appealCalls()).toBe(1)
  expect(await db.tuitionInstallmentAppeal.count({ where: { admissionId: request, userId: student.id, requestedInitialAmount: 100 } })).toBe(1)
  await page.goto('/campus/counter/payments?plan='+approved)
  const create = page.getByRole('button', { name: 'إنشاء فاتورة الدفعة الأولى' })
  await expect(create).toBeVisible()
  page.once('dialog', d => d.dismiss())
  await create.click()
  expect(await db.payment.count({ where: { admissionId: approved, purpose: 'TUITION_INSTALLMENT' } })).toBe(0)
  const invoiceCalls = await dropCommittedResponse(page, '/api/payments/installment')
  page.once('dialog', d => d.accept())
  await create.click()
  await expect(page.getByText('توجد فاتورة دفعة جزئية قيد السداد', { exact: false })).toBeVisible()
  await expect(page.locator('[data-finance-recovery=invoice]')).toContainText('لم نتمكن من إثبات نتيجة الإرسال')
  expect(invoiceCalls()).toBe(1)
  expect(await db.payment.findMany({ where: { admissionId: approved, purpose: 'TUITION_INSTALLMENT' } })).toMatchObject([{ status: 'UNPAID', amount: 100, receiptNo: null, userId: student.id }])
  const appeal = await db.tuitionInstallmentAppeal.findFirstOrThrow({ where: { admissionId: request } })
  const { applications } = await readAsAdmin(baseURL!, '/api/admin/admissions')
  expect(applications).toContainEqual(expect.objectContaining({
    id: request, programId: program,
    tuitionAppeal: expect.objectContaining({ id: appeal.id, status: 'PENDING', requestedInitialAmount: 100, reason: 'Synthetic QA' }),
  }))
  const { payments } = await readAsAdmin(baseURL!, '/api/admin/payments')
  expect(payments).toContainEqual(expect.objectContaining({
    admissionId: approved, purpose: 'TUITION_INSTALLMENT', amount: 100, status: 'UNPAID', userId: student.id,
  }))
  expect(applications).toContainEqual(expect.objectContaining({ id: approved, programId: secondProgram }))
  const foreignAttempt = await page.request.post('/api/tuition-appeals', { data: { admissionId: other, requestedInitialAmount: 100 } })
  expect(foreignAttempt.status()).toBe(403)
  expect(await db.tuitionInstallmentAppeal.count({ where: { admissionId: other } })).toBe(0)
  const foreignInstallment = await page.request.post('/api/payments/installment', { data: { admissionId: other, amount: 100 } })
  expect(foreignInstallment.status()).toBe(403)
  // A contradictory userId/email pair must not be authorized by either field alone.
  await db.admissionApplication.update({ where: { id: other }, data: { userId: student.id } })
  try {
    const [foreignAppeal, foreignPartial] = await Promise.all([
      page.request.post('/api/tuition-appeals', { data: { admissionId: other, requestedInitialAmount: 100 } }),
      page.request.post('/api/payments/installment', { data: { admissionId: other, amount: 100 } }),
    ])
    expect(foreignAppeal.status()).toBe(403)
    expect(foreignPartial.status()).toBe(403)
    expect(await db.tuitionInstallmentAppeal.count({ where: { admissionId: other } })).toBe(0)
    expect(await db.payment.count({ where: { admissionId: other, purpose: 'TUITION_INSTALLMENT' } })).toBe(0)
  } finally {
    await db.admissionApplication.update({ where: { id: other }, data: { userId: foreign.id } })
  }
  await login(page, baseURL!, otherToken)
  expect((await page.request.get('/api/admin/admissions')).status()).toBe(403)
  expect((await page.request.get('/api/tuition-appeals?admissionId='+request+'&appealId='+appeal.id)).status()).toBe(403)
})

async function abortBeforeCommit(page: Page, endpoint: string) {
  let calls = 0
  await page.route('**'+endpoint, async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    calls++
    return route.abort('failed')
  })
  return () => calls
}

async function openAppealDraft(page: Page, id: string, amount: string, reason: string, schedule: string) {
  await page.goto('/campus/counter/payments?plan='+id)
  await page.getByRole('button', { name: 'طلب تقسيط الرسوم' }).click()
  await page.getByPlaceholder('المبلغ الذي تستطيع دفعه الآن').fill(amount)
  await page.getByPlaceholder('سبب الالتماس أو ظرف الدفع').fill(reason)
  await page.getByPlaceholder('اقتراحك لتسديد الباقي خلال الفصل').fill(schedule)
}

test('two windows: a failed before-commit appeal must preserve the draft, not claim a different submitted appeal', async ({ page, baseURL }) => {
  await login(page, baseURL!, token)
  const second = await page.context().newPage()
  await login(second, baseURL!, token)
  try {
    await openAppealDraft(page, concurrentAppeal, '55', 'draft reason A', 'draft schedule A')
    const calls = await abortBeforeCommit(page, '/api/tuition-appeals')
    page.once('dialog', d => d.accept())
    await page.getByRole('button', { name: 'إرسال الالتماس' }).click()
    const recovery = page.locator('[data-finance-recovery=appeal]')
    await expect(recovery).toContainText('لا يظهر التماس حالي في السجل')
    await expect(page.getByPlaceholder('المبلغ الذي تستطيع دفعه الآن')).toHaveValue('55')
    await expect(recovery).toContainText('draft schedule A')
    expect(await db.tuitionInstallmentAppeal.count({ where: { admissionId: concurrentAppeal } })).toBe(0)
    await openAppealDraft(second, concurrentAppeal, '125', 'official reason B', 'official schedule B')
    second.once('dialog', d => d.accept())
    await second.getByRole('button', { name: 'إرسال الالتماس' }).click()
    await expect(second.getByText('التماس التقسيط قيد دراسة الإدارة.', { exact: false })).toBeVisible()
    page.once('dialog', d => d.accept())
    await page.getByRole('button', { name: 'إرسال الالتماس' }).click()
    await expect(recovery).toContainText('official schedule B')
    await expect(recovery).toContainText('draft schedule A')
    await expect(recovery).toContainText('55')
    await expect(recovery).toContainText('125')
    await expect(recovery).toContainText('لم نتمكن من إثبات')
    expect(await db.tuitionInstallmentAppeal.findMany({ where: { admissionId: concurrentAppeal } })).toMatchObject([
      { requestedInitialAmount: 125, reason: 'official reason B', proposedSchedule: 'official schedule B', status: 'PENDING' },
    ])
    expect(calls()).toBe(2)
    const official = await db.tuitionInstallmentAppeal.findFirstOrThrow({ where: { admissionId: concurrentAppeal } })
    const unrelated = await page.request.get('/api/tuition-appeals?'+new URLSearchParams({ admissionId: request, appealId: official.id }))
    expect(unrelated.status()).toBe(404)
    const foreignContext = await page.context().browser()!.newContext()
    try {
      const foreignPage = await foreignContext.newPage()
      await login(foreignPage, baseURL!, otherToken)
      const foreignRecord = await foreignPage.request.get(baseURL+'/api/tuition-appeals?'+new URLSearchParams({ admissionId: concurrentAppeal, appealId: official.id }))
      expect(foreignRecord.status()).toBe(403)
    } finally { await foreignContext.close() }
  } finally { await second.close() }
})

test('two windows: an older pending different-amount invoice is not evidence of the failed specific POST', async ({ page, baseURL }) => {
  await login(page, baseURL!, token)
  const second = await page.context().newPage()
  await login(second, baseURL!, token)
  try {
    await page.goto('/campus/counter/payments?plan='+concurrentInvoice)
    await second.goto('/campus/counter/payments?plan='+concurrentInvoice)
    const draftField = page.getByPlaceholder('مبلغ الدفعة — المتبقي', { exact: false })
    await draftField.fill('55')
    await second.getByPlaceholder('مبلغ الدفعة — المتبقي', { exact: false }).fill('65')
    second.once('dialog', d => d.accept())
    await second.getByRole('button', { name: 'إنشاء فاتورة دفعة', exact: true }).click()
    await expect.poll(() => db.payment.count({ where: { admissionId: concurrentInvoice, purpose: 'TUITION_INSTALLMENT', status: 'UNPAID' } })).toBe(1)
    const oldInvoice = await db.payment.findFirstOrThrow({ where: { admissionId: concurrentInvoice, purpose: 'TUITION_INSTALLMENT', status: 'UNPAID' } })
    expect(oldInvoice.amount).toBe(65)
    const calls = await abortBeforeCommit(page, '/api/payments/installment')
    page.once('dialog', d => d.accept())
    await page.getByRole('button', { name: 'إنشاء فاتورة دفعة', exact: true }).click()
    const recovery = page.locator('[data-finance-recovery=invoice]')
    await expect(recovery).toContainText('لم نتمكن من إثبات')
    await expect(recovery).toContainText('55')
    await expect(recovery).toContainText('65')
    await expect(recovery).toContainText(oldInvoice.invoiceNo)
    expect(calls()).toBe(1)
    expect(await db.payment.findMany({ where: { admissionId: concurrentInvoice, purpose: 'TUITION_INSTALLMENT', status: 'UNPAID' } })).toMatchObject([
      { id: oldInvoice.id, amount: 65, status: 'UNPAID', receiptNo: null },
    ])
    await expect(page.getByRole('button', { name: 'إنشاء فاتورة دفعة', exact: true })).toHaveCount(0)
  } finally { await second.close() }
})

test('student refund history reads the official requests including zero and rejected without changing invoice totals', async ({page,baseURL})=>{
  await login(page,baseURL!,token)
  await page.goto('/campus/counter/payments')
  const paidTotal=page.getByText('إجمالي المسدد',{exact:true}).locator('..')
  const dueTotal=page.getByText('مستحق السداد',{exact:true}).locator('..')
  const invoiceCount=page.getByText('عدد الفواتير',{exact:true}).locator('..')
  await expect(paidTotal).toBeVisible()
  const before=[await paidTotal.innerText(),await dueTotal.innerText(),await invoiceCount.innerText()]
  const paymentSnapshot=(data:{payments:Array<{id:string;status:string;amount:number;currency:string}>})=>data.payments.map(p=>[p.id,p.status,p.amount,p.currency]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))
  const invoicesBefore=paymentSnapshot(await (await page.request.get('/api/payments')).json())
  const legacyProgram=tag+'-refund-legacy-program',legacyEnrollment=tag+'-refund-legacy-enrollment'
  const legacySupervisor=tag+'-refund-supervisor',legacyCohort=tag+'-refund-cohort'
  const ids=['requested','approved','paid','rejected','zero','legacy','conflict','foreign','wrong-cohort'].map(s=>tag+'-refund-'+s)
  const [r,a,p,rejected,zero,legacy,conflict,foreignRefund,wrongCohort]=ids
  const seed=(id:string,studentId:string,programId:string,admissionId:string|null,enrollmentId:string|null,status:string,dueCents:number,index:number)=>({
    id,userId:studentId,programId,admissionId,enrollmentId,status,dueCents,currency:'EUR',dueBy:dueCents?new Date('2027-01-20T00:00:00Z'):null,
    reason:'synthetic internal creation reason',requestedById:tag+'-synthetic-reviewer',createdAt:new Date(Date.UTC(2026,11,20,0,0,index)),
  })
  try {
    await db.program.create({data:{id:legacyProgram,slug:legacyProgram,titleAr:'برنامج تسجيل قديم اصطناعي',description:'QA',category:'DIPLOMA'}})
    await db.enrollment.create({data:{id:legacyEnrollment,userId:student.id,programId:legacyProgram,status:'PENDING_PAYMENT'}})
    await db.user.create({data:{...student,id:legacySupervisor,email:legacySupervisor+'@example.test',role:'SUPERVISOR'}})
    await db.programLearningPlan.create({data:{programId:legacyProgram,supervisorId:legacySupervisor,status:'APPROVED',approvedAt:new Date()}})
    await db.learningCohort.create({data:{id:legacyCohort,programId:legacyProgram,title:'دفعة اختبار اصطناعية',planRevision:1,startPolicy:'IMMEDIATE'}})
    await db.learningCohortRefundRequest.createMany({data:[
      seed(r,student.id,program,request,null,'REQUESTED',50000,1),
      seed(a,student.id,program,request,null,'APPROVED',25000,2),
      {...seed(p,student.id,secondProgram,approved,null,'PAID',10000,3),payoutReference:tag+'-PRIVATE-REF'},
      seed(rejected,student.id,secondProgram,approved,null,'REJECTED',40000,4),
      {...seed(zero,student.id,program,request,null,'REQUESTED',0,5),zeroClaimKey:tag+'-zero'},
      {...seed(legacy,student.id,legacyProgram,null,legacyEnrollment,'REJECTED',0,6),cohortId:legacyCohort},
      seed(conflict,student.id,program,request,legacyEnrollment,'PAID',91000,7),
      seed(foreignRefund,foreign.id,program,other,null,'APPROVED',72000,8),
      {...seed(wrongCohort,student.id,program,request,null,'PAID',99000,9),cohortId:legacyCohort},
    ]})
    const data=await (await page.request.get('/api/payments')).json()
    expect(data.refundHistory.rows.map((x:{id:string})=>x.id)).toEqual([legacy,zero,rejected,p,a,r])
    expect(JSON.stringify(data.refundHistory)).not.toContain(tag+'-PRIVATE-REF')
    expect(JSON.stringify(data.refundHistory)).not.toContain('synthetic internal creation reason')
    expect(paymentSnapshot(data)).toEqual(invoicesBefore)
    await page.reload()
    const history=page.getByRole('heading',{name:'طلبات استرداد الرسوم',exact:true})
    await expect(history).toBeVisible()
    await expect(page.locator('[data-refund-request="'+r+'"]')).toContainText('قيد معالجة طلب الاسترداد')
    await expect(page.locator('[data-refund-request="'+a+'"]')).toContainText('اعتُمد وبانتظار الصرف')
    await expect(page.locator('[data-refund-request="'+p+'"]')).toContainText('تم صرف الاسترداد')
    await expect(page.locator('[data-refund-request="'+rejected+'"]')).toContainText('رُفض طلب الاسترداد')
    const zeroRow=page.locator('[data-refund-request="'+zero+'"]')
    await expect(zeroRow).toContainText('0.00 EUR')
    await expect(zeroRow.getByText('موعد الاستحقاق المسجّل',{exact:false})).toHaveCount(0)
    await expect(page.locator('[data-refund-request="'+legacy+'"]')).toContainText('برنامج تسجيل قديم اصطناعي')
    await expect(page.locator('[data-refund-request="'+conflict+'"]')).toHaveCount(0)
    await expect(page.locator('[data-refund-request="'+wrongCohort+'"]')).toHaveCount(0)
    await expect(page.locator('[data-refund-request="'+foreignRefund+'"]')).toHaveCount(0)
    expect([await paidTotal.innerText(),await dueTotal.innerText(),await invoiceCount.innerText()]).toEqual(before)
    await page.goto('/campus/counter/payments?plan='+request)
    await expect(page.locator('[data-refund-request="'+r+'"]')).toBeVisible()
    await expect(page.locator('[data-refund-request="'+zero+'"]')).toBeVisible()
    await expect(page.locator('[data-refund-request="'+rejected+'"]')).toHaveCount(0)
    await expect(page.locator('[data-refund-request="'+legacy+'"]')).toHaveCount(0)
    const scoped=await (await page.request.get('/api/payments?plan='+request)).json()
    expect(scoped.refundHistory.rows.map((x:{id:string})=>x.id)).toEqual([zero,a,r])
    expect((await page.request.get('/api/payments?plan='+other)).status()).toBe(404)
    await login(page,baseURL!,otherToken)
    await page.goto('/campus/counter/payments')
    await expect(page.locator('[data-refund-request="'+foreignRefund+'"]')).toBeVisible()
    await expect(page.locator('[data-refund-request="'+r+'"]')).toHaveCount(0)
    expect((await (await page.request.get('/api/payments')).json()).refundHistory.rows.map((x:{id:string})=>x.id)).toEqual([foreignRefund])
    // A synthetic delayed/stale history with a previous owner must not be
    // rendered in the new account, even if the invoice response is current.
    await page.route('**/api/payments**',async route=>{
      if(new URL(route.request().url()).pathname!=='/api/payments'||route.request().method()!=='GET')return route.fallback()
      const response=await route.fetch()
      const current=await response.json()
      await route.fulfill({response,json:{...current,refundHistory:data.refundHistory}})
    })
    await page.reload()
    await expect(page.getByText('تعذر تحميل سجل الاسترداد',{exact:false})).toBeVisible()
    await expect(page.locator('[data-refund-request]')).toHaveCount(0)
  } finally {
    await db.learningCohortRefundRequest.deleteMany({where:{id:{in:ids}}})
    await db.enrollment.deleteMany({where:{id:legacyEnrollment}})
    await db.program.deleteMany({where:{id:legacyProgram}})
    await db.user.deleteMany({where:{id:legacySupervisor}})
  }
})
