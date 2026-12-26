'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useAppStore } from '@/lib/store'
import { GeminiLiveAgent } from '@/lib/voice/geminiLiveAgent'
import {
  createMeetingComponentZoomRunner,
  createMeetingJoinLock,
  meetingInviteUsesClientView,
  type MeetingZoomConfig,
} from '@/lib/meeting-zoom-view'
import { clearPendingMeetingInvite, peekPendingMeetingInvite, setPendingMeetingInvite } from '@/lib/pending-meeting-invite'
import {
  createMeetingRequestSequence,
  decideMeetingViewerIdentity,
  meetingIdentityChanged,
  shouldClearMeetingEntryState,
  type MeetingEntryRevalidation,
} from '@/lib/meeting-session-guard'
import { AcademyLogo } from '@/components/aact/Shell'
import { Button } from '@/components/ui/button'
import {
  CalendarClock, CheckCircle2, Clock3, ExternalLink, KeyRound, Loader2, LogIn,
  ShieldAlert, Sparkles, User2, UserPlus, Users2, Video,
} from 'lucide-react'

const MeetingRoom = dynamic(
  () => import('@/components/aact/MeetingRoom').then((m) => m.MeetingRoom),
  { ssr: false },
)

const CampusMeetingArrival = dynamic(() => import('@/components/campus/CampusMeetingArrival'), { ssr: false })

// ===== صفحة دعوة اجتماع إداري =====
// وضعان: برمز الدعوة الخام (/meetings/<token>) أو بمعرّف دعوة
// مستلَمة من قائمة اجتماعات الحساب (/meetings/claimed/<inviteId>).
// الحالات تأتي من الخادم: NONE / تمهيد مع طلب دخول / قابل للاستلام /
// كامل. لا تُعرض أي تفاصيل قبل تحقق الخادم من الدعوة والهوية.

type MeetingInfo = {
  title: string
  startsAt: string
  endsAt: string
  timezone: string
  description?: string | null
  agenda?: string | null
  provider?: string
  hostName?: string | null
  inviteeNames?: string[]
  aiAssistantEnabled?: boolean
  minutesEnabled?: boolean
}

type MeetingNote = { id: string; authorName: string; text: string; createdAt: string }

type InviteState = {
  ok?: boolean
  level: 'TEASER' | 'CLAIMABLE' | 'FULL' | 'NONE'
  loginRequired?: boolean
  problem?: string
  canOperateAi?: boolean
  claimedInviteId?: string
  viewerUserId?: string | null
  myInvite?: { inviteeName: string }
  meeting?: MeetingInfo
  joinOpen: boolean
  joinOpensAt: string
  effectiveStatus: string
  attendance?: { status: string } | null
  notes?: MeetingNote[]
}

export function isMeetingZoomEligible(
  state: Pick<InviteState, 'level' | 'joinOpen' | 'joinOpensAt' | 'effectiveStatus'> | null,
  nowMs: number,
): boolean {
  if (!state || state.level !== 'FULL') return false
  if (state.effectiveStatus === 'CANCELLED' || state.effectiveStatus === 'ENDED') return false
  const opensAtMs = state.joinOpensAt ? new Date(state.joinOpensAt).getTime() : 0
  return !!state.joinOpen || (opensAtMs > 0 && nowMs >= opensAtMs)
}

function loadMeetingZoomScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-zoom-src="' + src + '"]')
    if (existing?.dataset.loaded === 'true') { resolve(); return }
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true })
      existing.addEventListener('error', () => reject(new Error('تعذّر تحميل مكتبة Zoom')), { once: true })
      return
    }
    const script = document.createElement('script')
    script.src = src
    script.dataset.zoomSrc = src
    script.onload = () => { script.dataset.loaded = 'true'; resolve() }
    script.onerror = () => { script.remove(); reject(new Error('تعذّر تحميل مكتبة Zoom')) }
    document.head.appendChild(script)
  })
}

const PROVIDER_LABEL: Record<string, string> = {
  ZOOM: 'Zoom',
  MEET: 'Google Meet',
  TEAMS: 'Microsoft Teams',
  OTHER: 'رابط خارجي',
  PLATFORM: 'غرفة المنصة الداخلية',
}

function fmtDateTime(iso: string, tz: string) {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: tz || undefined,
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(new Date(iso))
  } catch {
    return new Date(iso).toLocaleString('ar-EG')
  }
}

function fmtTime(iso: string, tz: string) {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: tz || undefined,
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso))
  } catch {
    return new Date(iso).toLocaleTimeString('ar-EG')
  }
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(totalSec / 86400)
  const h = Math.floor((totalSec % 86400) / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const parts: string[] = []
  if (d > 0) parts.push(`${d} يوم`)
  if (h > 0) parts.push(`${h} ساعة`)
  if (m > 0) parts.push(`${m} دقيقة`)
  parts.push(`${s} ثانية`)
  return parts.join(' و')
}

