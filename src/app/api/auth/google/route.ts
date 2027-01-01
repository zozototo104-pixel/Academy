import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createHmac, randomBytes } from 'crypto'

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

function createSignedState() {
  const nonce = randomBytes(24).toString('hex')
  const ts = Date.now()
  return `${nonce}.${ts}.${signState(nonce, ts)}`
}

function appBaseUrl() {
  const configured = process.env.NEXT_PUBLIC_APP_URL
  if (!configured) throw new Error('NEXT_PUBLIC_APP_URL is required for Google OAuth redirects')
  return configured.replace(/\/$/, '')
}

export async function GET(_req: NextRequest) {
  const clientId = process.env.GOOGLE_CLIENT_ID
  if (!clientId) {
    return NextResponse.redirect(new URL('/?view=auth&oauth_error=google_not_configured', appBaseUrl()))
  }

  const state = createSignedState()
  const baseUrl = appBaseUrl()
  const redirectUri = `${baseUrl}/api/auth/google/callback`
  const store = await cookies()
  store.set(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 10 * 60,
  })

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  authUrl.searchParams.set('client_id', clientId)
  authUrl.searchParams.set('redirect_uri', redirectUri)
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('scope', 'openid email profile')
  authUrl.searchParams.set('state', state)
  authUrl.searchParams.set('prompt', 'select_account')

  return NextResponse.redirect(authUrl)
}
