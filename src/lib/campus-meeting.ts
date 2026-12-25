import { routeStateFromLocation } from './app-routes'

const meetingStatuses = ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED']

export function fileConversationAvailable(app:{status:string;supervisionMode?:string|null;programId?:string|null}) {
  return !!app.programId && meetingStatuses.includes(app.status) &&
    (app.supervisionMode === 'HUMAN' || app.supervisionMode === 'HYBRID')
}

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

export function isCampusMeeting(location: { search: string }) {
  const params = new URLSearchParams(location.search)
  return params.get('campusMeeting') === '1' && params.get('tab') === 'supervision'
}

// Never default to the most recent unrelated application on a meeting link.
// The source of recipients is always the authenticated supervision response.
export function meetingSelection<T extends MeetingRow>(rows: T[], location: { pathname: string; search: string }) {
  if (!isCampusMeeting(location)) return null
  const id = routeStateFromLocation(location.pathname, location.search).activeProgramId
  const candidates = rows.filter(({ admission: a }) => id && a.programId === id &&
    meetingStatuses.includes(a.status))
  if (candidates.length !== 1) return []
  const recipient = candidates[0].admission
  return recipient.supervisor?.id && ['HUMAN', 'HYBRID'].includes(recipient.supervisionMode) ? candidates : []
}

// A meeting shows its own conversation, never assessment windows or their
// auto-submit effects. The standard supervision workspace retains them.
export function studentSupervisionView<T extends MeetingRow & { assessments: unknown[] }>(
  rows: T[], location: { pathname: string; search: string },
) {
  const requested = meetingSelection(rows, location)
  if (requested === null) return { meeting: false, rows: supervisionRows(rows, location) }
  return { meeting: true, rows: requested.map(row => ({ ...row, assessments: [] })) }
}

export const MEETING_REQUEST_ACTION = 'MEETING_REQUEST' as const
export const MEETING_REQUEST_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/

export type MeetingRequestAttempt = { payload: string; key: string }

export function createMeetingRequestKey(): string {
  const randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto)
  if (randomUUID) return randomUUID()
  return 'mtg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 14)
}

// Reuse the same retry key only when retrying the exact same normalized meeting
// request (admission, supervisor, mode, and content). Any intentional new send
// clears the attempt on success so identical content gets a fresh key.
export function meetingRequestAttempt(
  previous: MeetingRequestAttempt | null,
  input: { admissionId: string; supervisorId: string; content: string; mode?: string },
  createKey: () => string = createMeetingRequestKey,
): MeetingRequestAttempt {
  const payload = JSON.stringify([
    MEETING_REQUEST_ACTION,
    input.admissionId,
    input.supervisorId,
    String(input.mode || 'TEXT').toUpperCase(),
    input.content.trim(),
  ])
  return previous?.payload === payload ? previous : { payload, key: createKey() }
}

