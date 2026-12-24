import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createMeetingComponentZoomRunner,
  createMeetingJoinLock,
  meetingInviteUsesClientView,
  meetingZoomAudioConnected,
} from '../../src/lib/meeting-zoom-view'

const config = {
  signature: 'fixture-signature',
  sdkKey: 'fixture-key',
  meetingNumber: '123456789',
  userName: 'ضيف',
  password: 'fixture-passcode',
}
const root = { clientWidth: 800, clientHeight: 500 }

function fakeSdk(overrides: Record<string, any> = {}) {
  const calls: any = { init: [], join: [], leave: 0, destroy: 0, listeners: [] }
  const client = {
    init: async (options: any) => { calls.init.push(options); return overrides.init?.(options) },
    join: async (options: any) => { calls.join.push(options); return overrides.join?.(options) },
    leaveMeeting: async () => { calls.leave += 1; return overrides.leave?.() },
    on: (event: string, handler: any) => { calls.listeners.push([event, handler]) },
    getCurrentUser: () => { if (overrides.currentUser instanceof Error) throw overrides.currentUser; return overrides.currentUser ?? { audio: '', muted: true } },
  }
  const sdk = {
    createClient: () => client,
    destroyClient: async () => { calls.destroy += 1; return overrides.destroy?.() },
  }
  return { sdk, client, calls }
}

const runnerDeps = (sdk: any, overrides: Record<string, any> = {}) => ({
  config,
  getRoot: () => root,
  loadScript: async () => {},
  getSdk: () => sdk,
  cleanupWaitMs: 30,
  sleep: () => Promise.resolve(),
  ...overrides,
})

