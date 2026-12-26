import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const p = new URL(url)
  if (p.hostname !== '127.0.0.1' || p.pathname !== '/flexible_ci') throw Error('Local disposable flexible_ci database required')
}
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'finance-rules-' + crypto.randomUUID()
const pid = tag + '-program'
const admin = { id: tag + 'a', role: 'ADMIN', name: 'Admin' }
const supervisor = { id: tag + 's', role: 'SUPERVISOR', name: 'Supervisor' }
const paid = { id: tag + 'p', role: 'STUDENT', name: 'Paid' }
const paid2 = { id: tag + 'p2', role: 'STUDENT', name: 'Paid2' }
const unpaid = { id: tag + 'u', role: 'STUDENT', name: 'Unpaid' }
const grant = { id: tag + 'g', role: 'STUDENT', name: 'Grant' }
const unverified = { id: tag + 'v', role: 'STUDENT', name: 'Unverified' }
const filler = { id: tag + 'f', role: 'STUDENT', name: 'Filler' }
const waiting = { id: tag + 'w', role: 'STUDENT', name: 'Waiting' }
const waitingNoEnr = { id: tag + 'wne', role: 'STUDENT', name: 'WaitingNoEnr' }
const concurrent = { id: tag + 'c', role: 'STUDENT', name: 'Concurrent' }
const startedMember = { id: tag + 'sm', role: 'STUDENT', name: 'StartedMember' }
const payoutTester = { id: tag + 'pr', role: 'STUDENT', name: 'Payout Reference Fixtures' }
const users = [admin, supervisor, paid, paid2, unpaid, grant, unverified, filler, waiting, waitingNoEnr, concurrent, startedMember, payoutTester]
const ids = users.map(u => u.id)
const source = tag + '-source'
const target = tag + '-target'
const fullTarget = tag + '-full'
const startedTarget = tag + '-started'
const cohorts = [source, target, fullTarget, startedTarget]
let actor: { id: string; role: string; name: string } = admin
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const api = await import('../../src/app/api/learning-cohorts/route')
const preCohortRefundsApi = await import('../../src/app/api/learning-cohorts/pre-cohort-refunds/route')
const { reserveFirstIndividualChange, CohortChangeHistoryError } = await import('../../src/lib/learning-cohort-finance-rules')
const financeApi = await import('../../src/app/api/learning-cohorts/finance/route')
const myCohortsApi = await import('../../src/app/api/my/learning-cohorts/route')
const tuitionInstallments = await import('../../src/lib/tuition-installments')
const settlePayment = await import('../../src/lib/settle-payment')

const paidAt = new Date('2026-12-01T10:00:00Z')
const edit = async (cohortId: string, revision: number, action: string, extra: Record<string, unknown> = {}) => {
  const res = await api.PATCH(new NextRequest('http://localhost/api/learning-cohorts', {
    method: 'PATCH', body: JSON.stringify({ cohortId, revision, action, ...extra }),
  }))
  return { status: res.status, body: await res.json().catch(() => null) as any }
}
// Fail with the route's error body attached, so a wrong status is diagnosable
// from the log instead of only showing "expected 200, got 400".
const mustBe = (res: { status: number; body: unknown }, expected: number) => {
  if (res.status !== expected) throw new Error(`expected HTTP ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`)
}
const rev = async (cohortId: string) => (await db.learningCohort.findUniqueOrThrow({ where: { id: cohortId } })).revision
const minimumStaff = async (cohortTitle: string) => (await db.notification.findMany({
  where: { userId: { in: [admin.id, supervisor.id] }, title: 'اكتمل الحد الأدنى للدفعة', body: { contains: 'دفعة «' + cohortTitle + '»' } },
  select: { userId: true }, orderBy: { userId: 'asc' },
})).map(row => row.userId)
const staffIds = [admin.id, supervisor.id].sort()
const memberOf = async (cohortId: string, enrollmentId: string) =>
  db.learningCohortMember.findFirst({ where: { cohortId, enrollmentId, releasedAt: null } })
const admissionId = (u: { id: string }) => u.id + '-app'
const enrollmentId = (u: { id: string }) => u.id + '-enr'

// Existing refunds can still be read and settled. Seed a legacy request rather
// than creating a new refund for a student whose program has already started.
async function legacyRefund(input: { cohortId: string; programId: string; userId: string; enrollmentId: string; admissionId: string; paymentId: string }) {
  const { paymentId, ...target } = input
  return db.learningCohortRefundRequest.create({ data: {
    ...target, dueCents: 50000, currency: 'USD', dueBy: new Date(Date.now() + 30 * 86400_000),
    reason: 'Legacy request', requestedById: admin.id,
    claims: { create: { paymentId, amountCents: 50000, currency: 'USD' } },
  } })
}

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: users.map(u => ({ ...u, email: u.id + '@example.test', password: 'test-only', status: 'ACTIVE' })) })
  await db.program.create({ data: { id: pid, slug: pid, titleAr: 'QA', description: 'QA', category: 'DIPLOMA', active: true, price: 500, maxStudyDays: 365 } })
  await db.programLearningPlan.create({ data: { programId: pid, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: new Date(), teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MANUAL', deferredEnrollmentEnabled: false } })
  await db.learningCohort.createMany({ data: [
    { id: source, programId: pid, title: 'source', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 10 },
    { id: target, programId: pid, title: 'target', status: 'COLLECTING', planRevision: 1, startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10 },
    { id: fullTarget, programId: pid, title: 'full', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 1 },
    { id: startedTarget, programId: pid, title: 'started', status: 'SCHEDULE_APPROVED', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 10, scheduledStartAt: new Date(Date.now() - 3600_000), activatedAt: new Date() },
  ] })
  const app = (u: { id: string; name: string }, extra: Record<string, unknown> = {}) => ({
    id: admissionId(u), reference: admissionId(u), fullName: u.name, email: u.id + '@example.test',
    phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid,
    userId: u.id, status: 'AWAITING_TUITION', ...extra,
  })
  await db.admissionApplication.createMany({ data: [
    app(paid), app(paid2), app(unpaid), app(grant, { scholarshipFull: true }), app(unverified), app(filler), app(waiting), app(waitingNoEnr), app(concurrent), app(startedMember),
  ] })
  const fee = (u: { id: string }, status: string, waiverType?: string, waiverStatus?: string) => ({
    userId: u.id, admissionId: admissionId(u), purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000,
    status, description: 'seat fee', invoiceNo: tag + '-inv-fee-' + u.id,
    ...(waiverType ? { waiverType, waiverStatus } : {}),
  })
  const tuition = (u: { id: string }, cents: number, status: string, receipt: boolean, waiverType?: string, waiverStatus?: string) => ({
    userId: u.id, admissionId: admissionId(u), purpose: 'TUITION', amount: cents / 100, amountCents: cents,
    status, description: 'tuition', invoiceNo: tag + '-inv-tui-' + u.id,
    ...(receipt ? { receiptNo: tag + '-rec-' + u.id, paidAt } : {}),
    ...(waiverType ? { waiverType, waiverStatus } : {}),
  })
  await db.payment.createMany({ data: [
    fee(paid, 'PAID'), tuition(paid, 50000, 'PAID', true),
    fee(paid2, 'PAID'), tuition(paid2, 50000, 'PAID', true),
    fee(grant, 'WAIVED', 'FULL_SCHOLARSHIP', 'APPROVED'),
    tuition(grant, 50000, 'WAIVED', false, 'FULL_SCHOLARSHIP', 'APPROVED'),
    fee(unverified, 'PAID'), tuition(unverified, 50000, 'PAID', false),
    fee(waiting, 'PAID'), tuition(waiting, 50000, 'PAID', true),
    fee(waitingNoEnr, 'PAID'), tuition(waitingNoEnr, 50000, 'PAID', true),
    fee(concurrent, 'PAID'), tuition(concurrent, 50000, 'PAID', true),
    fee(startedMember, 'PAID'), tuition(startedMember, 50000, 'PAID', true),
  ] })
  // Note: waitingNoEnr deliberately has NO Enrollment row (real pre-launch waiting path).
  await db.enrollment.createMany({ data: [paid, paid2, unpaid, grant, unverified, filler, waiting, concurrent, startedMember].map(u => ({
    id: enrollmentId(u), userId: u.id, programId: pid, status: 'ACTIVE',
  })) })
  await db.learningCohortMember.createMany({ data: [
    { cohortId: source, enrollmentId: enrollmentId(paid) },
    { cohortId: source, enrollmentId: enrollmentId(paid2) },
    { cohortId: source, enrollmentId: enrollmentId(unpaid) },
    { cohortId: source, enrollmentId: enrollmentId(grant) },
    { cohortId: source, enrollmentId: enrollmentId(unverified) },
    { cohortId: source, enrollmentId: enrollmentId(concurrent) },
    { cohortId: fullTarget, enrollmentId: enrollmentId(filler) },
    { cohortId: startedTarget, enrollmentId: enrollmentId(startedMember) },
  ] })
  // Pre-launch waiting members linked to source cohort through waiting registrations.
  await db.learningWaitingRegistration.createMany({ data: [
    { admissionId: admissionId(waiting), userId: waiting.id, programId: pid, cohortId: source },
    { admissionId: admissionId(waitingNoEnr), userId: waitingNoEnr.id, programId: pid, cohortId: source },
  ] })
})

afterAll(async () => {
  if (url) {
    await db.learningCohortRefundRequest.deleteMany({ where: { programId: pid } })
    await db.learningWaitingRegistration.deleteMany({ where: { programId: pid } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: cohorts } } })
    await db.payment.deleteMany({ where: { OR: [{ admissionId: { startsWith: tag } }, { userId: { in: ids } }] } })
    await db.enrollment.deleteMany({ where: { id: { startsWith: tag } } })
    await db.admissionApplication.deleteMany({ where: { id: { startsWith: tag } } })
    await db.learningCohort.deleteMany({ where: { id: { in: cohorts } } })
    await db.programLearningPlan.deleteMany({ where: { programId: pid } })
    await db.program.deleteMany({ where: { id: pid } })
    await db.auditLog.deleteMany({ where: { actorId: { in: ids } } })
    await db.notification.deleteMany({ where: { userId: { in: ids } } })
    await db.user.deleteMany({ where: { id: { in: ids } } })
  }
  await db.$disconnect()
})

;(url ? test : test.skip)('transfer enforces the deadline, seats and payment arrangement and issues a real $30 fee invoice', async () => {
  actor = admin
  const before = await rev(target)
  const sourceRevision = await rev(source)
  expect(await minimumStaff('target')).toEqual([])
  const res = await edit(source, sourceRevision, 'transfer', {
    targetCohortId: target, enrollmentId: enrollmentId(paid), reason: 'Student requested a later cohort',
  })
  mustBe(res, 200)
  expect(res.body.transfer).toMatchObject({ targetCohortId: target, feeCents: 3000, feeCurrency: 'USD' })
  expect(typeof res.body.transfer.feePaymentId).toBe('string')
  expect(typeof res.body.transfer.feeInvoiceNo).toBe('string')
  const feePayment = await db.payment.findUnique({ where: { id: res.body.transfer.feePaymentId } })
  expect(feePayment).not.toBeNull()
  expect(feePayment!.purpose).toBe('COHORT_TRANSFER_FEE')
  expect(feePayment!.amountCents).toBe(3000)
  expect(feePayment!.currency).toBe('USD')
  expect(feePayment!.status).toBe('UNPAID')
  expect(feePayment!.userId).toBe(paid.id)
  expect(feePayment!.enrollmentId).toBe(enrollmentId(paid))
  expect(feePayment!.admissionId).toBeNull()
  expect(await memberOf(target, enrollmentId(paid))).not.toBeNull()
  expect(await memberOf(source, enrollmentId(paid))).toBeNull()
  expect(await rev(target)).toBe(before + 1)
  const audit = await db.auditLog.findFirst({ where: { action: 'LEARNING_COHORT_MEMBER_TRANSFERRED', entityId: target } })
  expect(audit).not.toBeNull()
  expect(JSON.parse(String(audit!.details))).toMatchObject({
    fromCohortId: source, toCohortId: target, feeCents: 3000, feePaymentId: feePayment!.id, feeInvoiceNo: feePayment!.invoiceNo, enrollmentId: enrollmentId(paid),
  })

  expect(await minimumStaff('target')).toEqual(staffIds)
  expect(await minimumStaff('source')).toEqual([])
  expect((await edit(source, sourceRevision, 'transfer', {
    targetCohortId: target, enrollmentId: enrollmentId(paid), reason: 'Retry the same transfer',
  })).status).toBe(409)
  expect(await minimumStaff('target')).toEqual(staffIds)

  // Target full: the grant student has an arrangement, so only the seat blocks it.
  expect((await edit(source, await rev(source), 'transfer', {
    targetCohortId: fullTarget, enrollmentId: enrollmentId(grant), reason: 'Move to the full cohort',
  })).status).toBe(409)
  // Target already started.
  expect((await edit(source, await rev(source), 'transfer', {
    targetCohortId: startedTarget, enrollmentId: enrollmentId(grant), reason: 'Move to the started cohort',
  })).status).toBe(409)
  // No payment arrangement.
  expect((await edit(source, await rev(source), 'transfer', {
    targetCohortId: target, enrollmentId: enrollmentId(unpaid), reason: 'Move without payment',
  })).status).toBe(409)
  // Same cohort.
  expect((await edit(source, await rev(source), 'transfer', {
    targetCohortId: source, enrollmentId: enrollmentId(grant), reason: 'Move to the same cohort',
  })).status).toBe(400)
  // Supervisor cannot transfer.
  actor = supervisor
  expect((await edit(source, await rev(source), 'transfer', {
    targetCohortId: target, enrollmentId: enrollmentId(grant), reason: 'Supervisor move',
  })).status).toBe(403)
  actor = admin
})

;(url ? test : test.skip)('eligible first member deferral is free once; repeat on another cohort bills $30 and stale requests do not bill again', async () => {
  actor = admin
  const res = await edit(source, await rev(source), 'defer', {
    enrollmentId: enrollmentId(grant), reason: 'Student defers to a later cohort',
  })
  mustBe(res, 200)
  const feeWhere = { userId: grant.id, purpose: 'COHORT_DEFERRAL_FEE' }
  expect(res.body.deferral).toMatchObject({ feeCents: 0, feeCurrency: 'USD', feePaymentId: null, feeInvoiceNo: null, enrollmentId: enrollmentId(grant) })
  expect(await db.payment.count({ where: feeWhere })).toBe(0)
  expect(await memberOf(source, enrollmentId(grant))).toBeNull()
  const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'LEARNING_COHORT_MEMBER_DEFERRED', entityId: source } })
  expect(JSON.parse(String(audit.details))).toMatchObject({ feeCents: 0, feePaymentId: null, feeInvoiceNo: null, enrollmentId: enrollmentId(grant) })

  // Audit retention must not reset the entitlement. This deletes only the disposable test's own event.
  await db.auditLog.delete({ where: { id: audit.id } })
  // Fresh assignment, same student: first entitlement does not reset by cohort.
  mustBe(await edit(target, await rev(target), 'add', { enrollmentId: enrollmentId(grant) }), 200)
  const chargedRevision = await rev(target)
  const again = await edit(target, chargedRevision, 'defer', {
    enrollmentId: enrollmentId(grant), reason: 'Second individual deferral',
  })
  mustBe(again, 200)
  expect(again.body.deferral).toMatchObject({ feeCents: 3000, feeCurrency: 'USD' })
  expect(typeof again.body.deferral.feePaymentId).toBe('string')
  expect(typeof again.body.deferral.feeInvoiceNo).toBe('string')
  const invoice = await db.payment.findUniqueOrThrow({ where: { id: again.body.deferral.feePaymentId } })
  expect(invoice).toMatchObject({ purpose: 'COHORT_DEFERRAL_FEE', status: 'UNPAID', amountCents: 3000, currency: 'USD', userId: grant.id, enrollmentId: enrollmentId(grant), admissionId: null })
  const charged = await db.auditLog.findFirstOrThrow({ where: { action: 'LEARNING_COHORT_MEMBER_DEFERRED', entityId: target } })
  expect(JSON.parse(String(charged.details))).toMatchObject({ feeCents: 3000, feePaymentId: invoice.id, feeInvoiceNo: invoice.invoiceNo })
  mustBe(await edit(target, chargedRevision, 'defer', { enrollmentId: enrollmentId(grant), reason: 'Replay second deferral' }), 409)
  expect(await db.payment.count({ where: feeWhere })).toBe(1)

  // No payment arrangement.
  expect((await edit(source, await rev(source), 'defer', {
    enrollmentId: enrollmentId(unpaid), reason: 'Defer without payment',
  })).status).toBe(409)
  // Supervisor cannot defer.
  actor = supervisor
  expect((await edit(source, await rev(source), 'defer', {
    enrollmentId: enrollmentId(unpaid), reason: 'Supervisor defer',
  })).status).toBe(403)
  actor = admin
})

