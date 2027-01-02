import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { visibleStudyBooks } from '@/lib/learning-material-policy'
import { historicLocalBookKey } from '@/lib/legacy-local-book'
import { requireUser } from '@/lib/auth'
import { getFileStreamFromStorageOrBase64 } from '@/lib/storage'
import { supervisorProgramIds } from '@/lib/supervisor-scope'
import { canReadEnrollmentStudy } from '@/lib/enrollment-status'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> }

function safeFileName(value: string, fallback = 'aact-book') {
  return String(value || fallback)
    .trim()
    .replace(/[\\/\u0000-\u001f\u007f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .slice(0, 140) || fallback
}

export async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const user = await requireUser()
    const { id } = await Promise.resolve(context.params)
    if (!id) return NextResponse.json({ error: 'معرف الكتاب مطلوب' }, { status: 400 })

    const book = await db.book.findUnique({
      where: { id },
      include: { program: { select: { id: true, titleAr: true, learningPlan: { select: { supervisorId: true } } } } },
    })
    if (!book) return NextResponse.json({ error: 'الكتاب غير موجود' }, { status: 404 })

    // Material review is part of the appointed supervisor's work, even before a
    // cohort has enrollments or lecture series. Read the current assignment each time.
    const planSupervisor = user.role === 'SUPERVISOR' && book.program?.learningPlan?.supervisorId === user.id
    if (user.role !== 'ADMIN' && !planSupervisor) {
      const enrollment = await db.enrollment.findUnique({
        where: { userId_programId: { userId: user.id, programId: book.programId } },
        select: { status: true },
      })
      let allowed = Boolean(enrollment && canReadEnrollmentStudy(enrollment))
      if (allowed && !await db.book.findFirst({
        where: { id, ...visibleStudyBooks(user.id) }, select: { id: true },
      })) {
        if (user.role !== 'SUPERVISOR') return NextResponse.json({ error: 'الكتاب غير متاح' }, { status: 404 })
        allowed = false
      }
      // المشرف البشري: كتب برامج طلابه ضمن نطاقه (تعييناته وسلاسل محاضراته).
      if (!allowed && user.role === 'SUPERVISOR') {
        const programIds = await supervisorProgramIds({ id: user.id, name: user.name || '', role: user.role })
        allowed = programIds.includes(book.programId)
      }
      if (!allowed) {
        if (user.role === 'SUPERVISOR') {
          return NextResponse.json({ error: 'هذا الكتاب ليس ضمن برامج طلابك', code: 'BOOK_OUT_OF_SCOPE' }, { status: 403 })
        }
        return NextResponse.json({ error: 'تسجيلك غير مفعّل — افتح بوابة الدفعات لاستكمال السداد أو اعتماد الإعفاء', code: 'ENROLLMENT_NOT_ACTIVE' }, { status: 403 })
      }
    }

    // Older local uploads sometimes saved only the public path, not its key.
    // Stream those bytes under current authorization; never redirect back to
    // that path (which is itself routed through this handler).
    const historicLink = historicLocalBookKey(book.link)
    const historicFile = historicLocalBookKey(book.fileUrl)
    const historicKey = !book.storageKey ? historicFile || (book.fileUrl ? null : historicLink) : null
    const hasStoredFile = Boolean(book.fileName || book.storageKey || book.fileUrl || book.data || historicKey)
    const isHttpsLink = (value?: string | null) => {
      if (!value) return false
      try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password } catch { return false }
    }
    if (!hasStoredFile && book.link) {
      if (!isHttpsLink(book.link)) return NextResponse.json({ error: 'رابط الكتاب غير آمن' }, { status: 400 })
      return NextResponse.redirect(book.link, { status: 302 })
    }

    let streamed = await getFileStreamFromStorageOrBase64({
      provider: historicKey ? 'local' : book.storageProvider,
      key: book.storageKey || historicKey,
      url: book.fileUrl,
      data: book.data,
      mimeType: book.mimeType,
    })

    if (!streamed && historicKey && book.data) {
      streamed = await getFileStreamFromStorageOrBase64({ data: book.data, mimeType: book.mimeType })
    }
    if (!streamed) {
      if (book.link && !historicLink) {
        if (!isHttpsLink(book.link)) return NextResponse.json({ error: 'رابط الكتاب غير آمن' }, { status: 400 })
        return NextResponse.redirect(book.link, { status: 302 })
      }
      return NextResponse.json({ error: 'لا يوجد ملف أو رابط متاح لهذا الكتاب' }, { status: 404 })
    }

    const filename = safeFileName(book.fileName || `${book.title || 'aact-book'}.pdf`)
    const mimeType = String(streamed.mimeType || book.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase()
    const safeInline = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']).has(mimeType)
    const headers: Record<string, string> = {
      'Content-Type': mimeType,
      'Content-Disposition': `${safeInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'; frame-ancestors 'self'",
      'Cache-Control': 'private, no-store, max-age=0',
    }
    // Content-Length only when known without buffering; otherwise the
    // response stays chunked so the first bytes flow immediately.
    if (streamed.size !== null) headers['Content-Length'] = String(streamed.size)

    return new NextResponse(streamed.stream, { status: 200, headers })
  } catch (e) {
    console.error('book download error:', e)
    if (e instanceof Error && e.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'تسجيل الدخول مطلوب لفتح الكتاب' }, { status: 401 })
    }
    return NextResponse.json({ error: 'تعذر فتح الكتاب' }, { status: 500 })
  }
}
