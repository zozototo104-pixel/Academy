/// <reference types="bun-types" />
import { describe, expect, mock, test } from 'bun:test'
import {
  buildCertificateCredential,
  resolveCertificateAccessMode,
  verifyCertificateCredential,
} from '../../src/lib/w3c/certificate-credential'
import { readFileSync } from 'node:fs'
import { applyCertificateNoticeDelivery, certificateNoticeCallback, certificateNoticeKey, certificateNoticeReceiptKey,
  dispatchCertificateNotice, isDefinitiveWhatsAppRejection, noticeView, reconcileCertificateNoticeReceipt,
  recordCertificateNoticeReceipt, type NoticeLedger } from '../../src/lib/certificate-identity'

function testNoticeLedger(): NoticeLedger {
  const records = new Map<string, string>()
  return {
    async read(key) { return records.get(key) ?? null },
    async insert(key, value) {
      if (records.has(key)) return false
      records.set(key, value)
      return true
    },
    async compareAndSet(key, previous, value) {
      if (records.get(key) !== previous) return false
      records.set(key, value)
      return true
    },
  }
}

describe('certificate student notification', () => {
  test('concurrent requests claim only one send for the same channel', async () => {
    const ledger = testNoticeLedger()
    const key = certificateNoticeKey('cert-a', 'email')
    let calls = 0
    const run = () => dispatchCertificateNotice(ledger, key, async () => null, async () => {
      calls++
      return { status: 'SENT' }
    })
    await Promise.all([run(), run(), run()])
    expect((await run()).view.status).toBe('SENT')
    expect(calls).toBe(1)
  })

  test('explicit failure may retry only the failed channel', async () => {
    const ledger = testNoticeLedger()
    let emails = 0
    let messages = 0
    const email = () => dispatchCertificateNotice(ledger, certificateNoticeKey('cert-b', 'email'), async () => null, async () => {
      emails++
      return { status: 'SENT' }
    })
    const whatsapp = () => dispatchCertificateNotice(ledger, certificateNoticeKey('cert-b', 'whatsapp'), async () => null, async () => {
      messages++
      return { status: messages === 1 ? 'RETRYABLE' : 'SENT' }
    })
    await Promise.all([email(), whatsapp()])
    await Promise.all([email(), whatsapp()])
    expect(emails).toBe(1)
    expect(messages).toBe(2)
  })

  test('uncertain provider outcomes are not replayed', async () => {
    const ledger = testNoticeLedger()
    const key = certificateNoticeKey('cert-c', 'whatsapp')
    let calls = 0
    const run = () => dispatchCertificateNotice(ledger, key, async () => null, async () => {
      calls++
      throw new Error('provider response lost')
    })
    expect((await run()).view.status).toBe('UNKNOWN')
    expect((await run()).view.status).toBe('UNKNOWN')
    expect(calls).toBe(1)
  })

  test('stale claims and corrupt records never become sendable', () => {
    expect(noticeView('damaged').status).toBe('UNKNOWN')
    const raw = JSON.stringify({ version: 1, status: 'SENDING', claimId: 'test', at: '2026-01-01T00:00:00.000Z' })
    expect(noticeView(raw, Date.parse('2026-01-01T00:00:05.000Z')).status).toBe('SENDING')
    expect(noticeView(raw, Date.parse('2026-01-01T00:20:00.000Z')).status).toBe('UNKNOWN')
  })

  test('missing configuration does not burn the delivery claim', async () => {
    const ledger = testNoticeLedger()
    const key = certificateNoticeKey('cert-d', 'email')
    let calls = 0
    const send = async () => { calls++; return { status: 'SENT' as const } }
    expect((await dispatchCertificateNotice(ledger, key, async () => 'not configured', send)).view.status).toBe('BLOCKED')
    expect(await ledger.read(key)).toBeNull()
    expect((await dispatchCertificateNotice(ledger, key, async () => null, send)).view.status).toBe('SENT')
    expect(calls).toBe(1)
  })

  test('the three cards use the same control and QR URL builder', () => {
    const source = (file: string) => readFileSync(new URL('../../src/' + file, import.meta.url), 'utf8')
    for (const [file, kind] of [
      ['AdminExtras.tsx', 'regular'], ['AdminComprehensiveExamTab.tsx', 'comprehensive'], ['AdminLegacyGraduatesTab.tsx', 'legacy'],
    ]) {
      const card = source('components/aact/' + file)
      expect(card).toContain('<CertificateStudentNotifyButton')
      expect(card).toContain('source="' + kind + '"')
    }
    const route = source('app/api/admin/certificates/route.ts')
    expect(route).toContain('certificateVerificationUrl(cert)')
    expect(route).toContain('sendOfficialWhatsAppTemplate(ctx.phone!, certificateNoticeTemplate, ctx.parameters')
    expect(source('lib/legacy-certificate-files.ts')).toContain('certificateVerificationUrl({ qrToken: input.qrToken })')
  })
})

