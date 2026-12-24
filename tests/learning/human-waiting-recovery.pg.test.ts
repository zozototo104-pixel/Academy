import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// Disposable PostgreSQL only (CI flexible_ci). Proves lock ordering:
// payment-waivers/settlement lock Payment -> AdmissionApplication, recovery
// locks Admission -> Enrollment NOWAIT with bounded whole-transaction retry.
// No deadlock, no lost/duplicated audit or notification on lock failure.
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const p = new URL(url)
  if (p.hostname !== '127.0.0.1' || p.pathname !== '/flexible_ci') throw Error('Local disposable flexible_ci database required')
}
const tag = 'hw-recovery-' + crypto.randomUUID()
// No isolated database: never instantiate a client, every test skips.
const db: any = url ? new PrismaClient({ datasources: { db: { url } } }) : { $disconnect: async () => {} }
mock.module('@/lib/db', () => ({ db }))
mock.module('../../src/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: tag + '-admin', name: 'Admin', role: 'ADMIN' }) }))
const { recoverHumanWaitingEnrollment } = await import('../../src/lib/human-waiting-recovery')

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
  await db.user.create({ data: { id: tag + '-sup', email: tag + '-sup@example.com', password: 'x', name: 'مشرف', role: 'SUPERVISOR', status: 'ACTIVE' } })
  await db.program.create({ data: { id: programId, slug: tag, titleAr: 'دبلوم', description: 'x', category: 'DIPLOMA', price: 320, semestersCount: 2 } })
  await db.programLearningPlan.create({ data: { programId, supervisorId: tag + '-sup', teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, deferredEnrollmentEnabled: true, status: 'APPROVED', approvedAt: new Date() } as any })
  const approvedAt = new Date(Date.now() - 30 * 86400000)
  await db.admissionApplication.create({ data: {
    id: admissionId, reference: tag, fullName: 'طالب', email: tag + '@example.com', phone: '1',
    country: 'MA', education: 'BACHELOR', program: 'دبلوم', programId, userId, status: 'SUPERVISOR_ASSIGNED',
    approvedAt, thesisDeadline: new Date(approvedAt.getTime() + 180 * 86400000),
  } })
  await db.enrollment.create({ data: { id: enrollmentId, userId, programId, status: 'ACTIVE', createdAt: new Date('2026-11-26') } })
  // Officially financially eligible: application fee + full tuition settled.
  await db.payment.create({ data: {
    id: tag + '-fee', admissionId, invoiceNo: tag + '-fee-inv', purpose: 'APPLICATION_FEE',
    description: 'رسوم تقديم', amount: 30, status: 'PAID', paidAt: new Date(), receiptNo: tag + '-fee-rec',
  } as any })
  await db.payment.create({ data: {
    id: paymentId, admissionId, invoiceNo: tag + '-inv', purpose: 'TUITION',
    description: 'رسوم دراسية', amount: 320, status: 'PAID', paidAt: new Date(), receiptNo: tag + '-rec',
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


// seq2189 PG: launch of a recovered waiting row re-verifies activity,
// CAS-reactivates the same enrollment, and preserves the original approved
// thesis duration (180d from the recovery audit, not today's setting) —
// while an original null deadline stays null. A certificate linked only by
// admissionId blocks launch with zero activation.
async function launchScenario(suffix: string, opts: { thesisDeadline: Date | null; recoveryPrevious: Date | null | 'none'; certificateByAdmission?: boolean }) {
  const id = (s: string) => tag + '-' + suffix + '-' + s
  const approvedAt = new Date(Date.now() - 30 * 86400000)
  await db.user.create({ data: { id: id('sup'), email: id('sup') + '@example.com', password: 'x', name: 'مشرف', role: 'SUPERVISOR', status: 'ACTIVE' } })
  await db.user.create({ data: { id: id('u'), email: id('u') + '@example.com', password: 'x', name: 'طالب', role: 'STUDENT', status: 'ACTIVE' } })
  await db.program.create({ data: { id: id('p'), slug: id('p'), titleAr: 'دبلوم', description: 'x', category: 'DIPLOMA', price: 320, semestersCount: 2, academicApproved: true, academicReadinessStatus: 'APPROVED' } as any })
  await db.programLearningPlan.create({ data: { programId: id('p'), supervisorId: id('sup'), teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MINIMUM', minimumStudents: 1, deferredEnrollmentEnabled: true, status: 'APPROVED', approvedAt: new Date() } as any })
  await db.learningCohort.create({ data: { id: id('cohort'), programId: id('p'), title: 'دفعة ' + suffix, planRevision: 1, startPolicy: 'MINIMUM', minimumStudents: 1, scheduledStartAt: new Date(Date.now() - 86400000), status: 'SCHEDULE_APPROVED', revision: 1 } as any })
  await db.admissionApplication.create({ data: {
    id: id('adm'), reference: id('ref'), fullName: 'طالب', email: id('u') + '@example.com', phone: '1',
    country: 'MA', education: 'BACHELOR', program: 'دبلوم', programId: id('p'), userId: id('u'),
    status: 'AWAITING_TUITION', studyModeChoice: 'HUMAN_LECTURER', approvedAt, thesisDeadline: opts.thesisDeadline,
  } })
  await db.enrollment.create({ data: { id: id('enr'), userId: id('u'), programId: id('p'), admissionId: id('adm'), status: 'WAITING_HUMAN_COHORT', studyMode: 'HUMAN_LECTURER', createdAt: new Date('2026-11-26') } })
  await db.learningWaitingRegistration.create({ data: { admissionId: id('adm'), userId: id('u'), programId: id('p'), cohortId: id('cohort') } })
  for (const [purpose, amount] of [['APPLICATION_FEE', 30], ['TUITION', 320]] as const) {
    await db.payment.create({ data: { id: id(purpose), admissionId: id('adm'), invoiceNo: id(purpose + '-inv'), purpose, description: purpose, amount, status: 'PAID', paidAt: new Date(), receiptNo: id(purpose + '-rec') } as any })
  }
  if (opts.recoveryPrevious !== 'none') {
    const auditDetails = (previousEnrollmentStatus: string, previousThesisDeadline: unknown) => JSON.stringify({
      admissionId: id('adm'), enrollmentId: id('enr'), userId: id('u'), programId: id('p'),
      linkIdentity: { admissionId: id('adm'), enrollmentId: id('enr'), userId: id('u'), programId: id('p') },
      previousEnrollmentStatus, previousThesisDeadline,
      originalApprovedAt: approvedAt,
      thesisDurationMs: previousThesisDeadline ? (previousThesisDeadline as Date).getTime() - approvedAt.getTime() : null,
    })
    await db.auditLog.create({ data: { actorId: tag + '-admin', actorName: 'Admin', action: 'LEARNING_HUMAN_WAITING_RECOVERED', entity: 'AdmissionApplication', entityId: id('adm'), details: auditDetails('ACTIVE', opts.recoveryPrevious) } })
    // Later partial-completion audit must never replace the original.
    await db.auditLog.create({ data: { actorId: tag + '-admin', actorName: 'Admin', action: 'LEARNING_HUMAN_WAITING_RECOVERED', entity: 'AdmissionApplication', entityId: id('adm'), details: auditDetails('WAITING_HUMAN_COHORT', null) } })
  }
  if (opts.certificateByAdmission) {
    await db.certificate.create({ data: { id: id('cert'), serial: id('serial'), qrToken: id('qr'), type: 'PROGRAM_COMPLETION', holderName: 'طالب', program: 'دبلوم', admissionId: id('adm') } as any })
  }
  const { POST: launchCohort } = await import('../../src/app/api/learning-cohorts/launch/route')
  const before = Date.now()
  const res = await launchCohort(new NextRequest('http://localhost/api/learning-cohorts/launch', { method: 'POST', body: JSON.stringify({ cohortId: id('cohort'), revision: 1 }) }))
  return { id, res, before, approvedAt }
}

test.skipIf(!url)('launch preserves original approved thesis duration from recovery audit', async () => {
  const approvedAtApprox = Date.now() - 30 * 86400000
  const { id, res, before } = await launchScenario('dur', { thesisDeadline: null, recoveryPrevious: new Date(approvedAtApprox + 180 * 86400000) })
  expect(res.status).toBe(200)
  const enrollment = await db.enrollment.findUnique({ where: { id: id('enr') } })
  expect(enrollment?.status).toBe('ACTIVE')
  expect(enrollment?.createdAt.toISOString()).toContain('2026-11-26')
  expect(enrollment?.academicStartedAt!.getTime()).toBeGreaterThanOrEqual(before - 5000)
  const admission = await db.admissionApplication.findUnique({ where: { id: id('adm') } })
  // ~180 days from launch (original approved duration), not from approval.
  const days = (admission!.thesisDeadline!.getTime() - before) / 86400000
  expect(days).toBeGreaterThan(178)
  expect(days).toBeLessThan(182)
  expect(await db.learningCohortMember.count({ where: { cohortId: id('cohort'), enrollmentId: id('enr'), releasedAt: null } })).toBe(1)
})

test.skipIf(!url)('launch preserves original null thesis deadline (never invents from setting)', async () => {
  const { id, res } = await launchScenario('null', { thesisDeadline: null, recoveryPrevious: null })
  expect(res.status).toBe(200)
  const admission = await db.admissionApplication.findUnique({ where: { id: id('adm') } })
  expect(admission?.thesisDeadline).toBeNull()
})

test.skipIf(!url)('launch blocked by certificate linked only by admissionId, zero activation', async () => {
  const { id, res } = await launchScenario('cert', { thesisDeadline: null, recoveryPrevious: null, certificateByAdmission: true })
  expect(res.status).toBe(409)
  const body = await res.json() as any
  expect(body.issues).toContain('CERTIFICATES_EXIST')
  const enrollment = await db.enrollment.findUnique({ where: { id: id('enr') } })
  expect(enrollment?.status).toBe('WAITING_HUMAN_COHORT')
  expect(enrollment?.academicStartedAt).toBeNull()
  const cohort = await db.learningCohort.findUnique({ where: { id: id('cohort') } })
  expect(cohort?.activatedAt).toBeNull()
  expect(await db.learningCohortMember.count({ where: { cohortId: id('cohort') } })).toBe(0)
})

test.skipIf(!url)('recovery dry-run blockers: certificate by admissionId and inactive student', async () => {
  const id = (s: string) => tag + '-blk-' + s
  await db.user.create({ data: { id: id('u'), email: id('u') + '@example.com', password: 'x', name: 'طالب', role: 'STUDENT', status: 'DISABLED' } })
  await db.admissionApplication.create({ data: {
    id: id('adm'), reference: id('ref'), fullName: 'طالب', email: id('u') + '@example.com', phone: '1',
    country: 'MA', education: 'BACHELOR', program: 'دبلوم', programId, userId: id('u'), status: 'SUPERVISOR_ASSIGNED',
    approvedAt: new Date(),
  } })
  await db.enrollment.create({ data: { id: id('enr'), userId: id('u'), programId, status: 'ACTIVE' } })
  await db.certificate.create({ data: { id: id('cert'), serial: id('serial'), qrToken: id('qr'), type: 'PROGRAM_COMPLETION', holderName: 'طالب', program: 'دبلوم', admissionId: id('adm') } as any })
  const dry = await recoverHumanWaitingEnrollment(db as any, { admissionId: id('adm'), actor, reason, dryRun: true }) as any
  expect(dry.eligible).toBe(false)
  expect(dry.issues).toContain('CERTIFICATES_EXIST')
  expect(dry.issues).toContain('STUDENT_NOT_ACTIVE')
  expect(dry.issues).toContain('FINANCIAL_ELIGIBILITY_NOT_MET')
})
