// The existing draft table has one slot per owner, exam and kind. A versioned
// row id binds its contents to one programme and server attempt, with no
// migration and no inference from a legacy, client-supplied start time.
export type DraftKind = 'PROGRAM' | 'UNIT'
export type ExamDraftScope = {
  ownerId: string
  programId: string
  examId: string
  examType: DraftKind
  attemptId: string
  startedAtMs: string
}

export function examDraftId(kind: DraftKind, programId: string, attemptId: string) {
  return 'exam-v2:' + JSON.stringify([kind, programId, attemptId])
}

export function localDraftKey(scope: ExamDraftScope) {
  return 'aact-exam-draft:v2:' + JSON.stringify([
    scope.ownerId, scope.programId, scope.examType, scope.examId, scope.attemptId, scope.startedAtMs,
  ])
}

export function sameDraftScope(scope: ExamDraftScope, draft?: Partial<ExamDraftScope> | null) {
  return !!draft && scope.ownerId === draft.ownerId && scope.programId === draft.programId &&
    scope.examId === draft.examId && scope.examType === draft.examType &&
    scope.attemptId === draft.attemptId && scope.startedAtMs === draft.startedAtMs
}
