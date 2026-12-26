import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createMeetingRequestSequence,
  decideMeetingViewerIdentity,
  isConfirmedMeetingRoomRejection,
  meetingIdentityChanged,
  shouldClearMeetingEntryState,
} from '../../src/lib/meeting-session-guard'

describe('PLATFORM room heartbeat rejection classification', () => {
  test('explicit authorization/window rejections dismantle the room', () => {
    for (const error of [
      { status: 401, code: 'UNAUTHORIZED' },
      { status: 403, code: 'INVITE_INVALID' },
      { status: 403, code: 'FORBIDDEN' },
      { status: 403, code: 'FORBIDDEN_PEER' },
      { status: 403, code: 'JOIN_WINDOW_CLOSED' },
      { status: 400, code: 'NOT_PLATFORM_ROOM' },
      { status: 400, code: 'BAD_PEER' },
    ]) expect(isConfirmedMeetingRoomRejection(error)).toBe(true)
  })

  test('transient network/service/conflict failures do not dismantle the room', () => {
    for (const error of [
      null,
      undefined,
      {},
      { status: 0 },
      { status: 408 },
      { status: 409, code: 'PEER_CONFLICT' },
      { status: 429 },
      { status: 500 },
      { status: 503, code: 'TEMPORARY' },
    ]) expect(isConfirmedMeetingRoomRejection(error)).toBe(false)
  })
})

describe('meeting entry revalidation and identity guard', () => {
  test('only a currently eligible verified state may retain entry secrets', () => {
    expect(shouldClearMeetingEntryState('eligible')).toBe(false)
    expect(shouldClearMeetingEntryState('ineligible')).toBe(true)
    expect(shouldClearMeetingEntryState('unverified')).toBe(true)
  })

  test('account switch or sign-out is an identity change; first sign-in is not', () => {
    expect(meetingIdentityChanged(null, 'user-a')).toBe(false)
    expect(meetingIdentityChanged('user-a', 'user-a')).toBe(false)
    expect(meetingIdentityChanged('user-a', 'user-b')).toBe(true)
    expect(meetingIdentityChanged('user-a', null)).toBe(true)
  })

  test('a late response cannot revive state after a newer load or invalidation', () => {
    const sequence = createMeetingRequestSequence()
    const first = sequence.next()
    const second = sequence.next()
    expect(sequence.isCurrent(first)).toBe(false)
    expect(sequence.isCurrent(second)).toBe(true)
    sequence.invalidate()
    expect(sequence.isCurrent(second)).toBe(false)
    const afterAccountSwitch = sequence.next()
    expect(sequence.isCurrent(afterAccountSwitch)).toBe(true)
  })
})

describe('server-bound FULL identity', () => {
  test('FULL details require the current server viewer identity', () => {
    expect(decideMeetingViewerIdentity(undefined, 'FULL', 'user-a')).toEqual({
      identityChanged: false,
      detailsAuthorized: true,
      verifiedViewerId: 'user-a',
    })
    expect(decideMeetingViewerIdentity('user-a', 'FULL', 'user-a')).toEqual({
      identityChanged: false,
      detailsAuthorized: true,
      verifiedViewerId: 'user-a',
    })
    expect(decideMeetingViewerIdentity('user-a', 'FULL', null)).toEqual({
      identityChanged: true,
      detailsAuthorized: false,
      verifiedViewerId: null,
    })
    expect(decideMeetingViewerIdentity(undefined, 'FULL', undefined).detailsAuthorized).toBe(false)
  })

  test('a server identity change is detected even when the local store is stale', () => {
    expect(decideMeetingViewerIdentity('user-a', 'FULL', 'user-b')).toEqual({
      identityChanged: true,
      detailsAuthorized: true,
      verifiedViewerId: 'user-b',
    })
    expect(decideMeetingViewerIdentity('user-a', 'CLAIMABLE', 'user-b')).toEqual({
      identityChanged: true,
      detailsAuthorized: false,
      verifiedViewerId: 'user-b',
    })
    expect(decideMeetingViewerIdentity('user-a', 'TEASER', null)).toEqual({
      identityChanged: true,
      detailsAuthorized: false,
      verifiedViewerId: null,
    })
  })
})

test('room and invite wiring hide stale details and close the parent before leave settles', () => {
  const room = readFileSync(join(import.meta.dir, '../../src/components/aact/MeetingRoom.tsx'), 'utf8')
  const invite = readFileSync(join(import.meta.dir, '../../src/components/aact/MeetingInviteView.tsx'), 'utf8')
  const entry = readFileSync(join(import.meta.dir, '../../src/lib/meeting-entry.ts'), 'utf8')

  expect(room).toContain('isConfirmedMeetingRoomRejection')
  expect(room).toContain('streamRef.current?.getTracks().forEach((t) => t.stop())')
  expect(room).toContain('peersRef.current.forEach((pc) =>')
  expect(room).toContain('if (leftRef.current) return')
  // The parent view closes in the same teardown tick; a hanging leave
  // request is fire-and-forget and is never awaited before onLeave.
  const teardown = room.slice(room.indexOf('const teardownRoom'), room.indexOf('const startPolling'))
  expect(teardown).not.toContain('await fetch(roomUrl')
  expect(teardown.indexOf('onLeave?.()')).toBeGreaterThan(teardown.indexOf("getTracks().forEach((t) => t.stop())"))
  expect(teardown).toContain('void fetch(roomUrl')
  // Late peer/video/join callbacks cannot revive state after teardown.
  expect(room).toContain('pc.onconnectionstatechange = () => {\n        if (leftRef.current || peersRef.current.get(remotePeerId) !== pc) return')
  expect(room).toContain('if (cancelled || leftRef.current || streamRef.current !== media.stream) return')
  expect(room).toContain('if (cancelled || leftRef.current) {')
  expect(room).toContain('detailsHidden')

  expect(entry).toContain('viewerUserId: user.id')
  expect(invite).toContain('const storeUserId = useAppStore((s) => s.user?.id)')
  expect(invite).toContain('meetingIdentityChanged(previousUserId, storeUserId)')
  expect(invite).toContain('decideMeetingViewerIdentity(')
  expect(invite).toContain('verifiedViewerIdRef.current')
  expect(invite).toContain('setDetailsAuthorized(false)')
  expect(invite).toContain('detailsAuthorized && !failed')
  expect(invite).toContain('detailsHidden={!detailsAuthorized || failed}')
  expect(invite).toContain('if (inRoom && roomEligible) {')
  expect(invite).not.toContain('if (inRoom && !roomEligible) {')
  expect(invite).not.toContain('failed && !data')
  expect(invite).not.toContain('تبقى تفاصيل الاجتماع والملاحظات المصرّح بها مقروءة')
  expect(invite).toContain('setRevealedPasscode(null)')
  expect(invite).toContain('setJoinedExternal(false)')
  expect(invite).toContain('setHeadingToCampus(false)')
  expect(invite).toContain('setSeated(false)')
  expect(invite).toContain("clearMeetingEntryState('unverified', { preserveRoom: true })")
  expect(invite).toContain('loadSequenceRef.current.isCurrent(request)')
  expect(invite).toContain('joinSequenceRef.current.isCurrent(joinRequest)')
})
