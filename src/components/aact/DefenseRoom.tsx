'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/lib/store'
import { getSharedAudio, playOnSharedAudio, unlockAudioOnFirstGesture } from '@/lib/audioPlayer'
import { GeminiLiveAgent as VoiceAgent } from '@/lib/voice/geminiLiveAgent'
import type { VoiceState as AgentVoiceState } from '@/lib/voice/voiceStateMachine'
import { useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import { ManagedDefenseVoicePanel } from '@/components/aact/ManagedDefenseVoicePanel'
import { PublicDefenseQuestionPlayback } from '@/components/aact/PublicDefenseQuestionPlayback'
import type { ManagedDefenseVoiceScope } from '@/lib/managed-defense-voice'
import { AcademyLogo } from '@/components/aact/Shell'
import {
  Bot, Video, VideoOff, Mic, MicOff, Send, Loader2, Gavel, Users2,
  Phone, PhoneOff, Sparkles, Volume2, Radio, CalendarClock, User2, Captions,
  Disc, FileSignature, ShieldCheck, Network, MonitorUp,
} from 'lucide-react'

// ===== أنواع Web Speech (مطابقة لنمط AIChatView) =====
interface SpeechRecognitionEventLike {
  resultIndex: number
  results: { length: number; [i: number]: { 0: { transcript: string }; isFinal: boolean } }
}
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onresult: ((e: SpeechRecognitionEventLike) => void) | null
  onerror: ((e: any) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
function getRecognition(): SpeechRecognitionLike | null {
  const w = window as any
  const SR = w.SpeechRecognition || w.webkitSpeechRecognition
  if (!SR) return null
  const rec: SpeechRecognitionLike = new SR()
  rec.lang = 'ar-SA'
  rec.continuous = true
  rec.interimResults = true
  rec.maxAlternatives = 1
  return rec
}

interface DefenseMsg {
  id: string
  role: string // AI_EXPERT | STUDENT | SYSTEM | TRANSCRIPT | AI_NOTE | ROOM_MESSAGE
  senderName?: string
  content: string
  score?: number | null
  createdAt: string
}

interface Participant {
  peerId: string
  name: string
  role: string
  tz?: string | null
  joinedAt?: string
}

interface DefenseThesis {
  id: string
  title: string
  abstract: string
  defenseDate?: string | null
  committee?: string | null
  agentMember?: string | null
  defenseMeetingUrl?: string | null
  defenseStatus?: string | null
  needsReview?: boolean | null
  aiScore?: number | null
  aiRecommendation?: string | null
  defenseMinutes?: string | null
  recordingSize?: number | null
}

const ICE_SERVERS_FALLBACK: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
]

// خريطة ترجمة حالة اتصال كل نظير إلى شارة واضحة داخل القاعة
const PEER_STATE_LABEL: Record<string, { label: string; cls: string }> = {
  connected: { label: 'متصل — جودة جيدة', cls: 'bg-emerald-500/25 text-emerald-200' },
  connecting: { label: 'جاري الاتصال…', cls: 'bg-amber-500/25 text-amber-200' },
  disconnected: { label: 'تعذر الاتصال — إعادة محاولة', cls: 'bg-red-500/25 text-red-200' },
  failed: { label: 'فشل الاتصال', cls: 'bg-red-500/25 text-red-200' },
}

function fmtTz(tz?: string | null): string {
  if (!tz) return ''
  try {
    const t = new Intl.DateTimeFormat('ar', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date())
    return `${tz.split('/').pop() || tz} ${t}`
  } catch {
    return ''
  }
}

function safeText(value: unknown, fallback = ''): string {
  const text = String(value ?? '').trim()
  return text || fallback
}

function parseCommitteeNames(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.map((x) => safeText(x)).filter(Boolean).slice(0, 10)
    if (typeof parsed === 'string') return parsed.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 10)
    if (parsed && typeof parsed === 'object') return Object.values(parsed).map((x) => safeText(x)).filter(Boolean).slice(0, 10)
  } catch {
    // Legacy committee names may be plain comma-separated text, not JSON.
  }
  return raw.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 10)
}

