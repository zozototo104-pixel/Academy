/// <reference types="bun-types" />
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'

let waivers: any[] = []
let conversation: any = null
let paymentFixture: any = null
let metaRecipientWaId: string | null = null
let archiveShouldFail = false
let wabaConfigured = false
let waiverTemplateApproved = false
let waiverTemplateHeaderFormat = 'NONE'
let waiverTemplateSendFails = false

const calls: Record<string, any[]> = {
  paymentUpdate: [],
  waiverUpdate: [],
  waiverCreate: [],
  waiverUpdateMany: [],
  email: [],
  waText: [],
  waTemplate: [],
  waApprovedTemplate: [],
  templateChecks: [],
  conversationLookup: [],
  outbound: [],
  notify: [],
  audit: [],
}

const tx: any = {
  $queryRaw: async () => [],
  payment: {
    findUnique: async () => paymentFixture,
    updateMany: async (args: any) => {
      if (!paymentFixture) return { count: 0 }
      if (args.where?.id && paymentFixture.id !== args.where.id) return { count: 0 }
      if (args.where?.status && paymentFixture.status !== args.where.status) return { count: 0 }
      Object.assign(paymentFixture, args.data)
      calls.paymentUpdate.push(args)
      return { count: 1 }
    },
  },
  paymentWaiverCode: {
    findFirst: async (args: any) => {
      let list = waivers.filter((w) => w.paymentId === args.where.paymentId && (args.where.status === undefined || w.status === args.where.status))
      if (args.orderBy?.createdAt === 'desc') list = [...list].sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
      return list[0] || null
    },
    updateMany: async (args: any) => {
      let count = 0
      for (const w of waivers) {
        if (w.id === args.where.id && w.status === args.where.status) { Object.assign(w, args.data); count += 1 }
      }
      calls.waiverUpdateMany.push(args)
      return { count }
    },
    create: async (args: any) => {
      const row = {
        id: `w-new-${waivers.length + 1}`,
        status: 'ISSUED',
        emailStatus: 'SKIPPED',
        emailSentAt: null,
        verifiedAt: null,
        approvedAt: null,
        createdAt: new Date(),
        ...args.data,
      }
      waivers.push(row)
      calls.waiverCreate.push(row)
      return row
    },
  },
}

const db: any = {
  payment: {
    findUnique: async () => paymentFixture,
    update: async (args: any) => { calls.paymentUpdate.push(args); return { ...paymentFixture, ...args.data } },
  },
  paymentWaiverCode: {
    findFirst: async (args: any) => {
      let list = waivers.filter((w) => w.paymentId === args.where.paymentId && (args.where.status === undefined || w.status === args.where.status))
      if (args.orderBy?.createdAt === 'desc') list = [...list].sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
      return list[0] || null
    },
    update: async (args: any) => {
      const w = waivers.find((x) => x.id === args.where.id)
      if (w) Object.assign(w, args.data)
      calls.waiverUpdate.push(args)
      return w
    },
  },
  whatsAppConversation: {
    findUnique: async (args: any) => { calls.conversationLookup.push(args); return conversation },
  },
  setting: {
    findUnique: async () => wabaConfigured ? { value: '2182247885673367' } : null,
  },
  $transaction: async (fn: any) => fn(tx),
}

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  requireAdmin: async () => ({ id: 'admin-1', name: 'المدير', email: 'admin@test.com' }),
}))
mock.module('@/lib/notify', () => ({
  notify: async (...args: any[]) => { calls.notify.push(args) },
  audit: async (...args: any[]) => { calls.audit.push(args) },
}))
mock.module('@/lib/mailer', () => ({
  emailPaymentWaiverCode: async (...args: any[]) => { calls.email.push(args); return true },
  isEmailDeliveryConfigured: async () => true,
  // The waivers route now reaches the outbox module (waitlist invitations),
  // which imports these two mailer helpers; the resend flow never calls them.
  emailTemplate: (title: string, body: string) => title + '\n' + body,
  sendEmailDetailed: async () => ({ status: 'SENT' }),
}))
mock.module('@/lib/whatsapp-cloud', () => ({
  checkOfficialWhatsAppTemplate: async (...args: any[]) => {
    calls.templateChecks.push(args)
    return waiverTemplateApproved
      ? { checked: true, ok: true, headerFormat: waiverTemplateHeaderFormat, bodyParameterCount: 4 }
      : { checked: true, ok: false, message: 'PENDING' }
  },
  sendOfficialWhatsAppTemplate: async (...args: any[]) => {
    calls.waApprovedTemplate.push(args)
    if (waiverTemplateSendFails) throw new Error('META_SEND_REJECTED')
    return { messages: [{ id: 'wamid-waiver-template' }], ...(metaRecipientWaId ? { contacts: [{ wa_id: metaRecipientWaId }] } : {}) }
  },
  sendOfficialWhatsAppText: async (...args: any[]) => {
    calls.waText.push(args)
    return { messages: [{ id: 'wamid-1' }], ...(metaRecipientWaId ? { contacts: [{ wa_id: metaRecipientWaId }] } : {}) }
  },
  sendOfficialWhatsAppHumanFollowup: async (...args: any[]) => {
    calls.waTemplate.push(args)
    return { messages: [{ id: 'wamid-2' }], ...(metaRecipientWaId ? { contacts: [{ wa_id: metaRecipientWaId }] } : {}) }
  },
}))
mock.module('@/lib/whatsapp-conversations', () => ({
  hashWhatsAppId: (digits: string) => `hash:${digits}`,
  recordWhatsAppOutboundMessage: async (...args: any[]) => { if (archiveShouldFail) throw new Error('ARCHIVE_WRITE_FAILED'); calls.outbound.push(args) },
}))
mock.module('@/lib/settle-payment', () => ({
  finalizeAdmissionAfterSettlement: async () => ({}),
  // payment-waivers imports this for waived accreditation category fees;
  // the resend paths under test never call it.
  issueAccreditationCertificateIfDue: async () => ({}),
}))
mock.module('@/lib/settings', () => ({
  getSettings: async () => ({}),
  nextInvoiceNo: async () => 'AACT-INV-2026-0002',
  // payment-waivers imports this helper for invoice creation; the resend
  // paths under test never call it, so the stub only completes the mock's
  // export surface to match the real settings module.
  createPaymentWithInvoiceNo: async (data: any) => ({ ...data, invoiceNo: 'AACT-INV-2026-0002', id: 'pay-created' }),
}))

