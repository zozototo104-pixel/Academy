import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { db } from '@/lib/db'
import { dbConnectionErrorCode } from '@/lib/db-connection-errors'
import { getFileBufferFromStorageOrBase64 } from '@/lib/storage'
import { fixArabicPdfText } from '@/lib/arabic-pdf-text'
import { looksLikeBrokenBookPageText } from '@/lib/academic-output-quality'
import { stripPostgresForbiddenChars } from '@/lib/postgres-text'
import { autoRankingForPurpose, isTextAiAutoModeEnabled, textAiCompleteJsonWithMetadata, type TextAiPreferredModel, type TextAiProvider, type TextAiRouterPolicy } from '@/lib/text-ai'
import { pickOcrModel, splitOcrBudget } from '@/lib/ai-auto-mode'
import { buildStageRoutingOverrides, resolveEffectiveStageProfile, type StageRoutingOverrides } from '@/lib/ai-stage-profiles'
import { withPipelineRun } from '@/lib/ai-pipeline-log'
import { bookModelRetryAt, assertBookReadLease, mergeBookPageReadIssues, parseBookOcrSoloPages, withBookOcrSoloPages, type BookPageReadIssue } from '@/lib/book-read-job-control'

export type ExtractedBookPage = { page: number; text: string; textProvenance: 'NATIVE_TEXT' | 'VISION_OCR'; readError?: string }
export type PlannedBookChunk = { index: number; pageStart: number; pageEnd: number; headingPath: string | null; text: string; charCount: number; textProvenance: 'NATIVE_TEXT' | 'VISION_OCR'; contentHash: string }

// A page needs OCR when it is too short to read OR when its text layer is
// mostly font-glyph garbage: a corrupt ToUnicode layer can hold thousands
// of characters that are not readable Arabic at all.
export function pageNeedsOcrText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length < 80 || looksLikeBrokenBookPageText(trimmed)
}

export function pagesNeedingOcr(pages: readonly { page: number; text: string }[]): number[][] {
  const missing = pages.filter((page) => pageNeedsOcrText(page.text)).map((page) => page.page)
  const batches: number[][] = []
  for (let i = 0; i < missing.length; i += 4) batches.push(missing.slice(i, i + 4))
  return batches
}
export function nextExtractionPage(pagesDone: number, totalPages: number): number | null {
  return pagesDone < totalPages ? pagesDone + 1 : null
}
function heading(text: string): string | null {
  return text.split(/\r?\n|\r/).map((line) => line.trim()).find((line) => /^(?:الفصل|الباب|الوحدة|المبحث|المطلب|Chapter|Part|Unit)\s+\S+/i.test(line))?.slice(0, 240) || null
}
export function planBookChunks(pages: readonly ExtractedBookPage[], minChars = 2500, maxChars = 4000): PlannedBookChunk[] {
  const chunks: PlannedBookChunk[] = []
  let text = '', start = 0, end = 0
  let provenance: ExtractedBookPage['textProvenance'] = 'NATIVE_TEXT'
  let headingPath: string | null = null
  const flush = () => {
    if (!text.trim()) return
    // PDF text layers can embed NUL/control bytes Postgres refuses (22021);
    // strip them here — the single choke point for native and OCR text —
    // so the chunk text and its hash are computed on the stored value.
    const value = stripPostgresForbiddenChars(text.trim())
    if (!value.trim()) return
    const cleanHeading = headingPath ? stripPostgresForbiddenChars(headingPath) : null
    chunks.push({ index: chunks.length, pageStart: start, pageEnd: end, headingPath: cleanHeading, text: value, charCount: value.length, textProvenance: provenance, contentHash: createHash('sha256').update(value).digest('hex') })
    text = ''
    headingPath = null
  }
  for (const page of pages) {
    // Skipped/blank pages are holes in evidence, not a bridge of readable
    // content. Flush before them so chunk ranges never claim those pages.
    if (!page.text.trim()) { flush(); continue }
    if (text && end + 1 < page.page) flush()
    // Keep PDF line breaks: outline extraction identifies headings by line.
    // Each page (including middle pages of a chunk) can supply its heading.
    const pageHeading = heading(page.text)
    for (const line of page.text.split(/\r?\n|\r/)) {
      const part = line.trim()
      if (!part) continue
      if (text && (text.length + part.length + 1 > maxChars || provenance !== page.textProvenance)) flush()
      if (!text) { start = page.page; provenance = page.textProvenance }
      if (!headingPath && pageHeading) headingPath = pageHeading
      end = page.page
      text += (text ? '\n' : '') + part
      // Keep long source lines intact rather than severing evidence excerpts.
      if (text.length >= maxChars) flush()
    }
  }
  flush()
  return chunks
}

