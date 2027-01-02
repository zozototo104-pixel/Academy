import type { VoiceState } from './voiceStateMachine'

export interface AgentCallbacks {
  onState?: (s: VoiceState) => void
  onLevel?: (level: number) => void
  onUserCaption?: (text: string) => void
  onAiCaption?: (fullTextSoFar: string) => void
  onTimings?: (rows: { event: string; atMs: number }[]) => void
  onTurnComplete?: (turn: { userText: string; aiText: string; messageId?: string }) => void
  onInterrupted?: (info: { spokenPartial: string }) => void
  /** مسار صوت المشرف الخارج من Gemini Live حتى يمكن خلطه داخل تسجيل جلسة المناقشة. */
  onOutputStream?: (stream: MediaStream | null) => void
  onError?: (msg: string, code?: string, status?: number) => void
  /** سياق إضافي يرسل إلى جلسة Gemini Live، مثل سياق قاعة المناقشة أو الوحدة الدراسية. */
  programId?: string
  thesisId?: string
  context?: string
  /** Optional meeting-only endpoint; existing supervisor/defense sessions keep the default. */
  campusDesk?: string
  onCampusSession?: (id:string, limitMinutes:number) => void
  sessionEndpoint?: string
  sessionAction?: string
  managedDefenseScope?: { sessionId: string; peerId: string; committeeRevision: number; lifecycleRevision: number }
  /** Optional meeting-scoped tool endpoint; never used by existing voice consumers. */
  meetingDataEndpoint?: string
  /** Meeting station only: reports every reserved provider connection for settlement. */
  onSessionCreated?: (sessionId: string) => void
  /** Explicit device routing for the separate meeting bot station only. */
  inputDeviceId?: string
  outputDeviceId?: string
  /** صوت Gemini Live المطلوب. قاعة المناقشة تستخدم صوتاً أخف حتى لا يظهر صوت الرجل الفصيح الآلي. */
  voice?: string
  /** لهجة التفريغ/التعرّف على الصوت المطلوبة مثل ar-PS أو ar-EG. */
  dialect?: string
  purpose?: 'SUPERVISOR' | 'DISCUSSION'
  /** endpoint بديل لحفظ تفريغ الدور؛ الدردشة تحفظ في /api/ai/gemini-live/log، والمناقشة تحفظ في /api/defense. */
  logEndpoint?: string
  /** حقول إضافية ترسل مع حفظ الدور، مثل action: live-turn. */
  logExtra?: Record<string, unknown>
}

type SetupVariant = 'minimal' | 'generationConfig' | 'bare'

type LiveSessionPayload = {
  token?: string
  sessionLimitMinutes?: number
  sessionId?: string
  wsUrl: string
  setup: unknown
  sdkConfig?: Record<string, unknown>
  setupVariant?: SetupVariant
  model: string
  voice: string
  error?: string
  code?: string
  details?: string
}

type LiveSessionError = Error & { code?: string; status?: number }
type LiveFunctionCall = { id?: string; name?: string; args?: unknown }
type LiveFunctionResponse = { id: string; name: string; response: { snippets: string } }

export function isLiveMinutesExhausted(error: { code?: string; status?: number } | null | undefined): boolean {
  return error?.status === 402 || error?.code === 'LIVE_MINUTES_EXHAUSTED'
}

export function isLiveAccessDenied(error: { code?: string; status?: number } | null | undefined): boolean {
  return error?.status === 403 && (error?.code === 'AI_SUPERVISOR_LOCKED' || error?.code === 'DEFENSE_NOT_SCHEDULED')
}

function getToken(): string {
  try { return localStorage.getItem('aact_token') || '' } catch { return '' }
}

function liveFunctionArgs(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
    } catch {
      return {}
    }
  }
  return {}
}

function liveBookSearchQuery(call: LiveFunctionCall): string {
  const args = liveFunctionArgs(call.args)
  return String(args.query || '').trim().slice(0, 300)
}

