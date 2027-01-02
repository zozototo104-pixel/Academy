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

export type CampusExactSnapshotFact = CampusSnapshotFact & {
  ref?: string
  sensitivity?: string
  tool?: { name?: string }
}

/** Exact signature for one already-authorized read. Unlike
 * campusFactsSignature, this keeps `empty` (and every other outcome) so a
 * "no record" result is guarded exactly like an answer. */
export function campusExactFactsSignature(facts: readonly CampusExactSnapshotFact[]): string {
  return JSON.stringify(facts.map(f => [
    f.type,
    f.source,
    f.value,
    f.outcome ?? 'answer',
    f.tool?.name ?? null,
    f.ref ?? null,
    f.sensitivity ?? null,
  ]))
}

/**
 * Re-read the same authorized operation and compare its exact fact snapshot.
 * A missing snapshot/verifier is fail-closed (`unavailable`), never `ok`.
 * The caller owns binding the re-read to the original parameters and scope;
 * this helper deliberately accepts no new parameters of its own.
 */
export function campusExactRereadGuard(
  snapshot: readonly CampusExactSnapshotFact[] | undefined,
  reread: (() => Promise<readonly CampusExactSnapshotFact[]>) | undefined,
  messages: { denied: string; changed: string; unavailable: string },
): CampusSourceGuard {
  return async (): Promise<CampusSourceBlock | undefined> => {
    if (!snapshot?.length || !reread) {
      return { outcome: 'unavailable', reason: messages.unavailable }
    }
    let fresh: readonly CampusExactSnapshotFact[]
    try {
      fresh = await reread()
    } catch {
      return { outcome: 'unavailable', reason: messages.unavailable }
    }
    if (!Array.isArray(fresh) || !fresh.length) return { outcome: 'unavailable', reason: messages.unavailable }
    if (campusExactFactsSignature(fresh) === campusExactFactsSignature(snapshot)) return undefined
    if (fresh.some(f => f.outcome === 'denied')) {
      return { outcome: 'denied', reason: messages.denied }
    }
    if (fresh.some(f => f.outcome === 'unavailable')) return { outcome: 'unavailable', reason: messages.unavailable }
    return { outcome: 'unavailable', reason: messages.changed }
  }
}
