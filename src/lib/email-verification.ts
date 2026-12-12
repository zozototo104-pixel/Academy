import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { NextRequest } from 'next/server'
import { db } from '@/lib/db'

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000
export const EMAIL_VERIFICATION_RESEND_MS = 10 * 60 * 1000

export function hashEmailVerificationToken(token: string) {
  return createHash('sha256').update(String(token || '')).digest('hex')
}

export function createEmailVerificationToken() {
  const token = randomBytes(32).toString('base64url')
  return {
    token,
    tokenHash: hashEmailVerificationToken(token),
    expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS),
  }
}

export function emailVerificationUrl(_req: NextRequest, token: string) {
  const configured = process.env.NEXT_PUBLIC_APP_URL
  if (!configured) throw new Error('NEXT_PUBLIC_APP_URL is required to build email verification URLs')
  const base = configured.replace(/\/+$/, '')
  const url = new URL('/api/auth/verify-email', base)
  url.searchParams.set('token', token)
  return url.toString()
}

export function shouldRequireEmailVerification(user: { role?: string | null; emailVerifiedAt?: Date | string | null }) {
  const role = String(user.role || 'STUDENT')
  // تأكيد البريد للطالب فقط. ضيف الاجتماع (VISITOR) حساب بلا أي
  // حقوق أكاديمية، وبأمر صاحب المنصة يدخل من رابط دعوته مباشرة
  // بلا تأكيد بريد — ويشمل ذلك حسابات الضيوف القائمة غير المؤكدة.
  return role === 'STUDENT' && !user.emailVerifiedAt
}

export function shouldIssueNewVerification(user: { emailVerificationSentAt?: Date | string | null; emailVerificationExpiresAt?: Date | string | null }) {
  const sentAt = user.emailVerificationSentAt ? new Date(user.emailVerificationSentAt).getTime() : 0
  const expiresAt = user.emailVerificationExpiresAt ? new Date(user.emailVerificationExpiresAt).getTime() : 0
  return !sentAt || !expiresAt || Date.now() - sentAt > EMAIL_VERIFICATION_RESEND_MS || expiresAt <= Date.now()
}

export async function issueEmailVerificationToken(userId: string) {
  const token = createEmailVerificationToken()
  await db.user.update({
    where: { id: userId },
    data: {
      emailVerificationTokenHash: token.tokenHash,
      emailVerificationExpiresAt: token.expiresAt,
      emailVerificationSentAt: new Date(),
    },
  })
  return token
}

export function safeTokenHashEquals(a: string, b: string) {
  const aa = Buffer.from(hashEmailVerificationToken(a), 'hex')
  const bb = Buffer.from(String(b || ''), 'hex')
  return aa.length === bb.length && timingSafeEqual(aa, bb)
}
