/// <reference types="bun-types" />
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient, type Prisma } from '@prisma/client'
import { lockRefundActivationScope } from '@/lib/learning-cohort-refund-claims'

const url = process.env.DIRECT_ACTIVATION_TEST_DB
const parsed = url ? new URL(url) : null
if (url && (url !== process.env.DATABASE_URL || url !== process.env.DIRECT_URL ||
    parsed?.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' ||
    parsed.port !== '55491' || parsed.pathname !== '/academy_direct_activation' || parsed.search || parsed.hash)) {
  throw Error('Dedicated local direct activation fixture required')
}
if (process.env.DIRECT_ACTIVATION_TEST_REQUIRED === '1' && !url) throw Error('Required direct activation fixture missing')
const pg = url ? test : test.skip
const options = { datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_direct_activation' } } }
const raw = new PrismaClient(options), rival = new PrismaClient(options)
const tag = 'direct-activation-' + crypto.randomUUID()
const student = tag + '-student', program = tag + '-program', enrollment = tag + '-enrollment'
const payment = tag + '-payment', oldPayment = tag + '-old', refund = tag + '-refund', finalPayment = tag + '-last', changedAdmission = tag + '-changed-admission'
let ready = false, failActivation = false, emails = 0
const db = new Proxy(raw, {
  get(target, key, receiver) {
    if (key === '$transaction') return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, opts?: { isolationLevel?: 'ReadCommitted' }) => {
      return target.$transaction(async tx => work(new Proxy(tx, {
        get(t, k, r) {
          if (k === 'enrollment') return new Proxy(t.enrollment, {
            get(delegate, method, d) {
              if (method === 'updateMany') return async (args: Prisma.EnrollmentUpdateManyArgs) => {
                const result = await delegate.updateMany(args)
                if (failActivation && args.data.status === 'ACTIVE') {
                  failActivation = false
                  throw Error('SYNTHETIC_DIRECT_ACTIVATION_FAILURE')
                }
                return result
              }
              const value = Reflect.get(delegate, method, d)
              return typeof value === 'function' ? value.bind(delegate) : value
            },
          })
          const value = Reflect.get(t, k, r)
          return typeof value === 'function' ? value.bind(t) : value
        },
      })), opts)
    }
    const value = Reflect.get(target, key, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  },
})
mock.module('@/lib/db', () => ({ db }))
const mailer = await import('@/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...mailer,
  emailFinalRegistration: async () => { emails++; return true },
  emailPaymentReceipt: async () => true,
  emailCertificateIssued: async () => true,
}))
const { markInvoicePaid } = await import('@/lib/settle-payment')
const settle = (invoice = payment) => markInvoicePaid(invoice, 'CASH', { actor: { name: 'Synthetic test' } })

beforeAll(async () => {
  if (!url) return
  const [target] = await raw.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'academy_direct_activation' || await raw.user.count()) throw Error('Empty disposable database required')
  await raw.user.create({ data: { id: student, email: student + '@example.invalid', password: 'synthetic-only', name: 'QA', role: 'STUDENT', status: 'ACTIVE' } })
  await raw.program.create({ data: { id: program, slug: program, titleAr: 'Synthetic', description: 'Synthetic', category: 'DIPLOMA', price: 350, semestersCount: 2, maxStudyDays: 90 } })
  await raw.enrollment.create({ data: { id: enrollment, userId: student, programId: program, status: 'PENDING_PAYMENT' } })
  await raw.payment.create({ data: {
    id: payment, userId: student, enrollmentId: enrollment, invoiceNo: payment, receiptNo: payment + '-receipt',
    purpose: 'TUITION', description: 'Synthetic tuition', amount: 350, amountCents: 35000, status: 'PAID', method: 'CASH', paidAt: new Date(),
  } })
  ready = true
})
beforeEach(async () => {
  if (!ready) return
  failActivation = false; emails = 0
  await raw.learningCohortRefundRequest.deleteMany({ where: { userId: student, programId: program } })
  await raw.payment.deleteMany({ where: { id: { in: [oldPayment, finalPayment] } } })
  await raw.payment.update({ where: { id: payment }, data: { amount: 350, amountCents: 35000, admissionId: null } })
  await raw.admissionApplication.deleteMany({ where: { id: changedAdmission } })
  await raw.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: enrollment } })
  await raw.enrollmentSemesterState.deleteMany({ where: { enrollmentId: enrollment } })
  await raw.enrollment.update({ where: { id: enrollment }, data: { status: 'PENDING_PAYMENT' } })
  await raw.notification.deleteMany({ where: { userId: student } })
  await raw.auditLog.deleteMany({ where: { entityId: { in: [enrollment, payment, finalPayment] } } })
})
afterAll(async () => {
  if (!url) return
  try {
    if (ready) {
      await raw.learningCohortRefundRequest.deleteMany({ where: { userId: student, programId: program } })
      await raw.payment.deleteMany({ where: { userId: student } })
      await raw.notification.deleteMany({ where: { userId: student } })
      await raw.auditLog.deleteMany({ where: { entityId: { in: [enrollment, payment, finalPayment] } } })
      await raw.enrollment.deleteMany({ where: { id: enrollment } })
      await raw.admissionApplication.deleteMany({ where: { id: changedAdmission } })
      await raw.program.deleteMany({ where: { id: program } })
      await raw.user.deleteMany({ where: { id: student } })
    }
  } finally { await Promise.all([raw.$disconnect(), rival.$disconnect()]) }
})

