// Keep these grants local to research. Never add them to generic supervisor
// student/program scopes. Changing admission assignment invalidates a grant.
export const reviewerSelect = {
  researchReviewerId: true, researchReviewerAdmissionId: true, researchReviewerAssignedAt: true,
} as const
export const reviewAdmissionSelect = {
  userId: true, supervisorId: true, supervisionMode: true, supervisorAt: true,
} as const
type Admission = { userId?: string | null; supervisorId?: string | null; supervisionMode?: string | null; supervisorAt?: Date | null }
type Research = {
  userId: string; admissionId?: string | null; admission?: Admission | null
  researchReviewerId?: string | null; researchReviewerAdmissionId?: string | null; researchReviewerAssignedAt?: Date | null
  planDelegateId?: string | null; planDelegateAdmissionId?: string | null; planDelegateGrantedAt?: Date | null
}
type Actor = { id: string; role?: string | null }
function validAdmission(row: Research) {
  return Boolean(row.admission && row.admission.userId === row.userId)
}
export function isResearchReviewer(row: Research, actor: Actor) {
  const admission = row.admission
  return Boolean(actor.role === 'SUPERVISOR' && validAdmission(row) && admission?.supervisionMode === 'AI' && !admission.supervisorId &&
    row.admissionId && row.researchReviewerAdmissionId === row.admissionId && row.researchReviewerId === actor.id &&
    row.researchReviewerAssignedAt && (!admission.supervisorAt || row.researchReviewerAssignedAt >= admission.supervisorAt))
}
export function canReviewResearch(row: Research, actor: Actor) {
  return actor.role === 'ADMIN' || (actor.role === 'SUPERVISOR' && validAdmission(row) &&
    (row.admission?.supervisorId === actor.id || isResearchReviewer(row, actor)))
}
export function canDecideResearchPlan(row: Research, actor: Actor) {
  return actor.role === 'ADMIN' || Boolean(actor.role === 'SUPERVISOR' && validAdmission(row) && row.admissionId &&
    row.admission?.supervisorId === actor.id && row.planDelegateId === actor.id && row.planDelegateAdmissionId === row.admissionId &&
    row.planDelegateGrantedAt && (!row.admission.supervisorAt || row.planDelegateGrantedAt >= row.admission.supervisorAt))
}
