import type { ExamDraftScope } from './exam-draft-scope'

export interface UnitExamStartIdentity { examId: string; ownerId: string; programId: string }
export interface UnitExamStartDetail {
  exam: { id: string; programId: string; startedAt?: string | null; durationMin?: number; draftScope: ExamDraftScope | null }
  questions: unknown[]
}

export function isOwnedStartedUnit(detail: UnitExamStartDetail, identity: UnitExamStartIdentity): boolean {
  const exam = detail?.exam
  const scope = exam?.draftScope
  const started = exam?.startedAt ? new Date(exam.startedAt).getTime() : NaN
  return !!(scope && exam.id === identity.examId && exam.programId === identity.programId
    && scope.examType === 'UNIT' && scope.ownerId === identity.ownerId && scope.examId === identity.examId && scope.programId === identity.programId
    && scope.attemptId && Number.isFinite(started) && String(started) === scope.startedAtMs
    && Number.isFinite(exam.durationMin) && Number(exam.durationMin) > 0 && Array.isArray(detail.questions) && detail.questions.length)
}

// A user gesture authorizes one POST. A lost/ambiguous response can only be
// resolved by a read of the server-owned attempt, never by repeating POST.
export async function startUnitAttemptOnce<T extends UnitExamStartDetail>(options: {
  identity: UnitExamStartIdentity; isCurrent: () => boolean; post: () => Promise<T>; read: () => Promise<T>
}): Promise<T | null> {
  if (!options.isCurrent()) return null
  try {
    const started = await options.post()
    if (!options.isCurrent()) return null
    if (isOwnedStartedUnit(started, options.identity)) return started
    throw new Error('لم تصل بيانات محاولة صحيحة.')
  } catch (error) {
    if (!options.isCurrent()) return null
    const status = (error as { status?: number })?.status
    if (status && status < 500) throw error
    let recovered: T | undefined
    try { recovered = await options.read() } catch { /* keep original failure */ }
    if (!options.isCurrent()) return null
    if (recovered && isOwnedStartedUnit(recovered, options.identity)) return recovered
    throw error
  }
}
