import { GoogleGenAI, createPartFromUri, createUserContent } from '@google/genai'
import { geminiApiKeys, isRetryableGeminiKeyError } from '@/lib/gemini'
import { autoAsrRanking, isTextAiAutoModeEnabled } from '@/lib/text-ai'
import { resolveAsrBackendOrder, type AsrBackendName } from '@/lib/ai-auto-mode'

// Step 7g — auto selection WITHIN ASR only (never through the text
// router): the stored AI_AUTO_RANKING:ASR order decides which
// transcription backend is tried first. OFF (or an empty ranking) =
// today's order (Gemini, then Whisper). The Gemini Files-API protocol
// and the Whisper-compatible endpoint are unchanged — only the order
// in which they are tried can change.
async function asrBackendOrder(): Promise<AsrBackendName[]> {
  const autoMode = await isTextAiAutoModeEnabled().catch(() => false)
  const ranking = autoMode ? await autoAsrRanking().catch(() => []) : []
  return resolveAsrBackendOrder({ autoMode, ranking, available: ['GEMINI', 'WHISPER'] })
}

type TranscribeAudioOptions = {
  mimeType?: string | null
  languageCode?: string | null
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function cleanBase64AndMime(audioBase64: string, mimeType?: string | null) {
  const raw = String(audioBase64 || '').trim()
  const dataUrlMatch = raw.match(/^data:([^;]+);base64,(.+)$/i)
  const detectedMime = dataUrlMatch?.[1] || mimeType || ''
  const clean = dataUrlMatch?.[2] || raw
  return { clean, mimeType: normalizeAudioMimeType(detectedMime) }
}

function normalizeAudioMimeType(value?: string | null) {
  const raw = String(value || '').trim().toLowerCase()
  const base = raw.split(';')[0]?.trim() || ''
  if (base) return base
  return 'audio/ogg'
}

// مفاتيح ASR تأتي من مصدر إعدادات Gemini نفسه الذي يفكّه gemini.ts
// (إعدادات المنصة المفكوكة ثم متغيرات البيئة بترتيبها) — كانت ASR تقرأ
// مفتاح بيئة وحيداً خارج المسبح كلياً فلا تدوير ولا بديل عند موته.
// GOOGLE_API_KEY يبقى احتياطاً أخيراً لأنه كان مصدر ASR التاريخي وحده
// في بعض البيئات.
async function asrGeminiKeys(): Promise<string[]> {
  const fromSettings = await geminiApiKeys().catch(() => [] as string[])
  const googleEnv = String(process.env.GOOGLE_API_KEY || '').trim()
  return [...new Set([...fromSettings, ...(googleEnv ? [googleEnv] : [])])].filter(Boolean)
}

function audioExtensionForMime(mimeType: string) {
  const mime = normalizeAudioMimeType(mimeType)
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3'
  if (mime.includes('wav')) return 'wav'
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('opus')) return 'opus'
  if (mime.includes('ogg')) return 'ogg'
  return 'audio'
}

function shouldWaitForGeminiFileState(state: string) {
  const normalized = String(state || '').toUpperCase()
  return normalized.includes('PROCESSING') || normalized.includes('PENDING') || normalized.includes('UNSPECIFIED')
}

async function waitForGeminiFileReady(ai: GoogleGenAI, uploadedFile: any) {
  const name = uploadedFile?.name
  if (!name) return uploadedFile

  let file = uploadedFile
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const state = String(file?.state || '').toUpperCase()
    if (!state || state.includes('ACTIVE') || state.includes('READY')) return file
    if (state.includes('FAILED') || state.includes('ERROR')) {
      throw new Error(`Gemini ASR uploaded file failed to become active: ${state}`)
    }
    if (!shouldWaitForGeminiFileState(state)) return file
    await sleep(400 + attempt * 250)
    file = await ai.files.get({ name } as any).catch(() => file)
  }
  console.warn('Gemini ASR uploaded file still not active after wait:', String(file?.state || 'unknown').slice(0, 80))
  return file
}

function previewGeminiParts(parts: any[]) {
  try {
    return JSON.stringify(parts).slice(0, 500)
  } catch {
    return String(parts).slice(0, 500)
  }
}

function extractGeminiTranscript(response: any) {
  const parts = Array.isArray(response?.candidates?.[0]?.content?.parts)
    ? response.candidates[0].content.parts
    : []

  const fromTranscription = parts
    .map((part: any) => part?.audioTranscription?.text ?? part?.audioTranscription?.transcript ?? '')
    .filter((text: unknown) => typeof text === 'string' && text.trim())
    .join(' ')
    .trim()

  if (fromTranscription) return fromTranscription

  const fromText = parts
    .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
    .join(' ')
    .trim()

  if (!fromText) {
    console.warn('Gemini ASR returned empty transcript parts:', previewGeminiParts(parts))
  }

  return fromText
}

