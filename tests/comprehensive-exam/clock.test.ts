import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { invitationDisplayStatus, monotonicExamDeadline, displayExamSeconds } from '../../src/lib/comprehensive-exam-clock'

const at = '2026-12-21T10:00:00.000Z'
const ends = '2026-12-21T10:01:00.000Z'

test('a pending invitation expires against the official time, not the student time zone', () => {
  assert.equal(invitationDisplayStatus('PENDING', ends, Date.parse(ends) - 1), 'PENDING')
  assert.equal(invitationDisplayStatus('PENDING', ends, Date.parse(ends)), 'PENDING')
  assert.equal(invitationDisplayStatus('PENDING', ends, Date.parse(ends) + 1), 'EXPIRED')
  assert.equal(invitationDisplayStatus('PENDING', 'bad date', Date.parse(at)), 'EXPIRED')
})

test('an already started attempt or saved result is not closed by invitation expiry', () => {
  assert.equal(invitationDisplayStatus('STARTED', at, Date.parse(ends)), 'STARTED')
  assert.equal(invitationDisplayStatus('GRADED', at, Date.parse(ends)), 'GRADED')
})

test('editing throughout the first few seconds does not restart the deadline', () => {
  const clock = monotonicExamDeadline(ends, at, 1_000, 999)
  assert.deepEqual([1_000, 2_100, 3_100, 4_200].map(v => displayExamSeconds(clock, v)), [60, 59, 58, 57])
  assert.equal(displayExamSeconds(clock, 60_998), 1)
  assert.equal(displayExamSeconds(clock, 61_000), 0)
})

test('returning from a background tab lands on official remaining time or zero', () => {
  const clock = monotonicExamDeadline(ends, at, 0, 0)
  assert.equal(displayExamSeconds(clock, 35_450), 25)
  assert.equal(displayExamSeconds(clock, 85_450), 0)
  assert.equal(displayExamSeconds(monotonicExamDeadline(undefined, undefined, 0, 20), 10_010), 10)
})
