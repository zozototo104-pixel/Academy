import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { db } from '@/lib/db'
import { createSession, hashPassword } from '@/lib/auth'

const STATE_COOKIE = 'aact_google_oauth_state'

function oauthSecret() {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || process.env.GOOGLE_CLIENT_SECRET
  if (secret) return secret
  if (process.env.NODE_ENV === 'production') throw new Error('OAUTH_SECRET_REQUIRED')
  return process.env.GOOGLE_CLIENT_ID || 'aact-google-oauth'
}

function signState(nonce: string, ts: number) {
  return createHmac('sha256', oauthSecret()).update(`${nonce}.${ts}`).digest('base64url')
}

function safeEqual(a: string, b: string) {
  try {
    const ab = Buffer.from(a)
    const bb = Buffer.from(b)
    return ab.length === bb.length && timingSafeEqual(ab, bb)
  } catch {
    return false
  }
}

function verifySignedState(state: string | null) {
  if (!state) return false
  const [nonce, tsRaw, sig] = state.split('.')
  const ts = Number(tsRaw)
  if (!nonce || !sig || !Number.isFinite(ts)) return false
  if (Math.abs(Date.now() - ts) > 10 * 60 * 1000) return false
  return safeEqual(sig, signState(nonce, ts))
}

function appBaseUrl() {
  const configured = process.env.NEXT_PUBLIC_APP_URL
  if (!configured) throw new Error('NEXT_PUBLIC_APP_URL is required for Google OAuth redirects')
  return configured.replace(/\/$/, '')
}

function authRedirect(_req: NextRequest, params: Record<string, string>) {
  const url = new URL('/?view=auth', appBaseUrl())
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return NextResponse.redirect(url)
}

function oauthLanding(_req: NextRequest, token: string, view: string) {
  const target = new URL(view === 'trainer' ? '/trainer' : '/', appBaseUrl())
  if (view !== 'trainer') target.searchParams.set('view', view)
  target.searchParams.set('oauth', 'google_ok')
  const targetJson = JSON.stringify(`${target.pathname}${target.search}`)
  const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>تسجيل الدخول عبر Google</title>
  <style>
    html,body{height:100%;margin:0;background:#0f2b46;color:#f5f0e1;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
    body{display:grid;place-items:center;text-align:center}
    .card{padding:28px;border-radius:28px;background:rgba(255,255,255,.08);box-shadow:0 24px 60px rgba(0,0,0,.22)}
    .spin{width:42px;height:42px;border:4px solid rgba(245,240,225,.22);border-top-color:#c9a227;border-radius:999px;margin:0 auto 14px;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
    p{margin:0;font-weight:900;line-height:1.8}
  </style>
</head>
<body>
  <div class="card"><div class="spin"></div><p>تم تسجيل الدخول عبر Google<br/>يتم فتح حسابك الآن…</p></div>
  <script>
    (function(){
      try { sessionStorage.setItem('aact_skip_startup', '1'); } catch(e) {}
      location.replace(${targetJson});
    })();
  </script>
</body>
</html>`
  const res = new NextResponse(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store, no-cache, must-revalidate',
    },
  })
  // تثبيت الجلسة من السيرفر أيضاً لأن Safari أحياناً يرجع للتطبيق قبل اكتمال الانتقال.
  res.cookies.set('aact_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  })
  return res
}

async function exchangeCode(code: string) {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('GOOGLE_NOT_CONFIGURED')

  const redirectUri = `${appBaseUrl()}/api/auth/google/callback`
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.access_token) throw new Error(data?.error_description || data?.error || 'TOKEN_EXCHANGE_FAILED')
  return String(data.access_token)
}

async function fetchGoogleProfile(accessToken: string) {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.email) throw new Error('GOOGLE_PROFILE_FAILED')
  return {
    email: String(data.email).toLowerCase().trim(),
    name: String(data.name || data.email).trim(),
    emailVerified: data.email_verified === true,
  }
}

export async function GET(_req: NextRequest) {
  if (!_req) throw new Error('NextRequest is required for Google OAuth callback')
  const req = _req
  const url = new URL(req.url)
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const error = url.searchParams.get('error')
  const store = await cookies()
  const expectedState = store.get(STATE_COOKIE)?.value
  store.delete(STATE_COOKIE)

  if (error) return authRedirect(req, { oauth_error: error })
  // Google state must match the HttpOnly cookie created in this browser.
  // A valid signature alone does not bind the callback to the original session.
  const validState = Boolean(code && state && expectedState && safeEqual(state, expectedState) && verifySignedState(state))
  if (!validState) {
    return authRedirect(req, { oauth_error: 'invalid_state' })
  }

  try {
    const accessToken = await exchangeCode(code as string)
    const profile = await fetchGoogleProfile(accessToken)
    if (!profile.emailVerified) return authRedirect(req, { oauth_error: 'email_not_verified' })

    const existing = await db.user.findUnique({ where: { email: profile.email } })
    if (existing && existing.status !== 'ACTIVE') {
      return authRedirect(req, { oauth_error: 'account_disabled' })
    }
    const verifiedAt = new Date()
    const user = existing
      ? !existing.emailVerifiedAt
        ? await db.$transaction(async (tx) => {
            await tx.session.deleteMany({ where: { userId: existing.id } })
            return tx.user.update({
              where: { id: existing.id },
              data: {
                name: profile.name || existing.name,
                password: hashPassword(`google:${randomBytes(32).toString('hex')}`),
                authProvider: 'GOOGLE',
                emailVerifiedAt: verifiedAt,
                emailVerificationTokenHash: null,
                emailVerificationExpiresAt: null,
                emailVerificationSentAt: null,
                passwordResetTokenHash: null,
                passwordResetExpiresAt: null,
                passwordResetUsedAt: null,
                pendingEmail: null,
                pendingEmailPurpose: null,
              },
            })
          })
        : await db.user.update({
            where: { id: existing.id },
            data: {
              name: existing.name || profile.name,
              authProvider: 'GOOGLE',
              emailVerifiedAt: existing.emailVerifiedAt,
              emailVerificationTokenHash: null,
              emailVerificationExpiresAt: null,
              emailVerificationSentAt: null,
            },
          })
      : await db.user.create({
          data: {
            email: profile.email,
            name: profile.name,
            password: hashPassword(`google:${randomBytes(32).toString('hex')}`),
            role: 'STUDENT',
            authProvider: 'GOOGLE',
            emailVerifiedAt: verifiedAt,
          },
        })

    const token = await createSession(user.id)
    const trainerDefault = await import('@/lib/trainer-portal-access')
      .then(({ trainerPortalIsDefault }) => trainerPortalIsDefault(user)).catch(() => false)
    return oauthLanding(req, token, trainerDefault ? 'trainer' : user.role === 'ADMIN' ? 'admin' : user.role === 'SUPERVISOR' ? 'supervisor' : 'dashboard')
  } catch (e) {
    console.error('Google OAuth callback failed:', e)
    return authRedirect(req, { oauth_error: 'google_login_failed' })
  }
}
