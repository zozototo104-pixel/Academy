/// <reference types="bun-types" />
import { beforeEach, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const student = { id: 'student', name: 'Synthetic', role: 'STUDENT', email: 'student@example.test' }
const origin = { id: 'original', invoiceNo: 'ORIGINAL', admissionId: 'admission-a', purpose: 'TUITION', status: 'UNPAID', amount: 320, amountCents: 32000, currency: 'USD', method: 'DIRECT_PAYMENT', provider: 'DIRECT_PAYMENT', userId: student.id, payerEmail: student.email, proofs: [], admission: { userId: student.id, email: student.email }, agent: null, enrollment: null }
const installment = { id: 'partial', invoiceNo: 'PARTIAL', admissionId: 'admission-a', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 80, amountCents: 8000, receiptNo: 'KEEP' }
let payment: any, paid: any, writes: number, external: number, settlement: number, approved: boolean, refunded: boolean, other: boolean, readCalls: any[]
const evidenceRows = new Map<string, any>()
let failEvidence = false
let settlementCode = 'TUITION_REFERENCE_ONLY'
let oldPaypalPaid = false
let readProvider = 0
const db: any = {
  auditLog: {
    findUnique: async ({ where }: any) => evidenceRows.get(where.id) || null,
    findFirst: async ({ where }: any) => [...evidenceRows.values()].find(row => row.entityId === where.entityId) || null,
    upsert: async ({ where, create }: any) => {
      if (failEvidence) throw new Error('AUDIT_WRITE_FAILED')
      if (!evidenceRows.has(where.id)) evidenceRows.set(where.id, { ...create, createdAt: new Date() })
      return evidenceRows.get(where.id)
    },
    findMany: async () => [...evidenceRows.values()],
  },
  payment: {
    findUnique: async () => payment,
    findFirst: async () => payment,
    findMany: async ({ where, distinct }: any) => {
      if (distinct) return [{ admissionId: paid.admissionId }]
      if (where?.purpose === 'TUITION_INSTALLMENT') return where.admissionId === paid.admissionId ? [paid] : []
      return [payment, paid]
    },
    count: async () => 2,
    aggregate: async ({ where }: any) => { readCalls.push(where); return { _sum: { amount: 0 } } },
    update: async () => { writes++; return payment },
    updateMany: async () => { writes++; return { count: 1 } },
  },
  admissionApplication: { findUnique: async ({ where }: any) => where.id === origin.admissionId ? { scholarshipFull: false, programRef: { price: 320 }, payments: other ? [payment] : [payment, paid] } : null },
  tuitionInstallmentAppeal: {
    findFirst: async ({ where }: any) => approved && where.admissionId === origin.admissionId ? { id: 'appeal' } : null,
    findMany: async () => approved ? [{ admissionId: origin.admissionId }] : [],
  },
  learningCohortRefundPaymentClaim: { findMany: async () => refunded ? [{ paymentId: paid.id }] : [] },
  paymentProof: {
    findUnique: async () => ({ id: 'proof', paymentId: payment.id, status: 'PENDING', declaredAmount: 240, payment }),
    updateMany: async () => { writes++; return { count: 1 } },
  },
  setting: { findMany: async () => [{ value: 'fixture' }] },
  user: { findMany: async () => [] },
}
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => student, requireAdmin: async () => ({ id: 'admin', name: 'Admin' }) }))
mock.module('@/lib/notify', () => ({ notify: async () => { writes++ }, audit: async () => { writes++ } }))
mock.module('@/lib/payments', () => ({
  getGatewayConfig: async () => ({}),
  capturePaypalOrder: async () => { external++; return { paid: true } },
  verifyExistingPaypalOrder: async () => { readProvider++; return oldPaypalPaid ? { paid: true, receipt: { amountCents: 32000, currency: 'USD' } } : { paid: false } },
  verifyStripeSessionPaid: async () => { external++; return { paid: true } },
  verifyStripeWebhook: async () => true,
}))
mock.module('@/lib/secret-crypto', () => ({ unsealSettingSecret: () => 'fixture' }))
mock.module('@/lib/usdt-verification', () => ({ verifyUsdtTransaction: async () => { external++; return { status: 'VERIFIED' } } }))
mock.module('@/lib/settle-payment', () => ({ markInvoicePaid: async () => { settlement++; return { ok: false, code: settlementCode } } }))
const manual = await import('@/app/api/admin/payments/route')
const proof = await import('@/app/api/admin/payments/proofs/[id]/route')
const usdt = await import('@/app/api/payments/usdt/verify/route')
const verify = await import('@/app/api/payments/verify-session/route')
const webhook = await import('@/app/api/payments/webhook/stripe/route')
const { readTuitionCollectionBalance } = await import('@/lib/tuition-collection')
function json(path: string, method: string, body: any) {
  return new NextRequest('http://localhost' + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}
beforeEach(() => {
  payment = { ...origin }; paid = { ...installment }; writes = external = settlement = 0
  approved = true; refunded = other = failEvidence = oldPaypalPaid = false; readProvider = 0; settlementCode = 'TUITION_REFERENCE_ONLY'; readCalls = []; evidenceRows.clear()
})
test('manual confirmation refuses original BEFORE updating evidence, even with valid evidence', async () => {
  const res = await manual.PATCH(json('/api/admin/payments', 'PATCH', { id: 'original', approvalReference: 'reference-123', approvalNote: 'دليل حقيقي اصطناعي' }))
  expect(res.status).toBe(409); expect((await res.json()).code).toBe('TUITION_REFERENCE_ONLY')
  expect(writes).toBe(0); expect(settlement).toBe(0)
})
test('explicit underpayment confirmation cannot settle the original reference', async () => {
  const res = await proof.PATCH(json('/api/admin/payments/proofs/proof', 'PATCH', { action: 'ACCEPT', confirmUnderpayment: true }), { params: Promise.resolve({ id: 'proof' }) })
  expect(res.status).toBe(409); expect((await res.json()).code).toBe('TUITION_REFERENCE_ONLY')
  expect(writes).toBe(0); expect(settlement).toBe(0)
})
test('USDT and PayPal capture do not contact external providers for a reference', async () => {
  payment = { ...origin, method: 'USDT', provider: 'USDT' }
  const u = await usdt.POST(json('/api/payments/usdt/verify', 'POST', { paymentId: 'original', txHash: 'fixture' }))
  expect(u.status).toBe(409)
  payment = { ...origin, provider: 'PAYPAL', providerRef: 'fixture' }
  const v = await verify.GET(new NextRequest('http://localhost/api/payments/verify-session?invoiceNo=ORIGINAL'))
  expect(v.status).toBe(409); expect(external).toBe(0); expect(readProvider).toBe(1); expect(writes).toBe(0); expect(settlement).toBe(0)
})
test('already captured PayPal is read but never captured again, and preserved once', async () => {
  payment = { ...origin, provider: 'PAYPAL', providerRef: 'old-order' }
  oldPaypalPaid = true
  for (let n = 0; n < 2; n++) {
    const res = await verify.GET(new NextRequest('http://localhost/api/payments/verify-session?invoiceNo=ORIGINAL'))
    expect(res.status).toBe(409)
    expect((await res.json()).reconciliationRequired).toBe(true)
  }
  expect(external).toBe(0); expect(readProvider).toBe(1); expect(settlement).toBe(0); expect(evidenceRows.size).toBe(1)
  expect(JSON.parse([...evidenceRows.values()][0].details)).toMatchObject({ provider: 'PAYPAL', sessionId: 'old-order', amountCents: 32000, currency: 'USD' })
})
test('existing reviewed manual and verified USDT proof remains visible, never accepted a second time', async () => {
  payment = { ...origin, cryptoVerificationStatus: 'VERIFIED', cryptoTxHash: 'synthetic-hash', proofs: [{ id: 'old-proof', status: 'ACCEPTED', declaredAmount: 80 }] }
  const res = await manual.GET(new NextRequest('http://localhost/api/admin/payments?status=TUITION_RECONCILIATION'))
  expect((await res.json()).payments[0]).toMatchObject({ tuitionManualReconciliation: true, tuitionReferenceOnly: true, cryptoTxHash: 'synthetic-hash' })
  expect(writes).toBe(0); expect(settlement).toBe(0)
})
function paidWebhook(event = 'checkout.session.completed') {
  return webhook.POST(json('/api/payments/webhook/stripe','POST',{ type: event, data: { object: { id: 'session', client_reference_id: 'ORIGINAL', currency: 'usd', amount_total: 32000, payment_status: 'paid' } } }))
}
test('signed paid webhook records one reconciliation evidence across replay and distinct paid event; never settles', async () => {
  payment = { ...origin, providerRef: 'session', provider: 'STRIPE' }
  for (const event of ['checkout.session.completed', 'checkout.session.async_payment_succeeded']) {
    const res = await paidWebhook(event)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ received: true, settled: false, reconciliationRequired: true, code: 'TUITION_REFERENCE_ONLY' })
  }
  expect(evidenceRows.size).toBe(1)
  expect(settlement).toBe(1); expect(writes).toBe(0)
  const record = [...evidenceRows.values()][0]
  expect(JSON.parse(record.details)).toMatchObject({ paymentId: 'original', invoiceNo: 'ORIGINAL', sessionId: 'session', amountCents: 32000, currency: 'USD' })
  const res = await manual.GET(new NextRequest('http://localhost/api/admin/payments?status=TUITION_RECONCILIATION'))
  const body = await res.json()
  expect(body.payments[0].tuitionReconciliation).toHaveLength(1)
  expect(body.payments[0].tuitionReconciliation[0]).toMatchObject({ sessionId: 'session', amountCents: 32000 })
})
test('verified capture after exhausted lock retries goes to reconciliation, not an invoice receipt', async () => {
  payment = { ...origin, providerRef: 'session', provider: 'STRIPE' }
  settlementCode = 'TUITION_COLLECTION_BUSY'
  const res = await paidWebhook()
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ settled: false, reconciliationRequired: true, code: 'TUITION_COLLECTION_BUSY' })
  expect(evidenceRows.size).toBe(1); expect(writes).toBe(0)
})
test('audit storage failure does not acknowledge a provider receipt', async () => {
  payment = { ...origin, providerRef: 'session', provider: 'STRIPE' }
  failEvidence = true
  const res = await paidWebhook()
  expect(res.status).toBe(500); expect(evidenceRows.size).toBe(0); expect(writes).toBe(0)
  failEvidence = false
  expect((await paidWebhook()).status).toBe(200)
  expect(evidenceRows.size).toBe(1)
})
test('admin ledger retains original with actual residual and retains settled receipt separately', async () => {
  const res = await manual.GET(new NextRequest('http://localhost/api/admin/payments'))
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.payments[0]).toMatchObject({ invoiceNo: 'ORIGINAL', amount: 320, tuitionReferenceOnly: true, tuitionBalance: { total: 320, paid: 80, remaining: 240 } })
  expect(body.payments[1]).toMatchObject({ receiptNo: 'KEEP', tuitionReferenceOnly: false })
  const filter = readCalls.find(w => w?.AND?.some((x:any) => JSON.stringify(x).includes('notIn') && JSON.stringify(x).includes('admission-a')))
  expect(JSON.stringify(filter)).toContain('"admissionId":{"notIn":["admission-a"]}')
  expect(JSON.stringify(filter)).toContain('"enrollmentId":null')
})
test('same ledger counts refunds and scopes other admissions; no hard-coded amount', async () => {
  expect(await readTuitionCollectionBalance('admission-a')).toEqual({ total: 320, paid: 80, remaining: 240 })
  refunded = true
  expect(await readTuitionCollectionBalance('admission-a')).toEqual({ total: 320, paid: 0, remaining: 320 })
  refunded = false; other = true
  expect(await readTuitionCollectionBalance('admission-a')).toEqual({ total: 320, paid: 0, remaining: 320 })
})
