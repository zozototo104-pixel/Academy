import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { readStoredFile } from '@/lib/storage'
import { canEnterDefenseRoom } from '@/lib/defense-invites'
import { normalizeStorageKeyForPolicy } from '@/lib/prod-safety'

const MAX_DEFENSE_RECORDING_BYTES = 350 * 1024 * 1024

// GET /api/admin/defense-recording?thesisId=xxx — تشغيل تسجيل جلسة المناقشة المؤرشف
// Staff and the original student may view verified legacy recordings here;
// managed attempts use the separate archive authorization and hash check.
export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || !['ADMIN', 'SUPERVISOR', 'STUDENT'].includes(user.role)) throw new Error('UNAUTHORIZED')
    const thesisId = req.nextUrl.searchParams.get('thesisId')
    if (!thesisId) return NextResponse.json({ error: 'معرف البحث مطلوب' }, { status: 400 })

    const thesis = await db.thesisSubmission.findUnique({ where: { id: thesisId },
      include: { defenseSessions: { take: 1, select: { id: true } } } })
    if (!thesis) return NextResponse.json({ error: 'البحث غير موجود' }, { status: 404 })

    // Historical thesis-level recordings are not attributed to managed attempts.
    // When both exist, only administration may reconcile the unscoped original.
    if (user.role !== 'ADMIN' && thesis.defenseSessions.length) return NextResponse.json({ error: 'راجع الإدارة للسجل التاريخي غير المنسوب لمحاولة' }, { status: 403 })
    // Never let a managed recording be fetched through the historical endpoint.
    const references = [thesis.recordingStorageKey, thesis.recordingUrl]
    if (references.some(value => {
      let decoded = String(value || '')
      try { decoded = decodeURIComponent(decoded) } catch { return true }
      return /(?:^|\/)defense-recordings\/session\//i.test(normalizeStorageKeyForPolicy(decoded))
    })) return NextResponse.json({ error: 'استخدم أرشيف المحاولة المحمي' }, { status: 403 })

    if (user.role === 'STUDENT') {
      // Preserve the original owner's legacy recording right without allowing
      // a different account or a mismatched admission to inherit it.
      if (thesis.userId !== user.id || (thesis.admissionId && !await db.admissionApplication.findFirst({
        where: { id: thesis.admissionId, userId: user.id }, select: { id: true },
      }))) return NextResponse.json({ error: 'هذا التسجيل لا يخص تسجيلك الدراسي' }, { status: 403 })
    }

    // المشرف لا يطّلع إلا على تسجيلات طلابه المعيّنين عليه — الدور وحده لا يكفي.
    if (user.role === 'SUPERVISOR') {
      const allowed = await canEnterDefenseRoom(thesis, user)
      if (!allowed) return NextResponse.json({ error: 'هذا التسجيل لا يخص أحد طلابك' }, { status: 403 })
    }

    const stored = await readStoredFile({
      provider: thesis.recordingStorageProvider,
      key: thesis.recordingStorageKey,
      url: thesis.recordingUrl,
      mimeType: thesis.recordingMime || 'video/webm',
      maxBytes: MAX_DEFENSE_RECORDING_BYTES,
      timeoutMs: 25_000,
    })

    const fallback = !stored && thesis.recordingData
      ? { buffer: Buffer.from(thesis.recordingData, 'base64'), mimeType: thesis.recordingMime || 'video/webm' }
      : null
    const recording = stored || fallback
    if (!recording) return NextResponse.json({ error: 'لا يوجد تسجيل مؤرشف لهذه الجلسة' }, { status: 404 })

    return new NextResponse(new Uint8Array(recording.buffer), {
      headers: {
        'Content-Type': recording.mimeType || thesis.recordingMime || 'video/webm',
        'Content-Length': String(recording.buffer.length),
        'Content-Disposition': `inline; filename="defense-${thesisId}.webm"`,
        'Cache-Control': 'private, no-store, max-age=0',
      },
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'تسجيل الدخول مطلوب لعرض التسجيل' }, { status: 401 })
    if (String(e?.message || e) === 'STORAGE_FILE_TOO_LARGE') return NextResponse.json({ error: 'حجم التسجيل أكبر من الحد المسموح للعرض المباشر' }, { status: 413 })
    console.error('defense recording GET error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل التسجيل' }, { status: 500 })
  }
}