function friendlyClientError(e: unknown): string {
  const raw = String((e as any)?.message || e || '').trim()
  if (!raw) return 'تعذر بدء المحادثة الصوتية.'
  if (/يجب تسجيل الدخول|UNAUTHORIZED|401/i.test(raw)) return 'يجب تسجيل الدخول أولاً قبل بدء محادثة Gemini Live.'
  if (/NotAllowedError|Permission denied|permission|denied|رفض|السماح/i.test(raw)) {
    return 'المتصفح رفض المايكروفون. افتح إعدادات الموقع في Safari/Chrome واسمح بالمايكروفون ثم أعد المحاولة.'
  }
  if (/NotFoundError|DevicesNotFoundError|no microphone|الميكروفون غير موجود/i.test(raw)) {
    return 'لم يتم العثور على مايكروفون في هذا الجهاز.'
  }
  if (/NotReadableError|TrackStartError|device is busy/i.test(raw)) {
    return 'الميكروفون مستخدم من تطبيق آخر أو غير متاح حالياً. أغلق أي مكالمة أخرى ثم جرّب مجدداً.'
  }
  if (/mediaDevices|getUserMedia|secure context|HTTPS/i.test(raw)) {
    return 'هذا المتصفح لا يسمح بالمايكروفون هنا. افتح الموقع عبر HTTPS ومن Safari/Chrome مباشرة.'
  }
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit/i.test(raw)) {
    return 'انتهت حصة Gemini Live مؤقتاً. فعّل Billing أو انتظر إعادة ضبط الحصة.'
  }
  if (/API key|API_KEY|PERMISSION_DENIED|UNAUTHENTICATED|403|401/i.test(raw)) {
    return 'مفتاح Gemini غير صالح أو لا يملك صلاحية Gemini Live.'
  }
  if (/model|نموذج/i.test(raw) && /not found|not supported|invalid|غير صحيح|غير متاح|غير مقبولة/i.test(raw)) {
    return 'نموذج Gemini Live غير متاح لهذا المشروع. جرّب gemini-2.5-flash-native-audio-preview-12-2025 أو فعّل صلاحية Live API.'
  }
  return raw.slice(0, 420)
}

function b64FromInt16(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}

function b64ToInt16(b64: string): Int16Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Int16Array(bytes.buffer)
}

function downsampleTo16k(input: Float32Array, inputRate: number): Int16Array {
  if (inputRate === 16000) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i++) out[i] = Math.max(-1, Math.min(1, input[i])) * 0x7fff
    return out
  }
  const ratio = inputRate / 16000
  const len = Math.max(1, Math.floor(input.length / ratio))
  const out = new Int16Array(len)
  for (let i = 0; i < len; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    const v = sum / Math.max(1, end - start)
    out[i] = Math.max(-1, Math.min(1, v)) * 0x7fff
  }
  return out
}

