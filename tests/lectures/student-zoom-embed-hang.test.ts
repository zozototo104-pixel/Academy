import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 2026-11-13: the student Zoom embed hangs on a white dialog — join returns
// 200 with zoomSdk, the dialog opens, but no source.zoom.us request ever
// fires and no error ever appears. Two proven defects: (1) the start effect
// returns once when the Portal hall element is not ready yet and never
// retries; (2) there is no timeout anywhere in the join path. The fix is a
// readiness-gated runner with per-stage status, a 15s timeout, in-platform
// retry and one stage-log POST. The behavioral core is the exported runner
// factory from StudentLectures.tsx; the component stays thin glue (this repo
// has no DOM test infra — component tests are source pins).

mock.module('@/lib/store', () => ({
  api: async () => ({}),
  useAppStore: () => ({ user: null }),
}))
mock.module('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: () => {} }),
}))
mock.module('@/components/aact/LecturePlayer', () => ({
  LecturePlayer: () => null,
}))

const mod: any = await import('@/components/aact/StudentLectures')
const { createZoomEmbedRunner, ZOOM_EMBED_TIMEOUT_MS } = mod

const MEETING = {
  signature: 'sig-SECRET-123',
  sdkKey: 'key-1',
  meetingNumber: '123456789',
  userName: 'طالب',
  password: 'pw-SECRET-9',
}
const MEETING_URL = 'https://zoom.us/j/123456789'
const fakeRoot = { tagName: 'DIV' }

const makeClient = (opts: { init?: (args: any) => any; join?: (args: any) => any } = {}) => {
  const calls: any = { init: [], join: [], leave: 0 }
  const client = {
    init: async (a: any) => {
      calls.init.push(a)
      return opts.init?.(a)
    },
    join: async (a: any) => {
      calls.join.push(a)
      return opts.join?.(a)
    },
    leaveMeeting: () => {
      calls.leave += 1
      return Promise.resolve()
    },
  }
  return { client, calls }
}

let loadedScripts: string[] = []
let statuses: string[] = []
let errors: { stage: string; message: string }[] = []
let reports: { stage: string; message: string }[] = []

beforeEach(() => {
  loadedScripts = []
  statuses = []
  errors = []
  reports = []
})

const baseDeps = (overrides: Record<string, any> = {}) => ({
  meeting: MEETING,
  getRoot: () => fakeRoot,
  loadScript: async (src: string) => {
    loadedScripts.push(src)
  },
  timeoutMs: 5000,
  pollIntervalMs: 5,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  onStatus: (s: string) => {
    statuses.push(s)
  },
  onError: (s: string, m: string) => {
    errors.push({ stage: s, message: m })
  },
  reportStage: (s: string, m: string) => {
    reports.push({ stage: s, message: m })
  },
  ...overrides,
  // The real Component View SDK exposes destroyClient. Keep mocks faithful
  // so production teardown is exercised even in pre-existing runner tests.
  getZoomSdk: () => {
    const sdk = overrides.getZoomSdk?.() ?? { createClient: () => { throw new Error('no client injected') } }
    return { ...sdk, destroyClient: sdk?.destroyClient ?? (() => {}) }
  },
})

describe('zoom embed runner — happy path and stages', () => {
  test('(a) status advances script-load → init → join → joined, and join receives the meeting credentials', async () => {
    const { client, calls } = makeClient()
    const runner = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => ({ createClient: () => client }) }))
    const result = await runner.start()
    expect(result).toBe('joined')
    expect(statuses).toEqual(['preparing', 'script-load', 'init', 'join', 'joined'])
    expect(loadedScripts.length).toBe(7)
    expect(loadedScripts[6]).toContain('zoom-meeting-embedded-6.2.0.min.js')
    expect(calls.init.length).toBe(1)
    expect(calls.init[0].zoomAppRoot).toBe(fakeRoot)
    expect(calls.join.length).toBe(1)
    expect(calls.join[0].meetingNumber).toBe('123456789')
    expect(calls.join[0].signature).toBe('sig-SECRET-123')
    expect(calls.join[0].password).toBe('pw-SECRET-9')
    expect(errors).toEqual([])
    expect(reports).toEqual([])
  })
})

