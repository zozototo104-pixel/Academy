import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { bookSourceConflictMessage, prepareBookSourceUpdate, StagedBookSource } from '@/lib/book-source-revision'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { deleteStoredFile, storageErrorMessage, storeFileBuffer } from '@/lib/storage'

export const runtime = 'nodejs'
export const maxDuration = 300

const MAX_BOOK_SIZE = 10 * 1024 * 1024 // 10MB
const MAX_CHUNK_BASE64_LENGTH = 1_250_000 // يبقي كل طلب تحت حد Vercel بأمان
// العميل الشرعي (AdminBooks) يجزّئ إلى 384KB؛ عدد أجزاء ملف 10MB
// المشروع 27 كحد أقصى — وبدون سقف لعدد الأجزاء يمكن إغراق قاعدة
// البيانات بصفوف أجزاء لملف لن يُجمَّع أبدًا.
const MAX_BOOK_CHUNKS = Math.ceil(MAX_BOOK_SIZE / (384 * 1024))

function cleanFileName(value: unknown) {
  return String(value || 'book-file').trim().slice(0, 180) || 'book-file'
}

function cleanMime(value: unknown) {
  return String(value || 'application/octet-stream').trim().slice(0, 120) || 'application/octet-stream'
}

export async function POST(req: NextRequest) {
  const staged = new StagedBookSource()
  try {
    const admin = await requireAdmin()
    const body = await req.json().catch(() => null) as any
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'طلب الرفع غير صالح' }, { status: 400 })
    }

    const action = String(body.action || 'chunk')
    const bookId = String(body.bookId || '').trim()
    const uploadId = String(body.uploadId || '').trim()
    if (!bookId || !uploadId) {
      return NextResponse.json({ error: 'معرف الكتاب ومعرف الرفع مطلوبان' }, { status: 400 })
    }

    const book = await db.book.findUnique({ where: { id: bookId }, include: { program: true } })
    if (!book) return NextResponse.json({ error: 'الكتاب غير موجود' }, { status: 404 })

    if (action === 'abort') {
      await db.bookUploadChunk.deleteMany({ where: { bookId, uploadId } })
      return NextResponse.json({ ok: true })
    }

    if (action === 'complete') {
      const chunks = await db.bookUploadChunk.findMany({
        where: { bookId, uploadId },
        orderBy: { index: 'asc' },
      })
      if (!chunks.length) {
        return NextResponse.json({ error: 'لم تصل أجزاء الملف بعد' }, { status: 400 })
      }
      const total = chunks[0].total
      if (chunks.length !== total) {
        return NextResponse.json({ error: `وصل ${chunks.length} من ${total} أجزاء فقط` }, { status: 400 })
      }
      for (let i = 0; i < total; i++) {
        if (chunks[i]?.index !== i) {
          return NextResponse.json({ error: `الجزء رقم ${i + 1} مفقود أو غير مرتب` }, { status: 400 })
        }
      }

      const buffers = chunks.map((c) => Buffer.from(c.chunk, 'base64'))
      const fileBuffer = Buffer.concat(buffers)
      if (fileBuffer.byteLength > MAX_BOOK_SIZE) {
        await db.bookUploadChunk.deleteMany({ where: { bookId, uploadId } }).catch(() => {})
        return NextResponse.json({ error: 'حجم الملف يتجاوز 10 ميجابايت' }, { status: 400 })
      }

      const fileName = cleanFileName(chunks[0].fileName)
      const signature = validateAdmissionFileSignature({ buffer: fileBuffer, fileName, mimeType: chunks[0].mimeType })
      if (!signature.ok) {
        await db.bookUploadChunk.deleteMany({ where: { bookId, uploadId } }).catch(() => {})
        return NextResponse.json({ error: signature.error }, { status: 400 })
      }
      const mimeType = signature.mimeType
      const linkedUnits = await db.unit.count({ where: { sourceBookId: bookId } })
      if (linkedUnits > 0) return NextResponse.json({ error: 'الكتاب مربوط بوحدات' }, { status: 409 })

      let stored
      try {
        stored = await storeFileBuffer({
          buffer: fileBuffer,
          fileName,
          mimeType,
          namespace: `books/${book.program.slug || book.program.id}`,
        })
        staged.track(stored.key, book.storageKey)
      } catch (error) {
        return NextResponse.json({ error: storageErrorMessage(error) }, { status: 500 })
      }

      const updated = await db.$transaction(async (tx) => {
        const sourceUpdate = await prepareBookSourceUpdate(tx, book, admin, { changed: true, replacingFile: true, kind: 'FILE', extractedText: null })
        await tx.bookChunk.deleteMany({ where: { bookId } })
        await tx.bookKnowledgeItem.deleteMany({ where: { bookId, kbVersion: 2 } })
        await tx.bookReadJob.deleteMany({ where: { bookId } })
        return staged.readyToCommit(tx.book.update({
          where: { id: bookId },
          data: {
            fileName,
            mimeType: stored.mimeType || mimeType,
            size: stored.size || fileBuffer.byteLength,
            data: null,
            storageProvider: stored.provider,
            storageKey: stored.key,
            fileUrl: stored.url,
            ...sourceUpdate,
            linkReadStatus: 'FILE_UPLOADED',
            linkReadNote: 'تم حفظ ملف الكتاب عبر رفع مجزأ آمن في التخزين الخارجي. اضغط بناء/تحديث بنك المعرفة ليتم التحليل والاستخراج.',
          },
        }))
      }, { isolationLevel: 'Serializable' })
      staged.didCommit()

      await db.bookUploadChunk.deleteMany({ where: { bookId, uploadId } }).catch(() => {})
      // ملف الكتاب السابق يُحذف من التخزين بعد تثبيت النسخة الجديدة —
      // تنظيف جانبي آمن لا يُفشل الرفع إن تعذر.
      if (book.storageKey && book.storageKey !== stored.key) {
        await deleteStoredFile(book.storageKey).catch(() => false)
      }
      await audit(
        { id: admin.id, name: admin.name },
        'UPLOAD_BOOK_FILE_CHUNKED',
        'Book',
        bookId,
        `رفع ملف كتاب مجزأ: ${fileName} إلى ${book.program.titleAr}`
      ).catch(() => {})

      return NextResponse.json({
        ok: true,
        book: {
          id: updated.id,
          title: updated.title,
          titleEn: updated.titleEn,
          author: updated.author,
          year: updated.year,
          description: updated.description,
          fileName: updated.fileName,
          mimeType: updated.mimeType,
          size: updated.size,
          link: updated.link,
          source: updated.source,
          semester: updated.semester,
          levelPolicy: updated.levelPolicy,
          readingDepth: updated.readingDepth,
          assessmentOrientation: updated.assessmentOrientation,
          linkReadStatus: updated.linkReadStatus,
          linkReadNote: updated.linkReadNote,
          hasFile: !!updated.fileName,
        },
      })
    }

    const index = Number(body.index)
    const total = Number(body.total)
    const size = Number(body.size || 0)
    const chunk = String(body.chunk || '')
    if (!Number.isInteger(index) || !Number.isInteger(total) || index < 0 || total < 1 || index >= total || total > MAX_BOOK_CHUNKS) {
      return NextResponse.json({ error: 'ترقيم أجزاء الملف غير صالح' }, { status: 400 })
    }
    if (!chunk || chunk.length > MAX_CHUNK_BASE64_LENGTH) {
      return NextResponse.json({ error: 'حجم جزء الرفع كبير جداً' }, { status: 400 })
    }
    if (size > MAX_BOOK_SIZE) {
      return NextResponse.json({ error: 'حجم الملف يتجاوز 10 ميجابايت' }, { status: 400 })
    }

    await db.bookUploadChunk.upsert({
      where: { uploadId_index: { uploadId, index } },
      update: {
        bookId,
        total,
        fileName: cleanFileName(body.fileName),
        mimeType: cleanMime(body.mimeType),
        size: Number.isFinite(size) ? size : null,
        chunk,
      },
      create: {
        bookId,
        uploadId,
        index,
        total,
        fileName: cleanFileName(body.fileName),
        mimeType: cleanMime(body.mimeType),
        size: Number.isFinite(size) ? size : null,
        chunk,
      },
    })

    return NextResponse.json({ ok: true, index, total })
  } catch (e: any) {
    await staged.discardIfRolledBack(e)
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    const conflict = bookSourceConflictMessage(e)
    if (conflict) return NextResponse.json({ error: conflict }, { status: 409 })
    console.error('book chunk upload error:', e)
    return NextResponse.json({ error: 'تعذر رفع جزء من ملف الكتاب' }, { status: 500 })
  }
}