;(url ? test : test.skip)('first-use entitlement is transactionally unique across cohorts, rolls back on failure and survives legacy individual deferrals', async () => {
  const attempt = (userId: string, abort = false) => db.$transaction(async tx => {
    const free = await reserveFirstIndividualChange(tx, userId)
    if (abort) throw Error('forced rollback')
    return free
  }, { isolationLevel: 'Serializable' })
  const account = tag + '-allowance'
  const old = tag + '-old-allowance'
  const orphan = tag + '-orphan-allowance'
  const testUsers = [account, old, orphan]
  await db.user.createMany({ data: testUsers.map(id => ({ id, name: id, role: 'STUDENT', email: id + '@example.test', password: 'test-only', status: 'ACTIVE' })) })
  try {
    await expect(attempt(account, true)).rejects.toThrow('forced rollback')
    const results = await Promise.allSettled([attempt(account), attempt(account)])
    expect(results.filter(r => r.status === 'fulfilled' && r.value === true)).toHaveLength(1)
    for (const r of results) if (r.status === 'rejected') expect(['P2002', 'P2034']).toContain(r.reason?.code)
    expect(await attempt(account)).toBe(false)
    expect(await db.learningIndividualChangeUsage.count({ where: { userId: account } })).toBe(1)

    // A legacy fee on its own is not evidence. A matching completed-action
    // audit proves the old right was used even if that invoice is still unpaid.
    await db.admissionApplication.create({ data: { id: old + '-admission', reference: old, fullName: 'Legacy QA', email: old + '@example.test', phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid, userId: old, status: 'AWAITING_TUITION' } })
    for (const userId of [old, orphan]) {
      const fee = await db.payment.create({ data: { userId, purpose: 'COHORT_DEFERRAL_FEE', status: 'UNPAID', amount: 30, amountCents: 3000, description: 'QA', invoiceNo: userId + '-invoice' } })
      if (userId === old) await db.auditLog.create({ data: { actorId: admin.id, actorName: admin.name, entity: 'LearningCohort', entityId: source, action: 'LEARNING_COHORT_MEMBER_DEFERRED', details: JSON.stringify({ admissionId: old + '-admission', feeCents: 3000, feePaymentId: fee.id, feeInvoiceNo: fee.invoiceNo }) } })
    }
    expect(await attempt(old)).toBe(false)
    await expect(attempt(orphan)).rejects.toThrow(CohortChangeHistoryError)
    expect(await db.learningIndividualChangeUsage.count({ where: { userId: orphan } })).toBe(0)
  } finally {
    await db.payment.deleteMany({ where: { userId: { in: testUsers } } })
    await db.admissionApplication.deleteMany({ where: { id: old + '-admission' } })
    await db.user.deleteMany({ where: { id: { in: testUsers } } })
  }
})

;(url ? test : test.skip)('unmatched historical deferral fee returns 409 and rolls back waiting changes, fees and staff notices', async () => {
  actor = admin
  const userId = waitingNoEnr.id
  const payment = await db.payment.create({ data: { userId, purpose: 'COHORT_DEFERRAL_FEE', status: 'UNPAID', amount: 30, amountCents: 3000, description: 'QA orphan', invoiceNo: tag + '-orphan-fee' } })
  try {
    const revision = await rev(source)
    const staff = { userId: { in: [admin.id, supervisor.id] } }
    const beforeNotices = await db.notification.count({ where: staff })
    const result = await edit(source, revision, 'defer', { admissionId: admissionId(waitingNoEnr), reason: 'Historical reconciliation required' })
    mustBe(result, 409)
    expect(result.body.error).toContain('مطابقة سجل التأجيل')
    expect(await rev(source)).toBe(revision)
    expect((await db.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: admissionId(waitingNoEnr) } })).cohortId).toBe(source)
    expect(await db.payment.count({ where: { purpose: 'COHORT_DEFERRAL_FEE', userId } })).toBe(1)
    expect(await db.learningIndividualChangeUsage.count({ where: { userId } })).toBe(0)
    expect(await db.notification.count({ where: staff })).toBe(beforeNotices)
  } finally {
    await db.payment.delete({ where: { id: payment.id } })
  }
})

// Fixtures use real PostgreSQL constraints and the real PATCH endpoint, never a
// payment provider or a bank. These rows prove only the admin documentation flow.
async function payoutReferenceFixture(suffix: string, cohortId: string | null, status = 'APPROVED') {
  const id = tag + '-reference-' + suffix
  const payment = await db.payment.create({ data: { userId: payoutTester.id, purpose: 'TUITION', amount: 1, amountCents: 100,
    status: 'PAID', description: 'Disposable payout documentation fixture', invoiceNo: id + '-invoice', paidAt, receiptNo: id + '-receipt' } })
  return db.learningCohortRefundRequest.create({
    data: { id, cohortId, programId: pid, userId: payoutTester.id, dueCents: 100, currency: 'USD', status, reason: 'QA payout', requestedById: admin.id,
      claims: { create: { paymentId: payment.id, amountCents: 100, currency: 'USD' } } },
  })
}

;(url ? test : test.skip)('reserves a normalized external reference globally and treats same-refund replay as read-only', async () => {
  actor = admin
  const a = await payoutReferenceFixture('a', source)
  const b = await payoutReferenceFixture('b', target)
  const reference = tag + '-shared-bank-reference'
  const readPayments = () => db.payment.findMany({ where: { userId: payoutTester.id }, orderBy: { id: 'asc' } })
  const paymentsBefore = await readPayments()
  expect(paymentsBefore).toHaveLength(2)
  const document = async (row: typeof a, ref: string, paidCents = 100) => edit(row.cohortId!, await rev(row.cohortId!), 'settleRefund', {
    refundId: row.id, decision: 'PAID', reason: 'Verify external payout', payoutReference: ref, paidCents, currency: 'USD',
  })
  const [x, y] = await Promise.all([document(a, '  ' + reference + '  '), document(b, reference)])
  expect([x.status, y.status].sort()).toEqual([200, 409])
  const winner = x.status === 200 ? a : b
  const other = x.status === 200 ? b : a
  const read = (id: string) => db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id }, include: { claims: true } })
  const auditCount = () => db.auditLog.count({ where: { action: 'LEARNING_COHORT_REFUND_PAID', entity: 'LearningCohortRefundRequest', entityId: { in: [a.id, b.id] } } })
  const saved = await read(winner.id)
  expect(saved).toMatchObject({ status: 'PAID', payoutReference: reference })
  expect(await read(other.id)).toMatchObject({ status: 'APPROVED', payoutReference: null, claims: [{ amountCents: 100 }] })
  expect(await auditCount()).toBe(1)
  mustBe(await document(winner, ' ' + reference + ' '), 200)
  mustBe(await document(winner, reference + '-changed'), 409)
  mustBe(await document(winner, reference, 99), 400)
  mustBe(await document(other, reference), 409)
  expect(await auditCount()).toBe(1)
  expect((await read(winner.id)).updatedAt).toEqual(saved.updatedAt)
  const adminGet = await api.GET(new NextRequest('http://localhost/api/learning-cohorts?programId=' + pid))
  expect((await adminGet.json()).cohorts.flatMap((cohort: { refundRequests: unknown[] }) => cohort.refundRequests)).toContainEqual(expect.objectContaining({ id: winner.id, payoutReference: reference }))
  mustBe(await document(other, reference + '-distinct'), 200)
  expect(await auditCount()).toBe(2)
  expect(await readPayments()).toEqual(paymentsBefore)
})

;(url ? test : test.skip)('preserves historical payout evidence and distinguishes actual duplicate from unrelated audit text', async () => {
  actor = admin
  const prior = await payoutReferenceFixture('prior', source, 'PAID')
  const next = await payoutReferenceFixture('later', target)
  const historicalReference = tag + '-historic-reference'
  const unrelated = tag + '-unrelated-reference'
  const reconcile = tag + '-historical-amount-mismatch'
  const discrepant = await payoutReferenceFixture('discrepant', source, 'PAID')
  const note = (entityId: string, details: Record<string, unknown>) => db.auditLog.create({ data: {
    actorId: admin.id, actorName: admin.name, entity: 'LearningCohortRefundRequest', entityId, action: 'LEARNING_COHORT_REFUND_PAID', details: JSON.stringify(details),
  } })
  const exact = { cohortId: source, programId: pid, previousStatus: 'APPROVED', nextStatus: 'PAID', dueCents: 100, paidCents: 100, currency: 'USD' }
  await note(prior.id, { ...exact, payoutReference: '  ' + historicalReference + '  ', reason: 'Unrelated text: ' + unrelated })
  await note(prior.id, { ...exact, payoutReference: unrelated, cohortId: target })
  await note(tag + '-no-refund', { ...exact, payoutReference: unrelated })
  await note(discrepant.id, { ...exact, payoutReference: reconcile, currency: 'EUR' })
  const document = async (row: typeof prior, payoutReference: string) => edit(row.cohortId!, await rev(row.cohortId!), 'settleRefund', {
    refundId: row.id, decision: 'PAID', reason: 'Verify external payout', payoutReference, paidCents: 100, currency: 'USD',
  })
  const adminGet = await api.GET(new NextRequest('http://localhost/api/learning-cohorts?programId=' + pid))
  expect((await adminGet.json()).cohorts.flatMap((cohort: { refundRequests: unknown[] }) => cohort.refundRequests)).toContainEqual(expect.objectContaining({ id: prior.id, payoutReference: historicalReference }))
  mustBe(await document(next, historicalReference), 409)
  const conflict = await document(next, reconcile)
  mustBe(conflict, 409)
  expect(conflict.body.error).toContain('راجع السجل المالي')
  expect((await db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id: next.id } })).status).toBe('APPROVED')
  expect(await db.auditLog.count({ where: { entityId: next.id, action: 'LEARNING_COHORT_REFUND_PAID' } })).toBe(0)
  mustBe(await document(prior, historicalReference), 200)
  expect((await db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id: prior.id } })).payoutReference).toBeNull()
  expect(await db.auditLog.count({ where: { entityId: prior.id, action: 'LEARNING_COHORT_REFUND_PAID' } })).toBe(2)
  mustBe(await document(next, unrelated), 200)
})

const documentFixturePayout = async (row: Awaited<ReturnType<typeof payoutReferenceFixture>>, payoutReference: string) => {
  const details = { refundId: row.id, decision: 'PAID', reason: 'Verify recorded payout', payoutReference, paidCents: 100, currency: 'USD' }
  if (row.cohortId) return edit(row.cohortId, await rev(row.cohortId), 'settleRefund', details)
  const res = await preCohortRefundsApi.POST(new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
    method: 'POST', body: JSON.stringify({ programId: pid, action: 'settleRefund', ...details }),
  }))
  return { status: res.status, body: await res.json() }
}

;(url ? test : test.skip)('pre-cohort payout records reserve the same normalized reference as cohort payouts', async () => {
  actor = admin
  const pre = await payoutReferenceFixture('pre-once', null)
  const otherPre = await payoutReferenceFixture('pre-other', null)
  const cohort = await payoutReferenceFixture('pre-cross', target)
  const reference = tag + '-pre-shared-reference'
  const otherReference = reference + '-new'
  const read = (id: string) => db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id }, include: { claims: true } })
  mustBe(await documentFixturePayout(pre, '  ' + reference + ' '), 200)
  mustBe(await documentFixturePayout(otherPre, reference), 409)
  mustBe(await documentFixturePayout(cohort, reference), 409)
  expect(await read(pre.id)).toMatchObject({ status: 'PAID', payoutReference: reference })
  expect(await read(otherPre.id)).toMatchObject({ status: 'APPROVED', payoutReference: null, claims: [{ amountCents: 100 }] })
  expect(await db.auditLog.count({ where: { entityId: otherPre.id, action: 'LEARNING_COHORT_REFUND_PAID' } })).toBe(0)
  mustBe(await documentFixturePayout(cohort, otherReference), 200)
  mustBe(await documentFixturePayout(otherPre, otherReference), 409)
  mustBe(await documentFixturePayout(otherPre, otherReference + '-distinct'), 200)
  const adminGet = await preCohortRefundsApi.GET(new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds?programId=' + pid))
  expect(adminGet.status).toBe(200)
  expect((await adminGet.json()).refundRequests).toContainEqual(expect.objectContaining({ id: pre.id, payoutReference: reference }))
})

;(url ? test : test.skip)('pre-cohort and cohort writers cannot concurrently document the same reference', async () => {
  actor = admin
  const entries = [await payoutReferenceFixture('pre-race', null), await payoutReferenceFixture('pre-race-cohort', source)]
  const reference = tag + '-pre-concurrent-reference'
  const results = await Promise.all(entries.map(row => documentFixturePayout(row, reference)))
  expect(results.map(r => r.status).sort()).toEqual([200, 409])
  const winner = entries[results.findIndex(r => r.status === 200)]
  const loser = entries[results.findIndex(r => r.status === 409)]
  expect(await db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id: winner.id } })).toMatchObject({ status: 'PAID', payoutReference: reference })
  expect(await db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id: loser.id }, include: { claims: true } })).toMatchObject({ status: 'APPROVED', payoutReference: null, claims: [{ amountCents: 100 }] })
  expect(await db.auditLog.count({ where: { entityId: { in: entries.map(row => row.id) }, action: 'LEARNING_COHORT_REFUND_PAID' } })).toBe(1)
})

;(url ? test : test.skip)('pre-cohort settlement respects historical audit-only payout references', async () => {
  actor = admin
  const historic = await payoutReferenceFixture('pre-legacy', null, 'PAID')
  const discrepant = await payoutReferenceFixture('pre-legacy-mismatch', source, 'PAID')
  const next = await payoutReferenceFixture('pre-legacy-next', null)
  const reference = tag + '-pre-legacy-reference'
  const disputed = tag + '-pre-legacy-disputed'
  const record = async (row: typeof historic, payoutReference: string, currency: string) => db.auditLog.create({ data: {
    actorId: admin.id, actorName: admin.name, entity: 'LearningCohortRefundRequest', entityId: row.id, action: 'LEARNING_COHORT_REFUND_PAID',
    details: JSON.stringify({ cohortId: row.cohortId, programId: pid, previousStatus: 'APPROVED', nextStatus: 'PAID', dueCents: 100, paidCents: 100, currency, payoutReference }),
  } })
  await record(historic, ' ' + reference + ' ', 'USD')
  await record(discrepant, disputed, 'EUR')
  mustBe(await documentFixturePayout(next, reference), 409)
  const conflict = await documentFixturePayout(next, disputed)
  mustBe(conflict, 409)
  expect(conflict.body.error).toContain('راجع السجل المالي')
  expect(await db.auditLog.count({ where: { entityId: next.id, action: 'LEARNING_COHORT_REFUND_PAID' } })).toBe(0)
  expect((await db.learningCohortRefundRequest.findUniqueOrThrow({ where: { id: historic.id } })).payoutReference).toBeNull()
  mustBe(await documentFixturePayout(next, reference + '-valid-new'), 200)
})