describe('meeting invite Zoom view selection', () => {
  test('phones and tablets use in-Academy Client View for platform and campus alike', () => {
    for (const browser of [
      { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) Mobile Safari' },
      { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) Safari' },
      { userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome' },
      { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari', platform: 'MacIntel', maxTouchPoints: 5 },
    ]) expect(meetingInviteUsesClientView(browser)).toBe(true)
    expect(meetingInviteUsesClientView({ userAgent: 'Unknown', maxTouchPoints: 1 }, true)).toBe(true)
  })

  test('desktop keeps Component View, including touch laptops without coarse pointer', () => {
    for (const browser of [
      { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome', platform: 'Win32', maxTouchPoints: 10 },
      { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari', platform: 'MacIntel', maxTouchPoints: 0 },
      { userAgent: 'Mozilla/5.0 (X11; CrOS x86_64) Chrome', platform: 'Linux x86_64', maxTouchPoints: 10 },
    ]) expect(meetingInviteUsesClientView(browser)).toBe(false)
    expect(meetingInviteUsesClientView({ userAgent: 'Unknown', maxTouchPoints: 0 }, true)).toBe(false)
  })

  test('audio proof accepts only exact computer, never an arbitrary string', () => {
    expect(meetingZoomAudioConnected({ audio: 'computer', muted: true })).toBe(true)
    for (const audio of [
      'phone', 'unknown', 'undefined', 'unsupported', 'random-channel',
      'COMPUTER', ' computer ', '', 'none', 'off', 'disconnected',
      undefined, null, true, 1,
    ]) {
      expect(meetingZoomAudioConnected({ audio, muted: false })).toBe(false)
    }
    expect(meetingZoomAudioConnected({ muted: false })).toBe(false)
    expect(meetingZoomAudioConnected(null)).toBe(false)
  })

  test('join lock is synchronous and reusable only after release', () => {
    const lock = createMeetingJoinLock()
    expect(lock.tryAcquire()).toBe(true)
    expect(lock.tryAcquire()).toBe(false)
    lock.release()
    expect(lock.tryAcquire()).toBe(true)
  })
})

describe('desktop Component View runner lifecycle', () => {
  test('registers participant listeners before one join and reports audio separately', async () => {
    const order: string[] = []
    const audio: boolean[] = []
    const { sdk, calls } = fakeSdk({ currentUser: { audio: 'computer', muted: true } })
    const runner = createMeetingComponentZoomRunner(runnerDeps(sdk, {
      onJoined: () => order.push('joined'),
      onAudioConnected: (connected: boolean) => audio.push(connected),
    }))
    expect(await runner.start()).toBe('joined')
    expect(calls.init).toHaveLength(1)
    expect(calls.join).toEqual([config])
    expect(calls.listeners.map(([event]: any) => event)).toEqual([
      'user-updated', 'user-added', 'connection-change',
    ])
    expect(order).toEqual(['joined'])
    expect(audio).toEqual([true])
    // Participant payloads only trigger a local re-read. Another user's
    // audio, or an unprovable local read, is never local audio proof.
    const update = calls.listeners.find(([event]: any) => event === 'user-updated')[1]
    update({ userId: 99, audio: 'computer', muted: false })
    expect(audio).toEqual([true, true])
    const mutable = fakeSdk({ currentUser: { audio: '', muted: true } })
    const mutableAudio: boolean[] = []
    const mutableRunner = createMeetingComponentZoomRunner(runnerDeps(mutable.sdk, {
      onAudioConnected: (connected: boolean) => mutableAudio.push(connected),
    }))
    expect(await mutableRunner.start()).toBe('joined')
    const mutableUpdate = mutable.calls.listeners.find(([event]: any) => event === 'user-updated')[1]
    mutableUpdate({ userId: 99, audio: 'computer', muted: false })
    expect(mutableAudio).toEqual([false, false])
    expect(await mutableRunner.cancel()).toBe(true)
    expect(await runner.cancel()).toBe(true)
    expect(calls.leave).toBe(1)
    expect(calls.destroy).toBe(1)
  })

  test('cancel during a pending join waits, late join only leaves, and never reports joined', async () => {
    let releaseJoin: () => void = () => {}
    const joined: string[] = []
    const { sdk, calls } = fakeSdk({
      join: () => new Promise<void>((resolve) => { releaseJoin = resolve }),
    })
    const runner = createMeetingComponentZoomRunner(runnerDeps(sdk, {
      onJoined: () => joined.push('joined'),
    }))
    const starting = runner.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls.join).toHaveLength(1)
    expect(await runner.cancel()).toBe(false)
    expect(calls.leave).toBe(0)
    releaseJoin()
    expect(await starting).toBe('cancelled')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(joined).toEqual([])
    expect(calls.leave).toBe(1)
    expect(calls.destroy).toBe(1)
    expect(await runner.cancel()).toBe(true)
  })

  test('cancel during pending init never proceeds to join', async () => {
    let releaseInit: () => void = () => {}
    const { sdk, calls } = fakeSdk({
      init: () => new Promise<void>((resolve) => { releaseInit = resolve }),
    })
    const runner = createMeetingComponentZoomRunner(runnerDeps(sdk))
    const starting = runner.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(await runner.cancel()).toBe(false)
    releaseInit()
    expect(await starting).toBe('cancelled')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(calls.join).toHaveLength(0)
    expect(calls.leave).toBe(1)
    expect(calls.destroy).toBe(1)
  })

  test('leave then re-enter destroys the first client before creating the second', async () => {
    let active = false
    const order: string[] = []
    const sdk = {
      createClient: () => {
        if (active) throw new Error('stale Component View client')
        active = true
        order.push('create')
        return {
          init: async () => {},
          join: async () => { order.push('join') },
          leaveMeeting: async () => { order.push('leave') },
          on: () => {},
          getCurrentUser: () => ({ audio: '' }),
        }
      },
      destroyClient: async () => { order.push('destroy'); active = false },
    }
    const first = createMeetingComponentZoomRunner(runnerDeps(sdk))
    expect(await first.start()).toBe('joined')
    expect(await first.cancel()).toBe(true)
    const second = createMeetingComponentZoomRunner(runnerDeps(sdk))
    expect(await second.start()).toBe('joined')
    expect(await second.cancel()).toBe(true)
    expect(order).toEqual(['create', 'join', 'leave', 'destroy', 'create', 'join', 'leave', 'destroy'])
  })

  test('failed destroy does not authorize another client', async () => {
    const { sdk } = fakeSdk({ destroy: async () => { throw new Error('destroy failed') } })
    const runner = createMeetingComponentZoomRunner(runnerDeps(sdk))
    expect(await runner.start()).toBe('joined')
    expect(await runner.cancel()).toBe(false)
  })
})

test('invite view hides join after Zoom starts, keeps audio guidance, and never offers external Zoom to guests', () => {
  const view = readFileSync(join(import.meta.dir, '../../src/components/aact/MeetingInviteView.tsx'), 'utf8')
  expect(view).toContain('(!zoomConfig && !campusExternalUrl && (!campus || seated))')
  expect(view).toContain('if (!joinLockRef.current.tryAcquire()) return')
  expect(view).toContain('/meetings/claimed/${encodeURIComponent(claimedId)}/room')
  expect(view).toContain('دخول الاجتماع لا يؤكد اتصال الصوت')
  expect(view).toContain('يمكنك البقاء مستمعًا بلا كاميرا أو ميكروفون')
  expect(view).toContain('الكاميرا اختيارية، ورفضها لا يمنع حضورك')
  expect(view).toContain('setZoomAudioConnected(connected); setShowZoomAudioHint(true)')
  const mobile = readFileSync(join(import.meta.dir, '../../public/meeting-room-client.js'), 'utf8')
  expect(mobile).not.toContain('navigator.mediaDevices')
  expect(mobile).toContain('getCurrentUser')
  expect(view).not.toContain('12_000')
  expect(view).not.toContain('فتح Zoom في نافذة مستقلة')
  expect(view).not.toContain('meetingInviteUsesExternalZoom')
})