// محاولة واحدة بمفتاح واحد: رفع الملف ثم توليد النص ثم حذف الملف المؤقت.
async function transcribeWithGeminiKey(apiKey: string, clean: string, mimeType: string, options: TranscribeAudioOptions = {}) {
  const ai = new GoogleGenAI({ apiKey })
  const audioBuffer = Buffer.from(clean, 'base64')
  const audioBlob = new Blob([audioBuffer], { type: mimeType })
  let uploadedFile: any = null

  try {
    uploadedFile = await ai.files.upload({
      file: audioBlob as any,
      config: {
        mimeType,
        displayName: `whatsapp-voice-${Date.now()}.${audioExtensionForMime(mimeType)}`,
      },
    } as any)

    uploadedFile = await waitForGeminiFileReady(ai, uploadedFile)

    const fileUri = uploadedFile?.uri
    const fileMimeType = uploadedFile?.mimeType || mimeType
    if (!fileUri) throw new Error('Gemini ASR upload did not return a file URI.')

    const response = await ai.models.generateContent({
      model: process.env.GEMINI_ASR_MODEL || 'gemini-3.5-transcribe',
      contents: [createUserContent([createPartFromUri(fileUri, fileMimeType)])],
      config: options.languageCode
        ? {
            audioTranscriptionConfig: {
              languageCodes: [options.languageCode],
            },
          }
        : undefined,
    } as any)

    return extractGeminiTranscript(response)
  } finally {
    const uploadedName = uploadedFile?.name
    if (uploadedName) {
      ai.files.delete({ name: uploadedName }).catch((error: any) => {
        console.warn('Gemini ASR temp file delete failed:', String(error).slice(0, 240))
      })
    }
  }
}

// تدوير المفاتيح: جرّب مفاتيح المسبح بالترتيب، وانتقل للمفتاح التالي عند
// أخطاء المفتاح القابلة للتدوير (401/402/403/429 وأخطاء المصادقة/الحصة).
// أي خطأ آخر (حالة ملف، ردّ فارغ الشكل...) يخرج فوراً كما كان قبلاً حتى
// يتعامل معه المستدعي ويرجع لمسار Whisper المتوافق.
async function transcribeWithGemini(audioBase64: string, options: TranscribeAudioOptions = {}) {
  const keys = await asrGeminiKeys()
  if (!keys.length) return null

  const { clean, mimeType } = cleanBase64AndMime(audioBase64, options.mimeType)
  if (!clean) return ''

  let lastError: unknown = null
  for (const apiKey of keys) {
    try {
      return await transcribeWithGeminiKey(apiKey, clean, mimeType, options)
    } catch (error) {
      lastError = error
      if (!isRetryableGeminiKeyError(error)) throw error
      console.warn('Gemini ASR key failed; rotating to next key:', String((error as any)?.message || error).slice(0, 240))
    }
  }
  throw lastError instanceof Error ? lastError : new Error('GEMINI_ASR_KEYS_EXHAUSTED')
}

async function transcribeWithWhisperCompatible(audioBase64: string, mimeType: string, requestTimeoutMs = 25_000) {
  const { clean } = cleanBase64AndMime(audioBase64, mimeType)
  if (!clean) return null
  const groqKey = (process.env.GROQ_API_KEY || process.env.GROQ_API_KEYS || '').split(/[,\n]/).map((s) => s.trim()).find(Boolean) || ''
  const providers = [
    { name: 'OPENAI', key: process.env.OPENAI_API_KEY || '', base: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1', model: process.env.OPENAI_ASR_MODEL || 'whisper-1' },
    { name: 'GROQ', key: groqKey, base: process.env.GROQ_API_BASE || 'https://api.groq.com/openai/v1', model: process.env.GROQ_ASR_MODEL || 'whisper-large-v3-turbo' },
  ].filter((p) => p.key.trim())
  if (!providers.length) return null
  const audioBuffer = Buffer.from(clean, 'base64')
  for (const provider of providers) {
    const form = new FormData()
    form.set('file', new Blob([audioBuffer], { type: mimeType }) as any, `voice.${audioExtensionForMime(mimeType)}`)
    form.set('model', provider.model)
    form.set('response_format', 'json')
    try {
      const response = await fetch(`${provider.base.replace(/\/$/, '')}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.key}` },
        body: form,
        signal: AbortSignal.timeout(requestTimeoutMs),
      } as any)
      const data: any = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data?.error?.message || `${provider.name} ASR HTTP ${response.status}`)
      const text = String(data?.text || '').trim()
      if (text) return text
    } catch (error) {
      console.warn('Whisper-compatible ASR failed:', JSON.stringify({ provider: provider.name, error: String((error as any)?.message || error).slice(0, 240) }).slice(0, 500))
    }
  }
  return null
}

