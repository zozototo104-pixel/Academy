'use client'

import { useEffect, useRef, useState } from 'react'
import { campusLocalDictation } from './campus-speech'

import { campusLocalArabicVoice, speakCampusReply } from './campus-tts'
import { GeminiLiveAgent } from '../../lib/voice/geminiLiveAgent'
import { campusGeminiLiveEnabled } from '../../lib/campus-gemini-live-policy'

const localVoiceRequired = 'ما في صوت عربي محلي متاح على جهازك. المحادثة الصوتية توقفت، وبتقدر تكمل كتابةً.'

interface Dictation {
  lang: string
  processLocally?: boolean
  continuous: boolean
  interimResults: boolean
  start(): void
  abort(): void
  onresult: (event: { results: SpeechRecognitionResultList }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
}

type Recognizer = {
  new (): Dictation
  available?(options: { langs: string[]; processLocally: true }): Promise<string>
}

export default function CampusCall({
  ask,
  disabled,
  pitch = 1,
  desk,
  programId,
  allowLive: deskLiveEnabled,
}: {
  desk: string
  programId?: string
  allowLive: boolean
  pitch?: number
  ask: (text: string) => Promise<string | undefined>
  disabled: boolean
}) {
  const allowLive = deskLiveEnabled && campusGeminiLiveEnabled()
  const stopRef = useRef<null | (() => void)>(null)
  const [mode, choose] = useState<'tts' | 'gemini'>('tts')
  const [captions, caption] = useState({ user: '', reply: '' })
  const [reading, setReading] = useState(false)
  const skip = useRef<null | (() => void)>(null)
  const currentAsk = useRef(ask)
  const [live, setLive] = useState(false)
  const [consent, agree] = useState(false)
  const [message, info] = useState('')
  useEffect(() => {
    currentAsk.current = ask
  }, [ask])
  useEffect(() => {
    const stop = () => stopRef.current?.()
    const hidden = () => {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', stop)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [])

  function startGemini() {
    if (!allowLive || disabled || stopRef.current || !consent) return
    let stopped = false,
      session = '',
      started = 0,
      deadline = 0
    const settle = () => {
      if (!session) return
      const sessionId = session
      session = ''
      void fetch('/api/ai/live-usage', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, actualSeconds: Math.ceil((Date.now() - started) / 1000) }),
      }).catch(() => {})
    }
    const stop = (reason = 'انتهت المكالمة.') => {
      if (stopped) return
      stopped = true
      stopRef.current = null
      window.clearTimeout(deadline)
      agent.stop()
      settle()
      setLive(false)
      info(reason)
    }
    const agent = new GeminiLiveAgent({
      purpose: 'SUPERVISOR',
      programId,
      campusDesk: desk,
      onCampusSession: (id, minutes) => {
        session = id
        started = Date.now()
        if (stopped) {
          settle()
          return
        }
        window.clearTimeout(deadline)
        deadline = window.setTimeout(() => stop('انتهى وقت الجلسة المتاح.'), minutes * 60000)
      },
      onState: (state) => {
        if (stopped || state === 'IDLE') return
        info(
          state === 'AI_SPEAKING'
            ? 'Gemini Live يجيب، يمكنك المقاطعة.'
            : state === 'THINKING'
              ? 'جارٍ تجهيز الرد…'
              : 'Gemini Live متصل · الميكروفون مفتوح',
        )
      },
      onUserCaption: (text) => {
        if (!stopped) caption({ user: text, reply: '' })
      },
      onAiCaption: (text) => {
        if (!stopped) caption((prev) => ({ ...prev, reply: text }))
      },
      onTurnComplete: (turn) => {
        if (!stopped) caption({ user: turn.userText, reply: turn.aiText })
      },
      onError: () => stop('انقطع اتصال Gemini Live. أعد المحاولة أو اختر صوت المتصفح.'),
    })
    stopRef.current = stop
    setLive(true)
    caption({ user: '', reply: '' })
    info('جارٍ تشغيل Gemini Live…')
    deadline = window.setTimeout(() => stop('تأخر الاتصال. تحقّق من إذن الميكروفون ثم أعد المحاولة.'), 45000)
    void agent
      .start()
      .catch((e) =>
        stop(
          e.status === 402
            ? 'انتهت دقائق Gemini Live المتاحة.'
            : e.status === 403
              ? 'تحقق من صلاحية الصوت والإشراف للبرنامج المختار.'
              : e.status
                ? 'تعذر بدء Gemini Live. تحقق من إعدادات المنصة والحصة المتاحة.'
                : 'تعذر الاتصال. تحقق من إذن الميكروفون والشبكة أو اختر صوت المتصفح.',
        ),
      )
  }
  async function begin() {
    if (disabled || !consent || stopRef.current) return
    const browser = window as Window & { SpeechRecognition?: Recognizer; webkitSpeechRecognition?: Recognizer }
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    const synth = window.speechSynthesis
    if (!Speech || !synth || !window.SpeechSynthesisUtterance) {
      info('المحادثة الصوتية غير مدعومة في هذا المتصفح. يمكنك الكتابة.')
      return
    }
    if (!campusLocalArabicVoice(synth)) {
      info(localVoiceRequired)
      return
    }
    let mic: Dictation | undefined
    let stopped = false,
      timer = 0,
      silence = 0
    let cancelRead: (() => void) | undefined
    const controller = new AbortController()
    const stop = (reason = 'انتهت المحادثة الصوتية.') => {
      if (stopped) return
      stopped = true
      stopRef.current = null
      controller.abort()
      window.clearTimeout(timer)
      try {
        mic?.abort()
      } catch {
        /* Recognition may already have ended before cleanup. */
      }
      cancelRead?.()
      skip.current = null
      setReading(false)
      setLive(false)
      info(reason)
    }
    stopRef.current = stop
    setLive(true)
    async function check() {
      const r = await fetch('/api/campus/access?plan=voice', { cache: 'no-store', signal: controller.signal })
      if (!r.ok || !(await r.json()).active) throw Error()
    }
    async function listen() {
      if (stopped || !Speech) return
      try {
        info('جارٍ التحقق من التفعيل…')
        await check()
        const local = await campusLocalDictation(Speech)
        if (stopped) return
        if (!local) return stop('جهازك ما بيدعم تحويل الكلام العربي إلى نص محليًا. اكتب سؤالك لنفس الموظف بدل إرسال تسجيلك لخدمة خارجية.')
        const rec = local
        mic = rec
        rec.lang = 'ar-SA'
        rec.continuous = false
        rec.interimResults = false
        let answered = false
        function retry() {
          if (stopped || answered || mic !== rec) return
          answered = true
          if (++silence > 2) return stop('انتهى الاستماع بعد فترة صمت. يمكنك إعادة البدء.')
          timer = window.setTimeout(() => void listen(), 450)
        }
        rec.onresult = async (e) => {
          if (stopped || answered || mic !== rec) return
          answered = true
          silence = 0
          try {
            rec.abort()
          } catch {
            /* already ended */
          }
          const text = e.results[0]?.[0]?.transcript.trim()
          if (!text || text.length > 500) return stop('لم ألتقط سؤالًا واضحًا. جرّب سؤالًا أقصر.')
          info('الموظف يراجع سؤالك…')
          try {
            await check()
            if (stopped) return
            const answer = await currentAsk.current(text)
            if (stopped) return
            if (!answer) return stop('تعذّر استلام الرد. راجع الرسالة المكتوبة.')
            await check()
            if (stopped) return
            let resumed = false
            const resume = () => {
              if (stopped || resumed) return
              resumed = true
              skip.current = null
              setReading(false)
              timer = window.setTimeout(() => void listen(), 400)
            }
            setReading(true)
            info('الموظف يجيب… سيعود الميكروفون للعمل بعد الرد.')
            skip.current = () => {
              cancelRead?.()
              resume()
            }
            const cancel = speakCampusReply(synth, answer, pitch, resume)
            if (!cancel) return stop(localVoiceRequired)
            cancelRead = cancel
          } catch {
            stop('تعذّر التحقق من صلاحية الصوت. حدّث الاشتراك.')
          }
        }
        rec.onend = retry
        rec.onerror = (event) => {
          if (event.error === 'no-speech') return retry()
          if (!answered)
            stop(event.error === 'not-allowed' ? 'اسمح بالميكروفون أولًا.' : 'تعذّر التقاط الصوت. جرّب مجددًا.')
        }
        rec.start()
        info('الميكروفون مفتوح · تكلّم الآن')
      } catch {
        stop('تعذّر بدء المحادثة. راجع تفعيل الحساب ودعم المتصفح.')
      }
    }
    await listen()
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {(['tts', 'gemini'] as const).map((v) => (
          <button
            type="button"
            key={v}
            disabled={live || (v === 'gemini' && !allowLive)}
            aria-pressed={mode === v}
            className={
              'rounded-xl border px-3 py-2 font-bold ' +
              (mode === v ? 'bg-amber-200 text-slate-900' : 'border-white/40')
            }
            onClick={() => {
              if (mode !== v) {
                choose(v)
                agree(false)
                info('')
                caption({ user: '', reply: '' })
              }
            }}
          >
            {v === 'gemini' ? 'محادثة حيّة · Gemini Live' : 'صوت المتصفّح · TTS'}
          </button>
        ))}
      </div>
      {!allowLive && <p>Gemini Live غير متاح في المقر حاليًا. يمكنك الكتابة أو استخدام صوت المتصفح إذا كان متاحًا.</p>}
      <label className="block">
        <input type="checkbox" checked={consent} disabled={live} onChange={(e) => agree(e.target.checked)} />{' '}
        {mode === 'gemini'
          ? 'أوافق على إرسال صوت الميكروفون إلى Google Gemini Live طوال الاتصال. تسري حدود جلسات المنصة. لن أذكر أسرارًا أو رموز تحقق.'
          : 'أوافق على استخدام الميكروفون لتحويل كلامي إلى نص على جهازي. يُرسل النص لنفس محادثة الموظف، ويُقرأ الرد بصوت محلي إذا توفر. لن أذكر أسرارًا أو رموز تحقق.'}
      </label>
      <button
        type="button"
        className="rounded-lg bg-white px-3 py-2 font-bold text-slate-900 disabled:opacity-60"
        disabled={!live && (!consent || disabled || (mode === 'gemini' && !allowLive))}
        onClick={() => (live ? stopRef.current?.() : mode === 'gemini' ? startGemini() : void begin())}
      >
        {live ? 'إنهاء المكالمة' : mode === 'gemini' ? 'بدء Gemini Live' : 'بدء المحادثة الصوتية'}
      </button>
      {reading && (
        <button type="button" className="mx-2 underline" onClick={() => skip.current?.()}>
          تخطّي القراءة والتحدث الآن
        </button>
      )}
      <p role="status">{message}</p>
      {mode === 'gemini' && (
        <div className="max-h-44 overflow-auto">
          <p>{captions.user}</p>
          <p>{captions.reply}</p>
        </div>
      )}
    </div>
  )
}
