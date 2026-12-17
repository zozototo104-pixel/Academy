import { routeStateFromLocation } from './app-routes'

type MeetingRow = {
  admission: {
    programId?: string | null
    status: string
    supervisionMode: string
    supervisor?: { id: string } | null
  }
}

// A regular programme link may show any of that programme's assignments,
// including AI supervision. Only an explicit meeting restricts the audience.
export function supervisionRows<T extends MeetingRow>(rows: T[], location: { pathname: string; search: string }) {
  if (new URLSearchParams(location.search).get('tab') !== 'supervision') return rows
  const id = routeStateFromLocation(location.pathname, location.search).activeProgramId
  return id ? rows.filter(row => row.admission.programId === id) : rows
}

// Never default to the most recent unrelated application on a meeting link.
// The source of recipients is always the authenticated supervision response.
export function meetingSelection<T extends MeetingRow>(rows: T[], location: { pathname: string; search: string }) {
  const params = new URLSearchParams(location.search)
  if (params.get('campusMeeting') !== '1' || params.get('tab') !== 'supervision') return null
  const id = routeStateFromLocation(location.pathname, location.search).activeProgramId
  const candidates = rows.filter(({ admission: a }) => id && a.programId === id &&
    ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED'].includes(a.status))
  if (candidates.length !== 1) return []
  const recipient = candidates[0].admission
  return recipient.supervisor?.id && ['HUMAN', 'HYBRID'].includes(recipient.supervisionMode) ? candidates : []
}