// WhatsApp voice clips have a hard processing budget in the webhook. For these
// short clips, avoid uploading a temporary Gemini File and polling its state
// before transcription. The general ASR API keeps its historical behavior.
export async function transcribeWhatsAppVoiceBase64(audioBase64: string, options: TranscribeAudioOptions = {}) {
  const { clean, mimeType } = cleanBase64AndMime(audioBase64, options.mimeType)
  if (!clean) throw new Error('ASR_AUDIO_EMPTY')

  const order = await asrBackendOrder()
  const model = String(process.env.GEMINI_WHATSAPP_ASR_MODEL || 'gemini-3.8-flash').trim()
  const keys = await asrGeminiKeys()
  const startedAt = Date.now()
  // Fast Gemini inline attempt (no file upload). Kept as a closure so the
  // ASR order above can put Whisper first when auto mode ranks it first.
  const tryFastGemini = async (): Promise<string | null> => {
    for (const apiKey of keys.slice(0, 2)) {
      // Leave time for an independent Whisper-compatible provider and the
      // historical ASR path before WhatsApp's 38-second envelope expires.
      if (Date.now() - startedAt > 14_000) break
      try {
        const ai = new GoogleGenAI({ apiKey })
        const response = await ai.models.generateContent({
          model,
          contents: [createUserContent([
            'انسخ الكلام المسموع حرفياً باللغة المنطوقة، بما فيها العربية. أرجع النص المنطوق فقط دون شرح أو ترجمة أو تخمين.',
            { inlineData: { mimeType, data: clean } },
          ])],
          config: {
            // Gemini 3.8 Flash rejects legacy sampling options such as temperature.
            maxOutputTokens: 4096,
            httpOptions: { timeout: 8_000 },
          },
        } as any)
        const transcript = extractGeminiTranscript(response).trim()
        if (transcript) return transcript
      } catch (error) {
        console.warn('WhatsApp fast ASR failed; trying next available backend:', String((error as any)?.message || error).slice(0, 180))
      }
    }
    return null
  }
  const tryWhisper = async (): Promise<string | null> => {
    // Whisper is attempted BEFORE the slower file-upload path, not after it:
    // otherwise a Gemini Files API stall can consume the webhook deadline.
    const whisper = await transcribeWithWhisperCompatible(clean, mimeType, 6_000)
    return whisper?.trim() ? whisper.trim() : null
  }
  for (const backend of order) {
    const transcript = backend === 'WHISPER' ? await tryWhisper() : await tryFastGemini()
    if (transcript) return transcript
  }
  return transcribeAudioBase64(clean, { ...options, mimeType })
}

export async function transcribeAudioBase64(audioBase64: string, options: TranscribeAudioOptions = {}) {
  const { clean, mimeType } = cleanBase64AndMime(audioBase64, options.mimeType)
  if (!clean) throw new Error('ASR_AUDIO_EMPTY')

  // Step 7g: backends are tried in ASR-ranked order (Gemini first when
  // auto is OFF — today's behaviour). Each backend keeps its own
  // protocol and failure handling; only the try order is ranked.
  const order = await asrBackendOrder()
  let geminiFailure: unknown = null
  for (const backend of order) {
    if (backend === 'WHISPER') {
      const whisperText = await transcribeWithWhisperCompatible(clean, mimeType)
      if (whisperText?.trim()) return whisperText.trim()
      continue
    }
    try {
      const geminiText = await transcribeWithGemini(clean, { ...options, mimeType })
      if (geminiText?.trim()) return geminiText.trim()
      geminiFailure = new Error('GEMINI_ASR_EMPTY_OR_UNAVAILABLE')
    } catch (error) {
      geminiFailure = error
    }
  }

  console.warn('ASR providers exhausted:', JSON.stringify({
    mimeType,
    gemini: String((geminiFailure as any)?.message || geminiFailure).slice(0, 240),
  }))
  throw new Error('ASR_PROVIDERS_UNAVAILABLE')
}
