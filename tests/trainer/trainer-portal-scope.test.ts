import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trainerApplicationWhere, trainerPaymentWhere, excludeTrainerPayments, trainerPortalHref, trainerDefaultLanding } from '../../src/lib/trainer-portal-scope'
import { accreditationCategoryInvoiceSettled } from '../../src/lib/accreditation-certificate'

// Apply the Prisma where shape to synthetic rows so the same account's
// independently set grant state cannot affect which invoice is displayed.
function matches(row: any, where: any): boolean {
  return Object.entries(where).every(([key, raw]) => {
    const val: any = raw
    if (key === 'OR') return val.some((clause: any) => matches(row, clause))
    if (key === 'AND') return val.every((clause: any) => matches(row, clause))
    if (val === null || typeof val !== 'object') return row[key] === val
    if ('is' in val) return Boolean(row[key]) && matches(row[key], val.is)
    if ('isNot' in val) return Boolean(row[key]) && !matches(row[key], val.isNot)
    if ('not' in val) return row[key] !== val.not
    if ('in' in val) return val.in.includes(row[key])
    if ('equals' in val) return String(row[key]).toLowerCase() === val.equals
    throw new Error('Unhandled test predicate: ' + key)
  })
}

const owner = { id: 'owner', role: 'STUDENT', email: 'private@example.test', emailVerifiedAt: new Date(0) }
const ownAgent = { id: 'training-1', userId: owner.id, email: owner.email, kind: 'ACCREDITATION', accreditationType: 'TRAINER' }
const base = { userId: owner.id, admissionId: null, enrollmentId: null, comprehensiveExamCandidateId: null }
const trainer = { ...base, agentId: ownAgent.id, agent: ownAgent, purpose: 'ACCREDITATION' }
const study1 = { ...base, agentId: null, agent: null, admissionId: 'study-1', purpose: 'TUITION' }
const study2 = { ...study1, admissionId: 'study-2' }
const state = {
  none: { status: 'UNPAID', amount: 200, waivedAmount: 0 },
  partial: { status: 'UNPAID', amount: 100, waivedAmount: 100 },
  full: { status: 'WAIVED', amount: 0, waivedAmount: 200 },
}

for (const [trainerGrant, trainerState] of Object.entries(state)) {
  for (const [studyGrant, studyState] of Object.entries(state)) {
    test(`same account: trainer ${trainerGrant}, study program 1 ${studyGrant}, study program 2 no grant`, () => {
      const invoices = [{ ...trainer, ...trainerState }, { ...study1, ...studyState }, { ...study2, ...state.none }]
      const trainerInvoices = invoices.filter(row => matches(row, trainerPaymentWhere(owner, ownAgent.id)))
      assert.deepEqual(trainerInvoices, [invoices[0]])
      assert.equal(trainerInvoices[0].amount, trainerState.amount)
      assert.equal(accreditationCategoryInvoiceSettled(trainerInvoices[0]), trainerGrant === 'full')
      assert.deepEqual(invoices.filter(row => matches(row, excludeTrainerPayments)), [invoices[1], invoices[2]])
      assert.equal(invoices[2].waivedAmount, 0)
    })
  }
}

test('exact trainer request includes its two fees, not another trainer request or consultant invoice', () => {
  const appFee = { ...trainer, purpose: 'ACCREDITATION_FEE' }
  const oldAgent = { ...ownAgent, id: 'other-request' }
  const oldPayment = { ...trainer, agentId: oldAgent.id, agent: oldAgent }
  const consultant = { ...trainer, agent: { ...ownAgent, accreditationType: 'CONSULTANT' } }
  const records = [trainer, appFee, oldPayment, consultant]
  assert.deepEqual(records.filter(row => matches(row, trainerPaymentWhere(owner, ownAgent.id))), [trainer, appFee])
  assert.deepEqual(records.filter(row => matches(row, excludeTrainerPayments)), [consultant])
})

