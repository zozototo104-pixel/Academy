'use client'

import {useLectureSeat} from '../campus/useLectureSeat'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, useAppStore } from '@/lib/store'
import type { StudentAttendanceStatus } from '@/lib/lectures/student'
import { canExportLectureCalendar } from '@/lib/lectures/ics'
import { preferZoomClientView } from '@/lib/lectures/zoom-room'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { LecturePlayer } from '@/components/aact/LecturePlayer'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AlarmClock,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  User,
  Video,
  XCircle,
} from 'lucide-react'

type PublicSession = {
  id: string
  title: string
  description: string | null
  programTitle: string | null
  supervisorName: string | null
  startsAt: string
  endsAt: string
  deliveryMode: string
  provider: string
  zoomInAcademy?: boolean
  status: string
  canJoin: boolean
  externalZoomBlocked?: boolean
  myAttendance?: StudentAttendanceStatus
  joinOpensAt: string
}

type VideoItem = {
  id: string
  title: string
  description: string | null
  source: string
  embedId: string | null
  thumbnailUrl: string | null
  durationSec: number | null
  programId?: string | null
  unitId?: string | null
  progress: { positionSec: number; watchedPercent: number; completedAt: string | null } | null
}

type WatchDescriptor = {
  kind: 'file' | 'embed' | 'external'
  url?: string | null
  source?: string
  provider?: string | null
  embedId?: string | null
  embedUrl?: string | null
  mimeType?: string | null
  expiresInSec?: number
  resumePositionSec?: number
}

const STATUS_META: Record<string, { label: string; className: string }> = {
  SCHEDULED: { label: 'قادمة', className: 'bg-blue-100 text-blue-800' },
  LIVE: { label: 'جارية الآن', className: 'bg-green-100 text-green-800' },
  ENDED: { label: 'منتهية', className: 'bg-slate-100 text-slate-600' },
  CANCELLED: { label: 'ملغاة', className: 'bg-red-100 text-red-700' },
  RESCHEDULED: { label: 'مؤجلة', className: 'bg-amber-100 text-amber-800' },
}

function localStatus(s: PublicSession, now: number): string {
  if (s.status === 'CANCELLED' || s.status === 'RESCHEDULED') return s.status
  const start = new Date(s.startsAt).getTime()
  const end = new Date(s.endsAt).getTime()
  if (now < start) return 'SCHEDULED'
  if (now <= end) return 'LIVE'
  return 'ENDED'
}

function isAcademyZoom(s: PublicSession): boolean {
  return s.zoomInAcademy === true || s.provider === 'ZOOM'
}

function localCanJoin(s: PublicSession, now: number): boolean {
  if (s.externalZoomBlocked || s.deliveryMode !== 'EXTERNAL_LINK' || s.status === 'CANCELLED' || s.status === 'RESCHEDULED') return false
  return now >= new Date(s.joinOpensAt).getTime() && now <= new Date(s.endsAt).getTime()
}

function fmtWhen(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ar', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso))
  } catch {
    return iso
  }
}

function fmtDuration(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function fmtCountdown(ms: number): string {
  if (ms <= 0) return 'الآن'
  const totalSec = Math.floor(ms / 1000)
  const days = Math.floor(totalSec / 86400)
  const rest = totalSec % 86400
  const clock = fmtDuration(rest)
  return days > 0 ? `${days} يوم و ${clock}` : clock
}

// Zoom embed startup for the student hall (2026-11-13): the old effect
// returned once when the Portal hall element was not ready yet and never
// retried, and there was no timeout anywhere — a hung load left the dialog
// white forever with no error. The runner below waits for the hall element,
// reports the stage, races the whole sequence against a 15s watchdog, and
// reports the failing stage once so the real cause lands in server logs.
export const ZOOM_EMBED_TIMEOUT_MS = 15_000
const ZOOM_EMBED_SCRIPT_VERSION = '6.2.0'
const ZOOM_EMBED_VENDOR_SCRIPTS = ['react', 'react-dom', 'redux', 'redux-thunk', 'react-redux', 'lodash']

export type ZoomEmbedStage = 'preparing' | 'script-load' | 'init' | 'join' | 'joined' | 'timeout'
export type ZoomEmbedOutcome = 'joined' | 'failed' | 'timeout' | 'cancelled'

export const ZOOM_EMBED_STAGE_LABELS: Record<ZoomEmbedStage, string> = {
  preparing: 'جارٍ تجهيز القاعة…',
  'script-load': 'جارٍ تحميل مكتبة Zoom…',
  init: 'جارٍ تهيئة القاعة…',
  join: 'جارٍ الانضمام إلى الاجتماع…',
  joined: 'تم الانضمام إلى المحاضرة',
  timeout: 'انتهت مهلة الاتصال بالقاعة…',
}

export type ZoomEmbedMeeting = {
  signature: string
  sdkKey: string
  meetingNumber: string
  userName: string
  password: string
}

export type ZoomEmbedRunnerDeps = {
  meeting: ZoomEmbedMeeting
  getRoot: () => unknown
  loadScript?: (src: string) => Promise<void>
  getZoomSdk?: () => any
  createZoomClient?: (sdk: any) => any
  timeoutMs?: number
  pollIntervalMs?: number
  cleanupWaitMs?: number
  sleep?: (ms: number) => Promise<void>
  onDisconnect?: () => void
  onStatus?: (stage: ZoomEmbedStage) => void
  onError?: (stage: ZoomEmbedStage, message: string) => void
  reportStage?: (stage: ZoomEmbedStage, message: string) => void
}

function loadZoomScript(src: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-zoom-src="' + src + '"]')
    if (existing?.dataset.loaded === 'true') { resolve(); return }
    if (existing) { existing.addEventListener('load', () => resolve(), { once: true }); existing.addEventListener('error', () => reject(new Error('تعذّر تحميل Zoom')), { once: true }); return }
    const script = document.createElement('script')
    script.src = src
    script.dataset.zoomSrc = src
    script.onload = () => { script.dataset.loaded = 'true'; resolve() }
    script.onerror = () => { script.remove(); reject(new Error('تعذّر تحميل Zoom')) }
    document.head.appendChild(script)
  })
}

