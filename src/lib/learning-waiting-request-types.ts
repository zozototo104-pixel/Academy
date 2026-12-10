export const LEARNING_WAITING_REQUEST_SOURCE = 'LEARNING_WAITING_REQUEST'

export const learningWaitingRequestLockKey = (admissionId: string) => 'waiting-request:' + admissionId

export const learningWaitingRequestLabels = {
  DEFER: 'تأجيل',
  TRANSFER: 'انتقال إلى دفعة أخرى',
  TRANSFER_PROGRAM: 'انتقال إلى برنامج آخر',
  CANCEL: 'إلغاء',
} as const

export type LearningWaitingRequestKind = keyof typeof learningWaitingRequestLabels
export type LearningWaitingRequestReceipt = {
  id: string
  kind: LearningWaitingRequestKind
  destinationProgramName?: string
  status: 'SUBMITTED' | 'HANDLED'
  createdAt: string
  review?: WaitingReview
}

export type WaitingRequestAttempt = { payload: string; key: string }

// Only retry the same idempotency key for the same normalized request.
export function waitingRequestAttempt(
  previous: WaitingRequestAttempt | null,
  admissionId: string,
  kind: LearningWaitingRequestKind,
  reason: string,
  createKey: () => string,
  destinationProgramName?: string,
): WaitingRequestAttempt {
  const payload = JSON.stringify(kind === 'TRANSFER_PROGRAM'
    ? [admissionId, kind, reason.trim(), destinationProgramName?.trim()]
    : [admissionId, kind, reason.trim()])
  return previous?.payload === payload ? previous : { payload, key: createKey() }
}

export const LEARNING_WAITING_REVIEW_ACTION = 'LEARNING_WAITING_REQUEST_REVIEWED'
export const LEARNING_WAITING_REVIEW_ENTITY = 'HumanHandoffRequest'
export const waitingReviewLabels = {
  ACCEPT_FOR_PROCESSING: 'موافقة مبدئية على متابعة الإجراء',
  REJECTED: 'رفض الطلب',
  RETURNED: 'إعادة الطلب لتقديم معلومات إضافية',
} as const

export type WaitingRequestSettlementObservation = 'PAID_RECORD_PRESENT' | 'NO_PAID_RECORD_OBSERVED'

export type WaitingReview = { outcome: keyof typeof waitingReviewLabels; reason: string }

export function parseWaitingReview(value: unknown): WaitingReview | null {
  if (!value || typeof value !== 'object' || !('outcome' in value) || !('reason' in value)) return null
  if (typeof value.outcome !== 'string' || !Object.hasOwn(waitingReviewLabels, value.outcome) || typeof value.reason !== 'string') return null
  const reason = value.reason.trim()
  if (!reason || reason.length > 500) return null
  return { outcome: value.outcome as WaitingReview['outcome'], reason }
}

export function waitingReviewFromAudit(details: string | null): WaitingReview | null {
  try { return details ? parseWaitingReview(JSON.parse(details)) : null } catch { return null }
}