/** PDFParse v2 supports `partial` (1-based page numbers); never flatten pages into one document. */
export async function extractNumberedPdfPages(buffer: Buffer, pageNumbers: readonly number[], requireExactPage = false): Promise<ExtractedBookPage[]> {
  const worker = await import('pdf-parse/worker')
  const { PDFParse } = await import('pdf-parse')
  const parser = new PDFParse({ data: new Uint8Array(buffer), CanvasFactory: (worker as any).CanvasFactory } as any)
  try {
    const pages: ExtractedBookPage[] = []
    for (const page of pageNumbers) {
      try {
        const result = await parser.getText({ partial: [page] })
        const exact = (result as any).pages?.filter((entry: any) => entry.num === page) || []
        if (requireExactPage && (exact.length !== 1 || typeof exact[0].text !== 'string')) throw new Error('NATIVE_PAGE_MISSING_OR_AMBIGUOUS')
        const raw = exact[0]?.text ?? (result as any).pages?.[0]?.text ?? result.text ?? ''
        pages.push({ page, text: String(raw).trim(), textProvenance: 'NATIVE_TEXT' })
      } catch (error) {
        // One corrupt page must not cancel 297 otherwise readable pages. OCR
        // can still recover this page; any failure is recorded later.
        pages.push({ page, text: '', textProvenance: 'NATIVE_TEXT',
          readError: 'NATIVE_EXTRACTION_FAILED: ' + String(error instanceof Error ? error.message : error).slice(0, 120) })
      }
    }
    return pages
  } finally {
    await parser.destroy().catch(() => {})
  }
}

async function transcribeOnce(buffer: Buffer, pageNumbers: readonly number[], deadlineMs: number, overrides: { preferredModels: { provider: string; model: string }[]; preferredProviders: string[]; policy: string | null } | null, imageMode = false, preserveDbSettingsConnectionError = false): Promise<{ pages: ExtractedBookPage[]; provider: string; model: string }> {
  if (!pageNumbers.length || pageNumbers.length > 8) throw new Error('OCR_PAGE_RANGE_INVALID')
  if (deadlineMs - Date.now() < 25_000) throw new Error('BOOK_READ_TIME_BUDGET_EXHAUSTED')
  const original = await PDFDocument.load(buffer)
  const subset = await PDFDocument.create()
  const copied = await subset.copyPages(original, pageNumbers.map((page) => page - 1))
  for (const page of copied) subset.addPage(page)
  const data = Buffer.from(await subset.save())
  // APINEX documents image_url input, but not PDF file parts. When PDF OCR
  // fails, render ONLY this short page subset to PNG before trying APINEX.
  // Original source pages and their mapping remain unchanged.
  let attachments: { mimeType: string; base64: string }[] = [{ mimeType: 'application/pdf', base64: data.toString('base64') }]
  if (imageMode) {
    const worker = await import('pdf-parse/worker')
    const { PDFParse } = await import('pdf-parse')
    const parser = new PDFParse({ data: new Uint8Array(data), CanvasFactory: (worker as any).CanvasFactory } as any)
    try {
      const screenshots = await parser.getScreenshot({ partial: pageNumbers.map((_, index) => index + 1), desiredWidth: 1400, imageBuffer: true, imageDataUrl: false })
      if (screenshots.pages?.length !== pageNumbers.length) throw new Error('BOOK_OCR_IMAGE_RENDER_INCOMPLETE')
      attachments = screenshots.pages.map((page: any) => ({ mimeType: 'image/png', base64: Buffer.from(page.data).toString('base64') }))
      if (attachments.some((item) => !item.base64)) throw new Error('BOOK_OCR_IMAGE_RENDER_EMPTY')
    } finally {
      await parser.destroy().catch(() => {})
    }
  }
  const parsePages = (raw: string): ExtractedBookPage[] => {
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim())
    if (!Array.isArray(parsed?.pages)) throw new Error('OCR_INVALID_PAGE_RESPONSE')
    const pages = pageNumbers.map((page, i) => {
      const match = parsed.pages.find((entry: any) => Number(entry.page) === i + 1)
      if (!match || typeof match.text !== 'string') throw new Error(`OCR_MISSING_PAGE_${page}`)
      return { page, text: match.text.trim(), textProvenance: 'VISION_OCR' as const }
    })
    // Presence alone is not proof: an OCR answer can itself be glyph garbage
    // (or an invented summary). A broken page fails the OCR call so the
    // READING-profile failover (next model, APINEX image retry, global
    // fallback) gets its chance instead of saving the garbage as evidence.
    for (const page of pages) {
      if (page.text.trim() && looksLikeBrokenBookPageText(page.text)) throw new Error('OCR_TEXT_FAILED_VERIFICATION')
    }
    return pages
  }
  const meta = await textAiCompleteJsonWithMetadata({
    ...(preserveDbSettingsConnectionError ? { preserveDbSettingsConnectionError: true } : {}),
    validate: (raw) => {
      const pages = parsePages(raw)
      if (pages.every((page) => !page.text.trim())) throw new Error('OCR_ALL_PAGES_EMPTY')
    },
    system: 'أنت محرك OCR حرفي. انسخ النص المرئي كما هو، دون شرح أو وصف أو استنتاج. لا تستخدم VISION_DESCRIPTION.',
    history: [{ role: 'user', text: `الملف يحتوي ${pageNumbers.length} صفحات بالترتيب. أرجع JSON فقط بالشكل {"pages":[{"page":1,"text":"النص الحرفي"}]}، حيث page هو رقم الصفحة داخل الملف الفرعي من 1 إلى ${pageNumbers.length}. لا تخترع نصاً ولا تلخص.` }],
    purpose: 'VISION',
    routerPolicy: (overrides?.policy ?? 'primary_first') as TextAiRouterPolicy,
    ...(overrides?.preferredModels.length ? { preferredModels: overrides.preferredModels.map((m) => ({ provider: m.provider as TextAiPreferredModel['provider'], model: m.model })), restrictToModels: overrides.preferredModels.map((m) => ({ provider: m.provider as TextAiPreferredModel['provider'], model: m.model })) } : {}),
    ...(overrides?.preferredProviders.length ? { preferredProviders: overrides.preferredProviders as TextAiProvider[] } : {}),
    maxOutputTokens: 16000,
    // Step 6 (plan risk 5): one OCR attempt gets at most half the
    // remaining budget, so a slow model can never eat the whole budget
    // before the next model is tried (>= 2 attempts always fit).
    deadlineMs: Math.min(deadlineMs - 10_000, Date.now() + splitOcrBudget(deadlineMs - Date.now()).perAttemptMs),
    attachments,
  })
  const pages = parsePages(meta.text)
  return { pages, provider: meta.provider, model: meta.model }
}

