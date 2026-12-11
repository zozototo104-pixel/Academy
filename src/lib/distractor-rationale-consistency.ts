export const DISTRACTOR_RATIONALE_CONSISTENCY_RULE =
  'قاعدة اتساق إلزامية: كل distractorRationale يجب أن يشرح لماذا الخيار الخاطئ خاطئ دون أن يناقض الإجابة الصحيحة أبدًا؛ في أسئلة صح/خطأ، إذا كانت الإجابة الصحيحة «صح» فيجب أن يؤكد سبب عكس الإجابة أن العبارة صحيحة وفق الدليل وأن اختيار «خطأ» غير صحيح ولا يصف العبارة أبدًا بأنها خاطئة، والعكس تمامًا إذا كانت الإجابة الصحيحة «خطأ».'

export type DistractorRationaleInput =
  | string
  | null
  | undefined
  | ReadonlyArray<string | { optionIndex?: number; index?: number; option?: string; reason?: string } | null | undefined>

export type DistractorCheckQuestion = {
  id?: string
  order?: number
  type?: string | null
  options?: string | ReadonlyArray<string> | null
  correct?: string | number | null
  correctAnswer?: string | number | null
  distractorRationales?: DistractorRationaleInput
  reviewNotes?: string | null
  verifierReason?: string | null
}

export type DistractorConsistencyResult = {
  ok: boolean
  reasons: string[]
}

type NormalizedEntry = {
  optionIndex: number | null
  option: string | null
  reason: string
}