const { PATCH, POST } = await import('../../src/app/api/admin/payments/waivers/route')

function basePayment() {
  return {
    id: 'pay-1',
    invoiceNo: 'AACT-INV-2026-0001',
    purpose: 'TUITION',
    description: 'رسوم دراسية',
    amount: 100,
    amountCents: 10000,
    status: 'UNPAID',
    payerName: null,
    payerEmail: null,
    user: { id: 'user-1', email: 'student@test.com', name: 'طالب اختبار', phone: '+970599123456', country: 'فلسطين' },
    admission: { id: 'adm-1', userId: 'user-1', email: 'student@test.com', fullName: 'طالب اختبار', phone: '+970599123456', country: 'فلسطين' },
    enrollment: null,
    agent: null,
  }
}

function waiverFixture(overrides: any = {}) {
  return {
    id: 'w-1',
    paymentId: 'pay-1',
    codeHash: 'hash-old',
    codePreview: '••••-1111',
    waiverType: 'FULL_SCHOLARSHIP',
    requestedAmount: null,
    requestedAmountCents: null,
    reason: 'منحة دراسية معتمدة',
    status: 'ISSUED',
    emailStatus: 'SENT',
    emailSentAt: new Date(),
    issuedById: 'admin-1',
    verifiedById: null,
    approvedById: null,
    verifiedAt: null,
    approvedAt: null,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    createdAt: new Date(Date.now() - 60 * 60 * 1000),
    updatedAt: new Date(),
    ...overrides,
  }
}