// Step 6a — auto OCR selection: when auto mode is ON and no stage
// profile pins the models, the OCR model comes from the VISION ranking
// (capability ocr:true + best recent OCR-gate pass rate, in rank
// order) instead of today's global order. PDF-first, PNG-second
// stays. A stage profile still wins when one exists; when auto is OFF
// (or the ranking is empty) the null path below runs unchanged.
async function autoVisionOverrides(): Promise<{
  overrides: { preferredModels: { provider: string; model: string }[]; preferredProviders: string[]; policy: string | null; allowGlobalFallback: boolean } | null
  autoSelected: boolean
}> {
  try {
    if (!(await isTextAiAutoModeEnabled())) return { overrides: null, autoSelected: false }
    const ranking = await autoRankingForPurpose('VISION')
    if (!pickOcrModel({ ranking })) return { overrides: null, autoSelected: false }
    const preferredModels = ranking.map((c) => ({ provider: c.provider, model: c.model }))
    return {
      overrides: {
        preferredModels,
        preferredProviders: [...new Set(ranking.map((c) => c.provider))],
        policy: null,
        allowGlobalFallback: true,
      },
      autoSelected: true,
    }
  } catch {
    // Auto selection is best-effort: any failure here falls back to
    // today's global order instead of breaking the read.
    return { overrides: null, autoSelected: false }
  }
}

// D2.1b: مع بروفايل مرحلة، المحاولة الأولى محصورة بقائمته حصرًا صارمًا.
// فشل الكل: رجوع واحد للعام إن سمح البروفايل (ويُعلَّم fellBack)،
// وإلا يفشل النداء بوضوح كما فشل.
async function transcribeWithMeta(buffer: Buffer, pageNumbers: readonly number[], deadlineMs: number, stageOverrides: { preferredModels: { provider: string; model: string }[]; preferredProviders: string[]; policy: string | null; allowGlobalFallback: boolean } | null, onFallbackAttempt?: () => void, allowAuto = true, preserveDbSettingsConnectionError = false): Promise<{ pages: ExtractedBookPage[]; provider: string; model: string; fellBack: boolean; autoSelected?: boolean }> {
  // The one global fallback below must NOT re-resolve auto overrides:
  // it retries with today's global order, otherwise the auto path
  // would recurse into itself forever when every ranked model fails.
  const auto = !stageOverrides && allowAuto ? await autoVisionOverrides() : { overrides: null, autoSelected: false }
  // The effective overrides: the stage profile when one exists, else
  // the auto VISION ranking, else null (today's global order). Named
  // `overrides` to keep the D2.1b hard-allowlist lines verbatim.
  const overrides = stageOverrides ?? auto.overrides
  if (!overrides) {
    try {
      return { ...(await transcribeOnce(buffer, pageNumbers, deadlineMs, null, false, preserveDbSettingsConnectionError)), fellBack: false }
    } catch (pdfError) {
      if ((preserveDbSettingsConnectionError && dbConnectionErrorCode(pdfError)) || bookModelRetryAt(pdfError)) throw pdfError
      if (deadlineMs - Date.now() < 25_000) throw pdfError
      // Global models may accept image_url but not PDF attachments.
      return { ...(await transcribeOnce(buffer, pageNumbers, deadlineMs, null, true, preserveDbSettingsConnectionError)), fellBack: false }
    }
  }
  try {
    return { ...(await transcribeOnce(buffer, pageNumbers, deadlineMs, overrides, false, preserveDbSettingsConnectionError)), fellBack: false, autoSelected: auto.autoSelected || undefined }
  } catch (error) {
    if ((preserveDbSettingsConnectionError && dbConnectionErrorCode(error)) || bookModelRetryAt(error)) throw error
    // Retry the same source pages as images through the configured stage.
    // The attachment router filters models by vision capability; do not
    // restrict this recovery to a particular provider or model name.
    if (deadlineMs - Date.now() >= 25_000) {
      try {
        const imageRouting = overrides
        return { ...(await transcribeOnce(buffer, pageNumbers, deadlineMs, imageRouting, true, preserveDbSettingsConnectionError)), fellBack: false, autoSelected: auto.autoSelected || undefined }
      } catch (imageError) {
        if ((preserveDbSettingsConnectionError && dbConnectionErrorCode(imageError)) || bookModelRetryAt(imageError)) throw imageError
        if (!overrides.allowGlobalFallback) throw imageError
      }
    }
    if (!overrides.allowGlobalFallback) throw error
    // D2.1c: record the fallback before its PDF and PNG attempts.
    onFallbackAttempt?.()
    // The global fallback retries with today's global order (auto
    // selection skipped here), and is not labelled an auto selection.
    return { ...(await transcribeWithMeta(buffer, pageNumbers, deadlineMs, null, undefined, false, preserveDbSettingsConnectionError)), fellBack: true, autoSelected: undefined }
  }
}

