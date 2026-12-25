import type { CampusAcademicParameters } from './campus-dialogue-academic-parameters'
import type { CampusActionRequest } from './campus-dialogue-actions'
import type { CampusCatalogParameters } from './campus-dialogue-catalog-parameters'
import type { CampusFinanceParameters } from './campus-dialogue-finance-parameters'
import type { CampusLibraryParameters } from './campus-dialogue-library-parameters'
import type { CampusReviewParameters } from './campus-dialogue-review-parameters'
import type { CampusResolvedServiceQualifier } from './campus-dialogue-service-qualifiers'
import type { CampusSharedUnderstanding } from './campus-shared-understanding'
import { planCampusOrderedRequest } from './campus-ordered-request'
import type { CampusReadBinding } from './campus-read-binding'
import type { CampusContext } from './campus-context'
import type { Question } from './campus-talk'
import type { CampusToolName } from './campus-agent'
import type { CampusRequestSegment } from './campus-request-plan'

// The shared model chooses the conversation mode. Tool text is evidence of
// the current request, not an identifier or authorization credential.
export type CampusNoReadTurn = { mode: 'conversation' | 'clarification'; reply: string }

const normalizeArabicClaim = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ً-ْـٰ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Checks a zero-record model prose reply (never user input) for ungrounded
 * account, payment, acceptance, membership, academic-start, dues, or absence
 * assertions in Arabic or English even when no digits are present. Used on the
 * final post-review response so pass 2 semantic review still gets the chance
 * to redirect a draft to tools.
 */
