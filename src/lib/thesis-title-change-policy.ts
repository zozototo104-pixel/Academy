export const postUploadTitleChangeStatuses = ['PLAN_APPROVED', 'SUBMITTED', 'FINAL_NEEDS_REVISION']

type Research = {
  id: string
  title: string
  status: string
  fileVersion: number
  fileStorageKey?: string | null
  defenseDate?: Date | string | null
  defenseStatus?: string | null
  defenseCompletedAt?: Date | string | null
  defenseMinutes?: string | null
  writtenScore?: number | null
  resultScore?: number | null
  aiScore?: number | null
  passed?: boolean | null
  recordingStorageKey?: string | null
  recordingData?: string | null
}

export function canChangeUploadedThesisTitle(thesis?: Research | null) {
  return Boolean(thesis && thesis.fileStorageKey && Number.isInteger(thesis.fileVersion) && thesis.fileVersion > 0 &&
    postUploadTitleChangeStatuses.includes(thesis.status) && !thesis.defenseDate && !thesis.defenseStatus &&
    !thesis.defenseCompletedAt && !thesis.defenseMinutes && !thesis.recordingStorageKey && !thesis.recordingData &&
    thesis.writtenScore == null && thesis.resultScore == null && thesis.aiScore == null && thesis.passed == null)
}

export function matchesUploadedTitleChange(thesis: Research, request: {
  changeFromThesisId?: string | null
  changeFromFileVersion?: number | null
  changeFromTitle?: string | null
}) {
  return canChangeUploadedThesisTitle(thesis) && request.changeFromThesisId === thesis.id &&
    request.changeFromFileVersion === thesis.fileVersion && request.changeFromTitle === thesis.title
}


const preUploadTitleChangeStatuses = ['PLAN_SUBMITTED', 'PLAN_APPROVED', 'PLAN_NEEDS_REVISION', 'NEEDS_REVISION']

// Null means no safe offer at this stage. Unversioned offers belong only to
// pre-upload selection; a post-upload offer must match all three coordinates.
export function thesisTitleOfferScope(thesis?: Research | null) {
  if (!thesis || (!thesis.fileStorageKey && preUploadTitleChangeStatuses.includes(thesis.status))) {
    return { changeFromThesisId: null, changeFromFileVersion: null, changeFromTitle: null }
  }
  if (canChangeUploadedThesisTitle(thesis)) {
    return { changeFromThesisId: thesis.id, changeFromFileVersion: thesis.fileVersion, changeFromTitle: thesis.title }
  }
  return null
}
