// Pure session-field rules for the campus role. Zero imports: no database, no
// activity stamping, no record reads. The portal doors and the delivery check
// share this one definition, so they cannot drift apart.
export type CampusEffectiveRole =
  | 'GUEST' | 'DISABLED' | 'VISITOR' | 'UNVERIFIED' | 'ADMIN' | 'SUPERVISOR' | 'STUDENT' | 'UNKNOWN'

export type CampusSessionFields = {
  id?: string | null
  role?: string | null
  status?: string | null
  email?: string | null
  emailVerifiedAt?: Date | string | null
} | null | undefined

/** The known campus roles. Anything else is UNKNOWN, never assumed. */
const KNOWN_ROLES = new Set(['GUEST', 'UNVERIFIED', 'VISITOR', 'STUDENT', 'ADMIN', 'SUPERVISOR', 'DISABLED'])

export function normalizedEmail(value?: string | null) {
  return String(value || '').trim().toLowerCase()
}

/** Moved verbatim from student-record-ownership: a verified student needs the
 * role, a verification date, and a non-empty e-mail after normalisation. */
export function isVerifiedStudentFields(user: CampusSessionFields) {
  return !!user && user.role === 'STUDENT' && !!user.emailVerifiedAt && !!normalizedEmail(user.email)
}

/** Moved verbatim from email-verification. */
export function shouldRequireEmailVerificationFields(user: { role?: string | null; emailVerifiedAt?: Date | string | null }) {
  const role = String(user.role || 'STUDENT')
  return (role === 'STUDENT' || role === 'VISITOR') && !user.emailVerifiedAt
}

/** One decision table for every consumer. UNKNOWN is a role outside the known
 * set: the doors keep treating it as UNVERIFIED, delivery suppresses the link. */
export function effectiveCampusRole(user: CampusSessionFields): CampusEffectiveRole {
  if (!user) return 'GUEST'
  if (user.status !== 'ACTIVE') return 'DISABLED'
  const role = String(user.role || '')
  if (!KNOWN_ROLES.has(role)) return 'UNKNOWN'
  if (role === 'VISITOR' && !shouldRequireEmailVerificationFields(user)) return 'VISITOR'
  if (role === 'ADMIN' || role === 'SUPERVISOR' || isVerifiedStudentFields(user)) return role as CampusEffectiveRole
  return 'UNVERIFIED'
}
