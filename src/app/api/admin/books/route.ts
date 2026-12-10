import { lookup } from 'node:dns/promises'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { bookSourceConflictMessage, prepareBookSourceUpdate, StagedBookSource } from '@/lib/book-source-revision'
import { legacyBookProgram } from '@/lib/learning-material-policy'
import { requireAdmin } from '@/lib/auth'
import { enforceApiRateLimit } from '@/lib/rate-limit'
import { audit, notify, notifyProgramNeedsQualityApproval } from '@/lib/notify'
import { extractDocumentText } from '@/lib/document-extract'
import { validateAdmissionFileSignature } from '@/lib/file-signature'
import { isPrivateIp, storageErrorMessage, storeFileBuffer } from '@/lib/storage'

export const runtime = 'nodejs'
export const maxDuration = 300

const MAX_BOOK_SIZE = 10 * 1024 * 1024 // 10MB
const MAX_BOOK_TEXT_CHARS = 180000

function academicBookPolicy(category: string, programTitle: string) {
  if (category === 'DOCTORATE') {
    return {
      levelPolicy: `دكتوراه مهنية في ${programTitle}: يعتمد الكتاب فقط إذا كان بحثياً/نقدياً متقدماً ويدعم المنهجية والتحليل العميق وبحث التخرج.`,
      readingDepth: 'قراءة نقدية معمقة: نقد أطر ونماذج، مقارنة منهجيات، تحليل فجوات، وربط بالبحث المهني التطبيقي.',
      assessmentOrientation: 'أسئلة تقييم ونقد ومنهجية وحالات مركبة ومقالات تحليلية مرتبطة بنتائج بحثية.',
    }
  }
  if (category === 'MASTERS') {
    return {
      levelPolicy: `ماجستير مهني في ${programTitle}: يعتمد الكتاب إذا جمع بين النظرية الحديثة والتطبيق المهني والحالات العملية.`,
      readingDepth: 'قراءة تحليلية تطبيقية: فهم النماذج، تطبيقها على حالات، المقارنة بين الأدوات، وبناء حلول مهنية مبررة.',
      assessmentOrientation: 'أسئلة تطبيق وتحليل وحالات عملية وإجابات قصيرة ومقالات محدودة مدعومة بالدليل.',
    }
  }
  if (category === 'DIPLOMA') {
    return {
      levelPolicy: `دبلوم مهني في ${programTitle}: يعتمد الكتاب إذا كان تأسيسياً عملياً واضحاً ويقدم أدوات وأمثلة مباشرة.`,
      readingDepth: 'قراءة تأسيسية تشغيلية: تعريف المفاهيم، خطوات العمل، أمثلة مباشرة، وأخطاء شائعة في التطبيق.',
      assessmentOrientation: 'أسئلة فهم وتطبيق مباشر واختيار من متعدد وصح/خطأ وسيناريوهات قصيرة.',
    }
  }
  if (category === 'ACCREDITATION' || category === 'INTL_CERT') {
    return {
      levelPolicy: `اعتماد/شهادة مهنية في ${programTitle}: يعتمد الكتاب إذا ارتبط بالمعايير والكفايات والتحقق من الجاهزية المهنية.`,
      readingDepth: 'قراءة معيارية: متطلبات، كفايات، قوائم تحقق، وأدلة امتثال أو اعتماد.',
      assessmentOrientation: 'أسئلة تحقق من الكفاية وسيناريوهات معيارية وحالات امتثال وتقييم جاهزية.',
    }
  }
  return {
    levelPolicy: `مرجع مهني متخصص في ${programTitle} يجب أن يخدم الدرجة والتخصص لا أن يكون عاماً.`,
    readingDepth: 'قراءة مهنية منظمة تربط المفاهيم بالتطبيق والحالات.',
    assessmentOrientation: 'تقييم متوازن بين الفهم والتطبيق والتحليل.',
  }
}

