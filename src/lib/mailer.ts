import nodemailer from 'nodemailer'
import { db } from '@/lib/db'
import { hasAactTestRecipient } from '@/lib/prod-safety'
import { unsealSettingSecret } from '@/lib/secret-crypto'

export interface SmtpConfig {
  host: string
  port: number
  secure: boolean
  user: string
  pass: string
  from: string
  fromName: string
  enabled: boolean
}

export interface SendEmailInput {
  to: string
  subject: string
  event: string
  html: string
  text?: string
  // Identity/security mail (verification, password reset, email-change
  // confirmations and notices) is always delivered to the exact address
  // given; all other mail is rerouted to the account's notificationEmail
  // when one is set (see sendEmailDetailed).
  identityMail?: boolean
}

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://aactacademy.com'

function env(name: string): string {
  try {
    return process.env[name] || ''
  } catch {
    return ''
  }
}

function plainText(html: string): string {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

function appLink(path: string): string {
  if (!APP_URL) return path
  return APP_URL.replace(/\/$/, '') + path
}

function escapeHtml(s: unknown): string {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
}

function greeting(name?: string | null): string {
  return `عزيزي/عزيزتي <strong>${escapeHtml(name || 'الطالب')}</strong>`
}

export function infoRows(rows: { label: string; value: string }[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:12px 0;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">${rows
    .map((r, i) => `<tr style="background:${i % 2 ? '#f8fafc' : '#ffffff'};"><td style="padding:10px 14px;color:#64748b;font-size:12px;font-weight:700;width:38%;">${escapeHtml(r.label)}</td><td style="padding:10px 14px;color:#0f2b46;font-size:13px;font-weight:800;">${escapeHtml(r.value)}</td></tr>`)
    .join('')}</table>`
}

export function emailTemplate(title: string, bodyHtml: string, cta?: { label: string; url: string }): string {
  const year = new Date().getFullYear()
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#eef2f6;font-family:'Segoe UI',Tahoma,Arial,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f6;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr><td style="background:#0f2b46;border-radius:16px 16px 0 0;padding:24px;text-align:center;">
          <div style="color:#e0b83a;font-size:22px;font-weight:800;">🎓 الأكاديمية الأمريكية</div>
          <div style="color:#c9a227;font-size:12px;font-weight:600;margin-top:4px;">للاستشارات والتدريب — AACT · EST. 2016</div>
        </td></tr>
        <tr><td style="background:#ffffff;padding:32px 28px;">
          <h1 style="margin:0 0 16px;color:#0f2b46;font-size:20px;font-weight:800;">${escapeHtml(title)}</h1>
          <div style="color:#334155;font-size:14px;line-height:1.9;">${bodyHtml}</div>
          ${cta ? `<div style="text-align:center;margin-top:28px;"><a href="${escapeHtml(cta.url)}" style="background:#c9a227;color:#0f2b46;text-decoration:none;padding:12px 32px;border-radius:10px;font-weight:800;font-size:14px;display:inline-block;">${escapeHtml(cta.label)}</a></div>` : ''}
        </td></tr>
        <tr><td style="background:#f7edd0;padding:16px 24px;text-align:center;color:#5c4d1a;font-size:11px;line-height:1.8;border-radius:0 0 16px 16px;">
          هذه رسالة آلية من منصة الأكاديمية الأمريكية للاستشارات والتدريب — لا ترد عليها مباشرة.<br/>
          بناء القيادات، صقل المهارات · Building Leaders, Refining Skills
        </td></tr>
      </table>
      <div style="color:#94a3b8;font-size:10px;margin-top:12px;">© ${year} American Academy for Consulting and Training</div>
    </td></tr>
  </table>
</body>
</html>`
}

export async function getSmtpConfig(): Promise<SmtpConfig> {
  const rows = await db.setting.findMany({
    where: { key: { in: ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_NAME', 'SMTP_ENABLED'] } },
  }).catch(() => [])
  const map: Record<string, string> = {}
  for (const r of rows) map[r.key] = r.value
  const host = map.SMTP_HOST || env('SMTP_HOST') || ''
  const port = parseInt(map.SMTP_PORT || env('SMTP_PORT') || '587', 10) || 587
  const user = map.SMTP_USER || env('SMTP_USER') || ''
  const pass = unsealSettingSecret(map.SMTP_PASS) || env('SMTP_PASS') || ''
  const from = map.SMTP_FROM || env('SMTP_FROM') || user
  const fromName = map.SMTP_NAME || env('SMTP_NAME') || 'الأكاديمية الأمريكية للاستشارات والتدريب'
  // A saved database row wins (admin-panel control). Otherwise the
  // environment decides: a fresh database — isolated journey, disposable
  // QA — has no SMTP rows, so env-only SMTP must stay enabled. Absent
  // everywhere, SMTP stays enabled when host/user/pass are configured.
  const enabledRaw = map.SMTP_ENABLED ?? env('SMTP_ENABLED')
  const enabledSetting = enabledRaw !== '' ? enabledRaw === '1' : true
  return { host, port, secure: port === 465, user, pass, from, fromName, enabled: enabledSetting && !!host && !!user && !!pass }
}

async function getResendConfig(): Promise<{ apiKey: string; from: string }> {
  const rows: { key: string; value: string }[] = await db.setting
    .findMany({ where: { key: { in: ['RESEND_API_KEY', 'MAIL_FROM', 'RESEND_FROM'] } } })
    .catch(() => [])
  const map: Record<string, string> = {}
  for (const r of rows) map[r.key] = r.value
  return {
    apiKey: unsealSettingSecret(map.RESEND_API_KEY) || env('RESEND_API_KEY') || '',
    from: map.MAIL_FROM || map.RESEND_FROM || env('MAIL_FROM') || env('RESEND_FROM') || '',
  }
}

export async function isEmailDeliveryConfigured(): Promise<boolean> {
  const smtp = await getSmtpConfig().catch(() => null)
  if (smtp?.enabled) return true
  const resend = await getResendConfig().catch(() => null)
  return !!(resend?.apiKey && resend?.from)
}

async function sendWithResend(input: SendEmailInput): Promise<boolean> {
  const { apiKey, from } = await getResendConfig()
  if (!apiKey || !from) return false
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [input.to], subject: input.subject, html: input.html, text: input.text || plainText(input.html) }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({} as any))
    throw new Error(data?.message || data?.error || `Resend error ${res.status}`)
  }
  return true
}

export type EmailDeliveryStatus = 'SENT' | 'SKIPPED' | 'FAILED'

// Certificate notices have a durable per-channel claim. Unlike the legacy
// mailer, they must distinguish an explicit rejection from an uncertain
// send, and must never fall back to another provider after an uncertain send.
export type CertificateNoticeEmailStatus = 'SENT' | 'RETRYABLE' | 'UNKNOWN'

export function isDefinitiveSmtpRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; command?: unknown; responseCode?: unknown; syscall?: unknown; errno?: unknown }
  const code = String(e.code || '').toUpperCase()
  const command = String(e.command || '').toUpperCase()
  // Nodemailer reports DNS and authentication failures before submitting mail.
  if (code === 'EDNS' || code === 'EAUTH') return true
  // A connect syscall failure is pre-delivery. A generic socket/timeout error
  // (even with command CONN) can instead mean the final SMTP reply was lost.
  if (command === 'CONN' && (code === 'ECONNREFUSED' || e.errno === 'ECONNREFUSED' || e.syscall === 'connect')) return true
  const reply = e.responseCode
  if (typeof reply !== 'number' || !Number.isInteger(reply) || reply < 400 || reply >= 600) return false
  return (code === 'EENVELOPE' && /^(MAIL FROM|RCPT TO)(?:\s|$)/.test(command)) ||
    (code === 'EMESSAGE' && /^DATA(?:\s|$)/.test(command))
}

