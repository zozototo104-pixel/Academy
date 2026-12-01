// A connection fault or missing quorum is never a student absence.
export const incidentDispositions: Record<string, readonly string[]> = {
  STUDENT_NOT_PRESENT: ['EXCUSED_ABSENCE', 'UNEXCUSED_ABSENCE'],
  NO_QUORUM: ['NO_QUORUM'],
  TECHNICAL_INTERRUPTION: ['TECHNICAL_INTERRUPTION'],
}
export function validIncidentDisposition(incident: { kind: string; studentPresence: string }, disposition: string) {
  return Object.hasOwn(incidentDispositions, incident.kind) &&
    incidentDispositions[incident.kind].includes(disposition) &&
    (incident.kind !== 'STUDENT_NOT_PRESENT' || incident.studentPresence === 'NOT_PRESENT')
}