// Dedicated bot station. The machine joins Zoom through the official desktop
// client or joins the PLATFORM room as a separate peer. This panel only routes
// meeting audio to/from Gemini Live; it is NOT a Zoom Meeting SDK bot.
function MeetingAiVoiceControl({ basePath, provider }: { basePath: string; provider: string }) {
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [voiceState, setVoiceState] = useState('IDLE')
  const [heard, setHeard] = useState('')
  const [spoken, setSpoken] = useState('')
  const [error, setError] = useState<string | null>(null)
  const agentRef = useRef<GeminiLiveAgent | null>(null)
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([])
  const [inputDeviceId, setInputDeviceId] = useState('')
  const [outputDeviceId, setOutputDeviceId] = useState('')
  const [deviceBusy, setDeviceBusy] = useState(false)
  const pendingUsageSessions = useRef(new Map<string, number>())
  const settleUsageSessions = useCallback(() => {
    const sessions = [...pendingUsageSessions.current.entries()]
    pendingUsageSessions.current.clear()
    for (const [sessionId, startedAt] of sessions) {
      void fetch('/api/ai/live-usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          actualSeconds: Math.max(0, Math.ceil((Date.now() - startedAt) / 1000)),
        }),
        keepalive: true,
      }).then((response) => {
        if (!response.ok) {
          pendingUsageSessions.current.set(sessionId, startedAt)
          setError('تعذر تسوية جلسة المشرف الصوتي؛ حاول إيقاف وتشغيل الجلسة مجددًا.')
        }
      }).catch(() => {
        pendingUsageSessions.current.set(sessionId, startedAt)
        setError('تعذر الاتصال بخدمة تسجيل دقائق الاجتماع.')
      })
    }
  }, [])
  const checkAudioDevices = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !navigator.mediaDevices?.enumerateDevices) {
      setError('هذا المتصفح لا يدعم اختيار أجهزة الصوت. استخدم Chrome حديثاً على الكمبيوتر.')
      return
    }
    setDeviceBusy(true)
    try {
      const test = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      test.getTracks().forEach((track) => track.stop())
      const devices = await navigator.mediaDevices.enumerateDevices()
      setAudioDevices(devices.filter((device) => device.deviceId && (device.kind === 'audioinput' || device.kind === 'audiooutput')))
      setError(null)
    } catch {
      setError('اسمح للمتصفح بالميكروفون أولًا، ثم اختر المدخل والمخرج الافتراضيين.')
    } finally {
      setDeviceBusy(false)
    }
  }

  const stop = () => {
    agentRef.current?.stop()
    agentRef.current = null
    settleUsageSessions()
    setRunning(false)
    setVoiceState('IDLE')
  }
  const start = async () => {
    if (agentRef.current || busy) return
    if (!inputDeviceId || !outputDeviceId) {
      setError('اختر مدخل صوت الاجتماع ومخرج صوت المشرف الافتراضيين قبل تشغيل المشاركة.')
      return
    }
    setBusy(true)
    setError(null)
    setHeard('')
    setSpoken('')
    const agent = new GeminiLiveAgent({
      sessionEndpoint: basePath,
      sessionAction: 'voice-session',
      meetingDataEndpoint: basePath,
      onSessionCreated: (sessionId) => pendingUsageSessions.current.set(sessionId, Date.now()),
      inputDeviceId,
      outputDeviceId,
      logEndpoint: basePath,
      logExtra: { action: 'live-turn' },
      onState: (state) => setVoiceState(state),
      onUserCaption: (text) => setHeard(text),
      onAiCaption: (text) => setSpoken(text),
      onError: (msg) => {
        setError(msg)
        // A terminated Live connection must also reset the station controls.
        if (msg.includes('انقطع اتصال Gemini Live')) {
          agentRef.current?.stop()
          agentRef.current = null
          settleUsageSessions()
          setRunning(false)
          setVoiceState('IDLE')
        }
      },
    })
    agentRef.current = agent
    try {
      await agent.start()
      setRunning(true)
    } catch (e) {
      agent.stop()
      agentRef.current = null
      settleUsageSessions()
      setError(e instanceof Error ? e.message : 'تعذّر تشغيل المشرف الصوتي')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const agent = agentRef
    return () => {
      agent.current?.stop()
      agent.current = null
      settleUsageSessions()
    }
  }, [settleUsageSessions])

  return (
    <section className="mt-3 rounded-2xl border border-violet-300 bg-violet-50 p-4 text-right" dir="rtl" aria-label="المشارك الصوتي المستقل">
      <p className="text-sm font-black text-violet-950">المشرف الذكي — مشارك صوتي مستقل (Gemini Live)</p>
      <p className="mt-1 text-xs leading-relaxed text-violet-900">
        {provider === 'ZOOM'
          ? 'افتح اجتماع Zoom بعميل Zoom الرسمي على هذا الجهاز كمشارك مستقل باسم «المشرف الذكي — AACT». اضبط Zoom ليستقبل صوت Gemini من منفذ صوت افتراضي ويرسل صوت بقية الأعضاء إلى مدخل Gemini منفصل.'
          : 'هذه محطة المشرف الذكي داخل غرفة WebRTC. استخدم مدخلًا افتراضيًا لصوت الأعضاء ومخرجًا افتراضيًا لصوت Gemini، واضبط الميكروفون المرسل إلى الغرفة على مخرج Gemini.'}
        {' '}المشرف يسمع ويرد مباشرة، وليس زر تشغيل تسجيل. فعّل صوت الكمبيوتر مرة واحدة بإذن صاحب الجهاز.
      </p>
      <div className="mt-3 space-y-2 rounded-xl border border-violet-200 bg-white p-3">
        <Button type="button" size="sm" variant="outline" disabled={deviceBusy || running}
          onClick={() => void checkAudioDevices()}>
          {deviceBusy ? 'جارٍ فحص أجهزة الصوت…' : 'فحص أجهزة الصوت الافتراضية'}
        </Button>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block text-xs font-bold text-violet-900">
            مدخل صوت الحاضرين إلى Gemini
            <select value={inputDeviceId} disabled={running} onChange={(e) => setInputDeviceId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-violet-200 bg-white px-2 py-2 text-xs">
              <option value="">اختر مدخل الصوت</option>
              {audioDevices.filter((d) => d.kind === 'audioinput').map((d) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || 'مدخل صوت ' + d.deviceId.slice(0, 8)}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-bold text-violet-900">
            مخرج صوت Gemini إلى الاجتماع
            <select value={outputDeviceId} disabled={running} onChange={(e) => setOutputDeviceId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-violet-200 bg-white px-2 py-2 text-xs">
              <option value="">اختر مخرج الصوت</option>
              {audioDevices.filter((d) => d.kind === 'audiooutput').map((d) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || 'مخرج صوت ' + d.deviceId.slice(0, 8)}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-[11px] leading-relaxed text-slate-600">
          لا تختَر نفس حلقة الصوت للمدخل والمخرج. وصّل مخرج Zoom إلى المدخل الأول،
          ومخرج Gemini إلى ميكروفون Zoom عبر مسار افتراضي ثانٍ؛ وإلا قد يتكرر الصوت أو يتوقف.
        </p>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={() => void (running ? stop() : start())}
          disabled={busy} className={running ? 'bg-red-700 text-white hover:bg-red-800' : 'bg-violet-700 text-white hover:bg-violet-800'}>
          {busy ? 'جارٍ وصل الصوت الحي…' : running ? 'إيقاف مشاركة المشرف الذكي' : 'بدء مشاركة المشرف الذكي بصوته'}
        </Button>
        <span role="status" className="text-xs font-semibold text-violet-900">{running ? 'Gemini Live متصل — ' + voiceState + '؛ تحقق من مسار صوت الاجتماع' : 'غير متصل صوتياً'}</span>
      </div>
      {heard && <p className="mt-2 text-xs text-slate-700">الكلام المسموع (قد يحتاج تصحيحاً): {heard}</p>}
      {spoken && <p className="mt-2 text-xs text-violet-900">مداخلة المشرف: {spoken}</p>}
      {error && <p role="alert" className="mt-2 text-xs font-semibold text-red-700">{error}</p>}
      <p className="mt-2 text-[11px] text-slate-600">
        عند تشغيل المحضر، يُحفظ التفريغ بوسم «المتحدث غير محدد» ما لم تُثبت هويته.
        تُراجع الإدارة المحضر قبل اعتماده. لا تشارك صوت الاجتماع دون موافقة الحاضرين.
      </p>
    </section>
  )
}

export function MeetingInviteView({ token, inviteId, presentation = 'platform' }: {
  token?: string; inviteId?: string; presentation?: 'platform' | 'campus'
}) {
  const campus = presentation === 'campus'
  const [headingToCampus, setHeadingToCampus] = useState(false)
  const [seated, setSeated] = useState(false)
  const [campusExternalUrl, setCampusExternalUrl] = useState<string | null>(null)
  const segment = token || inviteId || ''
  const basePath = token
    ? `/api/meetings/${encodeURIComponent(token)}`
    : `/api/meetings/claimed/${encodeURIComponent(inviteId || '')}`
  const roomUrl = `/api/meetings/${encodeURIComponent(segment)}/room`
  const storeUserName = useAppStore((s) => s.user?.name)
  const storeUserId = useAppStore((s) => s.user?.id)
  const previousUserIdRef = useRef<string | null | undefined>(undefined)
  const loadSequenceRef = useRef(createMeetingRequestSequence())
  const joinSequenceRef = useRef(createMeetingRequestSequence())
  const identitySequenceRef = useRef(createMeetingRequestSequence())
  const verifiedViewerIdRef = useRef<string | null | undefined>(undefined)

  const [data, setData] = useState<InviteState | null>(null)
  const [failed, setFailed] = useState(false)
  const [detailsAuthorized, setDetailsAuthorized] = useState(false)
  const [busy, setBusy] = useState<'claim' | 'join' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [revealedPasscode, setRevealedPasscode] = useState<string | null>(null)
  const [joinedExternal, setJoinedExternal] = useState(false)
  const [inRoom, setInRoom] = useState(false)
  const [aiDeviceMode, setAiDeviceMode] = useState(false)
  const [zoomConfig, setZoomConfig] = useState<MeetingZoomConfig | null>(null)
  const [joinedZoom,markZoom]=useState(false)
  const [zoomStopping, setZoomStopping] = useState(false)
  const [zoomCleanupBlocked, setZoomCleanupBlocked] = useState(false)
  const joinLockRef = useRef(createMeetingJoinLock())
  const zoomRunnerRef = useRef<ReturnType<typeof createMeetingComponentZoomRunner> | null>(null)
  const zoomCleanupRef = useRef<Promise<boolean> | null>(null)
  const zoomStopPromiseRef = useRef<Promise<boolean> | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [noteText, setNoteText] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)
  const [question, setQuestion] = useState('')
  const [askBusy, setAskBusy] = useState(false)
  const [assistantAnswer, setAssistantAnswer] = useState<string | null>(null)
  const [assistantGreeting, setAssistantGreeting] = useState<string | null>(null)
  const [assistantError, setAssistantError] = useState<string | null>(null)
  // تفريغ محلي لصوت صاحب الجهاز فقط؛ لا يدّعي سماع Zoom الخارجي.
  const [transcriptOn, setTranscriptOn] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const transcriptActiveRef = useRef(false)
  const recognitionRef = useRef<any>(null)
  const recognitionRestartRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopTranscript = useCallback(() => {
    transcriptActiveRef.current = false
    if (recognitionRestartRef.current) clearTimeout(recognitionRestartRef.current)
    recognitionRestartRef.current = null
    try { recognitionRef.current?.abort() } catch { /* unavailable */ }
    recognitionRef.current = null
    setTranscriptOn(false)
  }, [])
  const meeting = data?.meeting
  const isPlatform = meeting?.provider === 'PLATFORM'
  const cancelled = data?.effectiveStatus === 'CANCELLED'
  const ended = data?.effectiveStatus === 'ENDED'
  const opensAtMs = data?.joinOpensAt ? new Date(data.joinOpensAt).getTime() : 0
  const joinOpenNow = !!data?.joinOpen || (opensAtMs > 0 && nowMs >= opensAtMs && !cancelled && !ended)
  const endsAtMs = meeting?.endsAt ? new Date(meeting.endsAt).getTime() : 0
  const joinWindowOpenNow = joinOpenNow && (!endsAtMs || nowMs < endsAtMs)
  const zoomSessionEligible = isMeetingZoomEligible(data, nowMs)

  useEffect(()=>{
    if(aiDeviceMode||(!joinedZoom&&!inRoom)||(!inRoom&&!zoomSessionEligible)||!globalThis.crypto?.randomUUID)return
    const tab=crypto.randomUUID()
    const send=(action:string)=>fetch('/api/campus/office',{method:'POST',keepalive:true,headers:{'content-type':'application/json'},
      body:JSON.stringify({action,tab})}).catch(()=>null)
    const beat=()=>{void send('meeting')}
    const end=()=>{void send('leave')}
    beat()
    const timer=setInterval(beat,15000)
    window.addEventListener('pagehide',end)
    return ()=>{clearInterval(timer);window.removeEventListener('pagehide',end);end()}
  },[aiDeviceMode,inRoom,joinedZoom,zoomSessionEligible])
  const [zoomError, setZoomError] = useState<string | null>(null)
  const [showZoomAudioHint, setShowZoomAudioHint] = useState(false)
  const [zoomAudioConnected, setZoomAudioConnected] = useState(false)
  const zoomRootRef = useRef<HTMLDivElement>(null)

  const stopZoom = useCallback((): Promise<boolean> => {
    if (zoomStopPromiseRef.current) return zoomStopPromiseRef.current
    const run = (async () => {
      stopTranscript()
      markZoom(false)
      setShowZoomAudioHint(false)
      setZoomAudioConnected(false)
      const runner = zoomRunnerRef.current
      const cleanup = runner ? runner.cancel() : zoomCleanupRef.current
      if (!cleanup) {
        setZoomConfig(null)
        return true
      }
      zoomCleanupRef.current = cleanup
      setZoomStopping(true)
      const safe = await cleanup
      setZoomStopping(false)
      if (safe) {
        if (zoomCleanupRef.current === cleanup) zoomCleanupRef.current = null
        setZoomCleanupBlocked(false)
        setZoomConfig(null)
      } else {
        // Never replace the config or create another client while the old
        // SDK operation/teardown is unproven. Reload is the safe re-entry.
        setZoomCleanupBlocked(true)
        setZoomError('لم يكتمل إغلاق قاعة Zoom بأمان. أعد تحميل الصفحة قبل الدخول مجددًا.')
      }
      return safe
    })()
    zoomStopPromiseRef.current = run
    void run.finally(() => {
      if (zoomStopPromiseRef.current === run) zoomStopPromiseRef.current = null
    })
    return run
  }, [stopTranscript])

  useEffect(() => {
    if (!zoomConfig || !zoomSessionEligible) return
    let active = true
    const previousCleanup = zoomCleanupRef.current
    const runner = createMeetingComponentZoomRunner({
      config: zoomConfig,
      campus,
      getRoot: () => zoomRootRef.current,
      loadScript: loadMeetingZoomScript,
      getSdk: () => (window as any).ZoomMtgEmbedded,
      onJoined: () => { if (active) markZoom(true) },
      onAudioConnected: (connected) => { if (active) { setZoomAudioConnected(connected); setShowZoomAudioHint(true) } },
      onDisconnect: () => {
        if (!active) return
        markZoom(false)
        void stopZoom()
      },
      onError: (message) => {
        if (!active) return
        setZoomError(message)
        void stopZoom()
      },
    })
    zoomRunnerRef.current = runner
    void (async () => {
      if (previousCleanup && !(await previousCleanup)) {
        if (active) {
          setZoomCleanupBlocked(true)
          setZoomError('لم يكتمل إغلاق قاعة Zoom السابقة بأمان. أعد تحميل الصفحة قبل الدخول مجددًا.')
        }
        return
      }
      if (active) await runner.start()
    })()
    return () => {
      active = false
      const cleanup = runner.cancel()
      zoomCleanupRef.current = cleanup
      if (zoomRunnerRef.current === runner) zoomRunnerRef.current = null
    }
  }, [zoomConfig, campus, zoomSessionEligible, stopZoom])

  // إنشاء حساب زائر من صفحة الدعوة نفسها (للضيف بلا حساب)
  const [regName, setRegName] = useState('')
  const [regEmail, setRegEmail] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [regWebsite, setRegWebsite] = useState('')
  const [regBusy, setRegBusy] = useState(false)
  const [regError, setRegError] = useState<string | null>(null)
  const autoClaimTried = useRef(false)

  const clearMeetingEntryState = useCallback((
    outcome: MeetingEntryRevalidation,
    options: { resetArrival?: boolean; preserveRoom?: boolean } = {},
  ) => {
    if (!shouldClearMeetingEntryState(outcome)) return
    // Invalidate any join response still in flight so it cannot restore a
    // link/passcode/Zoom config after this cleanup.
    joinSequenceRef.current.invalidate()
    stopTranscript()
    markZoom(false)
    setShowZoomAudioHint(false)
    setZoomAudioConnected(false)
    setCampusExternalUrl(null)
    setRevealedPasscode(null)
    setJoinedExternal(false)
    if (!options.preserveRoom) setInRoom(false)
    if (options.resetArrival) {
      setHeadingToCampus(false)
      setSeated(false)
    }
    void stopZoom()
    // Remove entry secrets from React state even if SDK teardown is still
    // unproven; zoomCleanupBlocked continues to bar a replacement client.
    setZoomConfig(null)
  }, [stopTranscript, stopZoom])

  const clearIdentityBoundState = useCallback(() => {
    identitySequenceRef.current.invalidate()
    clearMeetingEntryState('unverified', { resetArrival: true })
    setDetailsAuthorized(false)
    setAssistantAnswer(null)
    setAssistantGreeting(null)
    setAssistantError(null)
    setQuestion('')
    setNoteText('')
    setActionError(null)
    setAiDeviceMode(false)
  }, [clearMeetingEntryState])

  const load = useCallback((signal?: AbortSignal): Promise<InviteState | undefined> => {
    const request = loadSequenceRef.current.next()
    const isCurrent = () => !signal?.aborted && loadSequenceRef.current.isCurrent(request)
    return fetch(basePath, { cache: 'no-store', signal }).then(async (res) => {
      const d = await res.json().catch(() => null)
      if (!isCurrent()) return undefined
      if (res.ok && d && typeof d.level === 'string') {
        const state = d as InviteState
        const identity = decideMeetingViewerIdentity(
          verifiedViewerIdRef.current,
          state.level,
          state.viewerUserId,
        )
        if (state.level === 'FULL' && !identity.detailsAuthorized) {
          // A FULL payload without the server viewer identity is not
          // authorized to render private details.
          setDetailsAuthorized(false)
          setFailed(true)
          clearMeetingEntryState('unverified', { preserveRoom: true })
          return undefined
        }
        if (identity.identityChanged) clearIdentityBoundState()
        verifiedViewerIdRef.current = identity.verifiedViewerId
        setData(state)
        setFailed(false)
        setDetailsAuthorized(identity.detailsAuthorized)
        if (!isMeetingZoomEligible(state, Date.now())) {
          clearMeetingEntryState('ineligible', {
            resetArrival: state.level !== 'FULL'
              || state.effectiveStatus === 'CANCELLED'
              || state.effectiveStatus === 'ENDED',
          })
        }
        return state
      }
      // An invalid/error response is a failed verification, not proof that
      // the old FULL details may keep rendering.
      setDetailsAuthorized(false)
      setFailed(true)
      clearMeetingEntryState('unverified', { preserveRoom: true })
      return undefined
    }).catch(() => {
      if (!isCurrent()) return undefined
      // Revalidation failed: hide every private FULL detail until a fresh
      // server-authorized FULL response. PLATFORM media is governed by its
      // own heartbeat, so a transient invite-load failure clears
      // entry/Zoom state but does not cut the room before an explicit
      // heartbeat rejection/window/account change; the room UI is hidden
      // while details are unverified.
      setDetailsAuthorized(false)
      setFailed(true)
      clearMeetingEntryState('unverified', { preserveRoom: true })
      return undefined
    })
  }, [basePath, clearMeetingEntryState, clearIdentityBoundState])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // عدّاد تنازلي حي + تحديث دوري للحالة حتى ينعكس فتح الدخول تلقائياً
  useEffect(() => {
    if (!data || data.level === 'NONE') return
    const tick = setInterval(() => setNowMs(Date.now()), 1000)
    const refresh = setInterval(() => void load(), 20_000)
    return () => {
      clearInterval(tick)
      clearInterval(refresh)
    }
  }, [data, load])

  // Account switch/sign-out in another tab: local store identity is only an
  // immediate signal. load() then binds any FULL details to the server
  // viewer identity in its own response, even if this tab's store is stale.
  // Old room/entry/detail state never carries across the switch.
  useEffect(() => {
    const previousUserId = previousUserIdRef.current
    previousUserIdRef.current = storeUserId ?? null
    if (previousUserId === undefined) return
    if (!meetingIdentityChanged(previousUserId, storeUserId)) return
    loadSequenceRef.current.invalidate()
    clearIdentityBoundState()
    setData(null)
    setFailed(false)
    void load()
  }, [storeUserId, clearIdentityBoundState, load])

  const doNote = async () => {
    const text = noteText.trim()
    if (!text) return
    const sessionRequest = identitySequenceRef.current.current()
    setNoteBusy(true)
    setActionError(null)
    try {
      const res = await fetch(basePath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'note', text }),
      })
      const d = await res.json().catch(() => ({}))
      if (!identitySequenceRef.current.isCurrent(sessionRequest)) return
      if (!res.ok) throw new Error(d?.error || 'تعذّر حفظ الملاحظة')
      setNoteText('')
      await load()
    } catch (e: any) {
      if (identitySequenceRef.current.isCurrent(sessionRequest)) setActionError(e?.message || 'تعذّر حفظ الملاحظة')
    } finally {
      setNoteBusy(false)
    }
  }

  const doAsk = async () => {
    const q = question.trim()
    if (!q) return
    const sessionRequest = identitySequenceRef.current.current()
    setAskBusy(true)
    setAssistantError(null)
    try {
      const res = await fetch(basePath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ask', question: q }),
      })
      const d = await res.json().catch(() => ({}))
      if (!identitySequenceRef.current.isCurrent(sessionRequest)) return
      if (!res.ok) throw new Error(d?.error || 'المساعد غير متاح الآن')
      if (d?.greeting) setAssistantGreeting(d.greeting)
      setAssistantAnswer(d?.answer || '')
      setQuestion('')
    } catch (e: any) {
      if (identitySequenceRef.current.isCurrent(sessionRequest)) setAssistantError(e?.message || 'المساعد غير متاح الآن')
    } finally {
      setAskBusy(false)
    }
  }

  const toggleTranscript = () => {
    if (transcriptActiveRef.current) { stopTranscript(); return }
    const browser = window as any
    const Recognizer = browser.SpeechRecognition || browser.webkitSpeechRecognition
    if (!Recognizer) {
      setTranscriptError('التفريغ الصوتي غير مدعوم في هذا المتصفح؛ استخدم متصفحاً يدعم SpeechRecognition.')
      return
    }
    const recognition = new Recognizer()
    recognition.lang = 'ar-SA'
    recognition.continuous = true
    recognition.interimResults = false
    recognition.maxAlternatives = 1
    recognition.onresult = (event: any) => {
      for (let i = event.resultIndex || 0; i < event.results.length; i++) {
        const result = event.results[i]
        if (!result?.isFinal) continue
        const text = String(result[0]?.transcript || '').trim().slice(0, 2200)
        if (text.length < 3 || !transcriptActiveRef.current) continue
        // Only finalized captions from the speaker's own microphone, never
        // the meeting audio of absent participants. Sender identity is server-set.
        void fetch(basePath, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'transcript', text }),
        }).then(async (res) => {
          if (res.ok) return
          const error = await res.json().catch(() => ({}))
          if (res.status === 403 || res.status === 429) stopTranscript()
          setTranscriptError(error?.error || 'تعذر حفظ التفريغ الصوتي')
        }).catch(() => setTranscriptError('انقطع الاتصال أثناء حفظ التفريغ؛ تحقق من اتصالك.'))
      }
    }
    recognition.onerror = (event: any) => {
      if (event?.error === 'no-speech') return
      setTranscriptError('تعذر استقبال الكلام من الميكروفون (' + String(event?.error || 'غير معروف') + ').')
      stopTranscript()
    }
    recognition.onend = () => {
      if (!transcriptActiveRef.current) return
      recognitionRestartRef.current = setTimeout(() => {
        if (!transcriptActiveRef.current) return
        try { recognition.start() } catch {
          stopTranscript()
          setTranscriptError('توقف التعرف الصوتي. يمكن تفعيله مجددًا من القاعة.')
        }
      }, 750)
    }
    try {
      transcriptActiveRef.current = true
      recognitionRef.current = recognition
      recognition.start()
      setTranscriptOn(true)
      setTranscriptError(null)
    } catch {
      stopTranscript()
      setTranscriptError('لم يُسمح بالميكروفون أو لم يبدأ التعرف على الكلام.')
    }
  }

  // On navigation/unmount, stop browser speech capture and all scheduled restarts.
  useEffect(() => {
    const active = transcriptActiveRef
    const recognizer = recognitionRef
    const restart = recognitionRestartRef
    return () => {
      active.current = false
      if (restart.current) clearTimeout(restart.current)
      try { recognizer.current?.abort() } catch { /* unavailable */ }
      recognizer.current = null
    }
  }, [])

  const doClaim = async (enterAfterClaim = false) => {
    setBusy('claim')
    setActionError(null)
    try {
      const res = await fetch(basePath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'claim' }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error || 'تعذّر تأكيد الحضور')
      clearPendingMeetingInvite()
      const state = await load()
      if (enterAfterClaim) await joinInvitedGuest(state)
    } catch (e: any) {
      setActionError(e?.message || 'تعذّر تأكيد الحضور')
    } finally {
      setBusy(null)
    }
  }

  // اسم المدعو من الخادم هو قيمة النموذج الافتراضية ما لم يكتب الضيف غيره
  const effectiveRegName = regName.trim() || data?.myInvite?.inviteeName || ''

  const doRegister = async () => {
    if (!effectiveRegName || !regEmail.trim() || regPassword.length < 6) {
      setRegError('الاسم والبريد الإلكتروني وكلمة مرور من 6 أحرف على الأقل — كلها مطلوبة.')
      return
    }
    if (!token) {
      setRegError('افتح رابط الدعوة المخصص لك للتسجيل.')
      return
    }
    setRegBusy(true)
    setRegError(null)
    try {
      const res = await fetch('/api/auth/register-visitor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-aact-register-form': 'web' },
        body: JSON.stringify({ name: effectiveRegName, email: regEmail.trim(), password: regPassword, website: regWebsite, inviteToken: token }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error || 'تعذّر إنشاء الحساب')
      // Registration has already claimed the invite atomically with account creation.
      clearPendingMeetingInvite()
      await joinInvitedGuest(await load())
    } catch (e: any) {
      setRegError(e?.message || 'تعذّر إنشاء الحساب')
    } finally {
      setRegBusy(false)
    }
  }

  const goLogin = () => {
    if (token) setPendingMeetingInvite(token, presentation)
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- انتقال مقصود لصفحة الدخول (جذر التطبيق)
    window.location.assign('/')
  }

  const usesMeetingClientView = (provider?: string) => provider === 'ZOOM' && !aiDeviceMode
    && meetingInviteUsesClientView(
      navigator,
      window.matchMedia('(hover: none) and (pointer: coarse)').matches,
    )

  const goMeetingClientView = (claimedId?: string) => {
    if (!claimedId) throw new Error('تعذّر تجهيز قاعة الاجتماع داخل الأكاديمية. أعد تحميل صفحة الدعوة وحاول مجددًا.')
    // The player stays on the Academy domain and makes the one official
    // claimed-invite join request after the guest's explicit tap. Camera/mic
    // permission is never a condition of attendance; Zoom's native controls
    // request each device only if the guest chooses to enable it.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- قاعة داخلية بنفس نطاق الأكاديمية
    window.location.assign(
      `/meetings/claimed/${encodeURIComponent(claimedId)}/room${campus ? '?presentation=campus' : ''}`,
    )
  }

  const doJoinExternal = async (sameTab = false) => {
    if (!joinLockRef.current.tryAcquire()) return
    const joinRequest = joinSequenceRef.current.next()
    let navigating = false
    setBusy('join')
    setActionError(null)
    try {
      if (usesMeetingClientView(meeting?.provider)) {
        navigating = true
        goMeetingClientView(inviteId || data?.claimedInviteId)
        return
      }
      if (zoomConfig || zoomRunnerRef.current || zoomCleanupBlocked) {
        throw new Error(zoomCleanupBlocked
          ? 'لم يكتمل إغلاق قاعة Zoom بأمان. أعد تحميل الصفحة قبل الدخول مجددًا.'
          : 'قاعة الاجتماع قيد التشغيل أو الإغلاق. انتظر اكتمالها قبل محاولة أخرى.')
      }
      const res = await fetch(basePath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'join' }),
      })
      const d = await res.json().catch(() => ({}))
      if (!joinSequenceRef.current.isCurrent(joinRequest)) return
      if (!res.ok || !d?.meetingUrl) throw new Error(d?.error || 'تعذّر فتح رابط الاجتماع')
      // Zoom Meeting SDK is for human attendees. The dedicated AI station
      // instead joins via the installed Zoom client as a separate participant.
      // Ordinary guests are never sent to a Zoom account/app: desktop uses
      // Component View here, phones/tablets use the in-Academy player above.
      if (d.zoomSdk && !aiDeviceMode) {
        setZoomError(null)
        setShowZoomAudioHint(true)
        setZoomConfig(d.zoomSdk)
        setRevealedPasscode(null)
      } else if (meeting?.provider === 'ZOOM' && !aiDeviceMode) {
        throw new Error(d.zoomSdkError === 'ZOOM_PASSCODE_REQUIRED' ? 'ينقص رمز دخول اجتماع Zoom الأصلي. تواصل مع الإدارة؛ لن نحوّلك إلى تطبيق Zoom.' : 'قاعة Zoom داخل الأكاديمية غير مضبوطة لهذا الاجتماع. تواصل مع الإدارة؛ لن نحوّلك إلى تطبيق Zoom.')
      } else if (campus) {
        const url = new URL(d.meetingUrl)
        if (url.protocol !== 'https:') throw new Error('رابط الاجتماع غير صالح')
        setCampusExternalUrl(url.toString())
        setRevealedPasscode(d.meetingPasscode || null)
      } else if (sameTab) {
        // The original tap may no longer activate popups after register and join.
        const url = new URL(d.meetingUrl)
        if (url.protocol !== 'https:') throw new Error('رابط الاجتماع غير صالح')
        navigating = true
        window.location.assign(url.toString())
        return
      } else {
        window.open(d.meetingUrl, '_blank', 'noopener')
        setJoinedExternal(true)
        setRevealedPasscode(d.meetingPasscode || null)
      }
      await load()
    } catch (e: any) {
      navigating = false
      if (joinSequenceRef.current.isCurrent(joinRequest)) setActionError(e?.message || 'تعذّر فتح رابط الاجتماع')
    } finally {
      setBusy(null)
      if (!navigating) joinLockRef.current.release()
    }
  }

  const doJoinRoom = async () => {
    if (inRoom || !joinLockRef.current.tryAcquire()) return
    const joinRequest = joinSequenceRef.current.next()
    setBusy('join')
    setActionError(null)
    try {
      const res = await fetch(basePath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'join' }),
      })
      const d = await res.json().catch(() => ({}))
      if (!joinSequenceRef.current.isCurrent(joinRequest)) return
      if (!res.ok || !d?.room) throw new Error(d?.error || 'تعذّر دخول الغرفة')
      setInRoom(true)
    } catch (e: any) {
      if (joinSequenceRef.current.isCurrent(joinRequest)) setActionError(e?.message || 'تعذّر دخول الغرفة')
    } finally {
      setBusy(null)
      joinLockRef.current.release()
    }
  }

  async function joinInvitedGuest(state: InviteState | undefined) {
    if (state?.level !== 'FULL' || !state.meeting) return
    if (campus) {
      setHeadingToCampus(true)
      return
    }
    if (!state.joinOpen) return
    if (state.meeting.provider === 'PLATFORM') await doJoinRoom()
    else if (usesMeetingClientView(state.meeting.provider)) {
      if (!joinLockRef.current.tryAcquire()) return
      try {
        goMeetingClientView(state.claimedInviteId || inviteId)
      } catch (e: any) {
        joinLockRef.current.release()
        setActionError(e?.message || 'تعذّر تجهيز قاعة الاجتماع داخل الأكاديمية')
      }
    } else await doJoinExternal(true)
  }

  // عودة تلقائية بعد الدخول: من جاء عبر مؤشر الدعوة المعلّقة
  // (سجّل من هنا أو سجّل دخوله من أجله) يُستلم تأكيده دون نقرة.
  useEffect(() => {
    if (!token || !data || (data.level !== 'CLAIMABLE' && data.level !== 'FULL') || autoClaimTried.current) return
    if (peekPendingMeetingInvite() !== token) return
    autoClaimTried.current = true
    queueMicrotask(() => {
      if (data.level === 'CLAIMABLE') void doClaim(true)
      else {
        clearPendingMeetingInvite()
        void joinInvitedGuest(data)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, data?.level])

  // Close PLATFORM media, Zoom, transcript capture, and entry state when
  // the invite expires/ends/cancels or the local join window reaches endsAt.
  useEffect(() => {
    const roomEligible = data?.level === 'FULL' && joinWindowOpenNow && !cancelled && !ended
    if (inRoom && !roomEligible) {
      clearMeetingEntryState('ineligible', { resetArrival: cancelled || ended || data?.level !== 'FULL' })
      return
    }
    if (zoomSessionEligible && joinWindowOpenNow) return
    if (!zoomConfig && !joinedZoom && !campusExternalUrl && !showZoomAudioHint && !revealedPasscode) return
    let active = true
    queueMicrotask(() => {
      if (active) clearMeetingEntryState('ineligible', { resetArrival: cancelled || ended })
    })
    return () => { active = false }
  }, [data?.level, inRoom, joinWindowOpenNow, cancelled, ended, zoomSessionEligible, zoomConfig, joinedZoom, campusExternalUrl, showZoomAudioHint, revealedPasscode, clearMeetingEntryState])

  if (inRoom) {
    return (
      <div className="mx-auto min-h-screen max-w-5xl p-3 sm:p-5" dir="rtl">
        <div className="mb-3 flex items-center gap-2.5 px-1">
          <AcademyLogo className="h-9 w-9" />
          <div>
            <div className="text-sm font-black text-[#0f2b46]">{detailsAuthorized && !failed ? data?.meeting?.title || 'اجتماع إداري' : 'اجتماع إداري'}</div>
            <div className="text-[11px] font-semibold text-muted-foreground">أكاديمية AACT — قاعة الاجتماعات</div>
          </div>
        </div>
        {detailsAuthorized && !failed && data?.meeting?.aiAssistantEnabled && data?.meeting?.minutesEnabled && (
          <div className="mb-3 rounded-xl bg-white p-3 text-xs font-semibold text-slate-700">
            <Button onClick={toggleTranscript} variant="outline" size="sm">
              {transcriptOn ? 'إيقاف تفريغ صوتي للمحضر' : 'تفعيل تفريغ صوتي للمحضر'}
            </Button>
            <p className="mt-2">التفريغ يلتقط صوت ميكروفونك فقط بعد إذنك؛ بقية المشاركين يفعّلونه من أجهزتهم. راجعوا النص قبل اعتماد المحضر.</p>
            {transcriptError && <p role="alert" className="mt-2 text-red-600">{transcriptError}</p>}
          </div>
        )}
        {campus && detailsAuthorized && !failed && <div className="mb-3">
          <CampusMeetingArrival roomUrl={roomUrl} alreadySeated inVideo onSeated={() => {}} />
        </div>}
        <MeetingRoom
          token={segment}
          detailsHidden={!detailsAuthorized || failed}
          displayName={detailsAuthorized && !failed
            ? data?.canOperateAi && aiDeviceMode ? 'المشرف الذكي — AACT' : storeUserName || undefined
            : undefined}
          onLeave={() => {
            stopTranscript()
            setInRoom(false)
            load()
          }}
        />
        {detailsAuthorized && !failed && data?.canOperateAi && aiDeviceMode && <MeetingAiVoiceControl basePath={basePath} provider="PLATFORM" />}
      </div>
    )
  }

  const activeCampusArrival = campus && headingToCampus && data?.level === 'FULL' && detailsAuthorized && joinWindowOpenNow && !cancelled && !ended && !failed
  const meetingEntryControls = meeting && <>
    {activeCampusArrival &&
      <CampusMeetingArrival roomUrl={isPlatform ? roomUrl : undefined} alreadySeated={seated}
        inVideo={joinedZoom}
        screen={zoomConfig && <div ref={zoomRootRef} className="relative h-full min-h-36 w-full min-w-0 text-slate-900" dir="ltr" />}
        onSeated={() => setSeated(true)} />}
    {campus && !headingToCampus ? (
      <Button onClick={() => setHeadingToCampus(true)} className="w-full bg-[#0f2b46] py-6">
        الذهاب إلى قاعة المقر
      </Button>
    ) : (!zoomConfig && !campusExternalUrl && (!campus || seated)) && (
      <Button
        onClick={isPlatform ? doJoinRoom : () => void doJoinExternal()}
        disabled={busy === 'join' || zoomStopping || zoomCleanupBlocked}
        className="w-full bg-[#0f2b46] py-6 text-base font-black text-[#f5f0e1] hover:bg-[#12365c]"
      >
        {busy === 'join' ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : !campus && !isPlatform && meeting.provider !== 'ZOOM' ? <ExternalLink className="ml-2 h-5 w-5" /> : <Video className="ml-2 h-5 w-5" />}
        {campus || isPlatform ? 'دخول غرفة الاجتماع الآن' : meeting.provider === 'ZOOM' ? 'دخول الاجتماع داخل الأكاديمية' : 'فتح رابط الاجتماع'}
      </Button>
    )}
    {campusExternalUrl && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-center text-sm">
      <p>الفيديو غير متاح داخل المتصفح عبر هذا الرابط. يمكنك المتابعة عبر المزوّد.</p>
      <a href={campusExternalUrl} target="_blank" rel="noopener noreferrer" className="font-bold underline">فتح الاجتماع في نافذة خارجية</a>
    </div>}
    {zoomConfig && (
      <div className="space-y-2">
        {showZoomAudioHint && (
          <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-950">
            {zoomAudioConnected
              ? 'أكّد Zoom اتصال قناة صوت الكمبيوتر. إن لم تسمع، تحقق من مكبر الصوت ومن تحكم Zoom. الميكروفون قد يبقى مكتومًا أو غير مسموح؛ فعّله لاحقًا من تحكم Zoom إن أردت الكلام. الكاميرا اختيارية، ورفضها لا يمنع حضورك.'
              : 'دخول الاجتماع لا يؤكد اتصال الصوت. اضغط «Join Audio» أو «الانضمام للصوت» من تحكم Zoom للسماع؛ يمكنك البقاء مستمعًا بلا كاميرا أو ميكروفون، وتفعيل أيٍّ منهما لاحقًا من تحكم Zoom.'}
          </div>
        )}
        {meeting.aiAssistantEnabled && meeting.minutesEnabled && (
          <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs font-semibold text-slate-700">
            <Button onClick={toggleTranscript} variant="outline" size="sm">
              {transcriptOn ? 'إيقاف تفريغ صوتي للمحضر' : 'تفعيل تفريغ صوتي للمحضر'}
            </Button>
            <p className="mt-2">يلتقط التفريغ كلامك من هذا الجهاز فقط، ولا يستمع تلقائياً إلى أصوات بقية أعضاء Zoom. يجب مراجعة التفريغ قبل اعتماد المحضر.</p>
            {transcriptError && <p role="alert" className="mt-2 text-red-600">{transcriptError}</p>}
          </div>
        )}
        {!campus && <div ref={zoomRootRef} className="min-h-[480px] w-full overflow-hidden rounded-xl bg-slate-950" dir="ltr" />}
        <Button variant="outline" className="min-h-11 w-full" disabled={zoomStopping}
          onClick={() => void stopZoom()}>
          {zoomStopping ? 'جارٍ مغادرة الاجتماع وإغلاق الاتصال…' : campus ? 'مغادرة الفيديو والبقاء في القاعة' : 'مغادرة الاجتماع'}
        </Button>
      </div>
    )}
    {zoomError && (
      <p role="alert" className="text-center text-sm font-bold text-red-600">{zoomError}</p>
    )}
    {joinedExternal && (
      <p className="text-center text-xs font-bold text-emerald-600">
        {aiDeviceMode ? 'فُتح رابط Zoom؛ تأكد من دخول المشرف الذكي عبر عميل Zoom ومن ظهور اسمه بين المشاركين. فتح الرابط وحده ليس إثباتًا لدخول الصوت.' : 'فُتح رابط الاجتماع في نافذة جديدة وسُجّلت محاولة الدخول.'}
      </p>
    )}
  </>

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0b1c30] p-4" dir="rtl">
      <div className={`w-full ${campus && headingToCampus ? 'max-w-6xl' : 'max-w-lg'} rounded-3xl bg-white p-4 shadow-2xl sm:p-6`}>
        <div className="mb-5 flex flex-col items-center gap-2 text-center">
          <AcademyLogo className="h-14 w-14" />
          <h1 className="text-lg font-black text-[#0f2b46]">{campus ? 'دعوة اجتماع في مقر الأكاديمية' : 'دعوة اجتماع إداري'}</h1>
          <p className="text-xs text-muted-foreground">أكاديمية AACT — قاعة الاجتماعات</p>
        </div>

        {activeCampusArrival && <div className="mb-4 space-y-3" aria-label="رحلة ضيف المقر">
          {meetingEntryControls}
        </div>}

        {!data && !failed ? (
          <div className="flex flex-col items-center gap-3 py-8 text-muted-foreground">
            <Loader2 className="h-7 w-7 animate-spin text-[#c9a227]" />
            <span className="text-sm font-bold">جارٍ التحقق من الدعوة…</span>
          </div>
        ) : failed ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <ShieldAlert className="h-9 w-9 text-red-500" />
            <p className="text-sm font-bold leading-relaxed text-[#0f2b46]">
              تعذّرت إعادة التحقق من الدعوة؛ أُخفيت تفاصيل الاجتماع وأُغلق الدخول مؤقتًا حتى يصل تأكيد جديد من الخادم.
            </p>
            <Button onClick={() => void load()} variant="outline" className="font-black">
              إعادة التحقق
            </Button>
          </div>
        ) : data?.level === 'NONE' || !meeting ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <ShieldAlert className="h-9 w-9 text-red-500" />
            <p className="text-sm font-bold leading-relaxed text-[#0f2b46]">
              {data?.problem === 'INVITE_EMAIL_MISMATCH'
                ? 'هذه الدعوة مخصصة لبريد آخر'
                : data?.problem === 'CLAIMED_BY_OTHER'
                  ? 'هذه الدعوة مستلَمة من حساب آخر'
                  : 'رابط الدعوة غير صالح أو ملغى أو منتهٍ'}
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {data?.problem === 'INVITE_EMAIL_MISMATCH'
                ? 'سجّل الخروج ثم ادخل أو أنشئ حسابك بالبريد نفسه الذي وصلته الدعوة. لا نعرض ذلك البريد هنا حمايةً لصاحبه.'
                : 'تأكد من نسخ الرابط كاملاً كما وصلك، أو تواصل مع إدارة الأكاديمية لتجديد الدعوة.'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#f7f3e8] p-4 ring-1 ring-[#e7dcba]">
              <div className="mb-1.5 text-sm font-black text-[#0f2b46]">{meeting.title}</div>
              <div className="space-y-1.5 text-xs font-semibold text-slate-600">
                <div className="flex items-center gap-1.5">
                  <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                  <span>{fmtDateTime(meeting.startsAt, meeting.timezone)}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Clock3 className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    من {fmtTime(meeting.startsAt, meeting.timezone)} إلى {fmtTime(meeting.endsAt, meeting.timezone)}
                    {' '}({meeting.timezone})
                  </span>
                </div>
                {meeting.hostName && (
                  <div className="flex items-center gap-1.5">
                    <User2 className="h-3.5 w-3.5 shrink-0" />
                    <span>المنظّم: {meeting.hostName}</span>
                  </div>
                )}
                {meeting.provider && (
                  <div className="flex items-center gap-1.5">
                    <Video className="h-3.5 w-3.5 shrink-0" />
                    <span>وسيلة الاجتماع: {PROVIDER_LABEL[meeting.provider] || meeting.provider}</span>
                  </div>
                )}
              </div>
            </div>

            {data?.level === 'FULL' && detailsAuthorized && !failed && (
              <>
                {meeting.description && (
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-600">{meeting.description}</p>
                )}
                {meeting.agenda && (
                  <div className="rounded-2xl border border-slate-200 p-4">
                    <div className="mb-1.5 text-xs font-black text-[#0f2b46]">جدول الأعمال</div>
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-600">{meeting.agenda}</p>
                  </div>
                )}
                {meeting.inviteeNames && meeting.inviteeNames.length > 0 && (
                  <div className="flex items-start gap-1.5 text-xs font-semibold text-slate-600">
                    <Users2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>المدعوون: {meeting.inviteeNames.join('، ')}</span>
                  </div>
                )}
                {data.attendance?.status && (
                  <div className="flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-700 ring-1 ring-emerald-200">
                    <CheckCircle2 className="h-4 w-4" />
                    {data.attendance.status === 'PRESENT'
                      ? 'حضورك مؤكد في هذا الاجتماع'
                      : data.attendance.status === 'ABSENT'
                        ? 'سجّلت الإدارة غيابك عن هذا الاجتماع'
                        : 'تم تسجيل انضمامك إلى هذا الاجتماع'}
                  </div>
                )}
                {meeting.aiAssistantEnabled && (
                  <div className="rounded-2xl bg-violet-50 p-4 ring-1 ring-violet-200">
                    <div className="mb-2 flex items-center gap-2 text-xs font-black text-violet-900">
                      <Sparkles className="h-4 w-4 text-violet-500" />
                      المشرف الذكي — عضو الاجتماع
                    </div>
                    <p className="mb-3 text-[11px] font-semibold leading-relaxed text-violet-700">
                      يشارك بملاحظات واقتراحات مهنية عند سؤاله، اعتمادًا على جدول الأعمال والملاحظات المكتوبة. الربط بالصوت المباشر والتدخل التلقائي لم يُفعّلا بعد، ولا يتخذ قرارات نيابة عن المجتمعين.
                    </p>
                    {assistantGreeting && (
                      <p className="mb-2 rounded-xl bg-white/70 px-3 py-2 text-xs font-bold leading-relaxed text-violet-900">{assistantGreeting}</p>
                    )}
                    {assistantAnswer && (
                      <p className="mb-2 whitespace-pre-wrap rounded-xl bg-white px-3 py-2 text-xs font-semibold leading-relaxed text-slate-700">{assistantAnswer}</p>
                    )}
                    {assistantError && (
                      <p className="mb-2 rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-600 ring-1 ring-red-200">{assistantError}</p>
                    )}
                    <div className="flex gap-2">
                      <input
                        value={question}
                        onChange={(e) => setQuestion(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') doAsk() }}
                        placeholder="اسأل المساعد عن جدول الأعمال…"
                        className="min-w-0 flex-1 rounded-xl border border-violet-200 bg-white px-3 py-2 text-xs font-semibold outline-none focus:border-violet-400"
                      />
                      <Button onClick={doAsk} disabled={failed || askBusy || !question.trim()} className="shrink-0 bg-violet-600 px-4 text-xs font-black text-white hover:bg-violet-700">
                        {askBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'اسأل المساعد'}
                      </Button>
                    </div>
                  </div>
                )}
                <div className="rounded-2xl border border-slate-200 p-4">
                  <div className="mb-2 text-xs font-black text-[#0f2b46]">ملاحظات المشاركين</div>
                  <p className="mb-3 text-[11px] font-semibold leading-relaxed text-slate-500">
                    ما يُكتب هنا يُحفظ باسم كاتبه ويُستخدم — مع جدول الأعمال — مصدرًا لمحضر الاجتماع الذي تراجعه الإدارة وتُعتمده.
                  </p>
                  {data.notes && data.notes.length > 0 ? (
                    <div className="mb-3 space-y-2">
                      {data.notes.map((n) => (
                        <div key={n.id} className="rounded-xl bg-slate-50 px-3 py-2">
                          <span className="text-[11px] font-black text-[#0f2b46]">{n.authorName}: </span>
                          <span className="whitespace-pre-wrap text-xs font-semibold leading-relaxed text-slate-600">{n.text}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mb-3 text-xs font-semibold text-slate-400">لا ملاحظات مكتوبة بعد.</p>
                  )}
                  <div className="flex gap-2">
                    <input
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') doNote() }}
                      placeholder="اكتب ملاحظة أو قرارًا اتُّفق عليه…"
                      className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold outline-none focus:border-[#c9a227]"
                    />
                    <Button onClick={doNote} disabled={failed || noteBusy || !noteText.trim()} className="shrink-0 bg-[#0f2b46] px-4 text-xs font-black text-[#f5f0e1] hover:bg-[#12365c]">
                      {noteBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : 'إضافة'}
                    </Button>
                  </div>
                </div>
              </>
            )}

            {data?.canOperateAi && detailsAuthorized && !failed && (
              <div className="rounded-xl border border-violet-200 bg-violet-50 px-3 py-3">
                <label className="flex cursor-pointer items-center gap-2 text-xs font-black text-violet-950">
                  <input type="checkbox" checked={aiDeviceMode} onChange={(e) => setAiDeviceMode(e.target.checked)} />
                  هذا جهاز المشرف الذكي المستقل — الانضمام كمشارك AI
                </label>
                <p className="mt-1 text-[11px] leading-relaxed text-violet-800">
                  اختر هذا على الجهاز المخصص فقط؛ الحساب الإداري مخوّل بالاستعلام عن سجلات الأكاديمية.
                  في Zoom يُفتح عميل Zoom المستقل، وليس Meeting SDK، ويحتاج ضبط مساري الصوت الافتراضيين.
                </p>
              </div>
            )}
            {data?.canOperateAi && detailsAuthorized && aiDeviceMode && meeting.provider === 'ZOOM' && joinWindowOpenNow && !failed && (
              <MeetingAiVoiceControl basePath={basePath} provider="ZOOM" />
            )}

            {actionError && (
              <p className="rounded-xl bg-red-50 px-3 py-2 text-center text-xs font-bold text-red-600 ring-1 ring-red-200">
                {actionError}
              </p>
            )}

            {cancelled ? (
              <div className="flex flex-col items-center gap-2 py-2 text-center">
                <ShieldAlert className="h-8 w-8 text-red-500" />
                <p className="text-sm font-bold text-[#0f2b46]">أُلغي هذا الاجتماع من الإدارة — الدخول مغلق.</p>
              </div>
            ) : ended ? (
              <div className="flex flex-col items-center gap-2 py-2 text-center">
                <Clock3 className="h-8 w-8 text-slate-400" />
                <p className="text-sm font-bold text-[#0f2b46]">انتهى هذا الاجتماع وأُغلق الدخول إليه.</p>
              </div>
            ) : data?.loginRequired ? (
                <div className="space-y-3">
                  <p className="text-center text-xs leading-relaxed text-muted-foreground">
                    هذه الدعوة شخصية لك. أنشئ حساب زائر سريعًا هنا — حساب ضيف للاجتماعات فقط، بلا أي حقوق أكاديمية —
                    وستدخل إلى الاجتماع مباشرة إذا كان باب الدخول مفتوحًا، بلا تأكيد بريد.
                  </p>
                  <input
                    value={regName || data?.myInvite?.inviteeName || ''}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="الاسم الكامل"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-semibold outline-none focus:border-[#c9a227]"
                  />
                  <input
                    type="email"
                    dir="ltr"
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-left text-sm font-semibold outline-none focus:border-[#c9a227]"
                  />
                  <input
                    type="password"
                    dir="ltr"
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') doRegister() }}
                    placeholder="كلمة المرور (6 أحرف على الأقل)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-left text-sm font-semibold outline-none focus:border-[#c9a227]"
                  />
                  <input
                    tabIndex={-1}
                    autoComplete="off"
                    value={regWebsite}
                    onChange={(e) => setRegWebsite(e.target.value)}
                    className="hidden"
                    aria-hidden="true"
                  />
                  {regError && (
                    <p className="rounded-xl bg-red-50 px-3 py-2 text-center text-xs font-bold text-red-600 ring-1 ring-red-200">{regError}</p>
                  )}
                  <Button
                    onClick={doRegister}
                    disabled={regBusy}
                    className="w-full bg-[#0f2b46] py-6 text-base font-black text-[#f5f0e1] hover:bg-[#12365c]"
                  >
                    {regBusy ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : <UserPlus className="ml-2 h-5 w-5" />}
                    {campus ? 'تسجيل والذهاب إلى قاعة المقر' : 'تسجيل ودخول القاعة'}
                  </Button>
                  <p className="text-center text-xs leading-relaxed text-muted-foreground">
                    لديك حساب أصلًا؟{' '}
                    <button type="button" onClick={goLogin} className="font-black text-[#0f2b46] underline underline-offset-2">
                      سجّل الدخول
                    </button>{' '}
                    {campus ? ' وستعود تلقائيًا إلى قاعة المقر بعد الدخول.' : ' وستعود إلى هذا الاجتماع مباشرة.'}
                  </p>
                </div>
            ) : data?.level === 'CLAIMABLE' ? (
              <div className="space-y-3">
                <p className="text-center text-xs leading-relaxed text-muted-foreground">
                  هذه الدعوة لم تُربط بحسابك بعد. أكّد حضورك لربطها بهذا الحساب وعرض تفاصيل الاجتماع كاملة.
                </p>
                <Button
                  onClick={() => void doClaim(campus)}
                  disabled={busy === 'claim'}
                  className="w-full bg-[#0f2b46] py-6 text-base font-black text-[#f5f0e1] hover:bg-[#12365c]"
                >
                  {busy === 'claim' ? <Loader2 className="ml-2 h-5 w-5 animate-spin" /> : <CheckCircle2 className="ml-2 h-5 w-5" />}
                  {campus ? 'تأكيد الدعوة والذهاب إلى قاعة المقر' : 'تأكيد حضوري بهذا الحساب'}
                </Button>
              </div>
            ) : data?.level === 'FULL' && detailsAuthorized ? (
              joinWindowOpenNow && !failed ? (
                <div className="space-y-3">
                  {!activeCampusArrival && meetingEntryControls}
                  {revealedPasscode && (
                    <div className="flex items-center justify-center gap-1.5 rounded-xl bg-[#f7f3e8] px-3 py-2 text-xs font-bold text-[#0f2b46] ring-1 ring-[#e7dcba]">
                      <KeyRound className="h-4 w-4" /> رمز دخول الاجتماع: {revealedPasscode}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2 rounded-2xl border border-slate-200 p-4 text-center">
                  <p className="text-xs font-bold text-slate-600">يفتح الدخول قبل الموعد بـ15 دقيقة</p>
                  <p className="text-base font-black text-[#0f2b46]">{formatCountdown(opensAtMs - nowMs)}</p>
                  <p className="text-[11px] font-semibold text-muted-foreground">
                    يفتح الدخول عند {fmtTime(data.joinOpensAt, meeting.timezone)} — تبقى في هذه الصفحة وسيظهر زر الدخول تلقائياً.
                  </p>
                </div>
              )
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
