/// <reference types="bun-types" />
import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const programId = 'qa-program', userId = 'qa-student', admissionId = 'qa-admission'
const cohortId = 'qa-cohort'
const actor = { id: 'qa-admin', role: 'ADMIN', name: 'QA' }
const app = { id: admissionId, programId, userId, status: 'AWAITING_TUITION', studyModeChoice: 'HUMAN_LECTURER', deferredStudyProgramId: null, learningWaitingRegistration: null, enrollment: null, scholarshipFull: false, programRef: { price: 500 } }
const receipt = { id: 'qa-receipt', purpose: 'TUITION', status: 'PAID', amount: 500, amountCents: 50000, currency: 'USD', paidAt: new Date('2026-12-01T10:00:00Z'), receiptNo: 'qa-receipt-number', admissionId, enrollmentId: null, userId }
let pending: { programId: string; userId: string; status: string }[] = []
let writes: { refund: number; claims: number; audit: number } = { refund: 0, claims: 0, audit: 0 }
let adminValid = true, acquired = true, changedIdentity = false, mutateIdentity = false
const queries: {sql:string; values:unknown[]}[]=[]
const db: any = {
  $transaction: async (work: (tx: any) => Promise<unknown>) => work(db),
  $queryRaw: async (strings:TemplateStringsArray,...values:unknown[]) => {
    const sql=strings.join('?');queries.push({sql,values})
    if(sql.includes('pg_try_advisory_xact_lock')) { if(mutateIdentity)changedIdentity=true;return [{acquired}] }
    return [{ id: actor.id }]
  },
  user: { findUnique: async () => ({ role: adminValid ? 'ADMIN' : 'STUDENT', status: 'ACTIVE' }), findMany: async () => [] },
  admissionApplication: { findFirst: async () => ({ ...app, userId:changedIdentity?'qa-different':userId, payments: [receipt] }) },
  enrollment: { findMany: async () => [] },
  learningCohort: {
    findFirst: async () => ({ id: cohortId, programId, revision: 1, status: 'COLLECTING', activatedAt: null, plan: { supervisorId: 'supervisor', program: { titleAr: 'QA' } } }),
    findUniqueOrThrow: async () => ({ id: cohortId, programId, revision: 1 }),
  },
  learningWaitingRegistration: { findFirst: async () => ({ admissionId, userId: changedIdentity ? 'qa-different' : userId, cohortId, programId, activatedAt: null, releasedAt: null }) },
  learningCohortWaitingHistory: { findUnique: async () => null },
  tuitionInstallmentAppeal: { findFirst: async () => null },
  learningCohortRefundPaymentClaim: { findMany: async () => [], findFirst: async () => null, createMany: async () => { writes.claims++; return {count: 1} } },
  learningCohortRefundRequest: {
    findMany: async ({ where }: any) => pending.filter(row => row.programId === where.programId && where.userId.in.includes(row.userId) && where.status.in.includes(row.status)).map(({userId}) => ({userId})),
    findUnique: async () => null,
    create: async () => { writes.refund++; return {id: 'qa-refund', status: 'REQUESTED'} },
  },
  auditLog: { create: async () => { writes.audit++; return {} } },
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const { POST } = await import('@/app/api/learning-cohorts/pre-cohort-refunds/route')
const { PATCH } = await import('@/app/api/learning-cohorts/route')
const request = () => POST(new NextRequest('https://example.invalid/api/learning-cohorts/pre-cohort-refunds', {method: 'POST', body: JSON.stringify({ action: 'refund', programId, admissionId, reason: 'Synthetic request' })}))
beforeEach(() => { pending = []; writes = {refund:0, claims:0, audit:0}; adminValid = true;acquired=true;mutateIdentity=false;changedIdentity=false;queries.splice(0) })
for (const status of ['REQUESTED', 'APPROVED']) {
  test(`a ${status} zero-claim refund cannot be bypassed by a later paid receipt`, async () => {
    pending = [{programId,userId,status}]
    const res = await request()
    expect(res.status).toBe(409)
    expect(writes).toEqual({refund:0,claims:0,audit:0})
  })
}
test('rejected or other-program requests do not block a newly eligible refund', async () => {
  pending = [{programId,userId,status:'REJECTED'},{programId:'other',userId,status:'REQUESTED'},{programId,userId:'other',status:'APPROVED'}]
  const res = await request()
  expect(res.status).toBe(201)
  expect((await res.json()).refund.dueCents).toBe(50000)
  expect(writes).toEqual({refund:1,claims:1,audit:1})
})
test('a revoked administrator cannot create a refund with an old session', async () => {
  adminValid = false
  const res = await request()
  expect(res.status).toBe(403)
  expect(writes).toEqual({refund:0,claims:0,audit:0})
})

test('pre-cohort creation fails closed without waiting for a competing activation scope',async()=>{
 acquired=false
 expect((await request()).status).toBe(409)
 expect(writes).toEqual({refund:0,claims:0,audit:0})
 expect(queries).toHaveLength(1)
 expect(queries[0].values).toEqual(['refund-activation:v1:'+JSON.stringify([programId,userId])])
})
test('pre-cohort creation locks the exact scope including PENDING before financial reads',async()=>{
 expect((await request()).status).toBe(201)
 expect(queries[0].sql).toContain('pg_try_advisory_xact_lock')
 const enrollment=queries.find(q=>q.sql.includes('FROM "Enrollment"'))!
 expect(enrollment.sql).toContain('FOR UPDATE')
 expect(enrollment.sql).not.toContain('status')
 expect(enrollment.values).toEqual([userId,programId])
})
test('identity changed after choosing the scope is refused, never moved to another scope',async()=>{
 mutateIdentity=true
 expect((await request()).status).toBe(409)
 expect(writes).toEqual({refund:0,claims:0,audit:0})
})

const cohortRequest = () => PATCH(new NextRequest('https://example.invalid/api/learning-cohorts', {method:'PATCH',body:JSON.stringify({action:'refund',cohortId,revision:1,admissionId,reason:'Synthetic request'})}))
for (const status of ['REQUESTED','APPROVED']) {
  test(`cohort request cannot bypass a ${status} refund on the same student and program`, async()=>{
    pending=[{programId,userId,status}]
    expect((await cohortRequest()).status).toBe(409)
    expect(writes).toEqual({refund:0,claims:0,audit:0})
  })
}
test('cohort refund fails immediately on competing activation scope', async()=>{
  acquired=false
  expect((await cohortRequest()).status).toBe(409)
  expect(writes).toEqual({refund:0,claims:0,audit:0})
  expect(queries).toHaveLength(1)
  expect(queries[0].values).toEqual(['refund-activation:v1:'+JSON.stringify([programId,userId])])
})
test('cohort refund locks cohort before existing enrollment and keeps exact scope', async()=>{
  expect((await cohortRequest()).status).toBe(200)
  expect(queries[0].sql).toContain('pg_try_advisory_xact_lock')
  expect(queries[1].sql).toContain('FROM "LearningCohort"')
  expect(queries[1].sql).toContain('FOR UPDATE NOWAIT')
  expect(queries[1].values).toEqual([cohortId])
  expect(queries[2].sql).toContain('FROM "Enrollment"')
  expect(queries[2].sql).toContain('FOR UPDATE NOWAIT')
  expect(queries[2].sql).not.toContain('status')
  expect(queries[2].values).toEqual([userId,programId])
  expect(writes).toEqual({refund:1,claims:1,audit:1})
})
test('cohort refund cannot write after administrator authority is revoked',async()=>{
  adminValid=false
  expect((await cohortRequest()).status).toBe(403)
  expect(writes).toEqual({refund:0,claims:0,audit:0})
})
test('cohort refund refuses a changed target identity after scope selection',async()=>{
  mutateIdentity=true
  expect((await cohortRequest()).status).toBe(409)
  expect(writes).toEqual({refund:0,claims:0,audit:0})
})
