// Planning policy only: approval of a plan is not authorization to start study.
export type TeachingMode = 'SELF_STUDY' | 'HUMAN_LED' | 'HYBRID'
export type ContentPolicy = 'PRELOADED' | 'PROGRESSIVE' | 'LECTURER_MATERIALS' | 'MIXED'
export type StartPolicy = 'IMMEDIATE' | 'DATE' | 'MINIMUM' | 'MANUAL'
export type PlanStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED'
export type PlanAction = 'settings' | 'outline' | 'submit' | 'approve' | 'return' | 'reject' | 'reopen'
export type PlanAdministrativeDecision = { action: 'return' | 'reject'; reason: string; previousRevision: number; nextRevision: number; decidedAt: string; actorName: string }
export type PlanActor = { id: string; role: string }
export type LearningPlanSettings = {
  teachingMode: TeachingMode
  contentPolicy: ContentPolicy
  startPolicy: StartPolicy
  minimumStudents: number | null
  maximumStudents: number | null
  plannedStartAt: Date | null
}
export type LearningPlan = LearningPlanSettings & {
  supervisorId: string
  status: PlanStatus
  outline: string
  assessmentPlan: string
}

export function canReadLearningPlan(actor: PlanActor, plan: Pick<LearningPlan, 'supervisorId'>): boolean {
  return actor.role === 'ADMIN' || (actor.role === 'SUPERVISOR' && actor.id === plan.supervisorId)
}

export function canActOnLearningPlan(actor: PlanActor, plan: LearningPlan, action: PlanAction): boolean {
  if (!canReadLearningPlan(actor, plan)) return false
  if (action === 'settings') return actor.role === 'ADMIN' && plan.status === 'DRAFT'
  if (action === 'outline') return plan.status === 'DRAFT'
  if (action === 'submit') return actor.role === 'SUPERVISOR' && plan.status === 'DRAFT'
  if (action === 'approve' || action === 'return' || action === 'reject') return actor.role === 'ADMIN' && plan.status === 'SUBMITTED'
  return action === 'reopen' && actor.role === 'ADMIN' && plan.status === 'APPROVED'
}

export function learningPlanSettingsErrors(s: LearningPlanSettings): string[] {
  const errors: string[] = []
  const validCount = (n: number | null) => n === null || (Number.isSafeInteger(n) && n >= 1 && n <= 10000)
  if (!validCount(s.minimumStudents) || !validCount(s.maximumStudents)) errors.push('invalidCapacity')
  if (s.minimumStudents !== null && s.maximumStudents !== null && s.minimumStudents > s.maximumStudents) errors.push('capacityOrder')
  if (s.startPolicy === 'MINIMUM' ? s.minimumStudents === null : s.minimumStudents !== null) errors.push('minimumStudents')
  const validDate = s.plannedStartAt !== null && Number.isFinite(s.plannedStartAt.getTime())
  if (s.startPolicy === 'DATE' ? !validDate : s.plannedStartAt !== null) errors.push('plannedStartAt')
  return errors
}

export function learningPlanReviewErrors(plan: LearningPlan, supervisorActive: boolean): string[] {
  const errors = learningPlanSettingsErrors(plan)
  if (!supervisorActive) errors.push('supervisor')
  if (!plan.outline.trim()) errors.push('outline')
  if (!plan.assessmentPlan.trim()) errors.push('assessmentPlan')
  return errors
}

const studentTeachingModeLabels: Record<TeachingMode, string> = {
  SELF_STUDY: 'التعليم الذاتي',
  HUMAN_LED: 'التعليم بمحاضر بشري',
  HYBRID: 'التعليم المدمج',
}

/** Student cards only show a program's teaching mode after the plan is approved. */
export function approvedTeachingMode(plan?: { status?: string | null; teachingMode?: string | null } | null): TeachingMode | null {
  if (plan?.status !== 'APPROVED') return null
  if (plan.teachingMode === 'SELF_STUDY' || plan.teachingMode === 'HUMAN_LED' || plan.teachingMode === 'HYBRID') {
    return plan.teachingMode
  }
  return null
}

export function approvedTeachingModeLabel(mode?: TeachingMode | string | null): string | null {
  if (mode === 'SELF_STUDY' || mode === 'HUMAN_LED' || mode === 'HYBRID') {
    return studentTeachingModeLabels[mode]
  }
  return null
}
