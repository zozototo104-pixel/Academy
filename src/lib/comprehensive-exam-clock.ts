export const COMPREHENSIVE_SUBMISSION_GRACE_MS = 15_000

// The exam's settings may change after a candidate starts (for example
// when an administrator unpublishes a later exam). Existing legacy array
// snapshots use the current values; new snapshots freeze both settings.
export function parseComprehensiveAttemptTerms(
  raw: string | null | undefined,
  fallback: { passScore: number; durationMin: number },
): { passScore: number; durationMin: number } {
  try {
    const saved = JSON.parse(raw || '')
    if (!saved || Array.isArray(saved) || !Array.isArray(saved.questions)) return fallback
    const passScore = saved.passScore
    const durationMin = saved.durationMin
    return {
      passScore: Number.isSafeInteger(passScore) && passScore >= 1 && passScore <= 100 ? passScore : fallback.passScore,
      durationMin: Number.isSafeInteger(durationMin) && durationMin >= 10 && durationMin <= 480 ? durationMin : fallback.durationMin,
    }
  } catch {
    return fallback
  }
}

type Timestamp = Date | string | number

function stamp(value: Timestamp) {
  return typeof value === 'number' ? value : value instanceof Date ? value.getTime() : Date.parse(value)
}

export function invitationDisplayStatus(status: string, expiresAt: Timestamp, serverTime: number) {
  if (status !== 'PENDING') return status
  const deadline = stamp(expiresAt)
  // The official invitation handler still makes the decision at open time.
  return Number.isFinite(deadline) && Number.isFinite(serverTime) && serverTime <= deadline ? status : 'EXPIRED'
}

export function monotonicExamDeadline(
  deadlineAt: string | undefined, serverNow: string | undefined, receivedAt: number, fallbackSeconds: number,
) {
  const end = deadlineAt == null ? NaN : stamp(deadlineAt)
  const sample = serverNow == null ? NaN : stamp(serverNow)
  const duration = Number.isFinite(end) && Number.isFinite(sample) ? end - sample : fallbackSeconds * 1000
  return receivedAt + Math.max(0, Number.isFinite(duration) ? duration : 0)
}

export function displayExamSeconds(deadline: number, elapsedClock: number) {
  const difference = deadline - elapsedClock
  return Number.isFinite(difference) ? Math.max(0, Math.ceil(difference / 1000)) : 0
}
export function examDeliveryUncertainty(sentAt: number, readAt: number, serverReceivedAt: string | undefined, serverNow: string | undefined) {
  const receive = serverReceivedAt == null ? NaN : Date.parse(serverReceivedAt)
  const send = serverNow == null ? NaN : Date.parse(serverNow)
  const processing = send - receive
  const roundTrip = readAt - sentAt
  if (![processing, roundTrip].every(Number.isFinite) || processing < 0 || roundTrip < 0) return null
  return Math.max(0, roundTrip - processing)
}

export function examTimeRange(monotonicDeadline: number, browserTime: number, uncertaintyMs: number) {
  const latest = displayExamSeconds(monotonicDeadline, browserTime)
  const earliest = displayExamSeconds(monotonicDeadline - uncertaintyMs, browserTime)
  return { earliest, latest }
}

type ConfirmedResult = {
  score: number
  passed: boolean
  qualified?: boolean
  certificateSerial?: string | null
  qualificationError?: string | null
}

export function isConfirmedComprehensiveResult(payload: unknown): payload is ConfirmedResult {
  if (typeof payload !== 'object' || payload === null) return false
  const result = payload as Partial<Record<keyof ConfirmedResult, unknown>>
  return typeof result.score === 'number' && Number.isFinite(result.score) &&
    result.score >= 0 && result.score <= 100 && typeof result.passed === 'boolean' &&
    (result.qualified === undefined || typeof result.qualified === 'boolean') &&
    (result.certificateSerial == null || typeof result.certificateSerial === 'string') &&
    (result.qualificationError == null || typeof result.qualificationError === 'string')
}