;(url ? test : test.skip)('removal only unlinks the member and returns no refund (FIN-03)', async () => {
  actor = admin
  const res = await edit(source, await rev(source), 'remove', { enrollmentId: enrollmentId(paid2) })
  mustBe(res, 200)
  // FIN-03: removal is operational only — no refund is calculated or returned.
  expect(res.body.refund).toBeUndefined()
  expect(res.body.cohort).toBeDefined()
  expect(await memberOf(source, enrollmentId(paid2))).toBeNull()
  const audit = await db.auditLog.findFirst({
    where: { action: 'LEARNING_COHORT_UPDATED', entityId: source },
    orderBy: { createdAt: 'desc' },
  })
  expect(JSON.parse(String(audit!.details)).refund).toBeUndefined()

  // Removal still succeeds for an unverified member — and still returns no refund.
  const unverifiedRes = await edit(source, await rev(source), 'remove', { enrollmentId: enrollmentId(unverified) })
  mustBe(unverifiedRes, 200)
  expect(unverifiedRes.body.refund).toBeUndefined()
  expect(await memberOf(source, enrollmentId(unverified))).toBeNull()

  // Removal of a member with no paid tuition also returns no refund.
  const fillerRes = await edit(fullTarget, await rev(fullTarget), 'remove', { enrollmentId: enrollmentId(filler) })
  mustBe(fillerRes, 200)
  expect(fillerRes.body.refund).toBeUndefined()
  expect(await memberOf(fullTarget, enrollmentId(filler))).toBeNull()
})