class Pcm24Player {
  unlock() {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctx || this.ctx) return
    this.ctx = new Ctx({ sampleRate: 24000 }) as AudioContext
    void this.ctx.resume().catch(() => {})
  }
  private ctx: AudioContext | null = null
  private recorderDest: MediaStreamAudioDestinationNode | null = null
  private nextTime = 0
  private readonly volumeBoost = 1.7
  private onOutputStream?: (stream: MediaStream | null) => void
  private sinkId?: string

  constructor(onOutputStream?: (stream: MediaStream | null) => void, sinkId?: string) {
    this.onOutputStream = onOutputStream
    this.sinkId = sinkId
  }

  private ensureRecorderDestination() {
    if (!this.ctx || this.recorderDest) return
    try {
      this.recorderDest = this.ctx.createMediaStreamDestination()
      this.onOutputStream?.(this.recorderDest.stream)
    } catch {
      this.recorderDest = null
    }
  }

  async play(b64: string) {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctx) throw new Error('AudioContext غير مدعوم في هذا المتصفح')
    if (!this.ctx) {
      this.ctx = new Ctx({ sampleRate: 24000 }) as AudioContext
      if (this.sinkId) {
        const setSinkId = (this.ctx as any).setSinkId
        if (typeof setSinkId !== 'function') throw new Error('هذا المتصفح لا يدعم اختيار مخرج الصوت للمشرف الذكي؛ استخدم Chrome حديثاً على الجهاز المستقل.')
        await setSinkId.call(this.ctx, this.sinkId)
      }
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {})
    this.ensureRecorderDestination()

    const pcm = b64ToInt16(b64)
    const buf = this.ctx.createBuffer(1, pcm.length, 24000)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768

    const src = this.ctx.createBufferSource()
    const gain = this.ctx.createGain()
    gain.gain.value = this.volumeBoost
    src.buffer = buf
    src.connect(gain)
    gain.connect(this.ctx.destination)
    if (this.recorderDest) gain.connect(this.recorderDest)

    const now = this.ctx.currentTime
    if (this.nextTime < now + 0.03) this.nextTime = now + 0.03
    src.start(this.nextTime)
    this.nextTime += buf.duration
  }

  stop() {
    this.nextTime = 0
    this.onOutputStream?.(null)
    this.recorderDest = null
    try { this.ctx?.close() } catch (error) { console.warn('Failed to close Gemini PCM player audio context.', error) }
    this.ctx = null
  }
}

export class GeminiLiveAgent {
  private cb: AgentCallbacks
  private ws: WebSocket | null = null
  private sdkSession: any = null
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private processor: ScriptProcessorNode | null = null
  private worklet: AudioWorkletNode | null = null
  private silentSink: GainNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private player: Pcm24Player
  private muted = false
  private running = false
  private stoppedByCaller = false
  private setupReady = false
  private usingSdk = false
  private startedAt = 0
  private timings: { event: string; atMs: number }[] = []
  private userText = ''
  private aiText = ''
  private model = ''
  private lastUserSpeechAt = 0

  constructor(callbacks: AgentCallbacks = {}) {
    this.cb = callbacks
    this.player = new Pcm24Player((stream) => this.cb.onOutputStream?.(stream), this.cb.outputDeviceId)
  }

  private state(s: VoiceState) { this.cb.onState?.(s) }
  private mark(event: string) {
    const atMs = Math.round(performance.now() - this.startedAt)
    this.timings.push({ event, atMs })
    this.cb.onTimings?.(this.timings.slice(-12))
  }

  async start(): Promise<void> {
    if (this.running) return
    this.running = true
    this.stoppedByCaller = false
    this.setupReady = false
    this.usingSdk = false
    this.startedAt = performance.now()
    this.userText = ''
    this.aiText = ''
    this.lastUserSpeechAt = 0
    // واجهة فقط: نبقى في حالة تجهيز حتى تكتمل جلسة Gemini Live فعلياً.
    // لا نعرض «تحدث الآن» قبل فتح الاتصال حتى لا يظن الطالب أن المشرف لا يستجيب في أول تشغيل.
    this.state('IDLE')

    try {
      // لا نرسل تحية تلقائية ولا نعمل VAD يدوي هنا.
      // Gemini Live يستمع باستمرار ويدير نهاية الدور والمقاطعة بنفسه.
      if (this.cb.campusDesk) this.player.unlock()
      await this.prepareMicrophone()
      if (this.stoppedByCaller) throw new Error('تم إيقاف الجلسة')
      this.mark('تم السماح بالمايكروفون')
      await this.connectWithFallbacks()
    } catch (e) {
      this.stop()
      const original = e as LiveSessionError
      const error = new Error(friendlyClientError(e)) as LiveSessionError
      error.code = original?.code
      error.status = original?.status
      throw error
    }
  }

