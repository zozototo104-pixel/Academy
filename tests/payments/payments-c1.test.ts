/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'

const calls: string[] = []
let proofStatus: 'PENDING' | 'ACCEPTED' | 'REJECTED' = 'PENDING'
let proofDeclaredAmount = 100
let duplicateInstallmentInvoice: string | null = null
let ledgerPaid = 100
let markInvoicePaidOk = true
let lockedPaymentId = 'payment-1'

const proofPayment = {
  id: 'payment-1',
  invoiceNo: 'INV-1',
  method: 'BANK_TRANSFER',
  provider: 'BANK_TRANSFER',
  userId: 'student-1',
  status: 'UNPAID',
  amount: 100,
  description: 'رسوم دراسية',
  admission: null,
  enrollment: null,
}

const db: any = {
  $transaction: async (work: (tx: any) => Promise<any>) => work(db),
  $queryRaw: async () => { calls.push('lock') },
  paymentProof: {
    findUnique: async ({ where }: any) => ({ id: where.id, paymentId: 'payment-1', status: proofStatus, declaredAmount: proofDeclaredAmount, payment: proofPayment, fileName: 'receipt.pdf' }),
    findFirst: async () => null,
    updateMany: async ({ where, data }: any) => {
      calls.push(`proof.updateMany:${where.status}:${data.status}`)
      if (proofStatus !== where.status) return { count: 0 }
      proofStatus = data.status
      return { count: 1 }
    },
  },
  payment: {
    findUnique: async () => ({
      ...proofPayment,
      status: 'UNPAID',
      admission: { programRef: null },
      enrollment: null,
      agent: null,
      proofs: [{ id: 'proof-1', status: 'PENDING' }],
    }),
    findMany: async () => [],
    findFirst: async ({ where }: any) => duplicateInstallmentInvoice ? { id: 'existing-payment', invoiceNo: duplicateInstallmentInvoice, amount: 50, purpose: where?.purpose || 'TUITION_INSTALLMENT', description: 'فاتورة موجودة' } : null,
    create: async ({ data }: any) => { calls.push(`payment.create:${data.purpose}`); return { id: 'payment-new', ...data } },
  },
  notification: { create: async ({ data }: any) => { calls.push('notification.create'); return data } },
  auditLog: { findFirst: async () => null, create: async ({ data }: any) => data },
  user: { findUnique: async () => ({ id: 'student-1', name: 'طالب', email: 'student@example.test', role: 'STUDENT' }) },
  learningCohortRefundPaymentClaim: { findMany: async () => [] },
  admissionApplication: {
    findUnique: async () => ({ programRef: { price: 400 }, payments: [{ id: 'base', purpose: 'TUITION', status: 'UNPAID', amount: 400 }, { id: 'paid', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: ledgerPaid }] }),
    findFirst: async () => ({
      id: 'adm-1',
      userId: 'student-1',
      email: 'student@example.test',
      fullName: 'طالب',
      country: 'فلسطين',
      reference: 'ADM-1',
      program: 'برنامج',
      status: 'UPLOADING_DOCUMENTS',
      files: [{ id: 'f1', docType: 'DEGREE', fileName: 'degree.pdf', size: 100, createdAt: new Date() }, { id: 'f2', docType: 'ID', fileName: 'id.pdf', size: 100, createdAt: new Date() }, { id: 'f3', docType: 'PHOTO', fileName: 'photo.jpg', size: 100, createdAt: new Date() }, { id: 'f4', docType: 'CV', fileName: 'cv.pdf', size: 100, createdAt: new Date() }],
      payments: [],
      user: { id: 'student-1', name: 'طالب', email: 'student@example.test', role: 'STUDENT' },
      programRef: { id: 'program-1', titleAr: 'برنامج', category: 'DIPLOMA', slug: 'program', admissionRules: null },
    }),
    update: async ({ data }: any) => ({ id: 'adm-1', ...data }),
  },
}

mock.module('@/lib/db', () => ({ db }))

