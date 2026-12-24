import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'

// Disposable PostgreSQL only (CI flexible_ci). Proves lock ordering:
// payment-waivers/settlement lock Payment -> AdmissionApplication, recovery
// locks Admission -> Enrollment NOWAIT with bounded whole-transaction retry.
// No deadlock, no lost/duplicated audit or notification on lock failure.
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const p = new URL(url)
  if (p.hostname !== '127.0.0.1' || p.pathname !== '/flexible_ci') throw Error('Local disposable flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
mock.module('@/lib/db', () => ({ db }))
const { recoverHumanWaitingEnrollment } = await import('../../src/lib/human-waiting-recovery')

const tag = 'hw-recovery-' + crypto.randomUUID()
const userId = tag + '-u'
const programId = tag + '-p'
const admissionId = tag + '-adm'
const enrollmentId = tag + '-enr'
const paymentId = tag + '-pay'
const actor = { id: tag + '-admin', name: 'Admin' }
const reason = 'اختار الدراسة البشرية وفُعّل خطأ قبل إطلاق الدفعة'

beforeAll(async () => {
  if (!url) return
  await db.user.create({ data: { id: actor.id, email: tag + '-admin@example.com', password: 'x', name: 'Admin', role: 'ADMIN', status: 'ACTIVE' } })
  await db.user.create({ data: { id: userId, email: tag + '@example.com', password: 'x', name: 'طالب', role: 'STUDENT', status: 'ACTIVE' } })
  await db.program.create({ data: { id: programId, slug: tag, titleAr: 'دبلوم', description: 'x', category: 'DIPLOMA', price: 320 } })
  await db.admissionApplication.create({ data: {
    id: admissionId, reference: tag, fullName: 'طالب', email: tag + '@example.com', phone: '1',
    country: 'MA', education: 'BACHELOR', program: 'دبلوم', programId, userId, status: 'SUPERVISOR_ASSIGNED',
  } })
  await db.enrollment.create({ data: { id: enrollmentId, userId, programId, status: 'ACTIVE', createdAt: new Date('2026-11-26') } })
  await db.payment.create({ data: {
    id: paymentId, admissionId, invoiceNo: tag + '-inv', purpose: 'TUITION_INSTALLMENT',
    description: 'قسط', amount: 80, status: 'PAID', paidAt: new Date(), receiptNo: tag + '-rec',
  } as any })
})

afterAll(async () => { await db.$disconnect() })

test.skipIf(!url)('recovery vs Payment->Admission lock holder: no deadlock, exactly one audit/notification', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const holder = db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE`
    await gate
  })
  await new Promise(r => setTimeout(r, 50))
  const recovery = recoverHumanWaitingEnrollment(db as any, { admissionId, actor, reason })
  await new Promise(r => setTimeout(r, 60))
  release()
  const [result] = await Promise.all([recovery, holder])
  expect(result.alreadyRecovered).toBe(false)
  const enrollment = await db.enrollment.findUnique({ where: { id: enrollmentId } })
  expect(enrollment?.status).toBe('WAITING_HUMAN_COHORT')
  expect(enrollment?.admissionId).toBe(admissionId)
  expect(enrollment?.createdAt.toISOString()).toContain('2026-11-26')
  expect(await db.auditLog.count({ where: { entityId: admissionId, action: 'LEARNING_HUMAN_WAITING_RECOVERED' } })).toBe(1)
  expect(await db.notification.count({ where: { userId } })).toBe(1)
  const payment = await db.payment.findUnique({ where: { id: paymentId } })
  expect(payment?.status).toBe('PAID')
  expect(payment?.receiptNo).toBe(tag + '-rec')
  // Replay: strict link present, idempotent, no duplicates.
  const replay = await recoverHumanWaitingEnrollment(db as any, { admissionId, actor, reason })
  expect(replay.alreadyRecovered).toBe(true)
  expect(await db.auditLog.count({ where: { entityId: admissionId, action: 'LEARNING_HUMAN_WAITING_RECOVERED' } })).toBe(1)
  expect(await db.notification.count({ where: { userId } })).toBe(1)
})
