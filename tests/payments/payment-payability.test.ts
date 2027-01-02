/// <reference types="bun-types" />
import { describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

// منع الدفع قبل أن تأخذ البوابة مالاً: فاتورة غير UNPAID أو بلا مبلغ
// مستحق، وتجديد باحث ملغى/محذوف، يُرفضان في checkout وproofs معاً قبل
// نداء المزود أو التخزين. الملكية نفسها مختبرة في supervisor-scope-trio؛
// هنا نثبت أيضاً أن الرفض لا يسبق الملكية في checkout، وأن دراسة ومدرباً
// وتجديداً منتهياً يمرون كما كانوا.

const STUDENT = { id: 'student-1', role: 'STUDENT', name: 'طالب', email: 'student@example.com', emailVerifiedAt: new Date() }
const STRANGER = { id: 'student-2', role: 'STUDENT', name: 'غريب', email: 'stranger@example.com', emailVerifiedAt: new Date() }

const state: any = { user: STUDENT, payment: null, profile: null, updates: [], providerCalls: 0, stored: 0 }

function setup(payment: any = {}, profile: any = null, user: any = STUDENT) {
  state.user = user
  state.liveUser = { ...user, status: "ACTIVE" }
  state.afterStore = undefined
  state.proofWrites = 0
  state.removed = 0
  state.profile = profile
  state.approved = false
  state.installments = []
  state.updates = []
  state.providerCalls = 0
  state.stored = 0
  state.payment = {
    id: 'pay-1', invoiceNo: 'INV-1', status: 'UNPAID', purpose: 'TUITION',
    userId: 'student-1', admissionId: null, admission: null, agentId: null, agent: null,
    amount: 100, amountCents: 10000, payerEmail: 'student@example.com',
    method: 'DIRECT_PAYMENT', provider: null, description: 'رسوم',
    ...payment,
  }
}

const renewal = (extra: any = {}) => ({
  purpose: 'RESEARCHER_RENEWAL', admissionId: 'adm-1',
  admission: { userId: 'student-1', email: 'student@example.com' }, ...extra,
})
const profile = (extra: any = {}) => ({ status: 'EXPIRED', admissionId: 'adm-1', revokedAt: null, deletedAt: null, ...extra })

mock.module('@/lib/db', () => ({
  db: {
    auditLog: { findFirst: async () => null },
    tuitionInstallmentAppeal: { findFirst: async ({ where }: any) => state.approved && where.admissionId === 'adm-1' ? { id: 'appeal-1' } : null },
    payment: {
      findMany: async ({ where }: any) => state.installments.filter((p: any) => p.admissionId === where.admissionId && p.purpose === where.purpose && where.status.in.includes(p.status)),
      findUnique: async ({ where }: any) => (where?.invoiceNo === state.payment.invoiceNo ? state.payment : null),
      // proofs: الاستعلام نفسه مقصور الملكية في القاعدة الحقيقية؛ وفحص
      // المدرب يعيد تأكيد النطاق بـfindFirst على المعرّف.
      findFirst: async ({ where }: any) => {
        if (where?.id) return where.id === state.payment.id ? state.payment : null
        return state.payment.userId === state.user.id ? state.payment : null
      },
      update: async (args: any) => { state.updates.push(args); return { ...state.payment, ...args.data } },
      updateMany: async () => ({ count: 0 }),
    },
    academicResearcherProfile: {
      findUnique: async ({ where }: any) => (where?.userId === 'student-1' ? state.profile : null),
    },
    learningCohortRefundPaymentClaim: { findMany: async () => [] },
    admissionApplication: { findUnique: async () => ({ payments: [{ ...state.payment }, ...state.installments.filter((p: any) => p.admissionId === state.payment.admissionId)], programRef: { price: 100 } }), findMany: async () => [], updateMany: async () => ({ count: 0 }), update: async () => ({}) },
    setting: { create: async () => ({}), deleteMany: async () => ({ count: 1 }) },
    paymentProof: { findUnique: async () => null, findFirst: async () => null, create: async ({ data }: any) => { state.proofWrites++; return { id: 'proof-1', ...data } } },
    user: { findMany: async () => [], findUnique: async () => state.liveUser },
    $queryRaw: async (parts: TemplateStringsArray) => parts.join("?").includes('FROM "User"') ? [{id: state.user.id}] : parts.join("?").includes('FROM "AcademicResearcherProfile"') && state.profile ? [{id: "profile"}] : [],
    $transaction: async (ops: any) => typeof ops === 'function' ? ops((await import('@/lib/db')).db) : Promise.all(ops),
  },
}))

mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => state.user,
  requireUser: async () => state.user,
}))
mock.module('@/lib/notify', () => ({ notify: async () => {}, audit: async () => {} }))
mock.module('@/lib/payments', () => ({
  getGatewayConfig: async () => ({}),
  paymentMethodStatus: () => ({ enabled: true }),
  createProviderCheckout: async () => {
    state.providerCalls++
    return { ok: true, provider: 'STRIPE', providerRef: 'sess-1', redirectUrl: 'https://pay.example/sess-1' }
  },
}))
mock.module('@/lib/storage', () => ({
  storeFileBuffer: async ({ beforeWrite }: any) => {
    state.stored++
    await beforeWrite?.('payment-proofs/proof.png')
    state.afterStore?.()
    return { key: 'payment-proofs/proof.png', url: '/api/files/payment-proofs/proof.png', provider: 'LOCAL' }
  },
  storageErrorMessage: (e: any) => String(e?.message || e),
  deleteStoredFile: async () => { state.removed++; return true },
}))