export function classifyCertificateResendResponse(status: number, body: unknown): CertificateNoticeEmailStatus {
  const data = body && typeof body === 'object' ? body as { id?: unknown; name?: unknown; message?: unknown; statusCode?: unknown } : {}
  const accepted = typeof data.id === 'string' && data.id.trim().length > 0
  if (status >= 200 && status < 300) return accepted ? 'SENT' : 'UNKNOWN'
  // Only a structured rejection from the provider, without acceptance ID,
  // is retryable. 408, 409, 5xx, malformed replies and transport errors are
  // deliberately not treated as evidence that no email was submitted.
  if (!accepted && [400, 401, 402, 403, 404, 405, 413, 415, 422, 429].includes(status) &&
      typeof data.message === 'string' &&
      (typeof data.name === 'string' || data.statusCode === status)) return 'RETRYABLE'
  return 'UNKNOWN'
}

async function sendClaimedExactEmail(input: SendEmailInput, auditPrefix: 'CERTIFICATE_EMAIL' | 'RESEARCH_OUTBOX_EMAIL' | 'COMPREHENSIVE_INVITE_EMAIL' | 'REVIEWER_REMINDER_EMAIL' | 'CAMPUS_GRADUATION_INVITE_EMAIL'): Promise<CertificateNoticeEmailStatus> {
  // The administrator has confirmed this exact recipient. Do not resolve
  // notificationEmail again or accept a list of recipients.
  const finish = async (status: CertificateNoticeEmailStatus, detail: string, skipped = false) => {
    await db.emailLog.create({ data: {
      to: input.to, subject: input.subject, event: input.event,
      status: status === 'SENT' ? 'SENT' : skipped ? 'SKIPPED' : 'FAILED',
      error: detail.replace(/^CERTIFICATE_EMAIL/, auditPrefix),
    } }).catch(() => { console.warn('Claimed notice email audit failed') })
    return status
  }
  if (hasAactTestRecipient(input.to) || !/^[^\s@,;<>:"()[\]\\]+@[^\s@,;<>:"()[\]\\]+\.[^\s@,;<>:"()[\]\\]+$/.test(input.to)) {
    return finish('RETRYABLE', 'CERTIFICATE_EMAIL_RECIPIENT_BLOCKED', true)
  }
  let smtpRejected = false
  const cfg = await getSmtpConfig()
  if (cfg.enabled) {
    try {
      const transport = nodemailer.createTransport({
        host: cfg.host, port: cfg.port, secure: cfg.secure,
        auth: { user: cfg.user, pass: cfg.pass },
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 25000,
      })
      const result = await transport.sendMail({
        from: '"' + cfg.fromName + '" <' + cfg.from + '>',
        to: input.to, subject: input.subject, html: input.html, text: input.text || plainText(input.html),
      })
      const matches = (value: unknown) => typeof value === 'string' && value.trim().toLowerCase() === input.to.toLowerCase()
      const accepted = Array.isArray(result.accepted) ? result.accepted : []
      const rejected = Array.isArray(result.rejected) ? result.rejected : []
      if (accepted.some(matches)) return finish('SENT', 'CERTIFICATE_EMAIL_SMTP_ACCEPTED')
      smtpRejected = accepted.length === 0 && rejected.some(matches)
      if (!smtpRejected) return finish('UNKNOWN', 'CERTIFICATE_EMAIL_SMTP_UNCONFIRMED')
    } catch (error) {
      smtpRejected = isDefinitiveSmtpRejection(error)
      if (!smtpRejected) return finish('UNKNOWN', 'CERTIFICATE_EMAIL_SMTP_UNCONFIRMED')
    }
  }
  // Fallback is safe only if SMTP was not attempted or definitely rejected
  // this single-recipient message. Never send a second copy on timeout.
  try {
    const { apiKey, from } = await getResendConfig()
    if (!apiKey || !from) return finish('RETRYABLE',
      smtpRejected ? 'CERTIFICATE_EMAIL_SMTP_REJECTED_NO_FALLBACK' : 'CERTIFICATE_EMAIL_NOT_CONFIGURED', !smtpRejected)
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [input.to], subject: input.subject, html: input.html, text: input.text || plainText(input.html) }),
      signal: AbortSignal.timeout(25000),
    })
    const data = await res.json().catch(() => null)
    const status = classifyCertificateResendResponse(res.status, data)
    return finish(status, 'CERTIFICATE_EMAIL_RESEND_' + status + (smtpRejected ? '_AFTER_SMTP_REJECTION' : ''))
  } catch {
    return finish('UNKNOWN', 'CERTIFICATE_EMAIL_RESEND_UNCONFIRMED')
  }
}

export async function sendCertificateNoticeEmail(input: SendEmailInput): Promise<CertificateNoticeEmailStatus> {
  return sendClaimedExactEmail(input, 'CERTIFICATE_EMAIL')
}

// The administrator confirms this address and the caller reserves the invitation first.
export async function sendCampusGraduationInviteEmail(input: SendEmailInput): Promise<CertificateNoticeEmailStatus> {
  return sendClaimedExactEmail(input, 'CAMPUS_GRADUATION_INVITE_EMAIL')
}

