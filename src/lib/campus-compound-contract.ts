import type { CampusToolName } from './campus-agent'
import {
  CAMPUS_OFFICIAL_ACTION_KINDS,
  campusActionSupportedScopes,
  isCampusPublicAction,
  parseCampusActionRequest,
  type CampusActionRequest,
  type CampusAdminCampusSection,
  type CampusOfficialActionKind,
  type CampusSupervisorDeskSection,
} from './campus-dialogue-actions'
import { campusAdminCountFields, mentionsCampusRequests } from './campus-admin-fields'
import { campusDirectorInquiry, campusFinanceFocus } from './campus-intents'
import { campusIsRefusal, campusRequestPlan, type CampusRequestOperation } from './campus-request-plan'
import { campusStudentReviewTarget } from './campus-review-target'
import { projectCampusLanguage, type CampusLanguageSymbol } from './campus-semantic-language'
import { campusSupervisorCountFields } from './campus-supervisor-fields'
import { locateDecisionSpan } from './campus-dialogue-turn'

/**
 * Independent compound-dialogue verification contract.
 *
 * Veto-only: this module NEVER invents a service, action, program, identity,
 * number, or link, and NEVER writes to any database. It verifies:
 *  1. Span anchoring, word boundaries, non-overlap independence, and canonical
 *     user-order alignment across multi-clause decisions.
 *  2. Prefix-negation / anti-slicing refusal protection and explicit
 *     foreign-owner isolation on private clauses.
 *  3. Independent clause-meaning vs. proposed service/action compatibility
 *     (cross-domain swap veto, action-on-pure-read veto, subtype & section
 *     precision veto, and duplicate-action suppression).
 */

export type CampusCompoundClarifyReason =
  | 'unresolved_condition'
  | 'action_on_pure_read'
  | 'action_domain_mismatch'
  | 'action_subtype_mismatch'
  | 'action_section_mismatch'
  | 'duplicate_action'
  | 'overlapping_clauses'
  | 'service_topic_mismatch'

const COMPOUND_CLARIFY_MESSAGES: Readonly<Record<CampusCompoundClarifyReason, string>> = {
  unresolved_condition:
    'يرتبط هذا الجزء بشرط غير محسوم بعد، فلم أفتح الخدمة ولم أخمن نتيجته؛ وضّح هل تريد التحقق من الشرط أولًا أم تنفيذ الطلب مباشرة.',
  action_on_pure_read:
    'صياغة هذا الجزء سؤال استعلامي لا طلب فتح خدمة، فلم أفتح أي صفحة؛ وضّح هل تريد المعلومة من السجل أم فتح الخدمة الرسمية.',
  action_domain_mismatch:
    'لم تتطابق الخدمة المقترحة مع موضوع هذا الجزء، فلم أفتح أي صفحة؛ حدّد الخدمة التي تقصدها بوضوح.',
  action_subtype_mismatch:
    'لم يتطابق نوع الطلب المقترح مع تفاصيل هذا الجزء، فلم أفتح الخدمة؛ حدّد نوع الطلب الرسمي المقصود بدقة.',
  action_section_mismatch:
    'لم تتطابق وجهة القسم المقترحة مع نص هذا الجزء، فلم أفتح القسم؛ حدّد القسم الرسمي المقصود بالاسم.',
  duplicate_action:
    'تكرّر طلب فتح الخدمة نفسها في هذا الجزء؛ أكّد الوجهة الواحدة التي تريد فتحها.',
  overlapping_clauses:
    'تداخلت بنود هذا السؤال فتعذّر فصلها بصورة مؤكدة، فلم أقرأ أي سجل؛ اكتب كل طلب على حدة.',
  service_topic_mismatch:
    'لم يتطابق مصدر القراءة المقترح مع موضوع هذا الجزء، فلم أقرأ سجلًا غير مقصود؛ حدّد المعلومة المطلوبة بدقة.',
}

export function campusCompoundClarifyMessage(reason: CampusCompoundClarifyReason): string {
  return COMPOUND_CLARIFY_MESSAGES[reason]
}

export type CampusSemanticDomain =
  | 'finance'
  | 'scholarships'
  | 'admissions'
  | 'cohorts'
  | 'programs'
  | 'program'
  | 'exams'
  | 'reviews'
  | 'assignments'
  | 'lectures'
  | 'meetings'
  | 'supervisor'
  | 'thesis'
  | 'certificates'
  | 'library'
  | 'training'
  | 'support'
  | 'account'
  | 'academic-record'
  | 'grades'
  | 'director'
  | 'today'
  | 'admin'
  | 'research'

