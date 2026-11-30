// A metric identifies a route family. Identifiers and unknown routes have no telemetry value.
const routeFamilies = new Set([
  'about', 'accreditation', 'admin', 'agent', 'announcements', 'apply', 'ar', 'auth',
  'certificates', 'chat', 'comprehensive-exam', 'contact', 'contexts', 'dashboard',
  'data-deletion', 'defense', 'directory', 'exam', 'forgot-password', 'issuer', 'login',
  'meetings', 'pdf', 'privacy', 'programs', 'representatives', 'reset-password',
  'supervisor', 'terms', 'unit', 'verify', 'visitor', 'visitor-register',
])

export function metricPath(input: unknown): string {
  if (typeof input !== 'string') return '/other'
  try {
    const { pathname } = new URL(input, 'https://local.invalid')
    const family = pathname.split('/')[1]
    if (pathname === '/') return '/'
    return routeFamilies.has(family) ? '/' + family : '/other'
  } catch {
    return '/other'
  }
}