type DurableEmailInput = SendEmailInput & { deliveryPolicy: 'DURABLE_EXACT' | 'DURABLE_NOTIFICATION' }
type DetailedEmailSender = {
  (rawInput: DurableEmailInput): Promise<EmailDeliveryStatus | 'UNKNOWN'>
  (rawInput: SendEmailInput): Promise<EmailDeliveryStatus>
}
// One implementation, two type-only call signatures. The ordinary branch
// never returns UNKNOWN; only the explicit durable policy may do so.
async function sendEmailDetailedImpl(rawInput: SendEmailInput & { deliveryPolicy?: DurableEmailInput['deliveryPolicy'] }): Promise<EmailDeliveryStatus | 'UNKNOWN'> {
  // The durable research ledger has already selected and revalidated the
  // actual notification mailbox. Do not reroute it a second time, or fall
  // back/retry when SMTP acceptance is uncertain.
  if (rawInput.deliveryPolicy === 'DURABLE_EXACT') {
    if (hasAactTestRecipient(rawInput.to)) return 'SKIPPED'
    const status = await sendClaimedExactEmail(rawInput, 'RESEARCH_OUTBOX_EMAIL')
    return status === 'RETRYABLE' ? 'FAILED' : status
  }
  if (hasAactTestRecipient(rawInput.to)) {
    await db.emailLog.create({ data: { to: rawInput.to, subject: rawInput.subject, event: rawInput.event, status: 'SKIPPED', error: 'AACT_TEST_RECIPIENT_BLOCKED' } }).catch((error) => { console.warn('Failed to log blocked test email.', error) })
    return 'SKIPPED'
  }

  // Notification-email reroute: when the recipient is an account's login
  // email and that account has a confirmed notificationEmail, deliver there
  // instead (students whose login mailbox is full keep receiving platform
  // mail). Identity/security mail opts out via identityMail.
  let input = rawInput
  if (!rawInput.identityMail) {
    const owner = await db.user
      .findUnique({ where: { email: String(rawInput.to || '').toLowerCase().trim() }, select: { notificationEmail: true } as any })
      .catch(error => { if (rawInput.deliveryPolicy === 'DURABLE_NOTIFICATION') throw error; return null }) as { notificationEmail?: string | null } | null
    if (owner?.notificationEmail) input = { ...rawInput, to: owner.notificationEmail }
  }

  // Exam invitations preserve normal notification-mailbox routing, but use
  // the existing no-ambiguous-fallback transport once the recipient is resolved.
  if (rawInput.deliveryPolicy === 'DURABLE_NOTIFICATION') {
    const status = await sendClaimedExactEmail(input, 'COMPREHENSIVE_INVITE_EMAIL')
    return status === 'RETRYABLE' ? 'FAILED' : status
  }

  const cfg = await getSmtpConfig()
  if (cfg.enabled) {
    try {
      const transporter = nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        auth: { user: cfg.user, pass: cfg.pass },
        connectionTimeout: 10000,
      })
      await transporter.sendMail({
        from: `"${cfg.fromName}" <${cfg.from}>`,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text || plainText(input.html),
      })
      await db.emailLog.create({ data: { to: input.to, subject: input.subject, event: input.event, status: 'SENT' } }).catch((error) => { console.warn('Failed to log SMTP email success.', error) })
      return 'SENT'
    } catch (e: any) {
      try {
        const sentByResend = await sendWithResend(input)
        if (sentByResend) {
          await db.emailLog.create({ data: { to: input.to, subject: input.subject, event: input.event, status: 'SENT', error: 'SMTP failed; sent by RESEND' } }).catch((error) => { console.warn('Failed to log Resend fallback email success.', error) })
          return 'SENT'
        }
      } catch (error) {
        console.warn('Resend fallback email delivery failed after SMTP failure.', error)
      }
      await db.emailLog.create({ data: { to: input.to, subject: input.subject, event: input.event, status: 'FAILED', error: String(e?.message || e).slice(0, 400) } }).catch((error) => { console.warn('Failed to log email delivery failure.', error) })
      return 'FAILED'
    }
  }

  try {
    const sentByResend = await sendWithResend(input)
    if (sentByResend) {
      await db.emailLog.create({ data: { to: input.to, subject: input.subject, event: input.event, status: 'SENT', error: 'RESEND' } }).catch((error) => { console.warn('Failed to log Resend email success.', error) })
      return 'SENT'
    }
    await db.emailLog.create({ data: { to: input.to, subject: input.subject, event: input.event, status: 'SKIPPED', error: 'البريد غير مهيأ — أضف SMTP من لوحة الإدارة أو RESEND_API_KEY و MAIL_FROM في Vercel' } }).catch((error) => { console.warn('Failed to log skipped email.', error) })
    return 'SKIPPED'
  } catch (e: any) {
    await db.emailLog.create({ data: { to: input.to, subject: input.subject, event: input.event, status: 'FAILED', error: String(e?.message || e).slice(0, 400) } }).catch((error) => { console.warn('Failed to log email delivery failure.', error) })
    return 'FAILED'
  }
}

export const sendEmailDetailed = sendEmailDetailedImpl as DetailedEmailSender

export async function sendEmail(input: SendEmailInput): Promise<boolean> {
  return (await sendEmailDetailed(input)) === 'SENT'
}

export async function emailVerifyAccount(to: string, name: string, verifyUrl: string) {
  return sendEmail({
    to,
    identityMail: true,
    event: 'EMAIL_VERIFICATION',
    subject: 'تأكيد بريدك الإلكتروني في منصة الأكاديمية الأمريكية',
    html: emailTemplate('تأكيد البريد الإلكتروني ✉️', `<p>${greeting(name)}،</p><p>شكراً لإنشاء حسابك في منصة الأكاديمية الأمريكية. يرجى تأكيد ملكية بريدك الإلكتروني.</p>${infoRows([{ label: 'البريد', value: to }, { label: 'صلاحية الرابط', value: '24 ساعة من وقت الإرسال' }])}`, { label: 'تأكيد البريد الإلكتروني', url: verifyUrl }),
  })
}

export async function emailPasswordResetDetailed(to: string, name: string, resetUrl: string): Promise<EmailDeliveryStatus> {
  return sendEmailDetailed({
    to,
    identityMail: true,
    event: 'PASSWORD_RESET',
    subject: 'إعادة تعيين كلمة المرور في منصة الأكاديمية الأمريكية',
    html: emailTemplate('إعادة تعيين كلمة المرور 🔐', `<p>${greeting(name)}،</p><p>وصلنا طلب لإعادة تعيين كلمة مرور حسابك. الرابط صالح لمدة ساعة واحدة ويُستخدم مرة واحدة فقط.</p>${infoRows([{ label: 'البريد', value: to }, { label: 'صلاحية الرابط', value: 'ساعة واحدة من وقت الإرسال' }])}`, { label: 'إعادة تعيين كلمة المرور', url: resetUrl }),
  })
}

export async function emailPasswordReset(to: string, name: string, resetUrl: string) {
  return (await emailPasswordResetDetailed(to, name, resetUrl)) === 'SENT'
}

export async function emailLegacyGraduateWelcome(to: string, name: string, setupUrl: string): Promise<EmailDeliveryStatus> {
  return sendEmailDetailed({
    to,
    identityMail: true,
    event: 'LEGACY_GRADUATE_WELCOME',
    subject: 'تم ربط شهادتك بمنصة الأكاديمية الأمريكية',
    html: emailTemplate('تم إنشاء حسابك وربط شهادتك 🎓', `<p>${greeting(name)}،</p><p>تم إنشاء حسابك في منصة الأكاديمية الأمريكية وربط شهادتك بسجلك الأكاديمي.</p><p>اضغط على الزر التالي لاختيار كلمة المرور والدخول إلى حسابك. الرابط صالح لمدة 7 أيام ويُستخدم مرة واحدة فقط.</p>${infoRows([{ label: 'البريد', value: to }, { label: 'صلاحية الرابط', value: '7 أيام من وقت الإرسال' }])}`, { label: 'اختيار كلمة المرور', url: setupUrl }),
  })
}

export async function emailEmailChangeConfirm(to: string, name: string, confirmUrl: string, purpose: 'LOGIN' | 'NOTIFICATION') {
  const isLogin = purpose === 'LOGIN'
  return sendEmail({
    to,
    identityMail: true,
    event: 'EMAIL_CHANGE_CONFIRM',
    subject: isLogin ? 'تأكيد تغيير بريد الدخول في منصة الأكاديمية الأمريكية' : 'تأكيد بريد الإشعارات في منصة الأكاديمية الأمريكية',
    html: emailTemplate(
      isLogin ? 'تأكيد تغيير بريد الدخول ✉️' : 'تأكيد بريد الإشعارات ✉️',
      `<p>${greeting(name)}،</p><p>${isLogin ? 'وصلنا طلب لتغيير بريد الدخول إلى حسابك في منصة الأكاديمية الأمريكية إلى هذا البريد. اضغط الزر التالي لإتمام التغيير — سيصبح هذا البريد هو بريد دخولك الرسمي.' : 'وصلنا طلب لاعتماد هذا البريد عنواناً لتلقي إشعارات حسابك في منصة الأكاديمية الأمريكية. اضغط الزر التالي للتأكيد — ستصل إشعارات المنصة إلى هنا بدلاً من بريد الدخول.'}</p>${infoRows([{ label: 'البريد الجديد', value: to }, { label: 'صلاحية الرابط', value: '24 ساعة من وقت الإرسال' }])}<p>إن لم تطلب هذا التغيير، تجاهل هذه الرسالة ولن يتغير أي شيء في حسابك.</p>`,
      { label: isLogin ? 'تأكيد تغيير البريد' : 'تأكيد بريد الإشعارات', url: confirmUrl },
    ),
  })
}