// Legacy outline OCR remains the first and unchanged attempt. Only after it
// fails do we rescue the SAME original PDF pages through an enabled READING
// profile; this does not restart indexing or relax source-page validation.
export async function transcribeScannedDocumentWithVision(buffer: Buffer, pageNumbers: readonly number[], deadlineMs = Date.now() + 120_000, { preserveDbSettingsConnectionError = false }: { preserveDbSettingsConnectionError?: boolean } = {}): Promise<ExtractedBookPage[]> {
  try {
    // Preserve the legacy first PDF attempt before consulting READING.
    const original = (await transcribeOnce(buffer, pageNumbers, deadlineMs, null, false, preserveDbSettingsConnectionError)).pages
    if (original.every((page) => !page.text.trim())) throw new Error('BOOK_OUTLINE_OCR_EMPTY_RESPONSE')
    return original
  } catch (originalError) {
    if (preserveDbSettingsConnectionError && dbConnectionErrorCode(originalError)) throw originalError
    let overrides: StageRoutingOverrides | null = null
    try {
      overrides = buildStageRoutingOverrides(await resolveEffectiveStageProfile('READING'))
    } catch (error) {
      if (preserveDbSettingsConnectionError && dbConnectionErrorCode(error)) throw error
      // A missing/invalid profile must not replace the original failure.
    }
    if (overrides?.kind !== 'stage') {
      if (deadlineMs - Date.now() < 25_000) throw originalError
      const imagePages = (await transcribeOnce(buffer, pageNumbers, deadlineMs, null, true, preserveDbSettingsConnectionError)).pages
      if (imagePages.every((page) => !page.text.trim())) throw originalError
      return imagePages
    }
    const rescued = (await transcribeWithMeta(buffer, pageNumbers, deadlineMs, {
      preferredModels: overrides.preferredModels,
      preferredProviders: overrides.preferredProviders,
      policy: overrides.policy,
      allowGlobalFallback: overrides.allowGlobalFallback,
    }, undefined, true, preserveDbSettingsConnectionError)).pages
    if (rescued.every((page) => !page.text.trim())) throw originalError
    return rescued
  }
}

// Used only after the existing direct Gemini file reader has failed. The
// READING profile is a hard model allowlist, with no implicit global retry.
// text-ai verifies vision/PDF capabilities before sending the attachment.
export async function rescueOriginalBookVisionWithReadingProfile(input: {
  buffer: Buffer
  mimeType: string
  prompt: string
  maxOutputTokens: number
  temperature?: number
  deadlineMs?: number
  validate?: (text: string) => void
}): Promise<{ text: string; provider: string; model: string } | null> {
  let overrides: StageRoutingOverrides | null = null
  try {
    overrides = buildStageRoutingOverrides(await resolveEffectiveStageProfile('READING'))
  } catch {
    return null
  }
  if (overrides.kind !== 'stage' || !overrides.preferredModels.length) return null
  return textAiCompleteJsonWithMetadata({
    system: 'اقرأ الملف الأصلي المرفق بدقة، ولا تختلق محتوى أو صفحات. أجب بصيغة JSON المطلوبة فقط.',
    history: [{ role: 'user', text: input.prompt }],
    purpose: 'VISION',
    temperature: input.temperature ?? 0,
    maxOutputTokens: input.maxOutputTokens,
    ...(input.deadlineMs ? { deadlineMs: input.deadlineMs } : {}),
    attachments: [{ mimeType: input.mimeType, base64: input.buffer.toString('base64') }],
    preferredModels: overrides.preferredModels.map((item) => ({ provider: item.provider as TextAiPreferredModel['provider'], model: item.model })),
    restrictToModels: overrides.preferredModels.map((item) => ({ provider: item.provider as TextAiPreferredModel['provider'], model: item.model })),
    ...(overrides.preferredProviders.length ? { preferredProviders: overrides.preferredProviders as TextAiProvider[] } : {}),
    routerPolicy: (overrides.policy || 'primary_first') as TextAiRouterPolicy,
    validate: input.validate,
  })
}

