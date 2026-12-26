export type CampusWaitingCohort = {
  plan: { revision: number; status: string; teachingMode: string; program: { active: boolean }; supervisor: { role: string; status: string } }
  cohort: { programId: string; planRevision: number; status: string; scheduledStartAt: Date | null; activatedAt: Date | null } | null
}

export function confirmedWaitingStart(waiting: CampusWaitingCohort | null, programId: string): Date | null {
  const plan = waiting?.plan
  const cohort = waiting?.cohort
  if (!cohort || cohort.programId !== programId || cohort.activatedAt || cohort.status !== 'SCHEDULE_APPROVED' ||
      !plan || plan.status !== 'APPROVED' || plan.teachingMode === 'SELF_STUDY' || plan.revision !== cohort.planRevision ||
      !plan.program.active || plan.supervisor.role !== 'SUPERVISOR' || plan.supervisor.status !== 'ACTIVE') return null
  return cohort.scheduledStartAt
}