;(url ? test : test.skip)('refuses new refunds for active study by either target in a cohort that has not launched', async () => {
  actor = admin
  expect((await db.learningCohort.findUniqueOrThrow({ where: { id: source } })).activatedAt).toBeNull()
  expect((await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId(waiting) } })).status).toBe('ACTIVE')
  for (const refundTarget of [
    { cohortId: target, enrollmentId: enrollmentId(paid), userId: paid.id },
    { cohortId: source, enrollmentId: enrollmentId(paid2), userId: paid2.id },
    { cohortId: source, admissionId: admissionId(waiting), userId: waiting.id },
  ]) {
    const { cohortId, userId, ...params } = refundTarget
    const rejected = await edit(cohortId, await rev(cohortId), 'refund', { ...params, reason: 'Program already started' })
    mustBe(rejected, 409)
    expect(JSON.stringify(rejected.body)).toContain('لا يوجد استرداد بعد تفعيل التسجيل')
    expect(await db.learningCohortRefundRequest.count({ where: { userId, programId: pid } })).toBe(0)
  }
  const res = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${pid}`))
  expect(res.status).toBe(200)
  const result = (await res.json()).cohorts
  expect(result.find((c: { id: string }) => c.id === target).members).toContainEqual(expect.objectContaining({ enrollmentId: enrollmentId(paid), canRequestRefund: false }))
  const sourceView = result.find((c: { id: string }) => c.id === source)
  expect(sourceView.releasedMembers).toContainEqual(expect.objectContaining({ enrollmentId: enrollmentId(paid2), canRequestRefund: false }))
  expect(sourceView.waiting).toContainEqual(expect.objectContaining({ admissionId: admissionId(waiting), canRequestRefund: false }))
  expect(sourceView.waiting).toContainEqual(expect.objectContaining({ admissionId: admissionId(waitingNoEnr), canRequestRefund: true }))
})

;(url ? test : test.skip)('refund supports waiting students without Enrollment, deduplicates across cohort transfer and concurrent races, and blocks started cohorts (FIN-03)', async () => {
  actor = admin
  const before = Date.now()

  // The transfer/removal fixtures above exercised active members. Here the
  // legacy enrollment-shaped fixtures represent registrations awaiting payment,
  // with no study access. The separate test keeps active status and expects 409.
  await db.enrollment.updateMany({ where: { id: { in: [paid, paid2, unverified, filler, waiting, concurrent].map(enrollmentId) } }, data: { status: 'PENDING_PAYMENT' } })

  // 1) Happy path for operationally released, not-yet-activated registration (paid2).
  const res = await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(paid2), reason: 'Student left before the cohort started',
  })
  mustBe(res, 200)
  expect(res.body.refund.dueCents).toBe(50000)
  expect(res.body.refund.currency).toBe('USD')
  expect(res.body.refund.enrollmentId).toBe(enrollmentId(paid2))
  const dueBy = new Date(res.body.refund.dueBy).getTime()
  expect(dueBy - before).toBeGreaterThanOrEqual(30 * 86400_000 - 60_000)
  expect(dueBy - before).toBeLessThanOrEqual(30 * 86400_000 + 60_000)
  expect(await memberOf(source, enrollmentId(paid2))).toBeNull()
  const audit = await db.auditLog.findFirst({ where: { action: 'LEARNING_COHORT_REFUND_REQUESTED', entityId: source } })
  expect(audit).not.toBeNull()
  expect(JSON.parse(String(audit!.details))).toMatchObject({ dueCents: 50000, enrollmentId: enrollmentId(paid2) })

  // Duplicate refund on same cohort rejected.
  expect((await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(paid2), reason: 'Duplicate refund request',
  })).status).toBe(409)

  // 2) Waiting student WITHOUT any Enrollment row succeeds via admissionId.
  expect(await db.enrollment.findFirst({ where: { userId: waitingNoEnr.id, programId: pid } })).toBeNull()
  const waitingNoEnrRes = await edit(source, await rev(source), 'refund', {
    admissionId: admissionId(waitingNoEnr), reason: 'Waiting student without enrollment requests refund',
  })
  mustBe(waitingNoEnrRes, 200)
  expect(waitingNoEnrRes.body.refund.dueCents).toBe(50000)
  expect(waitingNoEnrRes.body.refund.currency).toBe('USD')
  expect(waitingNoEnrRes.body.refund.admissionId).toBe(admissionId(waitingNoEnr))
  expect(waitingNoEnrRes.body.refund.enrollmentId).toBeUndefined()
  // Waiting registration remains untouched and no Enrollment is created.
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId: admissionId(waitingNoEnr) } })).not.toBeNull()
  expect(await db.enrollment.findFirst({ where: { userId: waitingNoEnr.id, programId: pid } })).toBeNull()
  // Second refund via admissionId is rejected by DB payment claim uniqueness.
  expect((await edit(source, await rev(source), 'refund', {
    admissionId: admissionId(waitingNoEnr), reason: 'Duplicate waiting refund',
  })).status).toBe(409)
  // XOR check: supplying neither or both enrollmentId and admissionId returns 400.
  expect((await edit(source, await rev(source), 'refund', { reason: 'Missing target' })).status).toBe(400)
  expect((await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(waiting), admissionId: admissionId(waiting), reason: 'Both targets',
  })).status).toBe(400)

  // 3) Cross-cohort transfer double-refund prevention:
  // `paid` was transferred from `source` to `target` with one underlying Payment.
  const targetRefund = await edit(target, await rev(target), 'refund', {
    enrollmentId: enrollmentId(paid), reason: 'Refund after transfer on target cohort',
  })
  mustBe(targetRefund, 200)
  expect(targetRefund.body.refund.dueCents).toBe(50000)
  // Attempting a second refund on `source` (where `paid` still has a released membership)
  // MUST fail with 409 because the same Payment.id is already claimed!
  const crossCohortDup = await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(paid), reason: 'Attempt double refund on original cohort after transfer',
  })
  expect(crossCohortDup.status).toBe(409)

  // 4) Concurrent refund race on the exact same payment origin:
  // Exactly one request succeeds (200) and one is rejected (409), leaving 1 DB record.
  const concurrentRev = await rev(source)
  const [raceA, raceB] = await Promise.all([
    edit(source, concurrentRev, 'refund', { enrollmentId: enrollmentId(concurrent), reason: 'Concurrent A' }),
    edit(source, concurrentRev, 'refund', { enrollmentId: enrollmentId(concurrent), reason: 'Concurrent B' }),
  ])
  expect([raceA.status, raceB.status].sort((a, b) => a - b)).toEqual([200, 409])
  expect(await db.learningCohortRefundRequest.count({ where: { userId: concurrent.id } })).toBe(1)

  // 5) Started cohort blocks refund with 409 (and supervisor gets 403).
  expect((await edit(startedTarget, await rev(startedTarget), 'refund', {
    enrollmentId: enrollmentId(startedMember), reason: 'Refund after cohort started',
  })).status).toBe(409)
  expect(await db.learningCohortRefundRequest.count({ where: { userId: startedMember.id } })).toBe(0)
  actor = supervisor
  expect((await edit(startedTarget, await rev(startedTarget), 'refund', {
    enrollmentId: enrollmentId(startedMember), reason: 'Supervisor refund on started cohort',
  })).status).toBe(403)
  actor = admin

  // 6) Unverified payment fails explicitly with 409 and no dueCents.
  const unverifiedRes = await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(unverified), reason: 'Refund the unverified student',
  })
  expect(unverifiedRes.status).toBe(409)
  expect(unverifiedRes.body.refund).toBeUndefined()
  expect(JSON.stringify(unverifiedRes.body)).not.toContain('dueCents')

  // 7) No paid tuition at all refunds a confirmed zero, and blocks a second zero request.
  const fillerRes = await edit(fullTarget, await rev(fullTarget), 'refund', {
    enrollmentId: enrollmentId(filler), reason: 'Refund the member with no payments',
  })
  mustBe(fillerRes, 200)
  expect(fillerRes.body.refund.dueCents).toBe(0)
  expect(fillerRes.body.refund.currency).toBe('USD')
  expect(fillerRes.body.refund.dueBy).toBeUndefined()
  expect((await edit(fullTarget, await rev(fullTarget), 'refund', {
    enrollmentId: enrollmentId(filler), reason: 'Duplicate zero refund',
  })).status).toBe(409)

  // 8) Waiting member with Enrollment also works cleanly via enrollmentId.
  const waitingRes = await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(waiting), reason: 'Refund the waiting student',
  })
  mustBe(waitingRes, 200)
  expect(waitingRes.body.refund.dueCents).toBe(50000)
  expect(waitingRes.body.refund.currency).toBe('USD')
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId: admissionId(waiting) } })).not.toBeNull()

  // 9) Supervisor cannot request a refund and GET hides refundRequests/releasedMembers from Supervisor.
  actor = supervisor
  expect((await edit(target, await rev(target), 'refund', {
    enrollmentId: enrollmentId(paid), reason: 'Supervisor refund',
  })).status).toBe(403)
  const supGet = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${pid}`))
  expect(supGet.status).toBe(200)
  const supBody = await supGet.json() as { cohorts: Array<{ refundRequests?: unknown; releasedMembers?: unknown }> }
  for (const c of supBody.cohorts) {
    expect(c.refundRequests).toBeUndefined()
    expect(c.releasedMembers).toBeUndefined()
  }
  actor = admin
  const admGet = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${pid}`))
  expect(admGet.status).toBe(200)
  const admBody = await admGet.json() as { cohorts: Array<{ id: string; refundRequests?: unknown[]; releasedMembers?: unknown[] }> }
  const admSource = admBody.cohorts.find(c => c.id === source)
  expect(admSource?.refundRequests?.length).toBeGreaterThanOrEqual(4)
  expect(admSource?.releasedMembers?.length).toBeGreaterThanOrEqual(1)

  // 10) An enrollment never associated with this cohort cannot be refunded.
  expect((await edit(target, await rev(target), 'refund', {
    enrollmentId: enrollmentId(unpaid), reason: 'Refund a stranger',
  })).status).toBe(404)
})

;(url ? test : test.skip)('waiting students can transfer/defer without Enrollment and remain refundable after removeWaiting or cohort cancel (dot audit 6767b08)', async () => {
  actor = admin
  const wTag = tag + '-wflow'
  const wPid = wTag + '-prog'
  const wMove = { id: wTag + '-move', role: 'STUDENT', name: 'WMove', email: wTag + '-move@example.test' }
  const wPeer = { id: wTag + '-peer', role: 'STUDENT', name: 'WPeer', email: wTag + '-peer@example.test' }
  const wFullStu = { id: wTag + '-full', role: 'STUDENT', name: 'WFull', email: wTag + '-full@example.test' }
  const wRem = { id: wTag + '-rem', role: 'STUDENT', name: 'WRem', email: wTag + '-rem@example.test' }
  const wCanc = { id: wTag + '-canc', role: 'STUDENT', name: 'WCanc', email: wTag + '-canc@example.test' }
  const wUsers = [wMove, wPeer, wFullStu, wRem, wCanc]
  const wIds = wUsers.map(u => u.id)
  const wSrc = wTag + '-src'
  const wDst = wTag + '-dst'
  const wFull = wTag + '-fullc'
  const wCancelC = wTag + '-cancelc'
  const wCohorts = [wSrc, wDst, wFull, wCancelC]

  await db.user.createMany({ data: wUsers.map(u => ({ ...u, password: 'test-only', status: 'ACTIVE' })) })
  await db.program.create({ data: { id: wPid, slug: wPid, titleAr: 'QA Deferred', description: 'QA', category: 'DIPLOMA', active: true, price: 500, maxStudyDays: 365 } })
  await db.programLearningPlan.create({ data: { programId: wPid, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: new Date(), teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MANUAL', deferredEnrollmentEnabled: true } })
  await db.learningCohort.createMany({ data: [
    { id: wSrc, programId: wPid, title: 'wSrc', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 10 },
    { id: wDst, programId: wPid, title: 'wDst', status: 'COLLECTING', planRevision: 1, startPolicy: 'MINIMUM', minimumStudents: 2, maximumStudents: 2 },
    { id: wFull, programId: wPid, title: 'wFull', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 1 },
    { id: wCancelC, programId: wPid, title: 'wCancel', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 10 },
  ] })
  await db.admissionApplication.createMany({
    data: wUsers.map(u => ({
      id: u.id + '-app', reference: u.id + '-app', fullName: u.name, email: u.email,
      phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: wPid, programId: wPid,
      userId: u.id, status: 'AWAITING_TUITION', approvedAt: new Date(),
    })),
  })
  await db.payment.createMany({
    data: wUsers.flatMap(u => ([
      { userId: u.id, admissionId: u.id + '-app', purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: wTag + '-fee-' + u.id, payerEmail: u.email },
      { userId: u.id, admissionId: u.id + '-app', purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: wTag + '-tui-' + u.id, receiptNo: wTag + '-rec-' + u.id, paidAt, payerEmail: u.email },
    ])),
  })
  // Note: NONE of these 5 waiting students has an Enrollment row.
  await db.learningWaitingRegistration.createMany({ data: [
    { admissionId: wMove.id + '-app', userId: wMove.id, programId: wPid, cohortId: wSrc },
    { admissionId: wRem.id + '-app', userId: wRem.id, programId: wPid, cohortId: wSrc },
    { admissionId: wPeer.id + '-app', userId: wPeer.id, programId: wPid, cohortId: wDst },
    { admissionId: wFullStu.id + '-app', userId: wFullStu.id, programId: wPid, cohortId: wFull },
    { admissionId: wCanc.id + '-app', userId: wCanc.id, programId: wPid, cohortId: wCancelC },
  ] })

  try {
    // 1) Capacity check blocks transferring wMove into wFull (1/1 waiting seat taken).
    expect((await edit(wSrc, await rev(wSrc), 'transfer', {
      targetCohortId: wFull, admissionId: wMove.id + '-app', reason: 'Move to full waiting cohort',
    })).status).toBe(409)

    expect(await minimumStaff('wDst')).toEqual([])

    // 2) Transfer wMove into wDst (which ALREADY holds wPeer waiting — 1/2 seats taken!).
    const xferRes = await edit(wSrc, await rev(wSrc), 'transfer', {
      targetCohortId: wDst, admissionId: wMove.id + '-app', reason: 'Waiting student transfer',
    })
    mustBe(xferRes, 200)
    expect(xferRes.body.transfer).toMatchObject({ targetCohortId: wDst, feeCents: 3000, feeCurrency: 'USD', admissionId: wMove.id + '-app' })
    const xferPay = await db.payment.findUniqueOrThrow({ where: { id: xferRes.body.transfer.feePaymentId } })
    expect(xferPay.purpose).toBe('COHORT_TRANSFER_FEE')
    expect(xferPay.status).toBe('UNPAID')
    expect(xferPay.enrollmentId).toBeNull()
    expect(xferPay.admissionId).toBeNull()
    expect(xferPay.payerEmail).toBe(wMove.email.toLowerCase())
    expect((await db.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: wMove.id + '-app' } })).cohortId).toBe(wDst)
    expect(await db.enrollment.count({ where: { userId: wMove.id } })).toBe(0)

    expect(await minimumStaff('wDst')).toEqual(staffIds)
    expect(await minimumStaff('wSrc')).toEqual([])

    // A move within one program is not a qualifying program change. The first waiting deferral is still free.
    const deferRes = await edit(wDst, await rev(wDst), 'defer', {
      admissionId: wMove.id + '-app', reason: 'Waiting student defer',
    })
    mustBe(deferRes, 200)
    expect(deferRes.body.deferral).toMatchObject({ feeCents: 0, feeCurrency: 'USD', feePaymentId: null, feeInvoiceNo: null, admissionId: wMove.id + '-app' })
    expect(await db.payment.count({ where: { userId: wMove.id, purpose: 'COHORT_DEFERRAL_FEE' } })).toBe(0)
    expect((await db.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: wMove.id + '-app' } })).cohortId).toBeNull()
    expect(await db.enrollment.count({ where: { userId: wMove.id } })).toBe(0)

    // Refund wMove on wDst AFTER deferral succeeds via historical waiting link, and cross-cohort refund on wSrc fails 409!
    const wMoveRef = await edit(wDst, await rev(wDst), 'refund', {
      admissionId: wMove.id + '-app', reason: 'Refund after waiting transfer + defer',
    })
    mustBe(wMoveRef, 200)
    expect(wMoveRef.body.refund.dueCents).toBe(50000)
    // Paid receipts remain intact, but a pending refund cannot fund another seat.
    const rebook = await edit(wSrc, await rev(wSrc), 'addWaiting', { admissionId: wMove.id + '-app' })
    expect(rebook.status).toBe(409)
    expect((await db.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: wMove.id + '-app' } })).cohortId).toBeNull()
    const candidates = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${wPid}&candidates=1`))
    const candidateBody = await candidates.json() as { waitingCandidates: Array<{ admissionId: string }> }
    expect(candidateBody.waitingCandidates.some(row => row.admissionId === wMove.id + '-app')).toBe(false)
    expect((await edit(wSrc, await rev(wSrc), 'refund', {
      admissionId: wMove.id + '-app', reason: 'Cross-cohort duplicate waiting refund',
    })).status).toBe(409)

    // 4) Refund AFTER removeWaiting succeeds via LearningCohortWaitingHistory, and duplicate fails 409!
    const remRes = await edit(wSrc, await rev(wSrc), 'removeWaiting', { admissionId: wRem.id + '-app' })
    mustBe(remRes, 200)
    expect((await db.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: wRem.id + '-app' } })).cohortId).toBeNull()
    const remRef = await edit(wSrc, await rev(wSrc), 'refund', {
      admissionId: wRem.id + '-app', reason: 'Refund after removeWaiting',
    })
    mustBe(remRef, 200)
    expect(remRef.body.refund.dueCents).toBe(50000)
    expect((await edit(wSrc, await rev(wSrc), 'refund', {
      admissionId: wRem.id + '-app', reason: 'Duplicate after removeWaiting',
    })).status).toBe(409)

    // 5) Refund AFTER cohort cancel (CANCELLED, pre-launch) succeeds via LearningCohortWaitingHistory, and duplicate fails 409!
    const cancRes = await edit(wCancelC, await rev(wCancelC), 'cancel', { reason: 'Cancel cohort before start' })
    mustBe(cancRes, 200)
    expect((await db.learningWaitingRegistration.findUniqueOrThrow({ where: { admissionId: wCanc.id + '-app' } })).cohortId).toBeNull()
    const cancRef = await edit(wCancelC, await rev(wCancelC), 'refund', {
      admissionId: wCanc.id + '-app', reason: 'Refund after cohort cancellation',
    })
    mustBe(cancRef, 200)
    expect(cancRef.body.refund.dueCents).toBe(50000)
    expect((await edit(wCancelC, await rev(wCancelC), 'refund', {
      admissionId: wCanc.id + '-app', reason: 'Duplicate after cancel',
    })).status).toBe(409)

    // 6) Admin GET exposes releasedWaiting; Supervisor GET hides releasedWaiting & refundRequests.
    const admWGet = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${wPid}`))
    const admWBody = await admWGet.json() as { cohorts: Array<{ id: string; releasedWaiting?: unknown[] }> }
    expect(admWBody.cohorts.find(c => c.id === wCancelC)?.releasedWaiting?.length).toBe(1)
    // More than one page of history must remain accessible to admin only.
    await db.learningCohortRefundRequest.createMany({ data: Array.from({length: 51}, (_, i) => ({
      cohortId: wCancelC, programId: wPid, userId: wCanc.id, admissionId: wCanc.id + '-app',
      dueCents: 0, currency: 'USD', status: 'REJECTED', reason: 'Synthetic pagination row ' + i, requestedById: admin.id,
    })) })
    const historyUrl = `http://localhost/api/learning-cohorts?programId=${wPid}&historyCohortId=${wCancelC}`
    const page1 = await api.GET(new NextRequest(historyUrl))
    const page2 = await api.GET(new NextRequest(historyUrl + '&refundPage=2'))
    type HistoryResult = { cohorts: Array<{ refundRequests: Array<{id:string}>; refundHistory: {page:number;pageSize:number;total:number} }> }
    const first = ((await page1.json()) as HistoryResult).cohorts[0]
    const second = ((await page2.json()) as HistoryResult).cohorts[0]
    expect(first.refundHistory).toEqual({page:1,pageSize:50,total:52})
    expect(second.refundHistory).toEqual({page:2,pageSize:50,total:52})
    expect(first.refundRequests.length).toBe(50)
    expect(second.refundRequests.length).toBe(2)
    expect(new Set([...first.refundRequests,...second.refundRequests].map(row=>row.id)).size).toBe(52)
    actor = supervisor
    expect((await api.GET(new NextRequest(historyUrl))).status).toBe(403)
    const supWGet = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${wPid}`))
    const supWBody = await supWGet.json() as { cohorts: Array<{ releasedWaiting?: unknown; refundRequests?: unknown }> }
    for (const c of supWBody.cohorts) {
      expect(c.releasedWaiting).toBeUndefined()
      expect(c.refundRequests).toBeUndefined()
    }
    actor = admin
  } finally {
    await db.learningCohortRefundRequest.deleteMany({ where: { cohortId: { in: wCohorts } } })
    await db.learningCohortWaitingHistory.deleteMany({ where: { cohortId: { in: wCohorts } } })
    await db.learningWaitingRegistration.deleteMany({ where: { programId: wPid } })
    await db.payment.deleteMany({ where: { userId: { in: wIds } } })
    await db.admissionApplication.deleteMany({ where: { programId: wPid } })
    await db.learningCohort.deleteMany({ where: { id: { in: wCohorts } } })
    await db.programLearningPlan.deleteMany({ where: { programId: wPid } })
    await db.program.deleteMany({ where: { id: wPid } })
    await db.auditLog.deleteMany({ where: { entityId: { in: wCohorts } } })
    await db.notification.deleteMany({ where: { userId: { in: [...wIds, admin.id, supervisor.id] } } })
    await db.user.deleteMany({ where: { id: { in: wIds } } })
  }
})


;(url ? test : test.skip)('uses the evidenced deferred admission instead of a newer application and rejects ambiguity', async () => {
  const { readCohortMemberFinance, verifiedPaidTuitionCents, CohortFinanceOriginError } = await import('../../src/lib/learning-cohort-finance-rules')
  const enrollment = await db.enrollment.findUniqueOrThrow({ where: { id: enrollmentId(startedMember) } })
  await db.learningCohort.update({ where: { id: startedTarget }, data: { activatedAt: enrollment.createdAt } })
  await db.learningWaitingRegistration.create({ data: {
    admissionId: admissionId(startedMember), userId: startedMember.id, programId: pid,
    cohortId: startedTarget, reservedAt: enrollment.createdAt, activatedAt: enrollment.createdAt,
  } })
  const laterId = admissionId(startedMember) + '-later'
  await db.admissionApplication.create({ data: {
    id: laterId, reference: laterId, fullName: startedMember.name, email: startedMember.id + '@example.test',
    phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid,
    userId: startedMember.id, status: 'AWAITING_TUITION', scholarshipFull: true, createdAt: new Date(enrollment.createdAt.getTime() + 1000),
  } })
  await db.payment.create({ data: {
    userId: startedMember.id, admissionId: laterId, purpose: 'TUITION', amount: 100, amountCents: 10000,
    status: 'PAID', description: 'different admission', invoiceNo: laterId + '-invoice', receiptNo: laterId + '-receipt', paidAt,
  } })
  const input = { userId: startedMember.id, programId: pid, enrollmentId: enrollment.id }
  const finance = await readCohortMemberFinance(db, input)
  expect(finance.admissionId).toBe(admissionId(startedMember))
  expect(verifiedPaidTuitionCents(finance.payments)).toMatchObject({ ok: true, cents: 50000 })
  expect(await tuitionInstallments.computeTuitionCoverage(startedMember.id, pid)).toEqual({ due: 500, covered: 500, ratio: 1 })
  // A later full scholarship cannot cover the original student's unpaid balance.
  const originalPayment = await db.payment.findFirstOrThrow({ where: { admissionId: admissionId(startedMember), purpose: 'TUITION' } })
  await db.payment.update({ where: { id: originalPayment.id }, data: { amount: 100, amountCents: 10000, originalAmount: 500, originalAmountCents: 50000 } })
  try {
    expect(await tuitionInstallments.computeTuitionCoverage(startedMember.id, pid)).toEqual({ due: 500, covered: 100, ratio: 0.2 })
    expect(await tuitionInstallments.enforceSemesterTuitionGate(startedMember.id, pid, 1)).toMatchObject({ ok: false, code: 'TUITION_HALF_REQUIRED' })
  } finally {
    await db.payment.update({ where: { id: originalPayment.id }, data: { amount: originalPayment.amount, amountCents: originalPayment.amountCents, originalAmount: originalPayment.originalAmount, originalAmountCents: originalPayment.originalAmountCents } })
  }
  // Remove only the synthetic proof, not either payment. The ambiguous origin must fail closed.
  await db.learningWaitingRegistration.update({ where: { admissionId: admissionId(startedMember) }, data: { activatedAt: null } })
  await expect(readCohortMemberFinance(db, input)).rejects.toBeInstanceOf(CohortFinanceOriginError)
  expect(await tuitionInstallments.enforceSemesterTuitionGate(startedMember.id, pid, 2)).toMatchObject({ ok: false, code: 'TUITION_ORIGIN_UNVERIFIED' })
})

;(url ? test : test.skip)('settles refunds (approve/reject/paid), blocks transfer/defer/add while pending, blocks reuse of refunded receipts, and unblocks after fresh payment', async () => {
  const sTag = 'settle-' + crypto.randomUUID()
  const sPid = sTag + '-program'
  const sWaitA = sTag + '-wa'
  const sWaitB = sTag + '-wb'
  const sMemA = sTag + '-ma'
  const sMemB = sTag + '-mb'
  const sCohorts = [sWaitA, sWaitB, sMemA, sMemB]
  const sWait = { id: sTag + '-w', email: sTag + '-w@example.test', name: 'SettleWait' }
  const sEnr = { id: sTag + '-e', email: sTag + '-e@example.test', name: 'SettleEnr' }
  const sUsers = [sWait, sEnr]
  const sUserIds = sUsers.map(u => u.id)
  const wAdmId = sWait.id + '-app'
  const eAdmId = sEnr.id + '-app'
  const eEnrId = sEnr.id + '-enr'

  await db.user.createMany({ data: sUsers.map(u => ({ id: u.id, email: u.email, password: 'x', name: u.name, role: 'STUDENT', status: 'ACTIVE' })) })
  await db.program.create({ data: { id: sPid, titleAr: sPid, titleEn: sPid, slug: sPid, description: 'QA', category: 'DIPLOMA', price: 500, maxStudyDays: 365, active: true, academicApproved: true, academicReadinessStatus: 'APPROVED' } })
  await db.programLearningPlan.create({ data: {
    programId: sPid, teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 3,
    status: 'APPROVED', supervisorId: supervisor.id, deferredEnrollmentEnabled: true,
    approvedAt: paidAt, revision: 1,
  } })
  await db.learningCohort.createMany({ data: sCohorts.map(id => ({
    id, programId: sPid, title: id, status: 'COLLECTING', startPolicy: 'MINIMUM',
    minimumStudents: 1, maximumStudents: 3, planRevision: 1, revision: 1,
  })) })
  await db.admissionApplication.createMany({ data: [
    { id: wAdmId, reference: wAdmId, fullName: sWait.name, email: sWait.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: sPid, programId: sPid, userId: sWait.id, status: 'AWAITING_TUITION', approvedAt: paidAt },
    { id: eAdmId, reference: eAdmId, fullName: sEnr.name, email: sEnr.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: sPid, programId: sPid, userId: sEnr.id, status: 'APPROVED', approvedAt: paidAt },
  ] })
  await db.enrollment.create({ data: { id: eEnrId, userId: sEnr.id, programId: sPid, status: 'ACTIVE' } })
  await db.learningCohortMember.create({ data: { cohortId: sMemA, enrollmentId: eEnrId } })
  await db.learningWaitingRegistration.create({ data: { admissionId: wAdmId, userId: sWait.id, programId: sPid, cohortId: sWaitA } })
  const pWait1Id = sTag + '-pw1'
  const pEnr1Id = sTag + '-pe1'
  await db.payment.createMany({ data: [
    { userId: sWait.id, admissionId: wAdmId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: sTag + '-wf', payerEmail: sWait.email },
    { id: pWait1Id, userId: sWait.id, admissionId: wAdmId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: sTag + '-wt1', receiptNo: sTag + '-wr1', paidAt, payerEmail: sWait.email },
    { userId: sEnr.id, admissionId: eAdmId, enrollmentId: eEnrId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: sTag + '-ef', payerEmail: sEnr.email },
    { id: pEnr1Id, userId: sEnr.id, admissionId: eAdmId, enrollmentId: eEnrId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: sTag + '-et1', receiptNo: sTag + '-er1', paidAt, payerEmail: sEnr.email },
  ] })

  const readFinanceSummary = async (cohortId: string, admissionIdParam: string) => {
    const res = await financeApi.GET(new NextRequest(`http://localhost/api/learning-cohorts/finance?cohortId=${cohortId}&admissionId=${admissionIdParam}`))
    return { status: res.status, body: await res.json() as { summary?: { eligibility: string; tuition: string } } }
  }

  try {
    // 1) Waiting student requests refund -> transfer, defer, and finance eligibility are blocked while REQUESTED.
    const wRef1 = await edit(sWaitA, await rev(sWaitA), 'refund', { admissionId: wAdmId, reason: 'Initial refund request' })
    mustBe(wRef1, 200)
    const ref1Id = wRef1.body.refund.id as string
    expect((await edit(sWaitA, await rev(sWaitA), 'transfer', { targetCohortId: sWaitB, admissionId: wAdmId, reason: 'Blocked while requested' })).status).toBe(409)
    expect((await edit(sWaitA, await rev(sWaitA), 'defer', { admissionId: wAdmId, reason: 'Blocked while requested' })).status).toBe(409)
    expect((await readFinanceSummary(sWaitA, wAdmId)).body.summary?.eligibility).toBe('NOT_ELIGIBLE')

    // Supervisor cannot settle refunds (403); invalid transitions & mismatched payout payloads fail.
    actor = supervisor
    expect((await edit(sWaitA, await rev(sWaitA), 'settleRefund', { refundId: ref1Id, decision: 'APPROVED', reason: 'Supervisor attempt' })).status).toBe(403)
    actor = admin
    expect((await edit(sWaitA, await rev(sWaitA), 'settleRefund', { refundId: ref1Id, decision: 'PAID', reason: 'Skip approve', payoutReference: 'REF-1', paidCents: 50000, currency: 'USD' })).status).toBe(409)
    expect((await edit(sWaitA, await rev(sWaitA), 'settleRefund', { refundId: ref1Id, decision: 'APPROVED', reason: 'Bad payout field', payoutReference: 'REF-1' })).status).toBe(400)

    // 2) REJECTED releases claims (keeping audit log), immediately unblocks transfer, and permits a new legitimate refund request.
    mustBe(await edit(sWaitA, await rev(sWaitA), 'settleRefund', { refundId: ref1Id, decision: 'REJECTED', reason: 'Student withdrew refund request' }), 200)
    expect(await db.learningCohortRefundPaymentClaim.count({ where: { refundRequestId: ref1Id } })).toBe(0)
    const rejAudit = await db.auditLog.findFirst({ where: { entityId: ref1Id, action: 'LEARNING_COHORT_REFUND_REJECTED' } })
    expect(rejAudit?.details).toContain(pWait1Id)
    expect((await readFinanceSummary(sWaitA, wAdmId)).body.summary?.eligibility).toBe('ELIGIBLE')
    mustBe(await edit(sWaitA, await rev(sWaitA), 'transfer', { targetCohortId: sWaitB, admissionId: wAdmId, reason: 'Transfer after rejection' }), 200)

    // 3) Re-request refund -> APPROVED (still blocked) -> PAID (validates payout reference/cents/currency).
    const wRef2 = await edit(sWaitB, await rev(sWaitB), 'refund', { admissionId: wAdmId, reason: 'Legitimate refund after earlier rejection' })
    mustBe(wRef2, 200)
    const ref2Id = wRef2.body.refund.id as string
    mustBe(await edit(sWaitB, await rev(sWaitB), 'settleRefund', { refundId: ref2Id, decision: 'APPROVED', reason: 'Approved for payout' }), 200)
    expect((await edit(sWaitB, await rev(sWaitB), 'defer', { admissionId: wAdmId, reason: 'Blocked while approved' })).status).toBe(409)
    expect((await edit(sWaitB, await rev(sWaitB), 'transfer', { targetCohortId: sWaitA, admissionId: wAdmId, reason: 'Blocked while approved' })).status).toBe(409)
    expect((await readFinanceSummary(sWaitB, wAdmId)).body.summary?.eligibility).toBe('NOT_ELIGIBLE')

    // Missing/mismatched payout proof rejected (400), then exact documented payout succeeds (200).
    expect((await edit(sWaitB, await rev(sWaitB), 'settleRefund', { refundId: ref2Id, decision: 'PAID', reason: 'Missing ref', paidCents: 50000, currency: 'USD' })).status).toBe(400)
    expect((await edit(sWaitB, await rev(sWaitB), 'settleRefund', { refundId: ref2Id, decision: 'PAID', reason: 'Wrong cents', payoutReference: 'WIRE-QA-1', paidCents: 10000, currency: 'USD' })).status).toBe(400)
    expect((await edit(sWaitB, await rev(sWaitB), 'settleRefund', { refundId: ref2Id, decision: 'PAID', reason: 'Wrong currency', payoutReference: 'WIRE-QA-1', paidCents: 50000, currency: 'EUR' })).status).toBe(400)
    mustBe(await edit(sWaitB, await rev(sWaitB), 'settleRefund', { refundId: ref2Id, decision: 'PAID', reason: 'Bank transfer verified', payoutReference: 'WIRE-QA-1', paidCents: 50000, currency: 'USD' }), 200)
    expect((await edit(sWaitB, await rev(sWaitB), 'settleRefund', { refundId: ref2Id, decision: 'REJECTED', reason: 'Already paid' })).status).toBe(409)

    // Historical Payment stays PAID, cannot be re-refunded, and cannot fund transfer/defer/addWaiting or finance summary!
    expect((await db.payment.findUniqueOrThrow({ where: { id: pWait1Id } })).status).toBe('PAID')
    expect((await edit(sWaitB, await rev(sWaitB), 'refund', { admissionId: wAdmId, reason: 'Re-refund spent receipt' })).status).toBe(409)
    expect((await edit(sWaitB, await rev(sWaitB), 'transfer', { targetCohortId: sWaitA, admissionId: wAdmId, reason: 'Reuse refunded receipt' })).status).toBe(409)
    expect((await edit(sWaitB, await rev(sWaitB), 'defer', { admissionId: wAdmId, reason: 'Reuse refunded receipt' })).status).toBe(409)
    const finAfterPaid = await readFinanceSummary(sWaitB, wAdmId)
    expect(finAfterPaid.body.summary?.eligibility).toBe('NOT_ELIGIBLE')
    expect(finAfterPaid.body.summary?.tuition).toBe('NO_RECORD')
    mustBe(await edit(sWaitB, await rev(sWaitB), 'removeWaiting', { admissionId: wAdmId }), 200)
    expect((await edit(sWaitB, await rev(sWaitB), 'addWaiting', { admissionId: wAdmId })).status).toBe(409)
    const candBlocked = await (await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${sPid}&candidates=1`))).json() as { waitingCandidates: Array<{ admissionId: string }> }
    expect(candBlocked.waitingCandidates.some(w => w.admissionId === wAdmId)).toBe(false)

    // Fresh paid tuition receipt restores waiting eligibility, finance summary, addWaiting, and defer.
    await db.payment.create({ data: { userId: sWait.id, admissionId: wAdmId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'fresh tuition', invoiceNo: sTag + '-wt2', receiptNo: sTag + '-wr2', paidAt, payerEmail: sWait.email } })
    mustBe(await edit(sWaitB, await rev(sWaitB), 'addWaiting', { admissionId: wAdmId }), 200)
    const finFresh = await readFinanceSummary(sWaitB, wAdmId)
    expect(finFresh.body.summary?.eligibility).toBe('ELIGIBLE')
    expect(finFresh.body.summary?.tuition).toBe('SETTLED')
    mustBe(await edit(sWaitB, await rev(sWaitB), 'defer', { admissionId: wAdmId, reason: 'Defer with fresh payment' }), 200)

    // 4) Enrolled member: pending blocks transfer/defer/add; PAID blocks add/candidates until fresh enrollment payment arrives.
    const eRefId = (await legacyRefund({ cohortId: sMemA, programId: sPid, userId: sEnr.id, enrollmentId: eEnrId, admissionId: eAdmId, paymentId: pEnr1Id })).id
    expect((await edit(sMemA, await rev(sMemA), 'transfer', { targetCohortId: sMemB, enrollmentId: eEnrId, reason: 'Blocked pending' })).status).toBe(409)
    expect((await edit(sMemA, await rev(sMemA), 'defer', { enrollmentId: eEnrId, reason: 'Blocked pending' })).status).toBe(409)
    mustBe(await edit(sMemA, await rev(sMemA), 'remove', { enrollmentId: eEnrId }), 200)
    expect((await edit(sMemA, await rev(sMemA), 'add', { enrollmentId: eEnrId })).status).toBe(409)
    mustBe(await edit(sMemA, await rev(sMemA), 'settleRefund', { refundId: eRefId, decision: 'APPROVED', reason: 'Approve enrolled refund' }), 200)
    mustBe(await edit(sMemA, await rev(sMemA), 'settleRefund', { refundId: eRefId, decision: 'PAID', reason: 'Payout completed', payoutReference: 'WIRE-QA-2', paidCents: 50000, currency: 'USD' }), 200)
    expect((await edit(sMemA, await rev(sMemA), 'add', { enrollmentId: eEnrId })).status).toBe(409)
    const enrCandBlocked = await (await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${sPid}&candidates=1`))).json() as { candidates: Array<{ enrollmentId: string }> }
    expect(enrCandBlocked.candidates.some(c => c.enrollmentId === eEnrId)).toBe(false)

    // Fresh tuition payment unlocks enrolled member re-addition and transfer.
    await db.payment.create({ data: { userId: sEnr.id, admissionId: eAdmId, enrollmentId: eEnrId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'fresh enrolled tuition', invoiceNo: sTag + '-et2', receiptNo: sTag + '-er2', paidAt, payerEmail: sEnr.email } })
    mustBe(await edit(sMemA, await rev(sMemA), 'add', { enrollmentId: eEnrId }), 200)
    mustBe(await edit(sMemA, await rev(sMemA), 'transfer', { targetCohortId: sMemB, enrollmentId: eEnrId, reason: 'Transfer with fresh payment' }), 200)
  } finally {
    await db.learningCohortRefundRequest.deleteMany({ where: { cohortId: { in: sCohorts } } })
    await db.learningCohortWaitingHistory.deleteMany({ where: { cohortId: { in: sCohorts } } })
    await db.learningWaitingRegistration.deleteMany({ where: { programId: sPid } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: sCohorts } } })
    await db.payment.deleteMany({ where: { userId: { in: sUserIds } } })
    await db.enrollment.deleteMany({ where: { programId: sPid } })
    await db.admissionApplication.deleteMany({ where: { programId: sPid } })
    await db.learningCohort.deleteMany({ where: { id: { in: sCohorts } } })
    await db.programLearningPlan.deleteMany({ where: { programId: sPid } })
    await db.program.deleteMany({ where: { id: sPid } })
    await db.auditLog.deleteMany({ where: { entityId: { in: sCohorts } } })
    await db.auditLog.deleteMany({ where: { entity: 'LearningCohortRefundRequest', actorId: admin.id, details: { contains: sPid } } })
    await db.notification.deleteMany({ where: { userId: { in: [...sUserIds, admin.id, supervisor.id] } } })
    await db.user.deleteMany({ where: { id: { in: sUserIds } } })
  }
})

