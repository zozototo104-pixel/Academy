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
  return parts.every(p => p && typeof p.answer === 'string' && !!p.answer.trim() &&
    isCampusReplyOutcome(p.outcome)) ? parts as CampusReplyPart[] : []
}