const checkoutRoute = await import('@/app/api/payments/checkout/route')
const proofsRoute = await import('@/app/api/payments/proofs/route')

async function checkout(method = 'CARD') {
  const res = await checkoutRoute.POST(new NextRequest('http://localhost/api/payments/checkout', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ invoiceNo: 'INV-1', method }),
  }))
  return { status: res.status, body: await res.json() }
}

async function proof() {
  const form = new FormData()
  form.set('paymentId', 'pay-1')
  form.set('amount', '100')
  form.set('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8])], 'proof.png', { type: 'image/png' }))
  const res = await proofsRoute.POST(new NextRequest('http://localhost/api/payments/proofs', { method: 'POST', body: form }))
  return { status: res.status, body: await res.json() }
}

describe('checkout: فاتورة غير قابلة لا تصل المزود', () => {
  test.each([
    ['PAID', 400, 'مسددة'],
    ['WAIVED', 400, 'معفاة'],
    ['CANCELLED', 409, 'غير مفتوحة للسداد'],
  ])('حالة %s مرفوضة بلا جلسة ولا كتابة', async (status, code, word) => {
    setup({ status })
    const res = await checkout()
    expect(res.status).toBe(code)
    expect(res.body.error).toContain(word)
    expect(state.providerCalls).toBe(0)
    expect(state.updates).toHaveLength(0)
  })

  test('UNPAID بمبلغ صفر غير قابلة', async () => {
    setup({ amount: 0, amountCents: 0 })
    const res = await checkout('DIRECT_PAYMENT')
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('لا يوجد مبلغ مستحق')
    expect(state.updates).toHaveLength(0)
  })

  test('دراسة UNPAID تمر وكتابتها مشروطة ببقائها مفتوحة', async () => {
    setup()
    const res = await checkout('DIRECT_PAYMENT')
    expect(res.status).toBe(200)
    expect(state.updates[0]?.where).toEqual({ id: 'pay-1', status: 'UNPAID' })
  })
})

describe('checkout: تجديد الباحث', () => {
  test.each([
    ['ملغى بالحالة', profile({ status: 'REVOKED' }), 'أُلغي اعتماد الباحث'],
    ['ملغى بالختم فقط', profile({ status: 'ACTIVE', revokedAt: new Date() }), 'أُلغي اعتماد الباحث'],
    ['محذوف', profile({ status: 'DELETED', deletedAt: new Date() }), 'حُذف ملف الباحث'],
    ['بلا ملف', null, 'غير مرتبطة بملف باحث'],
    ['طلب مختلف', profile({ admissionId: 'adm-other' }), 'غير مرتبطة بملف باحث'],
  ])('%s: 409 قبل المزود', async (_label, prof, word) => {
    setup(renewal(), prof)
    const res = await checkout()
    expect(res.status).toBe(409)
    expect(res.body.error).toContain(word)
    expect(state.providerCalls).toBe(0)
    expect(state.updates).toHaveLength(0)
  })

  test('منتهي الصلاحية يجدد طبيعياً', async () => {
    setup(renewal(), profile())
    const res = await checkout()
    expect(res.status).toBe(200)
    expect(state.providerCalls).toBe(1)
  })

  test('غريب يأخذ 403 الملكية لا سبب الإلغاء', async () => {
    setup(renewal(), profile({ status: 'REVOKED' }), STRANGER)
    const res = await checkout()
    expect(res.status).toBe(403)
    expect(res.body.error).not.toContain('أُلغي')
    expect(state.providerCalls).toBe(0)
  })
})

describe('proofs: نفس البوابة قبل التخزين', () => {
  test.each([
    ['WAIVED', { status: 'WAIVED' }, null, 400, 'معفاة'],
    ['حالة غير مفتوحة', { status: 'CANCELLED' }, null, 409, 'غير مفتوحة للسداد'],
    ['صفر', { amount: 0, amountCents: 0 }, null, 400, 'لا يوجد مبلغ مستحق'],
  ])('%s مرفوض بلا تخزين', async (_label, extra, prof, code, word) => {
    setup(extra, prof)
    const res = await proof()
    expect(res.status).toBe(code)
    expect(res.body.error).toContain(word)
    expect(state.stored).toBe(0)
  })

  test('تجديد ملغى ومحذوف لا يقبلان إثباتاً', async () => {
    for (const prof of [profile({ status: 'REVOKED' }), profile({ status: 'DELETED' })]) {
      setup(renewal(), prof)
      const res = await proof()
      expect(res.status).toBe(409)
      expect(state.stored).toBe(0)
    }
  })

  test('دراسة وتجديد منتهي يقبلان الإثبات', async () => {
    setup()
    expect((await proof()).status).toBe(200)
    setup(renewal(), profile())
    expect((await proof()).status).toBe(200)
    expect(state.stored).toBe(1)
  })
})

describe('مدرب: فحصه الأخص باقٍ', () => {
  const trainer = (extra: any = {}) => ({
    purpose: 'ACCREDITATION_FEE', agentId: 'agent-1',
    agent: { kind: 'ACCREDITATION', accreditationType: 'TRAINER', status: 'PENDING', revokedAt: null },
    ...extra,
  })

  test('مدرب مفتوح UNPAID يمر بشرط كتابته الخاص', async () => {
    setup(trainer())
    const res = await checkout('DIRECT_PAYMENT')
    expect(res.status).toBe(200)
    expect(state.updates[0]?.where?.agentId).toBe('agent-1')
    expect(state.updates[0]?.where?.status).toBe('UNPAID')
  })

  test('مدرب WAIVED مرفوض بلا كتابة، وطلب مدرب مغلق 409', async () => {
    setup(trainer({ status: 'WAIVED' }))
    expect((await checkout()).status).toBe(400)
    expect(state.providerCalls).toBe(0)
    setup(trainer({ agent: { kind: 'ACCREDITATION', accreditationType: 'TRAINER', status: 'REJECTED', revokedAt: null } }))
    const closed = await checkout()
    expect(closed.status).toBe(409)
    expect(state.updates).toHaveLength(0)
  })
})

describe('installment origin blocks collection and proofs', () => {
  for (const kind of ['approval', 'paid installment', 'pending installment'] as const) {
    test(kind, async () => {
      setup({ admissionId: 'adm-1', admission: { userId: 'student-1', email: 'student@example.com' } })
      state.approved = kind === 'approval'
      if (!state.approved) state.installments = [{ id: 'inst-1', admissionId: 'adm-1', purpose: 'TUITION_INSTALLMENT', status: kind === 'paid installment' ? 'PAID' : 'UNPAID' }]
      for (const method of ['CARD', 'DIRECT_PAYMENT', 'USDT']) expect((await checkout(method)).status).toBe(409)
      expect((await proof()).status).toBe(409)
      expect(state.providerCalls).toBe(0)
      expect(state.stored).toBe(0)
      expect(state.updates).toHaveLength(0)
    })
  }
  test('other admission, cancelled installments and actual installment are not blocked', async () => {
    setup({ admissionId: 'adm-1', admission: { userId: 'student-1', email: 'student@example.com' } })
    state.installments = [
      { id: 'inst-1', admissionId: 'adm-2', purpose: 'TUITION_INSTALLMENT', status: 'PAID' },
      { id: 'inst-2', admissionId: 'adm-1', purpose: 'TUITION_INSTALLMENT', status: 'CANCELLED' },
    ]
    expect((await checkout()).status).toBe(200)
    setup({ purpose: 'TUITION_INSTALLMENT', admissionId: 'adm-1', admission: { userId: 'student-1', email: 'student@example.com' } })
    state.approved = true
    expect((await checkout()).status).toBe(200)
    expect((await proof()).status).toBe(200)
  })
})

for (const change of [{ role: 'STUDENT' }, { status: 'DISABLED' }, { email: 'other@example.com' }, { emailVerifiedAt: null }]) {
  test('proof refuses changed actor after storage: ' + Object.keys(change)[0], async () => {
    setup({}, null, { ...STUDENT, role: 'ADMIN', id: 'admin-1' })
    state.afterStore = () => { state.liveUser = { ...state.liveUser, ...change } }
    const result = await proof()
    expect(result.status).toBe(404)
    expect(result.body.proof).toBeUndefined()
    expect(state.proofWrites).toBe(0)
    expect(state.removed).toBe(1)
  })
}
