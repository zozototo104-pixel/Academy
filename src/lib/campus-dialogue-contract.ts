/** Shared wire contract: outcome is not the origin of the prose.
 * These values describe what the authorized service could establish.
 * The browser cannot grant a capability by returning them to the server.
 */
export const CAMPUS_REPLY_OUTCOMES = [
  'answer', 'clarify', 'denied', 'empty', 'unavailable', 'confirmation_required',
] as const
export type CampusReplyOutcome = typeof CAMPUS_REPLY_OUTCOMES[number]
export const CAMPUS_SAFE_FAILURE_REASONS = [
  'understanding_timeout', 'understanding_invalid', 'understanding_unavailable',
  'source_unavailable', 'composition_timeout', 'composition_rejected',
  'scope_changed', 'temporarily_unavailable',
] as const
export type CampusSafeFailureReason = typeof CAMPUS_SAFE_FAILURE_REASONS[number]
export type CampusReplyAction = {href:string;label:string;programId?:string}
export function isCampusPlanHref(href:string) {
  return /^\/dashboard\?tab=payments&plan=[a-zA-Z0-9_-]+$/.test(href)
}
export type CampusReplyPart = { outcome: CampusReplyOutcome; answer: string; index?:number; recordFallback?:true; reason?:CampusSafeFailureReason; actions?:CampusReplyAction[] }
// The maximum number of authorized reads in one plan is also the upper
// bound of independently reported parts, not a separate browser limit.
export const CAMPUS_REPLY_PARTS_LIMIT = 12

export function isCampusReplyOutcome(value: unknown): value is CampusReplyOutcome {
  return (CAMPUS_REPLY_OUTCOMES as readonly unknown[]).includes(value)
}
export function isCampusReplyActionShape(action: unknown): action is CampusReplyAction {
  if(!action||typeof action!=='object'||Array.isArray(action))return false
  const a=action as Record<string,unknown>
  return !Object.keys(a).some(k=>k!=='href'&&k!=='label'&&k!=='programId')&&typeof a.href==='string'&&typeof a.label==='string'&&
    (!('programId' in a)||isCampusPlanHref(a.href)&&typeof a.programId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(a.programId))&&
    !!a.label.trim()&&a.label.length<=160&&a.href.length<=512
}
export function isCampusInternalReplyAction(action: unknown): action is CampusReplyAction {
  if(!isCampusReplyActionShape(action)||!action.href.startsWith('/')||action.href.startsWith('//')||/[\\\u0000-\u001f\u007f\s]/u.test(action.href))return false
  try{return new URL(action.href,'https://campus.invalid').origin==='https://campus.invalid'}catch{return false}
}

export function campusReplyParts(parts: unknown): CampusReplyPart[] {
  if (!Array.isArray(parts) || parts.length < 1 || (parts.length===1&&!Number.isInteger(parts[0]?.index)) || parts.length > CAMPUS_REPLY_PARTS_LIMIT) return []
  return parts.every(p => p && typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).every(k=>['outcome','answer','index','recordFallback','reason','actions'].includes(k))&&
    (p.reason===undefined||(CAMPUS_SAFE_FAILURE_REASONS as readonly unknown[]).includes(p.reason))&&
    typeof p.answer === 'string' && !!p.answer.trim() && isCampusReplyOutcome(p.outcome)&&
    (p.recordFallback===undefined||p.recordFallback===true)&&
    (p.actions===undefined||Array.isArray(p.actions)&&p.actions.length<=8&&p.actions.every(isCampusInternalReplyAction))) ? parts as CampusReplyPart[] : []
}
