import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { storeFileBuffer, storageErrorMessage } from '@/lib/storage'
import { AI_RATE_LIMITS, base64DecodedSize, enforceUserAiRateLimit } from '@/lib/ai-rate-limits'

// Never resolve a mutation against the newest thesis of a multi-program
// student. Old single-thesis clients may continue without a selector.
async function ownedDefenseThesis(userId: string, thesisId: string) {
  const ownerScope = { userId, OR: [{ admissionId: null }, { admission: { userId } }] }
  if (thesisId) return db.thesisSubmission.findFirst({ where: { id: thesisId, ...ownerScope }, include: { defenseSessions: { orderBy: { attempt: 'desc' }, take: 1, select: { id: true, state: true } } } })
  const candidates = await db.thesisSubmission.findMany({ where: ownerScope, select: { id: true }, take: 2 })
  if (candidates.length !== 1) return null
  return db.thesisSubmission.findFirst({ where: { id: candidates[0].id, ...ownerScope }, include: { defenseSessions: { orderBy: { attempt: 'desc' }, take: 1, select: { id: true, state: true } } } })
}

// GET /api/defense — حالة قاعة المناقشة للطالب الحالي
export async function GET(req?: NextRequest) {
  try {
    const user = await requireUser()
    const thesisId = req?.nextUrl.searchParams.get('thesisId') || ''
    const thesis = await ownedDefenseThesis(user.id, thesisId)
    if (!thesis) return NextResponse.json({ error: 'حدد بحث التخرج الخاص بهذا التسجيل أولًا' }, { status: 404 })
    if (thesis.status !== 'SCHEDULED' || !thesis.defenseDate) {
      return NextResponse.json({ error: 'لم تُجدول مناقشتك بعد — انتظر إشعار الجدولة' }, { status: 400 })
    }
    const messages = thesis.defenseSessions?.length ? [] : await db.defenseMessage.findMany({
      where: { thesisId: thesis.id },
      orderBy: { createdAt: 'asc' },
    })
    return NextResponse.json({
      thesis: {
        id: thesis.id,
        title: thesis.title,
        abstract: thesis.abstract,
        defenseDate: thesis.defenseDate,
        committee: thesis.committee,
        agentMember: thesis.agentMember,
        defenseStatus: thesis.defenseStatus,
        aiScore: thesis.aiScore,
        aiRecommendation: thesis.aiRecommendation,
        defenseBreakdown: thesis.defenseBreakdown,
        defenseMinutes: thesis.defenseMinutes,
        recordingSize: thesis.recordingSize,
        resultScore: thesis.resultScore,
      },
      messages,
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    }
    console.error('defense GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل قاعة المناقشة' }, { status: 500 })
  }
}

