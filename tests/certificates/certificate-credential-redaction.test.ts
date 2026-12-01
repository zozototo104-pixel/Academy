/// <reference types="bun-types" />
import { describe, expect, test } from 'bun:test'
import {
  buildCertificateCredential,
  resolveCertificateAccessMode,
  verifyCertificateCredential,
} from '../../src/lib/w3c/certificate-credential'
import { readFileSync } from 'node:fs'
import { certificateNoticeKey, dispatchCertificateNotice, noticeView, type NoticeLedger } from '../../src/lib/certificate-identity'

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
