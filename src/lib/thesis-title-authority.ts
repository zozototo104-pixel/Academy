export type ThesisTitleAuthority = {
  supervisorId?: string | null
  supervisorAt?: Date | null
  titleApprovalSupervisorId?: string | null
  titleApprovalGrantedAt?: Date | null
}

// A grant belongs to the actual assignment, not the student account.
export function hasDelegatedTitleAuthority(admission: ThesisTitleAuthority, actorId: string) {
  return Boolean(actorId && admission.supervisorId === actorId &&
    admission.titleApprovalSupervisorId === actorId && admission.titleApprovalGrantedAt &&
    (!admission.supervisorAt || admission.titleApprovalGrantedAt >= admission.supervisorAt))
}