describe('certificate WhatsApp receipt recovery', () => {
  test('definite Meta rejection is retryable; network ambiguity and server errors are not', () => {
    expect(isDefinitiveWhatsAppRejection(401, 190, false)).toBe(true)
    expect(isDefinitiveWhatsAppRejection(400, 132001, false)).toBe(true)
    expect(isDefinitiveWhatsAppRejection(403, 131005, false)).toBe(true)
    expect(isDefinitiveWhatsAppRejection(429, 130429, false)).toBe(true)
    expect(isDefinitiveWhatsAppRejection(408, 190, false)).toBe(false)
    expect(isDefinitiveWhatsAppRejection(500, 131000, false)).toBe(false)
    expect(isDefinitiveWhatsAppRejection(400, undefined, false)).toBe(false)
    expect(isDefinitiveWhatsAppRejection(400, 190, true)).toBe(false)
  })

  test('early FAILED callback beats HTTP acceptance, retries WhatsApp only, and stale callbacks cannot unlock the newer send', async () => {
    const ledger = testNoticeLedger()
    const id = 'cert-early'
    const key = certificateNoticeKey(id, 'whatsapp')
    let emailCalls = 0
    let waCalls = 0
    let oldCallback = ''
    let currentCallback = ''
    const email = () => dispatchCertificateNotice(ledger, certificateNoticeKey(id, 'email'), async () => null, async () => {
      emailCalls++
      return { status: 'SENT' }
    })
    const wa = () => dispatchCertificateNotice(ledger, key, async () => null, async claim => {
      waCalls++
      const callback = certificateNoticeCallback(id, claim)
      if (waCalls === 1) {
        oldCallback = callback
        expect(await applyCertificateNoticeDelivery(ledger, callback, 'wamid.old', 'FAILED')).toBe(true)
        return { status: 'SENT', providerMessageId: 'wamid.old' }
      }
      currentCallback = callback
      return { status: 'SENT', providerMessageId: 'wamid.new' }
    })
    const [, first] = await Promise.all([email(), wa()])
    expect(first.view.status).toBe('RETRYABLE')
    expect(first.view.deliveryStatus).toBe('FAILED')
    const [, second] = await Promise.all([email(), wa()])
    expect(second.view.status).toBe('SENT')
    expect(await applyCertificateNoticeDelivery(ledger, oldCallback, 'wamid.old', 'FAILED')).toBe(false)
    expect(await applyCertificateNoticeDelivery(ledger, currentCallback, 'wrong-message', 'FAILED')).toBe(false)
    expect(await applyCertificateNoticeDelivery(ledger, currentCallback, 'wamid.new', 'DELIVERED')).toBe(true)
    expect(await applyCertificateNoticeDelivery(ledger, currentCallback, 'wamid.new', 'FAILED')).toBe(true)
    expect(await applyCertificateNoticeDelivery(ledger, currentCallback, 'wamid.new', 'READ')).toBe(true)
    expect(await applyCertificateNoticeDelivery(ledger, currentCallback, 'wamid.new', 'SENT')).toBe(true)
    expect(noticeView(await ledger.read(key)).deliveryStatus).toBe('READ')
    await Promise.all([email(), wa()])
    expect(emailCalls).toBe(1)
    expect(waCalls).toBe(2)
  })

  test('callback-less FAILED receipt saved before the HTTP result unlocks only that message', async () => {
    const ledger = testNoticeLedger()
    const id = 'cert-no-callback'
    const key = certificateNoticeKey(id, 'whatsapp')
    const receiptKey = certificateNoticeReceiptKey('wamid.early')
    await dispatchCertificateNotice(ledger, key, async () => null, async () => {
      await recordCertificateNoticeReceipt(ledger, receiptKey, 'FAILED')
      return { status: 'SENT', providerMessageId: 'wamid.early' }
    })
    const sync = () => reconcileCertificateNoticeReceipt(ledger, id, message => ledger.read(certificateNoticeReceiptKey(message)))
    expect(noticeView(await sync()).status).toBe('RETRYABLE')
    const next = await dispatchCertificateNotice(ledger, key, async () => null, async () => ({ status: 'SENT', providerMessageId: 'wamid.later' }))
    expect(next.view.status).toBe('SENT')
    expect(noticeView(await sync()).status).toBe('SENT')
  })

  test('signed callback resolves a lost HTTP response without resending', async () => {
    const ledger = testNoticeLedger()
    const id = 'cert-lost'
    const key = certificateNoticeKey(id, 'whatsapp')
    let callback = ''
    let calls = 0
    const run = () => dispatchCertificateNotice(ledger, key, async () => null, async claim => {
      calls++
      callback = certificateNoticeCallback(id, claim)
      throw new Error('lost response')
    })
    expect((await run()).view.status).toBe('UNKNOWN')
    expect((await run()).view.status).toBe('UNKNOWN')
    expect(await applyCertificateNoticeDelivery(ledger, callback, 'wamid.lost', 'DELIVERED')).toBe(true)
    expect((await run()).view.deliveryStatus).toBe('DELIVERED')
    expect(calls).toBe(1)
  })
})

