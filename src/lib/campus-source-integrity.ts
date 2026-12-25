import type { CampusSourceBlock, CampusSourceGuard } from './campus-source-guards'

export type CampusSnapshotFact = { type: string; source: string; value: string; outcome?: string }

export function campusFactsSignature(facts: readonly CampusSnapshotFact[]): string {
  return JSON.stringify(facts.filter(f => !f.outcome || f.outcome === 'answer').map(f => [f.type, f.source, f.value]))
}

export type CampusSourceVerifyOutcome = 'ok' | 'denied' | 'changed' | 'exam_locked' | 'unavailable'

/**
 * Wraps a module's same-source verifier into a CampusSourceGuard.
 * Used for schedules, decisions, research/thesis status, certificates, and
 * published library material so any mid-flight change before phrasing or
 * before delivery blocks the stale answer without touching sibling clauses.
 */
export function campusVerifierGuard(
  verify: () => Promise<CampusSourceVerifyOutcome>,
  messages: { denied: string; changed: string; unavailable: string; examLocked?: string },
): CampusSourceGuard {
  return async (): Promise<CampusSourceBlock | undefined> => {
    const state = await verify()
    if (state === 'ok') return undefined
    if (state === 'exam_locked') {
      return {
        outcome: 'denied',
        reason: messages.examLocked ?? 'مساعدة المكتبة مقفلة أثناء امتحانك الجاري؛ لا أبحث ولا أشرح حتى ينتهي الامتحان.',
      }
    }
    if (state === 'denied') return { outcome: 'denied', reason: messages.denied }
    if (state === 'changed') return { outcome: 'unavailable', reason: messages.changed }
    return { outcome: 'unavailable', reason: messages.unavailable }
  }
}
