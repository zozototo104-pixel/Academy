// Zoom Component View is desktop-only. Phones and tablets use the separate
// in-Academy Client View player keyed by the claimed invitation. iPadOS
// Safari can request a desktop UA, so platform + touch points matter too.
export function meetingInviteUsesClientView(
  browser: { userAgent: string; platform?: string; maxTouchPoints?: number },
  coarseTouch = false,
) {
  const ua = browser.userAgent ?? ''
  const touch = (browser.maxTouchPoints ?? 0) > 0
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua)
    || ((/^Mac/i.test(browser.platform ?? '') || /Macintosh/i.test(ua))
      && (browser.maxTouchPoints ?? 0) > 1)
    || (touch && coarseTouch)
}

// Meeting entry is not audio entry. Zoom participant state carries an
// `audio` channel: empty means no audio, while computer/phone means the
// participant actually joined audio. A boolean `muted` alone is not proof:
// Component View can report it before audio has connected.
export function meetingZoomAudioConnected(user: unknown): boolean {
  if (!user || typeof user !== 'object') return false
  const audio = (user as { audio?: unknown }).audio
  if (typeof audio !== 'string') return false
  const channel = audio.trim().toLowerCase()
  return channel !== ''
    && channel !== 'none'
    && channel !== 'off'
    && channel !== 'disconnected'
}

// A synchronous lock, acquired before the first await. React state alone
// cannot stop two taps dispatched before the next render.
export function createMeetingJoinLock() {
  let locked = false
  return {
    tryAcquire() {
      if (locked) return false
      locked = true
      return true
    },
    release() {
      locked = false
    },
    get locked() {
      return locked
    },
  }
}

export type MeetingZoomConfig = {
  signature: string
  sdkKey: string
  meetingNumber: string
  userName: string
  password: string
}

type MeetingComponentZoomDeps = {
  config: MeetingZoomConfig
  campus?: boolean
  getRoot: () => unknown
  loadScript: (src: string) => Promise<void>
  getSdk: () => any
  onJoined?: () => void
  onAudioConnected?: (connected: boolean) => void
  onDisconnect?: () => void
  onError?: (message: string) => void
  cleanupWaitMs?: number
  pollIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
}

const COMPONENT_VENDOR_SCRIPTS = ['react', 'react-dom', 'redux', 'redux-thunk', 'react-redux', 'lodash']

