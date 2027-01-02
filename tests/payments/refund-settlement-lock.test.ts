/// <reference types="bun-types" />
import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const actor = { id: 'admin', name: 'QA', role: 'ADMIN' }
const programId = 'program', cohortId = 'cohort', userId = 'student'
let row: { id: string; programId: string; userId: string; cohortId: string | null; status: string; dueCents: number; currency: string; claims: { paymentId: string; amountCents: number; currency: string }[] }
let ownerCommitted = false, revokeWhileWaiting = false, revoked = false, updates = 0, audits = 0, isolation: string | undefined
const locks: string[] = []
const db: any = {
  $queryRaw: async (strings: TemplateStringsArray, ...values: string[]) => {
    const sql = strings.join('?')
    if (sql.includes('FROM "User"') && sql.includes('FOR SHARE NOWAIT')) return [{ id: actor.id }]
    if (!sql.includes('pg_advisory_xact_lock')) throw Error('Unexpected fixture SQL')
    locks.push(values[0])
    if (String(values[0]).startsWith('refund-activation:v1:') && revokeWhileWaiting) revoked = true
    // Model a legitimately competing payout committing before this waiter
    // obtains the global reference lock. The following query must see it.
    if (String(values[0]).startsWith('refund-payout-reference:v1:')) ownerCommitted = true
    return [{ acquired: 1 }]
  },
  $transaction: async (work: any, options: any) => {
    isolation = options?.isolationLevel
    return work(db)
  },
  user: { findUnique: async () => ({ id: actor.id, role: revoked ? 'STUDENT' : 'ADMIN', status: 'ACTIVE' }) },
  learningCohortRefundRequest: {
    findFirst: async () => ({ ...row }),
    findUnique: async () => ownerCommitted ? { id: 'different-refund' } : null,
    updateMany: async () => { updates++; return { count: 1 } },
    findMany: async () => [],
  },
  learningCohort: {
    findFirst: async () => ({ id: cohortId, programId, revision: 1 }),
    findUniqueOrThrow: async () => ({ id: cohortId, programId, revision: 1 }),
  },
  auditLog: { findMany: async () => [], create: async () => { audits++; return {} } },
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const { POST } = await import('@/app/api/learning-cohorts/pre-cohort-refunds/route')
const { PATCH } = await import('@/app/api/learning-cohorts/route')
beforeEach(() => {
  row = { id: 'refund', programId, userId, cohortId: null, status: 'APPROVED', dueCents: 100, currency: 'USD',
    claims: [{ paymentId: 'payment', amountCents: 100, currency: 'USD' }] }
  ownerCommitted = false; revokeWhileWaiting = false; revoked = false; updates = 0; audits = 0; isolation = undefined; locks.splice(0)
})
for (const kind of ['pre', 'cohort'] as const) {
  test(`${kind} payout sees the competing reference owner after acquiring the shared locks`, async () => {
    row.cohortId = kind === 'cohort' ? cohortId : null
    const body = { programId, cohortId, refundId: row.id, action: 'settleRefund', revision: 1, decision: 'PAID',
      reason: 'Synthetic payout confirmation', payoutReference: '  synthetic-ref  ', paidCents: 100, currency: 'USD' }
    const req = new NextRequest('https://example.invalid/api/learning-cohorts', { method: kind === 'pre' ? 'POST' : 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(kind === 'pre' ? { programId, refundId: row.id, action: body.action, decision: body.decision, reason: body.reason,
        payoutReference: body.payoutReference, paidCents: body.paidCents, currency: body.currency } :
        { cohortId, revision: 1, refundId: row.id, action: body.action, decision: body.decision, reason: body.reason,
          payoutReference: body.payoutReference, paidCents: body.paidCents, currency: body.currency }),
    })
    const response = await (kind === 'pre' ? POST(req) : PATCH(req))
    expect(response.status).toBe(409)
    expect(locks).toEqual(['refund-activation:v1:' + JSON.stringify([programId, userId]), 'refund-payout-reference:v1:synthetic-ref'])
    expect(isolation).toBe('ReadCommitted')
    expect(updates).toBe(0)
    expect(audits).toBe(0)
  })
}


for (const kind of ['pre', 'cohort'] as const) {
  test(`${kind} queued refund decision cannot use an administrator role revoked while waiting`, async () => {
    row.cohortId = kind === 'cohort' ? cohortId : null
    row.status = 'REQUESTED'
    revokeWhileWaiting = true
    const payload = { refundId: row.id, action: 'settleRefund', decision: 'APPROVED', reason: 'Synthetic approval' }
    const req = new NextRequest('https://example.invalid/api/learning-cohorts', { method: kind === 'pre' ? 'POST' : 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(kind === 'pre' ? { ...payload, programId } : { ...payload, cohortId, revision: 1 }),
    })
    const response = await (kind === 'pre' ? POST(req) : PATCH(req))
    expect(response.status).toBe(403)
    expect(updates).toBe(0)
    expect(audits).toBe(0)
  })
}
