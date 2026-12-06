import { createHmac } from 'node:crypto'

// Same Meeting SDK participant signature and environment as student meetings.
// Never mint a host signature or expose the SDK secret.
export function defenseZoomUrl(raw: string | null | undefined): URL | null {
  try {
    const url = new URL(raw || '')
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !(url.hostname === 'zoom.us' || url.hostname.endsWith('.zoom.us'))) return null
    // A Zoom domain alone is not a meeting invitation: pricing, signup,
    // profile, webinar and host-start pages must never schedule a defense.
    // Require the numeric join path understood by the shared Meeting SDK.
    if (!/^\/j\/(\d{9,11})\/?$/.test(url.pathname)) return null
    return url
  } catch { return null }
}

// Recognize Zoom by its actual host as well as its configured provider.
// Legacy lectures labelled OTHER must not bypass the embedded-room policy.
export function lectureUsesZoom(provider: string | null | undefined, raw: string | null | undefined): boolean {
  if (provider === 'ZOOM') return true
  try {
    const host = new URL(raw || '').hostname.toLowerCase().replace(/\.$/, '')
    return host === 'zoom.us' || host.endsWith('.zoom.us')
  } catch { return false }
}

// The Web Meeting SDK requires the actual meeting passcode, not the
// encrypted pwd token attached to an invitation URL.
export function lectureZoomConfigurationProblem(raw: string | null | undefined, passcode: string | null | undefined, provider: string | null | undefined = 'ZOOM') {
  if (!lectureUsesZoom(provider, raw)) return null
  const url = defenseZoomUrl(raw)
  if (!url) return { code: 'ZOOM_LINK_INVALID', error: 'أدخل رابط انضمام Zoom صالحًا يحتوي على رقم الاجتماع.' }
  if (url.searchParams.has('pwd') && !passcode?.trim()) {
    return { code: 'ZOOM_PASSCODE_REQUIRED', error: 'أدخل رمز الاجتماع الأصلي في حقل رمز الدخول؛ رمز الدعوة المشفر داخل الرابط لا يكفي للقاعة المدمجة.' }
  }
  return null
}

export function zoomMeetingSdkConfigured(env = process.env) {
  return Boolean(env.ZOOM_MEETING_SDK_CLIENT_ID?.trim() && env.ZOOM_MEETING_SDK_CLIENT_SECRET?.trim())
}

export function defenseZoomSdk(url: URL, name: string | null, passcode: string | null,
  env = process.env, now = Math.floor(Date.now() / 1000)) {
  const match = url.pathname.match(/^\/j\/(\d{9,11})\/?$/)
  const sdkKey = env.ZOOM_MEETING_SDK_CLIENT_ID?.trim()
  const sdkSecret = env.ZOOM_MEETING_SDK_CLIENT_SECRET?.trim()
  if (!match || !sdkKey || !sdkSecret) return null
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({
    sdkKey, appKey: sdkKey, mn: match[1], role: 0, iat: now - 30,
    exp: now + 3600, tokenExp: now + 3600,
  })
  return { signature: unsigned + '.' + createHmac('sha256', sdkSecret).update(unsigned).digest('base64url'),
    sdkKey, meetingNumber: match[1], userName: String(name || 'مشارك الأكاديمية').slice(0, 100),
    password: passcode || '' }
}

export function parseDefenseZoomPasscode(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.length > 64 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('INVALID_ZOOM_PASSCODE')
  return value
}