const realAuth = await import('../../src/lib/auth')
mock.module('@/lib/auth', () => ({
  ...realAuth,
  requireAdmin: async () => ({ id: 'admin-1', name: 'مدير', email: 'admin@example.test', role: 'ADMIN' }),
  requireUser: async () => ({ id: 'student-1', email: 'student@example.test', name: 'طالب', role: 'STUDENT' }),
  getCurrentUser: async () => ({ id: 'student-1', email: 'student@example.test', name: 'طالب', role: 'STUDENT' }),
}))

const realNotify = await import('../../src/lib/notify')
mock.module('@/lib/notify', () => ({
  ...realNotify,
  notify: async (...args: any[]) => { calls.push(`notify:${args[0]}:${args[2]}:${args[3]}`) },
  audit: async (...args: any[]) => { calls.push(`audit:${args[1]}:${args[3]}`) },
}))

const realSettlePayment = await import('../../src/lib/settle-payment')
mock.module('@/lib/settle-payment', () => ({
  ...realSettlePayment,
  markInvoicePaid: async (invoiceNo: string, method: string, opts?: { approvePaymentProof?: (tx: any, paymentId: string) => Promise<any> }) => {
    calls.push(`markInvoicePaid:${invoiceNo}:${method}`)
    const before = proofStatus
    const refusal = await opts?.approvePaymentProof?.(db,lockedPaymentId)
    if (refusal) return { ok: false, ...refusal }
    // Mimic an aborted settlement transaction, not a separate compensating write.
    if (!markInvoicePaidOk) { proofStatus = before; return { ok: false, error: 'SETTLEMENT_FAILED' } }
    return { ok: true, payment: { ...proofPayment, status: 'PAID', method }, receiptNo: 'RCT-1' }
  },
}))

const realSettings = await import('../../src/lib/settings')
mock.module('@/lib/settings', () => ({
  ...realSettings,
  getSettings: async () => ({}),
  getSettingNum: async () => 50,
  nextInvoiceNo: async (client?:unknown) => {calls.push(client===db?'invoice.allocator:transaction':'invoice.allocator:global');return 'INV-NEW'},
}))

const realPaymentWaivers = await import('../../src/lib/payment-waivers')
mock.module('@/lib/payment-waivers', () => ({
  ...realPaymentWaivers,
  applyScholarshipToNewInvoiceData: async (_tx: any, data: any) => data,
}))

const realTuitionInstallments = await import('../../src/lib/tuition-installments')
mock.module('@/lib/tuition-installments', () => ({
  ...realTuitionInstallments,
  getAdmissionTuitionPlan: async () => ({ applicationFeePaid: true, appealStatus: 'APPROVED', remainingTuition: 300, paidTuition: 100, approvedInitialAmount: null }),
}))

const realMailer = await import('../../src/lib/mailer')
mock.module('@/lib/mailer', () => ({
  ...realMailer,
  emailAdmissionSubmitted: async () => true,
  emailServiceRequestSubmitted: async () => true,
}))

const realServiceFlows = await import('../../src/lib/service-flows')
mock.module('@/lib/service-flows', () => ({
  ...realServiceFlows,
  buildServiceAdmissionDefaults: () => null,
  getServiceDocumentOptions: () => [],
  getServiceFlow: () => null,
}))

const realAdmissionAi = await import('../../src/lib/admission-ai')
mock.module('@/lib/admission-ai', () => ({
  ...realAdmissionAi,
  resolveRules: () => ({ requiredDocuments: ['DEGREE', 'ID', 'PHOTO', 'CV'] }),
}))

const realAdmissionUploadToken = await import('../../src/lib/admission-upload-token')
mock.module('@/lib/admission-upload-token', () => ({
  ...realAdmissionUploadToken,
  verifyAdmissionUploadToken: () => true,
}))

const realAdmissionDocumentReplacement = await import('../../src/lib/admission-document-replacement')
mock.module('@/lib/admission-document-replacement', () => ({
  ...realAdmissionDocumentReplacement,
  extractAdmissionDocumentReplacement: () => null,
  stripAdmissionDocumentReplacement: (notes: any) => notes,
}))