export type ExtractStepStore = {
  upsertChunk: (chunk: PlannedBookChunk, bookId: string, programId: string) => Promise<void>
  saveProgress: (jobId: string, pagesDone: number, totalPages: number, totalChunks: number, phase: 'EXTRACT' | 'ANALYZE', issues?: readonly BookPageReadIssue[], processedPages?: readonly number[]) => Promise<void>
  /** Record pages whose group OCR call died with the budget spent, so the
   *  next run retries them one by one instead of repeating the group call. */
  saveOcrSoloPages?: (jobId: string, pages: readonly number[]) => Promise<void>
}

/** One durable batch is at most eight pages. Progress advances only after every chunk is saved. */
async function extractPdfBatchInner(input: { buffer: Buffer; bookId: string; programId: string; jobId: string; pagesDone: number; totalPages: number; existingChunks: number; store: ExtractStepStore; deadlineMs: number; extractPages?: typeof extractNumberedPdfPages; ocrPages?: typeof transcribeScannedDocumentWithVision; soloPages?: ReadonlySet<number>; routing?: { preferredModels: { provider: string; model: string }[]; preferredProviders: string[]; policy: string | null; allowGlobalFallback: boolean } | null; aiUsage?: { provider: string | null; model: string | null; fallbackUsed?: boolean; fallbackReason?: string; autoSelected?: boolean }; clock?: () => number }): Promise<{ pagesDone: number; totalPages: number; totalChunks: number; phase: 'EXTRACT' | 'ANALYZE' }> {
  const { buffer, bookId, programId, jobId, store } = input
  // Test seam: the OCR budget checks read this clock so a test can
  // advance time deterministically instead of sleeping on a deadline.
  const nowMs = () => input.clock?.() ?? Date.now()
  // Solo pages recorded during THIS run, unioned with the pages a
  // previous run already recorded — a later batch must never drop an
  // earlier batch's solo marker when it saves its own.
  const soloRecorded = new Set<number>(input.soloPages || [])
  if (Date.now() >= input.deadlineMs) throw new Error('BOOK_EXTRACT_DEADLINE')
  const lastPage = Math.min(input.totalPages, input.pagesDone + 8)
  const numbers = Array.from({ length: lastPage - input.pagesDone }, (_, index) => input.pagesDone + index + 1)
  let extracted: ExtractedBookPage[]
  try {
    extracted = await (input.extractPages || extractNumberedPdfPages)(buffer, numbers)
  } catch (error) {
    // A broken native text layer may affect an entire PDF batch. Do not
    // discard later pages; give OCR an independent chance on every page.
    const reason = String(error instanceof Error ? error.message : error).slice(0, 120)
    extracted = numbers.map((page) => ({ page, text: '', textProvenance: 'NATIVE_TEXT', readError: 'NATIVE_EXTRACTION_FAILED: ' + reason }))
  }
  const pageMap = new Map(extracted.filter((page) => numbers.includes(page.page)).map((page) => [page.page, page]))
  const ocrFailures = new Map<number, string>()
  const callOcr = async (pageNumbers: number[]): Promise<ExtractedBookPage[]> => {
    if (input.ocrPages) return input.ocrPages(buffer, pageNumbers, input.deadlineMs)
    const meta = await transcribeWithMeta(buffer, pageNumbers, input.deadlineMs, input.routing ?? null, () => {
      if (input.aiUsage) { input.aiUsage.fallbackUsed = true; input.aiUsage.fallbackReason = 'all-stage-models-failed' }
    })
    if (input.aiUsage) {
      input.aiUsage.provider = meta.provider
      input.aiUsage.model = meta.model
      if (meta.fellBack) input.aiUsage.fallbackUsed = true
      if (meta.autoSelected) input.aiUsage.autoSelected = true
    }
    return meta.pages
  }
  // Step 6c — a solo recovery that itself runs out of budget mid-batch
  // must record the still-undecided pages as solo-retry pages, or the
  // next run repeats the group call that already died on budget. The
  // checkpoint is cumulative across batches in this run.
  const recordUndecidedSoloPages = async (batch: number[], sealed: ReadonlySet<number>): Promise<void> => {
    const undecided = batch.filter((page) => !sealed.has(page))
    if (!undecided.length) return
    for (const page of undecided) soloRecorded.add(page)
    if (!store.saveOcrSoloPages) throw new Error('BOOK_OCR_SOLO_CHECKPOINT_UNAVAILABLE')
    await store.saveOcrSoloPages(jobId, [...soloRecorded].sort((a, b) => a - b))
  }
  const needsOcr = numbers.filter((page) => pageNeedsOcrText(pageMap.get(page)?.text || ''))
  const needsOcrSet = new Set(needsOcr)
  const ocrSealed = new Set<number>()
  // Pages whose final text is already decided, counted as a prefix of
  // `numbers`: native-text pages are decided immediately; an OCR page is
  // sealed only when its batch call (or single-page recovery) completes.
  const decidedPrefixLength = () => {
    let count = 0
    while (count < numbers.length && (!needsOcrSet.has(numbers[count]) || ocrSealed.has(numbers[count]))) count++
    return count
  }
  // Persist a fully decided prefix of this batch (chunks + progress +
  // issues). A nearly exhausted budget must never discard finished OCR
  // work: the next run resumes at the first undecided page instead of
  // re-reading pages that already completed.
  const persistPages = async (pages: number[]): Promise<{ pagesDone: number; totalPages: number; totalChunks: number; phase: 'EXTRACT' | 'ANALYZE' }> => {
    const issues: BookPageReadIssue[] = []
    const ordered = pages.map((page): ExtractedBookPage => {
      const result = pageMap.get(page) || { page, text: '', textProvenance: 'NATIVE_TEXT' as const }
      const text = result.textProvenance === 'NATIVE_TEXT' ? fixArabicPdfText(result.text) : result.text
      const reason = ocrFailures.get(page)
      // Corrupt text must never become a chunk: a page whose final text
      // still fails the quality gate is a hole in the evidence, recorded
      // UNREADABLE, while the other pages keep their chunks. Good text
      // with a recorded OCR failure keeps the old PARTIAL behaviour.
      const broken = !!text.trim() && looksLikeBrokenBookPageText(text)
      if (broken) issues.push({
        page, kind: 'UNREADABLE',
        reason: reason || 'BOOK_PAGE_TEXT_FAILED_QUALITY_GATE',
      })
      else if (!text.trim() || reason) issues.push({
        page, kind: text.trim() ? 'PARTIAL' : 'UNREADABLE',
        reason: reason || result.readError || 'NO_EXTRACTABLE_TEXT_AFTER_OCR',
      })
      return broken ? { ...result, text: '' } : { ...result, text }
    })
    const chunks = planBookChunks(ordered)
    for (let index = 0; index < chunks.length; index++) {
      await store.upsertChunk({ ...chunks[index], index: input.existingChunks + index }, bookId, programId)
    }
    const donePage = pages[pages.length - 1]
    const phase: 'EXTRACT' | 'ANALYZE' = donePage >= input.totalPages ? 'ANALYZE' : 'EXTRACT'
    const totalChunks = input.existingChunks + chunks.length
    await store.saveProgress(jobId, donePage, input.totalPages, totalChunks, phase, issues, pages)
    return { pagesDone: donePage, totalPages: input.totalPages, totalChunks, phase }
  }
  const persistDecidedPrefix = async (): Promise<{ pagesDone: number; totalPages: number; totalChunks: number; phase: 'EXTRACT' | 'ANALYZE' }> => {
    const count = decidedPrefixLength()
    return count > 0
      ? persistPages(numbers.slice(0, count))
      : { pagesDone: input.pagesDone, totalPages: input.totalPages, totalChunks: input.existingChunks, phase: 'EXTRACT' }
  }
  // One-by-one recovery for a batch: every page is attempted on its own,
  // its outcome sealed, and a spent budget stops BEFORE the next page.
  const ocrBatchSolo = async (batch: number[]): Promise<'DONE' | 'STOP'> => {
    for (const page of batch) {
      if (input.deadlineMs - nowMs() < 25_000) return 'STOP'
      try {
        const single = await callOcr([page])
        const recovered = single.find((item) => item.page === page && item.text.trim())
        if (recovered && !looksLikeBrokenBookPageText(recovered.text)) pageMap.set(page, recovered)
        else if (recovered) ocrFailures.set(page, 'OCR_TEXT_FAILED_VERIFICATION')
        else ocrFailures.set(page, 'OCR_RETURNED_NO_TEXT')
      } catch (error) {
        if (bookModelRetryAt(error)) {
          await recordUndecidedSoloPages(batch, ocrSealed)
          await persistDecidedPrefix()
          throw error
        }
        ocrFailures.set(page, 'OCR_FAILED: ' + String(error instanceof Error ? error.message : error).slice(0, 120))
      }
      ocrSealed.add(page)
    }
    return 'DONE'
  }
  for (let offset = 0; offset < needsOcr.length; offset += 4) {
    const batch = needsOcr.slice(offset, offset + 4)
    // If the worker budget is nearly exhausted, stop BEFORE starting a
    // new OCR batch — but persist every page already decided in this
    // batch first, so the next run resumes where this one stopped
    // instead of re-reading (and re-paying for) the same pages.
    if (input.deadlineMs - nowMs() < 25_000) return persistDecidedPrefix()
    if (batch.some((page) => input.soloPages?.has(page))) {
      // A previous run's group call for these pages died with the budget
      // spent. Never repeat that group request — work the pages solo.
      if (await ocrBatchSolo(batch) === 'STOP') {
        await recordUndecidedSoloPages(batch, ocrSealed)
        return persistDecidedPrefix()
      }
      continue
    }
    try {
      const ocr = await callOcr(batch)
      for (const item of ocr) {
        if (!batch.includes(item.page)) continue
        // Injected OCR doubles bypass transcribeOnce: verify here too, so a
        // broken OCR answer is a failure for that page, never saved text.
        if (item.text.trim() && !looksLikeBrokenBookPageText(item.text)) pageMap.set(item.page, item)
        else if (item.text.trim()) ocrFailures.set(item.page, 'OCR_TEXT_FAILED_VERIFICATION')
      }
      for (const page of batch) if (!ocr.some((item) => item.page === page && item.text.trim())) ocrFailures.set(page, 'OCR_RETURNED_NO_TEXT')
      for (const page of batch) ocrSealed.add(page)
    } catch (error) {
      if (bookModelRetryAt(error)) {
        await persistDecidedPrefix()
        throw error
      }
      // The group call failed. If it also consumed the remaining budget,
      // solo recovery cannot even start now — record the batch as
      // solo-retry state so the NEXT run goes straight to single pages
      // instead of repeating the identical group request and stalling.
      if (input.deadlineMs - nowMs() < 25_000) {
        // Never report a resumable prefix if the recovery checkpoint could
        // not be saved: the next worker would repeat this exhausted group OCR.
        if (!store.saveOcrSoloPages) throw new Error('BOOK_OCR_SOLO_CHECKPOINT_UNAVAILABLE')
        for (const page of batch) soloRecorded.add(page)
        await store.saveOcrSoloPages(jobId, [...soloRecorded].sort((a, b) => a - b))
        return persistDecidedPrefix()
      }
      // A failure on one page of a four-page OCR call must not discard the
      // other three. Try each page, then preserve every remaining failure.
      if (await ocrBatchSolo(batch) === 'STOP') {
        await recordUndecidedSoloPages(batch, ocrSealed)
        return persistDecidedPrefix()
      }
    }
  }
  return persistPages(numbers)
}

