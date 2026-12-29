import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { Prisma, PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || !new URL(url).pathname.startsWith('/academy_audit'))) {
  throw new Error('Expected an isolated local academy_audit database')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_audit' } } })
const pgTest = url ? test : test.skip
let id = '', studentId = '', adminId = '', programId = '', admissionId = '', enrollmentId = ''
let race: 'before-issuer' | 'before-cas' | null = null
let createdInsideTransaction = 0
let sentEmails = 0
let actorRole = 'ADMIN'
const actor = { get id() { return actorRole === 'ADMIN' ? adminId : studentId }, get role() { return actorRole }, name: 'Synthetic fixture actor' }
const competingDecision = () => db.admissionApplication.update({ where: { id: admissionId }, data: { status: 'REJECTED' } })
const workerDb = new Proxy(db, {
  get(target, key) {
    if (key === '$transaction' && race) return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
      const point = race
      race = null
      if (point === 'before-issuer') await competingDecision()
      return target.$transaction(tx => work(new Proxy(tx, {
        get(transaction, operation) {
          if (operation === 'certificate' && point === 'before-cas') return new Proxy(transaction.certificate, {
            get(model, method) {
              if (method === 'create') return async (args: Prisma.CertificateCreateArgs) => {
                // A different connection commits the new admission decision after
                // the issuer's authorized read, before its final admission CAS.
                await competingDecision()
                const certificate = await model.create(args)
                createdInsideTransaction++
                return certificate
              }
              const value = Reflect.get(model, method, model)
              return typeof value === 'function' ? value.bind(model) : value
            },
          })
          const value = Reflect.get(transaction, operation, transaction)
          return typeof value === 'function' ? value.bind(transaction) : value
        },
      })))
    }
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
mock.module('@/lib/db', () => ({ db: workerDb }))
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor, requireAdmin: async () => actor }))
const realEligibility = await import('@/lib/certificate-eligibility')
mock.module('@/lib/certificate-eligibility', () => ({
  ...realEligibility,
  // Isolate concurrency from curriculum setup; finance, stored graduation
  // approval, actual writes/CAS, notification and audit use the real fixture.
  evaluateProgramCertificateEligibility: async () => ({ ok: true, score: 95, gradeLabel: '95%', missing: [], components: [] }),
}))
const realMailer = await import('@/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...realMailer,
  emailAdmissionDecision: async () => { sentEmails++ },
  emailAdmissionDocumentsRequested: async () => { sentEmails++ },
  emailCertificateIssued: async () => { sentEmails++ },
}))
const { PATCH } = await import('@/app/api/admin/admissions/route')

beforeAll(async () => {
  if (!url) return
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (!target?.name.startsWith('academy_audit')) throw new Error('Wrong fixture database')
})
beforeEach(async () => {
  if (!url) return
  id = 'admission-fence-' + crypto.randomUUID()
  studentId = id + '-student'
  adminId = id + '-admin'
  programId = id + '-program'
  admissionId = id + '-admission'
  enrollmentId = id + '-enrollment'
  race = null
  actorRole = 'ADMIN'
  createdInsideTransaction = 0
  sentEmails = 0
  for (const [userId, role] of [[studentId, 'STUDENT'], [adminId, 'ADMIN']]) {
    await db.user.create({ data: { id: userId, email: userId + '@example.invalid', password: 'disabled', name: 'Synthetic ' + role, role, status: 'ACTIVE', emailVerifiedAt: new Date() } })
  }
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'برنامج اختبار معزول', description: 'Synthetic', category: 'DIPLOMA', price: 0 } })
  await db.admissionApplication.create({ data: {
    id: admissionId, reference: admissionId, userId: studentId, programId, fullName: 'طالب الاختبار', email: studentId + '@example.invalid',
    phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: 'برنامج اختبار معزول', status: 'RESULT_APPROVED',
  } })
  await db.enrollment.create({ data: { id: enrollmentId, userId: studentId, programId, admissionId, status: 'ACTIVE' } })
  await db.graduationRequest.create({ data: {
    enrollmentId, userId: studentId, programId, admissionId, status: 'APPROVED',
    ready: true, score: 95, decidedById: adminId, decidedAt: new Date(),
  } })
})
afterEach(async () => {
  if (!url || !id) return
  race = null
  await db.auditLog.deleteMany({ where: { entityId: admissionId } })
  await db.notification.deleteMany({ where: { userId: { in: [studentId, adminId] } } })
  await db.graduationRequest.deleteMany({ where: { enrollmentId } })
  await db.certificate.deleteMany({ where: { admissionId } })
  await db.enrollment.deleteMany({ where: { id: enrollmentId } })
  await db.admissionApplication.deleteMany({ where: { id: admissionId } })
  await db.program.deleteMany({ where: { id: programId } })
  await db.user.deleteMany({ where: { id: { in: [studentId, adminId] } } })
})
afterAll(async () => { await db.$disconnect() })