test('verified owner only; email fallback is limited to unlinked legacy requests', () => {
  assert.equal(matches(ownAgent, trainerApplicationWhere(owner)), true)
  assert.equal(matches({ ...ownAgent, userId: null }, trainerApplicationWhere(owner)), true)
  assert.equal(matches({ ...ownAgent, userId: 'other' }, trainerApplicationWhere(owner)), false)
  assert.equal(matches(ownAgent, trainerApplicationWhere({ ...owner, emailVerifiedAt: null })), false)
  assert.equal(matches(ownAgent, trainerApplicationWhere({ ...owner, role: 'ADMIN' })), false)
})

test('student commitments keep normal login; separate trainer route preserves invoice context', () => {
  assert.equal(trainerDefaultLanding(true, false, false), true)
  assert.equal(trainerDefaultLanding(true, true, false), false)
  assert.equal(trainerDefaultLanding(true, false, true), false)
  assert.equal(trainerDefaultLanding(false, false, false), false)
  assert.equal(trainerPortalHref({ requestId: 'training-1', invoice: 'INV-1', waived: true }), '/trainer?request=training-1&invoice=INV-1&waiver=1')
})

test('payments GET exposes the scoped data only and redirects an old trainer invoice link', async () => {
  const { mock } = await import('bun:test')
  const { NextRequest } = await import('next/server')
  const records = [
    { ...trainer, ...state.partial, id: 'train-invoice', invoiceNo: 'TRAIN-1', payerEmail: owner.email },
    { ...study1, ...state.full, id: 'study-invoice', invoiceNo: 'STUDY-1', payerEmail: owner.email },
    { ...study2, ...state.none, id: 'study-invoice-2', invoiceNo: 'STUDY-2', payerEmail: owner.email },
  ]
  mock.module('@/lib/auth', () => ({ getCurrentUser: async () => owner }))
  mock.module('@/lib/db', () => ({ db: {
    agentApplication: { findFirst: async ({ where }: any) => matches(ownAgent, where) ? ownAgent : null },
    payment: {
      findMany: async ({ where }: any) => records.filter(row => matches(row, where)),
      findFirst: async ({ where }: any) => records.find(row => matches(row, where)) || null,
      updateMany: async () => ({ count: 0 }),
    },
    admissionApplication: { findMany: async ({ where }: any) => [
      { id: 'study-1', userId: owner.id, email: owner.email },
      { id: 'study-2', userId: owner.id, email: owner.email },
      { id: 'foreign', userId: 'other', email: owner.email },
    ].filter(row => matches(row, where)) },
  } }))
  mock.module('@/lib/settle-payment', () => ({ markInvoicePaid: () => { throw new Error('GET must not settle invoices') } }))
  mock.module('@/lib/tuition-installments', () => ({ getAdmissionTuitionPlan: (admissionId: string) => ({ admissionId }) }))
  const { GET } = await import('../../src/app/api/payments/route')
  const get = async (query = '') => (await GET(new NextRequest('http://localhost/api/payments' + query))).json()
  const trainerView = await get('?scope=trainer&request=training-1')
  assert.deepEqual(trainerView.payments.map((p: any) => [p.invoiceNo, p.amount, p.waivedAmount]), [['TRAIN-1', 100, 100]])
  assert.deepEqual(trainerView.tuitionPlans, [])
  assert.deepEqual((await get('?scope=trainer&request=other')).payments, [])
  const selected = await get('?plan=study-2')
  assert.deepEqual(selected.payments.map((p: any) => p.invoiceNo), ['STUDY-2'])
  assert.deepEqual(selected.tuitionPlans, [{ admissionId: 'study-2' }])
  for (const query of ['plan=study-1&plan=study-2', 'plan=study-1&target=TRAIN-1', 'plan=', 'scope=trainer&plan=study-1']) {
    assert.equal((await GET(new NextRequest('http://localhost/api/payments?' + query))).status, 400)
  }
  assert.equal((await GET(new NextRequest('http://localhost/api/payments?plan=foreign'))).status, 404)
  const studyView = await get()
  assert.deepEqual(studyView.payments.map((p: any) => [p.invoiceNo, p.amount, p.waivedAmount]), [['STUDY-1', 0, 200], ['STUDY-2', 200, 0]])
  assert.deepEqual(await get('?target=TRAIN-1'), { trainerRequestId: 'training-1', payments: [], tuitionPlans: [] })
  assert.equal((await get('?target=STUDY-1')).trainerRequestId, undefined)
})