export async function emailEmailChangeNotice(to: string, name: string, message: string) {
  return sendEmail({
    to,
    identityMail: true,
    event: 'EMAIL_CHANGE_NOTICE',
    subject: 'تنبيه: تم تحديث بريد حسابك في منصة الأكاديمية الأمريكية',
    html: emailTemplate('تحديث بريد الحساب 🔔', `<p>${greeting(name)}،</p><p>${escapeHtml(message)}</p><p>إن لم تكن أنت من أجرى هذا التغيير، تواصل مع إدارة الأكاديمية فوراً.</p>`, { label: 'الدخول إلى المنصة', url: appLink('/?view=dashboard') }),
  })
}

export async function emailWelcome(to: string, name: string) {
  await sendEmail({
    to,
    event: 'WELCOME',
    subject: 'أهلاً بك في الأكاديمية الأمريكية للاستشارات والتدريب',
    html: emailTemplate(`أهلاً بك ${escapeHtml(name)} 🎉`, '<p>تم إنشاء حسابك بنجاح في منصة الأكاديمية الأمريكية للاستشارات والتدريب.</p>', { label: 'الدخول إلى المنصة', url: appLink('/?view=dashboard') }),
  })
}

export async function emailAdminAlert(to: string, title: string, body: string, event = 'ADMIN_ALERT') {
  await sendEmail({ to, event, subject: title, html: emailTemplate(title, `<p>${escapeHtml(body)}</p>`, { label: 'فتح لوحة الإدارة', url: appLink('/?view=admin') }) })
}

export async function emailRepresentativeOnboardingInvitationDetailed(to: string, input: { name: string; country: string; territory?: string | null; contractNo?: string | null; onboardingUrl: string }): Promise<EmailDeliveryStatus> {
  return sendEmailDetailed({
    to,
    event: 'REPRESENTATIVE_ONBOARDING_INVITATION',
    subject: 'استكمال ملف ممثل الأكاديمية الرسمي',
    html: emailTemplate('استكمال ملف ممثل الأكاديمية 🌐', `<p>${greeting(input.name)}،</p><p>تم اعتماد طلب التمثيل/الوكالة، والخطوة التالية هي استكمال ملف ممثل الأكاديمية.</p>${infoRows([{ label: 'الدولة/النطاق', value: input.territory || input.country }, { label: 'رقم العقد', value: input.contractNo || 'حسب سجل الوكالة في المنصة' }])}`, { label: 'استكمال ملف الممثل', url: input.onboardingUrl }),
  })
}

export async function emailRepresentativeOnboardingInvitation(to: string, input: { name: string; country: string; territory?: string | null; contractNo?: string | null; onboardingUrl: string }): Promise<boolean> {
  return (await emailRepresentativeOnboardingInvitationDetailed(to, input)) === 'SENT'
}

export async function emailAdminRepresentativeProfileSubmitted(to: string, input: { name: string; country: string; region: string; email?: string | null }) {
  await sendEmail({
    to,
    event: 'ADMIN_REPRESENTATIVE_PROFILE_SUBMITTED',
    subject: `ملف ممثل جاهز للمراجعة — ${input.name}`,
    html: emailTemplate('ملف ممثل الأكاديمية جاهز للمراجعة 📌', `<p>قام ممثل وكالة/اعتماد بإرسال ملفه للمراجعة.</p>${infoRows([{ label: 'الاسم', value: input.name }, { label: 'الدولة', value: input.country }, { label: 'المنطقة', value: input.region }, { label: 'البريد', value: input.email || 'غير محدد' }])}`, { label: 'فتح لوحة الإدارة', url: appLink('/?view=admin') }),
  })
}

export async function emailRepresentativeProfileApproved(to: string, input: { name: string; profileUrl: string }) {
  await sendEmail({
    to,
    event: 'REPRESENTATIVE_PROFILE_APPROVED',
    subject: 'تم اعتماد ملف ممثل الأكاديمية ونشره',
    html: emailTemplate('تم نشر ملف ممثل الأكاديمية ✅', `<p>${greeting(input.name)}،</p><p>تمت مراجعة ملفك واعتماده للعرض العام.</p>`, { label: 'عرض الملف العام', url: input.profileUrl }),
  })
}

export async function emailAdminNewAdmissionRequest(to: string, input: { reference: string; fullName: string; applicantEmail: string; phone: string; country: string; program: string; requestType: string; status: string; documentsCount: number; invoiceNo?: string | null; amount?: number | null }) {
  const rows = [
    { label: 'كود الطلب', value: input.reference },
    { label: 'نوع الطلب', value: input.requestType },
    { label: 'الاسم', value: input.fullName },
    { label: 'البريد', value: input.applicantEmail },
    { label: 'الهاتف', value: input.phone },
    { label: 'الدولة', value: input.country },
    { label: 'البرنامج / الخدمة', value: input.program },
    { label: 'الحالة الحالية', value: input.status },
    { label: 'عدد المرفقات', value: String(input.documentsCount) },
  ]
  if (input.invoiceNo) rows.push({ label: 'فاتورة رسوم التقديم', value: input.invoiceNo + (input.amount != null ? ` — ${input.amount}$` : '') })
  await sendEmail({ to, event: 'ADMIN_NEW_ADMISSION_REQUEST', subject: `طلب تسجيل جديد — ${input.reference}`, html: emailTemplate('وصل طلب تسجيل جديد إلى المنصة 📥', `<p>تم تقديم طلب جديد ويحتاج متابعة الإدارة من لوحة التحكم.</p>${infoRows(rows)}`, { label: 'فتح لوحة الإدارة', url: appLink('/?view=admin') }) })
}

export async function emailServiceRequestSubmitted(to: string, name: string, reference: string, service: string) {
  await sendEmail({ to, event: 'SERVICE_REQUEST_SUBMITTED', subject: `استلمنا طلبك — كود التتبع ${reference}`, html: emailTemplate('تم استلام طلب الخدمة بنجاح ✅', `<p>${greeting(name)}،</p>${infoRows([{ label: 'كود تتبع الطلب', value: reference }, { label: 'الخدمة', value: service }])}`, { label: 'تتبع حالة الطلب', url: appLink('/?view=apply') }) })
}

