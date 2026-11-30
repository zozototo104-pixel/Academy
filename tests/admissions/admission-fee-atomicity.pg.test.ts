import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// Opt-in integration test. Never connect to a deployed or unmarked database.
const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || !parsed.pathname.startsWith('/academy_audit')) {
    throw new Error('ACADEMY_AUDIT_TEST_DB must name a dedicated local academy_audit database')
  }
}
const pgTest = url ? test : test.skip
const raw = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
let failPayment = false
let collision = false
let sequence = 0
let uploadSequence = 0
const removedUploads: string[] = []
const db = raw.$extends({ query: { payment: { async create({ args, query }) {
  if (failPayment) throw new Error('injected invoice write failure')
  return query(args)
} } } })
const student = { id: 'audit-route-student', name: 'طالب اختبار محلي', email: 'audit-route-student@example.test', role: 'STUDENT', emailVerifiedAt: new Date() }
const programId = 'audit-route-program'
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => student }))
mock.module('@/lib/rate-limit', () => ({ enforceApiRateLimit: () => null, clientIpFromHeaders: () => '127.0.0.1' }))
mock.module('@/lib/notify', () => ({ notify: async () => {}, audit: async () => {} }))
mock.module('@/lib/mailer', () => ({
  emailAdminNewAdmissionRequest: async () => {}, emailAdmissionSubmitted: async () => {}, emailServiceRequestSubmitted: async () => {},
}))
mock.module('@/lib/storage', () => ({
  getStorageDownloadPathForKey: () => '', storageErrorMessage: () => 'test storage error',
  storeFileBuffer: async ({ buffer, mimeType }: any) => ({ provider: 'local', key: `admissions/test-${++uploadSequence}.png`, url: '', size: buffer.length, mimeType }),
  deleteStoredFile: async (key: string) => { removedUploads.push(key); return true },
}))
mock.module('@/lib/settings', () => ({
  getSetting: async () => null, getSettings: async () => ({}), getSettingJson: async (_key: string, fallback: any) => fallback,
  getSettingNum: async () => 30,
  nextInvoiceNo: async () => collision && sequence++ === 0 ? 'AUDIT-INV-COLLISION' : `AUDIT-INV-${++sequence}`,
}))
mock.module('@/lib/admission-ai', () => ({ resolveRules: () => ({ requiredDocuments: ['PHOTO'], minAge: 16 }) }))

const { POST } = await import('../../src/app/api/admissions/route')

async function cleanup() {
  await raw.payment.deleteMany({ where: { invoiceNo: { startsWith: 'AUDIT-INV-' } } })
  await raw.admissionApplication.deleteMany({ where: { userId: student.id } })
}
beforeAll(async () => {
  if (!url) return
  await raw.user.upsert({ where: { id: student.id }, update: {}, create: { ...student, password: 'unused-local-fixture', status: 'ACTIVE' } })
  await raw.program.upsert({ where: { id: programId }, update: {}, create: {
    id: programId, slug: programId, titleAr: 'برنامج اختبار محلي', description: 'اختبار معزول', category: 'DIPLOMA',
    admissionRules: { requiredDocuments: ['PHOTO'], minAge: 16 },
  } })
})
beforeEach(async () => { if (url) await cleanup(); failPayment = false; collision = false; sequence = 0; uploadSequence = 0; removedUploads.length = 0 })
afterAll(async () => {
  if (url) {
    await cleanup()
    await raw.program.delete({ where: { id: programId } })
    await raw.user.delete({ where: { id: student.id } })
  }
  await raw.$disconnect()
})