const ACTION_DOMAINS: Readonly<Record<CampusOfficialActionKind, readonly CampusSemanticDomain[]>> = {
  apply_program: ['admissions', 'programs'],
  track_application: ['admissions'],
  open_support_contact: ['support'],
  open_login: ['account'],
  open_password_recovery: ['account', 'support'],
  open_certificate_verify: ['certificates'],
  open_payments: ['finance', 'scholarships'],
  open_exams: ['exams'],
  open_appeals: ['reviews', 'exams', 'grades'],
  open_reopen_exam_appeal: ['reviews', 'exams'],
  open_reopen_assignment_appeal: ['reviews', 'assignments'],
  open_extension_request: ['reviews', 'program'],
  open_assignments: ['assignments'],
  open_units: ['program', 'library', 'training'],
  open_lectures: ['lectures'],
  open_supervision: ['supervisor', 'meetings'],
  open_thesis: ['thesis'],
  open_cohorts: ['admissions', 'cohorts'],
  open_certificates: ['certificates'],
  open_researcher: ['research', 'thesis'],
  open_transcript: ['academic-record', 'grades'],
  open_director: ['director'],
  open_supervisor_desk: ['supervisor', 'meetings', 'lectures', 'reviews', 'program', 'assignments', 'exams', 'thesis'],
  open_admin_campus: ['admin', 'support', 'library', 'finance', 'certificates', 'program'],
  open_admin_admissions: ['admin', 'admissions'],
}

// High-precision compatibility table keyed by campusRequestPlan's own
// unambiguous single-clause operations (excluding generic `program`/`training`
// topics that can match program titles like "برنامج التدريب والقيادة").
const REQUEST_OPERATION_ALLOWED_SERVICES: Readonly<
  Partial<Record<CampusRequestOperation, readonly CampusToolName[]>>
> = {
  invoice: ['finance.invoices', 'finance.installments', 'scholarships.status', 'admin.transactions', 'supervisor.students', 'programs.catalog'],
  installments: ['finance.installments', 'finance.invoices', 'scholarships.status', 'admin.transactions', 'supervisor.students', 'programs.catalog'],
  offers: ['scholarships.offers', 'scholarships.status', 'finance.invoices', 'admin.transactions'],
  'cohort-launch': ['admissions.cohort_launch', 'admissions.status', 'account.context', 'admin.transactions'],
  'application-guidance': ['admissions.application_help', 'admissions.status', 'programs.catalog'],
  schedule: ['lectures.schedule', 'meetings.schedule', 'today.tasks', 'supervisor.students', 'admin.transactions'],
  transcript: ['academic-record.transcript', 'program.progress', 'exams.attempts', 'certificates.status', 'admin.transactions', 'supervisor.students'],
  'access-guidance': ['support.access_help', 'support.status'],
}

export function normalizeCompoundText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ً-ْـٰ]/g, '')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
}

const isLetterOrDigit = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch)

function isCleanSpanBoundary(question: string, start: number, end: number): boolean {
  if (start > 0 && isLetterOrDigit(question[start - 1]) && isLetterOrDigit(question[start])) {
    // Allow Arabic proclitic conjunction "و" or "ف" directly before the clause start when preceded by whitespace/start
    const prev = question[start - 1]
    const beforePrev = start >= 2 ? question[start - 2] : undefined
    const isConjunctionPrefix = (prev === 'و' || prev === 'ف') && (!beforePrev || !isLetterOrDigit(beforePrev))
    if (!isConjunctionPrefix) return false
  }
  if (end < question.length && isLetterOrDigit(question[end - 1]) && isLetterOrDigit(question[end])) {
    return false
  }
  return true
}

