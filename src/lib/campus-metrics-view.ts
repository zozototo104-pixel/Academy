export const campusMetricEvents = ['visit', 'ai', 'records'] as const
export type CampusMetricEvent = typeof campusMetricEvents[number]
type CampusOfficeDefinition = { id: string; label: string }
export type CampusOfficeMetrics = CampusOfficeDefinition & Record<CampusMetricEvent, number>
export type CampusMetricSnapshot = {
  month: string
  offices: CampusOfficeMetrics[]
  totals: Record<CampusMetricEvent, number>
}
export function readCampusMetricRows(month: string, offices: CampusOfficeDefinition[], rows: { key: string; value: string }[]): CampusMetricSnapshot {
  const prefix = 'CAMPUS_TOTAL_' + month + '_'
  const counters = new Map(rows.map(row => [row.key,row.value]))
  const totals = { visit: 0, ai: 0, records: 0 }
  const entries = offices.map(office => {
    const entry = { ...office, visit: 0, ai: 0, records: 0 }
    for (const event of campusMetricEvents) {
      const raw = counters.get(prefix + office.id + '_' + event)
      const amount = raw && /^\d+$/.test(raw) ? Number(raw) : 0
      const verified = Number.isSafeInteger(amount) && amount >= 0 ? amount : 0
      entry[event] = verified
      totals[event] = Math.min(Number.MAX_SAFE_INTEGER, totals[event] + verified)
    }
    return entry
  })
  return { month, offices: entries, totals }
}

export const diagnosticEvents = ['samples','elapsedMs','phrasing','retrieval','invention','missing','disabled'] as const
type DiagnosticEvent = typeof diagnosticEvents[number]
export type ReplyTiming = { elapsedMs:number; failure?:unknown; disabled:boolean; agendaReadFailed?:boolean; retrievalFailed?:boolean }
export function replyCounters(timing:ReplyTiming):Partial<Record<DiagnosticEvent,number>> {
  const counters:Partial<Record<DiagnosticEvent,number>> = {samples:1,elapsedMs:Math.max(0,Math.round(timing.elapsedMs))}
  if (timing.agendaReadFailed || timing.retrievalFailed) counters.retrieval=1
  if (timing.disabled) counters.disabled=1
  else switch(timing.failure) {
    case 'retrieval_failed': counters.retrieval=1; break
    case 'invention_rejected': counters.invention=1; break
    case 'not_found': counters.missing=1; break
    case 'provider_error': case 'provider_timeout': case 'provider_rate_limited': case 'provider_quota': case 'provider_unavailable': case 'token_rejected': case 'campus_deadline':
      counters.phrasing=1
  }
  return counters
}

export function readReplyDiagnostics(period:string, ids:string[], rows:{key:string;value:string}[]) {
  const values = new Map(rows.map(row=>[row.key,row.value]))
  return ids.map(id=>{
    const read = (event:DiagnosticEvent) => {
      const raw = values.get('CAMPUS_TOTAL_'+period+'_'+id+'_'+event)
      return raw && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : 0
    }
    const samples = read('samples')
    return {id,samples, averageMs:samples ? Math.round(read('elapsedMs')/samples) : null,
      phrasing:read('phrasing'),retrieval:read('retrieval'),invention:read('invention'),
      missing:read('missing'),disabled:read('disabled')}
  })
}