  private async prepareMicrophone(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('getUserMedia غير مدعوم أو الموقع غير مفتوح عبر HTTPS')
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
        ...(this.cb.inputDeviceId ? { deviceId: { exact: this.cb.inputDeviceId } } : {}),
      },
    })
    if (this.stoppedByCaller) {
      this.stream?.getTracks().forEach(track => track.stop())
      this.stream = null
      throw new Error('تم إيقاف الجلسة')
    }

    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    if (!Ctx) throw new Error('AudioContext غير مدعوم في هذا المتصفح')
    this.ctx = new Ctx() as AudioContext
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {})
    if (this.stoppedByCaller || !this.ctx || !this.stream) throw new Error('تم إيقاف الجلسة')
    this.source = this.ctx.createMediaStreamSource(this.stream)
    this.silentSink = this.ctx.createGain()
    this.silentSink.gain.value = 0

    if (this.ctx.audioWorklet) {
      try {
        await this.ctx.audioWorklet.addModule('/worklets/pcm-capture.js')
        if (this.stoppedByCaller || !this.ctx) throw new Error('تم إيقاف الجلسة')
        this.worklet = new AudioWorkletNode(this.ctx, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
        this.worklet.port.onmessage = (ev) => this.sendWorkletAudioFrame(ev.data)
        this.source.connect(this.worklet)
        this.worklet.connect(this.silentSink)
        this.silentSink.connect(this.ctx.destination)
        return
      } catch (error) {
        console.warn('AudioWorklet microphone capture unavailable; falling back to ScriptProcessorNode.', error)
        try { this.worklet?.disconnect() } catch (error) { console.warn('Failed to disconnect Gemini Live worklet.', error) }
        this.worklet = null
      }
    } else {
      console.warn('AudioWorklet is not supported; falling back to ScriptProcessorNode for microphone capture.')
    }

    if (this.stoppedByCaller || !this.ctx || !this.source || !this.silentSink) throw new Error('تم إيقاف الجلسة')
    this.processor = this.ctx.createScriptProcessor(4096, 1, 1)
    this.processor.onaudioprocess = (e) => this.sendAudioFrame(e)
    this.source.connect(this.processor)
    this.processor.connect(this.silentSink)
    this.silentSink.connect(this.ctx.destination)
  }

  private async connectWithFallbacks(): Promise<void> {
    // One campus call reserves one interval, using the configured model only.
    if (this.cb.campusDesk) {
      const session = await this.createLiveSession('minimal')
      this.model = session.model
      await this.openRawSocket(session)
      return
    }
    if (this.cb.managedDefenseScope) {
      const session = await this.createLiveSession('minimal')
      this.model = session.model
      await this.openSdkSession(session)
      return
    }
    const failures: string[] = []
    const modelCandidates: Array<string | undefined> = [
      undefined,
      'gemini-2.5-flash-native-audio-preview-12-2025',
    ]

    for (const model of modelCandidates) {
      try {
        const session = await this.createLiveSession('minimal', model)
        this.model = session.model
        await this.openSdkSession(session)
        return
      } catch (e) {
        const msg = String((e as any)?.message || e)
        if (isLiveMinutesExhausted(e as LiveSessionError) || isLiveAccessDenied(e as LiveSessionError)) throw e
        failures.push(`SDK/${model || 'saved'}: ${msg.slice(0, 160)}`)
        this.closeConnectionOnly()
      }
    }

    const variants: SetupVariant[] = ['minimal', 'generationConfig', 'bare']
    for (const model of modelCandidates) {
      for (const variant of variants) {
        try {
          const session = await this.createLiveSession(variant, model)
          this.model = session.model
          await this.openRawSocket(session)
          return
        } catch (e) {
          const msg = String((e as any)?.message || e)
          if (isLiveMinutesExhausted(e as LiveSessionError) || isLiveAccessDenied(e as LiveSessionError)) throw e
          failures.push(`WS/${variant}/${model || 'saved'}: ${msg.slice(0, 160)}`)
          this.closeConnectionOnly()
        }
      }
    }

    throw new Error(failures.slice(-6).join(' | ') || 'تعذر فتح اتصال Gemini Live')
  }

  private async createLiveSession(setupVariant: SetupVariant, model?: string): Promise<LiveSessionPayload> {
    this.mark(`طلب جلسة Gemini Live (${model || 'saved'} / ${setupVariant})`)
    if (this.stoppedByCaller) throw new Error('تم إيقاف الجلسة')
    const body: Record<string, unknown> = { setupVariant }
    if (model) body.model = model
    if (this.cb.voice) body.voice = this.cb.voice
    if (this.cb.dialect) body.dialect = this.cb.dialect
    if (this.cb.purpose) body.purpose = this.cb.purpose
    if (this.cb.campusDesk) {
      body.campusDesk = this.cb.campusDesk
      // CampusCall requires explicit microphone and adult consent before start.
      body.microphoneConfirmed = true
      body.adultConfirmed = true
    }
    if (this.cb.programId) body.programId = this.cb.programId
    if (this.cb.thesisId) body.thesisId = this.cb.thesisId
    if (this.cb.context && this.cb.purpose !== 'DISCUSSION') body.context = this.cb.context
    if (this.cb.sessionAction) body.action = this.cb.sessionAction
    if (this.cb.managedDefenseScope) {
      body.managedDefenseScope = this.cb.managedDefenseScope
      body.microphoneConfirmed = true
    }
    const sessionRes = await fetch(this.cb.sessionEndpoint || '/api/ai/gemini-live/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
      body: JSON.stringify(body),
    })
    const session: LiveSessionPayload = await sessionRes.json().catch(() => ({
      error: 'تعذر قراءة رد Gemini Live من الخادم',
      wsUrl: '',
      setup: null,
      model: '',
      voice: '',
    }))
    if (!sessionRes.ok || !session.wsUrl) {
      const detail = session.details ? ` — ${session.details}` : ''
      const error = new Error((session.error || `فشل إنشاء جلسة Gemini Live HTTP ${sessionRes.status}`) + detail) as LiveSessionError
      error.status = sessionRes.status
      error.code = session.code
      throw error
    }
    // Each provider setup attempt may reserve a distinct server-side record.
    // The meeting station settles all attempts, even failed connections.
    if (session.sessionId) this.cb.onSessionCreated?.(session.sessionId)
    if (this.cb.campusDesk && session.sessionId) this.cb.onCampusSession?.(session.sessionId,session.sessionLimitMinutes || 1)
    if (this.stoppedByCaller) throw new Error('تم إيقاف الجلسة')
    return session
  }

  private async openSdkSession(session: LiveSessionPayload): Promise<void> {
    if (!session.token) throw new Error('لم يرجع الخادم Gemini Live token للـ SDK')
    const mod: any = await import('@google/genai')
    const GoogleGenAI = mod.GoogleGenAI
    if (!GoogleGenAI) throw new Error('تعذر تحميل GoogleGenAI في المتصفح')
    if (this.stoppedByCaller) throw new Error('تم إيقاف الجلسة')

    await new Promise<void>(async (resolve, reject) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        this.usingSdk = true
        this.setupReady = true
        this.state('LISTENING')
        this.mark('اكتمل إعداد Gemini Live عبر SDK')
        resolve()
      }
      const fail = (msg: unknown) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        reject(new Error(String((msg as any)?.message || msg || 'فشل اتصال SDK')))
      }
      const timer = window.setTimeout(() => fail('انتهت مهلة اتصال Gemini Live SDK'), 18_000)

      try {
        const ai = new GoogleGenAI({ apiKey: session.token })
        const connection = await ai.live.connect({
          model: session.model,
          config: session.sdkConfig || { responseModalities: ['AUDIO'] },
          callbacks: {
            onopen: () => this.mark('فتح Gemini Live SDK'),
            onmessage: (message: any) => this.handleServerMessage(message),
            onerror: (error: any) => fail(error),
            onclose: (event: any) => {
              if (!settled) fail(`انقطع اتصال SDK قبل الاكتمال${event?.code ? ` (code ${event.code})` : ''}`)
              else if (this.running) this.cb.onError?.('انقطع اتصال Gemini Live. اضغط الهاتف لبدء مكالمة جديدة.')
              this.running = false
            },
          },
        })
        if (settled || this.stoppedByCaller) {
          connection?.close?.()
          if (!settled) fail('تم إيقاف الجلسة')
          return
        }
        this.sdkSession = connection
        finish()
      } catch (e) {
        fail(e)
      }
    })
  }

  private openRawSocket(session: LiveSessionPayload): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (msg: string) => {
        if (!settled) {
          settled = true
          reject(new Error(msg))
        } else {
          this.cb.onError?.(friendlyClientError(msg))
        }
      }

      const timer = window.setTimeout(() => fail('لم يكتمل إعداد اتصال Gemini Live خلال المهلة المحددة'), 15_000)

      this.ws = new WebSocket(session.wsUrl)
      if (this.cb.campusDesk) this.ws.binaryType = 'arraybuffer'
      this.ws.onopen = () => {
        this.mark(`فتح WebSocket (${session.setupVariant || 'minimal'})`)
        this.ws?.send(JSON.stringify(session.setup))
      }
      this.ws.onerror = () => fail('تعذر الاتصال بـ Gemini Live. تحقق من المفتاح والحصة وBilling.')
      this.ws.onclose = (ev) => {
        window.clearTimeout(timer)
        if (!this.setupReady) {
          const suffix = ev?.code ? ` (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ''})` : ''
          fail('انقطع اتصال Gemini Live قبل اكتمال الإعداد' + suffix)
        } else if (this.running) {
          this.cb.onError?.('انقطع اتصال Gemini Live. اضغط الهاتف لبدء مكالمة جديدة.')
        }
        this.running = false
      }
      this.ws.onmessage = (ev) => {
        const completed = this.handleRawMessage(ev.data instanceof ArrayBuffer ? new TextDecoder().decode(ev.data) : ev.data)
        if (completed && !settled) {
          settled = true
          window.clearTimeout(timer)
          this.usingSdk = false
          this.setupReady = true
          this.state('LISTENING')
          this.mark('اكتمل إعداد Gemini Live عبر WebSocket')
          resolve()
        }
      }
    })
  }

  private updateMicLevel(peak: number) {
    this.cb.onLevel?.(Math.min(1, peak * 6))
    const isUserSpeaking = peak > 0.018
    if (isUserSpeaking) {
      this.lastUserSpeechAt = performance.now()
      this.state('USER_SPEAKING')
    } else if (this.lastUserSpeechAt && performance.now() - this.lastUserSpeechAt > 900) {
      // واجهة فقط: بعد أول كلام للطالب، اعرض أن المشرف يعالج السؤال بدل أن تبدو الجلسة صامتة.
      this.state('THINKING')
    } else {
      this.state('LISTENING')
    }
  }

  private sendPcmBase64(data: string) {
    try {
      if (this.usingSdk && this.sdkSession?.sendRealtimeInput) {
        this.sdkSession.sendRealtimeInput({ audio: { mimeType: 'audio/pcm;rate=16000', data } })
        return
      }
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({
          realtimeInput: {
            audio: { mimeType: 'audio/pcm;rate=16000', data },
          },
        }))
      }
    } catch (e) {
      this.cb.onError?.(friendlyClientError(e))
    }
  }

  private sendWorkletAudioFrame(message: { peak?: number; pcm?: ArrayBuffer }) {
    if (!this.running || !this.setupReady || this.muted) return
    this.updateMicLevel(Number(message?.peak || 0))
    const pcmBuffer = message?.pcm
    if (!pcmBuffer) return
    this.sendPcmBase64(b64FromInt16(new Int16Array(pcmBuffer)))
  }

  private sendAudioFrame(e: AudioProcessingEvent) {
    if (!this.running || !this.setupReady || this.muted || !this.ctx) return

    const input = e.inputBuffer.getChannelData(0)
    let peak = 0
    for (let i = 0; i < input.length; i++) peak = Math.max(peak, Math.abs(input[i]))
    this.updateMicLevel(peak)

    this.sendPcmBase64(b64FromInt16(downsampleTo16k(input, this.ctx.sampleRate || 48000)))
  }

  private handleRawMessage(raw: any): boolean {
    let msg: any
    try { msg = JSON.parse(String(raw)) } catch { return false }
    return this.handleServerMessage(msg)
  }

  private async fetchBookSnippetsForTool(query: string): Promise<string> {
    if (!query) return ''
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 3_000)
    try {
      const response = await fetch('/api/ai/book-search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
        body: JSON.stringify({ query }),
        signal: controller.signal,
      })
      if (!response.ok) return ''
      const payload = await response.json().catch(() => ({} as any))
      return String(payload?.snippets || '').slice(0, 4000)
    } catch {
      return ''
    } finally {
      window.clearTimeout(timer)
    }
  }

  private sendBookSearchToolResponses(functionResponses: LiveFunctionResponse[]) {
    if (!functionResponses.length) return
    try {
      if (this.usingSdk && this.sdkSession?.sendToolResponse) {
        this.sdkSession.sendToolResponse({ functionResponses })
        return
      }
      if (this.usingSdk && this.sdkSession?.send_tool_response) {
        this.sdkSession.send_tool_response({ functionResponses })
        return
      }
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ toolResponse: { functionResponses } }))
      }
    } catch {
      // لا نوقف المحادثة الصوتية إذا تعذر تسليم نتيجة البحث.
    }
  }

  private async handleBookSearchToolCall(toolCall: any) {
    const functionCalls: LiveFunctionCall[] = Array.isArray(toolCall?.functionCalls) ? toolCall.functionCalls : []
    const searchCalls = functionCalls.filter((call) => call?.name === 'search_course_books')
    if (!searchCalls.length) return
    const functionResponses = await Promise.all(searchCalls.map(async (call) => ({
      id: String(call.id || ''),
      name: 'search_course_books',
      response: { snippets: await this.fetchBookSnippetsForTool(liveBookSearchQuery(call)) },
    })))
    this.sendBookSearchToolResponses(functionResponses)
  }

  // Only the dedicated meeting participant uses this function tool.
  // Fail closed: API errors become explicit unavailable evidence, never zero totals.
  private async handleMeetingQueryToolCall(toolCall: any) {
    const calls: LiveFunctionCall[] = Array.isArray(toolCall?.functionCalls) ? toolCall.functionCalls : []
    const targets = calls.filter((call) => call?.name === 'query_meeting_academy')
    if (!targets.length || !this.cb.meetingDataEndpoint) return
    const functionResponses = await Promise.all(targets.map(async (call) => {
      const query = liveBookSearchQuery(call)
      let snippets = 'تعذّر التحقق من المعلومات الآن؛ لا تقدّم أرقامًا أو أسماء غير مؤكدة.'
      if (query) {
        try {
          const response = await fetch(this.cb.meetingDataEndpoint!, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
            body: JSON.stringify({ action: 'live-data', question: query }),
          })
          const result = await response.json().catch(() => ({}))
          if (response.ok && typeof result?.snippets === 'string') snippets = result.snippets.slice(0, 18000)
          else snippets = String(result?.error || 'بيانات المنصة غير متاحة لهذا السؤال أو لهذا الحساب.').slice(0, 400)
        } catch { /* keep explicit unavailable evidence */ }
      }
      return { id: String(call.id || ''), name: 'query_meeting_academy', response: { snippets } }
    }))
    this.sendBookSearchToolResponses(functionResponses)
  }

  private handleServerMessage(msg: any): boolean {
    if (!msg || this.stoppedByCaller) return false
    if (msg.error) {
      const error = msg.error
      this.cb.onError?.(
        friendlyClientError(typeof error === 'string' ? error : error.message || 'خطأ من Gemini Live'),
        typeof error.code === 'string' ? error.code : undefined,
        typeof error.status === 'number' ? error.status : undefined,
      )
      return false
    }
    if (msg.setupComplete) return true
    if (msg.toolCall) {
      if (this.cb.campusDesk) return false
      if (this.cb.meetingDataEndpoint) void this.handleMeetingQueryToolCall(msg.toolCall)
      else if (!this.cb.managedDefenseScope) void this.handleBookSearchToolCall(msg.toolCall)
      return false
    }

    const sc = msg.serverContent || msg
    if (sc.interrupted) {
      this.interrupt()
      return false
    }

    const inputText = sc.inputTranscription?.text || sc.interimInputTranscription?.text || sc.inputAudioTranscription?.text || sc.inputTranscription?.transcript
    if (inputText) {
      this.userText = inputText
      this.cb.onUserCaption?.(this.userText)
    }
    const outputText = sc.outputTranscription?.text || sc.outputAudioTranscription?.text || sc.outputTranscription?.transcript
    if (outputText) {
      this.aiText += outputText
      this.cb.onAiCaption?.(this.aiText)
    }
    const parts = sc.modelTurn?.parts || sc.content?.parts || []
    for (const part of parts) {
      const b64 = part?.inlineData?.data
      if (b64) {
        this.state('AI_SPEAKING')
        this.mark('استقبال صوت Gemini PCM 24k')
        void this.player.play(b64).catch((e) => this.cb.onError?.(friendlyClientError(e)))
      }
    }
    if (sc.turnComplete || sc.generationComplete) {
      const userText = this.userText.trim()
      const aiText = this.aiText.trim()
      if (userText || aiText) {
        this.cb.onTurnComplete?.({ userText, aiText })
        if (!this.cb.campusDesk) void this.logTurn(userText, aiText)
      }
      this.userText = ''
      this.aiText = ''
      this.lastUserSpeechAt = 0
      this.state('LISTENING')
    }
    return false
  }

  private async logTurn(userText: string, aiText: string) {
    if (this.cb.managedDefenseScope) return
    try {
      const endpoint = this.cb.logEndpoint || '/api/ai/gemini-live/log'
      await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
        body: JSON.stringify({ ...(this.cb.logExtra || {}), userText, aiText, model: this.model }),
      })
    } catch (error) {
      console.warn('Failed to log Gemini live voice turn.', error)
    }
  }

  interrupt() {
    this.player.stop()
    this.cb.onInterrupted?.({ spokenPartial: this.aiText })
    this.state('LISTENING')
  }

  setMuted(v: boolean) {
    this.muted = v
    this.state(v ? 'IDLE' : 'LISTENING')
  }

  private closeConnectionOnly() {
    this.setupReady = false
    this.usingSdk = false
    try { this.sdkSession?.close?.() } catch (error) { console.warn('Failed to close Gemini Live SDK session.', error) }
    try { this.ws?.close() } catch (error) { console.warn('Failed to close Gemini Live websocket.', error) }
    this.sdkSession = null
    this.ws = null
  }

  stop() {
    this.stoppedByCaller = true
    this.running = false
    this.lastUserSpeechAt = 0
    this.closeConnectionOnly()
    this.player.stop()
    try { this.processor?.disconnect() } catch (error) { console.warn('Failed to disconnect Gemini Live processor.', error) }
    try { this.worklet?.port.close() } catch (error) { console.warn('Failed to close Gemini Live worklet port.', error) }
    try { this.worklet?.disconnect() } catch (error) { console.warn('Failed to disconnect Gemini Live worklet.', error) }
    try { this.silentSink?.disconnect() } catch (error) { console.warn('Failed to disconnect Gemini Live silent sink.', error) }
    try { this.source?.disconnect() } catch (error) { console.warn('Failed to disconnect Gemini Live audio source.', error) }
    try { this.ctx?.close() } catch (error) { console.warn('Failed to close Gemini Live audio context.', error) }
    try { this.stream?.getTracks().forEach((t) => t.stop()) } catch (error) { console.warn('Failed to stop Gemini Live media tracks.', error) }
    this.stream = null
    this.ctx = null
    this.processor = null
    this.worklet = null
    this.silentSink = null
    this.source = null
    this.state('IDLE')
  }
}
