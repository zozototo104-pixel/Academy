import type { Prisma } from '@prisma/client'

export const TRAINER_APPLICATION = { kind: 'ACCREDITATION', accreditationType: 'TRAINER' } as const
export const TRAINER_FEE_PURPOSES = ['ACCREDITATION_FEE', 'ACCREDITATION'] as const

type Owner = { id: string; email: string; role: string; emailVerifiedAt?: Date | string | null }

export function trainerApplicationWhere(user: Owner): Prisma.AgentApplicationWhereInput {
  const email = user.email.trim().toLowerCase()
  if (user.role !== 'STUDENT' || !user.emailVerifiedAt || !email) return { id: { in: [] } }
  return {
    ...TRAINER_APPLICATION,
    OR: [{ userId: user.id }, { userId: null, email: { equals: email, mode: 'insensitive' } }],
  }
}

export function trainerPaymentWhere(user: Owner, requestId?: string): Prisma.PaymentWhereInput {
  return {
    agentId: requestId || { not: null },
    OR: [{ userId: user.id }, { userId: null }],
    admissionId: null,
    enrollmentId: null,
    comprehensiveExamCandidateId: null,
    purpose: { in: [...TRAINER_FEE_PURPOSES] },
    agent: { is: trainerApplicationWhere(user) },
  }
}

export const excludeTrainerPayments: Prisma.PaymentWhereInput = {
  OR: [{ agentId: null }, { agent: { isNot: TRAINER_APPLICATION } }],
}

export function trainerPortalHref({ requestId, invoice, paid, waived }: { requestId?: string; invoice?: string; paid?: string; waived?: boolean } = {}) {
  const q = new URLSearchParams()
  if (requestId) q.set('request', requestId)
  if (invoice) q.set('invoice', invoice)
  if (paid) q.set('paid', paid)
  if (waived) q.set('waiver', '1')
  return q.size ? `/trainer?${q}` : '/trainer'
}

export function trainerDefaultLanding(hasTrainerRequest: boolean, hasStudyEnrollment: boolean, hasStudyApplication: boolean) {
  return hasTrainerRequest && !hasStudyEnrollment && !hasStudyApplication
}
