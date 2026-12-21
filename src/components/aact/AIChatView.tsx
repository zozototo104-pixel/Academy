'use client'

import { speakCampusReply } from '@/components/campus/campus-tts'
import { useAppStore, api, getToken } from '@/lib/store'
import { cleanAssistantReplyText } from '@/lib/utils'
import { getSharedAudio, playOnSharedAudio, unlockAudioOnFirstGesture } from '@/lib/audioPlayer'
import { GeminiLiveAgent as VoiceAgent, isLiveMinutesExhausted } from '@/lib/voice/geminiLiveAgent'
import type { VoiceState as AgentVoiceState } from '@/lib/voice/voiceStateMachine'
import { VOICE_DIALECT_OPTIONS } from '@/lib/voice-dialect'
import { AcademyLogo } from '@/components/aact/Shell'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toast, useToast } from '@/hooks/use-toast'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { useAdminActionDialog } from '@/components/aact/AdminActionDialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Bot, Send, Mic, MicOff, Volume2, VolumeX, Loader2,
  Trash2, Sparkles, MessageCircle, User2, Phone, PhoneOff,
  ShieldCheck, FileSearch, Radio, Captions, Activity,
  ThumbsUp, ThumbsDown, Flag,
} from 'lucide-react'

interface Msg {
  id: string
  role: 'user' | 'assistant'
  content: string
  mode?: string
  kind?: string | null
  agent?: string | null
  engine?: string | null
  time?: string
  partial?: boolean
}

const AGENT_LABELS: Record<string, string> = {
  ACADEMIC_SUPERVISOR: 'المشرف الأكاديمي',
  ADMISSIONS: 'وكيل القبول',
  EXAMS: 'وكيل الامتحانات',
  THESIS_DEFENSE: 'وكيل البحث والمناقشة',
  CERTIFICATES: 'وكيل الشهادات',
  ADMIN_QUALITY: 'وكيل الجودة',
  AGENCY_ACCREDITATION: 'وكيل الوكالة والاعتماد',
  SUPPORT: 'وكيل الدعم',
}

const FEEDBACK_REASONS = [
  { value: 'TOO_GENERAL', label: 'الرد عام جدًا' },
  { value: 'NOT_RELATED', label: 'غير مرتبط بالمنهج أو سؤالي' },
  { value: 'UNCLEAR', label: 'غير واضح' },
  { value: 'WRONG', label: 'يحتوي خطأ' },
  { value: 'DID_NOT_ANSWER', label: 'لم يجب عن السؤال' },
  { value: 'WEAK_SOURCE', label: 'مصدره غير كافٍ' },
  { value: 'OTHER', label: 'سبب آخر' },
]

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
const DIALECT_OPTIONS = VOICE_DIALECT_OPTIONS

function defaultVoiceDialect() {
  return process.env.NEXT_PUBLIC_VOICE_DEFAULT_DIALECT || 'ar-PS'
}

function getRecognition(lang: string): SpeechRecognitionLike | null {
  const w = window as any
  const SR = w.SpeechRecognition || w.webkitSpeechRecognition
  if (!SR) return null
  const rec: SpeechRecognitionLike = new SR()
  rec.lang = lang || defaultVoiceDialect()
  rec.continuous = true
  rec.interimResults = true
  rec.maxAlternatives = 1
  return rec
}

const QUICK_QUESTIONS = [
  'ما الذي أنجزته حتى الآن في برنامجي وما الخطوة التالية؟',
  'اشرح لي أهم مفاهيم الكتب المقررة في تخصصي',
  'اشرح لي تحليل SWOT بمثال عملي',
  'كيف أستعد لامتحان الفصل الدراسي؟',
  'متى تصدر شهادتي بعد المناقشة؟',
  'كيف يُحسب العائد على الاستثمار ROI؟',
]

