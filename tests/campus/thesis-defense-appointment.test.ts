import { expect, test } from 'bun:test'
import {
  campusDefenseFact, describeCampusDefense,
} from '../../src/lib/campus-defense-fact'

const now = new Date('2030-01-15T10:00:00.000Z')
const future = new Date('2030-01-22T10:00:00.000Z')
const past = new Date('2030-01-08T10:00:00.000Z')
const session = (state: string, scheduledAt: Date, admissionId: string | null = 'admission-a') =>
  ({ state, scheduledAt, admissionId })

test('a scheduled defence needs the published date to match the session', () => {
  expect(campusDefenseFact(session('SCHEDULED', future), future, 'admission-a', now))
    .toEqual({ state: 'SCHEDULED', scheduledAt: future.toISOString() })
  expect(campusDefenseFact(session('SCHEDULED', future), past, 'admission-a', now))
    .toEqual({ state: 'UNKNOWN' })
  expect(campusDefenseFact(session('SCHEDULED', future), null, 'admission-a', now))
    .toEqual({ state: 'UNKNOWN' })
})

test('a past scheduled record is not a current appointment', () => {
  expect(campusDefenseFact(session('SCHEDULED', past), past, 'admission-a', now))
    .toEqual({ state: 'PAST_SCHEDULED', scheduledAt: past.toISOString() })
  const text = describeCampusDefense(
    { state: 'PAST_SCHEDULED', scheduledAt: past.toISOString() })
  expect(text).toContain('مضى موعده')
  expect(text).toContain('لا يثبت ذلك انعقاد الجلسة أو إمكان الدخول')
})

test('legacy, other-admission and unknown sessions are unverified', () => {
  expect(campusDefenseFact(session('SCHEDULED', future, null), future, 'admission-a', now))
    .toEqual({ state: 'UNKNOWN' })
  expect(campusDefenseFact(session('SCHEDULED', future, 'admission-b'), future, 'admission-a', now))
    .toEqual({ state: 'UNKNOWN' })
  expect(campusDefenseFact(session('RESCHEDULED', future), future, 'admission-a', now))
    .toEqual({ state: 'UNKNOWN' })
  expect(describeCampusDefense({ state: 'UNKNOWN' })).not.toMatch(/\d/)
})

test('cancelled and postponed sessions beside a published date conflict', () => {
  for (const state of ['CANCELLED', 'POSTPONED'] as const) {
    expect(campusDefenseFact(session(state, future), null, 'admission-a', now))
      .toEqual({ state, scheduledAt: future.toISOString() })
    expect(campusDefenseFact(session(state, future), future, 'admission-a', now))
      .toEqual({ state: 'UNKNOWN' })
  }
  expect(campusDefenseFact(session('COMPLETED', past), past, 'admission-a', now))
    .toEqual({ state: 'COMPLETED', scheduledAt: past.toISOString() })
  expect(campusDefenseFact(null, null, 'admission-a', now)).toEqual({ state: 'NONE' })
  expect(campusDefenseFact(null, future, 'admission-a', now)).toEqual({ state: 'UNKNOWN' })
})

test('the appointment is phrased in Gaza time, named as such', () => {
  const text = describeCampusDefense(
    { state: 'SCHEDULED', scheduledAt: '2030-01-15T10:00:00.000Z' })
  expect(text).toContain('12:00')
  expect(text).toContain('بتوقيت غزة')
  expect(text).toContain('لا يعني إمكان الدخول الآن')
  expect(describeCampusDefense(undefined)).toBe('')
})
