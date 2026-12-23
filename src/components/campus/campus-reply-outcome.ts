import { campusReplyParts, isCampusReplyOutcome, type CampusReplyOutcome, type CampusReplyPart } from '../../lib/campus-dialogue-contract'
export { campusReplyParts }
export type ReplyOutcome = CampusReplyOutcome
export type ReplyPart = CampusReplyPart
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
  const parts = campusReplyParts(turn.parts)
  if (parts.length) {
    if (parts.every(p => p.outcome === 'unavailable')) return disposition('unavailable', true)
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
  if (status >= 200 && status < 300 && (turn?.contextAmbiguous === true || campusReplyParts(turn?.parts).length))
    return {topics:[],ambiguous:true}
  const {outcome,useAsAntecedent} = campusTurnDisposition(status,turn)
  if (outcome === 'denied') return {topics:[],ambiguous:true}
  if (!useAsAntecedent) return state
  const prior = state.ambiguous ? [] : state.topics
  return {topics:[...prior.slice(-9),question.slice(0,500)],ambiguous:false}
}
