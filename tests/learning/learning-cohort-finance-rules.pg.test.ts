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
const users = [admin, supervisor, paid, paid2, unpaid, grant, unverified, filler, waiting]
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
    app(paid), app(paid2), app(unpaid), app(grant, { scholarshipFull: true }), app(unverified), app(filler), app(waiting),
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
  ] })
  await db.enrollment.createMany({ data: [paid, paid2, unpaid, grant, unverified, filler, waiting].map(u => ({
    id: enrollmentId(u), userId: u.id, programId: pid, status: 'ACTIVE',
  })) })
  await db.learningCohortMember.createMany({ data: [
    { cohortId: source, enrollmentId: enrollmentId(paid) },
    { cohortId: source, enrollmentId: enrollmentId(paid2) },
    { cohortId: source, enrollmentId: enrollmentId(unpaid) },
    { cohortId: source, enrollmentId: enrollmentId(grant) },
    { cohortId: source, enrollmentId: enrollmentId(unverified) },
    { cohortId: fullTarget, enrollmentId: enrollmentId(filler) },
  ] })
  // Pre-launch waiting member (not a cohort member yet): linked to the
  // source cohort only through a waiting registration.
  await db.learningWaitingRegistration.create({ data: {
    admissionId: admissionId(waiting), userId: waiting.id, programId: pid, cohortId: source,
  } })
})

afterAll(async () => {
  if (url) {
    await db.learningWaitingRegistration.deleteMany({ where: { cohortId: source } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: cohorts } } })
    await db.payment.deleteMany({ where: { admissionId: { startsWith: tag } } })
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

;(url ? test : test.skip)('transfer enforces the deadline, seats and payment arrangement and charges the $30 fee', async () => {
  actor = admin
  const before = await rev(target)
  const res = await edit(source, await rev(source), 'transfer', {
    targetCohortId: target, enrollmentId: enrollmentId(paid), reason: 'Student requested a later cohort',
  })
  mustBe(res, 200)
  expect(res.body.transfer).toEqual({ targetCohortId: target, feeCents: 3000, feeCurrency: 'USD' })
  expect(await memberOf(target, enrollmentId(paid))).not.toBeNull()
  expect(await memberOf(source, enrollmentId(paid))).toBeNull()
  expect(await rev(target)).toBe(before + 1)
  const audit = await db.auditLog.findFirst({ where: { action: 'LEARNING_COHORT_MEMBER_TRANSFERRED', entityId: target } })
  expect(audit).not.toBeNull()
  expect(JSON.parse(String(audit!.details))).toMatchObject({
    fromCohortId: source, toCohortId: target, feeCents: 3000, enrollmentId: enrollmentId(paid),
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

;(url ? test : test.skip)('deferral needs an active payment arrangement and charges the $30 fee', async () => {
  actor = admin
  const res = await edit(source, await rev(source), 'defer', {
    enrollmentId: enrollmentId(grant), reason: 'Student defers to a later cohort',
  })
  mustBe(res, 200)
  expect(res.body.deferral).toEqual({ feeCents: 3000, feeCurrency: 'USD' })
  expect(await memberOf(source, enrollmentId(grant))).toBeNull()
  const audit = await db.auditLog.findFirst({ where: { action: 'LEARNING_COHORT_MEMBER_DEFERRED', entityId: source } })
  expect(audit).not.toBeNull()
  expect(JSON.parse(String(audit!.details))).toMatchObject({ feeCents: 3000, enrollmentId: enrollmentId(grant) })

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

;(url ? test : test.skip)('refund is a separate explicit request: verified amount only, never an unverified number (FIN-03)', async () => {
  actor = admin
  const before = Date.now()

  // Happy path: paid2 was removed above, but a refund is still requestable
  // for a released member — the refund is a financial settlement, not a
  // membership change.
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
  // A refund does not unlink or relink anyone: paid2 stays released.
  expect(await memberOf(source, enrollmentId(paid2))).toBeNull()
  // One permanent record for this request.
  const audit = await db.auditLog.findFirst({ where: { action: 'LEARNING_COHORT_REFUND_REQUESTED', entityId: source } })
  expect(audit).not.toBeNull()
  expect(JSON.parse(String(audit!.details))).toMatchObject({ dueCents: 50000, enrollmentId: enrollmentId(paid2) })

  // A second refund for the same member is rejected — one record per request.
  expect((await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(paid2), reason: 'Duplicate refund request',
  })).status).toBe(409)

  // Unverified payment: the request fails explicitly and returns NO
  // confirmed due amount — never a 200 with a null/uncertain amount.
  const unverifiedRes = await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(unverified), reason: 'Refund the unverified student',
  })
  expect(unverifiedRes.status).toBe(409)
  expect(unverifiedRes.body.refund).toBeUndefined()
  expect(JSON.stringify(unverifiedRes.body)).not.toContain('dueCents')

  // No paid tuition at all refunds zero (a confirmed zero, not a null).
  const fillerRes = await edit(fullTarget, await rev(fullTarget), 'refund', {
    enrollmentId: enrollmentId(filler), reason: 'Refund the member with no payments',
  })
  mustBe(fillerRes, 200)
  expect(fillerRes.body.refund.dueCents).toBe(0)
  expect(fillerRes.body.refund.currency).toBe('USD')
  expect(fillerRes.body.refund.dueBy).toBeUndefined()

  // Waiting / pre-launch: a refund for a waiting member works from the
  // same financial path (cohort not started, paid tuition refunds in full).
  const waitingRes = await edit(source, await rev(source), 'refund', {
    enrollmentId: enrollmentId(waiting), reason: 'Refund the waiting student',
  })
  mustBe(waitingRes, 200)
  expect(waitingRes.body.refund.dueCents).toBe(50000)
  expect(waitingRes.body.refund.currency).toBe('USD')
  // The waiting registration is untouched by a refund request.
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId: admissionId(waiting) } })).not.toBeNull()

  // Supervisor cannot request a refund.
  actor = supervisor
  expect((await edit(target, await rev(target), 'refund', {
    enrollmentId: enrollmentId(paid), reason: 'Supervisor refund',
  })).status).toBe(403)
  actor = admin

  // An enrollment never associated with this cohort cannot be refunded.
  expect((await edit(target, await rev(target), 'refund', {
    enrollmentId: enrollmentId(unpaid), reason: 'Refund a stranger',
  })).status).toBe(404)
})
