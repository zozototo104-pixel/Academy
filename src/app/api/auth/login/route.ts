import { NextRequest, NextResponse } from 'next/server'
import { collectTimings, withServerTiming, withTiming } from '@/lib/timing'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// قيمة وهمية ثابتة بصيغة hashPassword نفسها (salt:hash) تُستخدم لتشغيل تحقق scrypt
// كامل الكلفة عندما لا يوجد الحساب أصلاً، حتى لا يكشف زمن الاستجابة وجود البريد من عدمه.
const DUMMY_PASSWORD_HASH = '9f2c41aa07b34d5e8c1f6a0b3d5e7f90:b5d77581edeedb11c7217375229abdf853fe3ef262d3f8dd5c70a5443618f3ccef2d27c78d4ea3d88af3f124807ef36011de03c27164a85a6ca69e7c76f1761b'

export async function POST(req: NextRequest) {
  const { result, metrics } = await collectTimings(async () => {
    try {
      const { email, password, inviteToken } = await req.json()
      if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password || password.length > 200) {
        return NextResponse.json({ error: 'البريد الإلكتروني وكلمة المرور مطلوبان' }, { status: 400 })
      }

      const normalizedEmail = email.trim().toLowerCase()
      const [{ db }, { verifyPassword, createSession }, { checkDatabaseRateLimit, clientIpFromHeaders, rateLimitHeaders }, emailVerification, mailer] = await Promise.all([
        import('@/lib/db'),
        import('@/lib/auth'),
        import('@/lib/rate-limit'),
        import('@/lib/email-verification'),
        import('@/lib/mailer'),
      ])

      const ip = clientIpFromHeaders(req.headers)
      const ipLimit = await checkDatabaseRateLimit(`login:ip:${ip}`, 40, 15 * 60 * 1000)
      const accountIpLimit = await checkDatabaseRateLimit(`login:account:${normalizedEmail}:${ip}`, 8, 15 * 60 * 1000)
      const accountLimit = await checkDatabaseRateLimit(`login:account:${normalizedEmail}`, 50, 15 * 60 * 1000)
      if (!ipLimit.ok || !accountIpLimit.ok || !accountLimit.ok) {
        const limited = !accountIpLimit.ok ? accountIpLimit : !accountLimit.ok ? accountLimit : ipLimit
        return NextResponse.json(
          { error: 'محاولات تسجيل دخول كثيرة. انتظر قليلاً ثم حاول مرة أخرى.' },
          { status: 429, headers: rateLimitHeaders(limited) }
        )
      }

      const user = await withTiming('auth_login_findUnique', () => db.user.findUnique({ where: { email: normalizedEmail } }))
      // التحقق يجرى دائماً (حقيقي عند وجود الحساب، ووهمي بنفس الكلفة عند غيابه) لمنع تسريب الوجود بالتوقيت.
      const passwordOk = await withTiming('auth_login_verifyPassword', () => verifyPassword(password, user ? user.password : DUMMY_PASSWORD_HASH))
      if (!user || !passwordOk) {
        return NextResponse.json({ error: 'بيانات الدخول غير صحيحة' }, { status: 401 })
      }

      if ((user as any).status === 'DISABLED' || (user as any).status === 'ARCHIVED') {
        return NextResponse.json({ error: 'تم تعطيل هذا الحساب. يرجى التواصل مع الإدارة.' }, { status: 403 })
      }

      let verifiedByMeetingInvite = false
      if (user.role === 'VISITOR' && !user.emailVerifiedAt && inviteToken !== undefined) {
        const { claimGuestEmailException } = await import('@/lib/admin-meetings')
        verifiedByMeetingInvite = await claimGuestEmailException(db, inviteToken, user)
        if (!verifiedByMeetingInvite) {
          return NextResponse.json({ error: 'الدعوة غير صالحة لهذا الحساب. افتح رابط الدعوة المخصص لك.', code: 'MEETING_INVITE_INVALID' }, { status: 403 })
        }
      }

      if (emailVerification.shouldRequireEmailVerification(user) && !verifiedByMeetingInvite) {
        let sent = false
        if (emailVerification.shouldIssueNewVerification(user)) {
          const verification = await emailVerification.issueEmailVerificationToken(user.id)
          sent = await mailer.emailVerifyAccount(user.email, user.name, emailVerification.emailVerificationUrl(req, verification.token)).catch(() => false)
        }
        return NextResponse.json(
          {
            error: sent
              ? 'يجب تأكيد البريد الإلكتروني قبل الدخول. أرسلنا لك رابط تأكيد جديد.'
              : 'يجب تأكيد البريد الإلكتروني قبل الدخول. افحص بريدك أو حاول لاحقاً لإعادة الإرسال.',
            code: 'EMAIL_NOT_VERIFIED',
            verificationEmailSent: sent,
          },
          { status: 403 }
        )
      }

      await withTiming('auth_login_createSession', () => createSession(user.id))

      return NextResponse.json({
        trainerPortalDefault: await import('@/lib/trainer-portal-access')
          .then(({ trainerPortalIsDefault }) => trainerPortalIsDefault(user)).catch(() => false),
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
      })
    } catch (e: any) {
      console.error('Login error:', e)
      return NextResponse.json(
        {
          error: 'حدث خطأ أثناء تسجيل الدخول',
          code: 'LOGIN_ROUTE_ERROR',
          detail: process.env.NODE_ENV === 'production' ? undefined : e?.message || String(e),
        },
        { status: 500, headers: { 'Cache-Control': 'no-store' } }
      )
    }
  })
  return withServerTiming(result, metrics)
}
