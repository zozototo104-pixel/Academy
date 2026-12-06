export const LEARNING_WAITING_REQUEST_SOURCE = 'LEARNING_WAITING_REQUEST'

export const learningWaitingRequestLockKey = (admissionId: string) => 'waiting-request:' + admissionId

export const learningWaitingRequestLabels = {
  DEFER: 'تأجيل',
  TRANSFER: 'انتقال إلى دفعة أخرى',
  CANCEL: 'إلغاء',
} as const

export type LearningWaitingRequestKind = keyof typeof learningWaitingRequestLabels
export type LearningWaitingRequestReceipt = {
  id: string
  kind: LearningWaitingRequestKind
  status: 'SUBMITTED' | 'HANDLED'
  createdAt: string
}

export type WaitingRequestAttempt = { payload: string; key: string }

// Only retry the same idempotency key for the same normalized request.
export function waitingRequestAttempt(
  previous: WaitingRequestAttempt | null,
  admissionId: string,
  kind: LearningWaitingRequestKind,
  reason: string,
  createKey: () => string,
): WaitingRequestAttempt {
  const payload = JSON.stringify([admissionId, kind, reason.trim()])
  return previous?.payload === payload ? previous : { payload, key: createKey() }
}
