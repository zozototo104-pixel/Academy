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

export type DraftAnswer = { questionId: string; selectedOption?: number; answerText?: string }
export type ScopedAnswers = ExamDraftScope & {
  answers: DraftAnswer[]
  current: number
  updatedAt?: string
  pending?: boolean
}

export function readScopedAnswers(scope: ExamDraftScope, draft: unknown): ScopedAnswers | null {
  const value = draft as ScopedAnswers | null
  if (!value || !sameDraftScope(scope, value) || !Array.isArray(value.answers) || !value.answers.length ||
      !Number.isInteger(value.current) || value.current < 0) return null
  return value.answers.every(a => a && typeof a.questionId === 'string' &&
    (a.selectedOption === undefined || Number.isInteger(a.selectedOption)) &&
    (a.answerText === undefined || typeof a.answerText === 'string')) ? value : null
}

// Ignore page position, timestamps and JSON field order when comparing edits.
export function differentAnswers(a: DraftAnswer[], b: DraftAnswer[]) {
  const byId = new Map(b.map(answer => [answer.questionId, answer]))
  return a.length !== b.length || a.some(answer => {
    const other = byId.get(answer.questionId)
    return !other || other.selectedOption !== answer.selectedOption ||
      (other.answerText ?? '') !== (answer.answerText ?? '')
  })
}