// فاتورة طلب وكالة/اعتماد: رقم الفاتورة والمبلغ وزر دفع — تُرسل لحظة
// إنشاء الفاتورة حتى لا يعتمد المتقدم على إشعار المنصة وحده.
export async function emailAgentInvoice(to: string, input: { name: string; kind: 'AGENCY' | 'ACCREDITATION'; invoiceNo: string; amount: number; description: string }): Promise<boolean> {
  try {
    await sendEmail({ to, event: 'AGENT_INVOICE', subject: `فاتورة ${input.kind === 'AGENCY' ? 'تقديم طلب الوكالة' : 'تقديم طلب الاعتماد'} — ${input.invoiceNo}`, html: emailTemplate(`فاتورتك جاهزة للسداد 💳`, `<p>${greeting(input.name)}،</p>${infoRows([{ label: 'البند', value: input.description }, { label: 'رقم الفاتورة', value: input.invoiceNo }, { label: 'المبلغ', value: `${input.amount}$` }, { label: 'الخطوة التالية', value: 'سدد الفاتورة من فواتيرك ليُحوَّل طلبك للدراسة' }])}`, { label: 'فتح فواتيري وسداد الفاتورة', url: appLink('/?view=dashboard&tab=payments') }) })
    return true
  } catch {
    return false
  }
}

export async function emailAdmissionSubmitted(to: string, name: string, reference: string, program: string, fee: number) {
  await sendEmail({ to, event: 'ADMISSION_SUBMITTED', subject: `استلمنا طلب التحاقك — كود التتبع ${reference}`, html: emailTemplate('تم استلام طلب الالتحاق بنجاح ✅', `<p>${greeting(name)}،</p>${infoRows([{ label: 'كود تتبع الطلب', value: reference }, { label: 'البرنامج', value: program }, { label: 'الخطوة التالية', value: `سداد رسوم التقديم وحجز المقعد ${fee}$ (غير مستردة)` }])}`, { label: 'تتبع حالة الطلب', url: appLink('/?view=apply') }) })
}

export async function emailPaymentReceipt(to: string, name: string, invoiceNo: string, description: string, amount: number, receiptNo: string) {
  await sendEmail({
    to,
    event: 'PAYMENT_RECEIPT',
    subject: `إيصال سداد ${receiptNo} — ${amount}$`,
    html: emailTemplate('تم استلام دفعتك بنجاح 💳', `<p>${greeting(name)}،</p>${infoRows([{ label: 'رقم الإيصال', value: receiptNo }, { label: 'رقم الفاتورة', value: invoiceNo }, { label: 'البند', value: description }, { label: 'المبلغ المسدد', value: `${amount}$` }])}<p>يمكنك مراجعة فواتيرك وإيصالاتك من بوابة الطالب.</p>`, { label: 'بوابة الطالب', url: appLink('/?view=dashboard') }),
  })
}

export async function emailPaymentWaiverCode(to: string, input: { name: string; invoiceNo: string; description: string; code: string; waiverLabel: string; reason?: string | null; link?: string | null }): Promise<boolean> {
  return sendEmail({
    to,
    event: 'PAYMENT_WAIVER_CODE',
    subject: `كود إعفاء مالي من الأكاديمية — ${input.invoiceNo}`,
    html: emailTemplate(
      'كود إعفاء مالي من الأكاديمية 🎓',
      `<p>${greeting(input.name)}،</p><p>أصدرت الإدارة كود إعفاء مالي مرتبطاً بفاتورتك. أدخل الكود من بوابة الطالب ضمن بطاقة الفاتورة، ثم انتظر اعتماد الإدارة النهائي.</p>${infoRows([{ label: 'رقم الفاتورة', value: input.invoiceNo }, { label: 'البند', value: input.description }, { label: 'نوع الإعفاء', value: input.waiverLabel }, { label: 'كود الإعفاء', value: input.code }, { label: 'تنبيه', value: 'الكود مرتبط بحسابك وهذه الفاتورة فقط، ولا يعتبر دفعاً فعلياً.' }])}${input.reason ? `<p><strong>ملاحظة الإدارة:</strong> ${escapeHtml(input.reason)}</p>` : ''}`,
      { label: 'فتح الفاتورة في بوابة الطالب', url: appLink(input.link || '/?view=dashboard&tab=payments') }
    ),
  })
}

export async function emailServiceDeliverablePublished(to: string, name: string, reference: string, title: string, typeLabel: string) {
  await sendEmail({ to, event: 'SERVICE_DELIVERABLE_PUBLISHED', subject: `تم تجهيز مخرج جديد لطلبك — ${title}`, html: emailTemplate('تم تجهيز مخرج جديد لطلبك ✅', `<p>${greeting(name)}،</p>${infoRows([{ label: 'كود الطلب', value: reference }, { label: 'نوع المخرج', value: typeLabel }, { label: 'العنوان', value: title }])}`, { label: 'فتح حسابي', url: appLink('/?view=dashboard') }) })
}

export async function emailAdmissionDecision(to: string, name: string, reference: string, program: string, approved: boolean, note?: string) {
  await sendEmail({
    to,
    event: approved ? 'ADMISSION_APPROVED' : 'ADMISSION_REJECTED',
    subject: approved ? `مبروك — تم قبول طلبك (${reference})` : `بخصوص طلب التحاق (${reference})`,
    html: emailTemplate(approved ? 'تهانينا — تمت الموافقة على طلبك 🎓' : 'نتيجة دراسة طلب الالتحاق', approved ? `<p>${greeting(name)}،</p>${infoRows([{ label: 'البرنامج', value: program }, { label: 'كود التتبع', value: reference }])}${note ? `<p>${escapeHtml(note)}</p>` : ''}` : `<p>${greeting(name)}،</p><p>بعد دراسة ملفك لطلب (${escapeHtml(reference)}) — برنامج: ${escapeHtml(program)} — لم تتم الموافقة في هذه الجلسة.</p>${note ? `<p><strong>ملاحظات الإدارة:</strong> ${escapeHtml(note)}</p>` : ''}`, { label: 'فتح حسابي', url: appLink('/?view=dashboard') }),
  })
}

export function buildAdmissionDocumentsRequestedEmail(input: { fullName: string; reference: string; programTitle: string; note?: string | null; docLabels: string[] }) {
  const subject = `مطلوب استكمال/استبدال مرفقات طلبك — ${input.reference}`
  const trackingUrl = appLink('/?view=apply')
  const docs = input.docLabels.length ? input.docLabels : ['المرفقات المطلوبة']
  const docList = `<ul style="margin:10px 0 0;padding:0 20px;">${docs.map((label) => `<li>${escapeHtml(label)}</li>`).join('')}</ul>`
  const body = `<p>${greeting(input.fullName)}،</p><p>راجعت الإدارة طلبك، والمطلوب الآن استكمال أو استبدال المرفقات التالية حتى يمكن متابعة الطلب.</p>${infoRows([{ label: 'كود التتبع', value: input.reference }, { label: 'البرنامج / الخدمة', value: input.programTitle }, { label: 'ملاحظة الإدارة', value: input.note || 'يرجى رفع المرفقات المطلوبة من صفحة متابعة الطلب.' }])}<p><strong>المرفقات المطلوبة:</strong></p>${docList}<p>سجّل الدخول بنفس الإيميل أو افتح متابعة الطلب بكود التتبع وآخر 4 أرقام من هاتفك، ثم ارفع المرفقات واضغط إكمال.</p>`
  return {
    subject,
    html: emailTemplate('مطلوب استكمال/استبدال مرفقات طلبك', body, { label: 'متابعة الطلب ورفع المرفقات', url: trackingUrl }),
  }
}