/** Test-only seam: the extract step with injected pages/OCR/store, so the
 *  quality gate and the corrupt-text block can be exercised without a DB. */
export const __testExtractPdfBatchInnerForTests = extractPdfBatchInner

/** Test-only seam: the single OCR call, so its result verification can be
 *  exercised with a stubbed router instead of a live provider. */
export const __testTranscribeOnceForTests = transcribeOnce
export const __testTranscribeWithMetaForTests = transcribeWithMeta

// D0+D2.1: كل دفعة استخراج تُسجَّل كتشغيلة قراءة. بروفايل القراءة
// الفعّال يُحسم أولًا: بروفايل مرحلة صالح يقود نداءات OCR ويُختم به
// الصف؛ غيابه/تعطيله/فراغه/عدم صلاحيته يعيد التشغيلة للعام كما كانت
// قبل D2.1 بالضبط، مع تسجيل سبب الرجوع وfallbackUsed.
export async function extractPdfBatch(input: Parameters<typeof extractPdfBatchInner>[0]): ReturnType<typeof extractPdfBatchInner> {
  let overrides: StageRoutingOverrides | { kind: 'resolution-error' }
  try {
    overrides = buildStageRoutingOverrides(await resolveEffectiveStageProfile('READING'))
  } catch {
    overrides = { kind: 'resolution-error' }
  }
  const aiUsage: { provider: string | null; model: string | null; fallbackUsed: boolean; fallbackReason?: string; autoSelected?: boolean } = { provider: null, model: null, fallbackUsed: false }
  const isStage = overrides.kind === 'stage'
  let routing: { preferredModels: { provider: string; model: string }[]; preferredProviders: string[]; policy: string | null; allowGlobalFallback: boolean } | null = null
  let profileStamp: { profileId: string; profileVersion: string; policy: string | null; allowedModels: string[] } | undefined
  if (overrides.kind === 'stage') {
    routing = { preferredModels: overrides.preferredModels, preferredProviders: overrides.preferredProviders, policy: overrides.policy, allowGlobalFallback: overrides.allowGlobalFallback }
    profileStamp = {
      profileId: overrides.profileId,
      profileVersion: String(overrides.version),
      policy: overrides.policy,
      allowedModels: overrides.preferredModels.map((m) => `${m.provider}:${m.model}`),
    }
  }
  const detail: Record<string, unknown> = { profileKind: overrides.kind }
  if (overrides.kind === 'global') detail.fallbackReason = overrides.reason
  if (overrides.kind === 'invalid') { detail.profileInvalid = true; detail.invalidReason = overrides.reason }
  return withPipelineRun(
    { stage: 'READING', bookId: input.bookId, batchId: input.jobId, inputData: input.buffer, profileStamp, fallbackUsed: !isStage, liveState: aiUsage, detail },
    () => extractPdfBatchInner({ ...input, routing, aiUsage }),
    (r) => ({ provider: aiUsage.provider, model: aiUsage.model, outputCount: r.totalChunks, fallbackUsed: aiUsage.fallbackUsed || undefined, detail: { pagesDone: r.pagesDone, totalPages: r.totalPages, phase: r.phase, ...(aiUsage.fallbackUsed ? { fallbackReason: 'all-stage-models-failed' } : {}),
      // Step 5 telemetry: the chosen model + ranking reason, so an
      // admin can see why this model read the pages.
      ...(aiUsage.autoSelected && aiUsage.provider && aiUsage.model ? { autoSelection: { provider: aiUsage.provider, model: aiUsage.model, reason: 'auto-vision-ranking' } } : {}) } }),
  )
}

