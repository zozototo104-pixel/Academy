export interface ProgramExamQuestionSummaryRow {
  type?: string | null
  points?: number | null
  status?: string | null
}

/**
 * Count non-rejected questions consistently across the initial program-exams
 * list, progress polling, and continuation checks. Rejected rows remain stored
 * for human review in the dialog, never toward the 80-question target.
 */
export function summarizeProgramExamQuestions(
  questions: ReadonlyArray<ProgramExamQuestionSummaryRow>,
) {
  const byType: Record<string, number> = {}
  let questionCount = 0
  let totalPoints = 0
  let pendingReview = 0
  let rejectedCount = 0
  for (const q of questions) {
    if (q.status === 'REJECTED') {
      rejectedCount++
      continue
    }
    questionCount++
    const type = q.type || 'UNKNOWN'
    byType[type] = (byType[type] || 0) + 1
    totalPoints += Number(q.points || 0)
    if (q.status === 'PENDING_REVIEW') pendingReview++
  }
  return {
    questionCount,
    byType,
    totalPoints,
    pendingReview,
    rejectedCount,
  }
}

export function programExamNeedsContinuation(status: string, nonRejectedCount: number, target = 80): boolean {
  return status === 'REVIEW' && nonRejectedCount < target
}
