import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'

// The real mailer, with only the db mocked: SMTP/Resend are unconfigured, so
// every send lands as SKIPPED — but the emailLog row records the FINAL
// recipient, which is exactly what the notification-email reroute decides.
const logs: any[] = []
let configRows: Array<{ key: string; value: string }> = []
let smtpCalls = 0
let resendCalls = 0
let smtpInput: { to: string } | null = null
let smtpSend: () => Promise<{ accepted: string[]; rejected: string[] }> = async () => { throw new Error('Unexpected SMTP call') }
let resendSend: () => Promise<Response> = async () => { throw new Error('Unexpected Resend call') }
const fetchBefore = globalThis.fetch
const envKeys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_NAME', 'SMTP_ENABLED', 'RESEND_API_KEY', 'MAIL_FROM', 'RESEND_FROM']
const previousEnv = new Map<string, string | undefined>()
mock.module('nodemailer', () => ({
  default: {
    createTransport: () => ({
      sendMail: async (input: { to: string }) => { smtpCalls++; smtpInput = input; return smtpSend() },
    }),
  },
}))

beforeEach(() => {
  configRows = []
  logs.length = 0
  smtpCalls = 0
  resendCalls = 0
  smtpInput = null
  smtpSend = async () => { throw new Error('Unexpected SMTP call') }
  resendSend = async () => { throw new Error('Unexpected Resend call') }
  for (const key of envKeys) {
    previousEnv.set(key, process.env[key])
    delete process.env[key]
  }
  globalThis.fetch = Object.assign(async () => { resendCalls++; return resendSend() }, { preconnect: fetchBefore.preconnect })
})
afterEach(() => {
  globalThis.fetch = fetchBefore
  for (const key of envKeys) {
    const value = previousEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  previousEnv.clear()
})

function configureSmtp() {
  configRows.push(...Object.entries({
    SMTP_ENABLED: '1', SMTP_HOST: 'smtp.example.test',
    SMTP_USER: 'sender@example.test', SMTP_PASS: 'fake-password',
    SMTP_FROM: 'sender@example.test',
  }).map(([key, value]) => ({ key, value })))
}
function configureResend() {
  configRows.push({ key: 'RESEND_API_KEY', value: 'fake-test-key' }, { key: 'MAIL_FROM', value: 'sender@example.test' })
}
function smtpError(code: string, command: string, responseCode?: number) {
  return Object.assign(new Error('simulated SMTP failure'), { code, command, responseCode })
}
const dbMock = {
  user: {
    findUnique: async ({ where }: any) =>
      where.email === 'old@student.com' ? { notificationEmail: 'inbox@new.com' } : null,
  },
  setting: { findMany: async ({ where }: any) => configRows.filter(row => where.key.in.includes(row.key)) },
  emailLog: { create: async ({ data }: any) => { logs.push(data); return data } },
}
mock.module('@/lib/db', () => ({ db: dbMock }))

const mailer = await import('@/lib/mailer')

describe('durable research notice delivery', () => {
  const input = { to: 'old@student.com', subject: 'إشعار بحث', event: 'DEFENSE', html: '<p>اختبار</p>', deliveryPolicy: 'DURABLE_EXACT' as const }
  test('ledger-selected recipient is exact; confirmed SMTP success is recorded once', async () => {
    configureSmtp(); configureResend()
    smtpSend = async () => ({ accepted: [input.to], rejected: [] })
    expect(await mailer.sendEmailDetailed(input)).toBe('SENT')
    expect(smtpInput?.to).toBe(input.to)
    expect(smtpCalls).toBe(1); expect(resendCalls).toBe(0)
    expect(logs[0].error).toBe('RESEARCH_OUTBOX_EMAIL_SMTP_ACCEPTED')
  })
  test('lost SMTP acknowledgment is UNKNOWN; never sends through fallback', async () => {
    configureSmtp(); configureResend()
    smtpSend = async () => { throw smtpError('ETIMEDOUT', 'DATA') }
    expect(await mailer.sendEmailDetailed(input)).toBe('UNKNOWN')
    expect(smtpCalls).toBe(1); expect(resendCalls).toBe(0)
    expect(logs[0].error).toBe('RESEARCH_OUTBOX_EMAIL_SMTP_UNCONFIRMED')
  })
})

describe('notification email routing in sendEmailDetailed', () => {
  test('ordinary platform mail is delivered to the confirmed notification email, not the full login mailbox', async () => {
    logs.length = 0
    await mailer.sendEmail({ to: 'old@student.com', subject: 'نتيجة اختبار', event: 'TEST_EVENT', html: '<p>أهلاً</p>' })
    expect(logs.length).toBe(1)
    expect(logs[0].to).toBe('inbox@new.com')
  })

  test('password reset stays on the LOGIN email (identity mail never reroutes)', async () => {
    logs.length = 0
    await mailer.emailPasswordReset('old@student.com', 'طالب', 'https://example.test/reset?token=x')
    expect(logs.length).toBe(1)
    expect(logs[0].to).toBe('old@student.com')
  })

  test('account verification stays on the exact address given', async () => {
    logs.length = 0
    await mailer.emailVerifyAccount('old@student.com', 'طالب', 'https://example.test/verify?token=x')
    expect(logs.length).toBe(1)
    expect(logs[0].to).toBe('old@student.com')
  })

  test('an email-change confirmation goes to the NEW address itself (it is not a login email, so no reroute)', async () => {
    logs.length = 0
    await mailer.emailEmailChangeConfirm('fresh@new.com', 'طالب', 'https://example.test/verify?token=x', 'NOTIFICATION')
    expect(logs.length).toBe(1)
    expect(logs[0].to).toBe('fresh@new.com')
  })

  test('an address with no account/notification email is delivered unchanged', async () => {
    logs.length = 0
    await mailer.sendEmail({ to: 'someone@else.com', subject: 'رسالة', event: 'TEST_EVENT', html: '<p>أهلاً</p>' })
    expect(logs.length).toBe(1)
    expect(logs[0].to).toBe('someone@else.com')
  })
})

describe('certificate email exact delivery and retry classification', () => {
  const input = { to: 'old@student.com', subject: 'Certificate ready', event: 'CERTIFICATE_VERIFIED', html: '<p>Test certificate</p>', identityMail: true }
  const send = () => mailer.sendCertificateNoticeEmail(input)

  test('confirmed SMTP acceptance uses the exact recipient and never calls Resend', async () => {
    configureSmtp()
    configureResend()
    smtpSend = async () => ({ accepted: [input.to], rejected: [] })
    expect(await send()).toBe('SENT')
    expect(smtpInput?.to).toBe(input.to)
    expect(smtpCalls).toBe(1)
    expect(resendCalls).toBe(0)
    expect(logs[0].status).toBe('SENT')
  })

  test('SMTP credential rejection is retryable after correction if no fallback is configured', async () => {
    configureSmtp()
    smtpSend = async () => { throw smtpError('EAUTH', 'AUTH PLAIN', 535) }
    expect(await send()).toBe('RETRYABLE')
    expect(resendCalls).toBe(0)
    expect(logs[0].status).toBe('FAILED')
    smtpSend = async () => ({ accepted: [input.to], rejected: [] })
    expect(await send()).toBe('SENT')
    expect(smtpCalls).toBe(2)
  })

  test('SMTP explicit rejection can safely use the configured Resend fallback', async () => {
    configureSmtp()
    configureResend()
    smtpSend = async () => { throw smtpError('EENVELOPE', 'RCPT TO', 550) }
    resendSend = async () => new Response(JSON.stringify({ id: 'email-test-accepted' }), { status: 200 })
    expect(await send()).toBe('SENT')
    expect(smtpCalls).toBe(1)
    expect(resendCalls).toBe(1)
    expect(logs[0].error).toBe('CERTIFICATE_EMAIL_RESEND_SENT_AFTER_SMTP_REJECTION')
  })

  test('an SMTP timeout or lost reply after DATA never triggers fallback', async () => {
    configureSmtp()
    configureResend()
    for (const error of [smtpError('ETIMEDOUT', 'DATA'), smtpError('ECONNECTION', 'CONN'), smtpError('ESOCKET', 'DATA')]) {
      smtpSend = async () => { throw error }
      expect(await send()).toBe('UNKNOWN')
    }
    expect(smtpCalls).toBe(3)
    expect(resendCalls).toBe(0)
    expect(logs.every(log => log.error === 'CERTIFICATE_EMAIL_SMTP_UNCONFIRMED')).toBe(true)
  })

  test('an SMTP result with no accepted or definitively rejected recipient remains uncertain', async () => {
    configureSmtp()
    configureResend()
    smtpSend = async () => ({ accepted: [], rejected: [] })
    expect(await send()).toBe('UNKNOWN')
    expect(resendCalls).toBe(0)
  })

  test('structured Resend credential rejection is retryable but a timeout or 5xx is not', async () => {
    configureResend()
    resendSend = async () => new Response(JSON.stringify({ name: 'validation_error', message: 'Invalid API key' }), { status: 401 })
    expect(await send()).toBe('RETRYABLE')
    resendSend = async () => new Response(JSON.stringify({ name: 'internal_server_error', message: 'Unknown' }), { status: 500 })
    expect(await send()).toBe('UNKNOWN')
    resendSend = async () => { throw new Error('lost response') }
    expect(await send()).toBe('UNKNOWN')
    resendSend = async () => new Response(JSON.stringify({ id: 'accepted-id' }), { status: 200 })
    expect(await send()).toBe('SENT')
    expect(smtpCalls).toBe(0)
    expect(resendCalls).toBe(4)
  })

  test('definite SMTP pre-delivery errors and explicit negative replies are distinct from ambiguous errors', () => {
    expect(mailer.isDefinitiveSmtpRejection(smtpError('EDNS', 'CONN'))).toBe(true)
    expect(mailer.isDefinitiveSmtpRejection(smtpError('EAUTH', 'AUTH', 535))).toBe(true)
    expect(mailer.isDefinitiveSmtpRejection(Object.assign(smtpError('ESOCKET', 'CONN'), { syscall: 'connect', errno: 'ECONNREFUSED' }))).toBe(true)
    expect(mailer.isDefinitiveSmtpRejection(smtpError('EMESSAGE', 'DATA', 451))).toBe(true)
    expect(mailer.isDefinitiveSmtpRejection(smtpError('EMESSAGE', 'DATA'))).toBe(false)
    expect(mailer.isDefinitiveSmtpRejection(smtpError('ETIMEDOUT', 'CONN'))).toBe(false)
    expect(mailer.isDefinitiveSmtpRejection(smtpError('ESOCKET', 'DATA'))).toBe(false)
  })

  test('unstructured Resend errors, an idempotency conflict and empty success responses cannot unlock retry', () => {
    expect(mailer.classifyCertificateResendResponse(400, {})).toBe('UNKNOWN')
    expect(mailer.classifyCertificateResendResponse(409, { name: 'conflict', message: 'Conflict' })).toBe('UNKNOWN')
    expect(mailer.classifyCertificateResendResponse(200, {})).toBe('UNKNOWN')
    expect(mailer.classifyCertificateResendResponse(401, { name: 'auth_error', message: 'Invalid token', id: 'accepted' })).toBe('UNKNOWN')
    expect(mailer.classifyCertificateResendResponse(429, { name: 'rate_limit_exceeded', message: 'Rate limited' })).toBe('RETRYABLE')
  })

  test('missing mail configuration and invalid recipient do not submit a message', async () => {
    expect(await send()).toBe('RETRYABLE')
    expect(await mailer.sendCertificateNoticeEmail({ ...input, to: 'one@example.test,two@example.test' })).toBe('RETRYABLE')
    expect(smtpCalls).toBe(0)
    expect(resendCalls).toBe(0)
  })
})

describe('SMTP enablement without saved database settings', () => {
  // Regression: the isolated Chromium journey runs against a fresh database
  // with no SMTP rows and configures SMTP purely through the environment.
  // getSmtpConfig used to read SMTP_ENABLED only from the database, so an
  // absent row disabled SMTP and the verification email was never sent.
  function configureEnvSmtp(enabled: string) {
    process.env.SMTP_ENABLED = enabled
    process.env.SMTP_HOST = 'smtp.example.test'
    process.env.SMTP_PORT = '2526'
    process.env.SMTP_USER = 'sender@example.test'
    process.env.SMTP_PASS = 'fake-password'
    process.env.SMTP_FROM = 'sender@example.test'
  }

  test('env-only SMTP stays enabled when no database row exists', async () => {
    configureEnvSmtp('1')
    const cfg = await mailer.getSmtpConfig()
    expect(cfg.enabled).toBe(true)
    expect(cfg.host).toBe('smtp.example.test')
    expect(cfg.port).toBe(2526)
    smtpSend = async () => ({ accepted: ['learner@example.test'], rejected: [] })
    expect(await mailer.sendEmail({ to: 'learner@example.test', subject: 'تأكيد', event: 'EMAIL_VERIFICATION', html: '<p>اختبار</p>', identityMail: true })).toBe(true)
    expect(smtpCalls).toBe(1)
    expect(resendCalls).toBe(0)
  })

  test('env SMTP_ENABLED=0 disables SMTP when no database row exists', async () => {
    configureEnvSmtp('0')
    expect((await mailer.getSmtpConfig()).enabled).toBe(false)
    expect(await mailer.sendEmail({ to: 'learner@example.test', subject: 'تأكيد', event: 'EMAIL_VERIFICATION', html: '<p>اختبار</p>', identityMail: true })).toBe(false)
    expect(smtpCalls).toBe(0)
  })

  test('a saved database row still wins over the environment', async () => {
    configureEnvSmtp('1')
    configRows.push({ key: 'SMTP_ENABLED', value: '0' })
    expect((await mailer.getSmtpConfig()).enabled).toBe(false)
    configRows.splice(configRows.findIndex(row => row.key === 'SMTP_ENABLED'), 1)
    configRows.push({ key: 'SMTP_ENABLED', value: '1' })
    expect((await mailer.getSmtpConfig()).enabled).toBe(true)
  })
})
