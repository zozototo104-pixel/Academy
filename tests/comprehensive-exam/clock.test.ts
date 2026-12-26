import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { invitationDisplayStatus, monotonicExamDeadline, displayExamSeconds, examDeliveryUncertainty, examTimeRange, isConfirmedComprehensiveResult } from '../../src/lib/comprehensive-exam-clock'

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

test('delayed delivery is shown as a bound, not as guaranteed extra writing time', () => {
  const unknownTransit = examDeliveryUncertainty(0, 6_200, '2026-12-21T09:59:59.800Z', at)
  assert.equal(unknownTransit, 6_000)
  const deadline = monotonicExamDeadline(ends, at, 6_200, 60)
  assert.deepEqual(examTimeRange(deadline, 6_200, unknownTransit!), { earliest: 54, latest: 60 })
  assert.deepEqual(examTimeRange(deadline, 60_200, unknownTransit!), { earliest: 0, latest: 6 })
  assert.deepEqual(examTimeRange(deadline, 66_200, unknownTransit!), { earliest: 0, latest: 0 })
})
test('slow server processing alone does not become the browser transport bound', () => {
  assert.equal(examDeliveryUncertainty(0, 6_200, '2026-12-21T09:59:54.000Z', at), 200)
  assert.equal(examDeliveryUncertainty(0, 6_200, undefined, at), null)
})

test('lost or partial submission replies never masquerade as a zero grade', () => {
  assert.equal(isConfirmedComprehensiveResult(null), false)
  assert.equal(isConfirmedComprehensiveResult({ code: 'ALREADY_SUBMITTED' }), false)
  assert.equal(isConfirmedComprehensiveResult({ score: 0 }), false)
  assert.equal(isConfirmedComprehensiveResult({ score: 0, passed: false }), true)
  assert.equal(isConfirmedComprehensiveResult({ score: 80, passed: true }), true)
})
