import { test, expect } from 'bun:test'
import { mayAccept, officePlace, validClip, visibleMode } from '../../src/lib/campus-office'

test('office visibility respects privacy, attendance and concurrent activity', () => {
  expect(visibleMode('hidden', true, true, true)).toBe('offline')
  expect(visibleMode('available', false, true, false)).toBe('offline')
  expect(visibleMode('quiet', true, false, true)).toBe('quiet')
  expect(visibleMode('available', true, true, false)).toBe('meeting')
  expect(visibleMode('available', true, false, true)).toBe('teaching')
  expect(visibleMode('grading', true, false, false)).toBe('grading')
})
test('only the head of the queue may be admitted to an available desk', () => {
  expect(mayAccept('available', 'A', 'A')).toBe(true)
  expect(mayAccept('available', 'A', 'B')).toBe(false)
  expect(mayAccept('available', undefined, 'B')).toBe(false)
  for (const mode of ['offline', 'grading', 'meeting', 'teaching', 'quiet', 'busy'] as const)
    expect(mayAccept(mode, 'A', 'A')).toBe(false)
})
test('platform locations do not allow a student to claim the admin office', () => {
  expect(officePlace('STUDENT', 'admin')).toBe('lobby')
  expect(officePlace('ADMIN', 'dashboard')).toBe('admin')
  expect(officePlace('SUPERVISOR', 'admin')).toBe('supervisor')
  expect(officePlace('STUDENT', 'payments')).toBe('finance')
  expect(officePlace('STUDENT', 'apply')).toBe('admissions')
})
test('office voice notes accept bounded inline audio only', () => {
  expect(validClip('data:audio/webm;base64,YWJj')).toBe(true)
  expect(validClip('data:text/html;base64,YWJj')).toBe(false)
  expect(validClip('https://example.invalid/file')).toBe(false)
  expect(validClip('data:audio/mp4;base64,' + 'A'.repeat(64000))).toBe(false)
})

import {
  consentMatches,
  deliverOfficeSignal,
  privateMapParticipants,
  TemporaryOfficeFailure,
} from '../../src/lib/campus-office'

test('map ignores unrelated private sessions even if both participants are visible', () => {
  const lines = [{ host: 'mentor', visitor: 'student' }]
  expect([...privateMapParticipants('other', lines)]).toEqual([])
  expect([...privateMapParticipants('mentor', lines)]).toEqual(['mentor', 'student'])
  expect([...privateMapParticipants('student', lines)]).toEqual(['mentor', 'student'])
})
test('voice consent cannot be reused if one call replaces another between polls', () => {
  expect(consentMatches('first', 'second')).toBe(false)
  expect(consentMatches('first', null)).toBe(false)
  expect(consentMatches(null, null)).toBe(false)
  expect(consentMatches('first', 'first')).toBe(true)
})
test('temporary signal failure retries until acknowledged and never after cancellation', async () => {
  const c = new AbortController()
  const waits: number[] = []
  let sent = 0
  const pause = async (ms: number) => {
    waits.push(ms)
  }
  expect(
    await deliverOfficeSignal(
      async () => {
        if (++sent === 1) throw new TemporaryOfficeFailure()
        return true
      },
      c.signal,
      pause,
    ),
  ).toBe(true)
  expect(sent).toBe(2)
  expect(waits).toEqual([400])
  sent = 0
  expect(
    await deliverOfficeSignal(
      async () => {
        sent++
        throw new TypeError('offline')
      },
      c.signal,
      pause,
    ),
  ).toBe(false)
  expect(sent).toBe(3)
  sent = 0
  expect(
    await deliverOfficeSignal(
      async () => {
        sent++
        throw new Error('revoked')
      },
      c.signal,
      pause,
    ),
  ).toBe(false)
  expect(sent).toBe(1)
  sent = 0
  expect(
    await deliverOfficeSignal(
      async () => {
        sent++
        throw new TemporaryOfficeFailure()
      },
      c.signal,
      async () => c.abort(),
    ),
  ).toBe(false)
  expect(sent).toBe(1)
})

test('hung signalling aborts its own fetch and retries with a fresh signal', async () => {
  const call = new AbortController()
  const attempts: AbortSignal[] = []
  const ok = await deliverOfficeSignal(
    async (signal) => {
      attempts.push(signal)
      if (attempts.length === 1) return new Promise<boolean>(() => {})
      return true
    },
    call.signal,
    async () => {},
    10,
  )
  expect(ok).toBe(true)
  expect(attempts.map((s) => s.aborted)).toEqual([true, false])
  expect(call.signal.aborted).toBe(false)
})
test('three missing replies end setup, cancelling a hung call never retries', async () => {
  const call = new AbortController()
  const attempts: AbortSignal[] = []
  function hung(signal: AbortSignal) {
    attempts.push(signal)
    return new Promise<boolean>(() => {})
  }
  expect(await deliverOfficeSignal(hung, call.signal, async () => {}, 10)).toBe(false)
  expect(attempts.map((s) => s.aborted)).toEqual([true, true, true])
  const pending = deliverOfficeSignal(hung, call.signal)
  call.abort()
  expect(await pending).toBe(false)
  expect(attempts.map((s) => s.aborted)).toEqual([true, true, true, true])
})

import { bookingStatus, officeQueue, officeSlotMs } from '../../src/lib/campus-office'
test('a confirmed slot has priority only for its 15 minutes and only after knocking', () => {
  const now = new Date('2026-05-01T14:00Z')
  const regular = { id: 'a', state: 'waiting', appointment: null, booking: null }
  const booked = { id: 'b', state: 'waiting', appointment: now, booking: 'confirmed' }
  const line = [regular, booked, { ...regular, id: 'c' }]
  expect(officeQueue(line, new Date(+now - 1))).toEqual(line)
  expect(officeQueue(line, now).map((x) => x.id)).toEqual(['b', 'a', 'c'])
  expect(officeQueue(line, new Date(+now + officeSlotMs - 1))[0]).toBe(booked)
  expect(officeQueue(line, new Date(+now + officeSlotMs))).toEqual(line)
  expect(bookingStatus(booked, new Date(+now + officeSlotMs))).toBe('expired')
  expect(officeQueue([regular, { ...booked, state: 'idle' }], now)).toEqual([regular])
  expect(officeQueue([regular, { ...booked, booking: 'requested' }], now)[0]).toBe(regular)
  expect(bookingStatus({ ...booked, booking: 'requested' }, now)).toBe('expired')
  expect(mayAccept('meeting', 'b', 'b')).toBe(false)
})