// Real template sender, isolated network/provider dependencies. These tests
// do not use an access token from the environment or contact Meta.
mock.module('@/lib/db', () => ({ db: {} }))
mock.module('@/lib/platform-agent', () => ({ platformPublicAgentComplete: async () => '' }))
mock.module('@/lib/settings', () => ({ getOfficialContact: async () => ({}) }))
mock.module('@/lib/whatsapp-conversations', () => ({ hashWhatsAppId: (value: string) => value }))

describe('real Meta template request classification', () => {
  test('structured HTTP errors retain the original error text and a safe rejection classification', async () => {
    const { sendOfficialWhatsAppTemplate, WhatsAppTemplateRequestError } = await import('../../src/lib/whatsapp-cloud')
    const fetchBefore = globalThis.fetch
    const tokenBefore = process.env.WHATSAPP_ACCESS_TOKEN
    const phoneBefore = process.env.WHATSAPP_PHONE_NUMBER_ID
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token-not-real'
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'test-phone'
    try {
      for (const [status, code, retry] of [[401, 190, true], [403, 131005, true], [500, 131000, false]] as const) {
        globalThis.fetch = Object.assign(async () => new Response(JSON.stringify({ error: { code, message: 'provider rejected' } }), { status }), { preconnect: fetchBefore.preconnect })
        try {
          await sendOfficialWhatsAppTemplate('970599000000', 'certificate_ready_ar', ['name', 'serial', 'https://example.test/cert'])
          throw new Error('expected rejection')
        } catch (error) {
          expect(error).toBeInstanceOf(WhatsAppTemplateRequestError)
          if (!(error instanceof WhatsAppTemplateRequestError)) throw error
          expect(error.message).toBe('provider rejected')
          expect(isDefinitiveWhatsAppRejection(error.httpStatus, error.errorCode, error.hasMessageId)).toBe(retry)
        }
      }
    } finally {
      globalThis.fetch = fetchBefore
      if (tokenBefore === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN
      else process.env.WHATSAPP_ACCESS_TOKEN = tokenBefore
      if (phoneBefore === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID
      else process.env.WHATSAPP_PHONE_NUMBER_ID = phoneBefore
    }
  })

  test('callback is certificate-only and leaves other approved template parameters unchanged', async () => {
    const { sendOfficialWhatsAppTemplate } = await import('../../src/lib/whatsapp-cloud')
    const fetchBefore = globalThis.fetch
    const tokenBefore = process.env.WHATSAPP_ACCESS_TOKEN
    const phoneBefore = process.env.WHATSAPP_PHONE_NUMBER_ID
    const requests: any[] = []
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token-not-real'
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'test-phone'
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.test' }] }), { status: 200 })
    }) as typeof fetch
    try {
      const callback = certificateNoticeCallback('cert-test', 'a'.repeat(32))
      await sendOfficialWhatsAppTemplate('970599000000', 'certificate_ready_ar', ['name', 'serial', 'https://example.test/cert'], { languageCode: 'ar', callbackData: callback })
      await sendOfficialWhatsAppTemplate('970599000000', 'comprehensive_exam_invite_ar', ['name', 'exam', 'date', 'https://example.test/exam'], { languageCode: 'ar' })
      expect(requests[0].biz_opaque_callback_data).toBe(callback)
      expect(requests[0].template.name).toBe('certificate_ready_ar')
      expect(requests[0].template.components[0].parameters).toHaveLength(3)
      expect(requests[1].biz_opaque_callback_data).toBeUndefined()
      expect(requests[1].template.name).toBe('comprehensive_exam_invite_ar')
      expect(requests[1].template.components[0].parameters).toHaveLength(4)
    } finally {
      globalThis.fetch = fetchBefore
      if (tokenBefore === undefined) delete process.env.WHATSAPP_ACCESS_TOKEN
      else process.env.WHATSAPP_ACCESS_TOKEN = tokenBefore
      if (phoneBefore === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID
      else process.env.WHATSAPP_PHONE_NUMBER_ID = phoneBefore
    }
  })
})

// Guard: وضع الإفصاح المنقّح في مكوّن اعتماد W3C نفسه.
// البحث بالرقم التسلسلي لا يزرع qrToken في أي حقل من الاعتماد (لا في
// verificationToken ولا في الروابط ولا في المعرفات)، ويحجب التقدير،
// ويظل إثبات HMAC صالحًا على الحمولة المنقحة.

const CERT: any = {
  id: 'cert-lib-1',
  serial: 'AACT-C-2026-00042',
  qrToken: '0123456789abcdef0123456789abcdef',
  type: 'DIPLOMA',
  holderName: 'طالب اختبار المكتبة',
  program: 'دبلوم اختبار المكتبة',
  grade: 'امتياز',
  country: 'فلسطين',
  issuedAt: new Date('2026-01-15T00:00:00Z'),
  valid: true,
  userId: 'user-lib-1',
  enrollmentId: null,
  admissionId: null,
  agentId: null,
}

describe('resolveCertificateAccessMode', () => {
  test('the qrToken itself is TOKEN mode; serial and legacy serial are SERIAL mode', () => {
    expect(resolveCertificateAccessMode(CERT, CERT.qrToken)).toBe('TOKEN')
    expect(resolveCertificateAccessMode(CERT, CERT.serial)).toBe('SERIAL')
    expect(resolveCertificateAccessMode(CERT, 'LEG-0042')).toBe('SERIAL')
    expect(resolveCertificateAccessMode(CERT, '')).toBe('SERIAL')
  })
})

describe('buildCertificateCredential disclosure modes', () => {
  test('default (token) mode keeps verificationToken, grade and token-based URLs', () => {
    const credential = buildCertificateCredential(CERT)
    expect(credential.evidence[0].verificationToken).toBe(CERT.qrToken)
    expect(credential.credentialSubject.grade).toBe(CERT.grade)
    expect(credential.id.includes(CERT.qrToken)).toBe(true)
    expect(verifyCertificateCredential(credential)).toBe(true)
  })

  test('SERIAL mode embeds the qrToken nowhere and withholds the grade', () => {
    const credential = buildCertificateCredential(CERT, { accessMode: 'SERIAL' })
    const serialized = JSON.stringify(credential)
    expect(serialized.includes(CERT.qrToken)).toBe(false)
    expect(credential.evidence[0].verificationToken).toBeUndefined()
    expect(credential.credentialSubject.grade).toBeNull()
    expect(credential.credentialSubject.certificateSerial).toBe(CERT.serial)
    expect(credential.id.includes(CERT.serial)).toBe(true)
    // الإثبات يُحسب على الحمولة المنقحة نفسها فيظل قابلًا للتحقق.
    expect(verifyCertificateCredential(credential)).toBe(true)
  })
})