function patch(body: any) {
  return new NextRequest('http://localhost/api/admin/payments/waivers', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function post(body: any) {
  return new NextRequest('http://localhost/api/admin/payments/waivers', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

beforeEach(() => {
  waivers = []
  conversation = null
  paymentFixture = basePayment()
  metaRecipientWaId = null
  archiveShouldFail = false
  wabaConfigured = false
  waiverTemplateApproved = false
  waiverTemplateHeaderFormat = 'NONE'
  waiverTemplateSendFails = false
  delete process.env.WHATSAPP_BUSINESS_ACCOUNT_ID
  for (const key of Object.keys(calls)) calls[key].length = 0
})

describe('waiver code resend', () => {
  test('approved waiver template sends four parameters immediately on initial issuance and archives the message', async () => {
    wabaConfigured = true
    waiverTemplateApproved = true
    paymentFixture.user.phone = '0599123456'
    paymentFixture.admission.phone = '0599123456'
    const res = await POST(post({ paymentId: 'pay-1', waiverType: 'FULL_SCHOLARSHIP', reason: 'منحة دراسية معتمدة' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.emailStatus).toBe('SENT')
    expect(body.whatsapp).toBe('sent')
    expect(calls.email[0][1].code).toBe(body.code)
    expect(calls.templateChecks[0]).toEqual([
      'aact_waiver_code_ar', 'ar', '2182247885673367', { bodyParameterCount: 4 },
    ])
    expect(calls.waApprovedTemplate).toHaveLength(1)
    expect(calls.waApprovedTemplate[0][0]).toBe('972599123456')
    expect(calls.waApprovedTemplate[0][1]).toBe('aact_waiver_code_ar')
    expect(calls.waApprovedTemplate[0][2]).toEqual([
      'طالب اختبار', 'AACT-INV-2026-0001', body.code,
      'https://aactacademy.com/?view=dashboard&tab=payments&invoice=AACT-INV-2026-0001&waiver=1',
    ])
    expect(calls.waApprovedTemplate[0][3]).toEqual({ languageCode: 'ar' })
    expect(calls.waTemplate).toHaveLength(0)
    expect(calls.outbound[0][0]).toMatchObject({
      waId: '972599123456', rawType: 'template', whatsappMessageId: 'wamid-waiver-template',
      meta: { templateName: 'aact_waiver_code_ar' }, requireSavedMessage: true,
    })
    expect(calls.outbound[0][0].text).toContain(body.code)
    expect(calls.outbound[0][0].text).toContain('dashboard&tab=payments')
  })

  test('template in review preserves email-only initial issuance without claiming WhatsApp sent', async () => {
    wabaConfigured = true
    waiverTemplateApproved = false
    const res = await POST(post({ paymentId: 'pay-1', waiverType: 'FULL_SCHOLARSHIP', reason: 'منحة دراسية معتمدة' }))
    const body = await res.json()
    expect(body.whatsapp).toBe('waiting_approval')
    expect(body.emailStatus).toBe('SENT')
    expect(calls.waApprovedTemplate).toHaveLength(0)
    expect(calls.waTemplate).toHaveLength(0)
    expect(calls.outbound).toHaveLength(0)
  })

  test('approved template replaces freeform resend even inside the customer-care window', async () => {
    wabaConfigured = true
    waiverTemplateApproved = true
    waivers = [waiverFixture()]
    conversation = { lastInboundAt: new Date() }
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(body.whatsapp).toBe('sent')
    expect(calls.waApprovedTemplate).toHaveLength(1)
    expect(calls.waApprovedTemplate[0][2][2]).toBe(body.code)
    expect(calls.waText).toHaveLength(0)
    expect(calls.waTemplate).toHaveLength(0)
  })

  test('unexpected IMAGE header never sends the body-only waiver template', async () => {
    wabaConfigured = true
    waiverTemplateApproved = true
    waiverTemplateHeaderFormat = 'IMAGE'
    waivers = [waiverFixture()]
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(body.whatsapp).toBe('template_pending')
    expect(calls.waApprovedTemplate).toHaveLength(0)
    expect(calls.waTemplate).toHaveLength(1)
  })

  test('Meta rejecting an approved template does not falsely report success or revoke the issued code', async () => {
    wabaConfigured = true
    waiverTemplateApproved = true
    waiverTemplateSendFails = true
    waivers = [waiverFixture()]
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(body.whatsapp).toBe('failed')
    expect(body.emailStatus).toBe('SENT')
    expect(waivers[1].status).toBe('ISSUED')
    expect(calls.outbound).toHaveLength(0)
    expect(calls.waTemplate).toHaveLength(0)
  })

  test('window open: cancels old ISSUED, creates new ISSUED, emails + WhatsApps the new code', async () => {
    waivers = [waiverFixture()]
    conversation = { lastInboundAt: new Date(Date.now() - 60 * 60 * 1000) }
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.code).toMatch(/^AACT-WV-/)
    expect(body.emailStatus).toBe('SENT')
    expect(body.whatsapp).toBe('sent')
    expect(waivers).toHaveLength(2)
    expect(waivers[0].status).toBe('CANCELLED')
    const created = waivers[1]
    expect(created.status).toBe('ISSUED')
    expect(created.waiverType).toBe('FULL_SCHOLARSHIP')
    expect(created.requestedAmountCents).toBe(null)
    expect(created.reason).toBe('منحة دراسية معتمدة')
    expect(new Date(created.expiresAt).getTime() - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000)
    expect(new Date(created.expiresAt).getTime() - Date.now()).toBeLessThan(8 * 24 * 60 * 60 * 1000)
    expect(calls.email).toHaveLength(1)
    expect(calls.email[0][1].code).toBe(body.code)
    expect(calls.waText).toHaveLength(1)
    expect(calls.waText[0][0]).toBe('970599123456')
    expect(calls.waText[0][1]).toContain(body.code)
    expect(calls.waText[0][1]).toContain('dashboard&tab=payments')
    expect(calls.waTemplate).toHaveLength(0)
    expect(calls.outbound).toHaveLength(1)
    expect(calls.outbound[0][0]).toMatchObject({
      waId: '970599123456', displayName: 'طالب اختبار',
      sender: 'HUMAN', rawType: 'text', whatsappMessageId: 'wamid-1',
      requireSavedMessage: true,
    })
    expect(calls.outbound[0][0].text).toBe(calls.waText[0][1])
    expect(calls.audit.map((a) => a[1])).toContain('PAYMENT_WAIVER_CODE_RESENT')
  })

  test('window closed: template sent, code still emailed, whatsapp reports template_pending', async () => {
    waivers = [waiverFixture()]
    conversation = { lastInboundAt: new Date(Date.now() - 25 * 60 * 60 * 1000) }
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('template_pending')
    expect(body.emailStatus).toBe('SENT')
    expect(calls.waTemplate).toHaveLength(1)
    expect(calls.waTemplate[0][0]).toBe('970599123456')
    expect(calls.waText).toHaveLength(0)
    expect(calls.outbound).toHaveLength(1)
    expect(calls.outbound[0][0]).toMatchObject({
      waId: '970599123456', sender: 'HUMAN', rawType: 'template',
      whatsappMessageId: 'wamid-2', requireSavedMessage: true,
      meta: { templateName: 'human_followup_ar' },
    })
    expect(calls.outbound[0][0].text).toContain('كود الإعفاء غير موجود في هذا القالب')
    expect(waivers[0].status).toBe('CANCELLED')
    expect(waivers[1].status).toBe('ISSUED')
  })

  test('no conversation at all behaves like a closed window', async () => {
    waivers = [waiverFixture()]
    conversation = null
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('template_pending')
    expect(calls.waTemplate).toHaveLength(1)
    expect(calls.waText).toHaveLength(0)
  })

  test('local Palestinian number archives to the international thread using application country', async () => {
    waivers = [waiverFixture()]
    conversation = { lastInboundAt: new Date() }
    paymentFixture.user.phone = '0599123456'
    paymentFixture.admission.phone = '0599123456'
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('sent')
    expect(calls.waText[0][0]).toBe('972599123456')
    expect(calls.conversationLookup[0].where.waIdHash).toBe('hash:972599123456')
    expect(calls.outbound[0][0].waId).toBe('972599123456')
  })

  test('Saudi local number archives with 966 from the application, not the student profile', async () => {
    waivers = [waiverFixture()]
    conversation = { lastInboundAt: new Date() }
    paymentFixture.user.phone = '0599123456'
    paymentFixture.user.country = 'فلسطين'
    paymentFixture.admission.phone = '0599123456'
    paymentFixture.admission.country = 'السعودية'
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    expect(res.status).toBe(200)
    expect(calls.waText[0][0]).toBe('966599123456')
    expect(calls.conversationLookup[0].where.waIdHash).toBe('hash:966599123456')
    expect(calls.outbound[0][0].waId).toBe('966599123456')
  })

  test('Meta wa_id wins over a country-derived number', async () => {
    waivers = [waiverFixture()]
    conversation = null
    paymentFixture.user.phone = '0599123456'
    paymentFixture.admission.phone = '0599123456'
    metaRecipientWaId = '970599123456'
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('template_pending')
    expect(calls.waTemplate[0][0]).toBe('972599123456')
    expect(calls.outbound[0][0].waId).toBe('970599123456')
    expect(calls.outbound[0][0].rawType).toBe('template')
  })

  test('missing registered country leaves the original number unchanged (no country guess)', async () => {
    waivers = [waiverFixture()]
    conversation = null
    paymentFixture.user.phone = '0599123456'
    paymentFixture.user.country = null
    paymentFixture.admission.phone = '0599123456'
    paymentFixture.admission.country = null
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('template_pending')
    expect(calls.waTemplate[0][0]).toBe('0599123456')
    expect(calls.outbound[0][0].waId).toBe('0599123456')
  })

  test('a number with an explicit international prefix is not changed by the application country', async () => {
    waivers = [waiverFixture()]
    conversation = null
    paymentFixture.user.phone = '+970599123456'
    paymentFixture.admission.phone = '+970599123456'
    paymentFixture.admission.country = 'السعودية'
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    expect(res.status).toBe(200)
    expect(calls.waTemplate[0][0]).toBe('970599123456')
    expect(calls.outbound[0][0].waId).toBe('970599123456')
  })

  test('digit-only Palestinian +970 dial code is already international and must not be prefixed again', async () => {
    waivers = [waiverFixture()]
    conversation = null
    paymentFixture.user.phone = '970599123456'
    paymentFixture.admission.phone = '970599123456'
    paymentFixture.admission.country = 'فلسطين'
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    expect(res.status).toBe(200)
    expect(calls.waTemplate[0][0]).toBe('970599123456')
    expect(calls.outbound[0][0].waId).toBe('970599123456')
  })

  test('archive failure warns the admin without falsely reporting a failed Meta send', async () => {
    waivers = [waiverFixture()]
    conversation = { lastInboundAt: new Date() }
    archiveShouldFail = true
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('sent')
    expect(body.whatsappArchiveWarning).toContain('تعذّر حفظها')
    expect(calls.waText).toHaveLength(1)
    expect(calls.outbound).toHaveLength(0)
    expect(waivers[1].status).toBe('ISSUED')
  })

  test('VERIFIED code: resend refused, old code untouched', async () => {
    waivers = [waiverFixture({ status: 'VERIFIED' })]
    conversation = { lastInboundAt: new Date() }
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(400)
    expect(String(body.error)).toContain('بانتظار الاعتماد')
    expect(waivers).toHaveLength(1)
    expect(waivers[0].status).toBe('VERIFIED')
    expect(calls.waiverCreate).toHaveLength(0)
    expect(calls.waiverUpdateMany).toHaveLength(0)
    expect(calls.email).toHaveLength(0)
    expect(calls.waText).toHaveLength(0)
    expect(calls.waTemplate).toHaveLength(0)
  })

  test('no ISSUED code: resend refused, nothing created', async () => {
    waivers = [waiverFixture({ status: 'CANCELLED' })]
    const first = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const firstBody = await first.json()
    expect(first.status).toBe(400)
    expect(String(firstBody.error)).toContain('لا يوجد كود إعفاء نشط')
    waivers = []
    const second = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    expect(second.status).toBe(400)
    expect(calls.waiverCreate).toHaveLength(0)
    expect(calls.email).toHaveLength(0)
  })

  test('no valid phone: resend still succeeds, whatsapp skipped', async () => {
    waivers = [waiverFixture()]
    paymentFixture.user.phone = ''
    paymentFixture.admission.phone = ''
    conversation = { lastInboundAt: new Date() }
    const res = await PATCH(patch({ action: 'RESEND', paymentId: 'pay-1' }))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.whatsapp).toBe('skipped')
    expect(body.emailStatus).toBe('SENT')
    expect(calls.waText).toHaveLength(0)
    expect(calls.waTemplate).toHaveLength(0)
    expect(waivers[1].status).toBe('ISSUED')
  })

  test('source pins: resend seam + mutually exclusive row buttons', () => {
    const route = readFileSync('src/app/api/admin/payments/waivers/route.ts', 'utf8')
    expect(route).toContain("action === 'RESEND'")
    expect(route).toContain('resendPaymentWaiverCode')
    const lib = readFileSync('src/lib/payment-waivers.ts', 'utf8')
    expect(lib).toContain('export async function resendPaymentWaiverCode')
    expect(lib).toContain('PAYMENT_WAIVER_CODE_RESENT')
    const ui = readFileSync('src/components/aact/AdminExtras.tsx', 'utf8')
    expect(ui).toContain('إعادة إرسال تحقق')
    expect(ui).toContain("body: JSON.stringify({ action: 'RESEND', paymentId: payment.id })")
    const rowStart = ui.indexOf('const activeWaiver = activeWaiverForPayment(p)')
    expect(rowStart).toBeGreaterThan(-1)
    const rowSlice = ui.slice(rowStart, rowStart + 4000)
    const verifiedAt = rowSlice.indexOf("activeWaiver?.status === 'VERIFIED'")
    const issuedAt = rowSlice.indexOf("activeWaiver?.status === 'ISSUED'")
    expect(verifiedAt).toBeGreaterThan(-1)
    expect(issuedAt).toBeGreaterThan(verifiedAt)
    expect(rowSlice.slice(verifiedAt, issuedAt)).toContain('اعتماد الإعفاء')
    expect(rowSlice.indexOf('إعادة إرسال تحقق')).toBeGreaterThan(issuedAt)
  })
})
