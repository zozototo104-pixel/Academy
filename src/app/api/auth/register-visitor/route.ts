import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { createSession, destroySession, hashPassword } from '@/lib/auth'
import { checkDatabaseRateLimit, clientIpFromHeaders, rateLimitHeaders } from '@/lib/rate-limit'
import { normalizePhone, validatePhone } from '@/lib/admission-validation'
import { claimGuestEmailException } from '@/lib/admin-meetings'
import { createEmailVerificationToken, emailVerificationUrl } from '@/lib/email-verification'
import { emailVerifyAccount } from '@/lib/mailer'

class InvalidGuestInvite extends Error {}

// تسجيل حساب زائر (VISITOR) — لمدعوّي قاعة الاجتماعات من خارج المنصة.
// نفس حمايات التسجيل العادي (مصدر نفس الموقع، ترويسة النموذج،
// فخ العسل، حدود المحاولات). الإعفاء محصور بدعوة صالحة مربوطة بالحساب.
// الدور زائر حصرًا:
// لا يصبح طالبًا أبدًا، ولا يكتسب أي حق أكاديمي، ولا تُربط به أي
// سجلات طلابية بالبريد (الربط التلقائي مقصور على الطلاب الموثّقين).

function sameSiteRequest(req: NextRequest) {
  const host = req.headers.get('host') || ''
  const origin = req.headers.get('origin') || ''
  const referer = req.headers.get('referer') || ''
  const allowed = (value: string) => {
    if (!value) return true
    try {
      return new URL(value).host === host
    } catch {
      return false
    }
  }
  return allowed(origin) && allowed(referer)
}

function normalizeOptionalText(value: unknown, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export async function POST(req: NextRequest) {
  try {
    if (!sameSiteRequest(req)) {
      return NextResponse.json({ error: 'تعذر قبول طلب التسجيل من هذا المصدر.' }, { status: 403 })
    }
    if (req.headers.get('x-aact-register-form') !== 'web') {
      return NextResponse.json({ error: 'تعذر قبول طلب التسجيل من هذا النموذج.' }, { status: 403 })
    }

    const ip = clientIpFromHeaders(req.headers)
    const ipLimit = await checkDatabaseRateLimit(`auth:register-visitor:ip:${ip}`, 4, 15 * 60 * 1000)
    if (!ipLimit.ok) {
      return NextResponse.json(
        { error: 'محاولات إنشاء حسابات كثيرة من نفس المصدر. انتظر قليلاً ثم حاول مرة أخرى.' },
        { status: 429, headers: rateLimitHeaders(ipLimit) }
      )
    }

    const body = await req.json().catch(() => ({}))
    const { name, email, password, phone, inviteToken } = body
    const invited = inviteToken !== undefined
    const honeypot = normalizeOptionalText(body.website || body.company || body.homepage, 160)
    if (honeypot) {
      return NextResponse.json({ error: 'تعذر معالجة طلب التسجيل.' }, { status: 400 })
    }

    if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string' || !name.trim() || !email.trim() || !password) {
      return NextResponse.json({ error: 'الاسم والبريد الإلكتروني وكلمة المرور مطلوبة' }, { status: 400 })
    }
    if (password.length < 6) {
      return NextResponse.json({ error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل' }, { status: 400 })
    }
    if (password.length > 200) {
      return NextResponse.json({ error: 'كلمة المرور طويلة جداً' }, { status: 400 })
    }
    const phoneValue = typeof phone === 'string' && phone.trim() ? phone.trim() : null
    if (phoneValue) {
      const phoneError = validatePhone(phoneValue)
      if (phoneError) return NextResponse.json({ error: phoneError }, { status: 400 })
    }

    const emailNorm = email.trim().toLowerCase()
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!emailRe.test(emailNorm)) {
      return NextResponse.json({ error: 'صيغة البريد الإلكتروني غير صحيحة' }, { status: 400 })
    }

    const emailLimit = await checkDatabaseRateLimit(`auth:register-visitor:email:${emailNorm}`, 2, 60 * 60 * 1000)
    if (!emailLimit.ok) {
      return NextResponse.json(
        { error: 'تم إرسال طلبات كثيرة لهذا البريد. انتظر قليلاً ثم حاول مرة أخرى.' },
        { status: 429, headers: rateLimitHeaders(emailLimit) }
      )
    }

    const existing = await db.user.findUnique({ where: { email: emailNorm } })
    if (existing) {
      return NextResponse.json(
        { error: 'هذا البريد الإلكتروني مسجل مسبقاً — يمكنك تسجيل الدخول' },
        { status: 409 }
      )
    }

    const verification = invited ? null : createEmailVerificationToken()
    const data = {
      name: normalizeOptionalText(name, 120),
      email: emailNorm,
      password: await hashPassword(password),
      phone: phoneValue ? normalizePhone(phoneValue) || null : null,
      role: 'VISITOR' as const,
      ...(verification ? {
        emailVerificationTokenHash: verification.tokenHash,
        emailVerificationExpiresAt: verification.expiresAt,
        emailVerificationSentAt: new Date(),
      } : {}),
    }
    let user
    try {
      user = invited ? await db.$transaction(async tx => {
        const guest = await tx.user.create({ data })
        if (!await claimGuestEmailException(tx, inviteToken, guest)) throw new InvalidGuestInvite()
        return guest
      }) : await db.user.create({ data })
    } catch (e: any) {
      if (e instanceof InvalidGuestInvite) {
        return NextResponse.json({ error: 'الدعوة غير صالحة لهذا الحساب. افتح رابط الدعوة المخصص لك.', code: 'MEETING_INVITE_INVALID' }, { status: 403 })
      }
      if (e?.code === 'P2002') {
        return NextResponse.json({ error: 'الإيميل مسجل مسبقاً' }, { status: 409 })
      }
      throw e
    }

    await destroySession().catch(() => null)
    if (verification) {
      const verificationEmailSent = await Promise.resolve()
        .then(() => emailVerifyAccount(user.email, user.name, emailVerificationUrl(req, verification.token)))
        .catch(() => false)
      return NextResponse.json({
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
        requiresEmailVerification: true,
        verificationEmailSent,
        message: verificationEmailSent
          ? 'تم إنشاء حساب الزائر. أكّد بريدك الإلكتروني قبل تسجيل الدخول.'
          : 'تم إنشاء حساب الزائر، لكن تعذر إرسال رابط التأكيد. جرّب تسجيل الدخول لاحقاً لإعادة الإرسال.',
      })
    }
    // Create a session only after the transaction binds the valid invitation.
    await createSession(user.id)

    return NextResponse.json({
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      requiresEmailVerification: false,
      message: 'تم إنشاء حسابك ودخولك مباشرة — يمكنك الآن الدخول إلى الاجتماع.',
    })
  } catch (e) {
    console.error('Visitor register error:', e)
    return NextResponse.json({ error: 'حدث خطأ أثناء التسجيل، حاول مرة أخرى' }, { status: 500 })
  }
}
