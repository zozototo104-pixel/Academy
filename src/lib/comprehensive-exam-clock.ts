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