;(url ? test : test.skip)('paginates released waiting history independently beyond 50 rows and restricts access to admin', async () => {
  const pTag = 'wpage-' + crypto.randomUUID()
  const pPid = pTag + '-program'
  const pCohort = pTag + '-cohort'
  const pUsers = Array.from({ length: 52 }, (_, i) => ({
    id: `${pTag}-u${i}`, email: `${pTag}-u${i}@example.test`, name: `WaitHist ${i}`,
  }))
  const pUserIds = pUsers.map(u => u.id)
  const exactAdmission=pUsers[0].id+'-app'
  const exactEnrollment=pTag+'-held-enrollment'
  const exactPayment=pTag+'-held-payment'
  const releasedAt=paidAt
  const enrolledAt=new Date(paidAt.getTime()-1000)
  const launchedAt=new Date(paidAt.getTime()+60000)
  actor=admin

  try {
    await db.user.createMany({ data: pUsers.map(u => ({ id: u.id, email: u.email, password: 'x', name: u.name, role: 'STUDENT', status: 'ACTIVE' })) })
    await db.program.create({ data: { id: pPid, titleAr: pPid, titleEn: pPid, slug: pPid, description: 'QA', category: 'DIPLOMA', price: 500, maxStudyDays: 365, active: true, academicApproved: true, academicReadinessStatus: 'APPROVED' } })
    await db.programLearningPlan.create({ data: {
      programId: pPid, teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 100,
      status: 'APPROVED', supervisorId: supervisor.id, deferredEnrollmentEnabled: true,
      approvedAt: paidAt, revision: 1,
    } })
    await db.learningCohort.create({ data: {
      id: pCohort, programId: pPid, title: pCohort, status: 'SCHEDULE_APPROVED', scheduledStartAt:launchedAt, activatedAt:launchedAt, startPolicy: 'MINIMUM',
      minimumStudents: 1, maximumStudents: 100, planRevision: 1, revision: 1,
    } })
    await db.admissionApplication.createMany({ data: pUsers.map(u => ({
      id: u.id + '-app', reference: u.id + '-app', fullName: u.name, email: u.email, phone: '000', country: 'TEST',
      education: 'HIGH_SCHOOL', program: pPid, programId: pPid, userId: u.id, status: 'AWAITING_TUITION', approvedAt: paidAt,
    })) })
    await db.learningWaitingRegistration.createMany({ data: pUsers.map(u => ({
      admissionId: u.id + '-app', userId: u.id, programId: pPid, cohortId: null, reservedAt:enrolledAt,
    })) })
    await db.learningCohortWaitingHistory.createMany({ data: pUsers.map((u, i) => ({
      cohortId: pCohort, admissionId: u.id + '-app', releasedAt: new Date(paidAt.getTime() + i * 1000),
    })) })

    // A separately proved pre-launch recovered enrollment belongs to the
    // oldest waiting-history row, outside page one. The other rows remain
    // different students, respecting unique user/program waiting registration.
    await db.admissionApplication.update({where:{id:exactAdmission},data:{studyModeChoice:'HUMAN_LECTURER'}})
    await db.learningWaitingRegistration.update({where:{admissionId:exactAdmission},data:{releasedAt}})
    await db.enrollment.create({data:{id:exactEnrollment,userId:pUsers[0].id,programId:pPid,admissionId:exactAdmission,status:'WAITING_HUMAN_COHORT',studyMode:'HUMAN_LECTURER',createdAt:enrolledAt}})
    await db.learningCohortMember.create({data:{cohortId:pCohort,enrollmentId:exactEnrollment,createdAt:enrolledAt,releasedAt}})
    await db.auditLog.create({data:{actorId:admin.id,actorName:'QA',entity:'AdmissionApplication',entityId:exactAdmission,action:'LEARNING_HUMAN_WAITING_RECOVERED',
      details:JSON.stringify({admissionId:exactAdmission,enrollmentId:exactEnrollment,programId:pPid,userId:pUsers[0].id,enrollmentCreatedAt:enrolledAt.toISOString(),
        admissionEnrollmentLink:'Enrollment.admissionId',waitingRegistrationCreated:true,previousEnrollmentStatus:'ACTIVE',previousAdmissionStatus:'SUPERVISOR_ASSIGNED',
        linkIdentity:{admissionId:exactAdmission,enrollmentId:exactEnrollment,userId:pUsers[0].id,programId:pPid},paymentsPreserved:[]})}})
    await db.payment.create({data:{id:exactPayment,userId:pUsers[0].id,admissionId:exactAdmission,purpose:'TUITION',amount:500,amountCents:50000,status:'PAID',
      description:'Synthetic tuition',invoiceNo:exactPayment,receiptNo:exactPayment+'-receipt',paidAt,payerEmail:pUsers[0].email}})

    // Requesting waitingPage > 1 without historyCohortId must fail with 400.
    expect((await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${pPid}&waitingPage=2`))).status).toBe(400)

    const baseUrl = `http://localhost/api/learning-cohorts?programId=${pPid}&historyCohortId=${pCohort}`
    const p1Res = await api.GET(new NextRequest(baseUrl + '&waitingPage=1'))
    const p2Res = await api.GET(new NextRequest(baseUrl + '&waitingPage=2'))
    expect(p1Res.status).toBe(200)
    expect(p2Res.status).toBe(200)
    type WaitingPageResp = { cohorts: Array<{ releasedMembers:Array<{enrollmentId:string;canRequestRefund:boolean}>; refundRequests:Array<{id:string;status:string}>; releasedWaiting: Array<{ admissionId: string }>; waitingHistoryPage: { page: number; pageSize: number; total: number } }> }
    const page1 = ((await p1Res.json()) as WaitingPageResp).cohorts[0]
    const page2 = ((await p2Res.json()) as WaitingPageResp).cohorts[0]
    expect(page1.waitingHistoryPage).toEqual({ page: 1, pageSize: 50, total: 52 })
    expect(page2.waitingHistoryPage).toEqual({ page: 2, pageSize: 50, total: 52 })
    expect(page1.releasedWaiting.length).toBe(50)
    expect(page2.releasedWaiting.length).toBe(2)
    expect(new Set([...page1.releasedWaiting, ...page2.releasedWaiting].map(r => r.admissionId)).size).toBe(52)
    expect(page1.releasedWaiting.some(r=>r.admissionId===exactAdmission)).toBe(false)
    expect(page2.releasedWaiting.some(r=>r.admissionId===exactAdmission)).toBe(true)
    expect(page1.releasedMembers.find(r=>r.enrollmentId===exactEnrollment)?.canRequestRefund).toBe(true)
    const created=await edit(pCohort,await rev(pCohort),'refund',{enrollmentId:exactEnrollment,reason:'Synthetic history page proof'})
    mustBe(created,200)
    expect(created.body.refund.dueCents).toBe(50000)
    const refundId=created.body.refund.id as string
    const reread=((await (await api.GET(new NextRequest(baseUrl+'&waitingPage=1'))).json()) as WaitingPageResp).cohorts[0]
    expect(reread.releasedMembers.find(r=>r.enrollmentId===exactEnrollment)?.canRequestRefund).toBe(false)
    expect(reread.refundRequests).toContainEqual(expect.objectContaining({id:refundId,status:'REQUESTED'}))
    expect((await edit(pCohort,await rev(pCohort),'refund',{enrollmentId:exactEnrollment,reason:'Duplicate request'})).status).toBe(409)
    expect(await db.learningCohortRefundRequest.count({where:{cohortId:pCohort,userId:pUsers[0].id}})).toBe(1)
    expect(await db.learningCohortRefundPaymentClaim.count({where:{refundRequestId:refundId,paymentId:exactPayment}})).toBe(1)

    actor = supervisor
    expect((await api.GET(new NextRequest(baseUrl + '&waitingPage=1'))).status).toBe(403)
    actor = admin
  } finally {
    actor=admin
    await db.learningCohortRefundRequest.deleteMany({where:{cohortId:pCohort}})
    await db.auditLog.deleteMany({where:{entityId:{in:[exactAdmission,pCohort]}}})
    await db.payment.deleteMany({where:{id:exactPayment}})
    await db.learningCohortMember.deleteMany({where:{enrollmentId:exactEnrollment}})
    await db.enrollment.deleteMany({where:{id:exactEnrollment}})
    await db.learningCohortWaitingHistory.deleteMany({ where: { cohortId: pCohort } })
    await db.learningWaitingRegistration.deleteMany({ where: { programId: pPid } })
    await db.admissionApplication.deleteMany({ where: { programId: pPid } })
    await db.learningCohort.deleteMany({ where: { id: pCohort } })
    await db.programLearningPlan.deleteMany({ where: { programId: pPid } })
    await db.program.deleteMany({ where: { id: pPid } })
    await db.user.deleteMany({ where: { id: { in: pUserIds } } })
  }
})

;(url ? test : test.skip)('audit 47ab46d: unifies student waiting eligibility, net tuition coverage/gates/finalization, and admin-only refund identity + payout reference', async () => {
  const xTag = 'xpath-' + crypto.randomUUID()
  const xPid = xTag + '-program'
  const xCohort = xTag + '-cohort'
  const xEnrCohort = xTag + '-enr-cohort'
  const xCohorts = [xCohort, xEnrCohort]
  const xStu = { id: xTag + '-stu', email: xTag + '-stu@example.test', name: 'طالب التكامل المالي' }
  const xOther = { id: xTag + '-oth', email: xTag + '-oth@example.test', name: 'طالب آخر' }
  const xEnrStu = { id: xTag + '-enr', email: xTag + '-enr@example.test', name: 'طالب مسجل مسترد' }
  const xGrantStu = { id: xTag + '-grt', email: xTag + '-grt@example.test', name: 'طالب منحة كاملة' }
  const xUsers = [xStu, xOther, xEnrStu, xGrantStu]
  const xUserIds = xUsers.map(u => u.id)
  const stuAdmId = xStu.id + '-app'
  const stuAdmRef = 'REF-' + xTag.slice(0, 12)
  const enrAdmId = xEnrStu.id + '-app'
  const enrId = xEnrStu.id + '-enr'
  const grantAdmId = xGrantStu.id + '-app'
  const grantEnrId = xGrantStu.id + '-enr'

  await db.user.createMany({ data: xUsers.map(u => ({ id: u.id, email: u.email, password: 'x', name: u.name, role: 'STUDENT', status: 'ACTIVE' })) })
  await db.program.create({ data: { id: xPid, titleAr: xPid, titleEn: xPid, slug: xPid, description: 'QA', category: 'DIPLOMA', semestersCount: 2, price: 500, maxStudyDays: 365, active: true, academicApproved: true, academicReadinessStatus: 'APPROVED' } })
  await db.programLearningPlan.create({ data: {
    programId: xPid, teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10,
    status: 'APPROVED', supervisorId: supervisor.id, deferredEnrollmentEnabled: true, approvedAt: paidAt, revision: 1,
  } })
  await db.learningCohort.createMany({ data: [
    { id: xCohort, programId: xPid, title: xCohort, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
    { id: xEnrCohort, programId: xPid, title: xEnrCohort, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
  ] })
  await db.admissionApplication.createMany({ data: [
    { id: stuAdmId, reference: stuAdmRef, fullName: xStu.name, email: xStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: xPid, programId: xPid, userId: xStu.id, status: 'AWAITING_TUITION', approvedAt: paidAt },
    { id: enrAdmId, reference: 'ENR-' + xTag.slice(0, 12), fullName: xEnrStu.name, email: xEnrStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: xPid, programId: xPid, userId: xEnrStu.id, status: 'APPROVED', approvedAt: paidAt },
    { id: grantAdmId, reference: 'GRT-' + xTag.slice(0, 12), fullName: xGrantStu.name, email: xGrantStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: xPid, programId: xPid, userId: xGrantStu.id, status: 'APPROVED', approvedAt: paidAt, scholarshipFull: true },
  ] })
  await db.enrollment.createMany({ data: [
    { id: enrId, userId: xEnrStu.id, programId: xPid, status: 'ACTIVE' },
    { id: grantEnrId, userId: xGrantStu.id, programId: xPid, status: 'ACTIVE' },
  ] })
  await db.learningCohortMember.create({ data: { cohortId: xEnrCohort, enrollmentId: enrId, releasedAt: paidAt } })
  await db.learningWaitingRegistration.create({ data: { admissionId: stuAdmId, userId: xStu.id, programId: xPid, cohortId: xCohort } })
  await db.payment.createMany({ data: [
    { userId: xStu.id, admissionId: stuAdmId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: xTag + '-sf', payerEmail: xStu.email },
    { id: xTag + '-st1', userId: xStu.id, admissionId: stuAdmId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: xTag + '-st1', receiptNo: xTag + '-sr1', paidAt, payerEmail: xStu.email },
    { userId: xEnrStu.id, admissionId: enrAdmId, enrollmentId: enrId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: xTag + '-ef', payerEmail: xEnrStu.email },
    { id: xTag + '-et1', userId: xEnrStu.id, admissionId: enrAdmId, enrollmentId: enrId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: xTag + '-et1', receiptNo: xTag + '-er1', paidAt, payerEmail: xEnrStu.email },
  ] })

  const readStudentWaiting = async (user: { id: string; name: string }) => {
    actor = { id: user.id, role: 'STUDENT', name: user.name }
    const res = await myCohortsApi.GET()
    actor = admin
    expect(res.status).toBe(200)
    const body = await res.json() as { cohorts: Array<{ enrollmentId: string; financiallyEligible?: boolean }> }
    return body.cohorts
  }

  try {
    // 1) Item 1: Student waiting financiallyEligible across REQUESTED -> APPROVED -> REJECTED -> REQUESTED -> APPROVED -> PAID -> fresh payment.
    const initList = await readStudentWaiting(xStu)
    expect(initList.find(c => c.enrollmentId === 'waiting:' + stuAdmId)?.financiallyEligible).toBe(true)
    // Other student sees nothing from xStu.
    expect((await readStudentWaiting(xOther)).some(c => c.enrollmentId === 'waiting:' + stuAdmId)).toBe(false)

    // REQUESTED -> student financiallyEligible becomes false; finalizeAdmissionAfterSettlement (PAYMENT & WAIVER) must NOT activate enrollment!
    const r1 = await edit(xCohort, await rev(xCohort), 'refund', { admissionId: stuAdmId, reason: 'طلب استرداد للتكامل 1' })
    mustBe(r1, 200)
    const r1Id = r1.body.refund.id as string
    expect((await readStudentWaiting(xStu)).find(c => c.enrollmentId === 'waiting:' + stuAdmId)?.financiallyEligible).toBe(false)
    await settlePayment.finalizeAdmissionAfterSettlement(db, stuAdmId, { source: 'PAYMENT', resume: true })
    await settlePayment.finalizeAdmissionAfterSettlement(db, stuAdmId, { source: 'WAIVER' })
    expect(await db.enrollment.count({ where: { userId: xStu.id, programId: xPid } })).toBe(0)

    // APPROVED -> still false.
    mustBe(await edit(xCohort, await rev(xCohort), 'settleRefund', { refundId: r1Id, decision: 'APPROVED', reason: 'اعتماد أول' }), 200)
    expect((await readStudentWaiting(xStu)).find(c => c.enrollmentId === 'waiting:' + stuAdmId)?.financiallyEligible).toBe(false)

    // REJECTED -> immediately restored to true.
    mustBe(await edit(xCohort, await rev(xCohort), 'settleRefund', { refundId: r1Id, decision: 'REJECTED', reason: 'رفض لتجربة التحرير' }), 200)
    expect((await readStudentWaiting(xStu)).find(c => c.enrollmentId === 'waiting:' + stuAdmId)?.financiallyEligible).toBe(true)

    // Re-request -> APPROVED -> PAID (with verified payoutReference) -> financiallyEligible false, net coverage 0, due stays 500, finalization blocked!
    const r2 = await edit(xCohort, await rev(xCohort), 'refund', { admissionId: stuAdmId, reason: 'طلب استرداد نهائي 2' })
    mustBe(r2, 200)
    const r2Id = r2.body.refund.id as string
    const payoutRef = 'BANK-XPATH-2026-88'
    mustBe(await edit(xCohort, await rev(xCohort), 'settleRefund', { refundId: r2Id, decision: 'APPROVED', reason: 'اعتماد نهائي' }), 200)
    mustBe(await edit(xCohort, await rev(xCohort), 'settleRefund', { refundId: r2Id, decision: 'PAID', reason: 'تم الصرف الفعلي', payoutReference: payoutRef, paidCents: 50000, currency: 'USD' }), 200)

    expect((await readStudentWaiting(xStu)).find(c => c.enrollmentId === 'waiting:' + stuAdmId)?.financiallyEligible).toBe(false)
    expect(await tuitionInstallments.computeTuitionCoverage(xStu.id, xPid)).toEqual({ due: 500, covered: 0, ratio: 0 })
    const admPlanAfterPaid = await tuitionInstallments.getAdmissionTuitionPlan(stuAdmId)
    expect(admPlanAfterPaid?.totalTuition).toBe(500)
    expect(admPlanAfterPaid?.paidTuition).toBe(0)
    expect(admPlanAfterPaid?.remainingTuition).toBe(500)
    const stuPlanAfterPaid = await tuitionInstallments.getStudentTuitionPlan(xStu.id, xPid)
    expect(stuPlanAfterPaid?.paidTuition).toBe(0)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xStu.id, xPid, 1)).ok).toBe(false)
    // Historical Payment remains PAID, yet neither PAYMENT nor WAIVER finalization activates an Enrollment!
    expect((await db.payment.findUniqueOrThrow({ where: { id: xTag + '-st1' } })).status).toBe('PAID')
    await settlePayment.finalizeAdmissionAfterSettlement(db, stuAdmId, { source: 'PAYMENT', resume: true })
    await settlePayment.finalizeAdmissionAfterSettlement(db, stuAdmId, { source: 'WAIVER' })
    expect(await db.enrollment.count({ where: { userId: xStu.id, programId: xPid } })).toBe(0)

    // 2) Item 2 on enrolled student before cohort start (cohort is still COLLECTING / unactivated):
    // Policy separation: pending refund requests (REQUESTED / APPROVED) do NOT exclude receipts from the tuition ledger
    // or block semester exam gates before actual payout, while cohort membership changes stay frozen (`add` -> 409).
    // Only once the refund is actually disbursed (`PAID`) does `withoutPaidRefundClaims` exclude the receipt.
    const enrolledTarget = { cohortId: xEnrCohort, programId: xPid, userId: xEnrStu.id, enrollmentId: enrId, admissionId: enrAdmId, paymentId: xTag + '-et1' }
    const erPendingId = (await legacyRefund(enrolledTarget)).id
    // REQUESTED: tuition plan & S1/S2 exam gates stay open (money not yet disbursed), while cohort re-addition is blocked (409).
    expect(await tuitionInstallments.computeTuitionCoverage(xEnrStu.id, xPid)).toEqual({ due: 500, covered: 500, ratio: 1 })
    const enrPlanReq = await tuitionInstallments.getStudentTuitionPlan(xEnrStu.id, xPid)
    expect(enrPlanReq?.paidTuition).toBe(500)
    expect(enrPlanReq?.remainingTuition).toBe(0)
    expect(enrPlanReq?.firstSemesterAllowed).toBe(true)
    expect(enrPlanReq?.secondSemesterAllowed).toBe(true)
    expect((await tuitionInstallments.getAdmissionTuitionPlan(enrAdmId))?.paidTuition).toBe(500)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 1)).ok).toBe(true)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 2)).ok).toBe(true)
    expect((await edit(xEnrCohort, await rev(xEnrCohort), 'add', { enrollmentId: enrId })).status).toBe(409)

    // APPROVED (awaiting payout): receipt is still not disbursed -> tuition plan & exam gates stay open, cohort add stays blocked (409).
    mustBe(await edit(xEnrCohort, await rev(xEnrCohort), 'settleRefund', { refundId: erPendingId, decision: 'APPROVED', reason: 'اعتماد أولي قبل الصرف' }), 200)
    expect(await tuitionInstallments.computeTuitionCoverage(xEnrStu.id, xPid)).toEqual({ due: 500, covered: 500, ratio: 1 })
    expect((await tuitionInstallments.getStudentTuitionPlan(xEnrStu.id, xPid))?.paidTuition).toBe(500)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 1)).ok).toBe(true)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 2)).ok).toBe(true)
    expect((await edit(xEnrCohort, await rev(xEnrCohort), 'add', { enrollmentId: enrId })).status).toBe(409)

    // REJECTED: tuition plan & exam gates remain open, and cohort membership transitions are immediately unblocked.
    mustBe(await edit(xEnrCohort, await rev(xEnrCohort), 'settleRefund', { refundId: erPendingId, decision: 'REJECTED', reason: 'رفض الطلب وإلغاء الحجز' }), 200)
    expect(await tuitionInstallments.computeTuitionCoverage(xEnrStu.id, xPid)).toEqual({ due: 500, covered: 500, ratio: 1 })
    expect((await tuitionInstallments.getStudentTuitionPlan(xEnrStu.id, xPid))?.paidTuition).toBe(500)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 1)).ok).toBe(true)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 2)).ok).toBe(true)
    mustBe(await edit(xEnrCohort, await rev(xEnrCohort), 'add', { enrollmentId: enrId }), 200)
    mustBe(await edit(xEnrCohort, await rev(xEnrCohort), 'remove', { enrollmentId: enrId }), 200)

    // Re-request -> APPROVED -> PAID: actual disbursement excludes the receipt from net tuition & blocks S1/S2 exam gates while preserving Payment.status = 'PAID'.
    const erId = (await legacyRefund(enrolledTarget)).id
    mustBe(await edit(xEnrCohort, await rev(xEnrCohort), 'settleRefund', { refundId: erId, decision: 'APPROVED', reason: 'اعتماد المسجل' }), 200)
    mustBe(await edit(xEnrCohort, await rev(xEnrCohort), 'settleRefund', { refundId: erId, decision: 'PAID', reason: 'صرف المسجل', payoutReference: 'BANK-ENR-99', paidCents: 50000, currency: 'USD' }), 200)
    expect((await db.payment.findUniqueOrThrow({ where: { id: xTag + '-et1' } })).status).toBe('PAID')
    expect(await tuitionInstallments.computeTuitionCoverage(xEnrStu.id, xPid)).toEqual({ due: 500, covered: 0, ratio: 0 })
    const enrPlanPaid = await tuitionInstallments.getStudentTuitionPlan(xEnrStu.id, xPid)
    expect(enrPlanPaid?.paidTuition).toBe(0)
    expect(enrPlanPaid?.remainingTuition).toBe(500)
    expect(enrPlanPaid?.firstSemesterAllowed).toBe(false)
    expect(enrPlanPaid?.secondSemesterAllowed).toBe(false)
    const s1Blocked = await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 1)
    expect(s1Blocked.ok).toBe(false)
    expect(s1Blocked.code).toBe('TUITION_HALF_REQUIRED')
    const s2Blocked = await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 2)
    expect(s2Blocked.ok).toBe(false)
    expect(s2Blocked.code).toBe('TUITION_FULL_REQUIRED')
    // Full scholarship student remains unaffected (100% covered).
    expect(await tuitionInstallments.computeTuitionCoverage(xGrantStu.id, xPid)).toEqual({ due: 500, covered: 500, ratio: 1 })
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xGrantStu.id, xPid, 2)).ok).toBe(true)

    // Fresh payment restores student waiting financiallyEligible + tuition coverage + semester exam gate.
    await db.payment.createMany({ data: [
      { userId: xStu.id, admissionId: stuAdmId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'fresh waiting tuition', invoiceNo: xTag + '-st2', receiptNo: xTag + '-sr2', paidAt, payerEmail: xStu.email },
      { userId: xEnrStu.id, admissionId: enrAdmId, enrollmentId: enrId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'fresh enr tuition', invoiceNo: xTag + '-et2', receiptNo: xTag + '-er2', paidAt, payerEmail: xEnrStu.email },
    ] })
    expect((await readStudentWaiting(xStu)).find(c => c.enrollmentId === 'waiting:' + stuAdmId)?.financiallyEligible).toBe(true)
    expect(await tuitionInstallments.computeTuitionCoverage(xEnrStu.id, xPid)).toEqual({ due: 500, covered: 500, ratio: 1 })
    expect((await tuitionInstallments.enforceSemesterTuitionGate(xEnrStu.id, xPid, 2)).ok).toBe(true)

    // 3) Item 3: Admin GET returns authoritative studentName, admissionReference, and payoutReference; Supervisor GET hides refundRequests completely.
    const admRes = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${xPid}`))
    expect(admRes.status).toBe(200)
    type AdminRefundRow = { id: string; studentName: string | null; admissionReference: string | null; enrollmentId: string | null; payoutReference: string | null; status: string }
    const admCohorts = ((await admRes.json()) as { cohorts: Array<{ id: string; refundRequests?: AdminRefundRow[] }> }).cohorts
    const admCohort = admCohorts.find(c => c.id === xCohort)
    const admEnrCohort = admCohorts.find(c => c.id === xEnrCohort)
    const paidRow = admCohort?.refundRequests?.find(r => r.id === r2Id)
    expect(paidRow).toMatchObject({
      id: r2Id,
      studentName: xStu.name,
      admissionReference: stuAdmRef,
      payoutReference: payoutRef,
      status: 'PAID',
    })
    const enrPaidRow = admEnrCohort?.refundRequests?.find(r => r.id === erId)
    expect(enrPaidRow).toMatchObject({
      id: erId,
      studentName: xEnrStu.name,
      enrollmentId: enrId,
      payoutReference: 'BANK-ENR-99',
      status: 'PAID',
    })
    actor = supervisor
    const supRes = await api.GET(new NextRequest(`http://localhost/api/learning-cohorts?programId=${xPid}`))
    expect(supRes.status).toBe(200)
    const supBody = await supRes.json() as { cohorts: Array<{ refundRequests?: unknown }> }
    for (const c of supBody.cohorts) expect(c.refundRequests).toBeUndefined()
    actor = admin
  } finally {
    await db.learningCohortRefundRequest.deleteMany({ where: { cohortId: { in: xCohorts } } })
    await db.learningCohortWaitingHistory.deleteMany({ where: { cohortId: { in: xCohorts } } })
    await db.learningWaitingRegistration.deleteMany({ where: { programId: xPid } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: xCohorts } } })
    await db.payment.deleteMany({ where: { userId: { in: xUserIds } } })
    await db.enrollment.deleteMany({ where: { programId: xPid } })
    await db.admissionApplication.deleteMany({ where: { programId: xPid } })
    await db.learningCohort.deleteMany({ where: { id: { in: xCohorts } } })
    await db.programLearningPlan.deleteMany({ where: { programId: xPid } })
    await db.program.deleteMany({ where: { id: xPid } })
    await db.auditLog.deleteMany({ where: { entityId: { in: xCohorts } } })
    await db.auditLog.deleteMany({ where: { entity: 'LearningCohortRefundRequest', details: { contains: xPid } } })
    await db.notification.deleteMany({ where: { userId: { in: [...xUserIds, admin.id, supervisor.id] } } })
    await db.user.deleteMany({ where: { id: { in: xUserIds } } })
  }
})

