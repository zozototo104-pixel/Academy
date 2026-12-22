// Shared expiry semantics for
// comprehensive-exam attempts.
//
// An attempt is only ever *mutated* to EXPIRED once its frozen
// deadline + submission network grace + a safety margin have all
// passed. The margin bounds how long an on-time submission (received
// at or before deadline+grace) may still be in flight: expiring
// earlier could preempt it, because its grade CAS requires STARTED.
// Late submissions and reopens never mutate state at all (410 only);
// the only expiry writer is this sweep, called from the admin
// unpublish/archive transaction before counting active attempts.
import { parseComprehensiveAttemptTerms } from '@/lib/comprehensive-exam-phase2'

export const SUBMISSION_NETWORK_GRACE_MS = 15_000
// Both submit entry routes (attempt/route.ts and the Campus
// exam-invitations route) export maxDuration = 240, bounding a
// submit request's lifetime to 240s from invocation; the receipt
// stamp is taken inside that window. An on-time submission is
// received by deadline+grace, so it is finished or killed by
// deadline+grace+240s at the latest. The 300s safety margin below
// therefore cannot close an attempt whose submit request is still
// within its configured lifetime.
export const ATTEMPT_EXPIRY_SAFETY_MS = 5 * 60_000

export function comprehensiveAttemptExpiryMs(
  attempt: { startedAt: Date | string; questionSnapshot: string | null },
  fallback: { durationMin: number; passScore: number },
): number {
  const terms = parseComprehensiveAttemptTerms(attempt.questionSnapshot, fallback)
  return new Date(attempt.startedAt).getTime() + terms.durationMin * 60_000
    + SUBMISSION_NETWORK_GRACE_MS + ATTEMPT_EXPIRY_SAFETY_MS
}

export async function expireAbandonedComprehensiveAttempts(
  tx: any,
  examId: string,
  fallback: { durationMin: number; passScore: number },
  nowMs: number,
): Promise<number> {
  const started = await tx.comprehensiveExamAttempt.findMany({
    where: { examId, status: 'STARTED' },
    select: { id: true, startedAt: true, questionSnapshot: true },
  })
  let expired = 0
  for (const attempt of started) {
    if (nowMs > comprehensiveAttemptExpiryMs(attempt, fallback)) {
      // CAS: a submission that graded first (status GRADED) is never
      // touched; an already-EXPIRED attempt is never revived.
      const claim = await tx.comprehensiveExamAttempt.updateMany({
        where: { id: attempt.id, status: 'STARTED' },
        data: { status: 'EXPIRED' },
      })
      expired += claim.count
    }
  }
  return expired
}