describe('zoom embed runner — the Portal race', () => {
  test('(b) when the hall element is not ready at start, no script loads until it appears — then start runs', async () => {
    let rootChecks = 0
    let firstScriptAtChecks = -1
    const getRoot = () => {
      rootChecks += 1
      return rootChecks <= 3 ? null : fakeRoot
    }
    const loadScript = async (src: string) => {
      if (firstScriptAtChecks === -1) firstScriptAtChecks = rootChecks
      loadedScripts.push(src)
    }
    const { client } = makeClient()
    const runner = createZoomEmbedRunner(
      baseDeps({ getRoot, loadScript, getZoomSdk: () => ({ createClient: () => client }), sleep: () => Promise.resolve() }),
    )
    const joining = runner.start()
    // Status is visible even before the Portal element can be mounted.
    expect(statuses).toEqual(['preparing'])
    const result = await joining
    expect(result).toBe('joined')
    // The first script must load only after the element appeared (4th check).
    expect(firstScriptAtChecks).toBeGreaterThan(3)
    expect(loadedScripts.length).toBe(7)
    expect(errors).toEqual([])
  })
})

describe('zoom embed runner — timeout and retry', () => {
  test('(c) a hung script load fails with stage timeout — and the production timeout is exactly 15 seconds', async () => {
    expect(ZOOM_EMBED_TIMEOUT_MS).toBe(15_000)
    const { client } = makeClient()
    const runner = createZoomEmbedRunner(
      baseDeps({
        loadScript: () => new Promise<void>(() => {}),
        getZoomSdk: () => ({ createClient: () => client }),
        timeoutMs: 40,
      }),
    )
    const result = await runner.start()
    expect(result).toBe('timeout')
    expect(errors.length).toBe(1)
    expect(errors[0].stage).toBe('timeout')
    expect(statuses).toEqual(['preparing', 'script-load'])
    expect(reports.length).toBe(1)
    expect(reports[0].stage).toBe('timeout')
  })

  test('(d) retry after a timeout re-runs the whole sequence in-platform and joins', async () => {
    const hung = createZoomEmbedRunner(
      baseDeps({ loadScript: () => new Promise<void>(() => {}), timeoutMs: 40 }),
    )
    expect(await hung.start()).toBe('timeout')
    expect(errors.length).toBe(1)
    expect(reports.length).toBe(1)
    // Retry: a fresh runner, as the component retry button creates.
    const { client, calls } = makeClient()
    const retry = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => ({ createClient: () => client }) }))
    expect(await retry.start()).toBe('joined')
    expect(calls.join.length).toBe(1)
    // The timed-out run reported once; the retry re-ran every stage.
    expect(statuses).toEqual(['preparing', 'script-load', 'preparing', 'script-load', 'init', 'join', 'joined'])
    expect(errors.length).toBe(1)
    expect(reports.length).toBe(1)
  })

  test('(d2) retry after a fast error also re-runs and joins', async () => {
    const failing = createZoomEmbedRunner(
      baseDeps({ getZoomSdk: () => ({ createClient: () => { throw new Error('no client') } }) }),
    )
    expect(await failing.start()).toBe('failed')
    expect(errors.length).toBe(1)
    expect(errors[0].stage).toBe('init')
    const { client, calls } = makeClient()
    const retry = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => ({ createClient: () => client }) }))
    expect(await retry.start()).toBe('joined')
    expect(calls.join.length).toBe(1)
  })
})

