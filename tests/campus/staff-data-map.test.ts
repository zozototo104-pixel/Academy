import { expect, test } from 'bun:test'
import {
  CAMPUS_STAFF_DATA_MAP, CAMPUS_STATION_OWNERS,
  staffOwnerOfTool, staffReferralFact,
} from '../../src/lib/campus-staff-data-map'
import { CAMPUS_TOOL_NAMES } from '../../src/lib/campus-agent'
import { directory, halls } from '../../src/components/campus/campus-data'

// Haris's staff data map: every tool has exactly one owning desk, every
// speaking desk and station is in the map, and an out-of-specialty
// question directs the asker to the owning office.
test('every campus tool has exactly one owning desk in the map', () => {
  const owned = CAMPUS_STAFF_DATA_MAP.flatMap(entry => entry.tools)
  expect([...owned].sort()).toEqual([...CAMPUS_TOOL_NAMES].sort())
  expect(new Set(owned).size).toBe(owned.length)
  for (const entry of CAMPUS_STAFF_DATA_MAP) {
    expect(entry.source.length).toBeGreaterThan(0)
    expect(entry.models.length).toBeGreaterThan(0)
    expect(entry.accountBindingAr.length).toBeGreaterThan(0)
    expect(entry.actionsAr.length).toBeGreaterThan(0)
  }
})

test('every speaking desk and hall station is covered by the map', () => {
  const desks = new Set(CAMPUS_STAFF_DATA_MAP.map(entry => entry.desk))
  for (const person of directory) {
    const desk = person.id === 'faculty-exams' ? 'exams-appeals' : person.id
    expect(desks.has(desk as never)).toBe(true)
  }
  for (const hall of halls) {
    const owner = CAMPUS_STATION_OWNERS[hall.id]
    expect(owner).toBeDefined()
    expect(desks.has(owner)).toBe(true)
  }
  expect(desks.has('library')).toBe(true)
  expect(desks.has('director-office')).toBe(true)
})

test('exams desk owns appeal eligibility from the official exam record', () => {
  const owner = staffOwnerOfTool('exams.appeal_eligibility')
  expect(owner?.desk).toBe('exams-appeals')
  expect(owner?.models).toContain('ReopenAppeal')
  expect(staffOwnerOfTool('director.case')?.desk).toBe('director-office')
  expect(staffOwnerOfTool('finance.invoices')?.desk).toBe('finance-scholarships')
})

test('out-of-specialty question refers to the owning office, own desk does not', () => {
  const referral = staffReferralFact('reception', ['exams.appeal_eligibility', 'reviews.status'])
  expect(referral?.value).toContain('مسؤولة الامتحانات والالتماسات')
  expect(referral?.value).toContain('توجّه إلى مكتب')
  expect(staffReferralFact('exams-appeals', ['exams.appeal_eligibility'])).toBeUndefined()
  // Agenda and account identity are cross-desk by design.
  expect(staffReferralFact('finance-scholarships', ['today.tasks', 'account.context']))
    .toBeUndefined()
  const director = staffReferralFact('reception', ['director.case'])
  expect(director?.value).toContain('الدكتور محمد')
})