export async function emailAdmissionDocumentsRequested(to: string, fullName: string, reference: string, programTitle: string, note: string | null | undefined, docLabels: string[]) {
  const message = buildAdmissionDocumentsRequestedEmail({ fullName, reference, programTitle, note, docLabels })
  await sendEmail({
    to,
    event: 'ADMISSION_DOCUMENTS_REQUESTED',
    subject: message.subject,
    html: message.html,
  })
}

export async function emailFinalRegistration(to: string, name: string, program: string) {
  await sendEmail({ to, event: 'FINAL_REGISTRATION', subject: `تسجيلك النهائي في «${program}» فعّال 🎉`, html: emailTemplate('تسجيلك النهائي مكتمل — أهلاً بك في برنامجك 🎉', `<p>${greeting(name)}،</p><p>أصبح تسجيلك النهائي في <strong>${escapeHtml(program)}</strong> فعالاً، ويمكنك الآن بدء الدراسة من بوابة الطالب.</p>`, { label: 'ابدأ الدراسة الآن', url: appLink('/?view=dashboard') }) })
}

export async function emailExamPublished(to: string, name: string, program: string, questionsCount: number, durationMin: number) {
  await sendEmail({ to, event: 'EXAM_PUBLISHED', subject: `امتحان الفصل متاح الآن — ${program}`, html: emailTemplate('امتحان الفصل الدراسي أصبح متاحاً 📝', `<p>${greeting(name)}،</p>${infoRows([{ label: 'البرنامج', value: program }, { label: 'عدد الأسئلة', value: String(questionsCount) }, { label: 'مدة الامتحان', value: `${durationMin} دقيقة` }])}`, { label: 'دخول الامتحان', url: appLink('/?view=dashboard') }) })
}

export async function emailAssignmentPublished(to: string, name: string, program: string, assignmentTitle: string, dueDays?: number | null, dueAt?: Date | string | null) {
  const deadlineLabel = dueAt
    ? `آخر موعد: ${new Date(dueAt).toLocaleDateString('ar-EG')}`
    : dueDays
      ? `${dueDays} يوم من تاريخ النشر`
      : 'حسب تعليمات الإدارة داخل المنصة'
  await sendEmail({ to, event: 'ASSIGNMENT_PUBLISHED', subject: `واجب جديد متاح — ${assignmentTitle}`, html: emailTemplate('تم نشر واجب جديد 📌', `<p>${greeting(name)}،</p>${infoRows([{ label: 'البرنامج', value: program }, { label: 'عنوان الواجب', value: assignmentTitle }, { label: 'المهلة', value: deadlineLabel }])}`, { label: 'فتح الواجبات', url: appLink('/?view=dashboard') }) })
}

export async function emailAssignmentGraded(to: string, name: string, assignmentTitle: string, status: string, score?: number | null, points?: number | null, feedback?: string | null) {
  const needsRevision = status === 'NEEDS_REVISION'
  await sendEmail({ to, event: needsRevision ? 'ASSIGNMENT_NEEDS_REVISION' : 'ASSIGNMENT_GRADED', subject: needsRevision ? `واجب يحتاج تعديلًا — ${assignmentTitle}` : `تم تصحيح واجبك — ${assignmentTitle}`, html: emailTemplate(needsRevision ? 'واجبك يحتاج تعديلًا' : 'تم تصحيح واجبك ✅', `<p>${greeting(name)}،</p>${infoRows([{ label: 'الواجب', value: assignmentTitle }, { label: 'الحالة', value: needsRevision ? 'يحتاج تعديلًا' : 'تم التصحيح' }, { label: 'الدرجة', value: score != null ? `${score}${points ? ` / ${points}` : ''}` : 'حسب تفاصيل المنصة' }])}${feedback ? `<p><strong>ملاحظات المصحح:</strong> ${escapeHtml(feedback)}</p>` : ''}`, { label: 'فتح بوابة الطالب', url: appLink('/?view=dashboard') }) })
}

export async function emailDefenseScheduled(to: string, name: string, thesisTitle: string, defenseDate: Date, committee: string[], tzNote: string) {
  const dateAr = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }).format(defenseDate)
  await sendEmail({ to, event: 'DEFENSE_SCHEDULED', subject: 'موعد مناقشة بحثك عبر الفيديو كونفرنس', html: emailTemplate('تم تحديد موعد مناقشة بحثك 🎥', `<p>${greeting(name)}،</p>${infoRows([{ label: 'عنوان البحث', value: thesisTitle }, { label: 'الموعد', value: `${dateAr} — ${tzNote}` }, { label: 'اللجنة', value: committee.join('، ') || 'ستُعلن' }])}`, { label: 'فتح قاعة المناقشة', url: appLink('/?view=dashboard') }) })
}

export async function emailThesisPlanDecision(to: string, name: string, thesisTitle: string, approved: boolean) {
  await sendEmail({ to, event: approved ? 'THESIS_PLAN_APPROVED' : 'THESIS_PLAN_NEEDS_REVISION', subject: approved ? 'تم اعتماد خطة بحث التخرج' : 'خطة بحث التخرج تحتاج تعديلًا', html: emailTemplate(approved ? 'تم اعتماد خطة البحث ✅' : 'خطة البحث تحتاج تعديلًا', `<p>${greeting(name)}،</p>${infoRows([{ label: 'عنوان البحث', value: thesisTitle }, { label: 'الحالة', value: approved ? 'خطة البحث معتمدة' : 'تحتاج تعديلًا' }])}`, { label: 'فتح بوابة الطالب', url: appLink('/?view=dashboard') }) })
}

export async function emailThesisFinalRevision(to: string, name: string, thesisTitle: string, reviewNote?: string | null) {
  await sendEmail({ to, event: 'THESIS_FINAL_NEEDS_REVISION', subject: 'البحث النهائي يحتاج تعديلًا', html: emailTemplate('البحث النهائي يحتاج تعديلًا', `<p>${greeting(name)}،</p><p>راجعت الإدارة/المشرف البحث النهائي، ويحتاج إلى تعديلات قبل جدولة المناقشة.</p>${infoRows([{ label: 'عنوان البحث', value: thesisTitle }])}${reviewNote ? `<p><strong>ملاحظة الإدارة/المشرف:</strong> ${escapeHtml(reviewNote)}</p>` : ''}`, { label: 'فتح بوابة الطالب', url: appLink('/?view=dashboard') }) })
}

export async function emailThesisResultApproved(to: string, name: string, thesisTitle: string, score: number, passed: boolean) {
  await sendEmail({ to, event: passed ? 'THESIS_RESULT_PASSED' : 'THESIS_RESULT_NOT_PASSED', subject: passed ? `تم اعتماد نتيجة مناقشة بحثك — ${score}%` : `نتيجة مناقشة بحثك — ${score}%`, html: emailTemplate(passed ? 'مبروك — تم اعتماد نتيجة المناقشة 🎓' : 'تم اعتماد نتيجة المناقشة', `<p>${greeting(name)}،</p>${infoRows([{ label: 'عنوان البحث', value: thesisTitle }, { label: 'الدرجة', value: `${score}%` }, { label: 'النتيجة', value: passed ? 'مجتاز' : 'غير مجتاز / يحتاج مراجعة' }])}`, { label: 'فتح بوابة الطالب', url: appLink('/?view=dashboard') }) })
}

