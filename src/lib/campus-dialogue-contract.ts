/** Shared wire contract: outcome is not the origin of the prose.
 * These values describe what the authorized service could establish.
 * The browser cannot grant a capability by returning them to the server.
 */
export const CAMPUS_REPLY_OUTCOMES = [
  'answer', 'clarify', 'denied', 'empty', 'unavailable', 'confirmation_required',
] as const
export type CampusReplyOutcome = typeof CAMPUS_REPLY_OUTCOMES[number]
export type CampusReplyPart = { outcome: CampusReplyOutcome; answer: string; index?:number; recordFallback?:true; actions?:{href:string;label:string}[] }
// The maximum number of authorized reads in one plan is also the upper
// bound of independently reported parts, not a separate browser limit.
export const CAMPUS_REPLY_PARTS_LIMIT = 12

export function isCampusReplyOutcome(value: unknown): value is CampusReplyOutcome {
  return (CAMPUS_REPLY_OUTCOMES as readonly unknown[]).includes(value)
}
export function campusReplyParts(parts: unknown): CampusReplyPart[] {
  if (!Array.isArray(parts) || parts.length < 1 || (parts.length===1&&!Number.isInteger(parts[0]?.index)) || parts.length > CAMPUS_REPLY_PARTS_LIMIT) return []
  const internalAction=(action:unknown):boolean=>{
    if(!action||typeof action!=='object'||Array.isArray(action))return false
    const a=action as Record<string,unknown>
    if(Object.keys(a).some(k=>k!=='href'&&k!=='label')||typeof a.href!=='string'||typeof a.label!=='string'||
      !a.label.trim()||a.label.length>160||a.href.length>512||!a.href.startsWith('/')||a.href.startsWith('//')||/[\\\u0000-\u001f\u007f\s]/u.test(a.href))return false
    try{return new URL(a.href,'https://campus.invalid').origin==='https://campus.invalid'}catch{return false}
  }
  return parts.every(p => p && typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).every(k=>['outcome','answer','index','recordFallback','actions'].includes(k))&&
    typeof p.answer === 'string' && !!p.answer.trim() && isCampusReplyOutcome(p.outcome)&&
    (p.recordFallback===undefined||p.recordFallback===true)&&
    (p.actions===undefined||Array.isArray(p.actions)&&p.actions.length<=8&&p.actions.every(internalAction))) ? parts as CampusReplyPart[] : []
}
