// Pure guards for meeting-session teardown. The server remains the
// authority; these helpers only decide when the browser must stop trusting
// media/entry state it already holds.

const CONFIRMED_ROOM_REJECTION_CODES = new Set([
  'UNAUTHORIZED',
  'INVITE_INVALID',
  'FORBIDDEN',
  'FORBIDDEN_PEER',
  'JOIN_WINDOW_CLOSED',
  'NOT_PLATFORM_ROOM',
  'BAD_PEER',
])

export type MeetingRoomRejectionLike = {
  status?: number | null
  code?: string | null
} | null | undefined

/**
 * A heartbeat/room-read rejection is confirmed only when the server returns
 * one of its explicit authorization/window codes. Network failures, 429/5xx,
 * and retryable peer conflicts are transient and must not kill local media.
 */
export function isConfirmedMeetingRoomRejection(error: MeetingRoomRejectionLike): boolean {
  return !!error?.code && CONFIRMED_ROOM_REJECTION_CODES.has(error.code)
}

export type MeetingEntryRevalidation = 'eligible' | 'ineligible' | 'unverified'

/**
 * Entry links, passcodes, and Zoom session state may survive only a fresh
 * eligible verification. Losing eligibility and failing to re-verify both
 * require clearing them; private FULL details likewise stay hidden until a
 * fresh server-authorized FULL response.
 */
export function shouldClearMeetingEntryState(outcome: MeetingEntryRevalidation): boolean {
  return outcome !== 'eligible'
}

/**
 * The first transition from signed-out to signed-in is the normal claim flow.
 * Replacing one account with another, or signing out after an account was
 * present, invalidates any room/entry state acquired by the old account.
 */
export function meetingIdentityChanged(
  previousUserId: string | null | undefined,
  currentUserId: string | null | undefined,
): boolean {
  return !!previousUserId && previousUserId !== currentUserId
}

export type MeetingViewerIdentityDecision = {
  identityChanged: boolean
  detailsAuthorized: boolean
  verifiedViewerId: string | null
}

/**
 * FULL details are bound to the viewer identity returned by the server in
 * the same response, not to a possibly stale local store. A different server
 * viewer (or a signed-out/non-FULL response after a verified viewer) means
 * every identity-bound room/entry state from the old viewer must be cleared
 * before the new state is shown. FULL without a server viewer id is never
 * authorized to render private details.
 */
export function decideMeetingViewerIdentity(
  previousViewerId: string | null | undefined,
  level: string | null | undefined,
  viewerUserId: string | null | undefined,
): MeetingViewerIdentityDecision {
  const currentViewerId = typeof viewerUserId === 'string' && viewerUserId.trim()
    ? viewerUserId
    : null
  return {
    identityChanged: !!previousViewerId && previousViewerId !== currentViewerId,
    detailsAuthorized: level === 'FULL' && !!currentViewerId,
    verifiedViewerId: currentViewerId,
  }
}

export type MeetingRequestSequence = {
  next: () => number
  current: () => number
  isCurrent: (request: number) => boolean
  invalidate: () => void
}

/** Monotonic guard so a late load/join response cannot revive stale state. */
export function createMeetingRequestSequence(): MeetingRequestSequence {
  let current = 0
  return {
    next: () => ++current,
    current: () => current,
    isCurrent: (request) => request === current,
    invalidate: () => { current += 1 },
  }
}