export async function emailThesisTopicDecision(to: string, name: string, title: string, status: string, adminNote?: string) {
  const approved = status === 'APPROVED'
  const rejected = status === 'REJECTED'
  const needsRevision = status === 'NEEDS_REVISION'
  const label = approved ? 'تم اعتماد عنوان بحث التخرج' : needsRevision ? 'عنوان بحث التخرج يحتاج تعديلًا' : rejected ? 'تم رفض عنوان بحث التخرج' : 'تحديث على عنوان بحث التخرج'
  await sendEmail({ to, event: `THESIS_TOPIC_${status}`, subject: label, html: emailTemplate(label, `<p>${greeting(name)}،</p>${infoRows([{ label: 'عنوان البحث', value: title }, { label: 'الحالة', value: approved ? 'معتمد' : needsRevision ? 'يحتاج تعديل' : rejected ? 'مرفوض' : status }])}${adminNote ? `<p><strong>ملاحظة الإدارة:</strong> ${escapeHtml(adminNote)}</p>` : ''}`, { label: 'فتح بوابة الطالب', url: appLink('/?view=dashboard') }) })
}

export async function emailCertificateIssued(to: string, name: string, program: string, serial: string, invite?: { message: string; href: string }) {
  const ceremony = invite ? `<p><strong>${escapeHtml(invite.message)}</strong></p><p><a href="${escapeHtml(appLink(invite.href))}">دخول قاعة التخرّج واستلام الشهادة</a></p>` : ''
  await sendEmail({ to, event: 'CERTIFICATE_ISSUED', subject: `شهادتك جاهزة — ${serial} 🏆`, html: emailTemplate('تم إصدار شهادتك الرسمية 🏆', `<p>تهانينا <strong>${escapeHtml(name)}</strong>!</p><p>صدرت شهادتك الرسمية من الأكاديمية الأمريكية للاستشارات والتدريب:</p>${infoRows([{ label: 'البرنامج', value: program }, { label: 'رقم الشهادة', value: serial }])}<p>يمكنك تحميل الشهادة من حسابك والتحقق منها عبر صفحة التحقق الرسمية.</p>${ceremony}`, { label: 'التحقق من الشهادة', url: appLink('/?view=verify') }) })
}

// Digest email for admin-scope messages left unread for over an hour (one email per
// student per sweep run; the sweep marks emailSentAt only after a successful send).
export async function emailAdminMessagesDigest(to: string, name: string, messages: { content: string }[]) {
  const list = messages.map((m) => `<p style="margin:8px 0;padding:10px 12px;background:#f8fafc;border-radius:8px;">${escapeHtml(m.content)}</p>`).join('')
  return sendEmail({
    to,
    event: 'ADMIN_MESSAGES_DIGEST',
    subject: 'رسائل جديدة من الإدارة بانتظار قراءتها',
    html: emailTemplate('رسائل من الإدارة بانتظار قراءتها ✉️', `<p>${greeting(name)}،</p><p>أرسلت لك الإدارة الرسائل التالية ولم تُقرأ بعد:</p>${list}<p>يمكنك قراءتها والرد عليها من حسابك على المنصة.</p>`, { label: 'فتح رسائل الإدارة', url: appLink('/?view=dashboard&tab=messages') }),
  })
}

// ===== رسائل البريد الإلكتروني لبرنامج البحوث الأكاديمية وتحكيمها =====

export async function emailResearcherApplicationReceived(to: string, name: string, reference: string, programTitle: string) {
  return sendEmail({
    to,
    event: 'RESEARCHER_APPLICATION_RECEIVED',
    subject: `تم استلام طلب الباحث الأكاديمي وجارٍ دراسته — ${reference}`,
    html: emailTemplate(
      'تم إرسال طلب الباحث الأكاديمي إلى الإدارة',
      `<p>${greeting(name)}،</p><p>تم استلام طلبك للانضمام إلى <strong>${escapeHtml(programTitle)}</strong> مع المرفقات بنجاح، وأُحيل الطلب إلى الإدارة لدراسته ومراجعته.</p>${infoRows([{ label: 'المرجع', value: reference }, { label: 'البرنامج', value: programTitle }, { label: 'الحالة الحالية', value: 'قيد الدراسة من الإدارة' }])}<p>سنُشعرك عبر البريد الإلكتروني فور صدور قرار الإدارة بشأن الطلب.</p>`,
      { label: 'متابعة حالة الطلب', url: appLink('/apply?tab=track') },
    ),
  })
}

export async function emailResearcherApplicationApproved(to: string, name: string, reference: string, invoiceNo: string, amountDollars: number) {
  const feeLabel = amountDollars <= 0 ? 'معفى / 0$' : `${amountDollars.toFixed(2)}$`
  return sendEmail({
    to,
    event: 'RESEARCHER_APPLICATION_APPROVED',
    subject: `تمت الموافقة على طلب الباحث الأكاديمي — يرجى إتمام السداد (${reference})`,
    html: emailTemplate(
      'تمت الموافقة على طلب الباحث الأكاديمي ✅',
      `<p>${greeting(name)}،</p><p>يسعدنا إبلاغك بأن الإدارة وافقت على طلب اعتمادك كباحث أكاديمي. لإتمام تفعيل حسابك وصفحة الباحث الأكاديمي وإتاحة الشهادة والكارنيه، يرجى سداد رسوم الاعتماد السنوي عبر المنصة (أو إدخال كود منحة معتمدة إن وجد).</p>${infoRows([{ label: 'رقم الطلب', value: reference }, { label: 'رقم الفاتورة', value: invoiceNo }, { label: 'المبلغ المستحق', value: feeLabel }])}<p>بعد إتمام السداد ستُفتح لك مباشرة صفحة الباحث الأكاديمي في لوحة التحكم.</p>`,
      { label: 'الانتقال لسداد الفاتورة', url: appLink(`/?view=dashboard&tab=payments&invoice=${encodeURIComponent(invoiceNo)}`) },
    ),
  })
}

export async function emailResearcherAccreditationActivated(to: string, name: string, expiresAt: Date, serial?: string | null, slug?: string | null) {
  const expiryStr = expiresAt.toISOString().slice(0, 10)
  return sendEmail({
    to,
    event: 'RESEARCHER_ACCREDITATION_ACTIVATED',
    subject: 'تم تفعيل اعتمادك السنوي كباحث أكاديمي في الأكاديمية',
    html: emailTemplate(
      'أهلاً بك في بوابة الباحث الأكاديمي 🎓',
      `<p>${greeting(name)}،</p><p>تم تفعيل اعتمادك السنوي كباحث أكاديمي بنجاح! يمكنك الآن الدخول إلى صفحة الباحث الأكاديمي للاطلاع على شهادة الاعتماد والكارنيه الخاص بك ورفع البحوث العلمية للنشر أو التحكيم.</p>${infoRows([{ label: 'صلاحية الاعتماد حتى', value: expiryStr }, ...(serial ? [{ label: 'رقم الشهادة', value: serial }] : []), ...(slug ? [{ label: 'زاويتك البحثية العامة', value: appLink(`/researchers/${encodeURIComponent(slug)}`) }] : [])])}`,
      { label: 'فتح صفحة الباحث الأكاديمي', url: appLink('/?view=dashboard&tab=researcher') },
    ),
  })
}

