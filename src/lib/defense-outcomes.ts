import type { Prisma } from '@prisma/client'
import { aggregateMemberEvaluations, eligibleDefenseEvaluators, MEMBER_RUBRIC_VERSION } from '@/lib/defense-member-rubric'
import { ResearchError } from '@/lib/thesis-supervision'
export const pendingOutcomeLabels: Record<string,string> = {
  CONDITIONAL_PASS: 'اجتياز مشروط بإقرار التعديلات',
  REVISION_REQUIRED: 'تعديلات جوهرية ثم إعادة المناقشة',
  REDEFENSE_REQUIRED: 'إعادة المناقشة',
}
export const outcomeLabels: Record<string,string> = {
  ...pendingOutcomeLabels, PASSED: 'اجتاز المناقشة', NOT_PASSED: 'لم يجتز المناقشة',
  REDEFENSE_SCHEDULED: 'جُدولت محاولة جديدة',
}
export const outcomeSessionInclude = { members: true, attendanceEvents: true, memberEvaluations: true, evaluationApproval: true, outcomeDecisions: true } as const
export type OutcomeSession = Prisma.DefenseSessionGetPayload<{ include: typeof outcomeSessionInclude }>
export function approvedHumanOutcomeScore(session: OutcomeSession) {
  const approval = session.evaluationApproval
  const aggregate = aggregateMemberEvaluations(eligibleDefenseEvaluators(session),session.memberEvaluations,session.committeeRevision,session.lifecycleRevision)
  if (session.state !== 'COMPLETED' || !session.startedAt || !session.endedAt || session.endedAt < session.startedAt ||
      session.evaluationPolicy !== MEMBER_RUBRIC_VERSION || !approval || !aggregate ||
      approval.rubricVersion !== MEMBER_RUBRIC_VERSION || approval.committeeRevision !== session.committeeRevision ||
      approval.lifecycleRevision !== session.lifecycleRevision || approval.score !== aggregate.score ||
      JSON.stringify(approval.evaluationIds) !== JSON.stringify(aggregate.evaluationIds)) {
    throw new ResearchError('يلزم اعتماد تقييم اللجنة للجلسة المكتملة قبل اتخاذ القرار',409)
  }
  return approval
}
export function canResolveOutcome(kind: string, action: string, originalVersion: number, currentVersion: number) {
  if (action === 'CONFIRM_CONDITIONAL') return kind === 'CONDITIONAL_PASS' && currentVersion > originalVersion
  if (action === 'SCHEDULE_REDEFENSE') return kind === 'REVISION_REQUIRED' ? currentVersion > originalVersion :
    kind === 'REDEFENSE_REQUIRED' && currentVersion >= originalVersion
  return false
}