function normalizeArabicText(value: string): string {
  return value
    .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseOptionsArray(raw: string | ReadonlyArray<string> | null | undefined): string[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.map((item) => String(item ?? '').trim()).filter(Boolean)
  if (typeof raw !== 'string') return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map((item) => String(item ?? '').trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

export function normalizeDistractorRationaleEntries(raw: DistractorRationaleInput): NormalizedEntry[] {
  if (!raw) return []
  let items: ReadonlyArray<unknown>
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      const parsed = JSON.parse(trimmed)
      if (!Array.isArray(parsed)) return []
      items = parsed
    } catch {
      return []
    }
  } else if (Array.isArray(raw)) {
    items = raw
  } else {
    return []
  }

  const out: NormalizedEntry[] = []
  for (const item of items) {
    if (typeof item === 'string') {
      const reason = item.replace(/\s+/g, ' ').trim()
      if (reason) out.push({ optionIndex: null, option: null, reason })
    } else if (item && typeof item === 'object') {
      const rec = item as { optionIndex?: unknown; index?: unknown; option?: unknown; reason?: unknown }
      const reason = String(rec.reason ?? '').replace(/\s+/g, ' ').trim()
      if (!reason) continue
      const rawIndex = rec.optionIndex ?? rec.index
      const parsedIndex = rawIndex != null && Number.isInteger(Number(rawIndex)) ? Number(rawIndex) : null
      const option = rec.option != null ? String(rec.option).replace(/\s+/g, ' ').trim() : null
      out.push({ optionIndex: parsedIndex, option, reason })
    }
  }
  return out
}

function resolveTrueFalseAnswer(
  correctRaw: string | number | null | undefined,
  options: readonly string[],
): 'TRUE' | 'FALSE' | null {
  if (correctRaw == null) return null
  const text = normalizeArabicText(String(correctRaw))
  if (!text) return null
  if (text === 'صح' || text === 'صحيح' || text === 'صحيحه' || text === 'true') return 'TRUE'
  if (text === 'خطا' || text === 'خاطئ' || text === 'خاطئه' || text === 'false') return 'FALSE'
  if (/^\d+$/.test(text)) {
    const idx = Number(text)
    const matchedOption = options[idx] ? normalizeArabicText(options[idx]) : ''
    if (matchedOption.includes('صح')) return 'TRUE'
    if (matchedOption.includes('خطا') || matchedOption.includes('خاط')) return 'FALSE'
    if (idx === 0) return 'TRUE'
    if (idx === 1) return 'FALSE'
  }
  return null
}

function extractVerifierDistractorReason(reviewNotes?: string | null, verifierReason?: string | null): string | null {
  const candidates: string[] = []
  if (verifierReason) candidates.push(String(verifierReason))
  if (reviewNotes) {
    try {
      const parsed = JSON.parse(reviewNotes) as { verifier?: { reason?: unknown }; distractorContradiction?: unknown }
      if (typeof parsed?.distractorContradiction === 'string') candidates.push(parsed.distractorContradiction)
      if (typeof parsed?.verifier?.reason === 'string') candidates.push(parsed.verifier.reason)
    } catch {
      candidates.push(reviewNotes)
    }
  }
  for (const raw of candidates) {
    const cleaned = raw.replace(/\s+/g, ' ').trim()
    if (!cleaned) continue
    const norm = normalizeArabicText(cleaned)
    if (
      norm.includes('تناقض في تبرير')
      || norm.includes('تبرير المشتت')
      || norm.includes('تبرير الخيار الخاطئ')
      || norm.includes('تبرير الخيارات الخاطئه')
      || norm.includes('distractorrationale')
    ) {
      return cleaned
    }
  }
  return null
}

export function detectDistractorRationaleContradictions(question: DistractorCheckQuestion): DistractorConsistencyResult {
  const reasons: string[] = []
  const type = String(question.type || '').trim().toUpperCase()
  const options = parseOptionsArray(question.options)
  const correctRaw = question.correctAnswer ?? question.correct
  const entries = normalizeDistractorRationaleEntries(question.distractorRationales)

  if (type === 'TF') {
    const truth = resolveTrueFalseAnswer(correctRaw, options)
    for (const entry of entries) {
      const norm = normalizeArabicText(entry.reason)
      if (truth === 'TRUE') {
        const claimsStatementFalse =
          /(?:^|[\s،؛:.\-–—])(?:العباره|الجمله|الادعاء|القول|التصريح)\s+(?:خاطئه|خاطئ|غير صحيحه|غير صحيح|ليست صحيحه|ليس صحيحا|ليس صحيح|غير دقيقه وخاطئه)/.test(norm)
          || /لا يصح اعتبار العباره صحيحه/.test(norm)
        const callsTrueOptionWrong =
          /(?:اختيار|خيار|الاجابه|اجابه)\s*[«"'(]?\s*(?:بـ\s*)?صح\s*[»"')]*\s+(?:غير صحيح|غير صحيحه|خاطئ|خاطئه)/.test(norm)
        if (claimsStatementFalse || callsTrueOptionWrong) {
          reasons.push('في سؤال صح/خطأ إجابته الصحيحة «صح»، وصف تبرير المشتت العبارة أو اختيار «صح» بأنه خاطئ بما يناقض الإجابة الصحيحة.')
        }
      } else if (truth === 'FALSE') {
        const claimsStatementTrue =
          /(?:^|[\s،؛:.\-–—])(?:العباره|الجمله|الادعاء|القول|التصريح)\s+(?:صحيحه|صحيح)(?:\s|$|[،؛:.\-–—])/.test(norm)
          && !/(?:ليست|ليس|غير|لا تعد|لا تعتبر|القول بان|ادعاء ان|الزعم بان|افتراض ان|تعد|يعد)\s+(?:العباره|الجمله|الادعاء|القول|التصريح)\s+(?:صحيحه|صحيح)/.test(norm)
        const callsFalseOptionWrong =
          /(?:اختيار|خيار|الاجابه|اجابه)\s*[«"'(]?\s*(?:بـ\s*)?خطا\s*[»"')]*\s+(?:غير صحيح|غير صحيحه|خاطئ|خاطئه)/.test(norm)
        if (claimsStatementTrue || callsFalseOptionWrong) {
          reasons.push('في سؤال صح/خطأ إجابته الصحيحة «خطأ»، وصف تبرير المشتت العبارة بأنها صحيحة أو اختيار «خطأ» بأنه غير صحيح بما يناقض الإجابة الصحيحة.')
        }
      }
    }
  } else if (type === 'MCQ') {
    const correctIndex = correctRaw != null && /^\d+$/.test(String(correctRaw).trim()) ? Number(String(correctRaw).trim()) : null
    for (const entry of entries) {
      if (correctIndex !== null && entry.optionIndex === correctIndex) {
        reasons.push(`تبرير المشتتات يعلّل خطأ الخيار الصحيح نفسه (الخيار رقم ${correctIndex + 1}) بما يناقض مفتاح التصحيح.`)
      }
      const norm = normalizeArabicText(entry.reason)
      if (/(?:الاجابه الصحيحه|الخيار الصحيح)\s+(?:خاطئه|خاطئ|غير صحيحه|غير صحيح)/.test(norm)) {
        reasons.push('تبرير المشتتات يصف الإجابة الصحيحة أو الخيار الصحيح بأنه خاطئ بما يناقض مفتاح التصحيح.')
      }
    }
  }

  const verifierNote = extractVerifierDistractorReason(question.reviewNotes, question.verifierReason)
  if (verifierNote) reasons.push(verifierNote)

  const uniqueReasons = [...new Set(reasons)]
  return { ok: uniqueReasons.length === 0, reasons: uniqueReasons }
}

export function detectExamDistractorRationaleContradictions(
  questions: ReadonlyArray<DistractorCheckQuestion>,
): { ok: boolean; details: string[]; byQuestionId: Record<string, string[]> } {
  const details: string[] = []
  const byQuestionId: Record<string, string[]> = {}
  for (const question of questions) {
    const check = detectDistractorRationaleContradictions(question)
    if (!check.ok) {
      if (question.id) byQuestionId[question.id] = check.reasons
      const prefix = question.order != null ? `السؤال ${question.order}: ` : ''
      for (const reason of check.reasons) details.push(`${prefix}${reason}`)
    }
  }
  return { ok: details.length === 0, details, byQuestionId }
}

export type SafeSerializeResult =
  | { ok: true; value: string | null }
  | { ok: false; error: string }

/**
 * Serializes distractorRationales without ever slicing serialized JSON.
 * Either returns a valid complete JSON string (or null when empty) or rejects
 * over-limit input explicitly so rationales never silently disappear.
 */
export function serializeDistractorRationalesSafe(
  raw: unknown,
  options: { maxItems?: number; maxItemLength?: number; maxSerializedLength?: number } = {},
): SafeSerializeResult {
  const maxItems = options.maxItems ?? 6
  const maxItemLength = options.maxItemLength ?? 800
  const maxSerializedLength = options.maxSerializedLength ?? 4000
  if (raw === null) return { ok: true, value: null }

  let list: unknown[]
  if (Array.isArray(raw)) {
    list = raw
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return { ok: true, value: null }
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) list = parsed
      else return { ok: false, error: 'صيغة تبريرات الخيارات الخاطئة غير صالحة؛ يجب أن تكون قائمة نصوص أو عناصر تبرير.' }
    } catch {
      list = [trimmed]
    }
  } else {
    return { ok: false, error: 'صيغة تبريرات الخيارات الخاطئة غير صالحة.' }
  }

  const cleaned: Array<string | { optionIndex?: number; option?: string; reason: string }> = []
  for (const entry of list) {
    if (typeof entry === 'string') {
      const reason = entry.replace(/\s+/g, ' ').trim()
      if (!reason) continue
      if (reason.length > maxItemLength) {
        return { ok: false, error: `تبرير أحد الخيارات أطول من الحد المسموح (${maxItemLength} حرفًا). اختصر الصياغة قبل الحفظ.` }
      }
      cleaned.push(reason)
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>
      const reason = String(rec.reason ?? '').replace(/\s+/g, ' ').trim()
      if (!reason) continue
      if (reason.length > maxItemLength) {
        return { ok: false, error: `تبرير أحد الخيارات أطول من الحد المسموح (${maxItemLength} حرفًا). اختصر الصياغة قبل الحفظ.` }
      }
      const out: { optionIndex?: number; option?: string; reason: string } = { reason }
      if (rec.optionIndex !== undefined && Number.isInteger(Number(rec.optionIndex))) out.optionIndex = Number(rec.optionIndex)
      if (rec.option !== undefined) {
        const optionText = String(rec.option).replace(/\s+/g, ' ').trim()
        if (optionText) out.option = optionText.slice(0, 260)
      }
      cleaned.push(out)
    }
  }

  if (cleaned.length > maxItems) {
    return { ok: false, error: `عدد تبريرات الخيارات الخاطئة (${cleaned.length}) يتجاوز الحد الأقصى (${maxItems}).` }
  }
  if (!cleaned.length) return { ok: true, value: null }

  const serialized = JSON.stringify(cleaned)
  if (serialized.length > maxSerializedLength) {
    return {
      ok: false,
      error: `مجموع تبريرات الخيارات الخاطئة أطول من الحد المسموح للحفظ (${maxSerializedLength} حرفًا بعد الترميز). اختصر الصياغة دون بتر.`,
    }
  }
  return { ok: true, value: serialized }
}