async function expectHeld() {
  expect((await raw.enrollment.findUniqueOrThrow({ where: { id: enrollment } })).status).toBe('PENDING_PAYMENT')
  expect(await raw.enrollmentRulesSnapshot.count({ where: { enrollmentId: enrollment } })).toBe(0)
  expect(await raw.enrollmentSemesterState.count({ where: { enrollmentId: enrollment } })).toBe(0)
  expect(await raw.notification.count({ where: { userId: student, title: 'تم تفعيل تسجيلك في البرنامج' } })).toBe(0)
  expect(await raw.auditLog.count({ where: { entityId: enrollment, action: 'ACTIVATE_ENROLLMENT' } })).toBe(0)
  expect((await raw.payment.findUniqueOrThrow({ where: { id: payment } })).receiptNo).toBe(payment + '-receipt')
}
async function expectActive() {
  expect((await raw.enrollment.findUniqueOrThrow({ where: { id: enrollment } })).status).toBe('ACTIVE')
  expect(await raw.enrollmentRulesSnapshot.count({ where: { enrollmentId: enrollment } })).toBe(1)
  expect(await raw.enrollmentSemesterState.count({ where: { enrollmentId: enrollment } })).toBe(2)
  expect(await raw.notification.count({ where: { userId: student, title: 'تم تفعيل تسجيلك في البرنامج' } })).toBe(1)
  expect(await raw.auditLog.count({ where: { entityId: enrollment, action: 'ACTIVATE_ENROLLMENT' } })).toBe(1)
  expect(emails).toBe(1)
}

