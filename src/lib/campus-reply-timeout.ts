// One explicit request budget for campus AI phrasing. The existing router
// may spend up to 10s preparing an auto ranking, 20s on one GENERAL
// provider attempt, then transition to the next provider in Haris's saved
// order. The old 13s campus cutoff could therefore declare failure while
// the panel-configured mechanism was still working normally.
export const CAMPUS_REPLY_COMPOSE_TIMEOUT_MS = 52_000
export const CAMPUS_REPLY_CLIENT_TIMEOUT_MS = 57_000