describe('zoom embed runner — stage logging', () => {
  test('(e) on failure the stage log POSTs once to /api/client-error with the stage and no secrets', async () => {
    const fetchCalls: any[] = []
    const origFetch = globalThis.fetch
    globalThis.fetch = (async (url: any, init: any) => {
      fetchCalls.push({ url, init })
      return { ok: true } as any
    }) as any
    try {
      const { client } = makeClient({ init: async () => { throw new Error(`init boom ${MEETING.signature} ${MEETING.password} ${MEETING_URL}`) } })
      // Use the DEFAULT reportStage (no override) so the real fetch path runs.
      const deps: any = baseDeps({ getZoomSdk: () => ({ createClient: () => client }) })
      delete deps.reportStage
      const runner = createZoomEmbedRunner(deps)
      const result = await runner.start()
      expect(result).toBe('failed')
      expect(errors.length).toBe(1)
      expect(errors[0].stage).toBe('init')
      expect(fetchCalls.length).toBe(1)
      expect(fetchCalls[0].url).toBe('/api/client-error')
      expect(fetchCalls[0].init.method).toBe('POST')
      const body = JSON.parse(fetchCalls[0].init.body)
      expect(body.message).toContain('stage=init')
      expect(body.message).toContain('code=INIT_FAILED')
      expect(body.message).not.toContain('init boom')
      expect(body.message).not.toContain('sig-SECRET-123')
      expect(body.message).not.toContain('pw-SECRET-9')
      expect(body.message).not.toContain('zoom.us')
      expect(body.message).not.toContain(MEETING_URL)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe('zoom embed runner — prevent overlapping SDK clients', () => {
  test('a hung join cannot be treated as a completed teardown; late resolution only leaves', async () => {
    let releaseJoin: () => void = () => {}
    const { client, calls } = makeClient({
      join: () => new Promise<void>((resolve) => { releaseJoin = resolve }),
    })
    const runner = createZoomEmbedRunner(baseDeps({
      getZoomSdk: () => ({ createClient: () => client }),
      timeoutMs: 200,
      cleanupWaitMs: 30,
    }))
    expect(await runner.start()).toBe('timeout')
    // No new Zoom client may start while the old join promise is still live.
    expect(await runner.cancel()).toBe(false)
    expect(calls.join.length).toBe(1)
    expect(calls.leave).toBe(0)
    releaseJoin()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(calls.leave).toBe(1)
    expect(statuses).not.toContain('joined')
    expect(reports).toHaveLength(1)
  })

  test('an unresolved init is not mistaken for safe cleanup, and never proceeds to join', async () => {
    let releaseInit: () => void = () => {}
    const { client, calls } = makeClient({
      init: () => new Promise<void>((resolve) => { releaseInit = resolve }),
    })
    const runner = createZoomEmbedRunner(baseDeps({
      getZoomSdk: () => ({ createClient: () => client }),
      timeoutMs: 200,
      cleanupWaitMs: 30,
    }))
    expect(await runner.start()).toBe('timeout')
    expect(await runner.cancel()).toBe(false)
    expect(calls.join.length).toBe(0)
    releaseInit()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(calls.join.length).toBe(0)
    expect(calls.leave).toBe(1)
  })

  test('a rejected leave still permits retry only when destroyClient succeeds', async () => {
    const { client } = makeClient()
    let destroyed = 0
    client.leaveMeeting = async () => { throw new Error('already left') }
    const runner = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => ({
      createClient: () => client,
      destroyClient: () => { destroyed += 1 },
    }) }))
    expect(await runner.start()).toBe('joined')
    // Zoom may have already disconnected this participant. A completed SDK
    // destroy is authoritative; a failed leave by itself must not block rejoin.
    expect(await runner.cancel()).toBe(true)
    expect(destroyed).toBe(1)
  })

  test('cancelling a joined client waits until leaveMeeting finishes', async () => {
    const { client, calls } = makeClient()
    let finishLeave: () => void = () => {}
    const leavePending = new Promise<void>((resolve) => { finishLeave = resolve })
    client.leaveMeeting = () => {
      calls.leave += 1
      return leavePending
    }
    const runner = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => ({ createClient: () => client }) }))
    expect(await runner.start()).toBe('joined')
    let cleanupResult: boolean | undefined
    const stopping = runner.cancel().then((value: boolean) => { cleanupResult = value })
    await Promise.resolve()
    expect(cleanupResult).toBeUndefined()
    finishLeave()
    await stopping
    expect(cleanupResult).toBe(true)
    expect(calls.leave).toBe(1)
  })
})

describe('zoom embed runner — leave and rejoin the same page', () => {
  test('destroys the first SDK client before a second join, without refreshing the page', async () => {
    let active = false
    const order: string[] = []
    const sdk = {
      createClient: () => {
        if (active) throw new Error('Zoom still has a stale Component View client')
        active = true
        const { client } = makeClient()
        const originalLeave = client.leaveMeeting
        client.leaveMeeting = () => {
          order.push('leave')
          return originalLeave()
        }
        return client
      },
      destroyClient: () => {
        order.push('destroy')
        active = false
      },
    }
    const create = () => createZoomEmbedRunner(baseDeps({ getZoomSdk: () => sdk }))
    const first = create()
    expect(await first.start()).toBe('joined')
    expect(await first.cancel()).toBe(true)
    expect(order).toEqual(['leave', 'destroy'])
    const next = create()
    expect(await next.start()).toBe('joined')
    expect(await next.cancel()).toBe(true)
    expect(order).toEqual(['leave', 'destroy', 'leave', 'destroy'])
    expect(errors).toEqual([])
  })

  test('still destroys the SDK when Zoom says the participant already left', async () => {
    let destroyed = 0
    const { client } = makeClient()
    client.leaveMeeting = () => Promise.reject(new Error('already left'))
    const sdk = { createClient: () => client, destroyClient: () => { destroyed += 1 } }
    const runner = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => sdk }))
    expect(await runner.start()).toBe('joined')
    expect(await runner.cancel()).toBe(true)
    expect(destroyed).toBe(1)
  })

  test('failed or missing destroyClient does not authorize a second SDK client', async () => {
    const { client } = makeClient()
    const runner = createZoomEmbedRunner(baseDeps({ getZoomSdk: () => ({
      createClient: () => client,
      destroyClient: () => { throw new Error('SDK teardown rejected') },
    }) }))
    expect(await runner.start()).toBe('joined')
    expect(await runner.cancel()).toBe(false)
  })
})

