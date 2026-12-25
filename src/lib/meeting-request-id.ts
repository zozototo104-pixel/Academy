import { createHash } from 'node:crypto'
import { MEETING_REQUEST_ACTION, MEETING_REQUEST_KEY_RE } from './campus-meeting'

export function normalizeMeetingRequestKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!MEETING_REQUEST_KEY_RE.test(trimmed)) return null
  return trimmed
}

/**
 * Derives a deterministic primary-key ID for a student meeting request bound to
 * (action, studentId, admissionId, supervisorId, requestKey). Enforced atomically
 * by PostgreSQL's PRIMARY KEY constraint on SupervisorChannelMessage.id with zero
 * schema changes.
 */
export function meetingRequestMessageId(params: {
  action?: typeof MEETING_REQUEST_ACTION
  studentId: string
  admissionId: string
  supervisorId: string
  requestKey: string
}): string {
  const action = params.action ?? MEETING_REQUEST_ACTION
  const digest = createHash('sha256')
    .update(JSON.stringify([action, params.studentId, params.admissionId, params.supervisorId, params.requestKey]))
    .digest('hex')
    .slice(0, 40)
  return `mtg_${digest}`
}
