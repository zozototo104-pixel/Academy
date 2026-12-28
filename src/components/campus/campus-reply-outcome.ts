import { CAMPUS_REPLY_PARTS_LIMIT, campusReplyParts, isCampusReplyActionShape, isCampusInternalReplyAction, isCampusReplyOutcome, type CampusReplyOutcome, type CampusReplyPart } from '../../lib/campus-dialogue-contract'
import { isCampusReferenceOnly } from '../../lib/campus-request-plan'
export { campusReplyParts }
export type ReplyOutcome = CampusReplyOutcome
export type ReplyPart = CampusReplyPart
type PresentedPart = ReplyPart & { index?: unknown; actions?: unknown }
type PartAction = import('../../lib/campus-dialogue-contract').CampusReplyAction

/** The wire validator stays strict. For presentation only, a correctly shaped
 * but unsafe URL may be discarded without hiding the other readable clauses.
 * Unknown fields (including execution metadata), malformed action shapes and
 * invalid part structure still fail closed; no action is granted by this copy. */
export function campusPresentationParts(wire: unknown): CampusReplyPart[] {
  const strict = campusReplyParts(wire)
  if (strict.length) return strict
  if (!Array.isArray(wire) || !wire.length || wire.length > CAMPUS_REPLY_PARTS_LIMIT) return []
  const projected: unknown[] = []
  for (const part of wire) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return []
    if (part.actions === undefined) {
      projected.push(part)
      continue
    }
    if (!Array.isArray(part.actions) || part.actions.length > 8 || !part.actions.every(isCampusReplyActionShape)) return []
    projected.push({...part, actions: part.actions.filter(isCampusInternalReplyAction)})
  }
  // Revalidate the part structure and remaining actions with the same wire contract.
  return campusReplyParts(projected)
}

/** Indexed wire actions belong to the current server result only. Preserve
 * the text when positional metadata is unusable, but never guess ownership
 * or promote historical/legacy action metadata to a clickable service. */
export function campusPartPresentation(wire: unknown, current: boolean) {
  const parts: PresentedPart[] = campusPresentationParts(wire)
  let lastIndex = 0
  const indexed = parts.every(part => {
    const index = part.index
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index > 12 || index <= lastIndex) return false
    lastIndex = index
    return true
  })
  const offered = parts.flatMap(part => part.actions ?? [])
  return parts.map((part, position) => {
    const actions = new Map<string, PartAction>()
    // A reader can still supply an official link when only its phrasing
    // failed. The server never emits one for an unavailable source.
    const mayAct = part.outcome === 'answer' || part.outcome === 'confirmation_required' || part.outcome === 'unavailable'
    if (current && indexed && mayAct && Array.isArray(part.actions)) {
      for (const item of part.actions.slice(0, 8)) {
        if (!item || typeof item.href !== 'string' || typeof item.label !== 'string' ||
            !item.href || !item.label.trim() || item.href.length > 512 || item.label.length > 160) continue
        if (offered.some(other => other.href === item.href && other.programId !== item.programId)) continue
        if (!actions.has(item.href)) actions.set(item.href, {...item, label:item.label.trim()})
      }
    }
    return {index:indexed ? part.index as number : position + 1, outcome:part.outcome, answer:part.answer, actions:[...actions.values()]}
  })
}
/** Only genuine pre-index payloads may keep the old account-level actions.
 * Missing/invalid indices in a new action-bearing payload cannot opt back in. */
export function campusLegacyActionArea(wire: unknown): boolean {
  if (wire === undefined) return true
  const parts = campusReplyParts(wire)
  return parts.length > 0 && parts.every(part =>
    !Object.prototype.hasOwnProperty.call(part, 'index') &&
    !Object.prototype.hasOwnProperty.call(part, 'actions'))
}
type WireTurn = { source?: 'records' | 'ai'; outcome?: unknown; failureReason?: string; parts?: unknown; contextAmbiguous?: unknown }
type TurnDisposition = {
  outcome: ReplyOutcome
  retry: boolean
  keepDraft: boolean
  useAsAntecedent: boolean
}
/** This only presents a server outcome. It never grants access or executes an action. */
export function campusTurnDisposition(status: number, turn: WireTurn | undefined): TurnDisposition {
  const disposition = (outcome: ReplyOutcome, retry = false): TurnDisposition => ({
    outcome, retry, keepDraft: retry, useAsAntecedent: outcome === 'answer',
  })
  if (status === 401 || status === 403) return disposition('denied')
  if (status < 200 || status >= 300 || !turn) return disposition('unavailable', true)
  const strictParts = campusReplyParts(turn.parts)
  const parts = strictParts.length ? strictParts : campusPresentationParts(turn.parts)
  if (parts.length) {
    if (parts.every(p => p.outcome === 'unavailable')) return disposition('unavailable', true)
    const [single] = parts
    // Only an explicit, successful single indexed server reply may be
    // carried forward. It is a wording hint, never record authority.
    if (strictParts.length === 1 && turn.contextAmbiguous === false && turn.outcome === 'answer' &&
        !turn.failureReason && single.outcome === 'answer' && typeof single.index === 'number' &&
        single.index >= 1 && single.index <= CAMPUS_REPLY_PARTS_LIMIT) return disposition('answer')
    // A mixed or multi-part turn must not cause a global retry or replace
    // the most recent single resolved antecedent.
    const actionable = parts.find(p => p.outcome === 'confirmation_required')
    const available = parts.find(p => p.outcome === 'answer')
    const outcome = actionable?.outcome ?? available?.outcome ??
      parts.find(p => p.outcome !== 'unavailable')!.outcome
    return {...disposition(outcome), useAsAntecedent:false}
  }
  if (turn.parts !== undefined || turn.failureReason) return disposition('unavailable', true)
  if (isCampusReplyOutcome(turn.outcome)) {
    const outcome = turn.outcome
    return disposition(outcome, outcome === 'unavailable')
  }
  // Old source:'records' replies include several provider failures whose
  // internal failureReason is intentionally omitted by the server.
  if (turn.outcome !== undefined || turn.source === 'records') return disposition('unavailable', true)
  return disposition('answer')
}

export type FollowUpState = { topics: string[]; ambiguous: boolean }
export function campusFollowUpFields(state: FollowUpState) {
  return state.ambiguous ? { followUpContext: 'ambiguous' as const } : {
    previous: state.topics.at(-1),
    history: state.topics.length ? state.topics : undefined,
  }
}
export function nextCampusFollowUp(state: FollowUpState, status: number, turn: WireTurn | undefined, question: string): FollowUpState {
  const {outcome,useAsAntecedent} = campusTurnDisposition(status,turn)
  if (outcome === 'denied' || outcome === 'clarify' || (status >= 200 && status < 300 &&
      (turn?.contextAmbiguous === true || (turn?.parts !== undefined && !useAsAntecedent))))
    return {topics:[],ambiguous:true}
  // Repeated references keep the last explicit subject. Do not turn
  // "how much?" into its own antecedent or reuse any returned value.
  if (!useAsAntecedent || isCampusReferenceOnly(question)) return state
  const prior = state.ambiguous ? [] : state.topics
  return {topics:[...prior.slice(-9),question.slice(0,500)],ambiguous:false}
}
