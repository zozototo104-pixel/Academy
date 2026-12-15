import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { AI_RATE_LIMITS, enforceUserAiRateLimit } from '@/lib/ai-rate-limits'
import {
  ensureGeminiKey,
  geminiTTSWav,
  isAuthError,
  isQuotaError,
} from '@/lib/gemini'

export const runtime = 'nodejs'
export const maxDuration = 60

// POST /api/ai/tts — تحويل نص المشرف الذكي إلى صوت (لمستخدمي المنصة فقط)
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    if (!user) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    }
    if ((user as any).role === 'VISITOR') {
      return NextResponse.json({ error: 'هذه الخدمة غير متاحة لحسابات الزوار' }, { status: 403 })
    }
    const limited = enforceUserAiRateLimit(req, AI_RATE_LIMITS.tts, user.id)
    if (limited) return limited

    const { text, speed } = await req.json()
    const cleanText = String(text || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[`*_#>\[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!cleanText) {
      return NextResponse.json({ error: 'النص مطلوب' }, { status: 400 })
    }
    if (cleanText.length > 8000) {
      return NextResponse.json({ error: 'النص أطول من الحد المسموح' }, { status: 400 })
    }

    const geminiReady = await ensureGeminiKey().catch(() => false)
    if (!geminiReady) {
      return NextResponse.json({ error: 'تعذر توليد الصوت حالياً. النص ظاهر ويمكنك الضغط على زر السماعة للمحاولة مرة أخرى.' }, { status: 502 })
    }
    const diagnostics: { credentialSource: 'db' | 'env' | 'none' | 'unknown' } = { credentialSource: 'unknown' }
    try {
      const wav = await geminiTTSWav(cleanText, {
        speed: Number(speed) || 1.0,
        onCredentialSource: (source) => { diagnostics.credentialSource = source },
      })
      return audioResponse(wav)
    } catch (e: any) {
      const msg = String(e?.message || e || '')
      const authRejected = isAuthError(e)
      const quotaLimited = !authRejected && isQuotaError(e)
      const reason = /\bACCESS_TOKEN_TYPE_UNSUPPORTED\b/.test(msg) ? 'ACCESS_TOKEN_TYPE_UNSUPPORTED'
        : /\bAPI_KEY_INVALID\b/.test(msg) ? 'API_KEY_INVALID'
        : authRejected ? 'CREDENTIAL_REJECTED'
        : quotaLimited ? 'QUOTA_LIMIT'
        : msg === 'GEMINI_TTS_EMPTY' ? 'EMPTY_AUDIO'
        : 'PROVIDER_ERROR'
      const upstreamStatus = Number(e?.status ?? e?.code)
      console.error('Gemini TTS error:', {
        ...diagnostics,
        upstreamStatus: Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599 ? upstreamStatus : null,
        reason,
      })
      if (authRejected) {
        return NextResponse.json({ error: 'مفتاح Gemini غير صالح للصوت أو لا يملك الصلاحية المطلوبة.', code: 'GEMINI_TTS_CREDENTIAL_REJECTED' }, { status: 401 })
      }
      if (quotaLimited) {
        return NextResponse.json({ error: 'انتهت حصة Gemini الصوتية مؤقتاً. جرّب لاحقاً أو فعّل Billing.' }, { status: 429 })
      }
      return NextResponse.json({ error: 'تعذر توليد الصوت حالياً. النص ظاهر ويمكنك الضغط على زر السماعة للمحاولة مرة أخرى.' }, { status: 502 })
    }
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    }
    console.error('TTS route error:', e)
    return NextResponse.json({ error: 'تعذر توليد الصوت' }, { status: 500 })
  }
}

function buildSpeechPreview(text: string): string {
  const clean = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>\[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (clean.length <= 420) return clean

  const sentences = clean.split(/(?<=[.!؟?])\s+/).filter(Boolean)
  let out = ''
  for (const s of sentences) {
    const next = `${out} ${s}`.trim()
    if (next.length > 380) break
    out = next
    if (out.length >= 230) break
  }

  if (!out) out = clean.slice(0, 360).replace(/\s+\S*$/, '')
  return `${out}… التفاصيل مكتوبة أمامك في الرسالة.`
}

function audioResponse(buf: Buffer): NextResponse {
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      'Content-Type': 'audio/wav',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-store',
      'Accept-Ranges': 'bytes',
    },
  })
}

function splitText(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text]
  const sentences = text.split(/(?<=[.!؟?])\s+/)
  const chunks: string[] = []
  let current = ''
  for (const s of sentences) {
    if ((current + ' ' + s).trim().length <= maxLen) {
      current = (current + ' ' + s).trim()
    } else {
      if (current) chunks.push(current)
      if (s.length <= maxLen) {
        current = s
      } else {
        let rest = s
        while (rest.length > maxLen) {
          let cut = rest.lastIndexOf('،', maxLen)
          if (cut < maxLen * 0.5) cut = rest.lastIndexOf(' ', maxLen)
          if (cut < maxLen * 0.5) cut = maxLen
          chunks.push(rest.slice(0, cut).trim())
          rest = rest.slice(cut).trim()
        }
        current = rest
      }
    }
  }
  if (current) chunks.push(current)
  return chunks
}

// إيجاد بداية chunk البيانات «data» فعلياً بقراءة الترويسة (يدعم الترويسات الموسعة LIST/fact)
function findDataStart(buf: Buffer): number {
  let pos = 12 // RIFF....WAVE
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4)
    const size = buf.readUInt32LE(pos + 4)
    if (id === 'data') return pos + 8
    pos += 8 + size + (size % 2)
  }
  return 44
}

function mergeWav(parts: Buffer[]): Buffer {
  if (parts.length === 0) return Buffer.alloc(0)
  const first = parts[0]
  const header = first.subarray(0, 44)
  const buffers = parts.map((p) => p.subarray(findDataStart(p)))
  const dataSize = buffers.reduce((s, b) => s + b.length, 0)
  const newHeader = Buffer.from(header)
  newHeader.writeUInt32LE(36 + dataSize, 4)
  newHeader.writeUInt32LE(dataSize, 40)
  return Buffer.concat([newHeader, ...buffers])
}
