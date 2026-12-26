import { expect, test } from 'bun:test'
import type { CampusContext, CampusProgram } from '../../src/lib/campus-context'
import { studentSchedule, type ScheduleEntry } from '../../src/lib/campus-schedule'

const invite: ScheduleEntry = {
  kind: 'دعوة شخصية', startsAt: '2032-10-01T09:00:00Z', detail: 'لقاء تجريبي',
  label: 'تفاصيل اللقاء', href: '/campus/meeting/claimed/fixture-a',
}
const office: ScheduleEntry = { ...invite, kind: 'موعد إشراف', href: '/dashboard/program/p' }
const program: CampusProgram = {
  id: 'p', title: 'برنامج', supervisor: 'مشرف', state: 'active', studyMode: 'AI_SELF_STUDY',
  humanSupervisor: true, lectures: true, officeAppointment: office,
}
const visitor: CampusContext = {
  name: 'QA', role: 'VISITOR', programs: [], personalMeetings: [invite],
  cards: [{ desk: 'lecturer', title: 'محاضرة', detail: 'برنامج', programId: program.id,
    sessionId: 'lecture', startsAt: invite.startsAt, label: 'فتح', href: '/campus/lectures/p' }],
}

test('a registered visitor sees personal invitations even without a program', () => {
  expect(studentSchedule(visitor)).toEqual([invite])
  expect(studentSchedule({ ...visitor, personalMeetings: [] })).toEqual([])
})

test('stale program selection cannot give visitors lectures or supervision', () => {
  const later = { ...invite, startsAt: '2032-10-02T09:00:00Z', href: '/campus/meeting/claimed/fixture-b' }
  const entries = [later, office, invite]
  expect(studentSchedule({ ...visitor, personalMeetings: entries }, program)).toEqual([invite, later])
  expect(entries).toEqual([later, office, invite])
})

test('other account states cannot reuse a visitor schedule', () => {
  for (const role of ['GUEST', 'DISABLED', 'UNVERIFIED', undefined]) {
    expect(studentSchedule({ ...visitor, role }, program)).toEqual([])
  }
})