const proofReviewRoute = await import('../../src/app/api/admin/payments/proofs/[id]/route')
const adminPaymentsRoute = await import('../../src/app/api/admin/payments/route')
const installmentRoute = await import('../../src/app/api/payments/installment/route')
const admissionsFinalizeRoute = await import('../../src/app/api/admissions/finalize/route')
const { visiblePaymentMethods } = await import('../../src/components/aact/DashboardExtras')

async function json(res: Response) {
  return res.json() as Promise<any>
}

beforeEach(() => {
  calls.splice(0, calls.length)
  proofStatus = 'PENDING'
  proofDeclaredAmount = 100
  duplicateInstallmentInvoice = null
  markInvoicePaidOk = true
  lockedPaymentId = 'payment-1'
})

describe('payments C1 safety', () => {
  test('pending manual proof cannot settle invoice through generic confirm endpoint', async () => {
    const res = await adminPaymentsRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments', {
      method: 'PATCH',
      body: JSON.stringify({ id: 'payment-1' }),
      headers: { 'content-type': 'application/json' },
    }))
    const payload = await json(res as any)
    expect(res.status).toBe(409)
    expect(payload.error).toContain('إثبات الدفع بانتظار مراجعة')
    expect(calls.some((call) => call.startsWith('markInvoicePaid'))).toBe(false)
  })

  test('admin accepts or rejects manual proof explicitly, rejection requires reason and notifies student', async () => {
    const missingReason = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'REJECT', reason: '' }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    expect(missingReason.status).toBe(400)

    const rejected = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'REJECT', reason: 'الصورة غير واضحة' }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    expect(rejected.status).toBe(200)
    expect(calls).toContain('proof.updateMany:PENDING:REJECTED')
    expect(calls.some((call) => call.includes('notify:student-1:تم رفض إثبات الدفع') && call.includes('الصورة غير واضحة'))).toBe(true)
    expect(calls.some((call) => call.startsWith('markInvoicePaid'))).toBe(false)

    proofStatus = 'PENDING'
    const accepted = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'ACCEPT' }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    expect(accepted.status).toBe(200)
    expect(calls).toContain('proof.updateMany:PENDING:ACCEPTED')
    expect(calls).toContain('markInvoicePaid:INV-1:BANK_TRANSFER')
  })

  test('underpaid transfer proof requires explicit admin confirmation before settlement', async () => {
    proofDeclaredAmount = 20
    const blocked = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'ACCEPT' }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    const blockedPayload = await json(blocked as any)
    expect(blocked.status).toBe(409)
    expect(blockedPayload.code).toBe('UNDERPAYMENT_CONFIRMATION_REQUIRED')
    expect(blockedPayload.expectedAmount).toBe(100)
    expect(blockedPayload.declaredAmount).toBe(20)
    expect(calls.some((call) => call.startsWith('markInvoicePaid'))).toBe(false)

    const accepted = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'ACCEPT', confirmUnderpayment: true }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    expect(accepted.status).toBe(200)
    expect(calls).toContain('proof.updateMany:PENDING:ACCEPTED')
    expect(calls).toContain('markInvoicePaid:INV-1:BANK_TRANSFER')
  })

  test('proof review cannot accept when the settlement locks a different payment id',async()=>{
    lockedPaymentId='different-payment'
    const response=await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1',{
      method:'PATCH',body:JSON.stringify({action:'ACCEPT'}),headers:{'content-type':'application/json'},
    }),{params:{id:'proof-1'}} as any)
    expect(response.status).toBe(409)
    expect(proofStatus).toBe('PENDING')
    expect(calls).not.toContain('proof.updateMany:PENDING:ACCEPTED')
  })

  test('failed settlement after accepting proof reverts it to pending so admin can retry', async () => {
    markInvoicePaidOk = false
    const failed = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'ACCEPT' }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    const failedPayload = await json(failed as any)
    expect(failed.status).toBe(400)
    expect(failedPayload.error).toContain('SETTLEMENT_FAILED')
    expect(calls).toContain('proof.updateMany:PENDING:ACCEPTED')
    expect(calls).not.toContain('proof.updateMany:ACCEPTED:PENDING')
    expect(proofStatus).toBe('PENDING')

    markInvoicePaidOk = true
    const retried = await proofReviewRoute.PATCH(new NextRequest('https://academy.test/api/admin/payments/proofs/proof-1', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'ACCEPT' }),
      headers: { 'content-type': 'application/json' },
    }), { params: { id: 'proof-1' } } as any)
    expect(retried.status).toBe(200)
    expect(proofStatus).toBe('ACCEPTED')
  })

  test('application fee invoice finalization reuses existing invoice inside locked transaction', async () => {
    duplicateInstallmentInvoice = 'INV-FEE'
    const res = await admissionsFinalizeRoute.POST(new NextRequest('https://academy.test/api/admissions/finalize', {
      method: 'POST',
      body: JSON.stringify({ applicationId: 'adm-1', uploadToken: 'token' }),
      headers: { 'content-type': 'application/json' },
    }))
    const payload = await json(res as any)
    expect(res.status).toBe(200)
    expect(calls).toContain('lock')
    expect(payload.invoice.invoiceNo).toBe('INV-FEE')
    expect(calls).not.toContain('payment.create:APPLICATION_FEE')
  })

  test('installment invoice creation is locked and returns conflict for duplicate pending installment', async () => {
    duplicateInstallmentInvoice = 'INV-PENDING'
    const res = await installmentRoute.POST(new NextRequest('https://academy.test/api/payments/installment', {
      method: 'POST',
      body: JSON.stringify({ admissionId: 'adm-1', amount: 100 }),
      headers: { 'content-type': 'application/json' },
    }))
    const payload = await json(res as any)
    expect(res.status).toBe(409)
    expect(calls).toContain('lock')
    expect(payload.error).toContain('INV-PENDING')
  })

  test('a stale plan cannot create an installment exceeding the locked current ledger', async () => {
    duplicateInstallmentInvoice = null
    ledgerPaid = 350
    const res = await installmentRoute.POST(new NextRequest('https://academy.test/api/payments/installment', {
      method: 'POST', body: JSON.stringify({ admissionId: 'adm-1', amount: 100 }),
      headers: { 'content-type': 'application/json' },
    }))
    expect(res.status).toBe(409)
    expect(calls).toContain('lock')
    expect(calls).not.toContain('payment.create:TUITION_INSTALLMENT')
    ledgerPaid = 100
    const ok = await installmentRoute.POST(new NextRequest('https://academy.test/api/payments/installment', {
      method: 'POST', body: JSON.stringify({ admissionId: 'adm-1', amount: 100 }),
      headers: { 'content-type': 'application/json' },
    }))
    expect(ok.status).toBe(200)
    expect(calls).toContain('invoice.allocator:transaction')
    expect(calls).not.toContain('invoice.allocator:global')
    expect(calls).toContain('payment.create:TUITION_INSTALLMENT')
  })

  test('student payment selector hides Stripe and PayPal when keys are not configured', () => {
    const visible = visiblePaymentMethods([
      { id: 'STRIPE', label: 'Stripe', enabled: false, configured: false, kind: 'gateway' },
      { id: 'PAYPAL', label: 'PayPal', enabled: false, configured: false, kind: 'gateway' },
      { id: 'DIRECT_PAYMENT', label: 'دفع مباشر', enabled: true, configured: true, kind: 'manual' },
    ])
    expect(visible.map((m: any) => m.id)).toEqual(['DIRECT_PAYMENT'])
    const configured = visiblePaymentMethods([
      { id: 'STRIPE', label: 'Stripe', enabled: false, configured: true, kind: 'gateway' },
      { id: 'PAYPAL', label: 'PayPal', enabled: false, configured: true, kind: 'gateway' },
    ])
    expect(configured.map((m: any) => m.id)).toEqual(['STRIPE', 'PAYPAL'])
  })
})
