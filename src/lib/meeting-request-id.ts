import { createHash } from 'node:crypto'
import {
  ADMIN_MESSAGE_ACTION,
  MEETING_REQUEST_ACTION,
  MEETING_REQUEST_KEY_RE,
  SUPERVISION_MESSAGE_ACTION,
  type ChannelMessageAction,
} from './campus-meeting'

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

/**
 * Derives a deterministic primary-key ID for any supervisor/admin/meeting channel
 * message from its official action, sender, admission, scope, (optional meeting
 * supervisor), and client-generated requestKey.
 */
export function channelMessageRequestId(params: {
  action: ChannelMessageAction
  senderId: string
  admissionId: string
  scope: 'SUPERVISION' | 'ADMIN'
  supervisorId?: string | null
  requestKey: string
}): string {
  if (params.action === MEETING_REQUEST_ACTION) {
    return meetingRequestMessageId({
      action: MEETING_REQUEST_ACTION,
      studentId: params.senderId,
      admissionId: params.admissionId,
      supervisorId: params.supervisorId || '',
      requestKey: params.requestKey,
    })
  }
  const prefix = params.action === ADMIN_MESSAGE_ACTION ? 'adm' : 'sup'
  const action = params.action === ADMIN_MESSAGE_ACTION ? ADMIN_MESSAGE_ACTION : SUPERVISION_MESSAGE_ACTION
  const digest = createHash('sha256')
    .update(JSON.stringify([action, params.senderId, params.admissionId, params.scope, params.requestKey]))
    .digest('hex')
    .slice(0, 40)
  return `${prefix}_${digest}`
}
