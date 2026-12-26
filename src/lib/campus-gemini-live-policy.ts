// A browser may only display the option after the server has verified the
// account's campus-specific entitlement and configured paid Live provider.
// Missing / stale / unknown state stays closed. This is never an API auth gate.
export function campusGeminiLiveEnabled(serverVerified?: unknown): boolean {
  return serverVerified === true
}

export type CampusLiveActor = {
  id: string
  role: string
  status: string
  emailVerifiedAt?: Date | null
}

export type CampusLiveSubscription = {
  enabled: boolean
  manual: boolean
  suspended: boolean
  until: number | null | undefined
  receipt: string | undefined | null
}

export type CampusLiveEntitlement = { permission: 'admin' | 'subscriber'; until: number | null }

// Non-admins must have the existing paid, approved, current CAMPUS_VOICE
// subscription, not the unrelated academic supervisor free-minute wallet.
// Manual voice permission continues to work for the existing local speech path.
export function campusLiveEntitlement(
  user: CampusLiveActor | null | undefined,
  restriction: string | null,
  subscription: CampusLiveSubscription | null,
  now: number,
): CampusLiveEntitlement | null {
  if (!user?.id || user.status !== 'ACTIVE') return null
  if (user.role === 'ADMIN') return { permission: 'admin', until: null }
  if (restriction || !subscription?.enabled || subscription.manual || subscription.suspended || !subscription.receipt) return null
  const until = subscription.until
  if (typeof until !== 'number' || !Number.isFinite(until) || until <= now) return null
  return { permission: 'subscriber', until }
}

// Bound both token lifetime and the window in which it may be used, including
// the actual subscription expiry. Never issue a token extending the entitlement.
export function campusLiveExpiry(entitlement: CampusLiveEntitlement, minutes: number, now: number): { expiresAt: number; newSessionExpiresAt: number; sessionLimitMinutes: number } | null {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 30 || !Number.isFinite(now)) return null
  const expiresAt = Math.min(now + minutes * 60_000, entitlement.until ?? Number.POSITIVE_INFINITY)
  // A nearly expired entitlement cannot reliably start a new call. Reject it
  // instead of rounding up and extending its access.
  const sessionLimitMinutes = Math.floor((expiresAt - now) / 60_000)
  if (sessionLimitMinutes < 1) return null
  const boundedExpiry = now + sessionLimitMinutes * 60_000
  return { expiresAt: boundedExpiry, newSessionExpiresAt: Math.min(boundedExpiry, now + 60_000), sessionLimitMinutes }
}
