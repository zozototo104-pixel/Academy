// Slot configuration is an allowlist, not a calendar guessed from business hours.
const MINUTE=60_000
const DURATION=20*MINUTE
const LOOKAHEAD=14*24*60*MINUTE
const MAX_SLOTS=96

export type DirectorSlot={startsAt:string;endsAt:string}
type CaseVersion={caseId:string;type:string;decidedAt:string}
export type DirectorBookingProposal={startsAt:string;caseId:string;caseType:string;decidedAt:string;summary:string}

function explicitUtc(value:unknown):string|null {
  if (typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null
  const millis=Date.parse(value)
  if (!Number.isFinite(millis)) return null
  const normalized=new Date(millis).toISOString()
  return normalized===value || normalized===value.replace(/Z$/,'.000Z') ? normalized : null
}

/** The preview is closed unless the owner has supplied valid, non-overlapping UTC slots. */
export function directorOfferedSlots(setting:string|undefined,now:Date):DirectorSlot[] {
  if (!setting || setting.length>4000 || !Number.isFinite(now.getTime())) return []
  let parsed:unknown
  try { parsed=JSON.parse(setting) } catch { return [] }
  if (!Array.isArray(parsed)||parsed.length>MAX_SLOTS) return []
  const dates=parsed.map(explicitUtc)
  if (dates.some(value=>value===null)) return []
  const times=(dates as string[]).sort().map(value=>Date.parse(value))
  if (times.some((time,index)=>index>0&&time-times[index-1]<DURATION)) return []
  return times.filter(time=>time>=now.getTime()+MINUTE && time<=now.getTime()+LOOKAHEAD)
    .map(time=>({startsAt:new Date(time).toISOString(),endsAt:new Date(time+DURATION).toISOString()}))
}

/** An authenticated caller must pass only fresh owned cases and configured slots. */
export function directorBookingProposal(body:unknown,cases:readonly CaseVersion[],offered:readonly DirectorSlot[]):DirectorBookingProposal|null {
  if (!body||typeof body!=='object') return null
  const row=body as Record<string,unknown>
  if (typeof row.caseId!=='string'||typeof row.caseType!=='string'||typeof row.summary!=='string') return null
  const summary=row.summary.trim()
  if (summary.length<3||summary.length>600) return null
  const startsAt=explicitUtc(row.startsAt)
  const decidedAt=explicitUtc(row.decidedAt)
  if (!startsAt||!decidedAt||!offered.some(slot=>slot.startsAt===startsAt)) return null
  const selected=cases.find(item=>item.caseId===row.caseId&&item.type===row.caseType&&item.decidedAt===decidedAt)
  return selected ? {caseId:selected.caseId,caseType:selected.type,decidedAt,startsAt,summary} : null
}

export function directorInterviewStage(slot:DirectorSlot,now:Date):'waiting'|'ready'|'closed' {
  const start=Date.parse(slot.startsAt),end=Date.parse(slot.endsAt),time=now.getTime()
  if (!Number.isFinite(start)||!Number.isFinite(end)||!Number.isFinite(time)||end<=start||time>=end) return 'closed'
  return time<start ? 'waiting' : 'ready'
}