const certify = (expectedStatus = 'RESULT_APPROVED') => PATCH(new NextRequest('http://127.0.0.1/api/admin/admissions', {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ id: admissionId, status: 'CERTIFIED', expectedStatus }),
}))
async function assertNoIssuance(expectedAdmissionStatus = 'REJECTED') {
  expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe(expectedAdmissionStatus)
  expect(await db.certificate.count({ where: { admissionId } })).toBe(0)
  expect(await db.enrollment.findUnique({ where: { id: enrollmentId }, select: { status: true, certificateNo: true, finalScore: true } })).toEqual({ status: 'ACTIVE', certificateNo: null, finalScore: null })
  expect(await db.graduationRequest.findUnique({ where: { enrollmentId }, select: { status: true, certificateId: true, issuedAt: true } })).toEqual({ status: 'APPROVED', certificateId: null, issuedAt: null })
  expect(await db.notification.count({ where: { userId: studentId } })).toBe(0)
  expect(await db.auditLog.count({ where: { entityId: admissionId } })).toBe(0)
  expect(sentEmails).toBe(0)
}
for (const timing of ['before-route', 'before-issuer', 'before-cas'] as const) {
  pgTest('admission certificate decision fence: ' + timing, async () => {
    if (timing === 'before-route') await competingDecision()
    else race = timing
    const response = await certify()
    expect(response.status).toBe(409)
    expect((await response.json()).code).toBe('CONCURRENT_REVIEW')
    expect(createdInsideTransaction).toBe(timing === 'before-cas' ? 1 : 0)
    await assertNoIssuance()
  })
}
pgTest('a non-admin cannot issue even with the exact admission precondition', async () => {
  actorRole = 'STUDENT'
  expect((await certify()).status).toBe(403)
  await assertNoIssuance('RESULT_APPROVED')
})

pgTest('matching admission decision issues once and fresh retrieval does not repeat side effects', async () => {
  expect((await certify()).status).toBe(200)
  expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: admissionId } })).status).toBe('CERTIFIED')
  const cert = await db.certificate.findFirstOrThrow({ where: { admissionId } })
  expect(await db.enrollment.findUnique({ where: { id: enrollmentId }, select: { status: true, certificateNo: true } })).toEqual({ status: 'COMPLETED', certificateNo: cert.serial })
  expect(await db.graduationRequest.findUnique({ where: { enrollmentId }, select: { status: true, certificateId: true } })).toEqual({ status: 'ISSUED', certificateId: cert.id })
  expect(await db.notification.count({ where: { userId: studentId } })).toBe(1)
  expect(await db.auditLog.count({ where: { entityId: admissionId } })).toBe(1)
  expect(sentEmails).toBe(1)
  expect((await certify()).status).toBe(409)
  expect((await certify('CERTIFIED')).status).toBe(200)
  expect(await db.certificate.count({ where: { admissionId } })).toBe(1)
  expect(await db.notification.count({ where: { userId: studentId } })).toBe(1)
  expect(await db.auditLog.count({ where: { entityId: admissionId } })).toBe(1)
  expect(sentEmails).toBe(1)
})
