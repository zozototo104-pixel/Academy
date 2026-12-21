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
