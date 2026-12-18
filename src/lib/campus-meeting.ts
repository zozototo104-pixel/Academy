import { routeStateFromLocation } from './app-routes'

const meetingStatuses = ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED']

export function humanRecipientAvailable(app: {
  supervisionMode: string | null
  status: string
  supervisor?: { id: string; role: string; status: string } | null
}, expectedId?: unknown) {
  const recipient = app.supervisor
  return !!recipient && recipient.role === 'SUPERVISOR' && recipient.status === 'ACTIVE' &&
    (expectedId === undefined || recipient.id === expectedId) &&
    (app.supervisionMode === 'HUMAN' || app.supervisionMode === 'HYBRID') &&
    (expectedId === undefined || meetingStatuses.includes(app.status))
}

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
    meetingStatuses.includes(a.status))
  if (candidates.length !== 1) return []
  const recipient = candidates[0].admission
  return recipient.supervisor?.id && ['HUMAN', 'HYBRID'].includes(recipient.supervisionMode) ? candidates : []
}