function isCatalogOrSearchLink(url: string): boolean {
  try {
    const u = new URL(url)
    const host = u.hostname.toLowerCase()
    const path = u.pathname.toLowerCase()
    const query = u.search.toLowerCase()
    if (host === 'books.google.com' || host.startsWith('books.google.')) return true
    if ((host === 'google.com' || host.endsWith('.google.com')) && (path.includes('/books') || path.includes('/search') || query.includes('q=') || query.includes('tbm=bks'))) return true
    if (host.includes('bing.com') || host.includes('duckduckgo.com')) return true
    if (host.includes('openlibrary.org') && (path.includes('/search') || query.includes('q='))) return true
    if (host.includes('worldcat.org') || host.includes('goodreads.com')) return true
    return false
  } catch {
    return false
  }
}

/** استخراج نص من ملف PDF — احتياطي قديم؛ المسار الأساسي يستخدم extractDocumentText لكل الصيغ */
async function extractPdfText(buffer: Buffer): Promise<string> {
  try {
    const { PDFParse } = await import('pdf-parse')
    const parser = new PDFParse({ data: new Uint8Array(buffer) })
    try {
      const result = await parser.getText()
      const text = (result?.text || '').replace(/\s+/g, ' ').trim()
      return text.slice(0, 40000)
    } finally {
      await parser.destroy().catch(() => {})
    }
  } catch (e) {
    console.error('pdf parse error:', e)
    return ''
  }
}

async function validateBookLinkUrl(raw: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, error: 'رابط الكتاب غير صالح — يجب أن يكون رابط HTTPS مباشراً' }
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'رابط الكتاب يجب أن يبدأ بـ https://' }
  }

  const host = parsed.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return { ok: false, error: 'رابط الكتاب لا يمكن أن يشير إلى localhost أو شبكة داخلية' }
  }

  try {
    const records = await lookup(parsed.hostname, { all: true, verbatim: true })
    if (!records.length) return { ok: false, error: 'تعذر التحقق من عنوان رابط الكتاب' }
    if (records.some((record) => isPrivateIp(record.address))) {
      return { ok: false, error: 'رابط الكتاب لا يمكن أن يشير إلى localhost أو شبكة داخلية' }
    }
  } catch {
    return { ok: false, error: 'تعذر التحقق من عنوان رابط الكتاب' }
  }

  return { ok: true, url: parsed.toString() }
}

async function readResponseBufferWithLimit(res: Response, maxBytes: number) {
  const contentLength = Number(res.headers.get('content-length') || '0')
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('REMOTE_BOOK_TOO_LARGE')
  }

  if (!res.body) {
    const arr = await res.arrayBuffer()
    if (arr.byteLength > maxBytes) throw new Error('REMOTE_BOOK_TOO_LARGE')
    return Buffer.from(arr)
  }

  const reader = res.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) throw new Error('REMOTE_BOOK_TOO_LARGE')
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks, total)
}

/** جلب محتوى رابط الكتاب من الإنترنت واستخراج نصه ليقرأه خبير الذكاء الاصطناعي (PDF أو صفحة HTML) */
async function fetchLinkContent(url: string): Promise<{ ok: boolean; mime: string; buffer?: Buffer; htmlText?: string; note?: string }> {
  try {
    const validation = await validateBookLinkUrl(url)
    if (!validation.ok) return { ok: false, mime: '', note: validation.error }

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15000)
    const res = await fetch(validation.url, {
      signal: ctrl.signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (AACT-Academy-Platform; book-indexing)' },
    })
    clearTimeout(timer)
    if (res.status >= 300 && res.status < 400) return { ok: false, mime: '', note: 'رابط الكتاب يعيد توجيهاً، والتحويلات غير مسموحة لأمان الخادم' }
    if (!res.ok) return { ok: false, mime: '', note: `الرابط أعاد حالة ${res.status}` }
    const mime = res.headers.get('content-type') || ''
    const payload = await readResponseBufferWithLimit(res, MAX_BOOK_SIZE)
    if (mime.includes('pdf')) {
      return { ok: true, mime, buffer: payload }
    }
    if (mime.includes('text/') || mime.includes('html')) {
      const html = payload.toString('utf8')
      // استخراج نص الصفحة: إزالة السكربتات والأنماط والوسوم
      const text = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim()
      return { ok: true, mime, htmlText: text.slice(0, MAX_BOOK_TEXT_CHARS) }
    }
    return { ok: false, mime, note: 'نوع المحتوى غير مدعوم للاستخراج الآلي (الرابط يبقى متاحاً للطلاب للقراءة)' }
  } catch (e: any) {
    if (String(e?.message || e) === 'REMOTE_BOOK_TOO_LARGE') {
      return { ok: false, mime: '', note: 'حجم الملف على الرابط يتجاوز 10 ميجابايت' }
    }
    return { ok: false, mime: '', note: `تعذر الوصول للرابط: ${String(e?.message || e).slice(0, 100)}` }
  }
}

