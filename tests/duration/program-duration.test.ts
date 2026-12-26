import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  getProgramMaxDays,
  getEnrollmentDeadline,
  enrollmentStudyEnd,
  getSemesterUnitWindows,
  daysLeftUntil,
} from '@/lib/program-duration'

const start = new Date('2026-01-01T10:00:00.000Z')

describe('program max days', () => {
  test('per-program value wins over the category default', () => {
    expect(getProgramMaxDays({ category: 'DIPLOMA', maxStudyDays: 120 })).toBe(120)
  })
  test('category defaults: diploma 90, masters/doctorate 180', () => {
    expect(getProgramMaxDays({ category: 'DIPLOMA', maxStudyDays: null })).toBe(90)
    expect(getProgramMaxDays({ category: 'MASTERS', maxStudyDays: null })).toBe(180)
    expect(getProgramMaxDays({ category: 'DOCTORATE', maxStudyDays: null })).toBe(180)
  })
  test('other categories have no automatic max', () => {
    expect(getProgramMaxDays({ category: 'ACCREDITATION', maxStudyDays: null })).toBeNull()
  })
  test('deadline = enrollment + max days + granted extensions', () => {
    const deadline = getEnrollmentDeadline(start, { category: 'DIPLOMA', maxStudyDays: null }, 30)
    expect(deadline?.toISOString().slice(0, 10)).toBe('2026-05-01')
    expect(daysLeftUntil(deadline!, new Date('2026-04-21T10:00:00.000Z'))).toBe(10)
  })
})

describe('enrollment study end', () => {
  const diploma = { category: 'DIPLOMA', maxStudyDays: null }
  const registered = new Date('2026-01-01T10:00:00.000Z')
  const launched = new Date('2026-03-01T10:00:00.000Z')

  test('delayed launch runs from academicStartedAt, not registration', () => {
    const end = enrollmentStudyEnd(
      { createdAt: registered, academicStartedAt: launched, renewedUntil: null, extensionDays: 0 },
      diploma,
    )
    expect(end?.toISOString().slice(0, 10)).toBe('2026-05-30')
  })
  test('extension days are added from the academic start', () => {
    const end = enrollmentStudyEnd(
      { createdAt: registered, academicStartedAt: launched, renewedUntil: null, extensionDays: 10 },
      diploma,
    )
    expect(end?.toISOString().slice(0, 10)).toBe('2026-06-09')
  })
  test('renewedUntil wins over launch, extension and open duration', () => {
    const renewedUntil = new Date('2026-12-01T10:00:00.000Z')
    expect(enrollmentStudyEnd(
      { createdAt: registered, academicStartedAt: launched, renewedUntil, extensionDays: 10 },
      diploma,
    )).toEqual(renewedUntil)
    expect(enrollmentStudyEnd(
      { createdAt: registered, academicStartedAt: launched, renewedUntil, extensionDays: 0 },
      { category: 'ACCREDITATION', maxStudyDays: null },
    )).toEqual(renewedUntil)
  })
  test('open duration without renewal has no calculated end', () => {
    expect(enrollmentStudyEnd(
      { createdAt: registered, academicStartedAt: launched, renewedUntil: null, extensionDays: 10 },
      { category: 'ACCREDITATION', maxStudyDays: null },
    )).toBeNull()
  })
  test('legacy enrollment without academicStartedAt falls back to registration', () => {
    const end = enrollmentStudyEnd(
      { createdAt: registered, academicStartedAt: null, renewedUntil: null, extensionDays: 0 },
      diploma,
    )
    expect(end?.toISOString().slice(0, 10)).toBe('2026-04-01')
  })
  test('campus card uses enrollmentStudyEnd instead of a createdAt deadline', () => {
    const source = readFileSync('src/lib/campus-context.ts', 'utf8')
    expect(source).toContain('enrollmentStudyEnd(enrollment, enrollment.program)')
    expect(source).not.toContain('getEnrollmentDeadline(new Date(enrollment.createdAt)')
  })
})

describe('semester unit windows', () => {
  test('equal per semester first, then equal per unit within the semester', () => {
    const units = [
      ...[1, 2, 3, 4, 5].map((i) => ({ id: `s1u${i}`, semester: 1, order: i })),
      ...[1, 2, 3].map((i) => ({ id: `s2u${i}`, semester: 2, order: i })),
    ]
    const windows = getSemesterUnitWindows(start, { category: 'DIPLOMA', maxStudyDays: null, semestersCount: 2 }, units)
    expect(windows).toHaveLength(8)
    const byId = new Map(windows.map((w) => [w.unitId, w]))
    // Semester 1: 45 days / 5 units = 9 days each.
    expect(byId.get('s1u1')!.startAt.toISOString().slice(0, 10)).toBe('2026-01-01')
    expect(byId.get('s1u1')!.endAt.toISOString().slice(0, 10)).toBe('2026-01-10')
    expect(byId.get('s1u5')!.endAt.toISOString().slice(0, 10)).toBe('2026-02-15')
    // Semester 2 starts after semester 1, 15 days per unit.
    expect(byId.get('s2u1')!.startAt.toISOString().slice(0, 10)).toBe('2026-02-15')
    expect(byId.get('s2u3')!.endAt.toISOString().slice(0, 10)).toBe('2026-04-01')
  })
  test('windows never run past the deadline', () => {
    const units = [1, 2, 3].map((i) => ({ id: `u${i}`, semester: 1, order: i }))
    const windows = getSemesterUnitWindows(start, { category: 'DIPLOMA', maxStudyDays: 91, semestersCount: 1 }, units)
    const last = windows[windows.length - 1]
    expect(last.endAt.toISOString().slice(0, 10)).toBe('2026-04-02')
  })
})
