const routerSkipGroups = [
  ['RATE_LIMIT', ['RATE_LIMIT']],
  ['COOLDOWN', ['COOLDOWN_KEY', 'COOLDOWN_MODEL', 'AI_AUTO_MODELS_COOLING_DOWN', 'TEXT_AI_PREFLIGHT_PROVIDER_WAIT']],
  ['NO_BALANCE', ['NO_BALANCE']],
  ['NO_CANDIDATE', ['NO_MODELS', 'ALL_MODELS_SKIPPED', 'HEALTH_SKIP', 'MODEL_DEAD', 'PROVIDER_DOWN',
    'TEXT_AI_ROUTER_NOT_CONFIGURED', 'AI_ACADEMIC_PROVIDER_UNAVAILABLE']],
] as const

// These are bounded buckets for a synthetic CI failure, not a user-facing
// diagnosis. Never print the error message, model, prompt or account.
export function thesisCiFailureCode(error: unknown) {
  const candidate = error && typeof error === 'object' ? error as { code?: unknown; message?: unknown; status?: unknown } : {}
  const code = typeof candidate.code === 'string' ? candidate.code : ''
  const message = typeof candidate.message === 'string' ? candidate.message.slice(0, 4096) : ''
  if (message === 'THESIS_CHUNK_EXCEEDS_INPUT_LIMIT') return 'CHUNK_TOO_LONG'
  if (message === 'لم يرجع تحليل المقطع نصاً' || message === 'OPENAI_EMPTY_RESPONSE') return 'EMPTY_OUTPUT'
  if (code === 'TEXT_AI_RUN_TIMEOUT' || message === 'AI_DEADLINE_EXCEEDED') return 'DEADLINE'
  if (code === 'AI_SETTING_STORE_UNAVAILABLE' || message === 'AI_SETTING_STORE_UNAVAILABLE') return 'SETTINGS_UNAVAILABLE'
  for (const [bucket, labels] of routerSkipGroups) {
    if (labels.some(label => code === label || message === label || message.includes(' (' + label + ')'))) return bucket
  }
  switch (candidate.status) {
    case 401: case 403: return 'PROVIDER_AUTH'
    case 429: return 'RATE_LIMIT'
    case 402: return 'NO_BALANCE'
    case 504: return 'DEADLINE'
  }
  return 'UNKNOWN'
}

export function thesisCiDiagnosticEnabled(env: NodeJS.ProcessEnv) {
  if (env.CI !== 'true' || env.AACT_CI_THESIS_DIAGNOSTICS !== '1') return false
  try {
    const url = new URL(env.OPENAI_BASE_URL ?? '')
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port === '4318'
  } catch {
    return false
  }
}