// GET /api/admin/books?programId=xxx — قائمة الكتب المقررة
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const programId = req.nextUrl.searchParams.get('programId')
    if (!programId) return NextResponse.json({ error: 'معرف البرنامج مطلوب' }, { status: 400 })

    const books = await db.book.findMany({
      where: { programId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, title: true, titleEn: true, author: true, year: true, description: true,
        fileName: true, mimeType: true, size: true, source: true, semester: true, link: true,
        levelPolicy: true, readingDepth: true, assessmentOrientation: true, linkReadStatus: true, linkReadNote: true,
        createdAt: true,
      },
    })
    return NextResponse.json({ books: books.map((b) => ({ ...b, hasFile: !!b.fileName })) })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin books GET error:', e)
    return NextResponse.json({ error: 'خطأ في تحميل الكتب' }, { status: 500 })
  }
}

// POST /api/admin/books — إضافة كتاب (اسم أو ملف مرفوع)
export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const limited = enforceApiRateLimit(req, 'admin-books-upload', 8, 60 * 1000, admin.id)
    if (limited) return limited
    const form = await req.formData()
    const programId = String(form.get('programId') || '')
    const title = String(form.get('title') || '').trim()
    if (!programId || !title) {
      return NextResponse.json({ error: 'اسم الكتاب والبرنامج مطلوبان' }, { status: 400 })
    }

    const program = await db.program.findUnique({ where: { id: programId } })
    if (!program) return NextResponse.json({ error: 'البرنامج غير موجود' }, { status: 404 })

    const file = form.get('file') as File | null
    const linkRaw = String(form.get('link') || '').trim()
    let link: string | null = null
    let fileName: string | null = null
    let mimeType: string | null = null
    let size: number | null = null
    let data: string | null = null
    let storageProvider: string | null = null
    let storageKey: string | null = null
    let fileUrl: string | null = null
    let textContent: string | null = null
    let linkNote: string | null = null
    let linkReadStatus = 'NOT_ATTEMPTED'
    const defaultPolicy = academicBookPolicy(program.category, program.titleAr)
    const levelPolicy = String(form.get('levelPolicy') || '').trim().slice(0, 1000) || defaultPolicy.levelPolicy
    const readingDepth = String(form.get('readingDepth') || '').trim().slice(0, 1000) || defaultPolicy.readingDepth
    const assessmentOrientation = String(form.get('assessmentOrientation') || '').trim().slice(0, 1000) || defaultPolicy.assessmentOrientation
    const source = String(form.get('source') || '').trim() === 'AI' ? 'AI' : 'ADMIN'

    // رابط الكتاب على الإنترنت (بديل أو مكمّل للملف المرفوع) — يُجلب نصه آلياً ليقرأه خبير الذكاء الاصطناعي
    if (linkRaw) {
      const validation = await validateBookLinkUrl(linkRaw)
      if (!validation.ok) return NextResponse.json({ error: validation.error }, { status: 400 })
      link = validation.url.slice(0, 600)
      if (!file || file.size === 0) {
        if (isCatalogOrSearchLink(link!)) {
          linkReadStatus = 'SEARCH_LINK_ONLY'
          linkNote = 'الرابط صفحة بحث/فهرس أو معاينة عامة؛ تم حفظه للطلاب والإدارة، لكنه لا يُعد نص كتاب مقروءاً ولا تُبنى عليه أسئلة إلا بعد رفع ملف أو رابط مباشر قابل للقراءة.'
        } else {
          const fetched = await fetchLinkContent(link!)
          if (fetched.ok && fetched.buffer) {
            mimeType = fetched.mime || 'application/octet-stream'
            fileName = fetched.buffer ? (link!.split('/').pop() || 'book-file').slice(0, 180) : null
            size = fetched.buffer.length
            const extracted = await extractDocumentText(fetched.buffer, mimeType, fileName, MAX_BOOK_TEXT_CHARS)
            textContent = extracted.text || null
            linkReadStatus = extracted.readable && (textContent || '').length >= 900 ? 'TEXT_EXTRACTED' : 'FAILED'
            linkNote = extracted.readable
              ? `تم استخراج نص مباشر من رابط الكتاب: ${extracted.note}`
              : `الرابط محفوظ، لكن لم نستخرج نصاً كافياً: ${extracted.note}`
          } else if (fetched.ok && fetched.htmlText) {
            textContent = fetched.htmlText
            linkReadStatus = fetched.htmlText.length >= 1200 ? 'TEXT_EXTRACTED' : 'FAILED'
            linkNote = fetched.htmlText.length >= 1200
              ? 'تم استخراج نص صفحة قابلة للقراءة من الرابط وسيستخدمها بنك المعرفة بحذر.'
              : 'تم الوصول للرابط لكن النص المستخرج قصير ولا يكفي لاعتماده ككتاب مقروء.'
          } else {
            linkReadStatus = fetched.mime ? 'UNSUPPORTED' : 'FAILED'
            linkNote = fetched.note || 'تعذر استخراج نص آلي من الرابط — الرابط محفوظ للطلاب فقط'
          }
        }
      }
    }

    if (file && file.size > 0) {
      if (file.size > MAX_BOOK_SIZE) {
        return NextResponse.json({ error: 'حجم الملف يتجاوز 10 ميجابايت' }, { status: 400 })
      }
      const buf = Buffer.from(await file.arrayBuffer())
      fileName = file.name
      const signature = validateAdmissionFileSignature({ buffer: buf, fileName, mimeType: file.type })
      if (!signature.ok) return NextResponse.json({ error: signature.error }, { status: 400 })
      mimeType = signature.mimeType
      const stored = await storeFileBuffer({
        buffer: buf,
        fileName,
        mimeType,
        namespace: `books/${program.slug || program.id}`,
      })
      size = stored.size || file.size
      storageProvider = stored.provider
      storageKey = stored.key
      fileUrl = stored.url
      data = null
      // الرفع يجب أن يكون سريعاً: نحفظ الملف خارج قاعدة البيانات، ثم تُقرأ صفحاته عند ضغط زر بناء/تحديث بنك المعرفة.
      // هذا يمنع تعليق طلب الرفع أو فشله على Vercel بسبب تحليل PDF داخل نفس الطلب.
      linkReadStatus = 'FILE_UPLOADED'
      linkNote = 'تم حفظ الملف في التخزين الخارجي بنجاح. اضغط بناء/تحديث بنك المعرفة ليقرأ النظام محتواه ويستخرج العناصر الدراسية.'
    }

    const semRaw = String(form.get('semester') || '')
    const semester = semRaw === '1' ? 1 : semRaw === '2' ? 2 : null

    const bookAuthor = String(form.get('author') || '').trim().slice(0, 200) || null
    const book = await db.book.create({
      data: {
        programId,
        title: title.slice(0, 300),
        titleEn: String(form.get('titleEn') || '').trim().slice(0, 300) || null,
        author: bookAuthor,
        year: String(form.get('year') || '').trim().slice(0, 20) || null,
        description: String(form.get('description') || '').trim().slice(0, 1000) || null,
        fileName, mimeType, size, data, storageProvider, storageKey, fileUrl, textContent,
        link,
        semester,
        levelPolicy,
        readingDepth,
        assessmentOrientation,
        linkReadStatus,
        linkReadNote: linkNote,
        source,
      },
    })

    await audit({ id: admin.id, name: admin.name }, 'ADD_BOOK', 'Book', book.id, `إضافة كتاب مقرر: ${title} إلى ${program.titleAr}`)
    await notifyProgramNeedsQualityApproval(programId, 'إضافة كتاب مقرر')

    // مهم: لا نبني بنك المعرفة داخل طلب الرفع نفسه؛ لأن التحليل بالذكاء الاصطناعي قد يستغرق وقتاً
    // ويتسبب بتأخير أو 403/timeout على Vercel. الرفع يحفظ الكتاب فوراً، ثم تستخدم الإدارة زر بناء/تحديث بنك المعرفة.
    const knowledgeItemsInserted = 0

    // إدراج الكتاب للطلاب المسجلين في البرنامج: إشعار الجميع بقراءته استعداداً للاختبار الشامل
    const enrolled = await db.enrollment.findMany({
      where: { programId, status: 'ACTIVE', program: legacyBookProgram },
      select: { userId: true },
    })
    for (const e of enrolled) {
      await notify(
        e.userId,
        'GENERAL',
        'كتاب مقرر جديد لبرنامجك — اقرأه استعداداً للاختبار',
        `أدرجت الإدارة كتاباً مقرراً جديداً في «${program.titleAr}»: «${title}»${bookAuthor ? ' للمؤلف ' + bookAuthor : ''}. اقرأه من تبويب «الكتب المقررة» في بوابة الطالب — يبني خبير الذكاء الاصطناعي امتحان الفصل عليه.`,
        'dashboard'
      )
    }

    return NextResponse.json({
      ok: true,
      book: {
        id: book.id,
        title: book.title,
        author: book.author,
        fileName: book.fileName,
        link: book.link,
        source: book.source,
        semester: book.semester,
        levelPolicy: book.levelPolicy,
        readingDepth: book.readingDepth,
        assessmentOrientation: book.assessmentOrientation,
        linkReadStatus: book.linkReadStatus,
        linkReadNote: book.linkReadNote,
      },
      textExtracted: !!textContent,
      linkReadStatus,
      linkNote,
      knowledgeItemsInserted,
      notifiedStudents: enrolled.length,
    })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    const raw = String(e?.message || e || '')
    if (raw.includes('FILE_STORAGE') || raw.includes('S3_UPLOAD') || raw.includes('EMPTY_FILE')) {
      return NextResponse.json({ error: storageErrorMessage(e) }, { status: 500 })
    }
    console.error('admin books POST error:', e)
    return NextResponse.json({ error: 'تعذر إضافة الكتاب' }, { status: 500 })
  }
}