describe('component wiring (source pins)', () => {
  const src = readFileSync(join(import.meta.dir, '../../src/components/aact/StudentLectures.tsx'), 'utf8')

  test('the old one-shot early return is gone; startup is gated on the runner, not the ref', () => {
    expect(src).not.toContain('if (!embeddedZoom || !zoomRootRef.current) return')
    expect(src).toContain('createZoomEmbedRunner')
    expect(src).toContain('getRoot: () => zoomRootRef.current')
  })

  test('status line renders per stage with a spinner, never a blank area while starting', () => {
    expect(src).toContain('جارٍ تحميل مكتبة Zoom')
    expect(src).toContain('جارٍ تهيئة القاعة')
    expect(src).toContain('جارٍ الانضمام إلى الاجتماع')
    expect(src).toContain('zoomStatus')
    expect(src).toContain("setZoomStatus('preparing')")
  })

  test('retry button re-runs the start in-platform', () => {
    expect(src).toContain('إعادة المحاولة داخل المنصة')
    expect(src).toContain('setZoomAttempt')
    expect(src).toContain('zoomAttempt')
    expect(src).toContain('zoomCleanupRef.current')
    expect(src).toContain('zoomRetryBlocked')
    expect(src).toContain('if (!safeToStart)')
  })

  test('closing the room destroys the Zoom client before removing its Portal root', () => {
    expect(src).toContain('const closeZoomRoom = useCallback(async () => {')
    expect(src).toContain('zoomRunnerRef.current.cancel()')
    expect(src).toContain('await zoomCleanupRef.current')
    expect(src).toContain('setEmbeddedZoom(null)')
    expect(src).toContain('zoomClosingRef.current')
    expect(src).toContain('if (!open) void closeZoomRoom()')
    expect(src).toContain('جارٍ الخروج من القاعة وإغلاق الاتصال')
    expect(src).toContain('await embeddedSdk.destroyClient()')
    const closeAt = src.indexOf('const closeZoomRoom = useCallback(')
    const cleanupAt = src.indexOf('await zoomCleanupRef.current', closeAt)
    const unmountAt = src.indexOf('setEmbeddedZoom(null)', closeAt)
    expect(cleanupAt).toBeLessThan(unmountAt)
  })

  test('production timeout stays exactly 15 seconds', () => {
    expect(src).toContain('ZOOM_EMBED_TIMEOUT_MS = 15_000')
    expect(ZOOM_EMBED_TIMEOUT_MS).toBe(15_000)
  })

  test('Zoom joins and retries stay inside the platform; other providers retain their external join', () => {
    expect(src).toContain('المحاضرة تعمل داخل المنصة. تأكيد الحضور الفعلي من صلاحية المشرف.')
    expect(src).toContain("} else if (zoomInAcademy) {")
    const roomLink = src.slice(src.indexOf('href={`/lecture-room/'), src.indexOf('}>{label}</a>'))
    expect(src).toContain('isAcademyZoom(s) && !disabled')
    expect(roomLink).toContain('href={`/lecture-room/${encodeURIComponent(s.id)}')
    expect(roomLink).toContain('campus && programId ? "?campusProgram=" + encodeURIComponent(programId) : ""')
    expect(roomLink).toContain('preferZoomClientView(navigator')
    expect(roomLink).toContain("matches)) return")
    expect(roomLink.indexOf('event.preventDefault()')).toBeGreaterThan(roomLink.indexOf('matches)) return'))
    expect(roomLink.indexOf('void join(s)')).toBeGreaterThan(roomLink.indexOf('event.preventDefault()'))
    expect(src).toContain("} else {\n          window.open(res.meetingUrl, '_blank', 'noopener')")
    expect(src).not.toContain('href={embeddedZoom?.meetingUrl}')
    expect(src).not.toContain('فتح الرابط الخارجي')
    expect(src).toContain('إعادة المحاولة داخل المنصة')
  })
})
