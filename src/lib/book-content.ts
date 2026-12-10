import { extractDocumentText, normalizeExtractedText } from '@/lib/document-extract'
import { ensureGeminiKey, geminiVisionJson } from '@/lib/gemini'
import { normalizeAcademic, cleanAcademicOutput, looksLikeBrokenGeneratedArabic } from '@/lib/academic-output-quality'
import { getFileBufferFromStorageOrBase64 } from '@/lib/storage'
import { appendTextProvenanceNote } from '@/lib/text-provenance'

// ===== قراءة محتوى الكتب للامتحانات =====
// لا نعتمد على textContent فقط. إذا كان النص غير مستخرج، نحاول قراءة الملف المخزن، ثم الرابط،
// ثم Gemini Document/Vision للـ PDF أو الصور. لا نولّد امتحاناً من رابط/وصف فقط لأن ذلك ينتج أسئلة ركيكة لا تمثل الكتاب.

const MAX_FETCH_BYTES = 12 * 1024 * 1024
// نحتاج للامتحانات الجامعية محتوى واسعاً من الكتاب، لا أول صفحات فقط.
// لا يُرسل كل هذا للنموذج دفعة واحدة؛ books-ai.ts يبني منه ملخصاً موزعاً ومقاطع مختارة.
const MAX_BOOK_CONTEXT_CHARS = 180000
const MIN_STRONG_TEXT = 700
const MIN_RICH_STORED_TEXT = 3500
const MIN_USABLE_TEXT = 160

export interface RawBookForHydration {
  id?: string
  title: string
  titleEn?: string | null
  author?: string | null
  year?: string | null
  description?: string | null
  fileName?: string | null
  mimeType?: string | null
  size?: number | null
  data?: string | null
  storageProvider?: string | null
  storageKey?: string | null
  fileUrl?: string | null
  link?: string | null
  textContent?: string | null
  progressiveSourceKind?: string | null
  linkReadStatus?: string | null
  linkReadNote?: string | null
  levelPolicy?: string | null
  readingDepth?: string | null
  assessmentOrientation?: string | null
}

export interface HydratedExamBook {
  id?: string
  title: string
  titleEn?: string | null
  author?: string | null
  year?: string | null
  description?: string | null
  link?: string | null
  textContent: string
  sourceNote: string
  contentQuality: 'STORED_TEXT' | 'UPLOADED_FILE' | 'LINK_TEXT' | 'GEMINI_DOCUMENT' | 'METADATA_ONLY' | 'NO_CONTENT'
  shouldPersistText: boolean
}

function extOf(fileName?: string | null): string {
  const m = String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/)
  return m?.[1] || ''
}

function repairExtractedAcademicText(text: string, max = MAX_BOOK_CONTEXT_CHARS): string {
  return cleanAcademicOutput(normalizeExtractedText(text, max), max)
}

function inferMime(fileName?: string | null, fallback?: string | null): string {
  const mime = String(fallback || '').toLowerCase()
  if (mime && mime !== 'application/octet-stream') return mime
  const ext = extOf(fileName)
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (['xlsx', 'xlsm', 'xls'].includes(ext)) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  if (ext === 'csv') return 'text/csv'
  if (ext === 'txt' || ext === 'md') return 'text/plain'
  if (['jpg', 'jpeg'].includes(ext)) return 'image/jpeg'
  if (ext === 'png') return 'image/png'
  if (ext === 'webp') return 'image/webp'
  return mime || 'application/octet-stream'
}