export async function runExtractStep(jobId: string, deadlineMs: number, claimedAt: Date) {
  const job = await db.bookReadJob.findUnique({ where: { id: jobId } })
  if (!job) throw new Error('BOOK_READ_JOB_NOT_FOUND')
  if (job.phase !== 'EXTRACT') return { pagesDone: job.pagesDone, totalPages: job.totalPages, totalChunks: job.totalChunks, phase: job.phase }
  const book = await db.book.findUnique({ where: { id: job.bookId } })
  if (!book) throw new Error('BOOK_NOT_FOUND')
  if (book.progressiveSourceKind === 'LINK') throw new Error('BOOK_PDF_REQUIRED')
  const stored = await getFileBufferFromStorageOrBase64({ provider: book.storageProvider, key: book.storageKey, url: book.fileUrl, data: book.data, mimeType: book.mimeType })
  if (!stored?.buffer?.length || !/^%PDF-/.test(stored.buffer.subarray(0, 5).toString())) throw new Error('BOOK_PDF_REQUIRED')
  const pdf = await PDFDocument.load(stored.buffer)
  const totalPages = pdf.getPageCount()
  if (job.pagesDone > totalPages) throw new Error('BOOK_PROGRESS_EXCEEDS_PDF')
  const store: ExtractStepStore = {
    upsertChunk: async (chunk, bookId, programId) => {
      await db.$transaction(async (tx) => {
        await assertBookReadLease(tx, jobId, claimedAt)
        const existing = await tx.bookChunk.findUnique({ where: { bookId_index: { bookId, index: chunk.index } }, select: { status: true, contentHash: true } })
        if (existing?.status === 'ANALYZED' && existing.contentHash === chunk.contentHash) return
        await tx.bookChunk.upsert({
          where: { bookId_index: { bookId, index: chunk.index } },
          create: { ...chunk, bookId, programId, status: 'EXTRACTED' },
          update: { ...chunk, status: 'EXTRACTED', attempts: 0, lastError: null },
        })
      })
    },
    saveProgress: async (id, pagesDone, totalPages, totalChunks, phase, issues = [], processedPages = []) => {
      await db.$transaction(async (tx) => {
        await assertBookReadLease(tx, id, claimedAt)
        const previous = await tx.bookReadJob.findUnique({ where: { id }, select: { lastError: true } })
        const lastError = mergeBookPageReadIssues(previous?.lastError, processedPages, issues)
        const saved = await tx.bookReadJob.updateMany({
          where: { id, status: 'RUNNING', startedAt: claimedAt, pagesDone: { lte: pagesDone } },
          data: { pagesDone, totalPages, totalChunks, phase, lastError },
        })
        if (!saved.count) throw new Error('BOOK_READ_PROGRESS_REGRESSION')
      })
    },
    saveOcrSoloPages: async (id, pages) => {
      await db.$transaction(async (tx) => {
        await assertBookReadLease(tx, id, claimedAt)
        const previous = await tx.bookReadJob.findUnique({ where: { id }, select: { lastError: true } })
        await tx.bookReadJob.update({ where: { id }, data: { lastError: withBookOcrSoloPages(previous?.lastError, pages) } })
      })
    },
  }
  return extractPdfBatch({ buffer: stored.buffer, bookId: job.bookId, programId: job.programId, jobId, pagesDone: job.pagesDone, totalPages, existingChunks: job.totalChunks, store, deadlineMs, soloPages: new Set(parseBookOcrSoloPages(job.lastError)) })
}