async function submit(staged = false) {
  const fields = {
    fullName: student.name, email: student.email, phone: '+970599000000', country: 'فلسطين',
    programId, program: 'برنامج اختبار محلي', nationalId: 'AUDIT-123456', birthDate: '1995-01-01',
    education: 'HIGH_SCHOOL', acknowledged: 'true', ...(staged ? { stagedUpload: 'true' } : {}),
  }
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.append(key, value)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0i8AAAAASUVORK5CYII=', 'base64')
  form.append('doc_PHOTO', new File([png], 'test.png', { type: 'image/png' }))
  const response = await POST(new NextRequest('http://localhost/api/admissions', { method: 'POST', body: form }))
  return { status: response.status, body: await response.json() }
}

function legacyData() {
  return {
    reference: 'AUDIT-LEGACY-REQUEST', fullName: student.name, email: student.email,
    phone: '+970599000000', country: 'فلسطين', education: 'HIGH_SCHOOL',
    program: 'برنامج اختبار محلي', programId, userId: student.id, status: 'AWAITING_FEE',
  }
}

pgTest('invoice failure rolls back the request; retry and duplicate reuse one invoice', async () => {
  failPayment = true
  expect((await submit()).status).toBe(500)
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(0)
  expect(removedUploads).toEqual(['admissions/test-1.png'])
  failPayment = false
  const first = await submit()
  expect(first.status).toBe(200)
  const again = await submit()
  expect(again.body.reference).toBe(first.body.reference)
  expect(again.body.invoice.invoiceNo).toBe(first.body.invoice.invoiceNo)
  expect(await raw.payment.count({ where: { userId: student.id, purpose: 'APPLICATION_FEE' } })).toBe(1)
  expect(removedUploads).toEqual(['admissions/test-1.png', 'admissions/test-3.png'])
})

pgTest('concurrent direct submissions converge under the database advisory lock', async () => {
  const [first, second] = await Promise.all([submit(), submit()])
  expect([first.status, second.status]).toEqual([200, 200])
  expect(first.body.reference).toBe(second.body.reference)
  expect(first.body.invoice.invoiceNo).toBe(second.body.invoice.invoiceNo)
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(1)
  expect(await raw.payment.count({ where: { userId: student.id, purpose: 'APPLICATION_FEE' } })).toBe(1)
})

pgTest('concurrent retries repair an older request with a missing fee exactly once', async () => {
  const app = await raw.admissionApplication.create({ data: legacyData() })
  const [first, second] = await Promise.all([submit(), submit()])
  expect([first.status, second.status]).toEqual([200, 200])
  expect(first.body.reference).toBe(app.reference)
  expect(first.body.invoice.invoiceNo).toBe(second.body.invoice.invoiceNo)
  expect(await raw.payment.count({ where: { admissionId: app.id } })).toBe(1)
})

pgTest('a paid fee on an old AWAITING_FEE request is reused without a new charge', async () => {
  const app = await raw.admissionApplication.create({ data: legacyData() })
  await raw.payment.create({ data: { admissionId: app.id, userId: student.id, invoiceNo: 'AUDIT-INV-PAID', purpose: 'APPLICATION_FEE', amount: 30, description: 'test', status: 'PAID' } })
  const result = await submit()
  expect(result.body.invoice.invoiceNo).toBe('AUDIT-INV-PAID')
  expect(await raw.payment.count({ where: { admissionId: app.id } })).toBe(1)
})

pgTest('a real invoice uniqueness violation retries the whole transaction', async () => {
  await raw.payment.create({ data: { invoiceNo: 'AUDIT-INV-COLLISION', purpose: 'OTHER', amount: 1, description: 'test' } })
  collision = true
  const result = await submit()
  expect(result.status).toBe(200)
  expect(result.body.invoice.invoiceNo).not.toBe('AUDIT-INV-COLLISION')
  expect(await raw.admissionApplication.count({ where: { userId: student.id } })).toBe(1)
})

pgTest('staged applications still wait for document finalization before billing', async () => {
  const result = await submit(true)
  expect(result.status).toBe(200)
  expect(result.body.staged).toBe(true)
  expect(await raw.payment.count({ where: { userId: student.id } })).toBe(0)
})