export async function emailResearchReviewerInvited(input: {
  to: string
  reviewerName: string
  paperTitle: string
  abstractText: string
  specialization?: string | null
  reviewPath: string
  expiresAt: Date
}) {
  const reviewUrl = appLink(input.reviewPath)
  const preview = String(input.abstractText || '').trim().slice(0, 500)
  return sendEmail({
    to: input.to,
    event: 'RESEARCH_REVIEWER_INVITED',
    subject: `دعوة تحكيم بحث علمي — ${input.paperTitle.slice(0, 80)}`,
    html: emailTemplate(
      'دعوة رسمية لتحكيم بحث علمي',
      `<p>${greeting(input.reviewerName)}،</p><p>يسر الأكاديمية الأمريكية للاستشارات والتدريب دعوتكم لتحكيم البحث العلمي التالي ضمن لجنة التحكيم الأكاديمي:</p>${infoRows([{ label: 'عنوان البحث', value: input.paperTitle }, ...(input.specialization ? [{ label: 'التخصص', value: input.specialization }] : []), { label: 'آخر موعد للتحكيم', value: input.expiresAt.toISOString().slice(0, 10) }])}${preview ? `<div style="margin:14px 0;padding:12px 14px;background:#f8fafc;border-right:4px solid #c9a227;border-radius:8px;"><strong>ملخص البحث:</strong><br/>${escapeHtml(preview)}${input.abstractText.length > 500 ? '…' : ''}</div>` : ''}<p>يمكنكم الاطلاع على ملف البحث وتحميله وتسجيل قرار التحكيم والملاحظات مباشرة عبر الرابط الخاص التالي دون الحاجة إلى تسجيل دخول:</p>`,
      { label: 'فتح البحث وتسجيل نتيجة التحكيم', url: reviewUrl },
    ),
  })
}

export async function emailResearchSubmissionUpdate(input: {
  to: string
  name: string
  paperTitle: string
  statusLabel: string
  note?: string | null
  publicPath?: string | null
}) {
  const ctaUrl = input.publicPath ? appLink(input.publicPath) : appLink('/?view=dashboard&tab=researcher')
  const ctaLabel = input.publicPath ? 'عرض البحث المنشور' : 'فتح صفحة الباحث الأكاديمي'
  return sendEmail({
    to: input.to,
    event: 'RESEARCH_SUBMISSION_UPDATE',
    subject: `تحديث على بحثك العلمي: ${input.statusLabel}`,
    html: emailTemplate(
      `تحديث حالة البحث: ${input.statusLabel}`,
      `<p>${greeting(input.name)}،</p><p>تم تحديث حالة بحثك العلمي لدى الإدارة الأكاديمية:</p>${infoRows([{ label: 'عنوان البحث', value: input.paperTitle }, { label: 'الحالة الجديدة', value: input.statusLabel }, ...(input.note ? [{ label: 'ملاحظات الإدارة', value: input.note }] : [])])}`,
      { label: ctaLabel, url: ctaUrl },
    ),
  })
}

export async function emailResearcherRenewalReminder(to: string, name: string, expiresAt: Date, daysLeft: number) {
  const expiryStr = expiresAt.toISOString().slice(0, 10)
  return sendEmail({
    to,
    event: 'RESEARCHER_RENEWAL_REMINDER',
    subject: `تذكير بتجديد اعتماد الباحث الأكاديمي — يتبقى ${daysLeft} يوماً`,
    html: emailTemplate(
      'تذكير بتجديد اعتمادك السنوي كباحث أكاديمي',
      `<p>${greeting(name)}،</p><p>نود تذكيرك بأن صلاحية اعتمادك السنوي كباحث أكاديمي في الأكاديمية الأمريكية ستنتهي قريباً. يمكنك طلب التجديد السنوي مباشرة من صفحة الباحث الأكاديمي في لوحة التحكم للحفاظ على استمرار صلاحية رفع ونشر البحوث.</p>${infoRows([{ label: 'تاريخ انتهاء الاعتماد', value: expiryStr }, { label: 'الأيام المتبقية', value: `${daysLeft} يوماً` }])}`,
      { label: 'تجديد الاعتماد السنوي الآن', url: appLink('/?view=dashboard&tab=researcher') },
    ),
  })
}

export async function emailResearcherRenewed(to: string, name: string, nextExpiresAt: Date) {
  const expiryStr = nextExpiresAt.toISOString().slice(0, 10)
  return sendEmail({
    to,
    event: 'RESEARCHER_ACCREDITATION_RENEWED',
    subject: `تم تجديد اعتمادك السنوي كباحث أكاديمي حتى ${expiryStr}`,
    html: emailTemplate(
      'تم تجديد اعتماد الباحث الأكاديمي بنجاح ✅',
      `<p>${greeting(name)}،</p><p>تمت تسوية رسوم التجديد وتمديد اعتمادك السنوي كباحث أكاديمي بنجاح.</p>${infoRows([{ label: 'صلاحية الاعتماد الجديدة حتى', value: expiryStr }])}`,
      { label: 'فتح صفحة الباحث الأكاديمي', url: appLink('/?view=dashboard&tab=researcher') },
    ),
  })
}

export async function emailResearchReviewerReminder(input: {
  to: string
  reviewerName: string
  paperTitle: string
  expiresAt: Date
  daysLeft: number
}): Promise<CertificateNoticeEmailStatus> {
  return sendClaimedExactEmail({
    to: input.to,
    event: 'RESEARCH_REVIEWER_REMINDER',
    subject: `تذكير لطيف بموعد تحكيم البحث — ${input.paperTitle.slice(0, 80)}`,
    html: emailTemplate(
      'تذكير بموعد تسليم نتيجة التحكيم العلمي',
      `<p>${greeting(input.reviewerName)}،</p><p>نشكركم على تعاونكم العلمي مع الأكاديمية الأمريكية. نود تذكيركم بأن مهلة تحكيم البحث التالي تقترب من نهايتها خلال ${input.daysLeft} أيام:</p>${infoRows([{ label: 'عنوان البحث', value: input.paperTitle }, { label: 'آخر موعد للتحكيم', value: input.expiresAt.toISOString().slice(0, 10) }])}<p>يرجى استخدام رابط التحكيم الخاص المرسل لكم في رسالة الدعوة الأولى لتسليم تقييمكم وتوصيتكم العلمية.</p>`,
    ),
  }, 'REVIEWER_REMINDER_EMAIL')
}

export async function emailReviewerAppreciationUploaded(input: {
  to: string
  reviewerName: string
  paperTitle: string
}) {
  return sendEmail({
    to: input.to,
    event: 'RESEARCH_REVIEWER_APPRECIATION_CERT',
    subject: `شهادة شكر وتقدير لتحكيم البحث — ${input.paperTitle.slice(0, 70)}`,
    html: emailTemplate(
      'شكر وتقدير على مشاركتكم في التحكيم العلمي 🎓',
      `<p>${greeting(input.reviewerName)}،</p><p>تتقدم الأكاديمية الأمريكية للاستشارات والتدريب بخالص الشكر والتقدير لجهودكم العلمية في تحكيم البحث التالي. لقد تم رفع شهادة الشكر والتقدير الرسمية الخاصة بكم ويمكنكم تحميلها مباشرة عبر نفس رابط التحكيم الخاص بكم:</p>${infoRows([{ label: 'عنوان البحث', value: input.paperTitle }])}`,
    ),
  })
}


