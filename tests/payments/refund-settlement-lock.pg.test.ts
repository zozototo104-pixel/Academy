/// <reference types="bun-types" />
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient, type Prisma } from '@prisma/client'
import { NextRequest } from 'next/server'
import { lockRefundActivationScope, lockRefundPayoutReference } from '@/lib/learning-cohort-refund-claims'

const url = process.env.REFUND_SETTLEMENT_TEST_DB
const parsed = url ? new URL(url) : null
if (url && (url !== process.env.DATABASE_URL || url !== process.env.DIRECT_URL ||
    parsed?.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' ||
    parsed.port !== '55492' || parsed.pathname !== '/academy_refund_settlement' || parsed.search || parsed.hash)) {
  throw Error('Dedicated local refund settlement fixture required')
}
if (process.env.REFUND_SETTLEMENT_TEST_REQUIRED === '1' && !url) throw Error('Required refund settlement fixture missing')
const pg = url ? test : test.skip
const options = { datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/academy_refund_settlement' } } }
const raw = new PrismaClient(options), rival = new PrismaClient(options)
const tag = 'refund-settlement-' + crypto.randomUUID()
const admin = tag + '-admin', supervisor = tag + '-supervisor'
const a = tag + '-a', b = tag + '-b', p = tag + '-p', q = tag + '-q', cohort = tag + '-cohort'
const pre = tag + '-pre', inside = tag + '-inside', p1 = tag + '-payment1', p2 = tag + '-payment2'
const directEnrollment = tag + '-direct-enrollment', directPayment = tag + '-direct-payment'
let ready = false, failAudit = false
let activationGate: (() => Promise<void>) | undefined
let beforeCreateTry: (() => Promise<void>) | undefined
let afterCreateTry: (() => Promise<void>) | undefined
const db = new Proxy(raw, {
  get(target, key, receiver) {
    if (key === '$transaction') return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>, opts?: { isolationLevel?: 'ReadCommitted' | 'Serializable' }) => {
      return target.$transaction(async tx => work(new Proxy(tx, {
        get(t, k, r) {
          if (k === '$queryRaw') return async (strings: TemplateStringsArray, ...values: unknown[]) => {
            const creating = strings.join('?').includes('pg_try_advisory_xact_lock') && String(values[0]) === 'refund-activation:v1:' + JSON.stringify([q, a])
            if (creating && beforeCreateTry) {
              // Force the same real Serializable snapshot before the try-lock
              // to deterministically exercise the tiny snapshot→lock window.
              await t.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId"=${a} AND "programId"=${q}`
              const gate=beforeCreateTry;beforeCreateTry=undefined;await gate()
            }
            const result = await t.$queryRaw(strings, ...values)
            if (creating && afterCreateTry) {const gate=afterCreateTry;afterCreateTry=undefined;await gate()}
            if (activationGate && strings.join('?').includes('pg_advisory_xact_lock') &&
                String(values[0]) === 'refund-activation:v1:' + JSON.stringify([p, a])) {
              const gate = activationGate
              activationGate = undefined
              await gate()
            }
            return result
          }
          if (k === 'auditLog') return new Proxy(t.auditLog, {
            get(delegate, method, d) {
              if (method === 'create') return async (args: Prisma.AuditLogCreateArgs) => {
                const result = await delegate.create(args)
                if (failAudit && args.data.entity === 'LearningCohortRefundRequest') {
                  failAudit = false
                  throw Error('SYNTHETIC_PAYOUT_AUDIT_FAILURE')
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
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: admin, name: 'QA', role: 'ADMIN' }) }))
const { POST } = await import('@/app/api/learning-cohorts/pre-cohort-refunds/route')
const { GET, PATCH } = await import('@/app/api/learning-cohorts/route')
const mailer = await import('@/lib/mailer')
mock.module('@/lib/mailer', () => ({ ...mailer, emailFinalRegistration: async () => true, emailPaymentReceipt: async () => true, emailCertificateIssued: async () => true }))
const { markInvoicePaid } = await import('@/lib/settle-payment')

const decide = (kind: 'pre' | 'inside', decision: 'APPROVED' | 'REJECTED' | 'PAID', reference = tag + '-reference') => {
  const payload = { refundId: kind === 'pre' ? pre : inside, action: 'settleRefund', decision,
    reason: 'Synthetic verified decision', ...(decision === 'PAID' ? { payoutReference: reference, paidCents: 100, currency: 'USD' } : {}) }
  const req = new NextRequest('https://example.invalid/api/learning-cohorts', {
    method: kind === 'pre' ? 'POST' : 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(kind === 'pre' ? { ...payload, programId: p } : { ...payload, cohortId: cohort, revision: 1 }),
  })
  return kind === 'pre' ? POST(req) : PATCH(req)
}

beforeAll(async () => {
  if (!url) return
  const [target] = await raw.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'academy_refund_settlement' || await raw.user.count()) throw Error('Empty disposable database required')
  await raw.user.createMany({ data: [admin, supervisor, a, b].map(id => ({
    id, email: id + '@example.invalid', password: 'synthetic-only', name: 'QA', status: 'ACTIVE',
    role: id === admin ? 'ADMIN' : id === supervisor ? 'SUPERVISOR' : 'STUDENT',
  })) })
  await raw.program.createMany({ data: [p, q].map(id => ({ id, slug: id, titleAr: 'Synthetic', description: 'Synthetic', category: 'DIPLOMA', price: 100, maxStudyDays: 365, active: true })) })
  await raw.programLearningPlan.create({ data: { programId: q, supervisorId: supervisor, status: 'APPROVED', approvedAt: new Date(), teachingMode: 'HUMAN_LED', contentPolicy: 'PRELOADED', startPolicy: 'MANUAL' } })
  await raw.learningCohort.create({ data: { id: cohort, programId: q, title: 'Synthetic', status: 'CANCELLED', planRevision: 1, startPolicy: 'MANUAL' } })
  await raw.payment.createMany({ data: [{ id: p1, userId: a }, { id: p2, userId: b }].map(row => ({
    ...row, invoiceNo: row.id, receiptNo: row.id + '-receipt', status: 'PAID', purpose: 'TUITION',
    description: 'Synthetic receipt', amount: 1, amountCents: 100, paidAt: new Date(), currency: 'USD',
  })) })
  await raw.learningCohortRefundRequest.createMany({ data: [
    { id: pre, programId: p, userId: a, status: 'APPROVED', dueCents: 100, reason: 'Synthetic', requestedById: admin },
    { id: inside, programId: q, userId: b, cohortId: cohort, status: 'APPROVED', dueCents: 100, reason: 'Synthetic', requestedById: admin },
  ] })
  ready = true
})
beforeEach(async () => {
  if (!ready) return
  failAudit = false
  activationGate = undefined
  beforeCreateTry = afterCreateTry = undefined
  await raw.user.update({ where: { id: admin }, data: { role: 'ADMIN', status: 'ACTIVE' } })
  await raw.auditLog.deleteMany({ where: { entityId: { in: [pre, inside, directEnrollment, directPayment] } } })
  await raw.payment.update({ where: { id: p1 }, data: { enrollmentId: null } })
  await raw.payment.deleteMany({ where: { id: directPayment } })
  await raw.notification.deleteMany({ where: { userId: a } })
  await raw.enrollment.deleteMany({ where: { id: directEnrollment } })
  await raw.learningCohortRefundRequest.updateMany({ where: { id: { in: [pre, inside] } }, data: { status: 'APPROVED', payoutReference: null, zeroClaimKey: null, dueCents: 100 } })
  await raw.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequestId: { in: [pre, inside] } } })
  await raw.learningCohortRefundPaymentClaim.createMany({ data: [
    { refundRequestId: pre, paymentId: p1, amountCents: 100 },
    { refundRequestId: inside, paymentId: p2, amountCents: 100 },
  ] })
})
afterAll(async () => {
  if (!url) return
  try {
    if (ready) {
      await raw.auditLog.deleteMany({ where: { entityId: { in: [pre, inside] } } })
      await raw.learningCohortRefundRequest.deleteMany({ where: { id: { in: [pre, inside] } } })
      await raw.payment.deleteMany({ where: { id: { in: [p1, p2, directPayment] } } })
      await raw.notification.deleteMany({ where: { userId: a } })
      await raw.auditLog.deleteMany({ where: { entityId: { in: [directEnrollment, directPayment] } } })
      await raw.enrollment.deleteMany({ where: { id: directEnrollment } })
      await raw.learningCohort.deleteMany({ where: { id: cohort } })
      await raw.programLearningPlan.deleteMany({ where: { programId: q } })
      await raw.program.deleteMany({ where: { id: { in: [p, q] } } })
      await raw.user.deleteMany({ where: { id: { in: [admin, supervisor, a, b] } } })
    }
  } finally { await Promise.all([raw.$disconnect(), rival.$disconnect()]) }
})

async function waitForAdvisory(tx: Prisma.TransactionClient, count: number) {
  const until = Date.now() + 4000
  while (Date.now() < until) {
    await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
    const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname=current_database() AND wait_event_type='Lock' AND wait_event='advisory'`
    if (row.n >= count) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw Error('Expected participating route to wait for advisory lock')
}
const read = (id: string) => raw.learningCohortRefundRequest.findUniqueOrThrow({ where: { id }, include: { claims: true } })
const auditCount = () => raw.auditLog.count({ where: { entityId: { in: [pre, inside] } } })

pg('both real payout routes wait on the global reference across separate program/user scopes', async () => {
  const reference = tag + '-shared'
  let pending!: ReturnType<typeof decide>[]
  await rival.$transaction(async tx => {
    await lockRefundActivationScope(tx, tag + '-other-program', tag + '-other-user')
    await lockRefundPayoutReference(tx, reference)
    pending = [decide('pre', 'PAID', '  ' + reference + '  '), decide('inside', 'PAID', reference)]
    await waitForAdvisory(tx, 2)
  }, { isolationLevel: 'ReadCommitted', timeout: 10000 })
  const responses = await Promise.all(pending)
  expect(responses.map(response => response.status).sort()).toEqual([200, 409])
  const entries = [await read(pre), await read(inside)]
  expect(entries.filter(row => row.status === 'PAID' && row.payoutReference === reference)).toHaveLength(1)
  expect(entries.filter(row => row.status === 'APPROVED' && !row.payoutReference && row.claims.length === 1)).toHaveLength(1)
  expect(await auditCount()).toBe(1)
})

pg('actual pre-cohort settlement reads a newer rejection after the same scope lock', async () => {
  let pending!: ReturnType<typeof decide>
  await rival.$transaction(async tx => {
    await lockRefundActivationScope(tx, p, a)
    pending = decide('pre', 'PAID')
    await waitForAdvisory(tx, 1)
    await tx.learningCohortRefundRequest.update({ where: { id: pre }, data: { status: 'REJECTED', zeroClaimKey: null } })
    await tx.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequestId: pre } })
  }, { isolationLevel: 'ReadCommitted', timeout: 10000 })
  expect((await pending).status).toBe(409)
  const current = await read(pre)
  expect(current.status).toBe('REJECTED')
  expect(current.claims).toHaveLength(0)
  expect(current.payoutReference).toBeNull()
  expect(await auditCount()).toBe(0)
})

pg('legacy audit-only reference and the existing idempotency distinction are preserved', async () => {
  const reference = tag + '-legacy'
  await raw.learningCohortRefundRequest.update({ where: { id: inside }, data: { status: 'PAID', payoutReference: null } })
  await raw.auditLog.create({ data: { actorId: admin, actorName: 'QA', entity: 'LearningCohortRefundRequest', entityId: inside,
    action: 'LEARNING_COHORT_REFUND_PAID', details: JSON.stringify({ cohortId: cohort, programId: q, previousStatus: 'APPROVED',
      nextStatus: 'PAID', dueCents: 100, paidCents: 100, currency: 'USD', payoutReference: ' ' + reference + ' ' }) } })
  expect((await decide('pre', 'PAID', reference)).status).toBe(409)
  expect((await decide('inside', 'PAID', reference)).status).toBe(200)
  expect((await decide('inside', 'PAID', reference + '-other')).status).toBe(409)
  expect(await auditCount()).toBe(1)
  expect((await read(pre)).status).toBe('APPROVED')
  expect((await decide('pre', 'PAID', reference + '-new')).status).toBe(200)
  expect((await decide('pre', 'PAID', reference + '-new')).status).toBe(409)
  expect(await auditCount()).toBe(2)
})

pg('failure in audit after rejecting a claim rolls back decision and releases it once on retry', async () => {
  failAudit = true
  expect((await decide('pre', 'REJECTED')).status).toBe(500)
  const unchanged = await read(pre)
  expect(unchanged.status).toBe('APPROVED')
  expect(unchanged.zeroClaimKey).toBeNull()
  expect(unchanged.claims).toHaveLength(1)
  expect(await auditCount()).toBe(0)
  expect((await decide('pre', 'REJECTED')).status).toBe(200)
  const rejected = await read(pre)
  expect(rejected.status).toBe('REJECTED')
  expect(rejected.zeroClaimKey).toBeNull()
  expect(rejected.claims).toHaveLength(0)
  expect(await auditCount()).toBe(1)
})


pg('zero-dollar request retains its unique marker on failure and releases it only on rejection commit', async () => {
  await raw.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequestId: pre } })
  await raw.learningCohortRefundRequest.update({ where: { id: pre }, data: { status: 'REQUESTED', dueCents: 0, zeroClaimKey: tag + '-zero' } })
  failAudit = true
  expect((await decide('pre', 'REJECTED')).status).toBe(500)
  expect(await read(pre)).toMatchObject({ status: 'REQUESTED', dueCents: 0, zeroClaimKey: tag + '-zero', claims: [] })
  expect(await auditCount()).toBe(0)
  expect((await decide('pre', 'REJECTED')).status).toBe(200)
  expect(await read(pre)).toMatchObject({ status: 'REJECTED', dueCents: 0, zeroClaimKey: null, claims: [] })
  expect(await auditCount()).toBe(1)
})


pg('administrator role revoked during scope wait cannot settle the refund', async () => {
  let pending!: ReturnType<typeof decide>
  await rival.$transaction(async tx => {
    await lockRefundActivationScope(tx, p, a)
    pending = decide('pre', 'PAID')
    await waitForAdvisory(tx, 1)
    await tx.user.update({ where: { id: admin }, data: { role: 'STUDENT' } })
  }, { isolationLevel: 'ReadCommitted', timeout: 10000 })
  expect((await pending).status).toBe(403)
  expect(await read(pre)).toMatchObject({ status: 'APPROVED', payoutReference: null, claims: [{ paymentId: p1 }] })
  expect(await auditCount()).toBe(0)
  await raw.user.update({ where: { id: admin }, data: { role: 'ADMIN' } })
  expect((await decide('pre', 'PAID')).status).toBe(200)
  expect(await auditCount()).toBe(1)
})


pg('real payout route and direct enrollment activation share the same scope lock', async () => {
  await raw.enrollment.create({ data: { id: directEnrollment, userId: a, programId: p, status: 'PENDING_PAYMENT' } })
  await raw.payment.update({ where: { id: p1 }, data: { enrollmentId: directEnrollment } })
  await raw.payment.create({ data: { id: directPayment, userId: a, enrollmentId: directEnrollment,
    invoiceNo: directPayment, receiptNo: directPayment + '-receipt', purpose: 'TUITION', description: 'Synthetic fresh net tuition',
    amount: 100, amountCents: 10000, status: 'PAID', method: 'CASH', paidAt: new Date() } })
  let readyToCompete!: () => void, release!: () => void
  const acquired = new Promise<void>(resolve => { readyToCompete = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  activationGate = async () => { readyToCompete(); await gate }
  const activate = markInvoicePaid(directPayment, 'CASH', { actor: { name: 'Synthetic' } })
  let payout: ReturnType<typeof decide> | null = null
  try {
    await Promise.race([acquired, new Promise<never>((_, reject) => setTimeout(() => reject(Error('Activation did not acquire scope lock')), 3000))])
    payout = decide('pre', 'PAID')
    await rival.$transaction(tx => waitForAdvisory(tx, 1), { timeout: 7500 })
  } finally { release() }
  expect((await activate).ok).toBe(true)
  expect((await payout!).status).toBe(200)
  expect((await raw.enrollment.findUniqueOrThrow({ where: { id: directEnrollment } })).status).toBe('PENDING_PAYMENT')
  expect(await raw.enrollmentRulesSnapshot.count({ where: { enrollmentId: directEnrollment } })).toBe(0)
  expect((await markInvoicePaid(directPayment, 'CASH', { actor: { name: 'Synthetic' } })).ok).toBe(true)
  expect((await raw.enrollment.findUniqueOrThrow({ where: { id: directEnrollment } })).status).toBe('ACTIVE')
  expect(await raw.enrollmentRulesSnapshot.count({ where: { enrollmentId: directEnrollment } })).toBe(1)
})

// Create-route acceptance uses a distinct program/user pair from both payout
// fixtures, not a simulated payment or a bypass of the actual POST.
const createAdmission = tag + '-create-admission'
const createPayment = tag + '-create-receipt'
async function createDraftAdmission() {
  await raw.admissionApplication.create({ data: {
    id: createAdmission, reference: createAdmission, fullName: 'Synthetic', email: a + '@example.invalid',
    phone: '000', country: 'TEST', education: 'HIGH_SCHOOL', program: q, programId: q, userId: a,
    status: 'AWAITING_TUITION', studyModeChoice: 'HUMAN_LECTURER',
  } })
}
const requestRefund = () => POST(new NextRequest('https://example.invalid/api/learning-cohorts/pre-cohort-refunds', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'refund', programId: q, admissionId: createAdmission, reason: 'Synthetic refund' }),
}))
async function cleanupCreateFixture() {
  const rows = await raw.learningCohortRefundRequest.findMany({ where: { programId: q, userId: a, admissionId: createAdmission }, select: { id: true } })
  const ids = rows.map(row => row.id)
  await raw.auditLog.deleteMany({ where: { entity: 'LearningCohortRefundRequest', entityId: { in: ids } } })
  await raw.learningCohortRefundRequest.deleteMany({ where: { id: { in: ids } } })
  await raw.payment.deleteMany({ where: { id: createPayment } })
  await raw.admissionApplication.deleteMany({ where: { id: createAdmission } })
}
pg('a zero-claim request blocks a later paid receipt until rejection, then one full refund is allowed', async () => {
  await createDraftAdmission()
  try {
    const first = await requestRefund()
    expect(first.status).toBe(201)
    const { refund: zero } = await first.json()
    expect(zero.dueCents).toBe(0)
    await raw.payment.create({ data: { id: createPayment, userId: a, admissionId: createAdmission, purpose: 'TUITION',
      status: 'PAID', amount: 100, amountCents: 10000, currency: 'USD', invoiceNo: createPayment, receiptNo: createPayment + '-receipt', paidAt: new Date(), description: 'Synthetic receipt' } })
    expect((await requestRefund()).status).toBe(409)
    const decision = (value: 'APPROVED' | 'REJECTED') => POST(new NextRequest('https://example.invalid/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'settleRefund', programId: q, refundId: zero.id, decision: value, reason: 'Synthetic decision' }),
    }))
    expect((await decision('APPROVED')).status).toBe(200)
    expect((await requestRefund()).status).toBe(409)
    expect(await raw.learningCohortRefundRequest.count({ where: { programId: q, userId: a, admissionId: createAdmission } })).toBe(1)
    expect((await decision('REJECTED')).status).toBe(200)
    const second = await requestRefund()
    expect(second.status).toBe(201)
    const { refund: positive } = await second.json()
    expect(positive.dueCents).toBe(10000)
    expect((await read(positive.id)).claims.map(row => row.paymentId)).toEqual([createPayment])
    expect((await raw.payment.findUniqueOrThrow({where:{id:createPayment}})).status).toBe('PAID')
    expect((await requestRefund()).status).toBe(409)
  } finally { await cleanupCreateFixture() }
})
pg('pre-cohort create rejects an administrator whose current authority was revoked', async () => {
  await createDraftAdmission()
  try {
    await raw.user.update({ where: { id: admin }, data: { role: 'STUDENT' } })
    expect((await requestRefund()).status).toBe(403)
    expect(await raw.learningCohortRefundRequest.count({ where: { programId: q, userId: a, admissionId: createAdmission } })).toBe(0)
  } finally {
    await raw.user.update({ where: { id: admin }, data: { role: 'ADMIN' } })
    await cleanupCreateFixture()
  }
})

const scopeEnrollment = tag + '-creation-scope-enrollment'
const scopePayment = tag + '-creation-scope-payment'
async function prepareScopeActivation() {
  await createDraftAdmission()
  await raw.enrollment.create({ data: { id: scopeEnrollment, userId: a, programId: q, status: 'PENDING_PAYMENT' } })
  await raw.payment.create({ data: { id: scopePayment, userId: a, enrollmentId: scopeEnrollment, invoiceNo: scopePayment,
    receiptNo: scopePayment+'-receipt', purpose: 'TUITION', description: 'Synthetic direct receipt', amount:100, amountCents:10000,
    status:'PAID', method:'CASH', paidAt:new Date() } })
}
async function cleanupScopeActivation(){
  await cleanupCreateFixture()
  await raw.auditLog.deleteMany({where:{entityId:{in:[scopeEnrollment,scopePayment]}}})
  await raw.notification.deleteMany({where:{userId:a}})
  await raw.payment.deleteMany({where:{id:scopePayment}})
  await raw.enrollment.deleteMany({where:{id:scopeEnrollment}})
}
const activateCreationScope = () => markInvoicePaid(scopePayment, 'CASH', {actor:{name:'Synthetic'}})
pg('pre-cohort creation does not wait on a competing shared scope lock', async()=>{
 await createDraftAdmission()
 try {
   await rival.$transaction(async tx=>{
     await lockRefundActivationScope(tx,q,a)
     expect((await requestRefund()).status).toBe(409)
     expect(await raw.learningCohortRefundRequest.count({where:{programId:q,userId:a,admissionId:createAdmission}})).toBe(0)
   },{isolationLevel:'ReadCommitted',timeout:10000})
   expect((await requestRefund()).status).toBe(201)
 } finally {await cleanupCreateFixture()}
})
pg('existing PENDING enrollment activated after the creation snapshot cannot be refunded by an old snapshot',async()=>{
 await prepareScopeActivation()
 try {
   beforeCreateTry=async()=>{
     expect((await activateCreationScope()).ok).toBe(true)
     expect((await raw.enrollment.findUniqueOrThrow({where:{id:scopeEnrollment}})).status).toBe('ACTIVE')
   }
   expect((await requestRefund()).status).toBe(409)
   expect(beforeCreateTry).toBeUndefined()
   expect(await raw.learningCohortRefundRequest.count({where:{programId:q,userId:a,admissionId:createAdmission}})).toBe(0)
   expect((await requestRefund()).status).toBe(409)
 } finally {await cleanupScopeActivation()}
})
pg('real direct activation waits for pre-cohort creation and respects its new pending blocker',async()=>{
 await prepareScopeActivation()
 let activation:ReturnType<typeof activateCreationScope>|undefined
 try {
   afterCreateTry=async()=>{
     activation=activateCreationScope()
     await rival.$transaction(tx=>waitForAdvisory(tx,1),{timeout:7500})
   }
   const response=await requestRefund();expect(response.status).toBe(201)
   expect(activation).toBeDefined();expect((await activation!).ok).toBe(true)
   expect((await raw.enrollment.findUniqueOrThrow({where:{id:scopeEnrollment}})).status).toBe('PENDING_PAYMENT')
   const {refund}=await response.json();expect(refund.dueCents).toBe(0)
   const reject=await POST(new NextRequest('https://example.invalid/api/learning-cohorts/pre-cohort-refunds',{method:'POST',body:JSON.stringify({action:'settleRefund',programId:q,refundId:refund.id,decision:'REJECTED',reason:'Synthetic'})}))
   expect(reject.status).toBe(200)
   expect((await activateCreationScope()).ok).toBe(true)
   expect((await raw.enrollment.findUniqueOrThrow({where:{id:scopeEnrollment}})).status).toBe('ACTIVE')
 } finally {if(activation)await activation.catch(()=>{});await cleanupScopeActivation()}
})

const requestCohortRefund = (kind: 'admission' | 'enrollment' = 'admission') => PATCH(new NextRequest('https://example.invalid/api/learning-cohorts', {
  method: 'PATCH', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action: 'refund', cohortId: cohort, revision: 1,
    ...(kind === 'admission' ? { admissionId: createAdmission } : { enrollmentId: scopeEnrollment }), reason: 'Synthetic cohort refund' }),
}))
const rejectCohortRequest = (refundId: string) => PATCH(new NextRequest('https://example.invalid/api/learning-cohorts', {
  method: 'PATCH', body: JSON.stringify({ action: 'settleRefund', cohortId: cohort, revision: 1, refundId, decision: 'REJECTED', reason: 'Synthetic rejection' }),
}))
const rejectPreRequest = (refundId: string) => POST(new NextRequest('https://example.invalid/api/learning-cohorts/pre-cohort-refunds', {
  method:'POST', body:JSON.stringify({action:'settleRefund',programId:q,refundId,decision:'REJECTED',reason:'Synthetic rejection'}),
}))
const createdRequests = () => raw.learningCohortRefundRequest.findMany({where:{programId:q,userId:a,admissionId:createAdmission}})
async function prepareReleasedWaiting() {
  await createDraftAdmission()
  const releasedAt = new Date(Date.now()-1000)
  await raw.learningWaitingRegistration.create({data:{admissionId:createAdmission,programId:q,userId:a,releasedAt}})
  await raw.learningCohortWaitingHistory.create({data:{cohortId:cohort,admissionId:createAdmission,releasedAt}})
}
async function cleanupCohortCreate(hasEnrollment=false) {
  await raw.auditLog.deleteMany({where:{entityId:cohort,action:'LEARNING_COHORT_REFUND_REQUESTED',OR:[{details:{contains:createAdmission}},{details:{contains:scopeEnrollment}}]}})
  await raw.learningWaitingRegistration.deleteMany({where:{admissionId:createAdmission}})
  if(hasEnrollment)await cleanupScopeActivation()
  else await cleanupCreateFixture()
}
pg('released waiting zero and later paid receipt cannot bypass the pending request across both real creation routes',async()=>{
  await prepareReleasedWaiting()
  try {
    const first=await requestRefund();expect(first.status).toBe(201)
    const {refund:zero}=await first.json()
    expect(zero.dueCents).toBe(0)
    expect((await requestCohortRefund()).status).toBe(409)
    await raw.payment.create({data:{id:createPayment,userId:a,admissionId:createAdmission,purpose:'TUITION',status:'PAID',amount:100,amountCents:10000,currency:'USD',
      invoiceNo:createPayment,receiptNo:createPayment+'-receipt',paidAt:new Date(),description:'Synthetic receipt'}})
    expect((await requestCohortRefund()).status).toBe(409)
    expect((await createdRequests()).map(row=>row.id)).toEqual([zero.id])
    expect((await rejectPreRequest(zero.id)).status).toBe(200)
    const second=await requestCohortRefund();expect(second.status).toBe(200)
    const {refund}=await second.json();expect(refund.dueCents).toBe(10000)
    expect((await read(refund.id)).claims.map(row=>row.paymentId)).toEqual([createPayment])
    expect((await requestRefund()).status).toBe(409)
    expect((await rejectCohortRequest(refund.id)).status).toBe(200)
    expect(await raw.learningCohortRefundPaymentClaim.count({where:{paymentId:createPayment}})).toBe(0)
    expect((await raw.payment.findUniqueOrThrow({where:{id:createPayment}})).status).toBe('PAID')
    expect((await raw.learningCohort.findUniqueOrThrow({where:{id:cohort}})).revision).toBe(1)
    expect(await raw.enrollment.count({where:{programId:q,userId:a}})).toBe(0)
  } finally {await cleanupCohortCreate()}
})
pg('both cohort target kinds refuse a competing scope and preserve no new refund',async()=>{
  await prepareScopeActivation()
  await raw.learningCohortMember.create({data:{cohortId:cohort,enrollmentId:scopeEnrollment}})
  await raw.learningWaitingRegistration.create({data:{admissionId:createAdmission,userId:a,programId:q,cohortId:cohort}})
  try {
    await rival.$transaction(async tx=>{
      await lockRefundActivationScope(tx,q,a)
      expect((await requestCohortRefund('admission')).status).toBe(409)
      expect((await requestCohortRefund('enrollment')).status).toBe(409)
      expect(await createdRequests()).toHaveLength(0)
    },{isolationLevel:'ReadCommitted',timeout:10000})
    const response=await requestCohortRefund('enrollment');expect(response.status).toBe(200)
    const {refund}=await response.json()
    expect(refund.enrollmentId).toBe(scopeEnrollment)
    expect(refund.paymentIds).toEqual([scopePayment])
  } finally {await cleanupCohortCreate(true)}
})
pg('cohort refund rejects an existing enrollment activated after its old snapshot',async()=>{
  await prepareScopeActivation()
  await raw.learningCohortMember.create({data:{cohortId:cohort,enrollmentId:scopeEnrollment}})
  try {
    beforeCreateTry=async()=>{
      expect((await activateCreationScope()).ok).toBe(true)
      expect((await raw.enrollment.findUniqueOrThrow({where:{id:scopeEnrollment}})).status).toBe('ACTIVE')
    }
    expect((await requestCohortRefund('enrollment')).status).toBe(409)
    expect(beforeCreateTry).toBeUndefined()
    expect(await createdRequests()).toHaveLength(0)
    expect((await requestCohortRefund('enrollment')).status).toBe(409)
  } finally {await cleanupCohortCreate(true)}
})
pg('cohort creation blocks real direct activation until a new refund is rejected',async()=>{
  await prepareScopeActivation()
  await raw.learningCohortMember.create({data:{cohortId:cohort,enrollmentId:scopeEnrollment}})
  let activation:ReturnType<typeof activateCreationScope>|undefined
  try {
    afterCreateTry=async()=>{
      activation=activateCreationScope()
      await rival.$transaction(tx=>waitForAdvisory(tx,1),{timeout:7500})
    }
    const response=await requestCohortRefund('enrollment');expect(response.status).toBe(200)
    expect(activation).toBeDefined();expect((await activation!).ok).toBe(true)
    expect((await raw.enrollment.findUniqueOrThrow({where:{id:scopeEnrollment}})).status).toBe('PENDING_PAYMENT')
    const {refund}=await response.json();expect(refund.paymentIds).toEqual([scopePayment])
    expect((await rejectCohortRequest(refund.id)).status).toBe(200)
    expect((await activateCreationScope()).ok).toBe(true)
    expect((await raw.enrollment.findUniqueOrThrow({where:{id:scopeEnrollment}})).status).toBe('ACTIVE')
  } finally {if(activation)await activation.catch(()=>{});await cleanupCohortCreate(true)}
})

pg('old cohort snapshot cannot create a second zero refund after real pre-cohort commit',async()=>{
  await prepareReleasedWaiting()
  try {
    beforeCreateTry=async()=>{
      expect((await requestRefund()).status).toBe(201)
    }
    expect((await requestCohortRefund()).status).toBe(409)
    expect(beforeCreateTry).toBeUndefined()
    const rows=await createdRequests()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({cohortId:null,dueCents:0,status:'REQUESTED'})
    expect((await requestCohortRefund()).status).toBe(409)
  } finally {await cleanupCohortCreate()}
})

pg('official cohort eligibility follows actual pending requests and rejection across all four surfaces',async()=>{
  const memberCurrent=tag+'-member-current',waitingCurrent=tag+'-waiting-current'
  const waitingAdmission=tag+'-second-waiting-admission'
  const releasedAt=new Date(Date.now()-1000)
  const patch=(cohortId:string,body:Record<string,unknown>)=>PATCH(new NextRequest('https://example.invalid/api/learning-cohorts',{method:'PATCH',body:JSON.stringify({cohortId,revision:1,reason:'Synthetic',...body})}))
  const check=async(memberEligible:boolean,waitingEligible:boolean)=>{
    const res=await GET(new NextRequest('https://example.invalid/api/learning-cohorts?programId='+q))
    expect(res.status).toBe(200)
    const {cohorts}=await res.json()
    const m=cohorts.find((row:{id:string})=>row.id===memberCurrent)
    const w=cohorts.find((row:{id:string})=>row.id===waitingCurrent)
    const historical=cohorts.find((row:{id:string})=>row.id===cohort)
    expect(m.members.find((row:{enrollmentId:string})=>row.enrollmentId===scopeEnrollment).canRequestRefund).toBe(memberEligible)
    expect(w.waiting.find((row:{admissionId:string})=>row.admissionId===waitingAdmission).canRequestRefund).toBe(waitingEligible)
    expect(historical.releasedMembers.find((row:{enrollmentId:string})=>row.enrollmentId===scopeEnrollment).canRequestRefund).toBe(memberEligible)
    expect(historical.releasedWaiting.find((row:{admissionId:string})=>row.admissionId===waitingAdmission).canRequestRefund).toBe(waitingEligible)
  }
  let insideChanged=false
  try{
    await prepareScopeActivation()
    await raw.learningCohort.createMany({data:[memberCurrent,waitingCurrent].map(id=>({id,programId:q,title:id,status:'COLLECTING',planRevision:1,revision:1,startPolicy:'MANUAL'}))})
    await raw.learningCohortMember.createMany({data:[{cohortId:memberCurrent,enrollmentId:scopeEnrollment},{cohortId:cohort,enrollmentId:scopeEnrollment,releasedAt}]})
    await raw.admissionApplication.create({data:{id:waitingAdmission,reference:waitingAdmission,program:q,programId:q,userId:b,fullName:'Synthetic',email:b+'@example.invalid',phone:'000',country:'TEST',education:'HIGH_SCHOOL',status:'AWAITING_TUITION',studyModeChoice:'HUMAN_LECTURER'}})
    await raw.learningWaitingRegistration.create({data:{admissionId:waitingAdmission,userId:b,programId:q,cohortId:waitingCurrent}})
    await raw.learningCohortWaitingHistory.create({data:{cohortId:cohort,admissionId:waitingAdmission,releasedAt}})
    await raw.learningCohortRefundRequest.update({where:{id:inside},data:{status:'REJECTED'}})
    insideChanged=true
    await raw.learningCohortRefundPaymentClaim.deleteMany({where:{refundRequestId:inside}})
    // The existing pending request for a different program must not hide a.
    await check(true,true)
    const first=await patch(memberCurrent,{action:'refund',enrollmentId:scopeEnrollment})
    expect(first.status).toBe(200)
    const {refund:memberRefund}=await first.json()
    await check(false,true)
    const second=await patch(waitingCurrent,{action:'refund',admissionId:waitingAdmission})
    expect(second.status).toBe(200)
    const {refund:waitingRefund}=await second.json()
    await check(false,false)
    expect((await patch(waitingCurrent,{action:'settleRefund',refundId:waitingRefund.id,decision:'APPROVED'})).status).toBe(200)
    await check(false,false)
    expect((await patch(memberCurrent,{action:'settleRefund',refundId:memberRefund.id,decision:'REJECTED'})).status).toBe(200)
    await check(true,false)
    expect((await patch(waitingCurrent,{action:'settleRefund',refundId:waitingRefund.id,decision:'REJECTED'})).status).toBe(200)
    await check(true,true)
    expect((await raw.payment.findUniqueOrThrow({where:{id:scopePayment}})).status).toBe('PAID')
  }finally{
    const rows=await raw.learningCohortRefundRequest.findMany({where:{cohortId:{in:[memberCurrent,waitingCurrent]}},select:{id:true}})
    await raw.auditLog.deleteMany({where:{entityId:{in:[memberCurrent,waitingCurrent,...rows.map(row=>row.id)]}}})
    await raw.learningCohortRefundRequest.deleteMany({where:{cohortId:{in:[memberCurrent,waitingCurrent]}}})
    await raw.learningWaitingRegistration.deleteMany({where:{admissionId:waitingAdmission}})
    await raw.admissionApplication.deleteMany({where:{id:waitingAdmission}})
    await raw.learningCohort.deleteMany({where:{id:{in:[memberCurrent,waitingCurrent]}}})
    await cleanupScopeActivation()
    if(insideChanged){
      await raw.learningCohortRefundPaymentClaim.deleteMany({where:{refundRequestId:inside}})
      await raw.learningCohortRefundRequest.update({where:{id:inside},data:{status:'APPROVED'}})
      await raw.learningCohortRefundPaymentClaim.create({data:{refundRequestId:inside,paymentId:p2,amountCents:100}})
    }
  }
})