// POST /api/defense — historical recording recovery only
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser()
    const { action, dataUrl, mime, durationSec, thesisId } = await req.json()
    const limited = enforceUserAiRateLimit(
      req,
      action === 'save-recording' ? AI_RATE_LIMITS.defenseRecording : AI_RATE_LIMITS.defense,
      user.id
    )
    if (limited) return limited

    if (thesisId != null && typeof thesisId !== 'string') return NextResponse.json({ error: 'معرّف البحث غير صالح' }, { status: 400 })
    const thesis = await ownedDefenseThesis(user.id, thesisId || '')
    if (!thesis) return NextResponse.json({ error: 'حدد بحث التخرج الخاص بهذا التسجيل أولًا' }, { status: 404 })
    if (thesis.status !== 'SCHEDULED') {
      return NextResponse.json({ error: 'مناقشتك غير مجدولة' }, { status: 400 })
    }
    // A managed attempt is controlled by the authenticated human lifecycle.
    // Do not let the legacy AI endpoint start/end it, delete history or overwrite recordings.
    if (thesis.defenseSessions?.length) return NextResponse.json({ error: 'هذه جلسة بشرية مستقلة؛ يتولى رئيس اللجنة أو الإدارة بدءها وإنهاءها. مسارات الذكاء والتسجيل القديمة غير متاحة لهذه المحاولة.', code: 'MANAGED_DEFENSE' }, { status: 409 })
    // Academic policy: an AI must never start, conduct, assess or end an
    // official defense independently. Preserve historical evidence and the
    // existing recording upload path; staff handle historical cases manually.
    if (['start', 'answer', 'end', 'transcript', 'ai-note', 'live-turn'].includes(String(action))) {
      return NextResponse.json({ error: 'المناقشة بشرية. راجع الإدارة لتوثيق الموعد والمحضر والنتيجة؛ الاستشارة الصوتية الخاصة متاحة لرئيس اللجنة في المحاولة المُدارة فقط.', code: 'HUMAN_DEFENSE_REQUIRED' }, { status: 409 })
    }
    // Historical recording recovery remains available; no AI examiner actions remain.
    if (action === 'save-recording') {
      if (!['IN_PROGRESS','COMPLETED','NEEDS_REVIEW'].includes(thesis.defenseStatus || '')) {
        return NextResponse.json({ error: 'لا يمكن رفع تسجيل قبل بدء جلسة المناقشة', status: 'NOT_STARTED' }, { status: 409 })
      }
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
        return NextResponse.json({ error: 'بيانات التسجيل غير صالحة' }, { status: 400 })
      }
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
      const recordingMime = String(mime || 'video/webm').slice(0, 60)
      const estimatedSize = base64DecodedSize(base64)
      if (estimatedSize > 24 * 1024 * 1024) {
        return NextResponse.json({ error: 'حجم التسجيل يتجاوز 24 ميجابايت — لن تُأرشف (جلسة طويلة جداً)' }, { status: 413 })
      }
      const buffer = Buffer.from(base64, 'base64')
      const size = buffer.byteLength
      if (size > 24 * 1024 * 1024) {
        return NextResponse.json({ error: 'حجم التسجيل يتجاوز 24 ميجابايت — لن تُأرشف (جلسة طويلة جداً)' }, { status: 413 })
      }
      let stored
      try {
        stored = await storeFileBuffer({
          namespace: `defense-recordings/${user.id}`,
          buffer,
          fileName: `defense-${thesis.id}.webm`,
          mimeType: recordingMime,
        })
      } catch (storageError) {
        return NextResponse.json({ error: storageErrorMessage(storageError) }, { status: 500 })
      }
      const attached = await db.thesisSubmission.updateMany({
        where: { id: thesis.id, userId: user.id, admissionId: thesis.admissionId, fileVersion: thesis.fileVersion,
          planVersion: thesis.planVersion, defenseSessions: { none: {} }, defenseStatus: { in: ['IN_PROGRESS','COMPLETED','NEEDS_REVIEW'] } },
        data: {
          recordingData: null,
          recordingStorageProvider: stored.provider,
          recordingStorageKey: stored.key,
          recordingUrl: stored.url,
          recordingMime,
          recordingSize: size,
          recordingDurationSec: Number(durationSec) > 0 ? Math.round(Number(durationSec)) : null,
        },
      })
      if (attached.count !== 1) return NextResponse.json({ error: 'تغيّرت المحاولة؛ لم يُربط التسجيل بالسجل الجديد', code: 'DEFENSE_RECORDING_STALE' }, { status: 409 })
      await audit({ id: user.id, name: user.name }, 'ARCHIVE_DEFENSE_RECORDING', 'ThesisSubmission', thesis.id, `أرشفة تسجيل جلسة المناقشة (${Math.round(size / 1024)} ك.ب)`)
      return NextResponse.json({ ok: true, size })
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'يجب تسجيل الدخول' }, { status: 401 })
    }
    console.error('defense POST error:', e)
    return NextResponse.json({ error: 'تعذر تنفيذ الإجراء في قاعة المناقشة' }, { status: 500 })
  }
}
