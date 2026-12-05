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