function isVisualReadableByGemini(mimeType: string, fileName?: string | null): boolean {
  const mime = inferMime(fileName, mimeType)
  return mime.includes('pdf') || mime.startsWith('image/')
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function safeUrl(raw?: string | null): string | null {
  const u = String(raw || '').trim()
  if (!u) return null
  try {
    const parsed = new URL(u)
    if (!['http:', 'https:'].includes(parsed.protocol)) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function looksLikeMetadataOnlyText(text: string): boolean {
  const n = normalizeExtractedText(text, 4000).toLowerCase()
  return (
    n.includes('رابط الكتاب أو مصدره') ||
    n.includes('رابط الكتاب') ||
    n.includes('ملاحظة قراءة المحتوى') ||
    n.includes('تنبيه للذكاء') ||
    n.includes('google.com/search') ||
    n.includes('tbm=bks')
  )
}

function looksLikeGeneratedStudyScaffold(text: string): boolean {
  const n = normalizeAcademic(normalizeExtractedText(text, 8000))
  const markers = [
    'خريطه امتحانيه', 'خريطه معرفيه', 'ملخص معرفي طويل', 'بناء الامتحان والمشرف الذكي',
    'صالح لبناء الامتحان', 'بذور اسئله', 'نقاط قابله للسؤال', 'خطة معرفة منهجية', 'خطة معرفه منهجيه',
    'لا تعامل كاقتباس حرفي', 'لا تعامل كاقتباس', 'توصيف الكتاب والبرنامج', 'عند غياب النص المباشر',
    'محور دراسي منظم', 'محور اكاديمي منظم', 'خريطة اولية لاستخدام كتاب', 'الفكرة المحورية هي تحويل موضوع الكتاب',
  ]
  const hits = markers.filter((m) => n.includes(normalizeAcademic(m))).length
  return hits >= 2
}

function looksLikeBrokenArabicBookExtraction(text: string): boolean {
  const sample = repairExtractedAcademicText(text, 14000)
  if (!sample) return true
  // لا نحكم على كتاب كامل بأنه مشوه بسبب سطر فهرس أو جملة OCR واحدة؛
  // الحارس المركزي صارم للمخرجات القصيرة، أما الكتب الطويلة فنستخدم فحصاً نسبياً أدناه.
  if (sample.length < 2500 && looksLikeBrokenGeneratedArabic(sample)) return true
  const n = normalizeAcademic(sample)
  const tokens = n.split(' ').filter(Boolean)
  const arabicLetters = (sample.match(/[\u0600-\u06FF]/g) || []).length
  const latinLetters = (sample.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length
  const arabicWords = tokens.filter((t) => /[\u0600-\u06FF]/.test(t)).length
  const weirdTokens = new Set(['يف', 'ويف', 'الثاين', 'اختاذ', 'اختاد', 'القررا', 'القرا', 'مبعن', 'املوضوعيه', 'املوضوعية', 'املبادي', 'االستراتيجيه'])
  const weirdCount = tokens.filter((t) => weirdTokens.has(t)).length
  // No substring fragment ending in «يف» or starting with «فيه»: the repair
  // above already fixes a standalone «يف»/«ويف», so such a fragment can only
  // match a valid verb such as «يضيف» or a valid phrase such as «فيه قراءة».
  // Surviving standalone tokens are still caught by the token check below.
  const badFragments = [
    'مسو وتفوق', 'صوت الى استراتيجية', 'صوت الي استراتيجية', 'صوت الى استراتيجيه', 'صوت الي استراتيجيه',
    'اختاذ القرار', 'اختاد القرار', 'القررا', 'مبعن اخر', 'مبدى الموضوعيه',
    'كتاب اطلب', 'كتاب احرب', 'كتاب الثاين', 'كتاب حرب هو',
    'انظر كتاب', 'صادر بالفرنسية', 'صادر بالانجليزية', 'صادر بالإنجليزية',
    'libro de la guerra', 'tratado de la perfeccion', 'tratado de la perfección', 'lehrsätze', 'vellena',
  ]
  const badHits = badFragments.filter((x) => n.includes(normalizeAcademic(x))).length
  // لا نرفض كتاباً كاملاً إلا إذا تكررت مؤشرات التشوه؛ وجود عبارة فهرسية واحدة داخل كتاب لا يعني أن الملف غير مقروء.
  if ((sample.length < 2500 && badHits >= 1) || badHits >= 3) return true
  if (arabicWords >= 60 && weirdCount >= 3) return true
  if (arabicWords >= 20 && weirdCount >= 1 && /(القرار|الاداره|الاستراتيجي|الكتاب|المحتوى|المحتوي|المهني)/u.test(n)) return true
  if (arabicLetters >= 80 && latinLetters >= 35 && /(libro|tratado|guerra|lehrs|krieg|vellena)/i.test(sample)) return true
  if (/(?:عام|سنة|سنه|حوالي)\s*(?:[3-9]\d{3}|\d{5,})/u.test(sample) && /(كتاب|استراتيجي|الفكر|الحرب|منهج)/u.test(sample)) return true
  return false
}

function isUsableBookText(text: string, minChars = MIN_USABLE_TEXT): boolean {
  const cleaned = normalizeExtractedText(text, MAX_BOOK_CONTEXT_CHARS)
  if (cleaned.length < minChars || looksLikeMetadataOnlyText(cleaned)) return false
  const letters = (cleaned.match(/[\p{L}]/gu) || []).length
  const words = (cleaned.match(/[\p{L}]{3,}/gu) || []).length
  const digits = (cleaned.match(/\d/g) || []).length
  const rawCounters = (String(text || '').match(/\b\d{1,5}\s+of\s+\d{1,5}\b/gi) || []).length
  if (letters < 120 || words < 25) return false
  if (rawCounters >= 10 && words < rawCounters * 3) return false
  if (digits > letters * 0.9 && words < 80) return false
  // إذا كان الاستخراج العربي مقلوباً/مكسوراً لا نعتبره نصاً صالحاً؛ ننتقل إلى قراءة Gemini البصرية أو نوقف البناء.
  if (looksLikeBrokenArabicBookExtraction(cleaned)) return false
  return true
}

function parseGeminiBookJson(raw: string): { text: string; note: string } {
  const body = String(raw || '').trim()
  const json = body.match(/\{[\s\S]*\}/)?.[0]
  if (json) {
    try {
      const parsed = JSON.parse(json)
      return {
        text: repairExtractedAcademicText(String(parsed.textContent || parsed.summary || parsed.outline || ''), MAX_BOOK_CONTEXT_CHARS),
        note: normalizeExtractedText(String(parsed.note || parsed.qualityNote || 'تم تلخيص المستند بواسطة Gemini'), 500),
      }
    } catch (error) {
      console.warn('Failed to parse Gemini document extraction JSON; using raw response text.', error)
    }
  }
  return { text: repairExtractedAcademicText(body, MAX_BOOK_CONTEXT_CHARS), note: 'استجابة Gemini غير JSON لكنها تحتوي نصاً قابلاً للاستخدام' }
}

export function parseScannedTranscriptionJson(raw: string): { text: string; note: string; pagesTranscribed: number | null; pagesTotal: number | null } {
  const body = String(raw || '').trim()
  const json = body.match(/\{[\s\S]*\}/)?.[0]
  if (json) {
    try {
      const parsed = JSON.parse(json)
      const text = repairExtractedAcademicText(String(parsed.textContent || parsed.transcription || parsed.text || ''), MAX_BOOK_CONTEXT_CHARS)
      return {
        text,
        note: normalizeExtractedText(String(parsed.note || 'نسخ بصري حرفي للمستند'), 700),
        pagesTranscribed: Number.isFinite(Number(parsed.pagesTranscribed)) ? Number(parsed.pagesTranscribed) : null,
        pagesTotal: Number.isFinite(Number(parsed.pagesTotal)) ? Number(parsed.pagesTotal) : null,
      }
    } catch (error) {
      console.warn('Failed to parse scanned transcription JSON; using raw response text.', error)
    }
  }
  return { text: repairExtractedAcademicText(body, MAX_BOOK_CONTEXT_CHARS), note: 'استجابة OCR غير JSON لكنها تحتوي نصاً قابلاً للاستخدام', pagesTranscribed: null, pagesTotal: null }
}

export function visionExtractionFailedNote(ocrNote: string, visualNote: string, extractedNote = ''): string {
  return appendTextProvenanceNote(`تعذر استخراج نص حرفي أو ملخص بصري صالح من المستند. OCR: ${ocrNote || 'غير متاح'}; Summary: ${visualNote || 'غير متاح'}; Extracted: ${extractedNote || 'غير متاح'}`.slice(0, 900), 'VISION_DESCRIPTION')
}

export async function transcribeScannedDocumentWithVision(buffer: Buffer, mimeType: string, book: RawBookForHydration): Promise<{ text: string; note: string }> {
  const hasKey = await ensureGeminiKey().catch(() => false)
  if (!hasKey) return { text: '', note: 'Gemini غير مفعّل لنسخ المستند الممسوح بصرياً' }

  const prompt = `أنت ناسخ OCR حرفي للمستندات الأكاديمية.

بيانات الكتاب:
- العنوان: ${book.title}
- المؤلف: ${book.author || '-'}

المطلوب:
- انسخ نص الصفحات كما هو حرفياً قدر الإمكان.
- لا تلخص، لا تعيد الصياغة، لا تصحح، لا تترجم، ولا تضف شرحاً.
- ضع [غير مقروء] مكان أي كلمة أو مقطع لا يُقرأ بوضوح.
- افصل الصفحات بصيغة [صفحة N].
- إذا كان الملف كبيراً ولم تستطع تغطية كل الصفحات، انسخ النطاق الذي استطعت قراءته واذكر التغطية في note.

أجب JSON فقط:
{"textContent":"[صفحة 1]\n<النص الحرفي>\n\n[صفحة 2]\n<النص الحرفي>","note":"<تغطية النسخ وحدوده>","pagesTranscribed":null,"pagesTotal":null}`

  try {
    const raw = await geminiVisionJson({
      prompt,
      images: [{ mimeType: inferMime(book.fileName, mimeType), dataBase64: buffer.toString('base64') }],
      temperature: 0,
      maxOutputTokens: 12288,
    })
    const parsed = parseScannedTranscriptionJson(raw)
    const coverage = parsed.pagesTranscribed || parsed.pagesTotal
      ? ` pagesTranscribed=${parsed.pagesTranscribed ?? 'unknown'} pagesTotal=${parsed.pagesTotal ?? 'unknown'}`
      : ' pagesTranscribed=unknown pagesTotal=unknown'
    return { text: parsed.text, note: appendTextProvenanceNote(`${parsed.note}${coverage}`, 'VISION_OCR') }
  } catch (e: any) {
    return { text: '', note: `تعذر النسخ الحرفي عبر Gemini Vision/OCR: ${String(e?.message || e).slice(0, 180)}` }
  }
}

async function readVisualDocumentWithGemini(buffer: Buffer, mimeType: string, book: RawBookForHydration): Promise<{ text: string; note: string }> {
  const hasKey = await ensureGeminiKey().catch(() => false)
  if (!hasKey) return { text: '', note: 'Gemini غير مفعّل لقراءة المستند بصرياً' }

  const prompt = `أنت خبير أكاديمي يقرأ كتاباً أو مرجعاً مرفقاً لبناء امتحان من محتواه.

بيانات الكتاب:
- العنوان: ${book.title}
- العنوان الإنجليزي: ${book.titleEn || '-'}
- المؤلف: ${book.author || '-'}
- الوصف: ${book.description || '-'}

المطلوب:
- اقرأ الملف المرفق قدر الإمكان.
- لا تعطِ ملخصاً عاماً قصيراً؛ ابنِ خريطة امتحانية شاملة من الملف: أبواب/فصول، مفاهيم مركزية، نظريات ونماذج، مصطلحات، خطوات ومنهجيات، حالات عملية، أخطاء شائعة، نقاط مقارنة، وأسئلة محتملة.
- إذا كان الملف رواية أو قصة أو نصاً سردياً: استخرج الشخصيات، الأحداث، الصراعات، القرارات، التحولات، العلاقات، المشاهد المفصلية، والرسائل الضمنية؛ لأنها ستُستخدم لاحقاً كحالات دراسية تُسقط على تخصص الطالب.
- اجعل الناتج طويلاً ومنظماً بما يكفي ليصبح قاعدة معرفة للامتحان والمشرف الذكي.
- اكتب الناتج بالعربية الأكاديمية السليمة حتى لو كان الكتاب أجنبياً.
- تجاهل أي سطر OCR مكسور أو مقلوب أو مختلط اللغة؛ لا تنقل كلمات مثل «يف»، «اختاذ»، «القررا»، «كتاب اطلب»، ولا سنوات غير منطقية مثل 8121.
- إذا كان الملف كبيراً أو ممسوحاً ضوئياً ولا تستطيع قراءة كل الصفحات، لخّص ما ظهر فعلاً وحدد حدود القراءة في note ولا تقل "تعذر" إلا عند انعدام القراءة.
- لا تخترع نصاً حرفياً من الكتاب. عند نقص المحتوى، صرّح بذلك في note.

أجب JSON فقط:
{"textContent":"<ملخص معرفي طويل ومنظم من محتوى الكتاب يصلح لبناء الامتحان>","note":"<ما الذي تمت قراءته وما حدود القراءة>"}`

  try {
    const raw = await geminiVisionJson({
      prompt,
      images: [{ mimeType: inferMime(book.fileName, mimeType), dataBase64: buffer.toString('base64') }],
      temperature: 0.15,
      maxOutputTokens: 8192,
    })
    return parseGeminiBookJson(raw)
  } catch (e: any) {
    return { text: '', note: `تعذرت قراءة المستند عبر Gemini: ${String(e?.message || e).slice(0, 180)}` }
  }
}

async function readBufferContent(buffer: Buffer, mimeType: string, fileName: string | null | undefined, book: RawBookForHydration): Promise<{ text: string; note: string; quality: HydratedExamBook['contentQuality'] }> {
  const effectiveMime = inferMime(fileName, mimeType)
  const extracted = await extractDocumentText(buffer, effectiveMime, fileName, MAX_BOOK_CONTEXT_CHARS)
  if (isUsableBookText(extracted.text, MIN_USABLE_TEXT)) {
    return { text: repairExtractedAcademicText(extracted.text, MAX_BOOK_CONTEXT_CHARS), note: extracted.note, quality: 'UPLOADED_FILE' }
  }

  if (isVisualReadableByGemini(effectiveMime, fileName)) {
    const ocr = await transcribeScannedDocumentWithVision(buffer, effectiveMime, book)
    if (isUsableBookText(ocr.text, MIN_USABLE_TEXT)) {
      return { text: repairExtractedAcademicText(ocr.text, MAX_BOOK_CONTEXT_CHARS), note: ocr.note, quality: 'UPLOADED_FILE' }
    }

    const visual = await readVisualDocumentWithGemini(buffer, effectiveMime, book)
    if (isUsableBookText(visual.text, MIN_USABLE_TEXT)) {
      return { text: repairExtractedAcademicText(visual.text, MAX_BOOK_CONTEXT_CHARS), note: appendTextProvenanceNote(visual.note, 'VISION_DESCRIPTION'), quality: 'GEMINI_DOCUMENT' }
    }
    // Both historical Gemini attempts failed to produce usable source text.
    // Leave their order, prompts and successful outputs unchanged; only now
    // try the administrator's enabled READING profile on the original file.
    try {
      const { rescueOriginalBookVisionWithReadingProfile } = await import('@/lib/book-reader')
      const rescued = await rescueOriginalBookVisionWithReadingProfile({
        buffer,
        mimeType: effectiveMime,
        prompt: 'انسخ النص المرئي من ملف الكتاب المرفق حرفياً، صفحة بصفحة قدر الإمكان. لا تلخّص ولا تؤلف ولا تصحح الكلمات ولا تخترع صفحات. ضع [غير مقروء] عند التعذر. أجب JSON فقط: {"textContent":"[صفحة 1]\\nالنص الحرفي","note":"نطاق الصفحات المقروءة وأي نقص","pagesTranscribed":null,"pagesTotal":null}.',
        temperature: 0,
        maxOutputTokens: 12288,
        validate: (response) => {
          if (!isUsableBookText(parseScannedTranscriptionJson(response).text, MIN_USABLE_TEXT)) {
            throw new Error('BOOK_READING_PROFILE_OCR_UNUSABLE')
          }
        },
      })
      if (rescued) {
        const recovered = parseScannedTranscriptionJson(rescued.text)
        return {
          text: repairExtractedAcademicText(recovered.text, MAX_BOOK_CONTEXT_CHARS),
          note: appendTextProvenanceNote(`${recovered.note} — استكمال القراءة عبر ${rescued.provider}/${rescued.model}`, 'VISION_OCR'),
          quality: 'UPLOADED_FILE',
        }
      }
    } catch (error) {
      console.warn('Book original-file reading profile rescue failed:', String(error instanceof Error ? error.message : error).slice(0,230))
    }
    return { text: '', note: visionExtractionFailedNote(ocr.note, visual.note, extracted.note), quality: 'GEMINI_DOCUMENT' }
  }

  return { text: '', note: extracted.note, quality: 'UPLOADED_FILE' }
}

async function fetchLinkContent(book: RawBookForHydration): Promise<{ text: string; note: string; quality: HydratedExamBook['contentQuality'] }> {
  if (book.linkReadStatus === 'SEARCH_LINK_ONLY') {
    return { text: '', note: book.linkReadNote || 'هذا رابط بحث/فهرس محفوظ للطلاب وليس رابط كتاب مباشر قابل للقراءة', quality: 'LINK_TEXT' }
  }
  const url = safeUrl(book.link)
  if (!url) return { text: '', note: 'لا يوجد رابط صالح للكتاب', quality: 'LINK_TEXT' }
  const parsedUrl = new URL(url)
  if (
    parsedUrl.hostname === 'books.google.com' ||
    parsedUrl.hostname.startsWith('books.google.') ||
    (parsedUrl.hostname.includes('google.') &&
      (parsedUrl.pathname.includes('/books') || parsedUrl.pathname.includes('/search') || parsedUrl.searchParams.has('tbm') || parsedUrl.searchParams.has('q')))
  ) {
    return { text: '', note: 'هذا رابط بحث/فهرس Google Books وليس رابط كتاب مباشر قابل للقراءة', quality: 'LINK_TEXT' }
  }
  if (
    (parsedUrl.hostname.includes('openlibrary.org') && (parsedUrl.pathname.includes('/search') || parsedUrl.searchParams.has('q'))) ||
    parsedUrl.hostname.includes('worldcat.org') ||
    parsedUrl.hostname.includes('goodreads.com')
  ) {
    return { text: '', note: 'هذا رابط فهرسة/وصف كتاب وليس ملفاً أو نصاً مباشراً قابلاً للقراءة', quality: 'LINK_TEXT' }
  }

  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 18000)
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (AACT-Academy-Platform; book-content-reader)',
        Accept: 'application/pdf,text/html,text/plain,application/xhtml+xml,*/*;q=0.8',
      },
    })
    clearTimeout(timer)
    if (!res.ok) return { text: '', note: `رابط الكتاب أعاد حالة ${res.status}`, quality: 'LINK_TEXT' }

    const mime = inferMime(url, res.headers.get('content-type') || '')
    const length = Number(res.headers.get('content-length') || 0)
    if (length > MAX_FETCH_BYTES) return { text: '', note: 'حجم محتوى الرابط كبير جداً على القراءة المباشرة', quality: 'LINK_TEXT' }

    if (mime.includes('pdf') || mime.includes('wordprocessingml') || mime.includes('spreadsheetml') || mime.startsWith('image/')) {
      const arr = await res.arrayBuffer()
      if (arr.byteLength > MAX_FETCH_BYTES) return { text: '', note: 'حجم الملف على الرابط يتجاوز الحد المسموح للقراءة المباشرة', quality: 'LINK_TEXT' }
      const byBuffer = await readBufferContent(Buffer.from(arr), mime, url, { ...book, fileName: book.fileName || url, mimeType: mime })
      return { ...byBuffer, quality: byBuffer.quality === 'GEMINI_DOCUMENT' ? 'GEMINI_DOCUMENT' : 'LINK_TEXT' }
    }

    const html = await res.text()
    const text = repairExtractedAcademicText(stripHtml(html), MAX_BOOK_CONTEXT_CHARS)
    if (isUsableBookText(text, MIN_USABLE_TEXT)) {
      return { text, note: 'تم استخراج نص صفحة/رابط الكتاب', quality: 'LINK_TEXT' }
    }
    return { text: '', note: 'الرابط مفتوح لكن لم يظهر فيه نص كافٍ قابل للاستخدام', quality: 'LINK_TEXT' }
  } catch (e: any) {
    return { text: '', note: `تعذر الوصول لرابط الكتاب: ${String(e?.message || e).slice(0, 180)}`, quality: 'LINK_TEXT' }
  }
}

