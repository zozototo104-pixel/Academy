import { readWork, workScope } from '@/lib/private-study-work'
import { bookKey, edition, readerKey, sourceSelect } from '@/lib/book-edition'
import { savePdfPosition } from '@/lib/pdf-bookmark'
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

export async function GET(req: NextRequest, context: RouteContext) {
  return bookRequest(req, context, false)
}
export async function PUT(req: NextRequest, context: RouteContext) {
  if (req.headers.get('sec-fetch-site') !== 'same-origin') return new NextResponse(null, { status: 403 })
  return bookRequest(req, context, true)
}

async function bookRequest(req: NextRequest, context: RouteContext, write: boolean) {
  try {
    const user = await requireUser()
    const { id } = await Promise.resolve(context.params)
    if (!id) return NextResponse.json({ error: 'معرف الكتاب مطلوب' }, { status: 400 })

    const book = await db.book.findUnique({
      where: { id },
      include: { program: { select: { id: true, titleAr: true, learningPlan: { select: { supervisorId: true } } } } },
    })
    if (!book) return NextResponse.json({ error: 'الكتاب غير موجود' }, { status: 404 })

    const denied = async (currentBook: {programId:string; program?:{learningPlan?:{supervisorId:string|null}|null}|null}) => {
      // Material review is part of the appointed supervisor's work, even before a
      // cohort has enrollments or lecture series. Read the current assignment each time.
      const planSupervisor = user.role === 'SUPERVISOR' && currentBook.program?.learningPlan?.supervisorId === user.id
      if (user.role !== 'ADMIN' && !planSupervisor) {
        const enrollment = await db.enrollment.findUnique({
          where: { userId_programId: { userId: user.id, programId: currentBook.programId } },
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
          allowed = programIds.includes(currentBook.programId)
        }
        if (!allowed) {
          if (user.role === 'SUPERVISOR') {
            return NextResponse.json({ error: 'هذا الكتاب ليس ضمن برامج طلابك', code: 'BOOK_OUT_OF_SCOPE' }, { status: 403 })
          }
          return NextResponse.json({ error: 'تسجيلك غير مفعّل — افتح بوابة الدفعات لاستكمال السداد أو اعتماد الإعفاء', code: 'ENROLLMENT_NOT_ACTIVE' }, { status: 403 })
        }
      }

      return null
    }
    const initialDenial = await denied(book)
    if (initialDenial) return initialDenial
    const changed = () => NextResponse.json({ error: "تغيرت صلاحية الكتاب أو نسخته. أعد المحاولة.", code: "BOOK_ACCESS_CHANGED" }, { status: 503, headers: { "Cache-Control": "private, no-store" } })
    const originalEdition = edition(book)
    const stillPermitted = async () => {
      const freshUser = await requireUser().catch(() => null)
      if (!freshUser || freshUser.id !== user.id || freshUser.role !== user.role) return false
      const current = await db.book.findUnique({ where: { id }, select: { ...sourceSelect, programId:true, program: { select: { learningPlan: { select: { supervisorId: true } } } } } })
      return Boolean(current && current.programId === book.programId && edition(current) === originalEdition && !await denied(current))
    }

    // Older local uploads sometimes saved only the public path, not its key.
    // Stream those bytes under current authorization; never redirect back to
    // that path (which is itself routed through this handler).
    const historicLink = historicLocalBookKey(book.link)
    const historicFile = historicLocalBookKey(book.fileUrl)
    const historicKey = !book.storageKey ? historicFile || (book.fileUrl ? null : historicLink) : null
    const hasStoredFile = Boolean(book.fileName || book.storageKey || book.fileUrl || book.data || historicKey)
    const openFile=async()=> {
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
      return streamed
    }
    // The desk and dashboard share the protected file and the library's
    // account/edition bookmark. A library flag never grants course access.
    const reader = req.nextUrl?.searchParams.get('reader')
    if (write || reader) {
      if (!hasStoredFile) return new NextResponse(null, { status: 404 })
      const fingerprint = edition(book)
      const flag = (await db.setting.findUnique({where:{key:bookKey(id)}}))?.value
      const version = flag?.split(':').pop() === fingerprint ? flag : fingerprint
      const scope = workScope(user.id, 'library', 'book:'+id, readerKey(user.id,id,version))
      if (write) {
        const body=await req.json().catch(()=>null)
        if (!await stillPermitted()) return changed()
        return await savePdfPosition(user.id,scope,body,fingerprint,async()=>{
          const file=await openFile()
          if (!await stillPermitted().catch(()=>false)) { await file?.stream.cancel(); return null }
          return file
        })
      }
      if (reader === 'position') {
        const mark=await readWork(user.id,scope)
        return await stillPermitted() ? NextResponse.json(mark, {headers:{'Cache-Control':'private, no-store'}}) : changed()
      }
      if (reader !== scope) return new NextResponse(null, {status:409})
    }
    if (!hasStoredFile && book.link) {
      return await stillPermitted() ? NextResponse.redirect(book.link, { status: 302 }) : changed()
    }

    const streamed=await openFile()
    if (!await stillPermitted().catch(()=>false)) { await streamed?.stream.cancel(); return changed() }
    if (!streamed) {
      if (book.link && !historicLink) return NextResponse.redirect(book.link, { status: 302 })
      return NextResponse.json({ error: 'لا يوجد ملف أو رابط متاح لهذا الكتاب' }, { status: 404 })
    }

    const filename = safeFileName(book.fileName || `${book.title || 'aact-book'}.pdf`)
    const headers: Record<string, string> = {
      'Content-Type': streamed.mimeType || book.mimeType || 'application/octet-stream',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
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