export function hasUnsupportedNoReadClaim(reply: string): boolean {
  const n = normalizeArabicClaim(reply)
  const en = reply.normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()

  // 1. Membership / status copula & transition (AR + EN)
  if (
    /(?:^|[\s،,.!?؛;—–:])(?:اصبحت|صرت|بقيت|تعتبر|تعد|انت|حضرتك|حسابك)(?:\s+(?:الان|حاليا|رسميا))?\s+(?:(?:من\s+(?:طلاب|المقبولين|المسجلين|المقيدين|الخريجين))|(?:طالب[هة]?|متقدم[هة]?|مسجل[هة]?|مقيد[هة]?|خريج[هة]?|مشرف|موظف)(?:\s+(?:مقبول|مرفوض|معتمد|نشط|فعال|موقوف|مقيد|خريج|منتهي|منتظر|مؤكد|غير\s+مؤكد|معف[يى]|رسمي[ا]?))?|(?:مقبول|مرفوض|معتمد|نشط|فعال|موقوف|منتظر|مؤكد|غير\s+مؤكد|معف[يى]|رسمي[ا]?))/u.test(
      n,
    )
  ) {
    return true
  }
  if (
    /\b(?:you(?:'re| are| have become|'ve become| have been|'ve been| became))\s+(?:now\s+)?(?:officially\s+)?(?:a\s+|an\s+)?(?:student|enrolled|admitted|accepted|approved|rejected|active|suspended|graduated|registered|cleared|waived|eligible|verified|exempt)\b/.test(
      en,
    ) ||
    /\byour\s+(?:account|application|admission|request|file|invoice|bill|payment|tuition|balance|installment|appeal|extension|grade|score|result|certificate|enrollment|exam|assignment|cohort|record|status|waiver|scholarship|refund)\s+(?:is|was|has been|'s|are|were|have been|shows|appears)\b/.test(
      en,
    )
  ) {
    return true
  }

  // 2. Performed official action / state transition (AR + EN)
  if (
    /(?:^|[\s،,.!?؛;—–:])(?:تم|قد\s+تم|خلصنا|انجزنا|انهينا|سجلنا|اعتمدنا|وافقنا|رفضنا|قبلنا|اصدرنا|فعلنا|اغلقنا|فتحنا|سددنا|دفعنا)\s+(?:لك\s+|عليك\s+|عنك\s+)?(?:ال)?(?:سداد|دفع|طلب|قبول|رفض|اعتماد|تسجيل|تفعيل|تقديم|تمديد|تقسيط|اعفاء|تحويل|فتح|اغلاق|حذف|مراجعه|استرداد|اصدار|حجز|توصيه|امتحان)/u.test(
      n,
    ) ||
    /(?:تم|قد\s+تم|سبق)\s+(?:بدء|تفعيل|انطلاق)\s+(?:ال)?(?:دراسه|دفعه|فصل|برنامج|حساب)/u.test(n) ||
    /\b(?:we(?:'ve| have)|it\s+has|this\s+has|has|have|was|were)\s+(?:already\s+)?(?:approved|accepted|rejected|paid|settled|waived|enrolled|activated|issued|submitted|processed|verified|confirmed|closed|completed|recorded)\b/.test(
      en,
    )
  ) {
    return true
  }

  // 3. Personal record predication & obligation/absence claims (AR + EN)
  const statusAdj =
    '(?:مقبول[هة]?|مرفوض[هة]?|معتمد[هة]?|موافق(?:\\s+عليه[ا]?)?|جاهز[هة]?|مصدر[هة]?|صادر[هة]?|مدفوع[هة]?|مسدد[هة]?|معف[يى](?:[هة])?|معلق[هة]?|مغلق[هة]?|مفتوح[هة]?|مؤرشف[هة]?|ملغ[يى](?:[هة])?|قيد\\s+(?:المراجعه|الدراسه|التصحيح|التنفيذ)|بانتظار\\s+\\S+|خالص[هة]?|مكتمل[هة]?|صفر|خال(?:يه)?|مدين|غير\\s+(?:مدفوع|مسدد|مقبول|معتمد|مكتمل|متاح|موجود)[هة]?)'
  const recordNoun =
    '(?:طلبك|ملفك|تقديمك|التماسك|اعتراضك|تمديدك|تقسيطك|اعفاؤ?ك|اعفائك|اثباتك|ايصالك|بحثك|رسالتك|شهادتك|حجزك|توصيتك|تذكرتك|استردادك|فاتورتك|رسومك|دفعتك|رصيدك|قسطك|اقساطك|مستحقاتك|حسابك(?:\\s+المالي)?|درجتك|علامتك|نتيجتك)'
  if (
    new RegExp(
      `${recordNoun}(?:\\s+(?:ال\\S+))?\\s+(?:صار|صارت|اصبح|اصبحت|هو|هي|تم|الان|حاليا|بالسجل|في\\s+السجل)?\\s*${statusAdj}`,
      'u',
    ).test(n) ||
    /(?:دراستك|دفعتك|فصلك|دورتك|برنامجك|محاضراتك|اختبارك|امتحانك)\s+(?:بدا|بدات|يبدا|تبدا|انطلق|انطلقت|تفعل|تفعلت|مفعل|مفعله|نشط|نشطه|انتهي|انتهت|منتهي|منتهيه|مغلق|مغلقه|مفتوح|مفتوحه|جاهز|جاهزه|متاح|متاحه)/u.test(
      n,
    ) ||
    /(?:ما\s*(?:في|عندك|عليك|لك)|لا\s*(?:يوجد|توجد|تظهر|تظهر\s+لك)|ليس\s*(?:عليك|عندك|لك)|بدون)\s+(?:اي\s+|ايه\s+)?(?:عليك\s+|عندك\s+|لك\s+)?(?:مستحقات|رسوم|فواتير|مبالغ|ديون|اقساط|دفعات|طلبات|التماسات|اعتراضات|امتحانات|واجبات|شهادات|محاضرات|مواعيد|تذاكر|شكاو[يى]|قضايا|حجوزات|توصيات|مخالفات)/u.test(
      n,
    ) ||
    /(?:عليك|باقي\s+عليك|متبقي\s+عليك|مطلوب\s+منك)\s+(?:رسوم|مبلغ|فاتوره|قسط|دفعه|دفع|سداد|مستحقات|واجبات|امتحانات|مستندات|وثائق)/u.test(n) ||
    /(?:مقبول|مرفوض|معتمد|مسدد|مدفوع|معفي|منفذ)\s+(?:رسميا|بالسجل|في\s+السجل|في\s+النظام)/u.test(n) ||
    /لا\s+حاج[هة]\s+(?:للدفع|لاعاده\s+الدفع|لاي\s+اجراء|لتقديم|لرفع)/u.test(n) ||
    /\b(?:no|zero|don't have any|do not have any|haven't got any|have no)\s+(?:unpaid|pending|open|outstanding|remaining|due)?\s*(?:balance|dues|fees?|invoices?|bills?|payments?|installments?|applications?|appeals?|exams?|assignments?|records?|obligations?)\b/.test(
      en,
    ) ||
    /\b(?:nothing|no amount|no fee)\s+(?:is\s+)?(?:due|owed|remaining|payable)\b/.test(en) ||
    /\bno need to (?:pay|resubmit|reapply)\b/.test(en)
  ) {
    return true
  }

  // 4. Presupposition subordinator (AR + EN)
  if (
    /(?:بما\s+ان|بعد|طالما|كون|نظرا\s+ل)\s*(?:ان\s+)?(?:قبول|اعتماد|سداد|دفع|تفعيل|تخرج|رفض|اعفاء|طلبك|فاتورتك|اصبحت)/u.test(n) ||
    /\b(?:since|now that|because|after)\s+(?:your\s+)?(?:application|request|invoice|payment|enrollment|account|you)\b.{0,45}\b(?:approved|accepted|paid|settled|enrolled|active|waived|rejected|graduated|verified)\b/.test(
      en,
    )
  ) {
    return true
  }

  // 5. Congratulatory status implication (AR + EN)
  if (
    /(?:مبروك|نهنئك|تهانينا).{0,25}(?:قبول|تخرج|شهاد|اعتماد|نجاح|اجتياز)/u.test(n) ||
    /\bcongratulations?\b.{0,30}\b(?:accept|admit|approv|enroll|graduat|pass|certif)\w*/.test(en)
  ) {
    return true
  }

  return false
}

const NEUTRAL_AR_CLARIFICATION_OPENERS = new Set([
  'اهلا',
  'مرحبا',
  'عفوا',
  'عذرا',
  'لو سمحت',
  'تفضل',
  'تمام',
  'حاضر',
  'طيب',
  'بالتاكيد',
  'بكل سرور',
  'اكيد',
  'ممكن توضح',
  'ممكن تحدد',
  'للتاكد',
  'للدقه',
  'لتوضيح سؤالك',
  'لتحديد قصدك',
  'قبل ما اتحقق',
  'حتي اتحقق بدقه',
  'حتي اقدر اساعدك',
  'حتي اساعدك',
])

const NEUTRAL_EN_CLARIFICATION_OPENERS = new Set([
  'hi',
  'hello',
  'sorry',
  'excuse me',
  'sure',
  'certainly',
  'of course',
  'please',
  'okay',
  'ok',
  'to clarify',
  'just to clarify',
  'to be sure',
  'before i check',
])

/**
 * Checks whether a zero-record `mode: 'clarification'` draft smuggles a
 * declarative claim or status premise before or inside its question.
 */
export function hasDisguisedClarificationAssertion(reply: string): boolean {
  if (hasUnsupportedNoReadClaim(reply)) return true
  const trimmed = reply.normalize('NFKC').trim()
  const body = trimmed.replace(/[؟?]+$/u, '').trim()
  if (!body) return true
  // A declarative sentence terminated before the final question is not a pure clarification.
  if (/[.!؛;\n]/u.test(body)) return true
  const separatorMatch = body.match(/^(.*?)[،,—–:]/u)
  if (!separatorMatch) return false
  const leading = separatorMatch[1].trim()
  if (!leading) return false
  const normAr = normalizeArabicClaim(leading).replace(/[.!،,:;—–]+$/u, '').trim()
  const normEn = leading.replace(/[’‘]/g, "'").replace(/[.!,:;—–]+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
  return !NEUTRAL_AR_CLARIFICATION_OPENERS.has(normAr) && !NEUTRAL_EN_CLARIFICATION_OPENERS.has(normEn)
}

export function safeCampusNoReadTurn(
  value: unknown,
  options?: { final?: boolean },
): CampusNoReadTurn | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  if (
    Object.keys(v).some(k => !['mode', 'reply'].includes(k)) ||
    (v.mode !== 'conversation' && v.mode !== 'clarification') ||
    typeof v.reply !== 'string'
  ) {
    return undefined
  }
  const reply = v.reply.trim().normalize('NFKC')
  // This path has no facts. Do not deliver numeric/credential/link or
  // action assertions. A clarification may mention a service as a question.
  if (
    !reply ||
    reply.length > 450 ||
    /\p{N}|https?:|www\.|@|[<>]|\{\{|\b(?:password|token|secret)\b/iu.test(reply) ||
    /(?:تم (?:تسجيل|تقديم|اعتماد|تحويل|سداد|فتح|حذف|اغلاق|إغلاق|قبول|رفض)|(?:كلمة السر|كلمة المرور)\s*[:=]|(?:رصيدك|درجتك|موعدك|فاتورتك)\s*(?:هو|هي|:))/u.test(
      reply,
    )
  ) {
    return undefined
  }
  if (v.mode === 'clarification' && !/[؟?]$/.test(reply)) return undefined
  if (options?.final && v.mode === 'conversation' && hasUnsupportedNoReadClaim(reply)) {
    return undefined
  }
  if (options?.final && v.mode === 'clarification' && hasDisguisedClarificationAssertion(reply)) {
    return undefined
  }
  return { mode: v.mode, reply }
}

const normalized = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ً-ْـٰ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()

// Same-turn anchoring that tolerates only orthographic drift (punctuation,
// spacing, alef-maqsura/yaa, hamza-on-carrier and digit shapes). The text must
// still occur in order inside the student's own sentence, so a model can never
// introduce words or reorder clauses; a paraphrase still fails closed.
const foldGlyph = (ch: string) => {
  const map: Record<string, string> = { 'ى': 'ي', 'ئ': 'ي', 'ؤ': 'و', 'ء': '' }
  const digit = '٠١٢٣٤٥٦٧٨٩'.indexOf(ch)
  if (digit >= 0) return String(digit)
  const folded = map[ch] ?? ch
  return /[\p{L}\p{N}]/u.test(folded) ? folded.toLowerCase() : ''
}
export function locateDecisionSpan(question: string, needle: string, cursor: number): { start: number; end: number } | undefined {
  if (needle.length < 2 && needle !== question) return undefined
  const exact = question.indexOf(needle, cursor)
  if (exact >= 0) return { start: exact, end: exact + needle.length }
  const positions: number[] = []
  let compact = ''
  for (let i = cursor; i < question.length; i++) {
    const glyph = foldGlyph(question[i])
    if (!glyph) continue
    for (const unit of glyph) { compact += unit; positions.push(i) }
  }
  let target = ''
  for (const ch of needle) target += foldGlyph(ch)
  if (target.length < 2) return undefined
  const at = compact.indexOf(target)
  if (at < 0) return undefined
  return { start: positions[at], end: positions[at + target.length - 1] + 1 }
}

// Model-authored segmentation, not an intent regex. Exact substrings are
// checked solely to keep every source operation tied to the current turn.
// The existing planner continues to own scope resolution and registry tokens.
export function planCampusDialogueTools(
  query: Question,
  context: CampusContext,
  binding: CampusReadBinding | undefined,
  deadlineMs: number,
  previous: string | undefined,
  understanding: CampusSharedUnderstanding,
) {
  const decisions = understanding.clauseDecisions
  if (!decisions.length || decisions.length > 12 || !binding) return undefined
  const question = normalized(query.question)
  const segments: CampusRequestSegment[] = []
  const indexSelectionLists = new Map<number, CampusToolName[]>()
  const indexToolFields = new Map<string, string>()
  const indexToolScopes = new Map<string, 'account' | 'programme' | 'public'>()
  const indexToolParameters = new Map<string, CampusFinanceParameters>()
  const indexToolReviewParameters = new Map<string, CampusReviewParameters>()
  const indexToolLibraryParameters = new Map<string, CampusLibraryParameters>()
  const indexToolCatalogParameters = new Map<string, CampusCatalogParameters>()
  const indexToolAcademicParameters = new Map<string, CampusAcademicParameters>()
  const indexActions = new Map<number, CampusActionRequest>()
  const indexToolQualifiers = new Map<string, CampusResolvedServiceQualifier>()
  const modelOrdinals = new Map<number, readonly number[]>()
  const aiIndexSelections = new Set<number>()
  const indexBlocked = new Map<number, 'excluded' | 'clarify'>()
  let cursor = 0
  for (const [i, decision] of decisions.entries()) {
    const needle = decisions.length === 1 ? question : normalized(decision.text)
    const span = needle ? locateDecisionSpan(question, needle, cursor) : undefined
    if (!span) return undefined
    const { start, end } = span
    cursor = end
    const key = i + 1
    if (decision.action) {
      segments.push({ index: i, start, end, state: 'resolved', topic: 'action', operation: 'campus.action', evidence: ['model-turn'] })
      indexActions.set(key, decision.action)
      indexToolScopes.set(key + ':campus.action', decision.action.scope)
      aiIndexSelections.add(key)
    } else if (decision.service) {
      segments.push({
        index: i,
        start,
        end,
        state: 'resolved',
        topic: decision.service.split('.')[0],
        operation: decision.service,
        evidence: ['model-turn'],
      })
      indexSelectionLists.set(key, [decision.service])
      aiIndexSelections.add(key)
      if (decision.parameters) indexToolParameters.set(key + ':' + decision.service, decision.parameters)
      if (decision.reviewParameters) indexToolReviewParameters.set(key + ':' + decision.service, decision.reviewParameters)
      if (decision.libraryParameters) indexToolLibraryParameters.set(key + ':' + decision.service, decision.libraryParameters)
      if (decision.catalogParameters) indexToolCatalogParameters.set(key + ':' + decision.service, decision.catalogParameters)
      if (decision.academicParameters) indexToolAcademicParameters.set(key + ':' + decision.service, decision.academicParameters)
      if (decision.qualifier) indexToolQualifiers.set(key + ':' + decision.service, decision.qualifier)
      if (decision.scope) indexToolScopes.set(key + ':' + decision.service, decision.scope)
      if (decision.ordinal !== undefined || decision.ordinals) {
        modelOrdinals.set(key, decision.ordinals ?? [decision.ordinal!])
      }
      if (decision.field) indexToolFields.set(key + ':' + decision.service, decision.field)
    } else {
      segments.push({ index: i, start, end, state: decision.blocked ?? 'clarify', evidence: ['model-turn'] })
      indexBlocked.set(key, decision.blocked ?? 'clarify')
    }
  }
  const plan = planCampusOrderedRequest(query, context, binding, deadlineMs, previous, {
    verifiedSegments: segments,
    indexSelectionLists,
    indexToolFields,
    indexToolScopes,
    aiIndexSelections,
    indexBlocked,
    modelOrdinals,
    indexToolQualifiers,
    indexToolParameters,
    indexToolReviewParameters,
    indexToolLibraryParameters,
    indexToolCatalogParameters,
    indexToolAcademicParameters,
    indexActions,
  })
  if (!plan || plan.overflow) return plan
  // A canonical planner may clarify or deny; it may not substitute or
  // broaden a model request. Every executable operation is checked again.
  // Identical repeated clauses share one deduplicated invocation key, so
  // compare closed structured objects by value instead of reference.
  const sameValue = (a: unknown, b: unknown) =>
    a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b))
  const valid =
    plan.clauses.length === decisions.length &&
    plan.clauses.every((clause, i) => {
      const choice = decisions[i]
      if (normalized(plan.work[i]?.text.original ?? '') !== question.slice(segments[i].start, segments[i].end)) {
        return false
      }
      if (choice.action) {
        return (
          (clause.operations.length === 0 || clause.operations.length === 1) &&
          clause.operations.every(operation => {
            const invoke = plan.invocations.get(JSON.stringify(operation))
            const scope = plan.registry.verified(operation.scope)
            return (
              operation.tool === 'campus.action' &&
              sameValue(invoke?.actionRequest, choice.action) &&
              !!scope &&
              scope.kind === choice.action!.scope
            )
          })
        )
      }
      const ordinals = choice.ordinals ?? (choice.ordinal !== undefined ? [choice.ordinal] : [undefined])
      return (
        (clause.operations.length === 0 || clause.operations.length === ordinals.length) &&
        clause.operations.every((operation, position) => {
          const invoke = plan.invocations.get(JSON.stringify(operation))
          const scope = plan.registry.verified(operation.scope)
          return (
            !!choice.service &&
            operation.tool === choice.service &&
            invoke?.tool.name === choice.service &&
            operation.ordinal === ordinals[position] &&
            invoke?.field === choice.field &&
            sameValue(invoke?.qualifier, choice.qualifier) &&
            sameValue(invoke?.parameters, choice.parameters) &&
            sameValue(invoke?.reviewParameters, choice.reviewParameters) &&
            sameValue(invoke?.libraryParameters, choice.libraryParameters) &&
            sameValue(invoke?.catalogParameters, choice.catalogParameters) &&
            sameValue(invoke?.academicParameters, choice.academicParameters) &&
            !!scope &&
            (!choice.scope || scope.kind === choice.scope)
          )
        })
      )
    })
  if (!valid) {
    plan.registry.dispose()
    return undefined
  }
  return plan
}
