import { NextRequest, NextResponse } from 'next/server'
import { requireUser } from '@/lib/auth'
import { createGeminiLiveEphemeralToken, ensureGeminiKey, type GeminiLivePurpose } from '@/lib/gemini'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { getGeminiLiveAllowance, reserveGeminiLiveUsage } from '@/lib/live-usage-guard'
import { buildDefenseLiveSystemInstruction, buildDefenseOnlyContextForStudent } from '@/lib/defense-agent-context'
import { requireStudentAiSupervisorAccess } from '@/lib/student-ai-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function normalizePurpose(value: unknown): GeminiLivePurpose {
  const v = String(value || '').trim().toUpperCase()
  return v === 'DISCUSSION' || v === 'DEFENSE' ? 'DISCUSSION' : 'SUPERVISOR'
}

async function handler(req: NextRequest) {
  try {
    const user = await requireUser()
    if ((user as any).role === 'VISITOR') {
      return NextResponse.json({ error: 'هذه الخدمة غير متاحة لحسابات الزوار' }, { status: 403 })
    }
    const liveLimit = enforceApiRateLimit(req, 'ai:live-token', 20, 10 * 60 * 1000, user.id)
    if (liveLimit) return liveLimit

    const urlPurpose = req.nextUrl.searchParams.get('purpose')
    const urlThesisId = req.nextUrl.searchParams.get('thesisId')
    let bodyPurpose: unknown = null
    let bodyThesisId: unknown = null
    let programId = req.nextUrl.searchParams.get('programId')
    let bodySessionId: unknown = null
    if (req.method === 'POST') {
      const body = await req.json().catch(() => null) as any
      if (typeof body?.programId === 'string') programId = body.programId
      bodyPurpose = body?.purpose
      bodyThesisId = body?.thesisId
      bodySessionId = body?.sessionId
    }
    const purpose = normalizePurpose(bodyPurpose || urlPurpose)
    // نفس بوابة استحقاق المشرف الذكي في مسار الجلسة الأصلي: طالب مقفل
    // أكاديميًا لا يسكّ رموز SUPERVISOR من هذا المدخل أيضًا.
    if ((user as any).role === 'STUDENT' && purpose === 'SUPERVISOR') {
      try {
        await requireStudentAiSupervisorAccess(user as any, programId)
      } catch (err: any) {
        if (err?.code === 'AI_SUPERVISOR_LOCKED' || err?.message === 'AI_SUPERVISOR_LOCKED') {
          return NextResponse.json({ error: err.reason, code: 'AI_SUPERVISOR_LOCKED' }, { status: 403 })
        }
        throw err
      }
    }
    const thesisId = String(bodyThesisId || urlThesisId || '').trim() || null
    const sessionId = String(bodySessionId || req.nextUrl.searchParams.get('sessionId') || '').trim() || `live_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    let systemInstruction: string | undefined
    if (purpose === 'DISCUSSION') {
      if (!thesisId) return NextResponse.json({ error: 'thesisId مطلوب لفتح جلسة المناقشة الصوتية.' }, { status: 400 })
      const defense = await buildDefenseOnlyContextForStudent(user.id, thesisId)
      if (!defense) return NextResponse.json({ error: 'يجب وجود مناقشة مجدولة مرتبطة ببحثك قبل فتح جلسة المناقشة الصوتية.' }, { status: 409 })
      systemInstruction = buildDefenseLiveSystemInstruction(defense.context)
    }
    await ensureGeminiKey()
    const allowance = await getGeminiLiveAllowance({ userId: user.id, role: user.role, purpose })
    if (!allowance.ok) {
      return NextResponse.json({ error: allowance.message, liveUsage: allowance }, { status: allowance.status })
    }

    const reserveMinutes = Math.min(2, allowance.sessionLimitMinutes)
    const payload = await createGeminiLiveEphemeralToken(purpose, { sessionLimitMinutes: allowance.sessionLimitMinutes, systemInstruction })
    const usage = await reserveGeminiLiveUsage({ userId: user.id, role: user.role, purpose, requestedMinutes: reserveMinutes, sessionId })
    if (!usage.ok) {
      return NextResponse.json({ error: usage.message, liveUsage: usage }, { status: usage.status })
    }
    return NextResponse.json({ ...payload, liveUsage: usage, sessionId: usage.sessionId || sessionId, sessionLimitMinutes: allowance.sessionLimitMinutes })
  } catch (e: any) {
    const msg = String(e?.message || e || '')
    if (msg === 'UNAUTHORIZED') return NextResponse.json({ error: 'يلزم تسجيل الدخول قبل إنشاء جلسة Gemini Live' }, { status: 401 })
    if (msg === 'GEMINI_NOT_CONFIGURED') return NextResponse.json({ error: 'مفتاح Gemini غير مضبوط في إعدادات المنصة أو Vercel' }, { status: 400 })
    console.error('Gemini live token error:', msg.slice(0, 400))
    return NextResponse.json({ error: 'تعذر إنشاء رمز جلسة Gemini Live المؤقت' }, { status: 500 })
  }
}

export async function GET(req: NextRequest) {
  return handler(req)
}

export async function POST(req: NextRequest) {
  return handler(req)
}
