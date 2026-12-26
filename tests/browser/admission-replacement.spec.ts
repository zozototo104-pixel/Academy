import { test, expect, type Page, type APIResponse } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'

const origin = 'http://127.0.0.1:3486', api = '/api/admin/admissions'
const url = 'postgresql://replacement_local@127.0.0.1:55546/replacement_fixture'
const db = new PrismaClient({ datasources: { db: { url } } })
const admin = randomUUID(), owner = randomUUID(), token = randomUUID(), programId = randomUUID(), id = randomUUID()
const serviceProgramId = randomUUID(), examId = randomUUID()
const status = 'DOCUMENTS_NEED_REPLACEMENT', note = 'Please replace the unreadable image'
const action = 'REQUEST_ADMISSION_DOCUMENT_REPLACEMENT'
const request = (docTypes = ['ID', 'PHOTO'], reason = note) => ({ status, documentReplacement: { docTypes, note: reason } })
const patch = (p: Page, body: object) => p.request.patch(origin + api, { data: { id, ...body } })
const application = () => db.admissionApplication.findUniqueOrThrow({ where: { id } })
const counts = () => Promise.all([db.notification.count({ where: { userId: owner } }), db.auditLog.count({ where: { entityId: id, action } })])
const email = id + '@aact.test'
let ready = false

test.beforeAll(async ({ baseURL }) => {
  if (baseURL !== origin || process.env.NEXT_PUBLIC_APP_URL !== origin || process.env.DATABASE_URL !== url ||
    process.env.DIRECT_URL !== url || process.env.REPLACE_DB_TEST !== '1' || process.env.VERCEL_ENV !== 'preview')
    throw Error('Disposable replacement fixture only')
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target.name !== 'replacement_fixture' || await db.user.count()) throw Error('Expected empty database')
  for (const uid of [admin, owner]) await db.user.create({
    data: {
      id: uid, email: uid + '@example.test', status: 'ACTIVE', role: uid === admin ? 'ADMIN' : 'STUDENT',
      password: 'disabled', name: 'Fixture', emailVerifiedAt: new Date(),
    }
  })
  await db.session.create({ data: { userId: admin, token: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3600000) } })
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'Fixture diploma', description: 'Synthetic', category: 'DIPLOMA' } })
  await db.program.create({ data: { id: serviceProgramId, slug: 'training-certificates-equivalency', titleAr: 'Synthetic equivalency', description: 'Synthetic', category: 'SERVICE', price: 50 } })
  await db.comprehensiveExam.create({ data: { id: examId, programId: serviceProgramId, specializationProgramId: programId, level: 'DIPLOMA', title: 'Synthetic exam', status: 'READY' } })
  ready = true
})
test.beforeEach(async ({ page }) => {
  await page.context().addCookies([{ name: 'aact_session', url: origin, value: token, httpOnly: true }])
  await db.admissionApplication.create({
    data: {
      id, userId: owner, programId, program: 'Fixture diploma', reference: 'TEST-' + id,
      email, fullName: 'Synthetic Applicant', education: 'HIGH_SCHOOL', country: 'TEST', phone: '000', notes: 'Original text', status: 'UNDER_REVIEW'
    }
  })
})
test.afterEach(async () => {
  if (!ready) return
  await db.payment.deleteMany({ where: { admissionId: id } })
  await db.admissionDocument.deleteMany({ where: { admissionId: id } })
  await db.comprehensiveExamCandidate.deleteMany({ where: { admissionApplicationId: id } })
  await db.admissionApplication.deleteMany({ where: { id } })
  await db.notification.deleteMany({ where: { userId: owner } })
  await db.auditLog.deleteMany({ where: { entityId: id } })
})
test.afterAll(async () => {
  try {
    if (ready) {
      expect(await db.emailLog.count({ where: { to: email, status: { not: 'SKIPPED' } } })).toBe(0)
      await db.user.deleteMany({ where: { id: { in: [admin, owner] } } })
      await db.comprehensiveExam.deleteMany({ where: { id: examId } })
      await db.program.deleteMany({ where: { id: { in: [programId, serviceProgramId] } } })
    }
  } finally { await db.$disconnect() }
})