function reportZoomEmbedStage(stage: ZoomEmbedStage, message: string) {
  // Only allowlisted stage + fixed diagnostic code reach Vercel logs.
  // Never forward raw Zoom SDK error messages: they may contain credentials.
  // Mirrors the crash-report POST in src/app/error.tsx.
  try {
    const payload = JSON.stringify({ message: `[zoom-embed] stage=${stage}: ${message}` })
    fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload }).catch(() => {})
  } catch {
    // Reporting must never break the join flow.
  }
}

export function createZoomEmbedRunner(deps: ZoomEmbedRunnerDeps): { start: () => Promise<ZoomEmbedOutcome>; cancel: () => Promise<boolean> } {
  const {
    meeting,
    getRoot,
    loadScript = loadZoomScript,
    getZoomSdk = () => (globalThis as any).window?.ZoomMtgEmbedded ?? (globalThis as any).ZoomMtgEmbedded,
    createZoomClient = (sdk: any) => sdk.createClient(),
    timeoutMs = ZOOM_EMBED_TIMEOUT_MS,
    pollIntervalMs = 50,
    cleanupWaitMs = 2_500,
    sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    onStatus,
    onError,
    reportStage = reportZoomEmbedStage,
  } = deps
  let cancelled = false
  let finished = false
  let client: any = null
  let embeddedSdk: any = null
  let watchdog: ReturnType<typeof setTimeout> | null = null
  let cancelResolve: ((outcome: ZoomEmbedOutcome) => void) | null = null
  let pendingSdkOperation: Promise<void> | null = null
  let cleanupPromise: Promise<boolean> | null = null
  let leavePromise: Promise<boolean> | null = null

  const leave = (): Promise<boolean> => {
    if (leavePromise) return leavePromise
    if (!client) return Promise.resolve(true)
    leavePromise = (async () => {
      // Zoom Meeting SDK Component View owns destroyClient on ZoomMtgEmbedded,
      // not on the meeting client. A new createClient after leaveMeeting alone
      // can leave a stale singleton and break rejoining without a page reload.
      if (typeof embeddedSdk?.destroyClient !== 'function') return false
      try {
        await client.leaveMeeting?.()
      } catch {
        // The meeting may already have ended or removed the participant.
        // Still destroy the SDK client so the next attempt starts clean.
      }
      try {
        await embeddedSdk.destroyClient()
        return true
      } catch {
        // Never start a second client when destroyClient could not complete.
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
  const runSdkOperation = async (invoke: () => Promise<unknown>): Promise<void> => {
    const operation = Promise.resolve().then(() => { if (!cancelled) return invoke() })
    // Track eventual settlement even if the 15s watchdog wins the startup race.
    const settled = operation.then(() => {}, () => {})
    pendingSdkOperation = settled
    try {
      await operation
    } finally {
      if (pendingSdkOperation === settled) pendingSdkOperation = null
    }
  }
  const fail = (stage: ZoomEmbedStage) => {
    if (finished) return
    finished = true
    // Zoom error text is untrusted: do not expose it to students or server logs.
    const messages: Record<ZoomEmbedStage, string> = {
      preparing: 'تعذّر تجهيز القاعة. حاول مجددًا.',
      'script-load': 'تعذّر تحميل مكتبة Zoom. تحقق من الاتصال وحاول مجددًا.',
      init: 'تعذّر تهيئة قاعة Zoom. حاول مجددًا.',
      join: 'تعذّر الانضمام إلى اجتماع Zoom. حاول مجددًا.',
      joined: 'تعذّر إكمال الاتصال بقاعة Zoom.',
      timeout: 'تعذّر الاتصال بالقاعة خلال 15 ثانية — تحقق من اتصالك وحاول مجددًا.',
    }
    onError?.(stage, messages[stage])
    reportStage?.(stage, `code=${stage.toUpperCase().replace('-', '_')}_FAILED`)
  }
  const clearWatchdog = () => {
    if (watchdog) { clearTimeout(watchdog); watchdog = null }
  }

  const start = async (): Promise<ZoomEmbedOutcome> => {
    onStatus?.('preparing')
    const cancelPromise = new Promise<ZoomEmbedOutcome>((resolve) => { cancelResolve = resolve })
    const watchdogPromise = new Promise<ZoomEmbedOutcome>((resolve) => {
      watchdog = setTimeout(() => {
        cancelled = true
        resolve('timeout')
      }, timeoutMs)
    })
    const work = (async (): Promise<ZoomEmbedOutcome> => {
      let stage: ZoomEmbedStage = 'script-load'
      try {
        // Readiness gate: the hall element lives in a Portal and may not
        // exist yet when the dialog opens — wait for it instead of
        // returning once and never retrying.
        let root: unknown = getRoot()
        while (!root) {
          if (cancelled) return 'cancelled'
          await sleep(pollIntervalMs)
          root = getRoot()
        }
        if (cancelled) return 'cancelled'
        onStatus?.('script-load')
        for (const name of ZOOM_EMBED_VENDOR_SCRIPTS) {
          if (cancelled) return 'cancelled'
          await loadScript(`https://source.zoom.us/${ZOOM_EMBED_SCRIPT_VERSION}/lib/vendor/${name}.min.js`)
        }
        if (cancelled) return 'cancelled'
        await loadScript(`https://source.zoom.us/zoom-meeting-embedded-${ZOOM_EMBED_SCRIPT_VERSION}.min.js`)
        if (cancelled) return 'cancelled'
        stage = 'init'
        onStatus?.('init')
        const sdk = getZoomSdk()
        if (!sdk?.createClient) throw new Error('مكتبة Zoom غير متاحة')
        embeddedSdk = sdk
        client = createZoomClient(sdk)
        await runSdkOperation(() => client.init({ zoomAppRoot: root, language: 'en-US', patchJsMedia: true, leaveOnPageUnload: true }))
        if (cancelled) { void leave(); return 'cancelled' }
        stage = 'join'
        onStatus?.('join')
        await runSdkOperation(() => client.join({
          signature: meeting.signature, sdkKey: meeting.sdkKey,
          meetingNumber: meeting.meetingNumber, userName: meeting.userName,
          password: meeting.password,
        }))
        if (cancelled) { void leave(); return 'cancelled' }
        finished = true
        clearWatchdog()
        client.on?.('connection-change', (event: {state?:string}) => {
          if(!cancelled && (event.state==='Closed'||event.state==='Fail'))deps.onDisconnect?.()
        })
        onStatus?.('joined')
        return 'joined'
      } catch {
        if (cancelled) return 'cancelled'
        fail(stage)
        return 'failed'
      }
    })()
    const outcome = await Promise.race([work, watchdogPromise, cancelPromise])
    if (outcome === 'timeout') {
      fail('timeout')
      void cancel()
    }
    clearWatchdog()
    return outcome
  }

  const cancel = (): Promise<boolean> => {
    if (cleanupPromise) return cleanupPromise
    cancelled = true
    clearWatchdog()
    cancelResolve?.('cancelled')
    cleanupPromise = (async () => {
      // If an SDK call still runs, do not start a second client on the same hall.
      // A permanently hung call yields false: the UI instructs the student to reload.
      const inFlight = pendingSdkOperation
      if (inFlight && !(await waitForCleanup(inFlight.then(() => true)))) return false
      return waitForCleanup(leave())
    })()
    return cleanupPromise
  }

  return { start, cancel }
}

type CampusLectureView = {
  view: 'meetings' | 'recordings'
  renderExternalMeeting?: (join: ReactNode) => ReactNode
  help?: ReactNode
  renderRecording?: (player: ReactNode, videoId: string, unitId?: string) => ReactNode
}

export function StudentLectures({ programId, campus }: { programId?: string; campus?: CampusLectureView } = {}) {
  const { toast } = useToast()
  const user = useAppStore((s) => s.user)
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sessions, setSessions] = useState<PublicSession[]>([])
  const [videos, setVideos] = useState<VideoItem[]>([])
  const [joiningId, setJoiningId] = useState<string | null>(null)
  const [embeddedZoom, setEmbeddedZoom] = useState<null | {
    title: string
    meetingUrl: string
    signature: string
    sdkKey: string
    meetingNumber: string
    userName: string
    password: string
  }>(null)
  const [zoomError, setZoomError] = useState<string | null>(null)
  const [zoomStatus, setZoomStatus] = useState<ZoomEmbedStage | null>(null)
  const [seatSession,setSeatSession]=useState('')
  const [externalSeat,setExternalSeat]=useState<{id:string;win:Window}>()
  useLectureSeat(embeddedZoom && zoomStatus==='joined'?seatSession:externalSeat?.id||'',!!embeddedZoom,externalSeat?.win)
  const [zoomAttempt, setZoomAttempt] = useState(0)
  const [zoomRetryBlocked, setZoomRetryBlocked] = useState(false)
  const [zoomClosing, setZoomClosing] = useState(false)
  const zoomClosingRef = useRef(false)
  const joiningRef = useRef(false)
  const zoomRunnerRef = useRef<ReturnType<typeof createZoomEmbedRunner> | null>(null)
  const zoomCleanupRef = useRef<Promise<boolean>>(Promise.resolve(true))
  const zoomRootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!embeddedZoom) return
    const runner = createZoomEmbedRunner({
      meeting: {
        signature: embeddedZoom.signature,
        sdkKey: embeddedZoom.sdkKey,
        meetingNumber: embeddedZoom.meetingNumber,
        userName: embeddedZoom.userName,
        password: embeddedZoom.password,
      },
      getRoot: () => zoomRootRef.current,
      onStatus: (stage) => setZoomStatus(stage),
      onDisconnect: () => setZoomStatus(null),
      onError: (_stage, message) => {
        setZoomError(message)
        setZoomStatus(null)
      },
    })
    zoomRunnerRef.current = runner
    let disposed = false
    let started = false
    // Wait for the previous SDK client's async leave before starting a new one.
    // If Zoom never settles the old init/join, do not risk two active clients.
    void zoomCleanupRef.current.then(async (safeToStart) => {
      if (disposed) return
      if (!safeToStart) {
        setZoomRetryBlocked(true)
        setZoomStatus(null)
        setZoomError('لم ينتهِ اتصال Zoom السابق بأمان. أغلق القاعة وحدّث الصفحة قبل إعادة الدخول.')
        return
      }
      started = true
      await runner.start()
    }).catch(() => {
      if (!disposed) {
        setZoomRetryBlocked(true)
        setZoomStatus(null)
        setZoomError('تعذّر التأكد من إغلاق اتصال Zoom السابق. أغلق القاعة وحدّث الصفحة.')
      }
    })
    return () => {
      disposed = true
      if (zoomRunnerRef.current === runner) zoomRunnerRef.current = null
      if (started) zoomCleanupRef.current = runner.cancel()
    }
  }, [embeddedZoom, zoomAttempt])

  const closeZoomRoom = useCallback(async () => {
    if (zoomClosingRef.current) return
    zoomClosingRef.current = true
    setZoomClosing(true)
    try {
      // Keep the Portal root mounted while Zoom leaves and destroys the client.
      // A normal Dialog unmount removes this node before effect cleanup runs.
      if (zoomRunnerRef.current) zoomCleanupRef.current = zoomRunnerRef.current.cancel()
      await zoomCleanupRef.current
    } finally {
      setEmbeddedZoom(null)
      setZoomError(null)
      setZoomStatus(null)
      setZoomClosing(false)
      zoomClosingRef.current = false
    }
  }, [])
  const [now, setNow] = useState(() => Date.now())
  const [activeWatch, setActiveWatch] = useState<{ video: VideoItem; watch: WatchDescriptor } | null>(null)
  const board = useRef<HTMLElement>(null)
  const videoIndex = videos.findIndex(v => v.id === activeWatch?.video.id)
  useEffect(() => {
    if (activeWatch && board.current) board.current.focus()
  }, [activeWatch])
  const [openingVideoId, setOpeningVideoId] = useState<string | null>(null)
  const [externalRecording, setExternalRecording] = useState(false)
  const [recordingError, setRecordingError] = useState('')
  const watchRequestRef = useRef(0)

  const fetchAll = useCallback(async () => {
    const query = programId ? '?programId=' + encodeURIComponent(programId) : ''
    const recordings = () => api<{ videos: VideoItem[] }>('/api/my/lecture-videos' + query)
    if (campus?.view === 'recordings') return { sessions: [], videos: (await recordings()).videos || [] }
    if (campus?.view === 'meetings') {
      return { sessions: (await api<{ sessions: PublicSession[] }>('/api/my/lectures' + query)).sessions || [], videos: [] }
    }
    const [lec, vid] = await Promise.all([
      api<{ sessions: PublicSession[] }>('/api/my/lectures' + query),
      recordings().catch(() => ({ videos: [] as VideoItem[] })),
    ])
    return { sessions: lec.sessions || [], videos: vid.videos || [] }
  }, [campus?.view, programId])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await fetchAll()
      setSessions(data.sessions)
      setVideos(data.videos)
      setUnavailable(false)
      setError(null)
    } catch (e: any) {
      if (e?.status === 404) setUnavailable(true)
      else setError('تعذر تحميل المحاضرات. تحقق من اتصالك وحاول مجددًا.')
    } finally {
      setLoading(false)
    }
  }, [fetchAll])

  const refreshSilently = useCallback(() => {
    fetchAll()
      .then((data) => {
        setSessions(data.sessions)
        setVideos(data.videos)
      })
      .catch(() => {})
  }, [fetchAll])

  useEffect(() => {
    let cancelled = false
    fetchAll()
      .then((data) => {
        if (cancelled) return
        setSessions(data.sessions)
        setVideos(data.videos)
        setLoading(false)
      })
      .catch((e: any) => {
        if (cancelled) return
        if (e?.status === 404) setUnavailable(true)
        else setError('تعذر تحميل المحاضرات. تحقق من اتصالك وحاول مجددًا.')
        setLoading(false)
      })
    const refresh = setInterval(refreshSilently, 60_000)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      cancelled = true
      clearInterval(refresh)
      clearInterval(tick)
    }
  }, [fetchAll, refreshSilently])

  const join = useCallback(
    async (s: PublicSession) => {
      if (joiningRef.current || embeddedZoom || zoomClosingRef.current) return
      const zoomInAcademy = isAcademyZoom(s)
      const externalZoom = s.provider === 'ZOOM_EXTERNAL'
      // Open during the click, before awaiting authorization, so mobile browsers
      // do not block it. The opener is removed before loading any external page.
      const externalTab = externalZoom ? window.open('about:blank', '_blank') : null
      if (externalZoom && !externalTab) {
        toast({ title: 'لم يُفتح تبويب Zoom', description: 'اسمح بفتح التبويبات الجديدة ثم أعد المحاولة.', variant: 'destructive' })
        return
      }
      if (externalTab) externalTab.opener = null
      joiningRef.current = true
      setJoiningId(s.id)
      try {
        const res = await api<{
          meetingUrl: string
          provider?: string
          meetingPasscode?: string | null
          zoomSdk?: { signature: string; sdkKey: string; meetingNumber: string; userName: string; password: string }
        }>(
          `/api/my/lectures/${s.id}/join`,
          { method: 'POST' },
        )
        if (externalTab) {
          if (res.provider !== 'ZOOM_EXTERNAL' || !res.meetingUrl) throw new Error('تغيّر إعداد اللقاء. حدّث الصفحة وحاول مجددًا.')
          if (externalTab.closed) throw new Error('تم إغلاق تبويب Zoom. اضغط للانضمام مجددًا.')
          externalTab.location.replace(res.meetingUrl)
          setExternalSeat({id:s.id,win:externalTab})
          refreshSilently()
          toast({ title: 'فُتح Zoom في تبويب جديد', description: res.meetingPasscode ? `رمز الدخول: ${res.meetingPasscode}` : 'المشرف يؤكد الحضور الفعلي.' })
        } else if (res.provider === 'ZOOM_EXTERNAL') {
          throw new Error('تغيّر إعداد اللقاء. حدّث الصفحة وحاول مجددًا.')
        } else if (res.zoomSdk) {
          setZoomRetryBlocked(false)
          setZoomError(null)
          setZoomStatus('preparing')
          setSeatSession(s.id)
          setExternalSeat(undefined)
          setEmbeddedZoom({ title: s.title, meetingUrl: res.meetingUrl, ...res.zoomSdk })
          refreshSilently()
        } else if (zoomInAcademy) {
          toast({ title: 'تعذر الانضمام', description: 'قاعة Zoom داخل الأكاديمية غير متاحة حاليًا. تواصل مع إدارة الأكاديمية.', variant: 'destructive' })
        } else {
          window.open(res.meetingUrl, '_blank', 'noopener')
          refreshSilently()
          toast({
            title: 'تم تسجيل محاولة دخولك إلى المحاضرة',
            description: res.meetingPasscode ? `رمز الدخول: ${res.meetingPasscode}` : 'محاولة الدخول وحدها لا تثبت الحضور؛ المشرف يؤكد الحضور الفعلي.',
          })
        }
      } catch (e: any) {
        externalTab?.close()
        toast({ title: 'تعذر الانضمام', description: e?.message || 'فشل الدخول لا يسجّل حضورًا رسميًا. حاول مجددًا بعد قليل.', variant: 'destructive' })
      } finally {
        joiningRef.current = false
        setJoiningId(null)
      }
    },
    [toast, refreshSilently, embeddedZoom],
  )

  const saveProgress = useCallback(async (videoId: string, positionSec: number, watchedPercent: number) => {
    try {
      await api(`/api/my/lecture-videos/${videoId}/progress`, {
        method: 'PUT',
        body: JSON.stringify({ positionSec: Math.floor(positionSec), watchedPercent: Math.floor(watchedPercent) }),
      })
    } catch {
      // حفظ التقدم أفضل جهد ممكن؛ فشله لا يقاطع المشاهدة
    }
  }, [])

  const openVideo = useCallback(
    async (video: VideoItem) => {
      const requestId = ++watchRequestRef.current
      setOpeningVideoId(video.id)
      if (campus) {
        setExternalRecording(false)
        setRecordingError('')
        setActiveWatch(null)
      }
      try {
        const watch = await api<WatchDescriptor>(`/api/my/lecture-videos/${video.id}/watch`, { method: 'POST' })
        if (requestId !== watchRequestRef.current) return
        if (watch.kind === 'external') {
          if (campus) setExternalRecording(true)
          else if (watch.url) window.open(watch.url, '_blank', 'noopener')
          return
        }
        setActiveWatch({ video, watch })
      } catch (e: any) {
        if (requestId === watchRequestRef.current) {
          if (campus) setRecordingError(e?.message || 'تعذّر فتح التسجيل. اختره مجددًا لإعادة المحاولة.')
          else toast({ title: 'تعذر فتح الفيديو', description: e?.message || 'حاول مجددًا', variant: 'destructive' })
        }
      } finally {
        if (requestId === watchRequestRef.current) setOpeningVideoId(null)
      }
    },
    [campus, toast],
  )

  const markWatched = useCallback(
    async (video: VideoItem) => {
      await saveProgress(video.id, video.durationSec ?? video.progress?.positionSec ?? 0, 100)
      toast({ title: 'تم تسجيل إتمام المشاهدة' })
      refreshSilently()
    },
    [saveProgress, toast, refreshSilently],
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" /> جارٍ تحميل المحاضرات...
      </div>
    )
  }
  if (unavailable) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-slate-500">المحاضرات غير متاحة لبرامجك حاليًا.</CardContent>
      </Card>
    )
  }
  if (error) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
          <XCircle className="h-8 w-8 text-red-400" />
          <p className="text-slate-600">{error}</p>
          <Button variant="outline" onClick={() => void load()}>
            <RefreshCw className="ml-1 h-4 w-4" /> حاول مجددًا
          </Button>
        </CardContent>
      </Card>
    )
  }

  const upcoming = sessions.filter((s) => {
    const st = localStatus(s, now)
    return st === 'SCHEDULED' || st === 'LIVE' || st === 'RESCHEDULED'
  })
  const past = sessions
    .filter((s) => {
      const st = localStatus(s, now)
      return st === 'ENDED' || st === 'CANCELLED'
    })
    .reverse()
  const next = upcoming.find((s) => localStatus(s, now) !== 'RESCHEDULED') ?? null
  const nextStatus = next ? localStatus(next, now) : null
  const nextCanJoin = next ? localCanJoin(next, now) : false

  const attendanceSessions = sessions.filter(s => s.status !== 'CANCELLED' && s.status !== 'RESCHEDULED')
  const present = attendanceSessions.filter(s => s.myAttendance === 'PRESENT').length
  const absent = attendanceSessions.filter(s => s.myAttendance === 'ABSENT').length

  const joinButton = (s: PublicSession, big = false) => {
    if (s.externalZoomBlocked) return <span className="text-xs text-slate-500">الانضمام عبر Zoom الخارجي غير مفعّل حاليًا.</span>
    if (s.deliveryMode !== 'EXTERNAL_LINK') {
      return <span className="text-xs text-slate-500">محاضرة مسجلة — تتوفر في التسجيلات</span>
    }
    const can = localCanJoin(s, now)
    const disabled = !can || Boolean(joiningId) || Boolean(embeddedZoom) || zoomClosing
    const size = big ? 'default' : 'sm'
    if (can && campus?.renderExternalMeeting && !isAcademyZoom(s)) {
      return campus.renderExternalMeeting(
        <Button size={size} disabled={disabled} onClick={() => void join(s)}>فتح اللقاء في تبويب جديد ↗</Button>
      )
    }
    const label = <>
      {joiningId === s.id ? <Loader2 className="ml-1 h-4 w-4 animate-spin" /> : <Video className="ml-1 h-4 w-4" />}
      {s.provider === 'ZOOM_EXTERNAL' ? 'انضم عبر Zoom (تبويب جديد)' : 'انضم إلى المحاضرة'}
    </>
    return (
      <div className="flex flex-col items-start gap-1">
        {isAcademyZoom(s) && !disabled ? (
          <Button asChild size={size}>
            <a href={`/lecture-room/${encodeURIComponent(s.id)}${campus && programId ? "?campusProgram=" + encodeURIComponent(programId) : ""}`} onClick={event => {
              // Client View loads a standalone HTML document. Desktop keeps the embedded meeting.
              if (preferZoomClientView(navigator, window.matchMedia('(hover: none) and (pointer: coarse)').matches)) return
              event.preventDefault()
              void join(s)
            }}>{label}</a>
          </Button>
        ) : (
          <Button size={size} disabled={disabled} onClick={() => void join(s)}>{label}</Button>
        )}
        {!can && localStatus(s, now) === 'SCHEDULED' && (
          <span className="flex items-center gap-1 text-[11px] text-slate-500">
            <AlarmClock className="h-3 w-3" /> يفتح الانضمام قبل الموعد بـ 15 دقيقة
          </span>
        )}
      </div>
    )
  }

  const sessionRow = (s: PublicSession) => {
    const st = localStatus(s, now)
    const meta = STATUS_META[st] ?? STATUS_META.SCHEDULED
    return (
      <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 py-3 last:border-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-slate-800">{s.title}</span>
            <Badge className={meta.className}>{meta.label}</Badge>
          </div>
          {st !== 'CANCELLED' && st !== 'RESCHEDULED' && (s.myAttendance || st === 'ENDED' || st === 'LIVE') && (
            <p className="mt-1 text-sm text-slate-700">
              {s.myAttendance === 'PRESENT' ? 'حضور مؤكّد' : s.myAttendance === 'ABSENT' ? 'غياب مؤكّد' : s.myAttendance === 'JOINED' ? 'محاولة انضمام، لم يُؤكّد الحضور' : 'لا يوجد سجل حضور مؤكّد'}
            </p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            <span className="flex items-center gap-1">
              <CalendarDays className="h-3.5 w-3.5" /> {fmtWhen(s.startsAt)}
            </span>
            {s.supervisorName && (
              <span className="flex items-center gap-1">
                <User className="h-3.5 w-3.5" /> {s.supervisorName}
              </span>
            )}
            {s.programTitle && <span>{s.programTitle}</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {canExportLectureCalendar(s.status) && (
            <Button variant="ghost" size="sm" asChild>
              <a href={`/api/my/lectures/${s.id}/ics`} download aria-label="أضف إلى تقويمك" title="أضف إلى تقويمك">
                <CalendarPlus className="h-4 w-4" aria-hidden="true" />
              </a>
            </Button>
          )}
          {(st === 'SCHEDULED' || st === 'LIVE') && joinButton(s)}
        </div>
      </div>
    )
  }

  const recordingPlayer = activeWatch && (
    <>
      <LecturePlayer
        key={activeWatch.video.id}
        descriptor={activeWatch.watch}
        title={activeWatch.video.title}
        watermark={
          user?.name || user?.email
            ? `${user?.name ?? ''}${user?.email ? ` • ${user.email}` : ''}`
            : null
        }
        onProgress={(positionSec, watchedPercent) => {
          void saveProgress(activeWatch.video.id, positionSec, watchedPercent)
        }}
        onEnded={() => void markWatched(activeWatch.video)}
        onRenew={async () => {
          try {
            return await api<WatchDescriptor>(`/api/my/lecture-videos/${activeWatch.video.id}/watch`, {
              method: 'POST',
            })
          } catch {
            return null
          }
        }}
      />
      <div className="flex items-center justify-end">
        <Button variant="outline" size="sm" onClick={() => void markWatched(activeWatch.video)}>
          <CheckCircle2 className="ml-1 h-4 w-4" /> تمت المشاهدة
        </Button>
      </div>
    </>
  )

  return (
    <div className="space-y-6">
      <Dialog open={!!embeddedZoom} onOpenChange={(open) => { if (!open) void closeZoomRoom() }}>
        <DialogContent className="flex h-[90vh] max-w-[96vw] flex-col" dir="rtl">
          <DialogHeader>
            <DialogTitle>{embeddedZoom?.title || 'قاعة المحاضرة'}</DialogTitle>
            <DialogDescription>المحاضرة تعمل داخل المنصة. تأكيد الحضور الفعلي من صلاحية المشرف.</DialogDescription>
          </DialogHeader>
          {zoomClosing && (
            <div className="flex items-center gap-2 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
              <Loader2 className="h-4 w-4 animate-spin" /> جارٍ الخروج من القاعة وإغلاق الاتصال…
            </div>
          )}
          {!zoomClosing && zoomStatus && zoomStatus !== 'joined' && (
            <div className="flex items-center gap-2 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
              <Loader2 className="h-4 w-4 animate-spin" /> {ZOOM_EMBED_STAGE_LABELS[zoomStatus]}
            </div>
          )}
          {zoomError && (
            <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              {zoomError} — يرجى إعادة المحاولة داخل الأكاديمية أو التواصل مع الإدارة.
              {!zoomRetryBlocked && <Button variant="outline" size="sm" className="mr-2" onClick={() => { setZoomError(null); setZoomStatus('preparing'); setZoomAttempt((n) => n + 1) }}>إعادة المحاولة داخل المنصة</Button>}
            </div>
          )}
          <div ref={zoomRootRef} className="min-h-0 flex-1 overflow-auto" dir="ltr" />
        </DialogContent>
      </Dialog>
      {campus?.view !== 'recordings' && <>
      {next ? (
        <Card className="border-blue-200 bg-blue-50/50">
          <CardContent className="space-y-3 py-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-blue-900">المحاضرة القادمة</span>
              <Badge className={(STATUS_META[nextStatus ?? 'SCHEDULED'] ?? STATUS_META.SCHEDULED).className}>
                {(STATUS_META[nextStatus ?? 'SCHEDULED'] ?? STATUS_META.SCHEDULED).label}
              </Badge>
            </div>
            <h3 className="text-xl font-black text-slate-900">{next.title}</h3>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
              <span className="flex items-center gap-1">
                <CalendarDays className="h-4 w-4" /> {fmtWhen(next.startsAt)}
              </span>
              {next.supervisorName && (
                <span className="flex items-center gap-1">
                  <User className="h-4 w-4" /> {next.supervisorName}
                </span>
              )}
              {next.programTitle && <span>{next.programTitle}</span>}
            </div>
            <div className="flex items-center gap-2 text-lg font-black text-blue-900" dir="rtl">
              <Clock className="h-5 w-5" />
              {nextStatus === 'LIVE' ? (
                <span>جارية الآن — تنتهي خلال {fmtCountdown(new Date(next.endsAt).getTime() - now)}</span>
              ) : (
                <span>تبدأ خلال {fmtCountdown(new Date(next.startsAt).getTime() - now)}</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {joinButton(next, true)}
              <Button variant="outline" size="sm" asChild>
                <a href={`/api/my/lectures/${next.id}/ics`} download>
                  <CalendarPlus className="ml-1 h-4 w-4" aria-hidden="true" /> أضف إلى تقويمك
                </a>
              </Button>
              {!nextCanJoin && nextStatus === 'SCHEDULED' && <span className="text-xs text-slate-500">الرابط لا يظهر قبل فتح نافذة الانضمام حمايةً للمحاضرة.</span>}
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="py-8 text-center text-slate-500">لا توجد محاضرات قادمة في برامجك حاليًا.</CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="py-4">
          <h3 className="mb-2 text-base font-black text-slate-800">جدول المحاضرات</h3>
          <section aria-label="ملخص حضوري" className="mb-3 rounded-lg bg-slate-50 p-3 text-sm">
            <h4 className="font-bold">حضوري وغيابي</h4>
            <p>حضور مؤكّد: {present} · غياب مؤكّد: {absent}</p>
            <p className="text-xs text-slate-600">يشمل الملخص المحاضرات غير الملغاة أو المؤجلة. محاولة الانضمام وحدها لا تُحتسب حضورًا، وغياب السجل لا يعني الغياب.</p>
          </section>
          {upcoming.length === 0 && past.length === 0 && (
            <p className="py-4 text-center text-sm text-slate-500">لا توجد محاضرات بعد.</p>
          )}
          {upcoming.map(sessionRow)}
          {past.length > 0 && (
            <>
              <h4 className="mb-1 mt-4 text-sm font-bold text-slate-500">المحاضرات السابقة</h4>
              {past.map(sessionRow)}
            </>
          )}
        </CardContent>
      </Card>

      </>}
      {campus?.view !== 'meetings' && <Card>
        <CardContent className="py-4">
          <h3 className="mb-3 text-base font-black text-slate-800">{campus ? 'المحاضرات المنشورة' : 'التسجيلات'}</h3>
          {campus && externalRecording && <div role="status" className="mb-3 rounded-lg bg-amber-50 p-3">
            مزوّد هذا التسجيل لا يتيح عرضه على السبورة. اختر تسجيلًا آخر أو اطلب مساعدة المحاضر. {campus.help}
          </div>}
          {campus && recordingError && <p role="alert" className="mb-3 rounded-lg bg-amber-50 p-3">{recordingError}</p>}
          {campus && activeWatch && <section ref={board} tabIndex={-1} aria-label="سبورة المحاضرات" className="mb-4 space-y-3 rounded-xl border border-slate-300 p-3">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-bold">{activeWatch.video.title}</h4>
              <Button variant="outline" size="sm" onClick={() => setActiveWatch(null)}>إغلاق التسجيل</Button>
            </header>
            {videoIndex >= 0 && videos.length > 1 && (
              <nav aria-label="التنقل بين التسجيلات" className="flex items-center justify-between gap-1" dir="rtl">
                <Button variant="outline" className="min-h-11 px-2" disabled={videoIndex === 0}
                  onClick={() => void openVideo(videos[videoIndex - 1])}>→ السابق</Button>
                <span dir="ltr">{videoIndex + 1} / {videos.length}</span>
                <Button variant="outline" className="min-h-11 px-2" disabled={videoIndex === videos.length - 1}
                  onClick={() => void openVideo(videos[videoIndex + 1])}>التالي ←</Button>
              </nav>
            )}
            {campus.renderRecording?.(
              recordingPlayer, activeWatch.video.id,
              activeWatch.video.programId === programId ? activeWatch.video.unitId || undefined : undefined,
            ) ?? recordingPlayer}
          </section>}
          {!campus && <Dialog open={Boolean(activeWatch)} onOpenChange={(open) => { if (!open) setActiveWatch(null) }}>
            <DialogContent className="max-h-[90dvh] w-[calc(100vw-1rem)] max-w-4xl overflow-y-auto p-3 sm:p-6" dir="rtl">
              {activeWatch && (
                <>
                  <DialogHeader>
                    <DialogTitle>{activeWatch.video.title}</DialogTitle>
                    <DialogDescription>شاهد التسجيل هنا، ثم أغلق النافذة للعودة إلى نفس موضعك في القائمة.</DialogDescription>
                  </DialogHeader>
                  {recordingPlayer}
                </>
              )}
            </DialogContent>
          </Dialog>}
          {videos.length === 0 ? (
            <p className="py-4 text-center text-sm text-slate-500">لا توجد تسجيلات منشورة بعد.</p>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {videos.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => void openVideo(v)}
                  className="overflow-hidden rounded-lg border border-slate-200 text-right transition hover:border-blue-300 hover:shadow-sm"
                >
                  <div className="relative aspect-video bg-slate-100">
                    {v.thumbnailUrl ? (
                      <img src={v.thumbnailUrl} alt={v.title} className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-slate-400">
                        {openingVideoId === v.id ? <Loader2 className="h-10 w-10 animate-spin" /> : <Play className="h-10 w-10" />}
                      </div>
                    )}
                    {v.durationSec ? (
                      <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white" dir="ltr">
                        {fmtDuration(v.durationSec)}
                      </span>
                    ) : null}
                  </div>
                  <div className="space-y-1 p-3">
                    <div className="line-clamp-2 text-sm font-bold text-slate-800">{v.title}</div>
                    {v.progress && v.progress.watchedPercent > 0 && (
                      <>
                        <div className="h-1.5 w-full overflow-hidden rounded bg-slate-100">
                          <div className="h-full bg-blue-500" style={{ width: `${Math.min(100, v.progress.watchedPercent)}%` }} />
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {v.progress.completedAt
                            ? 'اكتملت المشاهدة'
                            : `شاهدت ${Math.floor(v.progress.watchedPercent)}% — أكمل من ${fmtDuration(v.progress.positionSec)}`}
                        </div>
                      </>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
          {!campus && <p className="mt-3 flex items-center gap-1 text-[11px] text-slate-400">
            <ExternalLink className="h-3 w-3" /> بعض الفيديوهات الخارجية تفتح عند مزودها الأصلي.
          </p>}
        </CardContent>
      </Card>}
    </div>
  )
}