;(url ? test : test.skip)('audit c09c1bd: preserves approved partial waiver on single-row cash refund and blocks tiny post-refund repayment from activating admissions or PENDING_PAYMENT enrollments', async () => {
  const cTag = 'c09c-' + crypto.randomUUID()
  const cPidMix = cTag + '-mix-prog'
  const cPidAct = cTag + '-act-prog'
  const cCohortA = cTag + '-mix-ca'
  const cCohortB = cTag + '-mix-cb'
  const cCohortAct = cTag + '-act-ca'
  const cCohortDir = cTag + '-dir-ca'
  const cCohortAi = cTag + '-ai-ca'
  const cCohorts = [cCohortA, cCohortB, cCohortAct, cCohortDir, cCohortAi]
  const cPids = [cPidMix, cPidAct]

  const mixStu = { id: cTag + '-mix', email: cTag + '-mix@example.test', name: 'طالب الإعفاء المختلط' }
  const actStu = { id: cTag + '-act', email: cTag + '-act@example.test', name: 'طالب الدفع الجزئي بعد الاسترداد' }
  const dirStu = { id: cTag + '-dir', email: cTag + '-dir@example.test', name: 'طالب التفعيل المباشر' }
  const aiStu = { id: cTag + '-ai', email: cTag + '-ai@example.test', name: 'طالب اختيار الذكاء الصريح بعد الاسترداد' }
  const cUsers = [mixStu, actStu, dirStu, aiStu]
  const cUserIds = cUsers.map(u => u.id)

  const mixAdmId = mixStu.id + '-app'
  const actAdmId = actStu.id + '-app'
  const dirAdmId = dirStu.id + '-app'
  const aiAdmId = aiStu.id + '-app'
  const dirEnrId = dirStu.id + '-enr'

  await db.user.createMany({ data: cUsers.map(u => ({ id: u.id, email: u.email, password: 'x', name: u.name, role: 'STUDENT', status: 'ACTIVE' })) })
  await db.program.createMany({ data: [
    { id: cPidMix, titleAr: cPidMix, titleEn: cPidMix, slug: cPidMix, description: 'QA', category: 'DIPLOMA', semestersCount: 2, price: 100, maxStudyDays: 365, active: true, academicApproved: true, academicReadinessStatus: 'APPROVED' },
    { id: cPidAct, titleAr: cPidAct, titleEn: cPidAct, slug: cPidAct, description: 'QA', category: 'DIPLOMA', semestersCount: 2, price: 500, maxStudyDays: 365, active: true, academicApproved: true, academicReadinessStatus: 'APPROVED' },
  ] })
  await db.programLearningPlan.createMany({ data: [
    { programId: cPidMix, teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, status: 'APPROVED', supervisorId: supervisor.id, deferredEnrollmentEnabled: true, approvedAt: paidAt, revision: 1 },
    { programId: cPidAct, teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, status: 'APPROVED', supervisorId: supervisor.id, deferredEnrollmentEnabled: false, approvedAt: paidAt, revision: 1 },
  ] })
  await db.learningCohort.createMany({ data: [
    { id: cCohortA, programId: cPidMix, title: cCohortA, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
    { id: cCohortB, programId: cPidMix, title: cCohortB, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
    { id: cCohortAct, programId: cPidAct, title: cCohortAct, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
    { id: cCohortDir, programId: cPidAct, title: cCohortDir, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
    { id: cCohortAi, programId: cPidAct, title: cCohortAi, status: 'COLLECTING', startPolicy: 'MINIMUM', minimumStudents: 1, maximumStudents: 10, planRevision: 1, revision: 1 },
  ] })
  await db.admissionApplication.createMany({ data: [
    { id: mixAdmId, reference: 'MIX-' + cTag.slice(0, 10), fullName: mixStu.name, email: mixStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: cPidMix, programId: cPidMix, userId: mixStu.id, status: 'AWAITING_TUITION', approvedAt: paidAt },
    { id: actAdmId, reference: 'ACT-' + cTag.slice(0, 10), fullName: actStu.name, email: actStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: cPidAct, programId: cPidAct, userId: actStu.id, status: 'AWAITING_TUITION', approvedAt: paidAt },
    { id: aiAdmId, reference: 'AI-' + cTag.slice(0, 10), fullName: aiStu.name, email: aiStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: cPidAct, programId: cPidAct, userId: aiStu.id, status: 'AWAITING_TUITION', approvedAt: paidAt, studyModeChoice: 'HUMAN_LECTURER' },
    { id: dirAdmId, reference: 'DIR-' + cTag.slice(0, 10), fullName: dirStu.name, email: dirStu.email, phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: cPidAct, programId: cPidAct, userId: dirStu.id, status: 'APPROVED', approvedAt: paidAt },
  ] })
  await db.learningWaitingRegistration.createMany({ data: [
    { admissionId: mixAdmId, userId: mixStu.id, programId: cPidMix, cohortId: cCohortA },
    { admissionId: actAdmId, userId: actStu.id, programId: cPidAct, cohortId: cCohortAct },
    { admissionId: aiAdmId, userId: aiStu.id, programId: cPidAct, cohortId: cCohortAi },
  ] })
  await db.enrollment.create({ data: { id: dirEnrId, userId: dirStu.id, programId: cPidAct, status: 'PENDING_PAYMENT' } })
  await db.learningCohortMember.create({ data: { cohortId: cCohortDir, enrollmentId: dirEnrId, releasedAt: paidAt } })

  // Mixed single-row receipt ($100 due, $30 APPROVED partial waiver + $70 cash paid), plus full $500 cash receipts for actStu & dirStu.
  const pMixId = cTag + '-pmix'
  const pActId = cTag + '-pact'
  const pDirId = cTag + '-pdir'
  await db.payment.createMany({ data: [
    { userId: mixStu.id, admissionId: mixAdmId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: cTag + '-mf', payerEmail: mixStu.email },
    {
      id: pMixId, userId: mixStu.id, admissionId: mixAdmId, purpose: 'TUITION',
      amount: 70, amountCents: 7000, originalAmount: 100, originalAmountCents: 10000,
      waivedAmount: 30, waivedAmountCents: 3000, waiverType: 'PARTIAL_TUITION', waiverStatus: 'APPROVED',
      status: 'PAID', description: 'mixed tuition', invoiceNo: cTag + '-mt1', receiptNo: cTag + '-mr1', paidAt, payerEmail: mixStu.email,
    },
    { userId: actStu.id, admissionId: actAdmId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: cTag + '-af', payerEmail: actStu.email },
    { id: pActId, userId: actStu.id, admissionId: actAdmId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: cTag + '-at1', receiptNo: cTag + '-ar1', paidAt, payerEmail: actStu.email },
    { userId: aiStu.id, admissionId: aiAdmId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: cTag + '-aif', payerEmail: aiStu.email },
    { userId: aiStu.id, admissionId: aiAdmId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: cTag + '-ait1', receiptNo: cTag + '-air1', paidAt, payerEmail: aiStu.email },
    { userId: dirStu.id, admissionId: dirAdmId, enrollmentId: dirEnrId, purpose: 'APPLICATION_FEE', amount: 30, amountCents: 3000, status: 'PAID', description: 'seat', invoiceNo: cTag + '-df', payerEmail: dirStu.email },
    { id: pDirId, userId: dirStu.id, admissionId: dirAdmId, enrollmentId: dirEnrId, purpose: 'TUITION', amount: 500, amountCents: 50000, status: 'PAID', description: 'tuition', invoiceNo: cTag + '-dt1', receiptNo: cTag + '-dr1', paidAt, payerEmail: dirStu.email },
  ] })

  const readFinance = async (cohortId: string, admissionId: string) => {
    const res = await financeApi.GET(new NextRequest(`http://localhost/api/learning-cohorts/finance?cohortId=${cohortId}&admissionId=${admissionId}`))
    return { status: res.status, body: await res.json().catch(() => null) as any }
  }
  const readStudentWaiting = async (user: { id: string; name: string }) => {
    actor = { id: user.id, role: 'STUDENT', name: user.name }
    const res = await myCohortsApi.GET()
    actor = admin
    expect(res.status).toBe(200)
    return ((await res.json()) as { cohorts: Array<{ enrollmentId: string; financiallyEligible?: boolean }> }).cohorts
  }

  try {
    // --- Part A (Section 13): Single-row mixed partial waiver ($30) + cash ($70): REJECTED keeps waiver; PAID drops entire receipt to 0/100 ---
    const mixRej = await edit(cCohortA, await rev(cCohortA), 'refund', { admissionId: mixAdmId, reason: 'طلب استرداد سيُرفض لاختبار بقاء الإعفاء' })
    mustBe(mixRej, 200)
    expect(mixRej.body.refund.dueCents).toBe(7000)
    const mixRejId = mixRej.body.refund.id as string
    // While REQUESTED (before PAID payout), coverage & waiver stay intact (100/100).
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 100, ratio: 1 })
    // REJECTED: waiver stays intact and student remains fully covered & eligible.
    mustBe(await edit(cCohortA, await rev(cCohortA), 'settleRefund', { refundId: mixRejId, decision: 'REJECTED', reason: 'رفض الاسترداد وبقاء الإعفاء' }), 200)
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 100, ratio: 1 })
    expect((await readFinance(cCohortA, mixAdmId)).body.summary).toMatchObject({ eligibility: 'ELIGIBLE', grant: 'PARTIAL' })

    // Re-request -> APPROVED -> PAID ($70 actual cash refunded): entire receipt (cash + $30 partial waiver) drops to 0/100!
    const mixRef = await edit(cCohortA, await rev(cCohortA), 'refund', { admissionId: mixAdmId, reason: 'استرداد النقد فقط من فاتورة مختلطة' })
    mustBe(mixRef, 200)
    expect(mixRef.body.refund.dueCents).toBe(7000)
    const mixRefId = mixRef.body.refund.id as string
    mustBe(await edit(cCohortA, await rev(cCohortA), 'settleRefund', { refundId: mixRefId, decision: 'APPROVED', reason: 'اعتماد الاسترداد النقدي' }), 200)
    // Even after APPROVED (before PAID), waiver has NOT fallen yet.
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 100, ratio: 1 })
    mustBe(await edit(cCohortA, await rev(cCohortA), 'settleRefund', { refundId: mixRefId, decision: 'PAID', reason: 'صرف 70 دولارًا نقدًا', payoutReference: 'WIRE-MIX-70', paidCents: 7000, currency: 'USD' }), 200)

    // Historical Payment remains PAID with waivedAmount=30 preserved in history, and cannot be re-refunded.
    const histMix = await db.payment.findUniqueOrThrow({ where: { id: pMixId } })
    expect(histMix.status).toBe('PAID')
    expect(histMix.waivedAmountCents).toBe(3000)
    expect((await edit(cCohortA, await rev(cCohortA), 'refund', { admissionId: mixAdmId, reason: 'محاولة إعادة استرداد المختلط' })).status).toBe(409)

    // Section 13: After PAID disbursement, net coverage is 0/100 and remaining tuition is $100 (partial waiver fell with the refunded receipt).
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 0, ratio: 0 })
    const mixPlanAfter = await tuitionInstallments.getAdmissionTuitionPlan(mixAdmId)
    expect(mixPlanAfter?.totalTuition).toBe(100)
    expect(mixPlanAfter?.paidTuition).toBe(0)
    expect(mixPlanAfter?.remainingTuition).toBe(100)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(mixStu.id, cPidMix, 1)).ok).toBe(false)

    // Finance summary & waiting eligibility reflect 0 coverage; transfer/defer blocked.
    const mixFinAfter = await readFinance(cCohortA, mixAdmId)
    expect(mixFinAfter.body.summary).toMatchObject({ eligibility: 'NOT_ELIGIBLE', grant: 'NO_RECORD', tuition: 'NO_RECORD' })
    expect((await readStudentWaiting(mixStu)).find(c => c.enrollmentId === 'waiting:' + mixAdmId)?.financiallyEligible).toBe(false)
    expect((await edit(cCohortA, await rev(cCohortA), 'transfer', { targetCohortId: cCohortB, admissionId: mixAdmId, reason: 'نقل بلا تغطية' })).status).toBe(409)

    // Fresh $20 -> 20% coverage (S1 still locked, no premature activation).
    await db.payment.create({ data: { userId: mixStu.id, admissionId: mixAdmId, purpose: 'TUITION_INSTALLMENT', amount: 20, amountCents: 2000, status: 'PAID', description: 'fresh 20', invoiceNo: cTag + '-mt2', receiptNo: cTag + '-mr2', paidAt, payerEmail: mixStu.email } })
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 20, ratio: 0.2 })
    expect((await tuitionInstallments.enforceSemesterTuitionGate(mixStu.id, cPidMix, 1)).ok).toBe(false)
    expect((await readStudentWaiting(mixStu)).find(c => c.enrollmentId === 'waiting:' + mixAdmId)?.financiallyEligible).toBe(false)
    const partialFin = await settlePayment.finalizeAdmissionAfterSettlement(db, mixAdmId, { source: 'PAYMENT', resume: true })
    expect(partialFin?.allSettled).toBe(false)
    expect(await db.enrollment.count({ where: { userId: mixStu.id, programId: cPidMix } })).toBe(0)

    // Fresh $50 total ($20 + $30) -> 50% coverage (S1 opens, S2 stays locked, still not 100% for waiting transfer without appeal).
    await db.payment.create({ data: { userId: mixStu.id, admissionId: mixAdmId, purpose: 'TUITION_INSTALLMENT', amount: 30, amountCents: 3000, status: 'PAID', description: 'fresh 30', invoiceNo: cTag + '-mt3', receiptNo: cTag + '-mr3', paidAt, payerEmail: mixStu.email } })
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 50, ratio: 0.5 })
    expect((await tuitionInstallments.enforceSemesterTuitionGate(mixStu.id, cPidMix, 1)).ok).toBe(true)
    expect((await tuitionInstallments.enforceSemesterTuitionGate(mixStu.id, cPidMix, 2)).ok).toBe(false)
    expect((await readStudentWaiting(mixStu)).find(c => c.enrollmentId === 'waiting:' + mixAdmId)?.financiallyEligible).toBe(false)

    // Fresh $100 total ($20 + $30 + $50) -> 100% coverage (S2 opens, full waiting eligibility & transfer restored).
    await db.payment.create({ data: { userId: mixStu.id, admissionId: mixAdmId, purpose: 'TUITION_INSTALLMENT', amount: 50, amountCents: 5000, status: 'PAID', description: 'fresh 50', invoiceNo: cTag + '-mt4', receiptNo: cTag + '-mr4', paidAt, payerEmail: mixStu.email } })
    expect(await tuitionInstallments.computeTuitionCoverage(mixStu.id, cPidMix)).toEqual({ due: 100, covered: 100, ratio: 1 })
    expect((await tuitionInstallments.enforceSemesterTuitionGate(mixStu.id, cPidMix, 2)).ok).toBe(true)
    expect((await readStudentWaiting(mixStu)).find(c => c.enrollmentId === 'waiting:' + mixAdmId)?.financiallyEligible).toBe(true)
    expect((await readFinance(cCohortA, mixAdmId)).body.summary).toMatchObject({ eligibility: 'ELIGIBLE' })
    mustBe(await edit(cCohortA, await rev(cCohortA), 'transfer', { targetCohortId: cCohortB, admissionId: mixAdmId, reason: 'نقل بعد سداد 100 كاملة' }), 200)

    // --- Part B1: Post-refund tiny $20 payment must NEVER activate full enrollment via finalizeAdmissionAfterSettlement ---
    const actRef = await edit(cCohortAct, await rev(cCohortAct), 'refund', { admissionId: actAdmId, reason: 'استرداد 500 قبل البدء' })
    mustBe(actRef, 200)
    const actRefId = actRef.body.refund.id as string
    mustBe(await edit(cCohortAct, await rev(cCohortAct), 'settleRefund', { refundId: actRefId, decision: 'APPROVED', reason: 'اعتماد 500' }), 200)
    mustBe(await edit(cCohortAct, await rev(cCohortAct), 'settleRefund', { refundId: actRefId, decision: 'PAID', reason: 'صرف 500', payoutReference: 'WIRE-ACT-500', paidCents: 50000, currency: 'USD' }), 200)

    // Remove the waiting reservation so finalizeAdmissionAfterSettlement exercises the direct non-deferred activation path.
    await db.learningWaitingRegistration.deleteMany({ where: { admissionId: actAdmId } })

    // Student pays only $20 on a new invoice (no approved installment appeal) -> settlement must NOT activate!
    await db.payment.create({ data: { userId: actStu.id, admissionId: actAdmId, purpose: 'TUITION_INSTALLMENT', amount: 20, amountCents: 2000, status: 'PAID', description: 'tiny 20', invoiceNo: cTag + '-at2', receiptNo: cTag + '-ar2', paidAt, payerEmail: actStu.email } })
    const actPayRes = await settlePayment.finalizeAdmissionAfterSettlement(db, actAdmId, { source: 'PAYMENT', resume: true })
    expect(actPayRes?.allSettled).toBe(false)
    expect(actPayRes?.finalRegistration).toBe(false)
    const actWaivRes = await settlePayment.finalizeAdmissionAfterSettlement(db, actAdmId, { source: 'WAIVER' })
    expect(actWaivRes?.allSettled).toBe(false)
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: actAdmId } })).status).toBe('AWAITING_TUITION')
    expect(await db.enrollment.count({ where: { userId: actStu.id, programId: cPidAct } })).toBe(0)

    // Even with an APPROVED installment appeal requiring $100 initial, an unrecorded choice on HUMAN_LED/MINIMUM cannot activate. The AI control below tests the financial threshold independently.
    await db.tuitionInstallmentAppeal.create({
      data: { admissionId: actAdmId, userId: actStu.id, reason: 'تقسيط بعد الاسترداد', status: 'APPROVED', requestedInitialAmount: 100, approvedInitialAmount: 100, firstSemesterRequiredAmount: 250, finalRequiredAmount: 500 },
    })
    await settlePayment.finalizeAdmissionAfterSettlement(db, actAdmId, { source: 'PAYMENT', resume: true })
    expect(await db.enrollment.count({ where: { userId: actStu.id, programId: cPidAct } })).toBe(0)

    await db.payment.create({ data: { userId: actStu.id, admissionId: actAdmId, purpose: 'TUITION_INSTALLMENT', amount: 80, amountCents: 8000, status: 'PAID', description: 'initial remainder 80', invoiceNo: cTag + '-at3', receiptNo: cTag + '-ar3', paidAt, payerEmail: actStu.email } })
    const actInstallmentRes = await settlePayment.finalizeAdmissionAfterSettlement(db, actAdmId, { source: 'PAYMENT', resume: true })
    expect(actInstallmentRes?.allSettled).toBe(false)
    expect(actInstallmentRes?.finalRegistration).toBe(false)
    expect(await db.enrollment.count({ where: { userId: actStu.id, programId: cPidAct } })).toBe(0)
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: actAdmId } })).studyModeChoice).toBeNull()
    expect((await db.admissionApplication.findUniqueOrThrow({ where: { id: actAdmId } })).status).toBe('AWAITING_TUITION')

    // Independent control: the same refund and installment thresholds with a
    // documented choice of AI study. The fixture records the choice alone,
    // never updates enrollment or admission status to manufacture success.
    const aiRef = await edit(cCohortAi, await rev(cCohortAi), 'refund', { admissionId: aiAdmId, reason: 'QA refund prior to explicit AI choice' })
    mustBe(aiRef, 200)
    const aiRefId = aiRef.body.refund.id as string
    mustBe(await edit(cCohortAi, await rev(cCohortAi), 'settleRefund', { refundId: aiRefId, decision: 'APPROVED', reason: 'QA approval' }), 200)
    mustBe(await edit(cCohortAi, await rev(cCohortAi), 'settleRefund', { refundId: aiRefId, decision: 'PAID', reason: 'QA payout', payoutReference: 'WIRE-AI-500', paidCents: 50000, currency: 'USD' }), 200)
    await db.learningWaitingRegistration.deleteMany({ where: { admissionId: aiAdmId } })
    await db.admissionApplication.update({ where: { id: aiAdmId }, data: { studyModeChoice: 'AI_SELF_STUDY', initialStudyModeChoice: 'HUMAN_LECTURER', studyModeSwitchedAt: new Date() } })
    await db.tuitionInstallmentAppeal.create({ data: { admissionId: aiAdmId, userId: aiStu.id, reason: 'QA installment after payout', status: 'APPROVED', requestedInitialAmount: 100, approvedInitialAmount: 100, firstSemesterRequiredAmount: 250, finalRequiredAmount: 500 } })
    await db.payment.create({ data: { userId: aiStu.id, admissionId: aiAdmId, purpose: 'TUITION_INSTALLMENT', amount: 20, amountCents: 2000, status: 'PAID', description: 'QA tiny 20', invoiceNo: cTag + '-ait2', receiptNo: cTag + '-air2', paidAt, payerEmail: aiStu.email } })
    const aiTiny = await settlePayment.finalizeAdmissionAfterSettlement(db, aiAdmId, { source: 'PAYMENT', resume: true })
    expect(aiTiny?.allSettled).toBe(false)
    expect(aiTiny?.finalRegistration).toBe(false)
    expect(await db.enrollment.count({ where: { userId: aiStu.id, programId: cPidAct } })).toBe(0)
    await db.payment.create({ data: { userId: aiStu.id, admissionId: aiAdmId, purpose: 'TUITION_INSTALLMENT', amount: 80, amountCents: 8000, status: 'PAID', description: 'QA initial remainder 80', invoiceNo: cTag + '-ait3', receiptNo: cTag + '-air3', paidAt, payerEmail: aiStu.email } })
    const aiInitial = await settlePayment.finalizeAdmissionAfterSettlement(db, aiAdmId, { source: 'PAYMENT', resume: true })
    expect(aiInitial?.allSettled).toBe(false)
    expect(aiInitial?.finalRegistration).toBe(true)
    expect(await db.enrollment.count({ where: { userId: aiStu.id, programId: cPidAct, studyMode: 'AI_SELF_STUDY' } })).toBe(1)

    // --- Part B2: Direct PENDING_PAYMENT enrollment branch (markInvoicePaid) cannot be activated by cohort fee or tiny post-refund payment ---
    const dirRef = await edit(cCohortDir, await rev(cCohortDir), 'refund', { enrollmentId: dirEnrId, reason: 'استرداد تسجيل مباشر' })
    mustBe(dirRef, 200)
    const dirRefId = dirRef.body.refund.id as string
    mustBe(await edit(cCohortDir, await rev(cCohortDir), 'settleRefund', { refundId: dirRefId, decision: 'APPROVED', reason: 'اعتماد مباشر' }), 200)
    mustBe(await edit(cCohortDir, await rev(cCohortDir), 'settleRefund', { refundId: dirRefId, decision: 'PAID', reason: 'صرف مباشر', payoutReference: 'WIRE-DIR-500', paidCents: 50000, currency: 'USD' }), 200)

    // Paying a $30 COHORT_TRANSFER_FEE or a tiny $20 TUITION_INSTALLMENT linked to enrollmentId leaves PENDING_PAYMENT unactivated.
    const feeInvNo = cTag + '-dfee'
    const tinyInvNo = cTag + '-dt20'
    const restInvNo = cTag + '-dt480'
    await db.payment.createMany({ data: [
      { userId: dirStu.id, enrollmentId: dirEnrId, purpose: 'COHORT_TRANSFER_FEE', amount: 30, amountCents: 3000, status: 'UNPAID', description: 'transfer fee', invoiceNo: feeInvNo, payerEmail: dirStu.email },
      { userId: dirStu.id, enrollmentId: dirEnrId, purpose: 'TUITION_INSTALLMENT', amount: 20, amountCents: 2000, status: 'UNPAID', description: 'tiny 20 direct', invoiceNo: tinyInvNo, payerEmail: dirStu.email },
      { userId: dirStu.id, enrollmentId: dirEnrId, purpose: 'TUITION_INSTALLMENT', amount: 480, amountCents: 48000, status: 'UNPAID', description: 'rest 480 direct', invoiceNo: restInvNo, payerEmail: dirStu.email },
    ] })
    const settleOpts = { actor: { id: admin.id, name: admin.name } }
    expect((await settlePayment.markInvoicePaid(feeInvNo, 'CASH', settleOpts)).ok).toBe(true)
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: dirEnrId } })).status).toBe('PENDING_PAYMENT')

    expect((await settlePayment.markInvoicePaid(tinyInvNo, 'CASH', settleOpts)).ok).toBe(true)
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: dirEnrId } })).status).toBe('PENDING_PAYMENT')

    // Completing the full $500 net tuition ($20 + $480) activates the PENDING_PAYMENT enrollment cleanly.
    expect((await settlePayment.markInvoicePaid(restInvNo, 'CASH', settleOpts)).ok).toBe(true)
    expect((await db.enrollment.findUniqueOrThrow({ where: { id: dirEnrId } })).status).toBe('ACTIVE')
  } finally {
    await db.tuitionInstallmentAppeal.deleteMany({ where: { userId: { in: cUserIds } } })
    await db.learningCohortRefundRequest.deleteMany({ where: { cohortId: { in: cCohorts } } })
    await db.learningCohortWaitingHistory.deleteMany({ where: { cohortId: { in: cCohorts } } })
    await db.learningWaitingRegistration.deleteMany({ where: { programId: { in: cPids } } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: cCohorts } } })
    await db.payment.deleteMany({ where: { userId: { in: cUserIds } } })
    await db.enrollment.deleteMany({ where: { programId: { in: cPids } } })
    await db.admissionApplication.deleteMany({ where: { programId: { in: cPids } } })
    await db.learningCohort.deleteMany({ where: { id: { in: cCohorts } } })
    await db.programLearningPlan.deleteMany({ where: { programId: { in: cPids } } })
    await db.program.deleteMany({ where: { id: { in: cPids } } })
    await db.auditLog.deleteMany({ where: { entityId: { in: [...cCohorts, mixAdmId, actAdmId, aiAdmId, dirAdmId, dirEnrId] } } })
    await db.auditLog.deleteMany({ where: { entity: 'LearningCohortRefundRequest', actorId: admin.id, details: { contains: cTag } } })
    await db.notification.deleteMany({ where: { userId: { in: [...cUserIds, admin.id, supervisor.id] } } })
    await db.user.deleteMany({ where: { id: { in: cUserIds } } })
  }
})