test('admin UI loses the committed response, retry preserves the request and uploaded file', async ({ page }) => {
  await page.routeWebSocket('**/_next/webpack-hmr**', () => { })
  const allowed = new Set([api, '/api/auth/me', '/api/admin/stats', '/api/notifications'])
  let calls = 0, first = ''
  await page.route('**/*', async r => {
    const url = new URL(r.request().url())
    if (url.origin !== origin || url.pathname === '/sw.js') return r.abort()
    if (url.pathname.startsWith('/api/') && !allowed.has(url.pathname)) return r.fulfill({ status: 404, json: {} })
    if (url.pathname === api && r.request().method() === 'PATCH' && ++calls === 1) {
      const response = await r.fetch()
      expect(response.status()).toBe(200)
      first = (await response.json()).application.documentReplacementRequest.requestedAt
      await db.admissionDocument.create({ data: { admissionId: id, docType: 'ID', fileName: 'new.pdf', mimeType: 'application/pdf', size: 4 } })
      return r.abort()
    }
    return r.continue()
  })
  await page.goto(origin + '/admin?tab=admissions', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Synthetic Applicant' }).first().click({ timeout: 105000 })
  await page.getByRole('button', { name: /طلب استبدال/ }).first().click({ timeout: 12000 })
  await page.getByRole('checkbox', { name: /الهوية/ }).first().check({ timeout: 10000 })
  await page.getByPlaceholder(/مثال: يرجى رفع نسخة/).fill(note)
  const reply = page.waitForResponse(r => r.url() === origin + api && r.request().method() === 'PATCH' && calls === 2, { timeout: 15000 })
  await page.getByRole('button', { name: 'إرسال طلب المرفقات' }).click()
  const result = await (await reply).json()
  expect(calls).toBe(2)
  expect(result.application.documentReplacementRequest.requestedAt).toBe(first)
  expect(await counts()).toEqual([1, 1])
  const file = await db.admissionDocument.findFirstOrThrow({ where: { admissionId: id } })
  expect(file.fileName).toBe('new.pdf')
  expect(+file.createdAt).toBeGreaterThanOrEqual(Date.parse(first))
})

test('same set, different order and whitespace replays the saved block once', async ({ page }) => {
  const responses = await Promise.all([patch(page, request()), patch(page, request(['PHOTO', 'ID', 'ID'], '  Please   replace the unreadable image  '))])
  const data = await Promise.all(responses.map(async r => { expect(r.status()).toBe(200); return (await r.json()).application }))
  expect(data[1].documentReplacementRequest).toEqual(data[0].documentReplacementRequest)
  expect(await counts()).toEqual([1, 1])
  expect(data[0].notes).toBe('Original text')
  const before = await application()
  await patch(page, request(['PHOTO', 'ID']))
  expect(await application()).toEqual(before)
  const changed = await patch(page, request(['PHOTO'], 'Different reason for replacement'))
  expect((await changed.json()).application.documentReplacementRequest.previousStatus).toBe('UNDER_REVIEW')
  expect(await counts()).toEqual([2, 2])
})
test('unknown type rejects the entire set without mutation', async ({ page }) => {
  const before = await application()
  const res = await patch(page, request(['ID', 'NONEXISTENT']))
  expect(res.status()).toBe(400)
  expect(await application()).toEqual(before)
  expect(await counts()).toEqual([0, 0])
})
test('a guest can be asked for an uploaded type outside the required set', async ({ page }) => {
  await db.admissionApplication.update({ where: { id }, data: { userId: null } })
  await db.admissionDocument.create({ data: { admissionId: id, docType: 'LEGACY_FILE', fileName: 'old.pdf', mimeType: 'application/pdf', size: 4 } })
  expect((await patch(page, request(['LEGACY_FILE']))).status()).toBe(200)
  expect(await counts()).toEqual([0, 1])
})

// Queue real HTTP handlers behind an independent PG lock in a known order.
async function race(page: Page, commands: object[], change?: 'owner' | 'actor') {
  const replies: Promise<APIResponse>[] = []
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id=${id} FOR UPDATE`
    for (const command of commands) {
      replies.push(patch(page, command))
      await expect.poll(async () => {
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
        const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%"AdmissionApplication"%'`
        return row.n
      }, { timeout: 8000 }).toBeGreaterThanOrEqual(replies.length)
    }
    if (change === 'actor') await tx.user.update({ where: { id: admin }, data: { role: 'STUDENT' } })
    if (change === 'owner') await tx.admissionApplication.update({ where: { id }, data: { userId: null } })
  }, { timeout: 22000 })
  return Promise.all(replies)
}
test('a rejection wins against a queued replacement', async ({ page }) => {
  const [reject, replace] = await race(page, [{ status: 'REJECTED' }, request()])
  expect(reject.status()).toBe(200)
  expect([400, 409]).toContain(replace.status())
  expect((await application()).status).toBe('REJECTED')
  expect(await counts()).toEqual([1, 0])
})
test('a stale rejection cannot overwrite a replacement', async ({ page }) => {
  const [replace, reject] = await race(page, [request(), { status: 'REJECTED' }])
  expect(replace.status()).toBe(200)
  expect(reject.status()).toBe(409)
  expect((await application()).status).toBe(status)
  expect(await counts()).toEqual([1, 1])
})
test('supervision cannot restore a stale application status', async ({ page }) => {
  const [replace, assign] = await race(page, [request(), { supervisorId: 'AI_ONLY' }])
  expect(replace.status()).toBe(200)
  expect([200, 409]).toContain(assign.status())
  expect((await application()).status).toBe(status)
})
test('owner change before lock does not notify the previous owner', async ({ page }) => {
  const [reply] = await race(page, [request()], 'owner')
  expect(reply.status()).toBe(409)
  expect((await application()).status).toBe('UNDER_REVIEW')
  expect(await counts()).toEqual([0, 0])
})

