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
const users = [admin, supervisor, paid, paid2, unpaid, grant, unverified, filler, waiting, waitingNoEnr, concurrent, startedMember]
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
const memberOf = async (cohortId: string, enrollmentId: string) =>
  db.learningCohortMember.findFirst({ where: { cohortId, enrollmentId, releasedAt: null } })
const admissionId = (u: { id: string }) => u.id + '-app'
const enrollmentId = (u: { id: string }) => u.id + '-enr'

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: users.map(u => ({ ...u, email: u.id + '@example.test', password: 'test-only', status: 'ACTIVE' })) })
  await db.program.create({ data: { id: pid, slug: pid, titleAr: 'QA', description: 'QA', category: 'DIPLOMA', active: true, price: 500, maxStudyDays: 365 } })
  await db.programLearningPlan.create({ data: { programId: pid, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: new Date(), teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MANUAL', deferredEnrollmentEnabled: false } })
  await db.learningCohort.createMany({ data: [
    { id: source, programId: pid, title: 'source', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 10 },
    { id: target, programId: pid, title: 'target', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 10 },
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
    await db.learningCohortRefundRequest.deleteMany({ where: { cohortId: { in: cohorts } } })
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
  const res = await edit(source, await rev(source), 'transfer', {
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

;(url ? test : test.skip)('deferral needs an active payment arrangement and issues a real $30 fee invoice', async () => {
  actor = admin
  const res = await edit(source, await rev(source), 'defer', {
    enrollmentId: enrollmentId(grant), reason: 'Student defers to a later cohort',
  })
  mustBe(res, 200)
  expect(res.body.deferral).toMatchObject({ feeCents: 3000, feeCurrency: 'USD' })
  expect(typeof res.body.deferral.feePaymentId).toBe('string')
  expect(typeof res.body.deferral.feeInvoiceNo).toBe('string')
  const feePayment = await db.payment.findUnique({ where: { id: res.body.deferral.feePaymentId } })
  expect(feePayment).not.toBeNull()
  expect(feePayment!.purpose).toBe('COHORT_DEFERRAL_FEE')
  expect(feePayment!.amountCents).toBe(3000)
  expect(feePayment!.currency).toBe('USD')
  expect(feePayment!.status).toBe('UNPAID')
  expect(feePayment!.userId).toBe(grant.id)
  expect(feePayment!.enrollmentId).toBe(enrollmentId(grant))
  expect(feePayment!.admissionId).toBeNull()
  expect(await memberOf(source, enrollmentId(grant))).toBeNull()
  const audit = await db.auditLog.findFirst({ where: { action: 'LEARNING_COHORT_MEMBER_DEFERRED', entityId: source } })
  expect(audit).not.toBeNull()
  expect(JSON.parse(String(audit!.details))).toMatchObject({ feeCents: 3000, feePaymentId: feePayment!.id, feeInvoiceNo: feePayment!.invoiceNo, enrollmentId: enrollmentId(grant) })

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

;(url ? test : test.skip)('refund supports waiting students without Enrollment, deduplicates across cohort transfer and concurrent races, and blocks started cohorts (FIN-03)', async () => {
  actor = admin
  const before = Date.now()

  // 1) Happy path for operationally released member (paid2).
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
    { id: wDst, programId: wPid, title: 'wDst', status: 'COLLECTING', planRevision: 1, startPolicy: 'MANUAL', maximumStudents: 2 },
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

    // 3) Defer wMove from wDst (even with unpaid COHORT_TRANSFER_FEE present!) — creates $30 deferral invoice & 0 Enrollment.
    const deferRes = await edit(wDst, await rev(wDst), 'defer', {
      admissionId: wMove.id + '-app', reason: 'Waiting student defer',
    })
    mustBe(deferRes, 200)
    expect(deferRes.body.deferral).toMatchObject({ feeCents: 3000, feeCurrency: 'USD', admissionId: wMove.id + '-app' })
    const deferPay = await db.payment.findUniqueOrThrow({ where: { id: deferRes.body.deferral.feePaymentId } })
    expect(deferPay.purpose).toBe('COHORT_DEFERRAL_FEE')
    expect(deferPay.status).toBe('UNPAID')
    expect(deferPay.enrollmentId).toBeNull()
    expect(deferPay.payerEmail).toBe(wMove.email.toLowerCase())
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
    cohortId: startedTarget, activatedAt: enrollment.createdAt,
  } })
  const laterId = admissionId(startedMember) + '-later'
  await db.admissionApplication.create({ data: {
    id: laterId, reference: laterId, fullName: startedMember.name, email: startedMember.id + '@example.test',
    phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: pid, programId: pid,
    userId: startedMember.id, status: 'AWAITING_TUITION', createdAt: new Date(enrollment.createdAt.getTime() + 1000),
  } })
  await db.payment.create({ data: {
    userId: startedMember.id, admissionId: laterId, purpose: 'TUITION', amount: 100, amountCents: 10000,
    status: 'PAID', description: 'different admission', invoiceNo: laterId + '-invoice', receiptNo: laterId + '-receipt', paidAt,
  } })
  const input = { userId: startedMember.id, programId: pid, enrollmentId: enrollment.id }
  const finance = await readCohortMemberFinance(db, input)
  expect(finance.admissionId).toBe(admissionId(startedMember))
  expect(verifiedPaidTuitionCents(finance.payments)).toMatchObject({ ok: true, cents: 50000 })
  // Remove only the synthetic proof, not either payment. The ambiguous origin must fail closed.
  await db.learningWaitingRegistration.update({ where: { admissionId: admissionId(startedMember) }, data: { activatedAt: null } })
  await expect(readCohortMemberFinance(db, input)).rejects.toBeInstanceOf(CohortFinanceOriginError)
})