export async function hydrateBookContentForExam(book: RawBookForHydration): Promise<HydratedExamBook> {
  const rawStored = String(book.textContent || '')
  const hadPageCounterArtifacts = /\b\d{1,5}\s+of\s+\d{1,5}\b/i.test(rawStored) || /(?:^|\s)of\s+\d{1,5}\b/i.test(rawStored)
  const stored = repairExtractedAcademicText(rawStored, MAX_BOOK_CONTEXT_CHARS)
  const storedLooksGenerated = looksLikeGeneratedStudyScaffold(stored)
  const hasStoredFileRef = book.progressiveSourceKind !== 'LINK' && (!!book.data || !!book.storageKey || !!book.fileUrl)
  const hasLinkRef = book.progressiveSourceKind !== 'FILE' && !!book.link
  const hasReadableBackingSource = hasStoredFileRef || hasLinkRef
  const storedFallbackAllowed = isUsableBookText(stored, MIN_STRONG_TEXT) && (!storedLooksGenerated || !hasReadableBackingSource)
  const storedIsRichEnough = stored.length >= MIN_RICH_STORED_TEXT || !hasReadableBackingSource
  const returnStored = (sourceNote: string): HydratedExamBook => ({
    ...book,
    textContent: stored,
    sourceNote: hadPageCounterArtifacts ? `${sourceNote} بعد تنظيف عدادات الصفحات` : sourceNote,
    contentQuality: 'STORED_TEXT',
    shouldPersistText: hadPageCounterArtifacts,
  })
  if (storedFallbackAllowed && storedIsRichEnough) {
    return returnStored(storedLooksGenerated
      ? 'نص مخزن سابقاً على شكل خريطة معرفية؛ استُخدم مؤقتاً لعدم وجود ملف أو رابط مباشر'
      : 'نص الكتاب مستخرج ومخزن سابقاً')
  }

  if (hasStoredFileRef) {
    try {
      const storedFile = await getFileBufferFromStorageOrBase64({
        provider: book.storageProvider,
        key: book.storageKey,
        url: book.fileUrl,
        data: book.data,
        mimeType: book.mimeType,
      })
      if (storedFile) {
        const read = await readBufferContent(storedFile.buffer, storedFile.mimeType || book.mimeType || '', book.fileName, book)
        if (isUsableBookText(read.text, MIN_USABLE_TEXT)) {
          return {
            ...book,
            textContent: read.text,
            sourceNote: read.note || 'تمت قراءة الملف المرفوع للكتاب من التخزين الخارجي',
            contentQuality: read.quality,
            shouldPersistText: true,
          }
        }
      }
    } catch (e: any) {
      // نكمل إلى الرابط المباشر فقط؛ لا نولّد امتحاناً من بيانات وصفية بلا نص مقروء.
      console.error('book uploaded file hydration failed:', book.id || book.title, String(e?.message || e).slice(0, 180))
    }
  }

  if (hasLinkRef) {
    const fromLink = await fetchLinkContent(book)
    if (isUsableBookText(fromLink.text, MIN_USABLE_TEXT)) {
      return {
        ...book,
        textContent: fromLink.text,
        sourceNote: fromLink.note,
        contentQuality: fromLink.quality,
        shouldPersistText: true,
      }
    }

    if (storedFallbackAllowed) {
      return returnStored(`النص المخزن سابقاً قصير لكنه صالح مؤقتاً بعد تعذر إعادة قراءة رابط الكتاب: ${fromLink.note}`)
    }

    return {
      ...book,
      textContent: '',
      sourceNote: `لم يتوفر نص فعلي قابل للقراءة من رابط الكتاب. ${fromLink.note}`,
      contentQuality: 'NO_CONTENT',
      shouldPersistText: false,
    }
  }

  if (storedFallbackAllowed) {
    return returnStored('النص المخزن سابقاً قصير لكنه صالح مؤقتاً بعد تعذر إعادة قراءة الملف أو عدم وجود رابط مباشر قابل للقراءة')
  }

  return {
    ...book,
    textContent: '',
    sourceNote: 'لا يوجد نص مستخرج ولا رابط مباشر قابل للقراءة للكتاب',
    contentQuality: 'NO_CONTENT',
    shouldPersistText: false,
  }
}