function safeArabicDate(value?: string | null): string {
  if (!value) return 'قريباً'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'موعد يحتاج إعادة جدولة'
  return date.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

export function DefenseRoom({
  thesis,
  onFinished,
  mode = 'student',
  guestInviteToken,
  expectedSessionId,
}: {
  thesis: DefenseThesis
  onFinished?: () => void
  guestInviteToken?: string
  expectedSessionId?: string | null
  mode?: 'student' | 'committee'
}) {
  const { toast } = useToast()
  const [roomOpen, setRoomOpen] = useState(false)
  const [messages, setMessages] = useState<DefenseMsg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [camOn, setCamOn] = useState(true)
  const [speaking, setSpeaking] = useState(false)
  const [sttSupported, setSttSupported] = useState(true)
  const [lastScore, setLastScore] = useState<number | null>(null)
  const defenseUnderReview = thesis.defenseStatus === 'NEEDS_REVIEW' || thesis.needsReview === true
  const [finished, setFinished] = useState(thesis.defenseStatus === 'COMPLETED')
  const [managedRoom, setManagedRoom] = useState<boolean | null>(expectedSessionId ? true : null)
  const [managedState, setManagedState] = useState<string | null>(null)
  const [roomDraft, setRoomDraft] = useState<{ sessionId: string; requestId: string; content: string } | null>(null)
  const [roomChatBusy, setRoomChatBusy] = useState(false)
  const [advisorScope, setAdvisorScope] = useState<ManagedDefenseVoiceScope | null>(null)
  // Transport callbacks retain a ref; rendering uses the verified state.
  const [activeRoomSessionId, setActiveRoomSessionId] = useState<string | null>(expectedSessionId ?? null)
  const [aiScore, setAiScore] = useState<number | null>(thesis.aiScore ?? null)
  const [aiRec, setAiRec] = useState<string | null>(thesis.aiRecommendation ?? null)
  const [minutes, setMinutes] = useState<string | null>(thesis.defenseMinutes ?? null)

  // ===== 12.3: القاعة متعددة الأطراف (WebRTC) =====
  const [participants, setParticipants] = useState<Participant[]>([])
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({})
  const [connected, setConnected] = useState(false)
  const [connectionInterrupted, setConnectionInterrupted] = useState(false)

  // ===== إتمام القاعة: خوادم ICE/TURN + شاشة تجهيز الأجهزة + كتم المايك + مشاركة الشاشة + جودة الاتصال =====
  const [preJoin, setPreJoin] = useState(false)
  const [iceServers, setIceServers] = useState<RTCIceServer[]>(ICE_SERVERS_FALLBACK)
  const [hasTurn, setHasTurn] = useState(false)
  const [micOn, setMicOn] = useState(true)
  const [sharing, setSharing] = useState(false)
  const [peerStates, setPeerStates] = useState<Record<string, string>>({})
  const [deviceReady, setDeviceReady] = useState(false)
  const iceServersRef = useRef<RTCIceServer[]>(ICE_SERVERS_FALLBACK)
  const screenStreamRef = useRef<MediaStream | null>(null)

  // ===== 12.3: التفريغ الصوتي الحي + ملاحظات المستشار الذكي =====
  const [transcriptOn, setTranscriptOn] = useState(false)
  const transcriptCountRef = useRef(0)
  const transcriptRecRef = useRef<SpeechRecognitionLike | null>(null)
  const transcriptResumeRef = useRef(false)
  const transcriptPausedForSpeechRef = useRef(false)
  const aiInterjectingRef = useRef(false)
  const lastInterjectionAtRef = useRef(0)
  const lastSpokenMessageIdRef = useRef<string | null>(null)
  const suppressLocalTtsRef = useRef(false)

  // ===== مشرف صوتي متدفق داخل الفيديو كونفرنس — Gemini Live مثل زر الاتصال =====
  const [liveAdvisorOn, setLiveAdvisorOn] = useState(false)
  const [liveAdvisorState, setLiveAdvisorState] = useState<AgentVoiceState>('IDLE')
  const [liveAdvisorLevel, setLiveAdvisorLevel] = useState(0)
  const [liveUserCaption, setLiveUserCaption] = useState('')
  const [liveAiCaption, setLiveAiCaption] = useState('')
  const [liveThesisContext, setLiveThesisContext] = useState('')
  const [resumeHint, setResumeHint] = useState(false)
  const liveAdvisorRef = useRef<VoiceAgent | null>(null)
  // تسوية دقائق الصوت: كل جلسة مباشرة تُنشأ للمشرف الصوتي تُسجَّل هنا، وعند
  // الإيقاف أو مغادرة القاعة أو إغلاق المكوّن تُسوّى عبر /api/ai/live-usage
  // — بنفس نمط محطة الاجتماعات (MeetingInviteView) حتى لا تُسترد محجوزاتها
  // كاملة آخر الليل رغم استعمالها.
  const pendingLiveUsageSessions = useRef(new Map<string, number>())
  const settleLiveUsageSessions = useCallback(() => {
    const sessions = [...pendingLiveUsageSessions.current.entries()]
    pendingLiveUsageSessions.current.clear()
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
          pendingLiveUsageSessions.current.set(sessionId, startedAt)
          toast({ title: 'تعذر تسوية جلسة المشرف الصوتي', description: 'تعذر تسجيل دقائق الجلسة الصوتية؛ ستتم إعادة المحاولة عند الإيقاف التالي.', variant: 'destructive' })
        }
      }).catch(() => {
        pendingLiveUsageSessions.current.set(sessionId, startedAt)
        toast({ title: 'تعذر تسوية جلسة المشرف الصوتي', description: 'تعذر الاتصال بخدمة تسجيل دقائق الصوت.', variant: 'destructive' })
      })
    }
  }, [toast])

  // ===== 12.3: تسجيل الجلسة وأرشفتها =====
  const [recState, setRecState] = useState<'IDLE' | 'RECORDING' | 'SAVING' | 'SAVED' | 'FAILED' | 'NA'>('IDLE')
  const recorderRef = useRef<MediaRecorder | null>(null)
  const recChunksRef = useRef<Blob[]>([])
  const recStartRef = useRef(0)
  const recordingAudioCtxRef = useRef<AudioContext | null>(null)
  const recordingAudioDestRef = useRef<MediaStreamAudioDestinationNode | null>(null)
  const recordingAudioNodesRef = useRef<AudioNode[]>([])
  const recordingAudioKeysRef = useRef<Set<string>>(new Set())
  const recordingMixedStreamRef = useRef<MediaStream | null>(null)
  const advisorAudioStreamRef = useRef<MediaStream | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const ttsSerialRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  const myPeerId = useRef<string>('')
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map())
  const processedSignalIdsRef = useRef<Set<string>>(new Set())
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const thesisIdRef = useRef(thesis.id)
  const sessionIdRef = useRef<string | null>(expectedSessionId ?? null)
  const wakeLockRef = useRef<any>(null)
  const roomSessionKey = useMemo(() => `aact-defense-room:${thesis.id}:${expectedSessionId || 'legacy'}:${mode}`, [thesis.id, expectedSessionId, mode])

  const committee = useMemo(() => parseCommitteeNames(thesis.committee), [thesis.committee])
  const thesisTitle = useMemo(() => safeText(thesis.title, 'بحث تخرج بدون عنوان'), [thesis.title])
  const thesisAbstract = useMemo(() => safeText(thesis.abstract, 'لا يوجد ملخص محفوظ للبحث'), [thesis.abstract])
  const isStudent = mode === 'student'
  // وضع الضيف المدعو: اعتماد القاعة برمز الدعوة عند الانضمام ثم بسرّ جلسة يصدره الخادم
  const guestSecretRef = useRef<string | null>(null)
  const roomBody = useCallback(
    (extra: Record<string, any>) => {
      const scoped = { ...extra, sessionId: sessionIdRef.current || undefined }
      if (!guestInviteToken) return scoped
      return {
        ...scoped,
        ...(['access','join'].includes(String(extra.action))
          ? { inviteToken: guestInviteToken }
          : { guestSecret: guestSecretRef.current || undefined }),
      }
    },
    [guestInviteToken]
  )

  async function sendRoomMessage() {
    const draft = roomDraft
    if (!draft || !managedRoom || managedState !== 'IN_PROGRESS' || !connected || roomChatBusy ||
        draft.sessionId !== sessionIdRef.current || !draft.content.trim() || !myPeerId.current) return
    setRoomChatBusy(true)
    try {
      await api('/api/defense/room', { method: 'POST', body: JSON.stringify(roomBody({
        thesisId: thesisIdRef.current, peerId: myPeerId.current, action: 'message',
        requestId: draft.requestId, content: draft.content,
      })) })
      setRoomDraft(current => current?.requestId === draft.requestId ? null : current)
    } catch (error) {
      toast({ title: 'تعذر إرسال الرسالة', description: error instanceof Error ? error.message : 'أعد المحاولة؛ لن يتكرر الحفظ بنفس معرف الرسالة.', variant: 'destructive' })
    } finally { setRoomChatBusy(false) }
  }

  const cleanupRecordingMixer = useCallback(() => {
    recordingAudioNodesRef.current.forEach((node) => { try { node.disconnect() } catch {} })
    recordingAudioNodesRef.current = []
    recordingAudioKeysRef.current.clear()
    recordingAudioDestRef.current?.stream.getTracks().forEach((track) => {
      // لا نوقف كاميرا/مايك الطالب أو Streams المشاركين؛ نوقف فقط مسار الخلط الداخلي.
      try { track.stop() } catch {}
    })
    recordingMixedStreamRef.current = null
    try { recordingAudioCtxRef.current?.close() } catch {}
    recordingAudioCtxRef.current = null
    recordingAudioDestRef.current = null
  }, [])

  const ensureRecordingMixer = useCallback((): MediaStreamAudioDestinationNode | null => {
    if (recordingAudioDestRef.current) return recordingAudioDestRef.current
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) return null
      const ctx = new Ctx() as AudioContext
      recordingAudioCtxRef.current = ctx
      recordingAudioDestRef.current = ctx.createMediaStreamDestination()
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
      return recordingAudioDestRef.current
    } catch {
      return null
    }
  }, [])

  const addAudioStreamToRecording = useCallback((stream: MediaStream | null | undefined, key: string, gainValue = 1) => {
    if (!stream || recorderRef.current?.state !== 'recording') return
    if (!stream.getAudioTracks().some((track) => track.readyState === 'live')) return
    if (recordingAudioKeysRef.current.has(key)) return
    const dest = ensureRecordingMixer()
    const ctx = recordingAudioCtxRef.current
    if (!dest || !ctx) return
    try {
      const source = ctx.createMediaStreamSource(stream)
      const gain = ctx.createGain()
      gain.gain.value = gainValue
      source.connect(gain)
      gain.connect(dest)
      recordingAudioNodesRef.current.push(source, gain)
      recordingAudioKeysRef.current.add(key)
    } catch {}
  }, [ensureRecordingMixer])

  const buildRecordingStream = useCallback((): MediaStream | null => {
    const videoSource = sharing && screenStreamRef.current ? screenStreamRef.current : streamRef.current
    const mixed = new MediaStream()
    videoSource?.getVideoTracks().slice(0, 1).forEach((track) => mixed.addTrack(track))

    const dest = ensureRecordingMixer()
    if (dest) {
      // بعد إنشاء MediaRecorder سنعيد استدعاء addAudioStreamToRecording، لكن نضيف مسار الوجهة الآن إلى التسجيل.
      dest.stream.getAudioTracks().forEach((track) => mixed.addTrack(track))
    } else {
      streamRef.current?.getAudioTracks().slice(0, 1).forEach((track) => mixed.addTrack(track))
    }

    recordingMixedStreamRef.current = mixed
    return mixed.getTracks().length ? mixed : streamRef.current
  }, [ensureRecordingMixer, sharing])

  // دعم التعرف الصوتي + جلب خوادم ICE/TURN من إعدادات المنصة (عبر NAT)
  useEffect(() => {
    const w = window as any
    setSttSupported(!!(w.SpeechRecognition || w.webkitSpeechRecognition))
    return () => {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      peersRef.current.forEach(pc => pc.close()); peersRef.current.clear()
      recognitionRef.current?.abort()
      transcriptRecRef.current?.abort()
      liveAdvisorRef.current?.stop()
      liveAdvisorRef.current = null
      settleLiveUsageSessions()
      cleanupRecordingMixer()
      streamRef.current?.getTracks().forEach((t) => t.stop())
      screenStreamRef.current?.getTracks().forEach((t) => t.stop())
      audioRef.current?.pause()
    }
  }, [cleanupRecordingMixer, thesis.id, guestInviteToken, settleLiveUsageSessions])

  // فتح قناة الصوت بأول لمسة داخل القاعة — لضمان نطق الخبير على iOS
  useEffect(() => {
    unlockAudioOnFirstGesture()
  }, [])

  // إذا أغلق الهاتف/المتصفح الجلسة مؤقتاً، نعرض تنبيهاً للرجوع للقاعة بدل أن يضيع الطالب.
  useEffect(() => {
    try { setResumeHint(!!sessionStorage.getItem(roomSessionKey)) } catch {}
  }, [roomSessionKey])

  // إبقاء الشاشة مستيقظة أثناء الفيديو قدر الإمكان على الأجهزة التي تدعم Wake Lock.
  useEffect(() => {
    if (!roomOpen) return
    let cancelled = false
    const requestWakeLock = async () => {
      try {
        const lock = await (navigator as any).wakeLock?.request?.('screen')
        if (!cancelled && lock) wakeLockRef.current = lock
      } catch {}
    }
    requestWakeLock()
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && roomOpen) requestWakeLock()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      try { wakeLockRef.current?.release?.() } catch {}
      wakeLockRef.current = null
    }
  }, [roomOpen])

  // تمرير تلقائي
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, interim])

  // ===== نطق رسائل خبير الذكاء الاصطناعي (مع تعليق التفريغ أثناء النطق) =====
  const speak = useCallback(async (text: string, opts: { force?: boolean } = {}) => {
    // صوت TTS الفصيح يبقى موجوداً كخيار احتياطي فقط، ولا يعمل تلقائياً أثناء المشرف المتدفق.
    // يعمل تلقائياً فقط عندما يضغط الطالب «تفريغ نصي احتياطي»، أو يدوياً عبر زر إعادة السماع.
    if (liveAdvisorRef.current || suppressLocalTtsRef.current) return
    if (!opts.force && !transcriptResumeRef.current) return
    const ttsSerial = ++ttsSerialRef.current
    let wasTranscribing = false
    try {
      audioRef.current?.pause()
      // أثناء نطق الخبير نوقف التفريغ الحي حتى لا يلتقط صوت المكبرات ولا يعيد تشغيل نفسه قبل انتهاء الصوت.
      wasTranscribing = transcriptResumeRef.current
      if (wasTranscribing) {
        transcriptPausedForSpeechRef.current = true
        transcriptRecRef.current?.stop()
      }
      const firstBlock = text.split('\n').filter(Boolean).slice(0, 4).join(' ').slice(0, 900)
      setSpeaking(true)
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: firstBlock, speed: 1.0 }),
      })
      if (!res.ok) throw new Error('TTS failed')
      if (liveAdvisorRef.current || ttsSerial !== ttsSerialRef.current) return
      const blob = await res.blob()
      if (liveAdvisorRef.current || ttsSerial !== ttsSerialRef.current) return
      const url = URL.createObjectURL(blob)
      // العنصر الصوتي الدائم المشترك — يسمح به iOS بعد فتحه بأول لمسة
      const audio = getSharedAudio()
      audioRef.current = audio
      try {
        const captured = (audio as any).captureStream?.() || (audio as any).mozCaptureStream?.()
        if (captured) addAudioStreamToRecording(captured, 'ai:tts-shared', 1.2)
      } catch {}
      const resume = () => {
        URL.revokeObjectURL(url)
        if (ttsSerial === ttsSerialRef.current) setSpeaking(false)
        transcriptPausedForSpeechRef.current = false
        if (wasTranscribing && !liveAdvisorRef.current) { try { transcriptRecRef.current?.start() } catch {} }
      }
      audio.onended = resume
      audio.onerror = resume
      const ok = await playOnSharedAudio(url)
      if (!ok) throw new Error('autoplay blocked')
    } catch {
      transcriptPausedForSpeechRef.current = false
      if (wasTranscribing && !liveAdvisorRef.current && ttsSerial === ttsSerialRef.current) { try { transcriptRecRef.current?.start() } catch {} }
      if (ttsSerial === ttsSerialRef.current) setSpeaking(false)
    }
  }, [addAudioStreamToRecording])

  const buildDefenseVoiceContext = useCallback((overrideMessages?: DefenseMsg[], thesisContextOverride = '') => {
    const recent = (overrideMessages || messages)
      .slice(-10)
      .map((m) => `${m.role === 'AI_EXPERT' ? 'سؤال رسمي' : m.role === 'AI_NOTE' ? 'مداخلة سابقة' : m.role === 'TRANSCRIPT' ? 'كلام الطالب' : m.role === 'STUDENT' ? 'إجابة مكتوبة' : 'نظام'}: ${m.content.slice(0, 450)}`)
      .join('\n')
    return `أنت الآن داخل قاعة فيديو كونفرنس لمناقشة بحث تخرج، ولست في دردشة نصية. المطلوب صوت متدفق طبيعي مثل مكالمة مباشرة.

هويتك داخل القاعة: المستشار الذكي عضو لجنة استشاري حاضر مع الطالب واللجنة. لا تقرأ نصاً فصيحاً جامداً، ولا تنتظر دائماً نهاية إجابة رسمية. تحدث كإنسان أكاديمي: قاطع بلطف عند الحاجة، علّق على كلام الطالب، صحح له المسار، اطلب مثالاً أو دليلاً، ثم اترك له فرصة يكمل.

أسلوبك الصوتي المطلوب: عربي محادثة طبيعي قريب من الشامي/الفلسطيني إن تكلم الطالب بهذه اللهجة. تجنب العربية الفصحى الإخبارية والرسمية إلا عند المصطلحات الأكاديمية فقط. جملة إلى ثلاث جمل قصيرة. استخدم عبارات طبيعية مثل: "تمام، فهمت عليك"، "اسمح لي أوقفك هون شوي"، "النقطة جيدة بس بدها دليل". ممنوع الأسلوب الآلي، وممنوع تعداد النقاط.

موضوع المناقشة: ${thesisTitle}
سياق البحث المعالج: ${(thesisContextOverride || liveThesisContext || thesisAbstract).slice(0, 6000)}
اللجنة المعلنة: ${committee.join('، ') || 'لجنة الأكاديمية'}

آخر ما ظهر في القاعة:
${recent || 'بدأت الجلسة للتو.'}

قاعدة مهمة: إذا بدأ الطالب يتكلم لا تصمت طويلاً. تفاعل معه كمشرف يناقش لا كسؤال وجواب. ومع ذلك لا تعطِ قرار نجاح أو رسوب؛ القرار النهائي للجنة البشرية.`
  }, [committee, liveThesisContext, messages, thesisAbstract, thesisTitle])

  const stopLiveAdvisor = useCallback(() => {
    liveAdvisorRef.current?.stop()
    liveAdvisorRef.current = null
    settleLiveUsageSessions()
    advisorAudioStreamRef.current = null
    suppressLocalTtsRef.current = false
    setLiveAdvisorOn(false)
    setLiveAdvisorState('IDLE')
    setLiveAdvisorLevel(0)
    setLiveUserCaption('')
    setLiveAiCaption('')
  }, [settleLiveUsageSessions])

  const startLiveAdvisor = useCallback(async (initialMessages?: DefenseMsg[]) => {
    if (!isStudent || finished || liveAdvisorRef.current) return
    // ألغِ أي نطق TTS محلي قبل تشغيل Gemini Live حتى لا يظهر صوتان متداخلان.
    suppressLocalTtsRef.current = true
    ttsSerialRef.current++
    try {
      const a = audioRef.current || getSharedAudio()
      a.pause()
      a.removeAttribute('src')
      a.load()
    } catch {}
    try { window.speechSynthesis?.cancel() } catch {}
    setSpeaking(false)
    if (transcriptResumeRef.current) {
      transcriptRecRef.current?.stop()
      transcriptRecRef.current = null
      transcriptResumeRef.current = false
      setTranscriptOn(false)
    }
    recognitionRef.current?.abort()
    setListening(false)
    setInterim('')
    let processedContext = liveThesisContext
    if (!processedContext) {
      try {
        const response = await api<{ context: string }>(`/api/defense/context?thesisId=${encodeURIComponent(thesis.id)}`)
        processedContext = response.context || ''
        setLiveThesisContext(processedContext)
      } catch {
        processedContext = ''
      }
    }
    const agent = new VoiceAgent({
      onSessionCreated: (sessionId) => pendingLiveUsageSessions.current.set(sessionId, Date.now()),
      context: buildDefenseVoiceContext(initialMessages, processedContext),
      purpose: 'DISCUSSION',
      thesisId: thesis.id,
      // صوت أخف من Charon الافتراضي حتى لا يظهر صوت الرجل الفصيح داخل المناقشة.
      voice: 'Aoede',
      logEndpoint: '/api/defense',
      logExtra: { action: 'live-turn', thesisId: thesis.id },
      onState: (s) => {
        setLiveAdvisorState(s)
        setSpeaking(s === 'AI_SPEAKING')
      },
      onLevel: (lvl) => setLiveAdvisorLevel((prev) => prev * 0.55 + lvl * 0.45),
      onUserCaption: (t) => setLiveUserCaption(t),
      onAiCaption: (t) => setLiveAiCaption(t),
      onOutputStream: (stream) => {
        advisorAudioStreamRef.current = stream
        if (stream) addAudioStreamToRecording(stream, 'ai:gemini-live', 1.25)
      },
      onTurnComplete: ({ userText, aiText }) => {
        const nowIso = new Date().toISOString()
        const items: DefenseMsg[] = []
        if (userText.trim()) items.push({ id: `live-u-${Date.now()}`, role: 'TRANSCRIPT', content: `محادثة صوتية مباشرة: ${userText.trim()}`, createdAt: nowIso })
        if (aiText.trim()) items.push({ id: `live-a-${Date.now()}`, role: 'AI_NOTE', content: `مداخلة صوتية مباشرة: ${aiText.trim()}`, createdAt: nowIso })
        if (items.length) setMessages((prev) => [...prev, ...items])
        setLiveUserCaption('')
        setLiveAiCaption('')
      },
      onInterrupted: () => setLiveAiCaption(''),
      onError: (msg) => {
        toast({ title: 'تنبيه المشرف الصوتي', description: msg, variant: 'destructive' })
        // انقطاع اتصال Live نهائي: سوِّ الجلسات المحجوزة بدل تركها لتسوية الليل.
        if (String(msg || '').includes('انقطع اتصال Gemini Live')) settleLiveUsageSessions()
      },
    })
    liveAdvisorRef.current = agent
    setLiveAdvisorOn(true)
    setLiveAdvisorState('THINKING')
    agent.start().catch((e: any) => {
      stopLiveAdvisor()
      toast({
        title: 'تعذر تشغيل المشرف الصوتي المتدفق',
        description: String(e?.message || 'تأكد من صلاحية Gemini Live والمايكروفون ثم أعد المحاولة'),
        variant: 'destructive',
      })
    })
  }, [addAudioStreamToRecording, buildDefenseVoiceContext, finished, isStudent, liveThesisContext, stopLiveAdvisor, thesis.id, toast])

  const toggleLiveAdvisor = useCallback(() => {
    if (liveAdvisorRef.current || liveAdvisorOn) stopLiveAdvisor()
    else startLiveAdvisor()
  }, [liveAdvisorOn, startLiveAdvisor, stopLiveAdvisor])

  // ===== 12.3: إشارات WebRTC =====
  const sendSignal = useCallback(async (type: string, payload: any, to?: string | null) => {
    try {
      await api('/api/defense/room', {
        method: 'POST',
        body: JSON.stringify(roomBody({ thesisId: thesisIdRef.current, peerId: myPeerId.current, action: 'signal', type, payload, to: to || null })),
      })
    } catch {}
  }, [roomBody])

  const getOrCreatePeer = useCallback(
    async (remotePeerId: string, initiator: boolean): Promise<RTCPeerConnection> => {
      let pc = peersRef.current.get(remotePeerId)
      if (pc) return pc
      // خوادم ICE من إعدادات المنصة (STUN + TURN عند تهيئته) — TURN يضمن الاتصال عبر NAT الصارم
      pc = new RTCPeerConnection({ iceServers: iceServersRef.current })
      peersRef.current.set(remotePeerId, pc)

      streamRef.current?.getTracks().forEach((t) => {
        try { pc!.addTrack(t, streamRef.current!) } catch {}
      })

      pc.onicecandidate = (e) => {
        if (e.candidate) sendSignal('ICE', e.candidate.toJSON(), remotePeerId)
      }
      pc.ontrack = (e) => {
        const stream = e.streams[0]
        if (stream) setRemoteStreams((prev) => ({ ...prev, [remotePeerId]: stream }))
      }
      pc.onconnectionstatechange = () => {
        if (!pc) return
        // شارة حية لحالة كل اتصال داخل القاعة
        setPeerStates((prev) => ({ ...prev, [remotePeerId]: pc!.connectionState }))
        if (['failed', 'closed'].includes(pc.connectionState)) {
          pc.close()
          peersRef.current.delete(remotePeerId)
          setRemoteStreams((prev) => {
            const n = { ...prev }
            delete n[remotePeerId]
            return n
          })
        }
      }

      if (initiator) {
        try {
          const offer = await pc.createOffer()
          await pc.setLocalDescription(offer)
          sendSignal('OFFER', { sdp: pc.localDescription }, remotePeerId)
        } catch {}
      }
      return pc
    },
    [sendSignal]
  )

  const flushIce = useCallback(async (remotePeerId: string, pc: RTCPeerConnection) => {
    const queue = pendingIceRef.current.get(remotePeerId) || []
    for (const c of queue) {
      try { await pc.addIceCandidate(c) } catch {}
    }
    pendingIceRef.current.delete(remotePeerId)
  }, [])

  const processSignals = useCallback(
    async (signals: { id: string; from: string; to?: string | null; type: string; payload: any }[]) => {
      for (const sig of signals) {
        if (processedSignalIdsRef.current.has(sig.id)) continue
        try {
          if (sig.type === 'OFFER') {
            const pc = await getOrCreatePeer(sig.from, false)
            await pc.setRemoteDescription(new RTCSessionDescription(sig.payload.sdp))
            await flushIce(sig.from, pc)
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            sendSignal('ANSWER', { sdp: pc.localDescription }, sig.from)
          } else if (sig.type === 'ANSWER') {
            const pc = peersRef.current.get(sig.from)
            if (pc && pc.signalingState !== 'stable' && sig.payload?.sdp) {
              await pc.setRemoteDescription(new RTCSessionDescription(sig.payload.sdp))
              await flushIce(sig.from, pc)
            }
          } else if (sig.type === 'ICE') {
            const pc = peersRef.current.get(sig.from)
            if (pc && pc.remoteDescription) {
              try { await pc.addIceCandidate(sig.payload) } catch {}
            } else {
              const q = pendingIceRef.current.get(sig.from) || []
              q.push(sig.payload)
              pendingIceRef.current.set(sig.from, q)
            }
          } else if (sig.type === 'BYE') {
            const pc = peersRef.current.get(sig.from)
            if (pc) pc.close()
            peersRef.current.delete(sig.from)
            setRemoteStreams((prev) => {
              const n = { ...prev }
              delete n[sig.from]
              return n
            })
          }
          processedSignalIdsRef.current.add(sig.id)
        } catch {}
      }
    },
    [getOrCreatePeer, sendSignal, flushIce]
  )

  // حلقة الاستطلاع: نبض + مشاركون + إشارات + رسائل
  const startPolling = useCallback(() => {
    if (pollRef.current) return
    let polling = false
    let lastContact = Date.now()
    let activeTimer: ReturnType<typeof setInterval> | null = null
    const isCurrentPoll = () => !!activeTimer && pollRef.current === activeTimer
    const closeTransport = (reconnect = false) => {
      if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
      peersRef.current.forEach(pc => pc.close()); peersRef.current.clear()
      streamRef.current?.getTracks().forEach(track => track.stop()); streamRef.current = null
      screenStreamRef.current?.getTracks().forEach(track => track.stop()); screenStreamRef.current = null
      setParticipants([]); setRemoteStreams({}); setPeerStates({}); setConnected(false); setRoomOpen(false); setSharing(false); setDeviceReady(false)
      pendingIceRef.current.clear(); processedSignalIdsRef.current.clear()
      myPeerId.current = ''; guestSecretRef.current = null
      setConnectionInterrupted(reconnect); setResumeHint(reconnect)
      if (!reconnect) { try { sessionStorage.removeItem(roomSessionKey) } catch {} }
    }
    const tick = async () => {
      if (polling) return
      polling = true
      try {
        const heartbeat = await api<{ managedState?: string }>('/api/defense/room', {
          method: 'POST',
          body: JSON.stringify(roomBody({ thesisId: thesisIdRef.current, peerId: myPeerId.current, action: 'heartbeat' })),
        })
        if (!isCurrentPoll()) return
        if (sessionIdRef.current && heartbeat.managedState === 'COMPLETED') {
          setManagedState('COMPLETED'); setFinished(true); closeTransport(); return
        }
        const d = await api<{ participants: Participant[]; signals: any[]; messages: DefenseMsg[]; defenseStatus?: string; managedSession?: boolean; managedState?: string | null; advisorScope?: ManagedDefenseVoiceScope | null }>(
          `/api/defense/room?thesisId=${encodeURIComponent(thesisIdRef.current)}&peerId=${encodeURIComponent(myPeerId.current)}${sessionIdRef.current ? '&sessionId=' + encodeURIComponent(sessionIdRef.current) : ''}${guestInviteToken ? `&guestSecret=${encodeURIComponent(guestSecretRef.current || '')}` : ''}`
        )
        if (!isCurrentPoll()) return
        lastContact = Date.now(); setConnectionInterrupted(false)
        setManagedRoom(d.managedSession === true)
        setManagedState(d.managedState ?? null)
        setAdvisorScope(d.advisorScope ?? null)
        if (d.managedSession && d.managedState === 'COMPLETED') { setFinished(true); closeTransport(); return }
        setParticipants(d.participants || [])
        const incomingMessages = d.messages || []
        setMessages((prev) => {
          const incoming = incomingMessages
          if (incoming.length !== prev.length || (incoming.length > 0 && prev.length > 0 && incoming[incoming.length - 1].id !== prev[prev.length - 1].id)) {
            return incoming
          }
          return prev
        })
        const latestLiveInterjection = [...incomingMessages].reverse().find((m) => m.role === 'AI_NOTE')
        if (!liveAdvisorRef.current && transcriptResumeRef.current && latestLiveInterjection && latestLiveInterjection.id !== lastSpokenMessageIdRef.current) {
          lastSpokenMessageIdRef.current = latestLiveInterjection.id
          speak(latestLiveInterjection.content)
        }
        await processSignals(d.signals || [])
        // فتح اتصالات WebRTC مع كل مشارك جديد (أصغر معرف يبادر بالعرض لتفادي التضارب)
        for (const p of d.participants || []) {
          if (p.peerId === myPeerId.current || p.role === 'AI') continue
          if (!peersRef.current.has(p.peerId) && myPeerId.current < p.peerId) {
            getOrCreatePeer(p.peerId, true)
          }
        }
        // إغلاق اتصالات المشاركين الذين غادروا
        const onlineIds = new Set((d.participants || []).map((p) => p.peerId))
        for (const [pid, pc] of peersRef.current) {
          if (!onlineIds.has(pid)) {
            pc.close()
            peersRef.current.delete(pid)
            setRemoteStreams((prev) => {
              const n = { ...prev }
              delete n[pid]
              return n
            })
          }
        }
      } catch (error) {
        if (!isCurrentPoll()) return
        const status = (error as { status?: number })?.status
        setAdvisorScope(null)
        if (sessionIdRef.current) {
          if (status === 401 || status === 403 || status === 409) {
            closeTransport()
            toast({ title: 'أُغلقت قاعة هذه المحاولة', description: 'تغيرت صلاحية الدخول أو انتهت المحاولة. حدّث الصفحة قبل إعادة الانضمام.', variant: 'destructive' })
          } else {
            setConnectionInterrupted(true)
            if (Date.now() - lastContact > 15_000) {
              closeTransport(true)
              toast({ title: 'انقطع الاتصال بالقاعة', description: 'يمكنك العودة إلى المحاولة نفسها دون إعادة بدء المناقشة أو اعتبار الانقطاع غياباً.' })
            }
          }
        }
      } finally { polling = false }
    }
    activeTimer = setInterval(tick, 2000)
    pollRef.current = activeTimer
    void tick()
  }, [processSignals, getOrCreatePeer, speak, roomBody, guestInviteToken, roomSessionKey, toast])

  // ===== دخول القاعة: كاميرا + مايك + انضمام للغرفة =====
  // ===== شاشة التجهيز (Pre-join): معاينة الكاميرا والمايك قبل الانضمام — كما في قاعات الاجتماعات الاحترافية =====
  const openPreJoin = useCallback(async () => {
    try {
      const scope = await api<{ sessionId: string | null; managedSession: boolean; managedState?: string }>('/api/defense/room', {
        method: 'POST', body: JSON.stringify(roomBody({ thesisId: thesisIdRef.current, action: 'access' })),
      })
      sessionIdRef.current = scope.sessionId
      setActiveRoomSessionId(scope.sessionId)
      setManagedRoom(scope.managedSession); setManagedState(scope.managedState ?? null)
      const params = new URLSearchParams({ thesisId: thesisIdRef.current })
      if (scope.sessionId) params.set('sessionId', scope.sessionId)
      if (guestInviteToken) params.set('inviteToken', guestInviteToken)
      const ice = await api<{ iceServers: RTCIceServer[]; hasTurn: boolean }>('/api/webrtc/config?' + params)
      if (ice.iceServers?.length) { iceServersRef.current = ice.iceServers; setIceServers(ice.iceServers); setHasTurn(!!ice.hasTurn) }
    } catch (error) {
      toast({ title: 'القاعة غير متاحة', description: error instanceof Error ? error.message : 'تحقق من موعد المناقشة وصلاحياتك', variant: 'destructive' })
      return
    }
    setPreJoin(true)
    if (!streamRef.current) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
        streamRef.current = stream
        setCamOn(true)
        setMicOn(true)
        setDeviceReady(true)
        setTimeout(() => {
          if (videoRef.current) {
            videoRef.current.srcObject = stream
            videoRef.current.play().catch(() => {})
          }
        }, 250)
      } catch {
        streamRef.current = null
        setDeviceReady(false)
        toast({
          title: 'تعذر تشغيل الكاميرا/المايك',
          description: isStudent
            ? 'تحقق من صلاحيات المتصفح — يمكنك أيضاً متابعة المناقشة نصياً دون كاميرا'
            : 'ستظهر كعضو متصل بلا كاميرا — يمكنك الاستماع والتحدث عبر المحادثة النصية',
          variant: 'destructive',
        })
      }
    }
  }, [isStudent, toast, roomBody, guestInviteToken])

  // الانضمام الفعلي للقاعة بعد التجهيز
  const joinNow = useCallback(async () => {
    setPreJoin(false)
    setResumeHint(false)
    setConnectionInterrupted(false)
    try { sessionStorage.setItem(roomSessionKey, new Date().toISOString()) } catch {}
    setRoomOpen(true)
    if (streamRef.current) {
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = streamRef.current!
          videoRef.current.play().catch(() => {})
        }
      }, 250)
    }
    myPeerId.current = 'p_' + Math.random().toString(36).slice(2, 10)
    let tz = ''
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone } catch {}
    try {
      const joinRes = await api<{ guestSecret?: string }>('/api/defense/room', {
        method: 'POST',
        body: JSON.stringify(roomBody({
          thesisId: thesisIdRef.current,
          peerId: myPeerId.current,
          action: 'join',
          name: isStudent ? undefined : 'عضو لجنة — الإدارة',
          role: isStudent ? 'STUDENT' : 'COMMITTEE',
          tz,
        })),
      })
      if (joinRes?.guestSecret) guestSecretRef.current = joinRes.guestSecret
      setConnected(true)
      startPolling()
    } catch (e: any) {
      setRoomOpen(false)
      setConnected(false)
      streamRef.current?.getTracks().forEach(track => track.stop()); streamRef.current = null
      setDeviceReady(false)
      try { sessionStorage.removeItem(roomSessionKey) } catch {}
      toast({ title: 'تعذر الانضمام للقاعة', description: e.message, variant: 'destructive' })
    }
  }, [isStudent, roomSessionKey, startPolling, toast, roomBody])

  // مغادرة القاعة نظيفة
  const leaveRoom = useCallback(
    async (silent = false) => {
      setRoomOpen(false)
      setConnected(false)
      setResumeHint(false)
      setConnectionInterrupted(false)
      try { sessionStorage.removeItem(roomSessionKey) } catch {}
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
      peersRef.current.forEach((pc) => pc.close())
      peersRef.current.clear()
      setRemoteStreams({})
      setPeerStates({})
      screenStreamRef.current?.getTracks().forEach((t) => t.stop())
      screenStreamRef.current = null
      setSharing(false)
      setParticipants([])
      if (myPeerId.current) {
        api('/api/defense/room', {
          method: 'POST',
          body: JSON.stringify(roomBody({ thesisId: thesisIdRef.current, peerId: myPeerId.current, action: 'leave' })),
        }).catch(() => {})
        myPeerId.current = ''
      }
      // حفظ التسجيل عند الخروج إن كانت الجلسة جارية قيد التسجيل
      if (recorderRef.current && recorderRef.current.state === 'recording') {
        await stopAndSaveRecording(isStudent && !finished)
      }
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      transcriptRecRef.current?.abort()
      transcriptRecRef.current = null
      setTranscriptOn(false)
      transcriptResumeRef.current = false
      stopLiveAdvisor()
      recognitionRef.current?.abort()
      audioRef.current?.pause()
      setSpeaking(false)
      if (!silent) setInterim('')
    },
    [isStudent, finished, roomSessionKey, roomBody]
  )

  // ===== 12.3: تسجيل الجلسة كاملة: فيديو الطالب + صوته + صوت المشرف الذكي + أصوات أعضاء اللجنة عبر WebRTC =====
  const startRecording = useCallback(() => {
    if (!isStudent || !streamRef.current) {
      setRecState('NA')
      return
    }
    try {
      const recordStream = buildRecordingStream()
      if (!recordStream) throw new Error('لا يوجد مسار قابل للتسجيل')
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus') ? 'video/webm;codecs=vp8,opus' : 'video/webm'
      const rec = new MediaRecorder(recordStream, { mimeType: mime, videoBitsPerSecond: 250000, audioBitsPerSecond: 96000 })
      recChunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) recChunksRef.current.push(e.data)
      }
      rec.onstop = () => {}
      rec.start(2000)
      recStartRef.current = Date.now()
      recorderRef.current = rec
      // بعد بدء MediaRecorder يصبح المكسر نشطاً، فنضيف كل مصادر الصوت المتاحة حالياً.
      addAudioStreamToRecording(streamRef.current, 'local:student', 1)
      Object.entries(remoteStreams).forEach(([peerId, stream]) => addAudioStreamToRecording(stream, `remote:${peerId}`, 1))
      addAudioStreamToRecording(advisorAudioStreamRef.current, 'ai:gemini-live', 1.25)
      setRecState('RECORDING')
    } catch {
      cleanupRecordingMixer()
      setRecState('NA')
    }
  }, [addAudioStreamToRecording, buildRecordingStream, cleanupRecordingMixer, isStudent, remoteStreams])

  useEffect(() => {
    if (recorderRef.current?.state !== 'recording') return
    Object.entries(remoteStreams).forEach(([peerId, stream]) => addAudioStreamToRecording(stream, `remote:${peerId}`, 1))
    addAudioStreamToRecording(advisorAudioStreamRef.current, 'ai:gemini-live', 1.25)
  }, [addAudioStreamToRecording, remoteStreams])

  const stopAndSaveRecording = useCallback(
    async (showToast = true) => {
      const rec = recorderRef.current
      if (!rec || rec.state === 'inactive') return
      setRecState('SAVING')
      const durationSec = Math.round((Date.now() - recStartRef.current) / 1000)
      await new Promise<void>((resolve) => {
        rec.onstop = () => resolve()
        rec.stop()
      })
      recorderRef.current = null
      cleanupRecordingMixer()
      try {
        const blob = new Blob(recChunksRef.current, { type: 'video/webm' })
        if (blob.size > 20 * 1024 * 1024) {
          setRecState('FAILED')
          if (showToast) toast({ title: 'التسجيل طويل جداً', description: 'تجاوز 20 ميجابايت — سيُعتمد محضر الجلسة والتفريغ النصي بدلاً منه', variant: 'destructive' })
          return
        }
        const dataUrl = await new Promise<string>((resolve) => {
          const fr = new FileReader()
          fr.onloadend = () => resolve(String(fr.result))
          fr.readAsDataURL(blob)
        })
        await api('/api/defense', {
          method: 'POST',
          body: JSON.stringify({ thesisId: thesisIdRef.current, action: 'save-recording', dataUrl, mime: 'video/webm', durationSec }),
        })
        setRecState('SAVED')
        if (showToast) toast({ title: 'أُرشيف تسجيل الجلسة', description: 'حُفظ فيديو الجلسة مع صوت الطالب والمشرف الذكي وأعضاء اللجنة المتصلين' })
      } catch (e: any) {
        setRecState('FAILED')
      }
    },
    [cleanupRecordingMixer, toast]
  )

  // ===== 12.3: التفريغ الصوتي الحي (يغذي المستشار الذكي للتحليل الفوري) =====
  const toggleTranscript = () => {
    if (transcriptOn) {
      transcriptRecRef.current?.stop()
      transcriptRecRef.current = null
      setTranscriptOn(false)
      transcriptResumeRef.current = false
      return
    }
    if (!sttSupported) {
      toast({ title: 'غير مدعوم', description: 'متصفحك لا يدعم التفريغ الصوتي — استخدم Chrome/Edge', variant: 'destructive' })
      return
    }
    const rec = getRecognition()
    if (!rec) return
    transcriptRecRef.current = rec
    transcriptResumeRef.current = true
    rec.onresult = (e) => {
      let finalText = ''
      let interimText = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText += r[0].transcript
        else interimText += r[0].transcript
      }
      if (interimText) setInterim(interimText)
      if (finalText.trim()) {
        setInterim('')
        const spokenChunk = finalText.trim()
        // حفظ التفريغ + طلب مداخلة المستشار في نفس الطلب حتى لا يسكت بعد السؤال الأول.
        transcriptCountRef.current++
        const now = Date.now()
        const wantsInterjection = !aiInterjectingRef.current && now - lastInterjectionAtRef.current > 7000
        if (wantsInterjection) {
          aiInterjectingRef.current = true
          lastInterjectionAtRef.current = now
        }
        api<{ ok: boolean; note?: DefenseMsg | null }>('/api/defense', { method: 'POST', body: JSON.stringify({ thesisId: thesisIdRef.current, action: 'transcript', text: spokenChunk }) })
          .then((d) => {
            if (!d.note) return
            setMessages((prev) => (prev.some((m) => m.id === d.note!.id) ? prev : [...prev, d.note!]))
            lastSpokenMessageIdRef.current = d.note.id
            speak(d.note.content)
          })
          .catch(() => {})
          .finally(() => {
            if (wantsInterjection) aiInterjectingRef.current = false
          })
      }
    }
    rec.onerror = () => {}
    rec.onend = () => {
      // استئناف الاستماع المستمر — إلا إذا كنا نوقفه مؤقتاً أثناء نطق الخبير
      if (transcriptPausedForSpeechRef.current) return
      if (transcriptResumeRef.current && transcriptRecRef.current) {
        setTimeout(() => { try { transcriptRecRef.current?.start() } catch {} }, 400)
      } else {
        setTranscriptOn(false)
      }
    }
    try {
      rec.start()
      setTranscriptOn(true)
    } catch {}
  }

  const start = async () => {
    setBusy(true)
    try {
      const d = await api<{ messages: DefenseMsg[] }>('/api/defense', {
        method: 'POST',
        body: JSON.stringify({ thesisId: thesisIdRef.current, action: 'start' }),
      })
      setMessages(d.messages)
      // شغّل المشرف الصوتي المتدفق مع بداية المناقشة؛ هذا يستخدم Gemini Live صوت-إلى-صوت بدل قراءة TTS آلية.
      if (isStudent) {
        startLiveAdvisor(d.messages)
      } else {
        const lastAi = [...d.messages].reverse().find((m) => m.role === 'AI_EXPERT')
        if (lastAi) speak(lastAi.content)
      }
      startRecording() // 12.3: بدء تسجيل الجلسة مع بدء المناقشة
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const sendAnswer = async (text?: string) => {
    const answer = (text ?? input).trim()
    if (defenseUnderReview) {
      toast({ title: 'المناقشة قيد مراجعة اللجنة', description: 'تم إغلاق إرسال الإجابات حتى تعتمد اللجنة النتيجة.' })
      return
    }
    if (!answer || busy) return
    setBusy(true)
    setInput('')
    setInterim('')
    try {
      const d = await api<{ messages: DefenseMsg[]; completed?: boolean; aiScore?: number; aiRecommendation?: string; minutes?: string }>('/api/defense', {
        method: 'POST',
        body: JSON.stringify({ thesisId: thesisIdRef.current, action: 'answer', text: answer }),
      })
      setMessages(d.messages)
      const studentMsg = [...d.messages].reverse().find((m) => m.role === 'STUDENT')
      if (studentMsg?.score != null) setLastScore(studentMsg.score)
      const lastAi = [...d.messages].reverse().find((m) => m.role === 'AI_EXPERT')
      if (lastAi && !liveAdvisorRef.current) speak(lastAi.content)
      if (d.completed) {
        setFinished(true)
        setAiScore(d.aiScore ?? null)
        setAiRec(d.aiRecommendation ?? null)
        setMinutes(d.minutes ?? null)
        stopAndSaveRecording()
        onFinished?.()
      }
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const endSession = async () => {
    if (defenseUnderReview) {
      toast({ title: 'المناقشة قيد مراجعة اللجنة', description: 'تم إغلاق إنهاء المناقشة حتى تعتمد اللجنة النتيجة.' })
      return
    }
    setBusy(true)
    try {
      const d = await api<{ messages: DefenseMsg[]; aiScore?: number; aiRecommendation?: string; minutes?: string }>('/api/defense', {
        method: 'POST',
        body: JSON.stringify({ thesisId: thesisIdRef.current, action: 'end' }),
      })
      setMessages(d.messages)
      setFinished(true)
      setAiScore(d.aiScore ?? null)
      setAiRec(d.aiRecommendation ?? null)
      setMinutes(d.minutes ?? null)
      audioRef.current?.pause()
      stopLiveAdvisor()
      setSpeaking(false)
      await stopAndSaveRecording()
      onFinished?.()
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  const toggleMic = () => {
    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return
    }
    const rec = getRecognition()
    if (!rec) {
      setSttSupported(false)
      return
    }
    recognitionRef.current = rec
    rec.continuous = false
    rec.onresult = (e) => {
      let finalText = ''
      let interimText = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText += r[0].transcript
        else interimText += r[0].transcript
      }
      if (finalText) sendAnswer(finalText)
      else setInterim(interimText)
    }
    rec.onerror = () => setListening(false)
    rec.onend = () => setListening(false)
    try {
      rec.start()
      setListening(true)
    } catch {
      setListening(false)
      toast({ title: 'تعذر بدء الاستماع', description: 'أغلق التطبيقات التي تستخدم المايكروفون وحاول مجدداً', variant: 'destructive' })
    }
  }

  const toggleCam = () => {
    const next = !camOn
    setCamOn(next)
    streamRef.current?.getVideoTracks().forEach((t) => (t.enabled = next))
  }

  const toggleMicMute = () => {
    const next = !micOn
    setMicOn(next)
    streamRef.current?.getAudioTracks().forEach((t) => (t.enabled = next))
  }

  // مشاركة الشاشة (عرض شرائح البحث للجنة) — استبدال مسار الفيديو مؤقتاً في كل الاتصالات
  const restoreCameraTrack = useCallback(async () => {
    if (streamRef.current) {
      const camTrack = streamRef.current.getVideoTracks()[0]
      if (camTrack) {
        for (const [, pc] of peersRef.current) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
          try { await sender?.replaceTrack(camTrack) } catch {}
        }
      }
    }
    setTimeout(() => {
      if (videoRef.current && streamRef.current) {
        videoRef.current.srcObject = streamRef.current
        videoRef.current.play().catch(() => {})
      }
    }, 150)
  }, [])

  const toggleScreenShare = useCallback(async () => {
    try {
      if (sharing) {
        // إعادة كاميرا الطالب بدل الشاشة
        screenStreamRef.current?.getTracks().forEach((t) => t.stop())
        screenStreamRef.current = null
        setSharing(false)
        await restoreCameraTrack()
        toast({ title: 'عُرضت كاميرتك مجدداً', description: 'انتهت مشاركة الشاشة' })
        return
      }
      const display = await (navigator.mediaDevices as any).getDisplayMedia({ video: true, audio: false })
      screenStreamRef.current = display
      const screenTrack = display.getVideoTracks()[0]
      if (screenTrack) {
        // إن أنهى المتصفح المشاركة من شريط المتصفح نستعيد الكاميرا تلقائياً
        screenTrack.addEventListener('ended', () => {
          screenStreamRef.current = null
          setSharing(false)
          restoreCameraTrack()
        })
        for (const [, pc] of peersRef.current) {
          const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
          try { await sender?.replaceTrack(screenTrack) } catch {}
        }
      }
      setSharing(true)
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = display
          videoRef.current.play().catch(() => {})
        }
      }, 150)
      toast({ title: 'مشاركة الشاشة تعمل', description: 'يتلقى أعضاء اللجنة والمستشار الذكي شاشتك الآن — عُرض شرائح بحثك' })
    } catch {
      toast({ title: 'تعذرت مشاركة الشاشة', description: 'اسمح بالوصول أو اختر نافذة للعرض', variant: 'destructive' })
    }
  }, [sharing, restoreCameraTrack, toast])

  const answeredCount = messages.filter((m) => m.role === 'STUDENT').length
  const inProgress = messages.length > 0 && !finished
  const others = participants.filter((p) => p.peerId !== myPeerId.current && p.role !== 'AI')
  const connectedCommitteeNames = new Set(others.map((o) => o.name))
  const liveAdvisorLabel = liveAdvisorOn
    ? liveAdvisorState === 'AI_SPEAKING'
      ? 'يتحدث معك الآن بصوت متدفق…'
      : liveAdvisorState === 'USER_SPEAKING'
        ? 'يسمعك الآن ويتابع كلامك…'
        : liveAdvisorState === 'THINKING'
          ? 'يفكر في مداخلة قصيرة…'
          : 'المشرف الصوتي المتدفق يعمل'
    : 'عضو فعلي — اضغط تشغيل الصوت المتدفق'

  // ===== شاشة التجهيز (Pre-join) =====
  if (preJoin && !roomOpen) {
    return (
      <div className="overflow-hidden rounded-2xl border-2 border-[#0f2b46]/20 bg-[#0a1f36] shadow-2xl">
        <div className="bg-[#0f2b46] px-4 py-3 text-white">
          <h3 className="flex items-center gap-2 text-sm font-black">
            <Video className="h-4 w-4 text-[#e0b83a]" /> تجهيز الأجهزة قبل دخول قاعة المناقشة
          </h3>
          <p className="mt-1 text-[11px] text-white/70">تأكد من ظهورك بوضوح وسماع المايك — ثم انضم للقاعة في الموعد</p>
        </div>
        <div className="grid gap-4 p-4 md:grid-cols-2">
          <div className="relative aspect-video overflow-hidden rounded-xl bg-black ring-2 ring-[#c9a227]/60">
            {camOn && streamRef.current && deviceReady ? (
              <video ref={videoRef} muted playsInline className="h-full w-full object-cover [transform:scaleX(-1)]" />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-white/50">
                <AcademyLogo size={64} className="opacity-80" />
                <VideoOff className="h-8 w-8" />
                <span className="text-[11px] font-bold">
                  {deviceReady ? 'الكاميرا موقفة — اضغط زر الكاميرا لتشغيلها' : 'جاري تشغيل الكاميرا والمايك…'}
                </span>
              </div>
            )}
          </div>
          <div className="space-y-3">
            <div className="rounded-xl border border-white/10 bg-white/5 p-3.5 text-[11px] leading-relaxed text-white/80">
              <p className="mb-1.5 font-black text-[#e0b83a]">قائمة تحقق سريعة</p>
              <p>✅ مكان مضاء من الأمام وخلفية هادئة</p>
              <p>✅ سماعات بدل مكبرات الصوت (أفضل جودة ولا صدى)</p>
              <p>✅ اتصال إنترنت مستقر — يفضّل Wi-Fi قوي أو سلكي</p>
              <p className="mt-1.5 flex items-center gap-1 text-[10px] font-bold text-white/60">
                <Network className="h-3 w-3" /> حالة الشبكة: {hasTurn ? 'خادم TURN مهيأ — اتصال مضمون عبر أي شبكة (NAT/شركات)' : 'اتصال مباشر P2P عبر STUN — يُنصح بتهيئة TURN للشبكات الصارمة'}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant={camOn ? 'default' : 'outline'} onClick={toggleCam}
                className={`flex-1 border-white/25 font-bold ${camOn ? 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]' : 'bg-transparent text-white hover:bg-white/10'}`}>
                {camOn ? <Video className="ml-1 h-3.5 w-3.5" /> : <VideoOff className="ml-1 h-3.5 w-3.5" />} {camOn ? 'الكاميرا تعمل' : 'الكاميرا موقفة'}
              </Button>
              <Button size="sm" variant={micOn ? 'default' : 'outline'} onClick={toggleMicMute}
                className={`flex-1 border-white/25 font-bold ${micOn ? 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]' : 'bg-transparent text-white hover:bg-white/10'}`}>
                {micOn ? <Mic className="ml-1 h-3.5 w-3.5" /> : <MicOff className="ml-1 h-3.5 w-3.5" />} {micOn ? 'المايك يعمل' : 'المايك مكتوم'}
              </Button>
            </div>
            <div className="flex gap-2">
              <Button onClick={joinNow} className="flex-1 bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                <Video className="ml-2 h-4 w-4" /> انضم إلى القاعة الآن
              </Button>
              <Button variant="outline" onClick={() => setPreJoin(false)} className="border-white/25 bg-transparent font-bold text-white hover:bg-white/10">
                رجوع
              </Button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ===== بطاقة القاعة داخل تبويب بحث التخرج =====
  if (!roomOpen) {
    return (
      <div className="rounded-2xl border border-[#0f2b46]/15 bg-gradient-to-l from-[#0f2b46] to-[#12365c] p-5 text-white">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-black">
              <Video className="h-5 w-5 text-[#e0b83a]" /> قاعة المناقشة عبر الفيديو كونفرنس
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-white/80">
              مناقشتك تتم داخل المنصة عبر قاعة فيديو كونفرنس متعددة الأطراف: يجتمع الطالب مع أعضاء اللجنة.
              يمكن استدعاء المناقش الذكي اختيارياً — موعدك:{' '}
              <strong>{safeArabicDate(thesis.defenseDate)}</strong>
              {' '}— اللجنة: {committee.join('، ') || 'ستُعلن'}{thesis.agentMember ? ` + عضو الوكيل` : ''}
            </p>
            {finished && aiScore != null && (
              <p className="mt-1.5 text-xs font-black text-[#e0b83a]">انتهت جلستك — تقييم خبير الذكاء: {aiScore}/100 (النتيجة النهائية لدى اللجنة البشرية)</p>
            )}
            {resumeHint && !finished && (
              <p className="mt-3 rounded-xl border border-[#e0b83a]/40 bg-[#e0b83a]/15 p-3 text-[11px] font-bold leading-5 text-[#fff3c4]">
                يبدو أن جلسة مناقشة كانت مفتوحة ثم انقطع الاتصال أو علّق المتصفح. اضغط «العودة إلى القاعة» لاستكمال الجلسة دون تحويلك للرئيسية.
              </p>
            )}
          </div>
          <Button
            onClick={() => {
              if (finished && (managedRoom || expectedSessionId)) { onFinished?.(); return }
              if (finished) { setRoomOpen(true); setConnected(true); startPolling() }
              else void openPreJoin()
            }}
            className="bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]"
          >
            <Video className="ml-2 h-4 w-4" /> {finished ? (managedRoom || expectedSessionId ? 'تحديث حالة المناقشة المكتملة' : isStudent ? 'مراجعة الجلسة والمحضر' : 'عرض سجل الجلسة') : resumeHint ? 'العودة إلى القاعة' : 'الدخول إلى القاعة'}
          </Button>
        </div>
      </div>
    )
  }

  // ===== قاعة المناقشة الكاملة =====
  return (
    <div className="overflow-hidden rounded-2xl border-2 border-[#0f2b46]/20 bg-[#0a1f36] shadow-2xl">
      {/* شريط علوي */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0f2b46] px-4 py-3 text-white">
        <div className="flex items-center gap-2">
          <Radio className="h-4 w-4 animate-pulse text-red-400" />
          <span className="text-xs font-black">قاعة المناقشة — فيديو كونفرنس مباشر داخل المنصة</span>
          {connected && <Badge className="bg-emerald-500/20 text-[9px] font-black text-emerald-300 hover:bg-emerald-500/20">متصل</Badge>}
          <Badge className="gap-1 bg-white/10 text-[9px] font-bold text-white/70 hover:bg-white/10" title={hasTurn ? 'خادم TURN مهيأ — الاتصال مضمون عبر NAT وشبكات الشركات' : 'اتصال مباشر عبر STUN — أضف TURN من إعدادات النظام للشبكات الصارمة'}>
            <Network className="h-3 w-3" /> {hasTurn ? 'TURN مفعل' : 'P2P / STUN'}
          </Badge>
          {sharing && (
            <Badge className="gap-1 bg-emerald-500/20 text-[9px] font-black text-emerald-300 hover:bg-emerald-500/20">
              <MonitorUp className="h-3 w-3" /> شاشتك معروضة على اللجنة
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          {isStudent && recState === 'RECORDING' && (
            <Badge className="gap-1 bg-red-500/20 text-[9px] font-black text-red-300 hover:bg-red-500/20">
              <Disc className="h-3 w-3 animate-pulse" /> تسجيل الجلسة كامل: الطالب + المشرف الذكي + أعضاء اللجنة
            </Badge>
          )}
          <Badge className="bg-white/10 text-[10px] text-white hover:bg-white/10">
            <CalendarClock className="ml-1 h-3 w-3" />
            {safeArabicDate(thesis.defenseDate)}
          </Badge>
          {thesis.defenseMeetingUrl && (
            <a
              href={thesis.defenseMeetingUrl}
              target="_blank"
              rel="noreferrer"
              className="rounded-full bg-[#c9a227] px-2.5 py-1 text-[10px] font-black text-black transition hover:bg-[#e0b83a]"
              title="رابط اجتماع خارجي بديل وضعه الإدارة لهذه المناقشة">
              الاجتماع الخارجي (Zoom)
            </a>
          )}
        </div>
      </div>

      {/* شبكة الفيديو متعددة الأطراف */}
      <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3 lg:grid-cols-4">
        {/* بلاطتي */}
        <div className="relative aspect-video overflow-hidden rounded-xl bg-black ring-2 ring-[#c9a227]">
          {camOn && streamRef.current ? (
            <video ref={videoRef} muted playsInline className="h-full w-full object-cover [transform:scaleX(-1)]" />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-white/60">
              <VideoOff className="h-6 w-6" />
              <span className="text-[10px] font-bold">{camOn ? 'جاري تشغيل الكاميرا…' : 'الكاميرا موقفة'}</span>
            </div>
          )}
          <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-black text-white">
            {isStudent ? 'أنت (الباحث)' : 'أنت (اللجنة)'}{fmtTz(Intl.DateTimeFormat().resolvedOptions().timeZone) && ` · ${fmtTz(Intl.DateTimeFormat().resolvedOptions().timeZone)}`}
          </span>
        </div>

        {/* Old AI tile is only available in the legacy room. */}
        {managedRoom === false && <div className={`relative aspect-video overflow-hidden rounded-xl bg-gradient-to-bl from-[#12365c] to-[#0a1f36] ${(speaking || liveAdvisorOn) ? 'ring-2 ring-emerald-400' : 'ring-1 ring-white/20'}`}>
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-2 text-center">
            <div className={`rounded-full bg-[#c9a227] p-3 text-[#0f2b46] ${(speaking || liveAdvisorState === 'AI_SPEAKING') ? 'animate-pulse' : ''}`}>
              <Bot className="h-6 w-6" />
            </div>
            <span className="text-[10px] font-black text-white">المستشار الذكي (AI)</span>
            <span className="text-[9px] text-[#e0b83a]">{liveAdvisorLabel}</span>
            {liveAdvisorOn && (
              <div className="mt-1 h-1.5 w-20 overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${Math.min(100, Math.round(liveAdvisorLevel * 100))}%` }} />
              </div>
            )}
          </div>
        </div>}

        {/* المشاركون المتصلون فعلياً عبر WebRTC */}
        {others.map((p) => {
          const st = peerStates[p.peerId]
          const stInfo = st ? PEER_STATE_LABEL[st] : null
          return (
            <div key={p.peerId} className="relative aspect-video overflow-hidden rounded-xl bg-black ring-2 ring-emerald-500/60">
              {remoteStreams[p.peerId] ? (
                <RemoteVideo stream={remoteStreams[p.peerId]} />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-white/60">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span className="text-[9px] font-bold">جاري الاتصال…</span>
                </div>
              )}
              <span className="absolute bottom-1.5 right-1.5 max-w-[90%] truncate rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-black text-white">
                {p.name}{p.tz ? ` · ${fmtTz(p.tz)}` : ''}
              </span>
              {stInfo && (
                <span className={`absolute top-1.5 right-1.5 rounded-md px-1.5 py-0.5 text-[8px] font-black ${stInfo.cls}`}>
                  {stInfo.label}
                </span>
              )}
            </div>
          )
        })}

        {/* أعضاء اللجنة المعلنون غير المتصلين بعد */}
        {committee.filter((n) => !connectedCommitteeNames.has(n)).slice(0, 3).map((name, i) => (
          <div key={i} className="relative aspect-video overflow-hidden rounded-xl bg-gradient-to-bl from-slate-700 to-slate-900 ring-1 ring-white/20">
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5">
              <div className="rounded-full bg-white/15 p-3 text-white"><Gavel className="h-5 w-5" /></div>
              <span className="max-w-[90%] truncate text-[10px] font-black text-white">{name}</span>
              <span className="text-[9px] text-white/50">عضو لجنة — يتصل من موقعه عند الموعد</span>
            </div>
          </div>
        ))}
        {thesis.agentMember && !connectedCommitteeNames.has(thesis.agentMember) && (
          <div className="relative aspect-video overflow-hidden rounded-xl bg-gradient-to-bl from-purple-800 to-slate-900 ring-1 ring-white/20">
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5">
              <div className="rounded-full bg-white/15 p-3 text-white"><Users2 className="h-5 w-5" /></div>
              <span className="max-w-[90%] truncate text-[10px] font-black text-white">{thesis.agentMember}</span>
              <span className="text-[9px] text-white/50">عضو الوكيل الدولي</span>
            </div>
          </div>
        )}
      </div>

      {/* شفافية دور المستشار الذكي + القرار للجنة البشرية */}
      <div className="mx-3 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[10px] font-bold leading-relaxed text-emerald-200">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        المستشار الذكي (ذكاء اصطناعي) حاضر كعضو فعلي بصفة استشارية: تفريغ حي، تحليل إجابات الطالب، وملاحظات للجنة —
        القرار والتقييم النهائي للبحث يبقى بيد أعضاء اللجنة البشرية وتُعتمد النتيجة من الإدارة.
      </div>

      {/* النتيجة + المحضر بعد الانتهاء */}
      {finished && aiScore != null && (
        <div className="mx-3 mb-3 space-y-2">
          <div className="rounded-xl border border-[#c9a227]/40 bg-[#f7edd0] p-4 text-xs leading-relaxed text-[#0f2b46]">
            <p className="flex items-center gap-1.5 font-black"><Sparkles className="h-4 w-4 text-[#a8841a]" /> انتهت جلسة المناقشة — تقييم خبير الذكاء الاصطناعي: {aiScore}/100</p>
            {aiRec && <p className="mt-1.5 whitespace-pre-line text-[11px] font-semibold text-[#5c4d1a]">{aiRec}</p>}
            <p className="mt-1.5 text-[10px] font-bold text-slate-500">تُعرض التوصية على لجنة المناقشة لاعتماد النتيجة النهائية من الإدارة.</p>
          </div>
          {minutes && (
            <div className="rounded-xl border border-white/15 bg-white/5 p-4 text-[11px] leading-relaxed text-white/90">
              <p className="mb-1.5 flex items-center gap-1.5 font-black text-[#e0b83a]"><FileSignature className="h-4 w-4" /> محضر الجلسة (توليد تلقائي مؤرشف)</p>
              <p className="whitespace-pre-line">{minutes}</p>
            </div>
          )}
        </div>
      )}

      {/* المحادثة الحية: أسئلة وإجابات + تفريغ + ملاحظات المستشار الذكي */}
      <div ref={scrollRef} className="aact-scroll max-h-64 space-y-2.5 overflow-y-auto border-t border-white/10 bg-[#0a1f36] px-4 py-3">
        {messages.length === 0 ? (
          <div className="py-8 text-center text-xs font-bold text-white/50">
            <Video className="mx-auto mb-2 h-8 w-8 text-white/30" />
            {managedRoom ? 'تظهر هنا الرسائل العامة للمشاركين في هذه المحاولة فقط.' : isStudent
              ? 'يمكنك مناقشة البحث مع اللجنة مباشرة، أو استدعاء المناقش الذكي لطرح أسئلته.'
              : 'انتظر بدء الجلسة من الطالب — ستظهر الأسئلة والإجابات والملاحظات الحية هنا'}
          </div>
        ) : (
          messages.map((m) => {
            if (m.role === 'SYSTEM') {
              return (
                <div key={m.id} className="mx-auto w-fit rounded-full bg-white/10 px-3 py-1 text-center text-[10px] font-bold text-white/70">
                  {m.content}
                </div>
              )
            }
            if (m.role === 'TRANSCRIPT') {
              return (
                <div key={m.id} className="flex items-start gap-2">
                  <div className="shrink-0 rounded-full bg-emerald-500/20 p-1.5 text-emerald-300"><Captions className="h-3.5 w-3.5" /></div>
                  <div className="max-w-[85%] rounded-2xl border border-dashed border-emerald-400/40 bg-emerald-500/5 px-3.5 py-2 text-xs italic leading-relaxed text-emerald-100/90">
                    <span className="mr-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[8px] font-black not-italic">تفريغ حي</span>
                    {m.content}
                  </div>
                </div>
              )
            }
            if (m.role === 'AI_NOTE') {
              return (
                <div key={m.id} className="flex items-start gap-2">
                  <div className="shrink-0 rounded-full bg-purple-500/25 p-1.5 text-purple-200"><Bot className="h-3.5 w-3.5" /></div>
                  <div className="max-w-[85%] rounded-2xl border border-purple-400/40 bg-purple-500/10 px-3.5 py-2 text-xs leading-relaxed text-purple-100">
                    <span className="mr-1.5 rounded bg-purple-500/30 px-1.5 py-0.5 text-[8px] font-black">مداخلة المستشار الذكي</span>
                    <span className="mt-1 block whitespace-pre-line">{m.content}</span>
                  </div>
                </div>
              )
            }
            if (m.role === 'ROOM_MESSAGE' || m.role === 'AI_QUESTION_PUBLIC') {
              return <div key={m.id} className="rounded-lg bg-white/10 px-3 py-2 text-xs text-white">
                <p className="font-bold text-[#e0b83a]">{m.role === 'AI_QUESTION_PUBLIC' ? 'سؤال بموافقة اللجنة — ' : ''}{m.senderName || 'مشارك'} · {new Date(m.createdAt).toLocaleTimeString('ar')}</p>
                <p className="whitespace-pre-wrap break-words">{m.content}</p>
                {m.role === 'AI_QUESTION_PUBLIC' && connected && !finished && !connectionInterrupted &&
                  <PublicDefenseQuestionPlayback key={m.id + ':' + activeRoomSessionId} text={m.content} />}
              </div>
            }
            const isAi = m.role === 'AI_EXPERT'
            return (
              <div key={m.id} className={`flex items-start gap-2 ${isAi ? '' : 'flex-row-reverse'}`}>
                <div className={`shrink-0 rounded-full p-1.5 ${isAi ? 'bg-[#c9a227] text-[#0f2b46]' : 'bg-white/15 text-white'}`}>
                  {isAi ? <Bot className="h-3.5 w-3.5" /> : <User2 className="h-3.5 w-3.5" />}
                </div>
                <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${isAi ? 'bg-white/10 text-white' : 'bg-[#c9a227]/90 text-[#0f2b46]'}`}>
                  <span className="whitespace-pre-line">{m.content}</span>
                  {m.score != null && <span className="mr-2 rounded-full bg-black/20 px-2 py-0.5 text-[9px] font-black">{m.score}/10</span>}
                </div>
              </div>
            )
          })
        )}
        {liveUserCaption && (
          <div className="flex flex-row-reverse items-start gap-2">
            <div className="max-w-[85%] rounded-2xl border border-dashed border-emerald-400/60 bg-emerald-500/10 px-3.5 py-2 text-xs italic text-emerald-100">أنت الآن: {liveUserCaption}…</div>
          </div>
        )}
        {liveAiCaption && (
          <div className="flex items-start gap-2">
            <div className="shrink-0 rounded-full bg-[#c9a227] p-1.5 text-[#0f2b46]"><Bot className="h-3.5 w-3.5" /></div>
            <div className="max-w-[85%] rounded-2xl border border-[#c9a227]/50 bg-[#c9a227]/10 px-3.5 py-2 text-xs leading-relaxed text-[#f7edd0]">المشرف يتكلم: {liveAiCaption}</div>
          </div>
        )}
        {interim && (
          <div className="flex flex-row-reverse items-start gap-2">
            <div className="max-w-[85%] rounded-2xl border border-dashed border-[#c9a227]/60 px-3.5 py-2 text-xs italic text-white/70">{interim}…</div>
          </div>
        )}
      </div>

      {/* أدوات التحكم */}
      <div className="space-y-2.5 border-t border-white/10 bg-[#0f2b46] p-3">
        {defenseUnderReview && (
          <div className="rounded-xl border border-amber-300/60 bg-amber-100/15 p-3 text-center text-xs font-black text-amber-100">
            المناقشة قيد مراجعة اللجنة
          </div>
        )}
        {managedRoom === null ? <p className="text-center text-xs text-white">جارٍ التحقق من نوع الجلسة…</p> : managedRoom ? (
          <div className="space-y-2 text-white">
            <p className="text-xs font-bold">مناقشة بشرية — {managedState === 'IN_PROGRESS' ? 'بدأت بقرار اللجنة' : managedState === 'COMPLETED' ? 'انتهت بقرار اللجنة' : 'بانتظار قرار رئيس اللجنة'}</p>
            {connectionInterrupted && <p role="status" className="rounded bg-amber-100 p-2 text-xs font-bold text-amber-900">تعذر تحديث الاتصال؛ نحاول استعادته. هذا لا يثبت الغياب ولا يغيّر حالة المناقشة.</p>}
            <p className="text-xs text-white/70">لا يلزم المناقش الذكي للبدء أو الإنهاء. توثيق الحضور والمحضر من لوحة اللجنة. تُحفظ الرسائل العامة في أرشيف المحاولة؛ لا تضع فيها ملاحظات سرية. تظهر آخر 80 رسالة هنا.</p>
            {advisorScope && connected && !connectionInterrupted && !finished && managedState === 'IN_PROGRESS' && advisorScope.sessionId === activeRoomSessionId &&
              <ManagedDefenseVoicePanel key={advisorScope.sessionId + ':' + advisorScope.peerId + ':' + advisorScope.committeeRevision + ':' + advisorScope.lifecycleRevision} thesisId={thesis.id} scope={advisorScope} />}
            {managedState === 'IN_PROGRESS' && connected && !finished && <div className="space-y-1">
              <Textarea aria-label="رسالة عامة للمشاركين في المناقشة" placeholder="رسالة عامة لكل المشاركين" maxLength={2000}
                value={roomDraft?.sessionId === activeRoomSessionId ? roomDraft?.content || '' : ''} disabled={roomChatBusy}
                onChange={e => { const sessionId = sessionIdRef.current; if (sessionId) setRoomDraft({ sessionId, requestId: crypto.randomUUID(), content: e.target.value }) }}
                className="bg-white/10 text-white" />
              <Button size="sm" disabled={roomChatBusy || !activeRoomSessionId || roomDraft?.sessionId !== activeRoomSessionId || !roomDraft?.content.trim()} onClick={() => void sendRoomMessage()}>
                {roomChatBusy ? 'جارٍ الإرسال' : 'إرسال رسالة عامة'}
              </Button>
            </div>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={toggleCam}>{camOn ? 'إيقاف الكاميرا' : 'تشغيل الكاميرا'}</Button>
              <Button size="sm" variant="outline" onClick={toggleMicMute}>{micOn ? 'كتم الميكروفون' : 'فتح الميكروفون'}</Button>
              <Button size="sm" variant="outline" onClick={toggleScreenShare}>{sharing ? 'إنهاء مشاركة الشاشة' : 'مشاركة الشاشة'}</Button>
              <Button size="sm" variant="outline" onClick={() => void leaveRoom()}>خروج من القاعة</Button>
              {onFinished && <Button size="sm" onClick={() => { void leaveRoom(true); onFinished() }}>تحديث حالة البحث</Button>}
            </div>
          </div>
        ) : isStudent && messages.length === 0 ? (
          <Button onClick={start} disabled={busy || defenseUnderReview} className="w-full bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
            {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Video className="ml-2 h-4 w-4" />}
            استدعاء المناقش الذكي وبدء التسجيل
          </Button>
        ) : isStudent && !finished ? (
          <>
            <div className="flex gap-2">
              <Textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAnswer() } }}
                placeholder={defenseUnderReview ? 'المناقشة قيد مراجعة اللجنة' : `اكتب إجابتك على السؤال (${answeredCount + 1} من 5) أو استخدم الميكروفون…`}
                disabled={defenseUnderReview}
                className="min-h-16 flex-1 border-white/20 bg-white/95 text-xs text-[#0f2b46] placeholder:text-slate-400"
              />
              <Button size="sm" onClick={() => sendAnswer()} disabled={busy || defenseUnderReview || !input.trim()} className="h-9 flex-1 bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={listening ? 'default' : 'outline'} onClick={toggleMic} disabled={busy || defenseUnderReview || !sttSupported || transcriptOn || liveAdvisorOn}
                className={`flex-1 border-white/25 font-bold ${listening ? 'bg-red-600 text-white hover:bg-red-700' : 'bg-transparent text-white hover:bg-white/10'}`}>
                {listening ? <Mic className="ml-1 h-3.5 w-3.5 animate-pulse" /> : <MicOff className="ml-1 h-3.5 w-3.5" />}
                {listening ? 'أستمع إليك… تحدث الآن' : 'الإجابة صوتياً'}
              </Button>
              <Button size="sm" variant={liveAdvisorOn ? 'default' : 'outline'} onClick={toggleLiveAdvisor}
                className={`flex-1 border-white/25 font-black ${liveAdvisorOn ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]'}`}
                title="تشغيل مشرف Gemini Live صوت-إلى-صوت داخل قاعة المناقشة؛ يتحدث معك بصوت متدفق مثل المكالمة">
                {liveAdvisorOn ? <PhoneOff className="ml-1 h-3.5 w-3.5" /> : <Phone className="ml-1 h-3.5 w-3.5" />}
                {liveAdvisorOn ? 'إيقاف المشرف المتدفق' : 'المشرف المتدفق'}
              </Button>
              <Button size="sm" variant={transcriptOn ? 'default' : 'outline'} onClick={toggleTranscript} disabled={!sttSupported || liveAdvisorOn}
                className={`flex-1 border-white/25 font-bold ${transcriptOn ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-transparent text-white hover:bg-white/10'}`}
                title="وضع نصي احتياطي: يسمع المستشار كلامك ثم يقرأه بصوت TTS. الأفضل استخدم المشرف المتدفق.">
                <Captions className="ml-1 h-3.5 w-3.5" />
                {transcriptOn ? 'التفاعل النصي يعمل' : 'تفريغ نصي احتياطي'}
              </Button>
              <Button size="sm" variant="outline" onClick={toggleCam} className="border-white/25 bg-transparent font-bold text-white hover:bg-white/10">
                {camOn ? <Video className="ml-1 h-3.5 w-3.5" /> : <VideoOff className="ml-1 h-3.5 w-3.5" />}
                {camOn ? 'إيقاف الكاميرا' : 'تشغيل الكاميرا'}
              </Button>
              <Button size="sm" variant={micOn ? 'default' : 'outline'} onClick={toggleMicMute}
                className={`border-white/25 font-bold ${micOn ? 'bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a]' : 'bg-transparent text-red-300 hover:bg-white/10'}`}
                title="كتم / إلغاء كتم المايكروفون">
                {micOn ? <Mic className="ml-1 h-3.5 w-3.5" /> : <MicOff className="ml-1 h-3.5 w-3.5" />}
                {micOn ? 'المايك مفتوح' : 'المايك مكتوم'}
              </Button>
              <Button size="sm" variant={sharing ? 'default' : 'outline'} onClick={toggleScreenShare}
                className={`border-white/25 font-bold ${sharing ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'bg-transparent text-white hover:bg-white/10'}`}
                title="شارك شاشتك لعرض شرائح البحث على اللجنة">
                <MonitorUp className="ml-1 h-3.5 w-3.5" />
                {sharing ? 'إنهاء مشاركة الشاشة' : 'مشاركة الشاشة'}
              </Button>
              <Button size="sm" onClick={() => { const lastAi = [...messages].reverse().find((m) => m.role === 'AI_EXPERT'); if (lastAi) speak(lastAi.content, { force: true }) }}
                className="flex-1 bg-white/10 font-bold text-white hover:bg-white/20">
                <Volume2 className="ml-1 h-3.5 w-3.5" /> إعادة سماع السؤال
              </Button>
              <Button size="sm" variant="outline" onClick={endSession} disabled={busy || defenseUnderReview} className="border-red-400/40 bg-transparent font-bold text-red-300 hover:bg-red-500/10">
                <PhoneOff className="ml-1 h-3.5 w-3.5" /> إنهاء الجلسة
              </Button>
            </div>
            {lastScore != null && (
              <p className="text-center text-[10px] font-black text-[#e0b83a]">تقييم إجابتك الأخيرة: {lastScore}/10 — متابعة الأسئلة…</p>
            )}
          </>
        ) : (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => leaveRoom()} className="flex-1 border-white/25 bg-transparent font-bold text-white hover:bg-white/10">
              خروج من القاعة
            </Button>
            {onFinished && (
              <Button onClick={() => { leaveRoom(true); onFinished() }} className="flex-1 bg-[#c9a227] font-extrabold text-[#0f2b46] hover:bg-[#e0b83a]">
                تحديث حالة البحث
              </Button>
            )}
          </div>
        )}
        {managedRoom === false && !isStudent && !finished && messages.length > 0 && (
          <div className="space-y-2">
            <Button size="sm" onClick={() => { const lastAi = [...messages].reverse().find((m) => m.role === 'AI_EXPERT'); if (lastAi) speak(lastAi.content, { force: true }) }}
              className="w-full bg-white/10 font-bold text-white hover:bg-white/20">
              <Volume2 className="ml-1 h-3.5 w-3.5" /> إعادة سماع آخر سؤال من الخبير الذكي
            </Button>
            <p className="text-center text-[10px] font-bold text-white/50">
              جارٍ عرض الجلسة الحية — سجّل نتيجة اللجنة النهائية من تبويب «المناقشات» بعد اكتمال الجلسة
            </p>
          </div>
        )}
        {!sttSupported && (
          <p className="text-center text-[10px] font-bold text-amber-300">الإدخال الصوتي غير مدعوم في هذا المتصفح — استخدم الكتابة</p>
        )}
      </div>
    </div>
  )
}

// فيديو مشارك بعيد
function RemoteVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream
      ref.current.play().catch(() => {})
    }
  }, [stream])
  return <video ref={ref} autoPlay playsInline className="h-full w-full object-cover" />
}