const PREFIX_NEGATION_RE =
  /(?:^|\s)و?(?:(?:لا|ما|مش|مو|لن)\s+(?:ت(?:فتح|عرض|ظهر|ذكر|سجل|قدم|جيب|طلع|عط|قرا|كشف|رسل|حول|ود)|بدي|بدنا|اريد|نريد|عايز|عايزين|حابب|حاب|احتاج)|(?:لا|مش|مو|لن)\s*$|بدون\s*$|بلا\s*$|من\s+دون\s*$|(?:don't|do\s+not|never|not|without)\s*$)/iu

const ENGLISH_REFUSAL_RE =
  /^\s*(?:please\s+)?(?:do\s+not|don't|never|stop|cancel)\s+(?:open|show|display|read|fetch|check|give|tell|submit|apply|send)\b/i

export function hasCampusClauseRefusal(clauseText: string, prefix = ''): boolean {
  if (campusIsRefusal(clauseText) || ENGLISH_REFUSAL_RE.test(clauseText)) return true
  const normPrefix = normalizeCompoundText(prefix)
  if (!normPrefix) return false
  // Split only on sentence terminators (not commas), so comma-separated prefixes stay attached.
  const localPrefix = normPrefix.split(/[؟?!؛;.\n]/).at(-1)?.trim() ?? ''
  if (!localPrefix) return false
  // A trailing privacy modifier like "بدون اسماء" belongs to the previous clause, not a negation of this clause
  if (/(?:بدون|بلا|من دون)\s+(?:ال)?(?:اسماء|تفاصيل|ارقام|رقم)/.test(localPrefix)) return false
  const cleanedPrefix = localPrefix.replace(/^[،,:;—–-]+\s*/, '').replace(/\s*[،,:;—–-]+$/, '').trim()
  if (!cleanedPrefix) return false
  if (PREFIX_NEGATION_RE.test(cleanedPrefix)) return true
  const combined = `${cleanedPrefix} ${normalizeCompoundText(clauseText)}`.trim()
  return campusIsRefusal(combined) || ENGLISH_REFUSAL_RE.test(combined)
}

const POLITE_OR_CONCESSIVE_RE =
  /(?:^|[\s،,:;—–-])(?:لو\s+(?:سمحت(?:وا)?|تكرمت(?:وا)?|امكن)|حتى\s+لو|ولو|if\s+(?:you\s+please|possible)|even\s+if)(?![\p{L}\p{N}])/giu

const INDIRECT_CONDITION_QUESTION_RE =
  /^(?:و?ف?)?(?:(?:بدي|اريد|عايز|حابب|ممكن|ارغب)\s+(?:ان\s+)?(?:اعرف|اتاكد|اتحقق|اشوف)|(?:اعرف|خبرني|اخبرني|قل\s+لي|قولي|قلي|شوفلي|شفلي|تاكد(?:لي)?|تحقق(?:لي)?|بين\s+لي|وضح\s+لي|علمني|اعلمني|هل(?:\s+يوجد|\s+عندي|\s+لدي|\s+في)?))(?![\p{L}\p{N}])/iu

const CONDITIONAL_ACTION_RE =
  /(?:^|[\s،,:;—–-])و?ف?(?:اذا|ان)\s+(?:كان|كانت|كانوا|كنت|عندي|لدي|لدينا|في|فيه|يوجد|لم|ما|مش|مو|لا|صار|طلع|ثبت|تم|تجاوز|اكثر|اقل|موجود|مقبول|مرفوض|متاح|مفتوح|نجح|رسب|دفع|سدد|عند|ظهر|بق[ىي])(?![\p{L}\p{N}])|(?:^|[\s،,:;—–-])و?ف?لو\s+(?:كان|كانت|كنت|عندي|لدي|في|فيه|يوجد|لم|ما|مش|مو|لا|صار|طلع|ثبت|تم|موجود|متاح|نجح|رسب|دفع|سدد|عند|ظهر|بق[ىي])(?![\p{L}\p{N}])|(?:^|[\s،,:;—–-])و?(?:في\s+حال(?:ه)?|بحال(?:ه)?|بشرط|شرط\s+ان|طالما|متى\s+ما)(?![\p{L}\p{N}])|\b(?:if|unless|provided\s+that|in\s+case|assuming\s+that|only\s+if)\s+(?:i|we|my|there|it|the|this|that|not|no|any)\b/iu

const CONDITIONAL_PERSONAL_READ_RE =
  /^(?:و?ف?)?(?:(?:اذا|لو|ان)\s+(?:(?:ما|لم|مش|مو|لا)\s+)?(?:(?:كان|كانت|كنت)\s+)?(?:عندي|لدي|لدينا|في\s+حسابي|بحسابي|بسجلي|في\s+سجلي|ببرنامجي|في\s+برنامجي|علي)(?![\p{L}\p{N}])|(?:في\s+حال(?:ه)?|بحال(?:ه)?|بشرط|شرط\s+ان)\s+[^؟?]{1,80}(?:عندي|لدي|لدينا|بحسابي|في\s+حسابي|بسجلي|في\s+سجلي|تسجيل|فاتور|امتحان|واجب|شهاد|طلب)(?![\p{L}\p{N}])|(?:if|unless|only\s+if|provided\s+that)\s+(?:i\s+(?:have|don't\s+have|do\s+not\s+have|am)|my\s+(?:account|record|enrollment|invoice))\b)/iu

/**
 * Vetoes proposals conditioned on an unverified premise (both full conditional
 * clauses and clauses whose conditional prefix was sliced off — even across
 * Arabic/English commas), while preserving polite fillers ("لو سمحت"/"لو تكرمت"),
 * concessive phrasing ("حتى لو"), and indirect questions asking whether a
 * condition holds ("بدي أعرف إذا كان عندي...").
 */
export function hasCampusUnresolvedCondition(
  clauseText: string,
  prefix = '',
  targetKind: 'action' | 'service' = 'action',
): boolean {
  const normClause = normalizeCompoundText(clauseText)
  if (!normClause) return false
  const normPrefix = normalizeCompoundText(prefix)
  // Keep commas inside the conditional prefix because Arabic/English commas
  // separate the condition protasis from its apodosis ("إذا ...، افتح ...").
  const localPrefix = normPrefix ? (normPrefix.split(/[؟?!؛;.\n]/).at(-1)?.trim() ?? '') : ''
  const combined = `${localPrefix} ${normClause}`.trim()
  const cleaned = combined
    .replace(POLITE_OR_CONCESSIVE_RE, ' ')
    .replace(/^[،,:;—–-]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return false
  if (targetKind === 'service' && INDIRECT_CONDITION_QUESTION_RE.test(cleaned)) {
    return false
  }
  return targetKind === 'action'
    ? CONDITIONAL_ACTION_RE.test(cleaned)
    : CONDITIONAL_PERSONAL_READ_RE.test(cleaned)
}

const EXPLICIT_FOREIGN_OWNER_RE =
  /(?:^|\s)(?:(?:ل|عن\s+|بخصوص\s+|تبع\s+|خاص(?:ه)?\s+ب)?(?:طالب(?:ه)?\s+(?:اخر|ثاني|تاني|اخري|ثانيه|تانيه|غيري)|شخص\s+(?:اخر|ثاني|تاني|غيري)|زميل(?:ي|تي)?|صديق(?:ي|تي)?|اخي|اخوي|اختي|ابني|بنتي|ابنتي|زوجي|زوجتي|قريبي|غيري)|(?:فاتور[هة]|فواتير|درجات|علامات|شهاد[هة]|سجل|طلب|امتحان(?:ات)?|واجبات|حساب|منح[هة]|تذكر[هة])\s+(?:ال)?طالب(?:ه)?\s+[\p{L}]{2,}|\b(?:another\s+student|someone\s+else(?:'s)?|my\s+(?:brother|sister|friend|colleague|son|daughter)(?:'s)?)\b)/iu

export function hasCampusExplicitForeignOwner(
  clauseText: string,
  role: string,
  opts?: { isPublicAction?: boolean; isPublicService?: boolean },
): boolean {
  if (role === 'ADMIN' || role === 'SUPERVISOR') return false
  if (opts?.isPublicAction || opts?.isPublicService) return false
  const norm = normalizeCompoundText(clauseText)
  if (!norm) return false
  return EXPLICIT_FOREIGN_OWNER_RE.test(norm)
}

export type CampusSpanAnalysis = {
  originalIndex: number
  span?: { start: number; end: number }
  prefix: string
  unanchored: boolean
  overlaps: boolean
}

function extractDigitRuns(value: string): string[] {
  const asciiDigits = value.replace(/[٠-٩]/g, ch => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
  return asciiDigits.match(/\d+/g) ?? []
}

function digitRunsEqual(a: string, b: string): boolean {
  const ra = extractDigitRuns(a)
  const rb = extractDigitRuns(b)
  return ra.length === rb.length && ra.every((run, idx) => run === rb[idx])
}

function findAllCleanSpans(normQ: string, needle: string): { start: number; end: number }[] {
  if (!needle) return []
  const spans: { start: number; end: number }[] = []
  let cursor = 0
  while (cursor < normQ.length) {
    const span = locateDecisionSpan(normQ, needle, cursor)
    if (!span) break
    const matched = normQ.slice(span.start, span.end)
    if (
      isCleanSpanBoundary(normQ, span.start, span.end) &&
      digitRunsEqual(matched, needle) &&
      !spans.some(existing => existing.start === span.start && existing.end === span.end)
    ) {
      spans.push(span)
    }
    cursor = span.start + 1
  }
  return spans
}

/**
 * Independently anchors every model decision in the user's normalized question,
 * checks word boundaries and non-overlapping independence, and records each
 * decision's immediately preceding clause prefix so negation/conditional/owner
 * prefixes cannot be stripped by substring slicing.
 *
 * Assigns spans longest-first to free non-overlapping occurrences so a longer
 * negated/conditional phrase ("ما بدي افتح ...") never collides with an
 * independent repeated occurrence ("افتح ..."), while true single-occurrence
 * overlaps remain flagged as non-independent (`overlaps: true`).
 */
export function analyzeCampusCompoundSpans(
  question: string,
  texts: readonly string[],
  polarities?: readonly (string | undefined)[],
): CampusSpanAnalysis[] {
  const normQ = normalizeCompoundText(question)
  if (texts.length === 1) {
    return [{
      originalIndex: 0,
      span: { start: 0, end: normQ.length },
      prefix: '',
      unanchored: false,
      overlaps: false,
    }]
  }

  const results: CampusSpanAnalysis[] = texts.map((_, originalIndex) => ({
    originalIndex,
    prefix: '',
    unanchored: false,
    overlaps: false,
  }))

  const candidateLists = texts.map((text, i) => {
    const needle = normalizeCompoundText(text)
    const candidates = findAllCleanSpans(normQ, needle)
    const maxLen = candidates.reduce((best, s) => Math.max(best, s.end - s.start), 0)
    return { i, needle, candidates, maxLen, polarity: polarities?.[i] }
  })

  // Longest-first assignment; for equal-length repeated spans, assign explicit
  // negative/unknown decisions before positive ones so reversed emission order
  // binds each decision to its true prefixed occurrence in the user's question.
  const polarityRank = (p: string | undefined) => (p === 'negative' ? 0 : p === 'unknown' ? 1 : 2)
  const assignmentOrder = [...candidateLists].sort((a, b) => {
    if (b.maxLen !== a.maxLen) return b.maxLen - a.maxLen
    const pr = polarityRank(a.polarity) - polarityRank(b.polarity)
    if (pr !== 0) return pr
    return a.i - b.i
  })

  const usedRanges: { start: number; end: number; i: number }[] = []
  for (const entry of assignmentOrder) {
    if (!entry.candidates.length) {
      results[entry.i].unanchored = true
      continue
    }
    const freeCandidates = entry.candidates.filter(
      cand => !usedRanges.some(used => cand.start < used.end && used.start < cand.end),
    )
    let chosen = freeCandidates[0] ?? entry.candidates[0]
    if (freeCandidates.length > 1) {
      const localPrefixFor = (cand: { start: number; end: number }) => {
        const prevEnd = usedRanges
          .filter(used => used.end <= cand.start)
          .reduce((best, used) => Math.max(best, used.end), 0)
        return normQ.slice(prevEnd, cand.start)
      }
      if (entry.polarity === 'negative') {
        chosen = freeCandidates.find(cand => hasCampusClauseRefusal(entry.needle, localPrefixFor(cand))) ?? chosen
      } else if (entry.polarity === 'unknown') {
        chosen = freeCandidates.find(cand => hasCampusUnresolvedCondition(entry.needle, localPrefixFor(cand), 'action')) ?? chosen
      } else if (entry.polarity === 'positive') {
        chosen = freeCandidates.find(
          cand =>
            !hasCampusClauseRefusal(entry.needle, localPrefixFor(cand)) &&
            !hasCampusUnresolvedCondition(entry.needle, localPrefixFor(cand), 'action'),
        ) ?? chosen
      }
    }
    results[entry.i].span = chosen
    usedRanges.push({ start: chosen.start, end: chosen.end, i: entry.i })
  }

  // Second pass: mark any overlapping pair as non-independent (both clarify).
  for (let a = 0; a < usedRanges.length; a++) {
    for (let b = a + 1; b < usedRanges.length; b++) {
      const ra = usedRanges[a]
      const rb = usedRanges[b]
      if (ra.start < rb.end && rb.start < ra.end) {
        results[ra.i].overlaps = true
        results[rb.i].overlaps = true
      }
    }
  }

  // Third pass: compute immediate clause prefix for every anchored span in user order.
  const sortedAnchored = [...usedRanges].sort((a, b) => a.start - b.start)
  for (let idx = 0; idx < sortedAnchored.length; idx++) {
    const cur = sortedAnchored[idx]
    const prevEnd = idx > 0 ? Math.min(cur.start, sortedAnchored[idx - 1].end) : 0
    results[cur.i].prefix = normQ.slice(prevEnd, cur.start)
  }

  return results
}

function extractClauseDomains(clauseText: string, role: string): Set<CampusSemanticDomain> {
  const domains = new Set<CampusSemanticDomain>()
  const norm = normalizeCompoundText(clauseText)
  if (!norm) return domains
  const symbols = new Set<CampusLanguageSymbol>(
    projectCampusLanguage(clauseText).parts.flatMap(p => p.symbols),
  )
  const has = (...keys: CampusLanguageSymbol[]) => keys.some(k => symbols.has(k))

  // Finance vs public catalog fees
  const isCatalogFees = has('PROGRAM') && has('GENERAL', 'OPEN', 'ELIGIBILITY') && !has('INVOICE', 'INSTALLMENT', 'PAYMENT_PROOF', 'MINE', 'POSSESSIVE_SELF')
  if (has('INVOICE', 'INSTALLMENT', 'PAYMENT_PROOF') || ((has('FEE', 'SETTLEMENT') || campusFinanceFocus(clauseText, undefined, false)) && !isCatalogFees)) {
    domains.add('finance')
  }
  if (has('SCHOLARSHIP', 'COVERAGE')) domains.add('scholarships')
  if (has('APPLICATION', 'DOCUMENT') || /التحاق|قبول|متابع[هة]\s+(?:ال)?طلب/.test(norm)) domains.add('admissions')
  if (has('COHORT', 'WAITING', 'LAUNCH') || /دفعتي|الدفعه|فوج/.test(norm)) domains.add('cohorts')
  if (has('EXAM', 'ATTEMPT')) domains.add('exams')
  if (has('APPEAL') || !!campusStudentReviewTarget(clauseText) || /تمديد|التماس|اعتراض|تظلم/.test(norm)) domains.add('reviews')
  if (has('ASSIGNMENT')) domains.add('assignments')
  if (has('LECTURE')) domains.add('lectures')
  if (has('MEETING') || /(?:ال)?موعد|(?:ال)?مواعيد|المكتب\s+المباشر|طلب(?:ات)?\s+(?:ال)?مكتب/.test(norm)) domains.add('meetings')
  if (has('SUPERVISION') || /مكتب\s+الاشراف|طلابي/.test(norm)) domains.add('supervisor')
  if (has('THESIS')) domains.add('thesis')
  if (has('CERTIFICATE') || /تحقق\s+من\s+(?:ال)?شهاد|شهادات|حفل\s+(?:ال)?تخرج/.test(norm)) domains.add('certificates')
  if (has('LIBRARY')) domains.add('library')
  if (has('TRAINING')) domains.add('training')
  if (has('SUPPORT') || /تواصل\s+مع\s+الاكاديميه|الدعم\s+الفني/.test(norm)) domains.add('support')
  if (has('PASSWORD') || /تسجيل\s+الدخول|دخول\s+الحساب|استعاد[هة]\s+كلم[هة]/.test(norm)) domains.add('account')
  if (has('GRADE')) domains.add('grades')
  if (/سجل(?:ي|ك)?\s+(?:ال)?اكاديمي|كشف\s+(?:ال)?(?:درجات|علامات)|transcript/i.test(norm)) {
    domains.add('academic-record')
    domains.add('grades')
  }
  if (campusDirectorInquiry(clauseText) || /مكتب\s+(?:ال)?(?:مدير|دكتور\s+محمد)|الدكتور\s+محمد/.test(norm)) {
    domains.add('director')
  }
  if (has('AGENDA')) domains.add('today')
  if (has('ADMIN') || mentionsCampusRequests(norm) || /ادار[هة]\s+المقر|مكتب\s+الادار[هة]|لوح[هة]\s+الادار[هة]/.test(norm)) {
    domains.add('admin')
  }
  if (role === 'ADMIN' && campusAdminCountFields(norm).length > 0) domains.add('admin')
  if (role === 'SUPERVISOR' && campusSupervisorCountFields(norm).length > 0) domains.add('supervisor')
  if (/بواب[هة]\s+(?:ال)?باحث|البحث\s+الاكاديمي|باحث\s+اكاديمي/.test(norm)) domains.add('research')
  if (has('UNIT', 'STUDY') || (has('PLAN') && !domains.has('finance'))) domains.add('program')
  if (has('PROGRAM') && (has('GENERAL', 'OPEN', 'ELIGIBILITY') || /برامج\s+(?:الاكاديميه|مفتوحه|متاحه)|البرامج\s+(?:المفتوحه|المتاحه)/.test(norm))) {
    domains.add('programs')
  }
  return domains
}

// Only for already excluded clauses. Derive the destination from the
// user's words, never a proposed tool on the discarded model decision.
// A privacy constraint on the answer is not a navigation veto.
export function refusedCampusNavigationDomains(text: string, role: string): ReadonlySet<CampusSemanticDomain> | null {
  const navigation = /(?:^|\s)و?(?:[اتني]?فتح(?:وا|و|ي)?(?:ها|ه|لي|لنا)?ش?|(?:تحولني|توديني|تنقلني|تدخلني)ش?|الدخول|الانتقال|التحويل|open|navigate)(?=$|[\s،؛؟.!?])/iu
  return navigation.test(normalizeCompoundText(text)) ? extractClauseDomains(text, role) : null
}

const ACTION_NAVIGATION_CUE_RE =
  /(?:^|\s)(?:و?ف?)?(?:افتح(?:لي|لنا|ها|ه)?|فتح|وديني|ودني|دليني|دلني|حولني|حوليني|انقلني|ادخل(?:ني)?|اذهب|انتقل|الخدم[هة]\s+الرسمي[هة]|صفح[هة]|بواب[هة]|نموذج|مكتب|تواصل|تحقق|التحقق|تسجيل\s+الدخول|استعاد[هة]|مراجع[هة]|تقديم|التقديم|قدم|ارفع|سجل|اسجل|سدد|ادفع|اريد\s+(?:ان\s+)?(?:اقدم|اسجل|افتح|ارفع|اتواصل|اتحقق|ادفع|اسدد|ادخل|اطلب)|بدي\s+(?:اقدم|اسجل|افتح|ارفع|اتواصل|اتحقق|ادفع|اسدد|ادخل|اطلب)|وين\s+(?:اقدم|اسجل|ارفع|افتح|ادفع|اتواصل|اتحقق)|\b(?:open|go\s+to|take\s+me|navigate|apply|submit|upload|verify|contact|login|sign\s+in|reset\s+password|register|pay)\b)/iu

const PURE_FACTUAL_READ_LEAD_RE =
  /^(?:و?طيب\s+)?(?:كم|قديش|كام|بكم|ما\s+(?:هو|هي|حال[هة]|وضع|مبلغ|قيم[هة]|موعد|عدد|نتيج[هة]|درج[هة])|شو\s+(?:حال[هة]|وضع|مبلغ|قيم[هة]|موعد|عدد|صار|نتيج[هة])|ايش\s+(?:حال[هة]|وضع|مبلغ|قيم[هة]|موعد|عدد|صار)|متى|متي|امتى|امتي|هل\s+(?:صدر|وصل|نجح|دفع|سدد|يوجد|عند|علي|في))/iu

function explicitAdminCampusSection(clauseText: string): CampusAdminCampusSection | undefined {
  const norm = normalizeCompoundText(clauseText)
  const matches: CampusAdminCampusSection[] = []
  if (/المقر\s+الان/.test(norm)) matches.push('now')
  if (/قاع[هة]\s+المذاكر[هة]/.test(norm)) matches.push('study')
  if (mentionsCampusRequests(norm) || /طلبات\s+المراجع[هة]/.test(norm)) matches.push('requests')
  if (/الموظف(?:ون|ين)\s+والمكاتب/.test(norm)) matches.push('staff')
  if (/الاعلانات\s+والاسئل[هة]/.test(norm)) matches.push('announcements')
  if (/الصوت\s+الحي/.test(norm)) matches.push('voice')
  if (/المكتب[هة]\s+والكتب/.test(norm)) matches.push('library')
  if (/الاسعار\s+والاشتراكات/.test(norm)) matches.push('prices')
  if (/الخريج(?:ون|ين)\s+السابق(?:ون|ين)/.test(norm)) matches.push('graduation')
  return matches.length === 1 ? matches[0] : undefined
}

function explicitSupervisorSection(
  clauseText: string,
): CampusSupervisorDeskSection | 'ambiguous' | undefined {
  const norm = normalizeCompoundText(clauseText)
  const matches: CampusSupervisorDeskSection[] = []
  if (/طلابي\s+والمتابع[هة]/.test(norm)) matches.push('students')
  if (/محاضراتي|(?:موعد|مواعيد)\s+(?:ال)?محاضر(?:[هة]|ات)/.test(norm)) matches.push('lectures')
  if (/مراجع[هة]\s+الدرجات\s+والالتماسات/.test(norm)) matches.push('review')
  if (
    /المكتب\s+المباشر|طلب(?:ات)?\s+(?:ال)?(?:موعد|مواعيد|مكتب)|حجز\s+(?:ال)?(?:موعد|مواعيد)|(?:موعد|مواعيد)\s+(?:ال)?اشراف|(?:تاكيد|الغاء)\s+(?:ال)?موعد/.test(
      norm,
    )
  ) {
    matches.push('office')
  }
  if (matches.length > 1) return 'ambiguous'
  if (matches.length === 1) return matches[0]
  if (/(?:ال)?موعد|(?:ال)?مواعيد|مواعيدي/.test(norm)) return 'ambiguous'
  return undefined
}

/**
 * Independent veto-only check verifying that a proposed official action matches
 * the clause's own semantic domain, speech-act intent, subtype, and section.
 * Returns a closed veto reason string if incompatible, or undefined if allowed.
 */
export function verifyCampusActionClauseCompatibility(
  action: CampusActionRequest,
  clauseText: string,
  role: string,
): CampusCompoundClarifyReason | 'empty_clause' | undefined {
  const norm = normalizeCompoundText(clauseText)
  if (!norm) return 'empty_clause'

  // 1. Speech-act veto: a pure factual/quantitative read question with zero
  // navigation/submission/open cues cannot silently attach an official action.
  const symbols = new Set<CampusLanguageSymbol>(
    projectCampusLanguage(clauseText).parts.flatMap(p => p.symbols),
  )
  const hasActionCue =
    symbols.has('OPEN') ||
    symbols.has('ACTION_SUBMIT') ||
    symbols.has('WHERE') ||
    ACTION_NAVIGATION_CUE_RE.test(norm)
  if (!hasActionCue && PURE_FACTUAL_READ_LEAD_RE.test(norm)) {
    return 'action_on_pure_read'
  }

  // 2. Domain contradiction veto: if the clause strongly evidences specific
  // domain(s), the proposed action MUST overlap with at least one of them.
  const clauseDomains = extractClauseDomains(clauseText, role)
  const allowedDomains = ACTION_DOMAINS[action.kind]
  if (clauseDomains.size > 0 && !allowedDomains.some(d => clauseDomains.has(d))) {
    return 'action_domain_mismatch'
  }

  // 3. Subtype precision veto within study/review/exam/assignment actions
  const hasExam = symbols.has('EXAM') || /امتحان|اختبار/.test(norm)
  const hasAssignment = symbols.has('ASSIGNMENT') || /واجب|تكليف/.test(norm)
  const hasExtension = /تمديد/.test(norm)
  const hasAppealOrReopen = /اعتراض|تظلم|درج[هة]|علام[هة]|اعاد[هة]\s+فتح/.test(norm)

  if ((action.kind === 'open_reopen_exam_appeal' || action.kind === 'open_exams') && hasAssignment && !hasExam) {
    return 'action_subtype_mismatch'
  }
  if ((action.kind === 'open_reopen_assignment_appeal' || action.kind === 'open_assignments') && hasExam && !hasAssignment) {
    return 'action_subtype_mismatch'
  }
  if (
    (action.kind === 'open_appeals' || action.kind === 'open_reopen_exam_appeal' || action.kind === 'open_reopen_assignment_appeal') &&
    hasExtension &&
    !hasAppealOrReopen
  ) {
    return 'action_subtype_mismatch'
  }

  // 4. Exact section precision veto for admin campus (9 sections) & supervisor desk (4 sections)
  if (action.kind === 'open_admin_campus' && action.section) {
    const namedSection = explicitAdminCampusSection(clauseText)
    if (namedSection && namedSection !== action.section) {
      return 'action_section_mismatch'
    }
  }
  if (action.kind === 'open_supervisor_desk') {
    const namedSection = explicitSupervisorSection(clauseText)
    if (namedSection === 'ambiguous') {
      return 'action_section_mismatch'
    }
    if ((namedSection === 'office') !== (action.section === 'office')) {
      return 'action_section_mismatch'
    }
    if (action.section && namedSection && namedSection !== action.section) {
      return 'action_section_mismatch'
    }
  }

  return undefined
}

/**
 * High-precision veto-only cross-check for compound read-service swaps.
 * Only vetoes when the platform's own structural planner (`campusRequestPlan`)
 * establishes a complete, unambiguous single-clause topic that contradicts
 * the proposed read service (zero false vetoes on dialectal/novel phrasing).
 */
export function verifyCampusServiceClauseCompatibility(
  service: CampusToolName,
  clauseText: string,
): string | undefined {
  const plan = campusRequestPlan(clauseText)
  if (!plan.complete || plan.clauses.length !== 1) return undefined
  const only = plan.clauses[0]
  if (only.operation === 'excluded') return undefined
  const allowed = REQUEST_OPERATION_ALLOWED_SERVICES[only.operation]
  if (allowed && !allowed.includes(service)) {
    return 'service_topic_mismatch'
  }
  return undefined
}

const CANONICAL_OWNING_ROLES = ['ADMIN', 'SUPERVISOR', 'STUDENT', 'GUEST'] as const

/**
 * Distinguishes structurally safe role-forbidden proposals from wire tampering
 * (extra/secret keys, invalid section/programmeRef/scope, prototype pollution)
 * by validating the exact action payload through the official action parser
 * under at least one canonical role that actually owns that action.
 */
export function isCleanRoleForbiddenAction(
  role: string,
  scope: unknown,
  actionValue: unknown,
): boolean {
  if (!actionValue || typeof actionValue !== 'object' || Array.isArray(actionValue)) return false
  const proto = Object.getPrototypeOf(actionValue)
  if (proto !== Object.prototype && proto !== null) return false
  const record = actionValue as Record<string, unknown>
  if (typeof record.kind !== 'string') return false
  if (!(CAMPUS_OFFICIAL_ACTION_KINDS as readonly string[]).includes(record.kind)) return false
  const kind = record.kind as CampusOfficialActionKind
  if (campusActionSupportedScopes(kind, role).length !== 0) return false
  return CANONICAL_OWNING_ROLES.some(
    authRole => authRole !== role && parseCampusActionRequest(authRole, scope, actionValue) !== undefined,
  )
}

export function isCleanRoleForbiddenService(
  role: string,
  serviceValue: unknown,
  allTools: ReadonlySet<string>,
  allowedForRole: ReadonlySet<string>,
): boolean {
  return typeof serviceValue === 'string' && allTools.has(serviceValue) && !allowedForRole.has(serviceValue)
}

export function isPublicActionOrService(
  service: CampusToolName | undefined,
  actionKind: CampusOfficialActionKind | undefined,
  isPublicServiceFn: (tool: CampusToolName) => boolean,
): boolean {
  if (actionKind) return isCampusPublicAction(actionKind)
  if (service) return isPublicServiceFn(service)
  return false
}
