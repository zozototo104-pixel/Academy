// One explicit request budget for campus AI phrasing. The existing router
// may spend up to 10s preparing an auto ranking, 20s on one GENERAL
// provider attempt, then transition to the next provider in Haris's saved
// order. The old 13s campus cutoff could therefore declare failure while
// the panel-configured mechanism was still working normally.
export const CAMPUS_REPLY_COMPOSE_TIMEOUT_MS = 52_000
// Only the interactive Campus talk route gets the longer shared budget.
// Preserve the standalone study-record/compose default above.
export const CAMPUS_DIALOGUE_REQUEST_TIMEOUT_MS = 100_000
export const CAMPUS_REPLY_CLIENT_TIMEOUT_MS = 110_000
// Understanding (draft + no-read review + one repair, each a full router
// cycle) runs BEFORE any record read, so it must not spend the whole
// shared budget: reserve one GENERAL provider attempt (20s, the router's
// per-attempt cap) for reading the record and composing the reply.
// Without the reserve the live failure was provider_timeout before the
// record was ever read. Expiring the understanding budget fails closed
// (understanding_timeout, no record read) — never a local-plan fallback.
export const CAMPUS_COMPOSITION_RESERVE_MS = 20_000
export function campusUnderstandingDeadlineMs(deadlineMs: number): number {
  return deadlineMs - CAMPUS_COMPOSITION_RESERVE_MS
}