// PATCH /api/admin/books — تحديث مصدر قراءة كتاب موجود: رفع ملف أو إضافة رابط رسمي مباشر
export async function PATCH(req: NextRequest) {
  const staged = new StagedBookSource()
  try {
    const admin = await requireAdmin()
    const limited = enforceApiRateLimit(req, 'admin-books-source-update', 10, 60 * 1000, admin.id)
    if (limited) return limited
    const form = await req.formData()
    const bookId = String(form.get('bookId') || '').trim()
    if (!bookId) return NextResponse.json({ error: 'معرف الكتاب مطلوب' }, { status: 400 })

    const book = await db.book.findUnique({ where: { id: bookId }, include: { program: true } })
    if (!book) return NextResponse.json({ error: 'الكتاب غير موجود' }, { status: 404 })

    const file = form.get('file') as File | null
    const linkRaw = String(form.get('link') || '').trim()
    if ((!file || file.size === 0) && !linkRaw) {
      return NextResponse.json({ error: 'ارفع ملف الكتاب أو أدخل رابط قراءة رسمي مباشر' }, { status: 400 })
    }

    let link = book.link
    let fileName = book.fileName
    let mimeType = book.mimeType
    let size = book.size
    let data = book.data
    let storageProvider = book.storageProvider
    let storageKey = book.storageKey
    let fileUrl = book.fileUrl
    let textContent: string | null = null
    let linkNote: string | null = null
    let linkReadStatus = book.linkReadStatus || 'NOT_ATTEMPTED'

    if (linkRaw) {
      const validation = await validateBookLinkUrl(linkRaw)
      if (!validation.ok) return NextResponse.json({ error: validation.error }, { status: 400 })
      link = validation.url.slice(0, 600)
    }

    if (file && file.size > 0) {
      if (file.size > MAX_BOOK_SIZE) {
        return NextResponse.json({ error: 'حجم الملف يتجاوز 10 ميجابايت' }, { status: 400 })
      }
      const buf = Buffer.from(await file.arrayBuffer())
      fileName = file.name
      const signature = validateAdmissionFileSignature({ buffer: buf, fileName, mimeType: file.type })
      if (!signature.ok) return NextResponse.json({ error: signature.error }, { status: 400 })
      mimeType = signature.mimeType
      const stored = await storeFileBuffer({
        buffer: buf,
        fileName,
        mimeType,
        namespace: `books/${book.program.slug || book.program.id}`,
      })
      staged.track(stored.key, book.storageKey)
      size = stored.size || file.size
      storageProvider = stored.provider
      storageKey = stored.key
      fileUrl = stored.url
      data = null
      // تحديث مصدر الكتاب يحفظ الملف خارج قاعدة البيانات فقط؛ استخراج النص وبناء المعرفة يتمان بطلب منفصل.
      linkReadStatus = 'FILE_UPLOADED'
      linkNote = 'تم حفظ ملف الكتاب في التخزين الخارجي. اضغط بناء/تحديث بنك المعرفة ليتم التحليل والاستخراج دون تعطيل الرفع.'
    } else if (linkRaw) {
      if (isCatalogOrSearchLink(link!)) {
        linkReadStatus = 'SEARCH_LINK_ONLY'
        linkNote = 'هذا رابط معاينة/فهرس مثل Google Books؛ حُفظ للتحقق فقط ولن يدخل بنك المعرفة أو الامتحانات حتى ترفع ملفاً أو تضيف رابط PDF/TXT/HTML مفتوح.'
      } else {
        const fetched = await fetchLinkContent(link!)
        if (fetched.ok && fetched.buffer) {
          mimeType = fetched.mime || 'application/octet-stream'
          fileName = (link!.split('/').pop() || 'book-file').slice(0, 180)
          const stored = await storeFileBuffer({
            buffer: fetched.buffer,
            fileName,
            mimeType,
            namespace: `books/${book.program.slug || book.program.id}`,
          })
          staged.track(stored.key, book.storageKey)
          size = stored.size || fetched.buffer.length
          storageProvider = stored.provider
          storageKey = stored.key
          fileUrl = stored.url
          data = null
          const extracted = await extractDocumentText(fetched.buffer, mimeType, fileName, MAX_BOOK_TEXT_CHARS)
          textContent = extracted.text || null
          linkReadStatus = extracted.readable && (textContent || '').length >= 900 ? 'TEXT_EXTRACTED' : 'FAILED'
          linkNote = extracted.readable
            ? `تم استخراج نص مباشر من رابط القراءة الرسمي: ${extracted.note}`
            : `الرابط محفوظ، لكن لم نستخرج نصاً كافياً: ${extracted.note}`
        } else if (fetched.ok && fetched.htmlText) {
          textContent = fetched.htmlText
          linkReadStatus = fetched.htmlText.length >= 1200 ? 'TEXT_EXTRACTED' : 'FAILED'
          linkNote = fetched.htmlText.length >= 1200
            ? 'تم استخراج نص صفحة قراءة مفتوحة من الرابط وسيستخدمها بنك المعرفة.'
            : 'تم الوصول للرابط لكن النص المستخرج قصير ولا يكفي لاعتماده ككتاب مقروء.'
        } else {
          linkReadStatus = fetched.mime ? 'UNSUPPORTED' : 'FAILED'
          linkNote = fetched.note || 'تعذر استخراج نص آلي من رابط القراءة — الرابط محفوظ كمرجع فقط'
        }
      }
    }

    const replacingStoredFile = (file != null && file.size > 0) || storageKey !== book.storageKey || fileUrl !== book.fileUrl
    const extractedText = textContent && textContent.length >= 160 ? textContent.slice(0, MAX_BOOK_TEXT_CHARS) : null
    const sourceChanged = replacingStoredFile || link !== book.link || (extractedText !== null && extractedText !== book.textContent)
    const updated = await db.$transaction(async (tx) => {
      const sourceUpdate = await prepareBookSourceUpdate(tx, book, admin, {
        changed: sourceChanged, replacingFile: replacingStoredFile, kind: replacingStoredFile ? 'FILE' : 'LINK',
        extractedText: linkReadStatus === 'TEXT_EXTRACTED' ? extractedText : null,
      })
      if (replacingStoredFile) {
        await tx.bookChunk.deleteMany({ where: { bookId } })
        await tx.bookKnowledgeItem.deleteMany({ where: { bookId, kbVersion: 2 } })
        await tx.bookReadJob.deleteMany({ where: { bookId } })
      }
      return staged.readyToCommit(tx.book.update({
        where: { id: bookId },
        data: {
          link,
          fileName,
          mimeType,
          size,
          data,
          storageProvider,
          storageKey,
          fileUrl,
          ...(extractedText !== null ? { textContent: extractedText } : {}),
          ...sourceUpdate,
          linkReadStatus,
          linkReadNote: linkNote,
        },
      }))
    }, { isolationLevel: 'Serializable' })
    staged.didCommit()

    // لا نبني بنك المعرفة أثناء تحديث المصدر أيضاً؛ هذا الطلب مخصص لحفظ الملف/الرابط فقط.
    // البناء يتم من زر بنك المعرفة حتى لا يعلق رفع الملفات أو يفشل بسبب مدة المعالجة.
    const knowledgeItemsInserted = 0

    await audit(
      { id: admin.id, name: admin.name },
      'UPDATE_BOOK_SOURCE',
      'Book',
      bookId,
      `تحديث مصدر قراءة كتاب مقرر: ${book.title} — ${linkReadStatus}`
    )
    await notifyProgramNeedsQualityApproval(book.programId, 'تحديث مصدر كتاب مقرر')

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
      textExtracted: !!textContent && textContent.length >= 900,
      linkReadStatus,
      linkNote,
      knowledgeItemsInserted,
    })
  } catch (e: any) {
    await staged.discardIfRolledBack(e)
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    const conflict = bookSourceConflictMessage(e)
    if (conflict) return NextResponse.json({ error: conflict }, { status: 409 })
    const raw = String(e?.message || e || '')
    if (raw.includes('FILE_STORAGE') || raw.includes('S3_UPLOAD') || raw.includes('EMPTY_FILE')) {
      return NextResponse.json({ error: storageErrorMessage(e) }, { status: 500 })
    }
    console.error('admin books PATCH error:', e)
    return NextResponse.json({ error: 'تعذر تحديث مصدر قراءة الكتاب' }, { status: 500 })
  }
}

// DELETE /api/admin/books?bookId=xxx — حذف كتاب
export async function DELETE(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const bookId = req.nextUrl.searchParams.get('bookId')
    if (!bookId) return NextResponse.json({ error: 'معرف الكتاب مطلوب' }, { status: 400 })
    const book = await db.book.delete({ where: { id: bookId } })
    await audit({ id: admin.id, name: admin.name }, 'DELETE_BOOK', 'Book', bookId, `حذف كتاب مقرر: ${book.title}`)
    await notifyProgramNeedsQualityApproval(book.programId, 'حذف كتاب مقرر')
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 401 })
    console.error('admin books DELETE error:', e)
    return NextResponse.json({ error: 'تعذر حذف الكتاب' }, { status: 500 })
  }
}