test('revoked admin cannot commit a queued replacement', async ({ page }) => {
  try {
    const [reply] = await race(page, [request()], 'actor')
    expect(reply.status()).toBe(403)
    expect((await application()).status).toBe('UNDER_REVIEW')
    expect(await counts()).toEqual([0, 0])
  } finally {
    await db.user.update({ where: { id: admin }, data: { role: 'ADMIN' } })
  }
})
test('stale approval leaves no tuition invoice after replacement', async ({ page }) => {
  for (const docType of ['ID', 'PHOTO', 'DEGREE', 'CV']) {
    await db.admissionDocument.create({ data: { admissionId: id, docType, fileName: 'old.pdf', mimeType: 'application/pdf', size: 4 } })
  }
  await db.payment.create({
    data: {
      admissionId: id, userId: owner, invoiceNo: 'fixture-' + id,
      purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'Local fixture'
    }
  })
  const [replace, approve] = await race(page, [request(), { status: 'AWAITING_TUITION' }])
  expect(replace.status()).toBe(200)
  expect(approve.status()).toBe(409)
  expect(await db.payment.count({ where: { admissionId: id, purpose: 'TUITION' } })).toBe(0)
  expect((await application()).status).toBe(status)
  expect(await counts()).toEqual([1, 1])
})


test('replacement refuses while core administrator authorization is locked', async ({ page }) => {
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${admin} FOR UPDATE`
    const reply = await patch(page, request())
    expect(reply.status()).toBe(409)
    expect((await reply.json()).code).toBe('CONCURRENT_REVIEW')
  }, { timeout: 20000 })
  expect((await application()).status).toBe('UNDER_REVIEW')
  expect(await counts()).toEqual([0, 0])
  expect((await patch(page, request())).status()).toBe(200)
  expect(await counts()).toEqual([1, 1])
})

test('equivalency approval after a newer replacement has no orphan candidate or invoice', async ({ page }) => {
  await db.admissionApplication.update({ where: { id }, data: {
    programId: serviceProgramId, specializationProgramId: programId, program: 'Synthetic equivalency', nationalId: '123456789',
  } })
  for (const docType of ['FLOW_DOC_1', 'FLOW_DOC_2', 'FLOW_DOC_3', 'FLOW_DOC_4']) {
    await db.admissionDocument.create({ data: { admissionId: id, docType, fileName: 'synthetic.pdf', mimeType: 'application/pdf', size: 4, storageKey: 'admissions/synthetic-' + docType } })
  }
  const [replace, approve] = await race(page, [request(['FLOW_DOC_1']), { status: 'RESULT_APPROVED' }])
  expect(replace.status()).toBe(200)
  expect(approve.status()).toBe(409)
  expect((await application()).status).toBe(status)
  expect(await db.comprehensiveExamCandidate.count({ where: { admissionApplicationId: id } })).toBe(0)
  expect(await db.payment.count({ where: { admissionId: id, purpose: 'SERVICE_FEE' } })).toBe(0)
  // Synthetic restoration models the official replacement completion; verify
  // the legitimate approval still creates its one linked candidate and invoice.
  await db.admissionApplication.update({ where: { id }, data: { status: 'UNDER_REVIEW', notes: 'Original text' } })
  const retry = await patch(page, { status: 'RESULT_APPROVED' })
  expect(retry.status()).toBe(200)
  const body = await retry.json()
  expect(body.comprehensiveExamCandidateId).toBeTruthy()
  expect(await db.comprehensiveExamCandidate.count({ where: { admissionApplicationId: id } })).toBe(1)
  expect(await db.payment.count({ where: { admissionId: id, purpose: 'SERVICE_FEE' } })).toBe(1)
  expect((await application()).status).toBe('RESULT_APPROVED')
})
