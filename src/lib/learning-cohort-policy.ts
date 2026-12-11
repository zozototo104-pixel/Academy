import { enrollmentArchiveMode } from './enrollment-status'
import type { PlanActor, StartPolicy } from './learning-plan-policy'

export type CohortStatus = 'COLLECTING' | 'RECOMMENDED' | 'SCHEDULE_APPROVED' | 'CANCELLED'
export type CohortAction = 'add' | 'remove' | 'transfer' | 'defer' | 'refund' | 'addWaiting' | 'removeWaiting' | 'recommend' | 'approve' | 'reopen' | 'cancel' | 'refresh'
export type CohortSettings = { startPolicy: StartPolicy; minimumStudents: number | null; maximumStudents: number | null; plannedStartAt: Date | null; planRevision: number }
type Registration = Parameters<typeof enrollmentArchiveMode>[0] & { programId: string; user: { status: string; role: string } }

export function eligibleCohortRegistration(registration: Registration, programId: string, now = new Date()) {
  return registration.programId === programId && registration.user.role === 'STUDENT' && registration.user.status === 'ACTIVE'
    // Cohort membership must not claim study readiness for an enrollment
    // that the existing study/lecture routes do not allow to read or join.
    && registration.status === 'ACTIVE' && !registration.certificateNo
    && enrollmentArchiveMode(registration, now) === null
}

export function canActOnCohort(actor: PlanActor, supervisorId: string, status: CohortStatus, action: CohortAction) {
  const admin = actor.role === 'ADMIN'
  if (!admin && !(actor.role === 'SUPERVISOR' && actor.id === supervisorId)) return false
  // A refund is a pre-launch financial settlement, not a cohort mutation:
  // an admin may request it regardless of whether removal or cancellation
  // happened first (the route's activatedAt guard still blocks started cohorts).
  if (action === 'refund') return admin
  if (status === 'CANCELLED') return false
  if (action === 'recommend') return !admin && status === 'COLLECTING'
  if (!admin) return false
  if (action === 'approve') return status === 'RECOMMENDED'
  if (action === 'reopen') return status === 'RECOMMENDED' || status === 'SCHEDULE_APPROVED'
  if (action === 'cancel') return true
  return status === 'COLLECTING'
}

export function cohortScheduleErrors(settings: CohortSettings, eligible: number, total: number, date: Date, plan: { revision: number; status: string; supervisorActive: boolean; programActive: boolean }, now = new Date()) {
  const errors: string[] = []
  if (plan.status !== 'APPROVED' || plan.revision !== settings.planRevision) errors.push('planRevision')
  if (!plan.supervisorActive || !plan.programActive) errors.push('inactive')
  if (eligible !== total) errors.push('ineligibleRegistration')
  if (eligible < Math.max(1, settings.minimumStudents ?? 1)) errors.push('minimumStudents')
  if (settings.maximumStudents !== null && total > settings.maximumStudents) errors.push('maximumStudents')
  if (!Number.isFinite(date.getTime()) || date <= now || (settings.startPolicy === 'DATE' && settings.plannedStartAt && date < settings.plannedStartAt)) errors.push('scheduledStartAt')
  return errors
}
