/// <reference types="bun-types" />
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { PrismaClient, type Prisma } from '@prisma/client'
import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, readRefundActivationSnapshot } from '@/lib/learning-cohort-refund-claims'

const url = process.env.REFUND_SNAPSHOT_TEST_DB
const parsed = url ? new URL(url) : null
if (url && (url !== process.env.DATABASE_URL || url !== process.env.DIRECT_URL ||
    parsed?.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' ||
    parsed.port !== '55490' || parsed.pathname !== '/academy_refund_snapshot' || parsed.search || parsed.hash)) {
  throw Error('Dedicated local refund snapshot fixture required')
}
if (process.env.REFUND_SNAPSHOT_TEST_REQUIRED === '1' && !url) throw Error('Required refund snapshot fixture missing')
const pg = url ? test : test.skip
const options = { datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_refund_snapshot' } } }
const db = new PrismaClient(options), competing = new PrismaClient(options)
const tag = 'refund-snapshot-' + crypto.randomUUID()
const program = tag + '-program', student = tag + '-student'
const refund = tag + '-refund', foreign = tag + '-foreign', payment = tag + '-payment', alien = tag + '-alien'
const selected = [{ id: payment }]
let ready = false

beforeAll(async () => {
  if (!url) return
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'academy_refund_snapshot' || await db.user.count() || await db.payment.count()) throw Error('Empty disposable database required')
  await db.payment.createMany({ data: [payment, alien].map(id => ({
    id, invoiceNo: id, purpose: 'TUITION', description: 'Synthetic tuition', amount: 30, amountCents: 3000,
    status: 'PAID', receiptNo: id + '-receipt', paidAt: new Date(),
  })) })
  await db.learningCohortRefundRequest.createMany({ data: [
    { id: refund, programId: program, userId: student, dueCents: 3000, reason: 'Synthetic', requestedById: tag, status: 'APPROVED' },
    { id: foreign, programId: program + '-other', userId: student + '-other', dueCents: 3000, reason: 'Synthetic', requestedById: tag, status: 'APPROVED' },
  ] })
  await db.learningCohortRefundPaymentClaim.createMany({ data: [
    { refundRequestId: refund, paymentId: payment, amountCents: 3000 },
    { refundRequestId: foreign, paymentId: alien, amountCents: 3000 },
  ] })
  ready = true
})
beforeEach(async () => {
  if (!ready) return
  await db.learningCohortRefundRequest.updateMany({ where: { id: { in: [refund, foreign] } }, data: { status: 'APPROVED', payoutReference: null } })
  await db.learningCohortRefundRequest.update({ where: { id: refund }, data: { programId: program, userId: student } })
})
afterAll(async () => {
  if (!url) return
  try {
    if (ready) {
      await db.learningCohortRefundRequest.deleteMany({ where: { id: { in: [refund, foreign] } } })
      await db.payment.deleteMany({ where: { id: { in: [payment, alien] } } })
    }
  } finally { await Promise.all([db.$disconnect(), competing.$disconnect()]) }
})

pg('one snapshot sees the pending request, including with no payment IDs', async () => {
  const result = await readRefundActivationSnapshot(db, selected, program, student)
  expect(result.refundBlocked).toBe(true)
  expect(result.refundedIds.size).toBe(0)
  expect((await readRefundActivationSnapshot(db, [], program, student)).refundBlocked).toBe(true)
  expect((await readRefundActivationSnapshot(db, [], program, student + '-other')).refundBlocked).toBe(false)
})

pg('paid exclusion follows exact payment IDs, even if refund scope differs', async () => {
  await db.learningCohortRefundRequest.update({ where: { id: refund }, data: { programId: program + '-historical', userId: student + '-historical', status: 'PAID', payoutReference: tag + '-ref' } })
  await db.learningCohortRefundRequest.update({ where: { id: foreign }, data: { status: 'PAID', payoutReference: tag + '-foreign-ref' } })
  const result = await readRefundActivationSnapshot(db, selected, program, student)
  expect(result.refundBlocked).toBe(false)
  expect([...result.refundedIds]).toEqual([payment])
  expect([...((await readRefundActivationSnapshot(db, selected, null, null)).refundedIds)]).toEqual([payment])
  expect((await readRefundActivationSnapshot(db, [], null, null)).refundedIds.size).toBe(0)
})

pg('legacy split can miss payout; one statement cannot miss both facts', async () => {
  const oldClaims = await paidRefundClaimPaymentIds(db, selected)
  await competing.learningCohortRefundRequest.update({ where: { id: refund }, data: { status: 'PAID', payoutReference: tag + '-ref' } })
  const oldBlock = await cohortRefundBlockedUsers(db, program, [student])
  expect(oldClaims.size).toBe(0)
  expect(oldBlock.size).toBe(0)
  const after = await readRefundActivationSnapshot(db, selected, program, student)
  expect(after.refundBlocked).toBe(false)
  expect([...after.refundedIds]).toEqual([payment])
  await db.learningCohortRefundRequest.update({ where: { id: refund }, data: { status: 'APPROVED', payoutReference: null } })
  let queries = 0
  // Commit payout on another real connection after the statement has read
  // both facts but before the function returns them to the caller.
  const client = { $queryRaw: async (query: Prisma.Sql) => {
    queries++
    const rows = await db.$queryRaw(query)
    await competing.learningCohortRefundRequest.update({ where: { id: refund }, data: { status: 'PAID', payoutReference: tag + '-ref' } })
    return rows
  } } as Pick<Prisma.TransactionClient, '$queryRaw'>
  const before = await readRefundActivationSnapshot(client, selected, program, student)
  expect(queries).toBe(1)
  expect(before.refundBlocked).toBe(true)
  expect(before.refundedIds.size).toBe(0)
  const replay = await readRefundActivationSnapshot(db, selected, program, student)
  expect(replay.refundBlocked).toBe(false)
  expect([...replay.refundedIds]).toEqual([payment])
  expect((await db.payment.findUniqueOrThrow({ where: { id: payment } })).receiptNo).toBe(payment + '-receipt')
})

pg('rejected requests do not block or remove receipts', async () => {
  await db.learningCohortRefundRequest.update({ where: { id: refund }, data: { status: 'REJECTED' } })
  const result = await readRefundActivationSnapshot(db, selected, program, student)
  expect(result.refundBlocked).toBe(false)
  expect(result.refundedIds.size).toBe(0)
})

pg('database read failure propagates instead of granting activation', async () => {
  const broken = { $queryRaw: async () => { throw Error('Synthetic database read interruption') } } as Pick<Prisma.TransactionClient, '$queryRaw'>
  await expect(readRefundActivationSnapshot(broken, selected, program, student)).rejects.toThrow('Synthetic database read interruption')
})

pg('duplicate requested payment IDs are deduplicated without widening scope', async () => {
  await db.learningCohortRefundRequest.update({ where: { id: refund }, data: { status: 'PAID', payoutReference: tag + '-ref' } })
  const result = await readRefundActivationSnapshot(db, [{ id: payment }, { id: payment }, {}], program, student)
  expect([...result.refundedIds]).toEqual([payment])
  expect(result.refundBlocked).toBe(false)
})