// Desktop Component View lifecycle for one invitation attempt.
//
// The important invariant is that a second client is never created while an
// earlier init/join is still settling or while leave/destroy is unfinished.
// Cancellation therefore waits for the pending SDK operation, then leaves and
// destroys the singleton. If that cannot be proven within the cleanup wait,
// cancel() returns false and the caller must keep rejoin blocked (reload)
// instead of replacing the config and racing the old client.
export function createMeetingComponentZoomRunner(deps: MeetingComponentZoomDeps) {
  const cleanupWaitMs = deps.cleanupWaitMs ?? 2_500
  const pollIntervalMs = deps.pollIntervalMs ?? 50
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let cancelled = false
  let started = false
  let client: any = null
  let embeddedSdk: any = null
  let pendingOperation: Promise<void> | null = null
  let leavePromise: Promise<boolean> | null = null
  let cleanupPromise: Promise<boolean> | null = null
  let observer: { disconnect: () => void } | undefined

  const leave = (): Promise<boolean> => {
    if (leavePromise) return leavePromise
    observer?.disconnect()
    observer = undefined
    if (!client) return Promise.resolve(true)
    leavePromise = (async () => {
      // destroyClient belongs to ZoomMtgEmbedded, not the meeting client.
      // Without it, a fresh createClient can meet a stale singleton.
      if (typeof embeddedSdk?.destroyClient !== 'function') return false
      try {
        await client.leaveMeeting?.()
      } catch {
        // Already left/ended is fine; destroy is the authoritative cleanup.
      }
      try {
        await embeddedSdk.destroyClient()
        return true
      } catch {
        return false
      }
    })()
    return leavePromise
  }

  const waitForCleanup = async (task: Promise<boolean>): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      return await Promise.race([
        task.catch(() => false),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), cleanupWaitMs) }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const runOperation = async (invoke: () => Promise<unknown>): Promise<void> => {
    const operation = Promise.resolve().then(() => {
      if (!cancelled) return invoke()
      return undefined
    })
    const settled = operation.then(() => {}, () => {})
    pendingOperation = settled
    try {
      await operation
    } finally {
      if (pendingOperation === settled) pendingOperation = null
    }
  }

  const reportAudio = () => {
    if (cancelled || !client?.getCurrentUser) return
    try {
      deps.onAudioConnected?.(meetingZoomAudioConnected(client.getCurrentUser()))
    } catch {
      // Unprovable local state is not connected state; never break meeting.
      deps.onAudioConnected?.(false)
    }
  }

  const start = async (): Promise<'joined' | 'cancelled' | 'failed'> => {
    if (started) return cancelled ? 'cancelled' : 'failed'
    started = true
    try {
      let root: unknown = deps.getRoot()
      while (!root) {
        if (cancelled) return 'cancelled'
        await sleep(pollIntervalMs)
        root = deps.getRoot()
      }
      const version = '6.2.0'
      for (const name of COMPONENT_VENDOR_SCRIPTS) {
        if (cancelled) return 'cancelled'
        await deps.loadScript(`https://source.zoom.us/${version}/lib/vendor/${name}.min.js`)
      }
      if (cancelled) return 'cancelled'
      await deps.loadScript(`https://source.zoom.us/zoom-meeting-embedded-${version}.min.js`)
      if (cancelled) return 'cancelled'
      const sdk = deps.getSdk()
      if (!sdk?.createClient) throw new Error('ZOOM_SDK_UNAVAILABLE')
      embeddedSdk = sdk
      client = sdk.createClient()
      const rootElement = root as { clientWidth?: number; clientHeight?: number }
      const size = () => ({ width: rootElement.clientWidth, height: rootElement.clientHeight })
      const video = () => ({ isResizable: false, viewSizes: { default: size(), ribbon: size() } })
      await runOperation(() => client.init({
        zoomAppRoot: root,
        language: 'en-US',
        patchJsMedia: true,
        leaveOnPageUnload: true,
        ...(deps.campus ? { customize: { video: video() } } : {}),
      }))
      if (cancelled) {
        void leave()
        return 'cancelled'
      }
      // Participant listeners are registered before join so the first audio
      // transition cannot be missed. Payloads are only a signal; the SDK's
      // own current-user state is re-read for the audio decision.
      client.on?.('user-updated', reportAudio)
      client.on?.('user-added', reportAudio)
      client.on?.('connection-change', (change: { state?: string }) => {
        if (!cancelled && (change.state === 'Closed' || change.state === 'Fail')) {
          deps.onDisconnect?.()
        }
      })
      await runOperation(() => client.join(deps.config))
      if (cancelled) {
        void leave()
        return 'cancelled'
      }
      if (deps.campus && client.updateVideoOptions && typeof ResizeObserver !== 'undefined') {
        const resizeObserver = new ResizeObserver(() => {
          if (!cancelled && rootElement.clientWidth && rootElement.clientHeight) {
            void Promise.resolve().then(() => client.updateVideoOptions(video())).catch(() => {})
          }
        })
        observer = resizeObserver
        resizeObserver.observe(root as Element)
      }
      deps.onJoined?.()
      reportAudio()
      return 'joined'
    } catch {
      if (cancelled) return 'cancelled'
      deps.onError?.('تعذّر تشغيل Zoom داخل الأكاديمية. تحقق من الاتصال وحاول مجددًا.')
      return 'failed'
    }
  }

  const cancel = (): Promise<boolean> => {
    if (cleanupPromise) return cleanupPromise
    cancelled = true
    const run = (async () => {
      const inFlight = pendingOperation
      if (inFlight && !(await waitForCleanup(inFlight.then(() => true)))) return false
      return waitForCleanup(leave())
    })()
    cleanupPromise = run
    void run.then((safe) => {
      // A timed-out cleanup may still finish later. Let a later cancel
      // recheck that proof instead of caching false forever.
      if (!safe && cleanupPromise === run) cleanupPromise = null
    })
    return run
  }

  return { start, cancel }
}
