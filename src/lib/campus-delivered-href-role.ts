// The role half of delivery: a link offered while a reply was built may no
// longer match the role verified at delivery time. This is a suppression rule,
// never an authorization: it cannot create a link, cannot grant access, and
// never touches the facts beside the link. Programme and ownership scope stay
// with the readers, and the destination keeps its own reauthorization.
//
// Scope of this rule: the published application form and the student-only
// academic paths, plus an unknown or unverifiable role. It says nothing about
// any other link family, so it must not be described as protecting every link.
//
// Shared by the server's final delivery pass and the in-room display guard so
// the two cannot drift apart.
export type CampusFreshAccountState = 'guest' | 'active' | 'inactive'

/** Academic destinations that only an active student may be offered. */
export const CAMPUS_STUDENT_ONLY_PATH =
  /^\/(?:dashboard(?:\/program\/|$)|campus\/(?:work|lectures)\/|campus\/counter\/(?:payments|certs|cohorts|researcher|thesis)(?:\/|$)|exam\/|unit\/)/

/** Roles this rule knows. Anything else is an unverified role. */
const KNOWN_ROLES = new Set(['GUEST', 'UNVERIFIED', 'VISITOR', 'STUDENT', 'ADMIN', 'SUPERVISOR', 'DISABLED'])

/**
 * True when the delivered link is not dropped because of the freshly verified
 * role. An unparseable link, a missing role, or a role this rule does not know
 * is false for that link alone.
 */
export function roleAllowsDeliveredHref(
  href: string,
  freshRole: string | null | undefined,
  accountState: CampusFreshAccountState,
): boolean {
  if (!freshRole || !KNOWN_ROLES.has(freshRole)) return false
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return false
  let pathname: string
  let hasProgram = false
  try {
    const url = new URL(href, 'https://campus.invalid')
    if (url.origin !== 'https://campus.invalid') return false
    pathname = url.pathname
    // Presence, not truthiness: `?program=` is still the application form.
    hasProgram = url.searchParams.has('program')
  } catch {
    return false
  }
  // The published application form is not offered to staff roles, and never to
  // an inactive account; a guest and every other active role keep it.
  if (pathname === '/apply' && hasProgram) {
    if (accountState === 'inactive') return false
    return !['ADMIN', 'SUPERVISOR'].includes(freshRole)
  }
  // Academic destinations need an active student at delivery.
  if (CAMPUS_STUDENT_ONLY_PATH.test(pathname)) {
    return freshRole === 'STUDENT' && accountState === 'active'
  }
  // Anything else is unchanged by this rule: no drop because of the role.
  return true
}
