import { campusAdminPeriod } from './campus-admin-fields'
import type { CampusTypedFact } from './campus-agent'
import type { CampusLectureRead } from './campus-lecture-facts'
import type { CampusMeetingRead } from './campus-meeting-facts'

const civilDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Gaza', dateStyle: 'short' })

// One operation at a time. Keep the unfiltered reader result for snapshot checks.
export function campusCalendarDay(clause: string, startedAt: number) {
  if (campusAdminPeriod(clause) !== 'today') return
  const day = civilDay.format(startedAt)
  const startsToday = (row: { startsAt: string }) => civilDay.format(new Date(row.startsAt)) === day
  return {
    current: () => civilDay.format(Date.now()) === day,
    lectures(read: Extract<CampusLectureRead, { status: 'ok' }>,
      convert: (value: CampusLectureRead) => CampusTypedFact[]): CampusTypedFact[] {
      const sessions = read.sessions.filter(startsToday)
      if (sessions.length || read.truncated) return convert({ ...read, sessions })
      return [{ type: 'lecture_schedule', source: 'official-lecture-record', outcome: 'empty',
        value: 'لا تظهر محاضرة تبدأ اليوم بتوقيت غزة في النطاق المختار' }]
    },
    meetings(read: Extract<CampusMeetingRead, { status: 'ok' }>,
      convert: (value: CampusMeetingRead) => CampusTypedFact[]): CampusTypedFact[] {
      const personal = read.personal && { ...read.personal, meetings: read.personal.meetings.filter(startsToday) }
      const advisor = read.advisor && { ...read.advisor, appointments: read.advisor.appointments.filter(startsToday) }
      // Never let the general converter turn an empty day into an empty calendar.
      const visible = convert({ status: 'ok',
        personal: personal?.meetings.length || personal?.truncated ? personal : undefined,
        advisor: advisor?.appointments.length || advisor?.truncated ? advisor : undefined })
      if (visible.length || (!personal && !advisor)) return visible
      return [{ type: 'meeting_schedule', source: 'official-meeting-record', outcome: 'empty',
        value: 'لا يظهر لقاء يبدأ اليوم بتوقيت غزة في النطاق المطلوب' }]
    },
  }
}