function buildSpeechText(text: string): string {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

interface ThesisReview {
  overallScore: number
  verdict: string
  strengths: string[]
  weaknesses: string[]
  methodology: string
  sources: string
  nextSteps: string[]
}

export function AIChatView() {
  const { user, navigate, activeProgramId, activeUnitId } = useAppStore()
  const { toast } = useToast()
  const { confirmAction, dialog: actionDialog } = useAdminActionDialog()
  const [recordView, setRecordView] = useState<{ owner: string; program: string | null; text: string } | null>(null)
  const localReader = useRef<(() => void) | null>(null)
  const stopReader = useCallback(() => {
    localReader.current?.()
    localReader.current = null
  }, [])
  useEffect(() => stopReader, [user?.id, activeProgramId, stopReader])
  const [messages, setMessages] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [autoSpeak, setAutoSpeak] = useState(true)
  const [speakingId, setSpeakingId] = useState<string | null>(null)
  const [sttSupported, setSttSupported] = useState(true)
  const [loadingHistory, setLoadingHistory] = useState(true)
  const [accessLockedMessage, setAccessLockedMessage] = useState<string | null>(null)
  const [feedbackByMessage, setFeedbackByMessage] = useState<Record<string, 'HELPFUL' | 'NEEDS_REVIEW'>>({})
  const [feedbackBusyId, setFeedbackBusyId] = useState<string | null>(null)
  const [feedbackDialog, setFeedbackDialog] = useState<{ open: boolean; message: Msg | null }>({ open: false, message: null })
  const [feedbackReason, setFeedbackReason] = useState('TOO_GENERAL')
  const [feedbackNote, setFeedbackNote] = useState('')
  const [voiceMode, setVoiceMode] = useState(false)
  const [voiceState, setVoiceState] = useState<AgentVoiceState>('IDLE')
  const [lastReply, setLastReply] = useState('')
  const [liveCaption, setLiveCaption] = useState('')
  const [muted, setMuted] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const [showCaptions, setShowCaptions] = useState(true)
  const [showTimings, setShowTimings] = useState(false)
  const [timings, setTimings] = useState<{ event: string; atMs: number }[]>([])
  const [voicePackageDialog, setVoicePackageDialog] = useState<{ open: boolean; message: string }>({ open: false, message: '' })
  const [voicePackageOffer, setVoicePackageOffer] = useState<{ minutes: number; amount: number; currency: string } | null>(null)
  const [voicePackageBusy, setVoicePackageBusy] = useState(false)
  const [voiceDialect, setVoiceDialect] = useState(() => defaultVoiceDialect())
  const agentRef = useRef<VoiceAgent | null>(null)
  const mutedRef = useRef(muted)
  // تسوية دقائق الصوت: كل جلسة مباشرة تُنشأ تُسجَّل هنا، وعند الإيقاف أو
  // الانقطاع أو إغلاق المكوّن تُسوّى عبر /api/ai/live-usage — بنفس نمط
  // محطة الاجتماعات (MeetingInviteView) حتى لا تبقى الجلسة محجوزة وتُسترد
  // كاملة آخر الليل رغم استعمالها.
  const pendingUsageSessions = useRef(new Map<string, number>())
  const settleUsageSessions = useCallback(() => {
    const sessions = [...pendingUsageSessions.current.entries()]
    pendingUsageSessions.current.clear()
    for (const [sessionId, startedAt] of sessions) {
      void fetch('/api/ai/live-usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
        body: JSON.stringify({
          sessionId,
          actualSeconds: Math.max(0, Math.ceil((Date.now() - startedAt) / 1000)),
        }),
        keepalive: true,
      }).then((response) => {
        if (!response.ok) {
          pendingUsageSessions.current.set(sessionId, startedAt)
          toast({ title: 'تعذر تسوية جلسة الصوت', description: 'تعذر تسجيل دقائق المحادثة الصوتية؛ ستتم إعادة المحاولة عند الإيقاف التالي.', variant: 'destructive' })
        }
      }).catch(() => {
        pendingUsageSessions.current.set(sessionId, startedAt)
        toast({ title: 'تعذر تسوية جلسة الصوت', description: 'تعذر الاتصال بخدمة تسجيل دقائق الصوت.', variant: 'destructive' })
      })
    }
  }, [toast])

  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewTitle, setReviewTitle] = useState('')
  const [reviewText, setReviewText] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [review, setReview] = useState<ThesisReview | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const speechUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null)
  const autoSpeakRef = useRef(autoSpeak)
  const voiceModeRef = useRef(voiceMode)
  const activeUnitRef = useRef<string | null>(activeUnitId ?? null)
  const asrRecorderRef = useRef<MediaRecorder | null>(null)
  const speechDraftRef = useRef('')
  const micManualStopRef = useRef(false)
  const micRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => { mutedRef.current = muted }, [muted])
  useEffect(() => { autoSpeakRef.current = autoSpeak }, [autoSpeak])
  useEffect(() => { voiceModeRef.current = voiceMode }, [voiceMode])
  useEffect(() => { activeUnitRef.current = activeUnitId ?? null }, [activeUnitId])
  useEffect(() => {
    let cancelled = false
    try {
      const saved = localStorage.getItem('aact_voice_dialect')
      if (saved) {
        setVoiceDialect(saved)
        return
      }
    } catch (error) { console.warn('Failed to load voice dialect preference.', error) }
    api<{ values?: Record<string, string> }>('/api/settings')
      .then((d) => {
        const configured = d.values?.VOICE_DEFAULT_DIALECT
        if (!cancelled && configured && /^ar-[A-Z]{2}$/.test(configured)) setVoiceDialect(configured)
      })
      .catch((error) => console.warn('Failed to load default voice dialect setting.', error))
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    try { localStorage.setItem('aact_voice_dialect', voiceDialect) } catch (error) { console.warn('Failed to save voice dialect preference.', error) }
  }, [voiceDialect])

  useEffect(() => {
    if (!user) return
    setLoadingHistory(true)
    api<{ messages: any[] }>('/api/chat' + (activeProgramId ? '?programId=' + encodeURIComponent(activeProgramId) : ''))
      .then((d) => {
        setAccessLockedMessage(null)
        setMessages(d.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          mode: m.mode,
          kind: m.kind,
          time: new Date(m.createdAt).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }),
        })))
      })
      .catch((e: any) => setAccessLockedMessage(e?.message || 'المشرف الذكي غير مفعل لهذا الطالب بعد.'))
      .finally(() => setLoadingHistory(false))
  }, [user, activeProgramId])

  useEffect(() => {
    const w = window as any
    setSttSupported(!!(w.SpeechRecognition || w.webkitSpeechRecognition))
    unlockAudioOnFirstGesture()
    return () => {
      recognitionRef.current?.abort()
      audioRef.current?.pause()
      try { window.speechSynthesis?.cancel() } catch (error) { console.warn('Failed to cancel speech synthesis during AI chat cleanup.', error) }
      try { agentRef.current?.stop() } catch (error) { console.warn('Failed to stop voice agent during AI chat cleanup.', error) }
      agentRef.current = null
      settleUsageSessions()
      voiceModeRef.current = false
      speechUtteranceRef.current = null
      if (micRestartTimerRef.current) clearTimeout(micRestartTimerRef.current)
    }
  }, [settleUsageSessions])

  useEffect(() => {
    if (!voiceMode) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [messages, interim, sending, voiceMode])

  const fetchSpeechUrl = useCallback(async (text: string): Promise<string> => {
    const speechText = buildSpeechText(text)
    if (!speechText) throw new Error('النص المطلوب نطقه فارغ')
    const token = getToken()
    const res = await fetch('/api/ai/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ text: speechText, speed: 1.12 }),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err?.error || 'تعذر توليد الصوت')
    }
    const blob = await res.blob()
    return URL.createObjectURL(blob)
  }, [])

  const playSpeechUrl = useCallback(async (url: string, msgId: string) => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    try { window.speechSynthesis?.cancel() } catch (error) { console.warn('Failed to cancel speech synthesis before playing AI audio.', error) }
    speechUtteranceRef.current = null
    const audio = getSharedAudio()
    audioRef.current = audio
    setSpeakingId(msgId)
    const cleanup = () => {
      URL.revokeObjectURL(url)
      setSpeakingId(null)
    }
    audio.onended = cleanup
    audio.onerror = cleanup
    const ok = await playOnSharedAudio(url)
    if (!ok) throw new Error('autoplay blocked')
  }, [])

  const showSpeechError = useCallback((e: any) => {
    setSpeakingId(null)
    if (!voiceModeRef.current) {
      const msg = String(e?.message || '').trim()
      toast({ title: 'تنبيه', description: msg && msg !== 'autoplay blocked' ? msg : 'تعذر تشغيل الصوت — اضغط زر السماعة على الرد للمحاولة مرة أخرى', variant: 'destructive' })
    }
  }, [toast])

  const speak = useCallback(async (text: string, msgId: string, kind?: string | null) => {
    stopReader()
    try {
      // Treat unfinished streams as private until the server identifies the turn.
      if (kind === 'STUDY_RECORD' || msgId.startsWith('tmp-ai-')) {
        audioRef.current?.pause()
        setSpeakingId(msgId)
        const cancel = speakCampusReply(window.speechSynthesis, buildSpeechText(text), 1, () => {
          localReader.current = null
          setSpeakingId(null)
        })
        if (!cancel) throw new Error('قراءة سجلك تحتاج صوتًا عربيًا محليًا على جهازك. يمكنك قراءة النص هنا.')
        localReader.current = cancel
        return
      }
      const url = await fetchSpeechUrl(text)
      await playSpeechUrl(url, msgId)
    } catch (e: any) {
      showSpeechError(e)
    }
  }, [fetchSpeechUrl, playSpeechUrl, showSpeechError, stopReader])

  const send = useCallback(async (textArg?: string, opts?: { voice?: boolean; fromVoiceLoop?: boolean }) => {
    const text = (textArg ?? input).trim()
    if (!text || (sending && !opts?.fromVoiceLoop)) return
    const owner = useAppStore.getState().user?.id
    const program = useAppStore.getState().activeProgramId
    setRecordView(null)
    setInput('')
    setInterim('')
    const voice = !!opts?.voice
    // Cut-stream bookkeeping (per send call): what reached the student
    // before the error, so the error handler can keep it instead of
    // deleting it. Voice sends never stream, so these stay empty there.
    let streamPartial = ''
    let streamPartialId = ''
    let streamTempId = ''
    if (voice) setLiveCaption(text)
    const userMsg: Msg = { id: `tmp-${Date.now()}`, role: 'user', content: text, mode: voice ? 'VOICE' : 'TEXT', time: new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }) }
    setMessages((prev) => [...prev, userMsg])
    setSending(true)
    try {
      const unitCtx = activeUnitRef.current ? `الطالب يقرأ الآن وحدة دراسية في منصة الأكاديمية (معرف الوحدة: ${activeUnitRef.current}) — إن كان سؤاله عن درسه الحالي فاربط إجابتك به.` : undefined

      if (!voice) {
        const assistantTempId = `tmp-ai-${Date.now()}`
        streamTempId = assistantTempId
        let finalReply = ''
        let finalMessageId = assistantTempId
        let finalAgent: string | null = null
        let finalEngine: string | null = null
        let finalKind: string | null = null
        setMessages((prev) => [...prev, {
          id: assistantTempId,
          role: 'assistant',
          content: '',
          mode: 'TEXT',
          agent: null,
          engine: null,
          time: new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }),
        }])

        const token = getToken()
        const res = await fetch('/api/chat', {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ programId: useAppStore.getState().activeProgramId, message: text, mode: 'TEXT', context: unitCtx, stream: true }),
        })
        if (!res.ok || !res.body) {
          const data = await res.json().catch(() => ({}))
          throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { data })
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
        let buffer = ''
        let doneEventReceived = false
        let displayedReply = ''
        let pendingDisplay = ''
        let flushingDisplay = false
        let streamCancelled = false

        const renderDisplayedReply = () => {
          setMessages((prev) => prev.map((m) => m.id === assistantTempId ? { ...m, content: displayedReply } : m))
        }
        const nextTypewriterPiece = () => {
          const match = pendingDisplay.match(/^(\s+|[^\s]+\s*)/)
          return match?.[0] || pendingDisplay.slice(0, 1)
        }
        const flushTypewriter = async () => {
          if (flushingDisplay) return
          flushingDisplay = true
          try {
            while (pendingDisplay && !streamCancelled) {
              const piece = nextTypewriterPiece()
              pendingDisplay = pendingDisplay.slice(piece.length)
              displayedReply += piece
              renderDisplayedReply()
              await sleep(piece.trim().length > 10 ? 45 : 28)
            }
          } finally {
            flushingDisplay = false
          }
        }
        const enqueueChunk = (rawText: string) => {
          const raw = String(rawText || '')
          const chunk = raw.startsWith(finalReply) ? raw.slice(finalReply.length) : raw
          if (!chunk) return
          finalReply += chunk
          pendingDisplay += chunk
          void flushTypewriter()
        }
        const handleStreamEvent = (event: any) => {
          if (event.kind === 'STUDY_RECORD') finalKind = event.kind
          if (event.type === 'chunk') {
            enqueueChunk(String(event.text || ''))
          } else if (event.type === 'done') {
            doneEventReceived = true
            finalMessageId = String(event.messageId || assistantTempId)
            finalAgent = event.agent || null
            finalEngine = event.engine || null
          } else if (event.type === 'error') {
            streamPartialId = String(event.partialMessageId || '')
            throw new Error(event.error || 'خطأ في المحادثة — أعد المحاولة')
          }
        }

        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            const lines = buffer.split('\n')
            buffer = lines.pop() || ''
            for (const line of lines) {
              if (!line.trim()) continue
              handleStreamEvent(JSON.parse(line))
            }
          }
          if (buffer.trim()) handleStreamEvent(JSON.parse(buffer))
          while ((pendingDisplay || flushingDisplay) && !streamCancelled) await sleep(20)
        } catch (err) {
          streamCancelled = true
          streamPartial = finalReply
          throw err
        }

        streamPartial = finalReply
        if (!doneEventReceived || !finalReply.trim()) throw new Error('لم يكتمل رد المشرف الذكي — أعد المحاولة')
        setMessages((prev) => prev.map((m) => m.id === assistantTempId ? { ...m, id: finalMessageId, content: finalReply, agent: finalAgent, engine: finalEngine, kind: finalKind } : m))
        if (autoSpeakRef.current) void speak(finalReply, finalMessageId, finalKind)
        return
      }

      const d = await api<{ reply: string; messageId: string; agent?: string; engine?: string; kind?: string }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ programId: useAppStore.getState().activeProgramId, message: text, mode: 'VOICE', context: unitCtx }),
      })
      const aiMsg: Msg = { id: d.messageId, role: 'assistant', kind: d.kind, content: d.reply, mode: 'VOICE', agent: d.agent || null, engine: d.engine || null, time: new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' }) }
      setMessages((prev) => [...prev, aiMsg])
      if (autoSpeakRef.current) void speak(d.reply, d.messageId, d.kind)
    } catch (e: any) {
      if (owner && e.data?.code === 'STUDY_RECORD_AI_UNAVAILABLE' && typeof e.data.record === 'string') {
        setRecordView({ owner, program, text: e.data.record })
      }
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
      if (!voice && streamPartial.trim()) {
        // The reply was cut, not lost: keep what reached the student and
        // mark it partial so the continue button can resume from it,
        // instead of deleting everything and starting over.
        setMessages((prev) => prev.map((m) => m.id === streamTempId ? { ...m, id: streamPartialId || m.id, content: streamPartial, partial: true } : m))
      } else {
        setMessages((prev) => prev.filter((m) => m.id !== userMsg.id && !m.id.startsWith('tmp-ai-')))
        if (!voice) setInput(text)
      }
    } finally {
      setSending(false)
    }
  }, [input, sending, speak, toast])

  // Resume a cut reply from where it stopped, through the unchanged send
  // path: the saved partial is already in the conversation history, so a
  // plain "continue" message lets the supervisor pick up after it.
  const continuePartialReply = useCallback((messageId: string) => {
    if (sending) return
    setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, partial: false } : m))
    void send('أكمل الرد')
  }, [sending, send])

  const openVoicePackageDialog = (message?: string | null) => {
    setVoicePackageDialog({
      open: true,
      message: String(message || '').trim() || 'انتهى رصيد المحادثة الصوتية الحية لهذا الشهر. يمكنك متابعة السؤال كتابةً أو شراء باقة دقائق صوت إضافية.',
    })
    api<{ ok: boolean; minutes: number; amount: number; currency: string }>('/api/ai/gemini-live/package')
      .then((offer) => setVoicePackageOffer({ minutes: offer.minutes, amount: offer.amount, currency: offer.currency }))
      .catch(() => setVoicePackageOffer(null))
  }

  const startVoicePackagePurchase = async () => {
    setVoicePackageBusy(true)
    try {
      const res = await api<{ ok: boolean; invoiceNo: string; minutes: number; amount: number; currency: string }>('/api/ai/gemini-live/package', { method: 'POST', body: JSON.stringify({}) })
      setVoicePackageDialog({ open: false, message: '' })
      toast({ title: 'تم إنشاء فاتورة باقة الصوت', description: `فاتورة ${res.invoiceNo}: ${res.minutes} دقيقة صوت إضافية — انتقل إلى الدفعات لإتمام السداد.` })
      navigate('dashboard', { tab: 'payments', invoice: res.invoiceNo })
    } catch (e: any) {
      toast({ title: 'تعذر إنشاء فاتورة الباقة', description: e.message || 'حاول مرة أخرى', variant: 'destructive' })
    } finally {
      setVoicePackageBusy(false)
    }
  }

  const switchVoiceToText = () => {
    agentRef.current?.stop()
    agentRef.current = null
    settleUsageSessions()
    setVoiceMode(false)
    voiceModeRef.current = false
    setSpeakingId(null)
    setListening(false)
    setInterim('')
    setLiveCaption('')
    setMicLevel(0)
    setVoiceState('IDLE')
    setMuted(false)
    setTimeout(() => document.querySelector<HTMLTextAreaElement>('textarea')?.focus(), 80)
  }

  const toggleVoiceMode = () => {
    if (voiceMode) {
      setVoiceMode(false)
      voiceModeRef.current = false
      agentRef.current?.stop()
      agentRef.current = null
      settleUsageSessions()
      setSpeakingId(null)
      setListening(false)
      setInterim('')
      setLiveCaption('')
      setMicLevel(0)
      setVoiceState('IDLE')
      setMuted(false)
      return
    }
    audioRef.current?.pause()
    stopReader()
    try { window.speechSynthesis?.cancel() } catch (error) { console.warn('Failed to cancel speech synthesis before starting voice mode.', error) }
    try { agentRef.current?.stop() } catch (error) { console.warn('Failed to stop previous voice agent before restart.', error) }
    agentRef.current = null
    settleUsageSessions()
    speechUtteranceRef.current = null
    setSpeakingId(null)
    setVoiceMode(true)
    voiceModeRef.current = true
    setVoiceState('IDLE')
    setMicLevel(0)
    const agent = new VoiceAgent({
      programId: useAppStore.getState().activeProgramId ?? undefined,
      onSessionCreated: (sessionId) => pendingUsageSessions.current.set(sessionId, Date.now()),
      onState: (s) => setVoiceState(s),
      onLevel: (lvl) => setMicLevel((prev) => prev * 0.5 + lvl * 0.5),
      onUserCaption: (t) => setLiveCaption(t),
      onAiCaption: (t) => setLastReply(t),
      onTimings: (rows) => setTimings(rows),
      dialect: voiceDialect,
      onTurnComplete: ({ userText, aiText, messageId }) => {
        const now = new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' })
        setMessages((prev) => [...prev, { id: `vu-${Date.now()}`, role: 'user', content: userText, mode: 'VOICE', time: now }, { id: messageId || `va-${Date.now()}`, role: 'assistant', content: aiText, mode: 'VOICE', time: now }])
        setLiveCaption(userText)
      },
      onInterrupted: () => {},
      onError: (msg, code, status) => {
        const text = String(msg || '').trim() || 'تعذر تشغيل المحادثة الصوتية'
        // انقطاع اتصال Live نهائي: سوِّ الجلسات المحجوزة بدل تركها لتسوية الليل.
        if (text.includes('انقطع اتصال Gemini Live')) settleUsageSessions()
        if (isLiveMinutesExhausted({ code, status })) {
          openVoicePackageDialog(text)
          return
        }
        toast({ title: 'تنبيه', description: text, variant: 'destructive' })
      },
    })
    agentRef.current = agent
    agent.start().catch((e: any) => {
      const msg = String(e?.message || '').trim() || 'تأكد من السماح بالمايكروفون ثم أعد المحاولة'
      if (isLiveMinutesExhausted(e)) openVoicePackageDialog(msg)
      else toast({ title: 'تعذر بدء المحادثة الصوتية', description: msg, variant: 'destructive' })
      setVoiceMode(false)
      voiceModeRef.current = false
      try { agent.stop() } catch (error) { console.warn('Failed to stop voice agent after start failure.', error) }
      agentRef.current = null
      settleUsageSessions()
    })
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    agentRef.current?.setMuted(next)
    if (next) setLiveCaption('')
  }

  useEffect(() => {
    if (!user) return
    let shouldOpen = false
    try {
      shouldOpen = sessionStorage.getItem('aact_open_voice_agent') === '1'
      if (shouldOpen) sessionStorage.removeItem('aact_open_voice_agent')
    } catch (error) {
      console.warn('Failed to read pending AI voice agent startup flag.', error)
    }
    if (!shouldOpen) return
    const t = setTimeout(() => {
      if (!voiceModeRef.current) toggleVoiceMode()
    }, 280)
    return () => clearTimeout(t)
  }, [user?.id])

  const toggleMic = () => {
    if (listening) {
      micManualStopRef.current = true
      if (micRestartTimerRef.current) clearTimeout(micRestartTimerRef.current)
      recognitionRef.current?.stop()
      asrRecorderRef.current?.stop()
      setListening(false)
      return
    }
    if (speakingId) {
      stopReader()
      audioRef.current?.pause()
      try { window.speechSynthesis?.cancel() } catch (error) { console.warn('Failed to cancel speech synthesis before microphone input.', error) }
      speechUtteranceRef.current = null
      setSpeakingId(null)
    }
    const rec = getRecognition(voiceDialect)
    if (!rec) {
      startAsrFallback()
      return
    }
    micManualStopRef.current = false
    speechDraftRef.current = ''
    recognitionRef.current = rec
    rec.onresult = (e) => {
      let finalText = ''
      let interimText = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]
        if (r.isFinal) finalText += ` ${r[0].transcript}`
        else interimText += ` ${r[0].transcript}`
      }
      if (finalText.trim()) {
        speechDraftRef.current = `${speechDraftRef.current} ${finalText}`.replace(/\s+/g, ' ').trim()
        setInput(speechDraftRef.current)
      }
      setInterim((interimText || speechDraftRef.current || 'يستمع… اضغط المايك مرة أخرى للإرسال').trim())
    }
    rec.onerror = (ev: any) => {
      const err = String(ev?.error || '')
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        micManualStopRef.current = true
        setListening(false)
        setInterim('')
        speechDraftRef.current = ''
        toast({ title: 'صلاحية المايكروفون مرفوضة', description: 'اسمح بالوصول للمايكروفون من إعدادات المتصفح', variant: 'destructive' })
        return
      }
      if (!micManualStopRef.current) {
        setListening(true)
        setInterim((speechDraftRef.current || 'ما زلت أستمع… اضغط المايك مرة أخرى للإرسال').trim())
      }
    }
    rec.onend = () => {
      if (micManualStopRef.current) {
        const text = speechDraftRef.current.trim()
        speechDraftRef.current = ''
        recognitionRef.current = null
        setListening(false)
        setInterim('')
        if (text) send(text, { voice: true })
        return
      }
      setListening(true)
      setInterim((speechDraftRef.current || 'ما زلت أستمع… اضغط المايك مرة أخرى للإرسال').trim())
      if (micRestartTimerRef.current) clearTimeout(micRestartTimerRef.current)
      micRestartTimerRef.current = setTimeout(() => {
        if (micManualStopRef.current || recognitionRef.current !== rec) return
        try { rec.start() } catch { setListening(false); setInterim(speechDraftRef.current || '') }
      }, 250)
    }
    try {
      rec.start()
      setListening(true)
      setInterim('يستمع… اضغط المايك مرة أخرى للإرسال')
    } catch {
      setListening(false)
      setInterim('')
    }
  }

  const startAsrFallback = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const rec = new MediaRecorder(stream)
      asrRecorderRef.current = rec
      const chunks: BlobPart[] = []
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data)
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        setInterim('يجري تحويل صوتك إلى نص…')
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' })
          if (blob.size < 3000) throw new Error('التسجيل قصير جداً — اضغط المايك وتحدث ثم اضغط مرة أخرى للإرسال')
          const b64 = await new Promise<string>((resolve) => {
            const fr = new FileReader()
            fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '')
            fr.readAsDataURL(blob)
          })
          const d = await api<{ text: string }>('/api/ai/asr', { method: 'POST', body: JSON.stringify({ audioBase64: b64, dialect: voiceDialect }) })
          setInterim('')
          if (d.text?.trim()) send(d.text.trim(), { voice: true })
          else toast({ title: 'لم يُفهم الصوت', description: 'حاول مرة أخرى بنطق أوضح', variant: 'destructive' })
        } catch (e: any) {
          setInterim('')
          toast({ title: 'تعذر التعرف على الصوت', description: e.message || 'حاول مجدداً', variant: 'destructive' })
        } finally {
          asrRecorderRef.current = null
        }
      }
      rec.start()
      setListening(true)
      setInterim('يستمع… اضغط أيقونة المايك مجدداً عند انتهاء سؤالك')
    } catch {
      toast({ title: 'المايكروفون غير متاح', description: 'اسمح بالوصول للمايكروفون أو اكتب سؤالك', variant: 'destructive' })
    }
  }

  const submitMessageFeedback = async (message: Msg, rating: 'HELPFUL' | 'NEEDS_REVIEW', reason?: string | null, note?: string | null) => {
    if (!message?.id || message.id.startsWith('tmp-')) return
    setFeedbackBusyId(message.id)
    try {
      await api('/api/chat-feedback', { method: 'POST', body: JSON.stringify({ messageId: message.id, rating, reason: rating === 'NEEDS_REVIEW' ? reason : null, note: rating === 'NEEDS_REVIEW' ? note : null }) })
      setFeedbackByMessage((prev) => ({ ...prev, [message.id]: rating }))
      toast({ title: rating === 'HELPFUL' ? 'شكرًا لتقييمك' : 'تم إرسال الرد للمراجعة', description: rating === 'HELPFUL' ? 'تم تسجيل أن هذا الرد مفيد.' : 'سيظهر هذا الرد في لوحة الجودة للمتابعة.' })
    } catch (e: any) {
      toast({ title: 'تعذر حفظ التقييم', description: e.message, variant: 'destructive' })
    } finally {
      setFeedbackBusyId(null)
    }
  }

  const clearChat = async () => {
    if (!(await confirmAction({ title: 'مسح المحادثة', description: 'هل تريد مسح محادثتك مع المشرف الذكي بالكامل؟ لا يمكن استرجاع رسائلها بعد الحذف.', confirmLabel: 'مسح المحادثة', tone: 'danger' }))) return
    try {
      await api('/api/chat', { method: 'DELETE' })
      setRecordView(null)
      setMessages([])
      setFeedbackByMessage({})
      toast({ title: 'تم المسح', description: 'محادثتك مع المشرف الذكي فارغة الآن' })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    }
  }

  const submitReview = async () => {
    if (reviewText.trim().length < 120) {
      toast({ title: 'تنبيه', description: 'الصق مسودة أطول (120 حرفاً على الأقل)', variant: 'destructive' })
      return
    }
    setReviewBusy(true)
    setReview(null)
    try {
      const d = await api<{ review: ThesisReview }>('/api/supervisor/thesis-review', { method: 'POST', body: JSON.stringify({ programId: activeProgramId, title: reviewTitle, text: reviewText }) })
      setReview(d.review)
      toast({ title: 'اكتمل التحليل', description: `تقييم المسودة: ${d.review.overallScore}/100` })
    } catch (e: any) {
      toast({ title: 'خطأ', description: e.message, variant: 'destructive' })
    } finally {
      setReviewBusy(false)
    }
  }

  if (!user) {
    navigate('auth')
    return null
  }

  if (accessLockedMessage) {
    return (
      <div className="aact-fade-in mx-auto flex min-h-[70vh] max-w-2xl items-center justify-center px-4 py-10" dir="rtl">
        <Card className="w-full rounded-3xl border-amber-200 bg-[#fffaf0] text-center shadow-sm">
          <CardContent className="p-7">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-500"><Bot className="h-7 w-7" /></div>
            <h1 className="text-xl font-black text-[#0f2b46]">المشرف الذكي غير مفعل بعد</h1>
            <p className="mt-3 text-sm font-bold leading-7 text-slate-600">{accessLockedMessage}</p>
            <Button onClick={() => navigate('dashboard', { tab: 'payments' })} className="mt-5 bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">العودة إلى بوابة الطالب</Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const voiceStateLabel: Record<AgentVoiceState, string> = {
    IDLE: 'أفتح خط المشرف…',
    LISTENING: 'الخط مفتوح — تحدث الآن',
    USER_SPEAKING: 'أسمعك بوضوح…',
    THINKING: 'أعالج سؤالك…',
    AI_SPEAKING: 'أتحدث — قاطعني متى شئت',
    INTERRUPTED: 'سمعتك — تفضل…',
  }
  const listeningForUI = voiceState === 'LISTENING' || voiceState === 'USER_SPEAKING' || voiceState === 'INTERRUPTED'
  const chatTitle = user.role === 'ADMIN' ? 'الوكيل الذكي للإدارة والجودة' : user.role === 'SUPERVISOR' ? 'الوكيل الذكي للمشرف البشري' : 'الوكيل/المشرف الذكي — AACT AI'
  const chatSubtitle = user.role === 'ADMIN' ? 'مؤشرات وتشغيل وجودة أكاديمية' : user.role === 'SUPERVISOR' ? 'متابعة الطلاب والأبحاث المعيّنة لك' : 'مرفوق بمشرفك البشري'
  const welcomeText = user.role === 'ADMIN'
    ? 'أنا وكيلك الذكي لإدارة المنصة: أساعدك في مؤشرات القبول، الطلاب، جودة البرامج، الامتحانات، الأبحاث، الشهادات، والجاهزية التشغيلية. اسألني عن أي تقرير أو إجراء داخل لوحة الإدارة.'
    : user.role === 'SUPERVISOR'
      ? 'أنا وكيلك الذكي كمشرف بشري: أساعدك في متابعة الطلاب المعيّنين لك، قراءة حالة أبحاثهم، وتجهيز ملاحظات أكاديمية قبل المناقشة.'
      : 'أنا مشرفك الذكي داخل الوكيل العام للمنصة؛ أرافقك بالتوازي مع مشرفك الأكاديمي البشري، وأعرف تخصصك وبرنامجك وكتبك المقررة ودرجاتك ومواعيدك عند توفرها.'
  const quickQuestions = user.role === 'ADMIN'
    ? ['أعطني ملخصاً سريعاً عن حالة القبول والطلاب', 'ما أهم مخاطر جودة البرامج حالياً؟', 'كيف أجهز المنصة لإطلاق إنتاجي؟', 'ما الإجراءات المناسبة للطلاب المتعثرين؟']
    : user.role === 'SUPERVISOR'
      ? ['اعرض لي طلابي المعيّنين وحالة أبحاثهم', 'كيف أجهز ملاحظات مناقشة بحث؟', 'ما الأسئلة المناسبة لطالب قبل المناقشة؟', 'كيف أتابع طالباً متعثراً في البحث؟']
      : QUICK_QUESTIONS
  const liveUserCaption = liveCaption.trim()
  const liveAiCaption = lastReply.trim()
  const userCaptionPlaceholder = listeningForUI ? 'أستمع إليك… سيظهر كلامك هنا بثبات' : 'كلامك سيظهر هنا عند بدء الحديث'
  const aiCaptionPlaceholder = voiceState === 'AI_SPEAKING' ? 'المشرف يجيب الآن…' : voiceState === 'THINKING' ? 'المشرف يعالج سؤالك…' : 'رد المشرف سيظهر هنا دون أن يقفز النص'

  return (
    <>
      {actionDialog}
      {voiceMode && (
        <div className="aact-live-voice-screen fixed inset-0 z-[100] flex h-dvh flex-col overflow-hidden bg-gradient-to-b from-[#06182c] via-[#0f2b46] to-[#12365c]" dir="rtl">
          <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <AcademyLogo size={34} light />
              <div className="truncate flex items-center gap-2 text-[11px] font-black text-[#e0b83a]"><Radio className="h-3.5 w-3.5 animate-pulse" /> محادثة صوتية حية — تتحدث مع مشرف ذكاء اصطناعي</div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Badge className="hidden gap-1 bg-emerald-500/15 text-[9px] font-black text-emerald-300 hover:bg-emerald-500/15 sm:inline-flex"><ShieldCheck className="h-3 w-3" /> تُحفظ المحادثة في ملفك تلقائياً</Badge>
              <select value={voiceDialect} onChange={(e) => setVoiceDialect(e.target.value)} className="h-8 max-w-24 rounded-full border border-white/20 bg-white/10 px-1.5 text-[10px] font-black text-white outline-none sm:max-w-none sm:px-2" title="لهجة التعرّف على الصوت">
                {DIALECT_OPTIONS.map((d) => <option key={d.value} value={d.value} className="text-slate-900">{d.label}</option>)}
              </select>
              <Button onClick={toggleVoiceMode} size="sm" className="rounded-full bg-[#b22234] px-4 font-black text-white shadow-lg hover:bg-[#c9333f]" title="إنهاء المحادثة الصوتية">
                <PhoneOff className="ml-1.5 h-4 w-4" /> إنهاء
              </Button>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-hidden px-6 py-3 sm:gap-6">
            <div className="aact-voice-orb-stage relative flex items-center justify-center" style={{ width: 'min(21rem, 70vw)', height: 'min(21rem, 70vw)' }}>
              <span className="aact-voice-halo" />
              <span className="aact-voice-halo h2" />
              {listeningForUI && !muted && <><span className="aact-orb-ring" /><span className="aact-orb-ring r2" /><span className="aact-orb-ring r3" /></>}
              <button onClick={() => agentRef.current?.interrupt()} aria-label="اضغط لمقاطعة الرد" className={`aact-voice-orb flex h-44 w-44 items-center justify-center sm:h-52 sm:w-52 ${voiceState === 'AI_SPEAKING' ? 'aact-orb-speaking' : voiceState === 'THINKING' ? 'aact-orb-thinking' : ''}`} style={{ transform: listeningForUI ? `scale(${1 + micLevel * 0.4}) translateZ(0)` : undefined }}>
                <span className="aact-voice-orb-inner" />
                {listeningForUI ? <Mic className="relative h-14 w-14 text-[#0f2b46]" /> : voiceState === 'AI_SPEAKING' ? <Volume2 className="relative h-14 w-14 text-[#0f2b46]" /> : <Bot className="relative h-14 w-14 text-[#0f2b46]" />}
              </button>
            </div>
            <div className="min-h-8"><p className="text-center text-base font-black text-white">{muted ? 'المايك مكتوم — اضغط زر المايك للاستئناف' : voiceStateLabel[voiceState]}</p></div>
            {showCaptions && (
              <div className="aact-live-caption-panel w-full max-w-2xl" aria-live="polite">
                <div className={`aact-live-caption-card aact-live-caption-user ${liveUserCaption ? '' : 'aact-live-caption-empty'}`}><span className="aact-live-caption-label">أنت</span><p>{liveUserCaption || userCaptionPlaceholder}</p></div>
                <div className={`aact-live-caption-card aact-live-caption-ai ${liveAiCaption ? '' : 'aact-live-caption-empty'}`}><span className="aact-live-caption-label">المشرف</span><p>{liveAiCaption || aiCaptionPlaceholder}</p></div>
              </div>
            )}
            {showTimings && timings.length > 0 && <div dir="ltr" className="rounded-xl bg-black/40 px-4 py-3 font-mono text-[10px] leading-relaxed text-emerald-300">{timings.map((t) => <div key={t.event}>{t.event.padEnd(22, ' ')} +{t.atMs}ms</div>)}</div>}
          </div>
          <div className="sticky bottom-0 z-30 mt-auto shrink-0 border-t border-white/10 bg-[#06182c]/95 px-4 py-3 shadow-2xl backdrop-blur">
            <div className="mx-auto grid w-full max-w-lg grid-cols-5 items-center gap-2 sm:gap-3">
              <button onClick={toggleMute} aria-label={muted ? 'إلغاء الكتم' : 'كتم المايك'} className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full border sm:h-14 sm:w-14 transition-all active:scale-95 ${muted ? 'border-white/20 bg-white/10 text-white/60' : 'border-white/30 bg-white/15 text-white hover:bg-white/25'}`}>{muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</button>
              <button onClick={toggleVoiceMode} aria-label="إنهاء المحادثة الصوتية" className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#b22234] sm:h-16 sm:w-16 text-white shadow-2xl transition-all hover:bg-[#c9333f] active:scale-95"><PhoneOff className="h-6 w-6" /></button>
              <button onClick={switchVoiceToText} aria-label="حوّل المحادثة إلى كتابة" title="حوّل لكتابة" className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border sm:h-14 sm:w-14 border-white/30 bg-white/15 text-white transition-all hover:bg-white/25 active:scale-95"><MessageCircle className="h-5 w-5" /></button>
              <button onClick={() => setShowCaptions(!showCaptions)} aria-label="إظهار/إخفاء التسميات" className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full border sm:h-14 sm:w-14 transition-all active:scale-95 ${showCaptions ? 'border-white/30 bg-white/15 text-white hover:bg-white/25' : 'border-white/20 bg-transparent text-white/50'}`}><Captions className="h-5 w-5" /></button>
              <button onClick={() => setShowTimings(!showTimings)} aria-label="إظهار/إخفاء أزمنة المراحل" title="أزمنة المراحل (تشخيصي)" className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full border sm:h-14 sm:w-14 transition-all active:scale-95 ${showTimings ? 'border-emerald-300/50 bg-emerald-400/20 text-emerald-200' : 'border-white/20 bg-transparent text-white/50'}`}><Activity className="h-5 w-5" /></button>
            </div>
          </div>
          {!sttSupported && <p className="pb-6 text-center text-[11px] font-bold text-amber-300">متصفحك لا يدعم المحادثة الصوتية — استخدم Chrome/Edge</p>}
        </div>
      )}

      <Dialog open={voicePackageDialog.open} onOpenChange={(open) => setVoicePackageDialog((prev) => ({ ...prev, open }))}>
        <DialogContent dir="rtl" className="max-w-md rounded-3xl border-[#e0b83a]/40 bg-white text-right">
          <DialogHeader className="text-right">
            <DialogTitle className="flex items-center gap-2 text-xl font-black text-[#0f2b46]"><Phone className="h-5 w-5 text-[#c9a227]" /> باقة دقائق صوت إضافية</DialogTitle>
            <DialogDescription className="pt-2 text-sm font-bold leading-7 text-slate-600">{voicePackageDialog.message}</DialogDescription>
          </DialogHeader>
          <div className="rounded-2xl border border-[#e0b83a]/30 bg-[#fffaf0] p-4 text-sm font-bold leading-7 text-[#0f2b46]">
            <p className="font-black">ماذا سيحدث عند الشراء؟</p>
            <p className="mt-1 text-slate-600">سيتم إنشاء فاتورة باقة صوت في تبويب الدفعات. بعد سدادها تضاف الدقائق إلى رصيدك تلقائياً وتستطيع تشغيل المكالمة الصوتية مرة أخرى.</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-xl bg-white p-3 text-center shadow-sm"><p className="text-[11px] text-slate-500">الدقائق</p><p className="text-lg font-black text-[#0f2b46]">{voicePackageOffer ? voicePackageOffer.minutes : '—'}</p></div>
              <div className="rounded-xl bg-white p-3 text-center shadow-sm"><p className="text-[11px] text-slate-500">السعر</p><p className="text-lg font-black text-[#0f2b46]">{voicePackageOffer ? `${voicePackageOffer.amount}$` : '—'}</p></div>
            </div>
            <p className="mt-2 text-[11px] font-bold text-slate-500">يتم تحديد عدد الدقائق والسعر من لوحة الإدارة داخل المنصة.</p>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button onClick={startVoicePackagePurchase} disabled={voicePackageBusy} className="bg-[#0f2b46] font-black text-[#f5f0e1] hover:bg-[#12365c]">{voicePackageBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Sparkles className="ml-2 h-4 w-4" />}شراء باقة صوت</Button>
            <Button variant="outline" onClick={() => setVoicePackageDialog({ open: false, message: '' })} className="border-[#0f2b46]/20 font-black text-[#0f2b46]">المتابعة كتابةً الآن</Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="aact-fade-in mx-auto flex h-[calc(100dvh-4rem)] max-w-4xl flex-col px-4 py-4">
        <div className="flex min-w-0 flex-col items-stretch gap-3 border-b border-[#0f2b46]/10 pb-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative"><div className="rounded-full bg-[#0f2b46] p-2.5 text-[#e0b83a]"><Bot className="h-6 w-6" /></div><span className="absolute -bottom-0.5 -left-0.5 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" /></div>
            <div className="min-w-0 [overflow-wrap:anywhere]"><h1 className="text-base font-black text-[#0f2b46] sm:text-lg">{chatTitle}</h1><div className="flex min-w-0 flex-wrap items-center gap-1.5"><Badge className="gap-1 bg-emerald-100 text-[9px] font-black text-emerald-700 hover:bg-emerald-100"><ShieldCheck className="h-2.5 w-2.5" /> وكيل ذكاء اصطناعي</Badge><span className="text-[10px] font-bold text-slate-400">{chatSubtitle}</span></div></div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 [&>button]:min-h-11 [&>button]:min-w-11">
            {user.role === 'STUDENT' && <Button size="sm" variant="outline" onClick={() => setReviewOpen(true)} className="border-[#c9a227] font-bold text-[#a8841a]" title="تحليل مسودة بحث التخرج"><FileSearch className="h-4 w-4" /><span className="hidden text-[11px] font-bold sm:inline">تحليل مسودة بحثي</span></Button>}
            <Button size="sm" variant="outline" onClick={() => setAutoSpeak(!autoSpeak)} className={`border-[#c9a227] ${autoSpeak ? 'bg-[#c9a227] text-[#0f2b46]' : 'text-[#a8841a]'}`} title={autoSpeak ? 'الردود الصوتية مفعلة' : 'الردود الصوتية معطلة'}>{autoSpeak ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}</Button>
            <Button size="sm" variant="outline" onClick={clearChat} className="border-red-200 text-red-500 hover:bg-red-50" title="مسح المحادثة" aria-label="مسح المحادثة"><Trash2 className="h-4 w-4" /></Button>
          </div>
        </div>

        {recordView && recordView.owner === user.id && recordView.program === activeProgramId && (
          <details className="my-2 max-h-[40vh] overflow-auto rounded-lg border p-3 text-sm">
            <summary className="cursor-pointer py-2 font-bold">تعذّر رد المشرف الذكي. عرض بيانات سجلي لهذا السؤال</summary>
            <p className="whitespace-pre-wrap break-words">{recordView.text}</p>
          </details>
        )}
        <div ref={scrollRef} className={`aact-scroll flex-1 space-y-4 overflow-y-auto pb-24 pt-4 ${voiceMode ? 'hidden' : ''}`}>
          {loadingHistory ? <div className="flex h-full items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-[#c9a227]" /></div> : messages.length === 0 ? (
            <div className="mx-auto max-w-lg py-6 text-center">
              <div className="mx-auto mb-4 w-fit rounded-2xl bg-[#0f2b46] p-4 text-[#e0b83a]"><MessageCircle className="h-9 w-9" /></div>
              <h2 className="text-lg font-black text-[#0f2b46]">أهلاً {user.name}!</h2>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{welcomeText} ابدأ <strong>محادثة صوتية حية</strong> من الزر العلوي أو اسألني كتابةً.</p>
              <div className="mt-5 grid gap-2 sm:grid-cols-2">{quickQuestions.map((qq) => <button key={qq} onClick={() => send(qq)} className="rounded-xl border border-[#0f2b46]/10 bg-white p-3 text-right text-xs font-bold text-[#0f2b46] shadow-sm transition-all hover:border-[#c9a227] hover:shadow"><Sparkles className="ml-1.5 inline h-3.5 w-3.5 text-[#c9a227]" />{qq}</button>)}</div>
            </div>
          ) : messages.map((m) => (
            <div key={m.id} className={`flex items-end gap-2 ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${m.role === 'user' ? 'bg-[#c9a227] text-[#0f2b46]' : 'bg-[#0f2b46] text-[#e0b83a]'}`}>{m.role === 'user' ? <User2 className="h-4 w-4" /> : <Bot className="h-4 w-4" />}</div>
              <div className={`group max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-loose shadow-sm sm:max-w-[75%] ${m.role === 'user' ? 'rounded-br-sm bg-[#0f2b46] text-white' : 'rounded-bl-sm bg-[#f7edd0] text-[#0f2b46]'}`}>
                <div className="mb-1.5 flex flex-wrap gap-1">{m.kind === 'THESIS_REVIEW' && <Badge className="gap-1 bg-[#c9a227] text-[9px] font-black text-[#0f2b46] hover:bg-[#c9a227]"><FileSearch className="h-2.5 w-2.5" /> تحليل مسودة بحث</Badge>}{m.role === 'assistant' && m.agent && <Badge className="gap-1 bg-white/60 text-[9px] font-black text-[#0f2b46] hover:bg-white/60"><Bot className="h-2.5 w-2.5" /> {AGENT_LABELS[m.agent] || 'الوكيل الذكي'}</Badge>}</div>
                <div className="whitespace-pre-wrap break-words">{m.role === 'assistant' ? cleanAssistantReplyText(m.content) : m.content}</div>
                {m.role === 'assistant' && m.partial && (
                  <div className="mt-2">
                    <p className="mb-1.5 text-[11px] font-bold text-[#a8841a]">انقطع الرد قبل ما يكتمل — النص اللي وصل محفوظ.</p>
                    <button onClick={() => continuePartialReply(m.id)} disabled={sending} className="rounded-full bg-[#0f2b46] px-4 py-1.5 text-xs font-black text-[#e0b83a] disabled:opacity-50">أكمل الرد</button>
                  </div>
                )}
                <div className={`mt-1.5 flex items-center justify-between gap-2 text-[10px] ${m.role === 'user' ? 'text-white/50' : 'text-[#a8841a]/70'}`}>
                  <span className="flex items-center gap-1.5">{m.time}{m.mode === 'VOICE' && <span className="flex items-center gap-0.5 font-bold"><Mic className="h-2.5 w-2.5" /> صوتي</span>}</span>
                  {m.role === 'assistant' && <div className="flex items-center gap-1"><button onClick={() => submitMessageFeedback(m, 'HELPFUL')} disabled={feedbackBusyId === m.id} className={`rounded-full px-1.5 py-1 transition-all ${feedbackByMessage[m.id] === 'HELPFUL' ? 'bg-emerald-100 text-emerald-700' : 'opacity-60 hover:bg-white/50 hover:opacity-100'}`} title="هذا الرد مفيد"><ThumbsUp className="h-3.5 w-3.5" /></button><button onClick={() => { setFeedbackReason('TOO_GENERAL'); setFeedbackNote(''); setFeedbackDialog({ open: true, message: m }) }} disabled={feedbackBusyId === m.id} className={`rounded-full px-1.5 py-1 transition-all ${feedbackByMessage[m.id] === 'NEEDS_REVIEW' ? 'bg-red-100 text-red-700' : 'opacity-60 hover:bg-white/50 hover:opacity-100'}`} title="هذا الرد يحتاج مراجعة"><ThumbsDown className="h-3.5 w-3.5" /></button><button onClick={() => { if (speakingId === m.id) { stopReader(); audioRef.current?.pause(); try { window.speechSynthesis?.cancel() } catch (error) { console.warn('Failed to cancel speech synthesis from AI response playback button.', error) }; speechUtteranceRef.current = null; setSpeakingId(null) } else void speak(m.content, m.id, m.partial ? 'STUDY_RECORD' : m.kind) }} className="opacity-60 transition-opacity hover:opacity-100" title="استمع للرد">{speakingId === m.id ? <span className="flex items-center gap-1 font-bold"><span className="aact-speak-wave"><span /><span /><span /><span /></span>يتحدث</span> : <Volume2 className="h-3.5 w-3.5" />}</button></div>}
                </div>
              </div>
            </div>
          ))}
          {sending && <div className="flex items-end gap-2"><div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#0f2b46] text-[#e0b83a]"><Bot className="h-4 w-4" /></div><div className="flex items-center gap-2 rounded-2xl rounded-bl-sm bg-[#f7edd0] px-4 py-3.5"><span className="flex gap-1"><span className="aact-typing-dot h-2 w-2 rounded-full bg-[#a8841a]" /><span className="aact-typing-dot h-2 w-2 rounded-full bg-[#a8841a]" /><span className="aact-typing-dot h-2 w-2 rounded-full bg-[#a8841a]" /></span><span className="text-[11px] font-bold text-[#a8841a]">المشرف الذكي يفكر...</span></div></div>}
          {interim && <div className="flex items-end gap-2"><div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#c9a227] text-[#0f2b46]"><Mic className="h-4 w-4" /></div><div className="max-w-[75%] rounded-2xl rounded-br-sm border-2 border-dashed border-[#c9a227] bg-white/70 px-4 py-2.5 text-sm italic text-slate-500">{interim}...</div></div>}
        </div>

        <div className="border-t border-[#0f2b46]/10 bg-[#f5f0e1]/95 pt-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
          <div className="grid grid-cols-[2.9rem_2.9rem_minmax(0,1fr)_2.9rem] items-end gap-2 sm:grid-cols-[3rem_3rem_minmax(0,1fr)_3rem]">
            <Button onClick={toggleVoiceMode} size="icon" className={`h-11 w-11 shrink-0 rounded-full sm:h-12 sm:w-12 ${voiceMode ? 'aact-pulse-mic bg-[#b22234] text-white hover:bg-[#b22234]' : 'bg-[#0f2b46] text-[#e0b83a] hover:bg-[#12365c]'}`} title={voiceMode ? 'إنهاء المحادثة الصوتية الحية' : 'محادثة صوتية حية — استماع مستمر ومقاطعة'}>{voiceMode ? <PhoneOff className="h-5 w-5" /> : <Phone className="h-5 w-5" />}</Button>
            <Button onClick={toggleMic} size="icon" variant="outline" className={`h-11 w-11 shrink-0 rounded-full border-[#0f2b46]/20 sm:h-12 sm:w-12 ${listening ? 'bg-[#c9a227] text-[#0f2b46]' : 'text-[#0f2b46]'}`} title="سؤال صوتي واحد">{listening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</Button>
            <div className="flex-1 rounded-2xl border border-[#0f2b46]/15 bg-white px-4 py-1 shadow-sm focus-within:border-[#c9a227]"><textarea value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} placeholder={listening ? 'أتحدث... تفضل بالكلام' : 'اكتب سؤالك للمشرف الذكي...'} rows={1} className="max-h-28 w-full resize-none bg-transparent py-2.5 text-sm leading-relaxed outline-none" /></div>
            <Button onClick={() => send()} disabled={sending || !input.trim()} size="icon" className="h-11 w-11 shrink-0 rounded-full bg-[#c9a227] text-[#0f2b46] hover:bg-[#e0b83a] sm:h-12 sm:w-12" title="إرسال">{sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5 rotate-180" />}</Button>
          </div>
          <p className="mt-2 text-center text-[10px] leading-relaxed text-slate-400">{sttSupported ? 'زر الهاتف: محادثة صوتية حية بمقاطعة فورية — زر المايك: سؤال صوتي واحد — وتظهر كل محادثاتك (نصاً وصوتاً) في ملفك لدى المشرف البشري والإدارة' : 'متصفحك لا يدعم الإدخال الصوتي — استخدم Chrome للحديث الصوتي، أو اكتب سؤالك'}</p>
        </div>

        <Dialog open={feedbackDialog.open} onOpenChange={(open) => setFeedbackDialog({ open, message: open ? feedbackDialog.message : null })}>
          <DialogContent className="max-w-md" dir="rtl">
            <DialogHeader><DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]"><Flag className="h-5 w-5 text-red-600" /> إرسال الرد للمراجعة</DialogTitle><DialogDescription>اختر السبب ليساعد مركز الجودة على مراجعة رد المشرف الذكي وتحسين التجربة الأكاديمية.</DialogDescription></DialogHeader>
            <div className="space-y-3"><div className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">{feedbackDialog.message?.content.slice(0, 260)}{(feedbackDialog.message?.content.length || 0) > 260 ? '...' : ''}</div><div className="space-y-1.5"><Label className="text-xs font-black">سبب المراجعة</Label><select value={feedbackReason} onChange={(e) => setFeedbackReason(e.target.value)} className="h-10 w-full rounded-xl border border-[#0f2b46]/15 bg-white px-3 text-sm font-bold outline-none focus:border-[#c9a227]">{FEEDBACK_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></div><div className="space-y-1.5"><Label className="text-xs font-black">ملاحظة اختيارية</Label><Textarea value={feedbackNote} onChange={(e) => setFeedbackNote(e.target.value)} placeholder="مثال: الرد لم يعتمد على الكتاب، أو أجاب خارج السؤال..." className="min-h-24 text-sm leading-relaxed" /></div><div className="flex gap-2"><Button variant="outline" className="flex-1" onClick={() => setFeedbackDialog({ open: false, message: null })}>إلغاء</Button><Button className="flex-1 bg-red-700 font-extrabold text-white hover:bg-red-800" disabled={!feedbackDialog.message || feedbackBusyId === feedbackDialog.message.id} onClick={async () => { if (!feedbackDialog.message) return; await submitMessageFeedback(feedbackDialog.message, 'NEEDS_REVIEW', feedbackReason, feedbackNote); setFeedbackDialog({ open: false, message: null }) }}>{feedbackBusyId === feedbackDialog.message?.id ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Flag className="ml-2 h-4 w-4" />}إرسال للمراجعة</Button></div></div>
          </DialogContent>
        </Dialog>

        <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
          <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" dir="rtl">
            <DialogHeader><DialogTitle className="flex items-center gap-2 font-black text-[#0f2b46]"><FileSearch className="h-5 w-5 text-[#a8841a]" /> تحليل مسودة بحث التخرج</DialogTitle><DialogDescription>المشرف الذكي يراجع مسودتك علمياً: الإشكالية والمنهجية والأدبيات والنتائج والتوثيق — ويحفظ التحليل في ملفك</DialogDescription></DialogHeader>
            {!review ? <div className="space-y-3.5"><div className="space-y-1.5"><Label className="text-xs font-black">عنوان البحث</Label><Input value={reviewTitle} onChange={(e) => setReviewTitle(e.target.value)} placeholder="مثال: أثر التحول الرقمي على أداء الموظفين" className="h-10 text-sm" /></div><div className="space-y-1.5"><Label className="text-xs font-black">نص المسودة (الصق فصول بحثك — كلما زادت التفاصيل كان التحليل أدق)</Label><Textarea value={reviewText} onChange={(e) => setReviewText(e.target.value)} placeholder="الصق هنا مقدمة البحث والإشكالية والمنهجية والنتائج والتوصيات..." className="min-h-44 text-sm leading-relaxed" /><p className="text-left text-[10px] font-bold text-slate-400">{reviewText.length} حرفاً {reviewText.length < 120 && '— الحد الأدنى 120'}</p></div><Button onClick={submitReview} disabled={reviewBusy || reviewText.trim().length < 120} className="w-full bg-[#0f2b46] font-extrabold text-[#f5f0e1] hover:bg-[#12365c]">{reviewBusy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <FileSearch className="ml-2 h-4 w-4" />}{reviewBusy ? 'المشرف الذكي يقرأ مسودتك ويحللها...' : 'اطلب التحليل العلمي'}</Button></div> : <div className="space-y-4"><div className={`rounded-xl p-4 text-center ${review.overallScore >= 70 ? 'bg-emerald-50' : review.overallScore >= 50 ? 'bg-amber-50' : 'bg-red-50'}`}><p className="text-3xl font-black text-[#0f2b46]">{review.overallScore}<span className="text-lg">/100</span></p><p className="mt-1 text-xs font-bold text-slate-600">{review.verdict}</p></div><div className="grid gap-3 sm:grid-cols-2"><div className="rounded-xl bg-emerald-50 p-3.5"><h4 className="mb-1.5 text-[11px] font-black text-emerald-700">نقاط القوة</h4><ul className="space-y-1 text-[11px] leading-relaxed text-emerald-800">{review.strengths.map((s, i) => <li key={i}>• {s}</li>)}</ul></div><div className="rounded-xl bg-amber-50 p-3.5"><h4 className="mb-1.5 text-[11px] font-black text-amber-700">ملاحظات جوهرية</h4><ul className="space-y-1 text-[11px] leading-relaxed text-amber-800">{review.weaknesses.map((s, i) => <li key={i}>• {s}</li>)}</ul></div></div><div className="rounded-xl bg-slate-50 p-3.5 text-[11px] leading-relaxed text-slate-700"><p><strong className="text-[#0f2b46]">المنهجية: </strong>{review.methodology}</p><p className="mt-2"><strong className="text-[#0f2b46]">الأدبيات والتوثيق: </strong>{review.sources}</p></div><div className="rounded-xl border border-[#c9a227]/40 bg-[#f7edd0]/50 p-3.5"><h4 className="mb-1.5 text-[11px] font-black text-[#a8841a]">خطوات عملية قبل المناقشة</h4><ol className="list-inside list-decimal space-y-1 text-[11px] leading-relaxed text-[#5c4d1a]">{review.nextSteps.map((s, i) => <li key={i}>{s}</li>)}</ol></div><div className="flex gap-2"><Button variant="outline" onClick={() => setReview(null)} className="flex-1 border-[#c9a227] font-bold text-[#a8841a]">تحليل مسودة أخرى</Button><Button onClick={() => { setReviewOpen(false); navigate('chat') }} className="flex-1 bg-[#0f2b46] font-bold text-[#f5f0e1] hover:bg-[#12365c]">ناقش التحليل مع المشرف</Button></div></div>}
          </DialogContent>
        </Dialog>
      </div>
    </>
  )
}