async function waitForAdvisory(tx: Prisma.TransactionClient) {
  const deadline = Date.now() + 8000
  let blocked = false
  while (Date.now() < deadline) {
    await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
    const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n
      FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'`
    if (row.n > 0) { blocked = true; break }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  expect(blocked).toBe(true)
}

pg('fault after actual status UPDATE rolls back academic state, receipt resumes exactly once', async () => {
  failActivation = true
  await expect(settle()).rejects.toThrow('SYNTHETIC_DIRECT_ACTIVATION_FAILURE')
  await expectHeld()
  const results = await Promise.all([settle(), settle()])
  expect(results.map(result => result.receiptNo)).toEqual([payment + '-receipt', payment + '-receipt'])
  await expectActive()
  await settle()
  await expectActive()
})

pg('participating writer under identical scope commits pending refund before fresh activation read', async () => {
  let pending!: ReturnType<typeof settle>
  await rival.$transaction(async tx => {
    await lockRefundActivationScope(tx, program, student)
    pending = settle()
    await waitForAdvisory(tx)
    // This is a protocol-participating synthetic writer, not the current production refund route.
    await tx.learningCohortRefundRequest.create({ data: { id: refund, programId: program, userId: student,
      enrollmentId: enrollment, requestedById: tag, dueCents: 0, status: 'REQUESTED', reason: 'Synthetic' } })
  }, { isolationLevel: 'ReadCommitted', timeout: 15000 })
  expect((await pending).ok).toBe(true)
  await expectHeld()
  await raw.learningCohortRefundRequest.update({ where: { id: refund }, data: { status: 'REJECTED' } })
  expect((await settle()).ok).toBe(true)
  await expectActive()
})

pg('paid refunded receipt is excluded; small replacement does not activate, full net coverage does', async () => {
  await raw.payment.update({ where: { id: payment }, data: { amount: 20, amountCents: 2000 } })
  await raw.payment.create({ data: { id: oldPayment, userId: student, enrollmentId: enrollment, invoiceNo: oldPayment, receiptNo: oldPayment + '-receipt',
    purpose: 'TUITION', description: 'Synthetic refunded tuition', amount: 350, amountCents: 35000, status: 'PAID', method: 'CASH', paidAt: new Date() } })
  await raw.learningCohortRefundRequest.create({ data: { id: refund, programId: program, userId: student, enrollmentId: enrollment,
    requestedById: tag, dueCents: 35000, status: 'PAID', reason: 'Synthetic', payoutReference: tag + '-payout',
    claims: { create: { paymentId: oldPayment, amountCents: 35000 } } } })
  expect((await settle()).ok).toBe(true)
  await expectHeld()
  await raw.payment.create({ data: { id: finalPayment, userId: student, enrollmentId: enrollment, invoiceNo: finalPayment, receiptNo: finalPayment + '-receipt',
    purpose: 'TUITION_INSTALLMENT', description: 'Synthetic fresh net tuition', amount: 330, amountCents: 33000, status: 'PAID', method: 'CASH', paidAt: new Date() } })
  expect((await settle(finalPayment)).ok).toBe(true)
  await expectActive()
})


pg('invoice origin changes while waiting for scope lock; old activation remains held', async () => {
  await raw.admissionApplication.create({ data: { id: changedAdmission, reference: changedAdmission, userId: student,
    programId: program, program: 'Synthetic later origin', fullName: 'QA', email: student + '@example.invalid',
    phone: '0000', country: 'TEST', education: 'HIGH_SCHOOL', status: 'AWAITING_FEE' } })
  let pending!: ReturnType<typeof settle>
  await rival.$transaction(async tx => {
    await lockRefundActivationScope(tx, program, student)
    pending = settle()
    await waitForAdvisory(tx)
    await tx.payment.update({ where: { id: payment }, data: { admissionId: changedAdmission } })
  }, { isolationLevel: 'ReadCommitted', timeout: 15000 })
  expect((await pending).ok).toBe(true)
  await expectHeld()
  expect((await raw.admissionApplication.findUniqueOrThrow({ where: { id: changedAdmission } })).status).toBe('AWAITING_FEE')
  await raw.payment.update({ where: { id: payment }, data: { admissionId: null } })
  await raw.admissionApplication.delete({ where: { id: changedAdmission } })
  expect((await settle()).ok).toBe(true)
  await expectActive()
})

pg('actual semester insert failure rolls back a new snapshot and preserves a closed graded window, then resumes once', async()=>{
  const prior=await raw.enrollmentSemesterState.create({data:{
    enrollmentId:enrollment,semester:1,status:'CLOSED',openedAt:new Date('2026-01-01T00:00:00Z'),
    submissionDeadline:new Date('2026-02-01T00:00:00Z'),nextSemesterStartsAt:new Date('2026-02-02T00:00:00Z'),
    closedAt:new Date('2026-02-01T00:00:00Z'),result:'PASSED',approvedScore:92,
  }})
  const receipt=await raw.payment.findUniqueOrThrow({where:{id:payment}})
  // This workflow requires an empty disposable PostgreSQL database. A real
  // server-side failure, not a mocked delegate, occurs after snapshot write.
  await raw.$executeRawUnsafe(`CREATE FUNCTION qa_fail_second_semester() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.semester = 2 THEN RAISE EXCEPTION 'QA_SEMESTER_INSERT_FAILURE'; END IF; RETURN NEW; END; $$`)
  try {
    await raw.$executeRawUnsafe(`CREATE TRIGGER qa_fail_second_semester BEFORE INSERT ON "EnrollmentSemesterState" FOR EACH ROW EXECUTE FUNCTION qa_fail_second_semester()`)
    await expect(settle()).rejects.toThrow('QA_SEMESTER_INSERT_FAILURE')
    expect((await raw.enrollment.findUniqueOrThrow({where:{id:enrollment}})).status).toBe('PENDING_PAYMENT')
    expect(await raw.enrollmentRulesSnapshot.count({where:{enrollmentId:enrollment}})).toBe(0)
    expect(await raw.enrollmentSemesterState.findMany({where:{enrollmentId:enrollment}})).toEqual([prior])
    expect(await raw.notification.count({where:{userId:student,title:'تم تفعيل تسجيلك في البرنامج'}})).toBe(0)
    expect(await raw.auditLog.count({where:{entityId:enrollment,action:'ACTIVATE_ENROLLMENT'}})).toBe(0)
    expect(await raw.payment.findUniqueOrThrow({where:{id:payment}})).toEqual(receipt)
  } finally {
    await raw.$executeRawUnsafe(`DROP TRIGGER IF EXISTS qa_fail_second_semester ON "EnrollmentSemesterState"`)
    await raw.$executeRawUnsafe(`DROP FUNCTION IF EXISTS qa_fail_second_semester()`)
  }
  expect((await settle()).ok).toBe(true)
  await expectActive()
  const snapshot=await raw.enrollmentRulesSnapshot.findUniqueOrThrow({where:{enrollmentId:enrollment}})
  const states=await raw.enrollmentSemesterState.findMany({where:{enrollmentId:enrollment},orderBy:{semester:'asc'}})
  expect(states[0]).toEqual(prior)
  expect(states[1]).toMatchObject({semester:2,status:'OPEN',result:null,approvedScore:null,closedAt:null})
  expect(states[1].submissionDeadline!.getTime()).toBeGreaterThan(states[1].openedAt.getTime())
  expect(states[1].nextSemesterStartsAt).toBeNull()
  expect((await settle()).ok).toBe(true)
  await expectActive()
  expect(await raw.enrollmentRulesSnapshot.findUniqueOrThrow({where:{enrollmentId:enrollment}})).toEqual(snapshot)
  expect(await raw.enrollmentSemesterState.findMany({where:{enrollmentId:enrollment},orderBy:{semester:'asc'}})).toEqual(states)
  expect(await raw.payment.findUniqueOrThrow({where:{id:payment}})).toEqual(receipt)
})
