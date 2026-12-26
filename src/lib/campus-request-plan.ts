import {campusSupportTarget} from './campus-support-target'
/** Closed local intent projection. Clause text is used here only and never
 * sent to the provider. Only the official reader resolves owner/record IDs. */
export type CampusRequestTopic = 'admissions' | 'support' | 'scholarships' | 'finance' | 'lectures' | 'program' | 'training' | 'academic-record'
export type CampusRequestOperation = 'status' | 'offers' | 'access-guidance' | 'application-guidance' | 'invoice' | 'schedule' | 'cohort-launch' | 'progress' | 'installments' | 'units' | 'plan' | 'transcript' | 'excluded'
export type CampusRequestClause = {
  topic: CampusRequestTopic
  operation: CampusRequestOperation
  relation?: 'previous-topic'
  excludedOperation?: Exclude<CampusRequestOperation,'excluded'>
}
export type CampusRequestPlan = {
  clauses: CampusRequestClause[]
  complete: boolean
}
type ReadHint = Omit<CampusRequestClause, 'relation'>

const normalize = (text: string) => text.normalize('NFKC').replace(/[أإآٱ]/g, 'ا')
  .replace(/[ً-ْـٰ]/g, '').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim()
const terms: Record<CampusRequestTopic, RegExp> = {
  admissions: /التحاق|قبول|وثائق|مستند|اوراق|(?:ال)?ورق|دفعتي|دفعتنا|الدفعه|الفوج/,
  support: /تذكر[هة]|تذكرتي|تذاكر|(?:طلب|طلبات) الدعم|بلاغ الدعم|بلاغي|شكواي|شكوتي|شكاو[ىي]/,
  scholarships: /منح|اعفا/,
  finance: /فاتور|فواتير|دفع|سداد|قسط|اقساط|تقسيط|رسوم/,
  lectures: /محاضر/,
  program: /خط[هة] (?:ال)?دراس[هة]|تقدم|وحدات|وحد[هة]|منهج/,
  training: /تدريب|اتدرب|تمارين|تمرين|(?:امتحان|اختبار) تجريبي/,
  'academic-record': /سجل(?:ي|ك)? (?:ال)?اكاديمي|كشف (?:ال)?(?:الدرجات|درجات|العلامات|علامات)|transcript/i,
}
const status = /حال[هة]|شو صار|ايش صار|وين وصل|شو وضع|ناقص|كامل|مكتمل|وصل|تبديل|استبدال/
// A negative request is a clause boundary even without punctuation.
// Descriptive negation is not a request to exclude a source.
// A desire with a negated complement is still negative, regardless of
// which record or public service follows. Do not reinterpret its verb as
// a separate positive request.
const refusalLead = /^(?:(?:و?(?:انا|احنا|نحن|اني|انني|طيب|يعني|اسمع|شوف|مرحبا|اهلا|شكرا|تمام|عفوا|لو سمحت|لو تكرمت|اذا سمحت|من فضلك)|يا\s+[\p{L}]+)\s+){0,4}(?:و?(?:(?:ما|مش|لا|لن|مو)\s+(?:بدي|بدنا|اريد|نريد|عايز|عايزين|حابب|حاب|حابه|حابين|احتاج|ناوي|طالب|بطلب|اطلب)|(?:ما|مش|لا)\s+ت(?:فتح|سجل|قدم|عرض|ظهر|ذكر|بين|جيب|طلع|فرج|ورج|عط|قرا|كتب|سرد|حك|شرح|جلب|رسل|كشف|وضح|قول|خبر|شارك|سرب)(?:وا|و|يا|ين|ا|ن|ي)?(?:ني|(?:ها|ه|هم|هن|ك|كم|نا)(?:لي|لنا)?|لي|لنا)?ش?|لن|عدم|من دون|بدون|بلا|(?:بدي|بدنا|اريد|نريد|عايز|عايزين|حابب|حاب|حابه|حابين|احتاج|ناوي|قررت|قررنا)\s+(?:(?:ان|اني|اننا)\s+)?(?:ما|مش|لا|لن|مو|عدم|الا))\s+|مش (?:ال|فاتور))/u
export function campusIsRefusal(part:string):boolean {
  return refusalLead.test(normalize(part)) && !/^(?:مش عارف|مش فاهم|مش متاكد|مش قادر)/.test(normalize(part))
}
// Public navigation during an AI outage is accepted only for a clear,
// positive, single own-service request (من مشرفي؟، كيف أحضر محاضرتي؟).
// Anything else — other-person (مشرف أختي، محاضر زميلتي، مشرف صديقي،
// مشرف ابني), mixed own/other, compound, or ambiguous wording — fails
// this positive gate and gets no access condition or target, instead of
// chasing an endless list of relative names. Matched on normalized
// text so hamza/diacritic/ة spellings cannot slip past.
const clearOwnServiceNavigation = /^(?:(?:مرحبا|اهلا|سلام|لو سمحت|من فضلك|عفوا|شكرا|تمام)[،,\s]+)?(?:(?:مين|من|شو اسم|ايش اسم|ما اسم|كيف (?:اسال|اتواصل مع|احكي مع|اراسل|اكلم|احضر|اوصل الي|اوصل ل|اجد|الاقي|اعرف)|وين|اين|متي|امتي|ايمتي|بدي اعرف|اريد اعرف|حابب اعرف|حاب اعرف|عايز اعرف|بدي اسال|اريد اسال)\s+(?:هو\s+|هي\s+)?(?:مشرفي|مشرفتي|محاضرتي)|(?:مشرفي|مشرفتي|محاضرتي)(?:\s+(?:مين|من|متي|امتي|وين|اين))?|كيف تعمل المحاضرات)(?:\s+(?:في البرنامج|بالبرنامج|في الدفعه|بالدفعه|في الدوره|بالدوره))?\s*[؟?!.]*$/
export function campusIsClearOwnServiceNavigationQuestion(question:string):boolean {
  return clearOwnServiceNavigation.test(normalize(question).replace(/ى/g,'ي').replace(/ئ/g,'ي'))
}
const personal = /تبعي|بتاعي|الخاص بي|فتحتها|فتحت هال|رفعتها|قدمتها|المرفوع/
const anaphora = /^(?:و?طيب )?(?:(?:شو|ايش|ايه) صار (?:فيها|فيه|عليها|عليه)|(?:وين|اين|فين) وصل(?:ت)?)[ ؟?!.]*$/
// A quantity without a subject is not authority to choose a record.
export function isUnscopedCampusRemainder(question: string): boolean {
  return /^(?:و?طيب )?(?:كم|قديش|كام|بكم)(?: (?:باقي|ضايل|متبقي|المتبقي|تبقى|بقي))?[ ؟?!.]*$/.test(normalize(question))
}
/** A reference-only expression needs context; it cannot select a record
 * from the desk or the requester's role on its own. */
export function isCampusReferenceOnly(question: string): boolean {
  const text=normalize(question)
  return isUnscopedCampusRemainder(question) || anaphora.test(text) ||
    /^(?:و?طيب )?و?(?:كم|قديش|كام|بكم)(?: (?:باقي|ضايل|متبقي|المتبقي|تبقى|بقي|علي|عليا))* (?:منها|منه|عليها|عليه)[ ؟?!.]*$/.test(text)
}

/** Independent scope evidence for the same service. These are reader
 * permissions/hints, never an answer or a choice of someone else's ID. */
export function campusScholarshipScopes(text:string) {
  const normalized=normalize(text)
  const personal=/منحتي|اعفائي|طلب (?:ال)?اعفاء|قائم[هة] انتظاري|اعفاء فاتورتي/.test(normalized)
  const availability=/(?:متاح|متوفر|مفتوح|معروض|مطروح|عامه|عروض|عندكم|في منح)|(?:^|\s)(?:ال)?منح(?:$|\s)/.test(normalized)
  return {personal,public:terms.scholarships.test(normalized)&&availability}
}

type DetailedHint = ReadHint & {evidence: string}
function readHintDetailed(part: string, nominal = false): DetailedHint | undefined {
  // A nominal second request need not repeat the question verb:
  // «كشف درجاتي وخطة تدريبي» is two requests in either order. These
  // hints belong to the segment contract only — the established
  // campusRequestPlan keeps its exact prior behaviour, and a fees /
  // duration question about a training program is never a plan read.
  if(nominal&&/خط[هة] (?:ال)?تدريب|خطتي التدريبيه|برنامج تدريبي/.test(part)&&
    !/رسوم|ساعات|مد[هة]|شهاد|فاتور|قسط|اقساط|دفع|وين|اين|طابق|كيف اروح/.test(part))
    return {topic:'training',operation:'plan',evidence:'training-plan-nominal'}
  if(nominal&&/خط[هة] دراستي|خطتي الدراسيه/.test(part)&&
    !/رسوم|ساعات|مد[هة]|شهاد|فاتور|قسط|اقساط|دفع/.test(part))
    return {topic:'program',operation:'progress',evidence:'study-progress-nominal'}
  if(terms['academic-record'].test(part))return {topic:'academic-record',operation:'transcript',evidence:'transcript'}
  if(terms.training.test(part)&&!/ساعات|مد[هة]|رسوم|شهاد|وين|اين|طابق|كيف اروح/.test(part)&&
    /بدي|اريد|ممكن|شو|ايش|كم|متاح|انشط[هة]|اتدرب|تجريبي|تمارين/.test(part))return {topic:'training',operation:'plan',evidence:'plan'}
  if (/(?:كلم[هة] (?:المرور|السر)|باسورد|باسوورد)/.test(part) &&
      /نسيت|ناسي|استعاد|ارجع|استرجع|اغير|ما بتذكر/.test(part))
    return {topic:'support',operation:'access-guidance',evidence:'access-guidance'}
  if (/^(?:كيف|شو طريق[هة]|شو خطوات) (?:اسجل|التسجيل|اقدّم|اقدم|التقديم)/
      .test(part) && !/دخول|حساب|دفع|التحقق/.test(part))
    return {topic:'admissions',operation:'application-guidance',evidence:'application-guidance'}
  if (/فاتور/.test(part) && /كم|قديش|قيم[هة]|مبلغ|رقم|فاتورتي|اصدار|صدرت/.test(part) &&
      !/استحق|موعد السداد|اليوم|متبقي الخطة|خط[هة] الرسوم/.test(part))
    return {topic:'finance',operation:'invoice',evidence:'invoice'}
  if (/(?:^|\s)(?:دفعت|سددت|دفعنا|سددنا)(?:$|\s|[؟?])/.test(part) &&
      /كم|قديش|كام|هل|شو|ايش/.test(part))
    return {topic:'finance',operation:'invoice',evidence:'invoice'}
  if (/قسط|اقساط|تقسيط/.test(part) && /كم|قديش|باقي|ضايل|متبقي|حال[هة]|وضع|قسطي|اقساطي|تقسيطي/.test(part) && !/فاتور/.test(part))
    return {topic:'finance',operation:'installments',evidence:'installments'}
  // Cohort launch is the learner's reservation, not a lecture calendar
  // or the date of an application. The route binds it to the chosen program.
  const cohortSubject = /(?:الدفعه|دفعتي|دفعتنا|الفوج|فوجي|فوجنا)/
  const launchVerb = /(?:اطلاق|انطلاق|بدء|تفعيل|(?:ب?[يتن])?(?:بدا|بلش|فتح|نطلق))/
  if (cohortSubject.test(part) && launchVerb.test(part) &&
      /(?:متى|متي|امتى|امتي|امتا|كم|قديش|موعد|وقت|تاريخ|باقي|ضايل|متبقي|هل|شو)/.test(part) &&
      !/محاضر(?:تي|ات|ه)|امتحان|اختبار|فاتور|قسط|سداد|دفع رسوم|شهاد/.test(part) &&
      !/(?:الدفعه (?:الاولى|الاولي|الثانيه|التانيه)|دفعه ماليه)/.test(part))
    return {topic:'admissions',operation:'cohort-launch',evidence:'cohort-launch'}
  if (/محاضرتي|محاضراتي|الدفعة تبعتي/.test(part) && /موعد|امتى|امتي|متى|متي|جدول|الجا[ييةه]/.test(part))
    return {topic:'lectures',operation:'schedule',evidence:'schedule'}
  if (/خط[هة] (?:ال)?دراس[هة]|تقدمي/.test(part) && /كم|قديش|باقي|ضايل|متبقي|وصلت|شو وضع|تقدمي/.test(part))
    return {topic:'program',operation:'progress',evidence:'progress'}
  // Inventory/status is distinct from opening or explaining a lesson.
  if (/وحدات|منهج/.test(part) && /وحداتي|منهجي|شو|ايش|بدي|اريد|ما هي|اي وحد/.test(part) &&
      !/شرح|اقرا|قراء|افتح|فتح وحد|امتحان|اختبار|تسليم/.test(part))
    return {topic:'program',operation:'units',evidence:'units'}
  // Do not treat someone else's ticket or a request for instructions as
  // a personal read. The official reader still enforces ownership.
  if(campusSupportTarget(part).kind!=='none')return {topic:'support',operation:'status',evidence:'status'}
  if (terms.support.test(part) && status.test(part) &&
      (personal.test(part) || /تذكرتي|طلبي للدعم/.test(part))) return {topic:'support',operation:'status',evidence:'status'}
  if ((terms.admissions.test(part) || /قبولي/.test(part)) &&
      (/(?:وثائقي|مستنداتي|اوراقي|قبولي)/.test(part) ||
       (personal.test(part) && status.test(part)))) return {topic:'admissions',operation:'status',evidence:'status'}
  // Public availability and a person's entitlement are independent
  // dimensions. A declarative noun need not follow an interrogative.
  // If both scopes occur in an unsplittable clause, keep it unresolved
  // for the server's bounded card candidates rather than select one.
  const {personal:ownGrant,public:publicGrant}=campusScholarshipScopes(part)
  if (ownGrant && publicGrant) return undefined
  if (publicGrant) return {topic:'scholarships',operation:'offers',evidence:'offers'}
  if (ownGrant) return {topic:'scholarships',operation:'status',evidence:'status'}
}

function readHint(part: string): ReadHint | undefined {
  const hint=readHintDetailed(part)
  return hint?{topic:hint.topic,operation:hint.operation}:undefined
}

// Use one clause boundary policy across the planner and scoped readers.
// A conjunction can introduce either an interrogative or an independently
// meaningful noun-first request. Do not split every word starting with و:
// the word may be a record noun, or a continuation of the same request.
/** A coordinated rank is another target of the same operation, not
 * a new question. Keep its trailing programme qualifier attached to both.
 * An independently worded second request still gets its own clause. */
function coordinatedExamRanks(left:string,right:string){
  const rank='(?:ال)?(?:اول|ثاني|تاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر|[0-9٠-٩۰-۹]{1,2})'
  return /امتحان|اختبار|محاول/.test(left)&&new RegExp('(?:^|\\s)'+rank+'$').test(left.trim())&&
    new RegExp('^'+rank+'(?:$|\\s+(?:في|ضمن|بالبرنامج|برنامج|من)(?:\\s|$))').test(right.trim())
}
export function campusRequestParts(text: string): string[] {
  const explicit = normalize(text).split(/[؟?،,؛;!…]+|\.(?=\s|$)|\s+و(?=(?:شو|ايش|كم|قديش|كام|متى|متي|امتى|امتي|كيف|بدي|هل|وين|ليش|اين|وبدي)\s)/)
    .map(x => x.trim()).filter(Boolean)
  const scoped = explicit.flatMap(part => part.split(/\s+(?=و?(?:بلا|بدون|ما بدي|لا اريد|مش بدي|مش عايز|ما عايز)\s+(?!تفاصيل(?: ثانيه| اضافيه)?$))/))
    .flatMap(part => campusIsRefusal(part)
      ? part.split(/\s+(?=(?:بس|لكن|ولكن)\s+(?:بدي|اريد|عايز|كم|قديش|شو|ايش|هل|وين|متى|كيف)\s+)/)
      : [part]).map(part=>part.trim()).filter(Boolean)
  const memo = new Map<string, string[]>()
  const split = (part: string): string[] => {
    const cached = memo.get(part)
    if (cached) return cached
    for (const match of part.matchAll(/\s+و(?=\S)/g)) {
      const left = part.slice(0, match.index).trim()
      const right = part.slice(match.index + match[0].length).trim()
      if (!readHint(left) || !right || coordinatedExamRanks(left,right)) continue
      // An independent right clause is recognized before committing the
      // split; recurse to retain further clauses, in the original order.
      const rest = split(right)
      if (readHint(rest[0])) {
        const result = [left, ...rest]
        memo.set(part, result)
        return result
      }
    }
    const unsplit = [part]
    memo.set(part, unsplit)
    return unsplit
  }
  return scoped.flatMap(split)
}


function operationEvidence(topic:CampusRequestTopic,part:string):Exclude<CampusRequestOperation,'excluded'>[] {
  if(topic==='scholarships') {
    const personal=campusScholarshipScopes(part).personal
    const publicOffer=/(?:عروض|متاح|متوفر|مفتوح|معروض|مطروح|عامه)/.test(part)
    return [...(personal?['status' as const]:[]),...(publicOffer?['offers' as const]:[])]
  }
  if(topic==='finance'){
    const invoice=/فاتور|فواتير/.test(part),installments=/قسط|اقساط|تقسيط/.test(part)
    return [...(invoice?['invoice' as const]:[]),...(installments?['installments' as const]:[])]
  }
  if(topic==='program'){
    const progress=/تقدم|خط[هة] (?:ال)?دراس[هة]/.test(part),units=/وحدات|وحد[هة]|منهج/.test(part)
    return [...(progress?['progress' as const]:[]),...(units?['units' as const]:[])]
  }
  return []
}
function operationOfRefusal(topic:CampusRequestTopic,part:string):Exclude<CampusRequestOperation,'excluded'>|undefined {
  const evidence=operationEvidence(topic,part)
  return evidence.length===1?evidence[0]:undefined
}

function explicitParts(text: string): CampusRequestPlan {
  const parts = campusRequestParts(text)
  const clauses: CampusRequestClause[] = []
  let complete = parts.length > 0
  for (const part of parts) {
    // «مش الفاتورة» refuses a topic; «مش مدفوعة» is a status and
    // «مش عارف» is not refusal. The refusal ends with this clause.
    if (campusIsRefusal(part)) {
      const excluded = (Object.keys(terms) as CampusRequestTopic[]).filter(k => terms[k].test(part))
      if (!excluded.length) complete = false
      clauses.push(...excluded.map(topic => {
        const excludedOperation=operationOfRefusal(topic,part)
        return {topic,operation:'excluded' as const,...(excludedOperation?{excludedOperation}:{})}
      }))
    } else {
      const hint = readHint(part)
      if (hint) {
        clauses.push(hint)
        // A partial match must not suppress another requested domain when
        // it has no clear punctuation or connective of its own.
        // In a confirmed cohort-launch clause, «الدفعة» is a cohort,
        // not a payment. Keep independently named finance terms intact.
        const domainsText = hint.operation === 'cohort-launch'
          ? part.replace(/(?:الدفعه|دفعتي|دفعتنا|الفوج)/g, ' ')
          : hint.topic==='training'?part.replace(/(?:امتحان|اختبار) تجريبي/g,' '):part
        if ((Object.keys(terms) as CampusRequestTopic[]).some(topic =>
          topic !== hint.topic && terms[topic].test(domainsText)) ||
          operationEvidence(hint.topic,part).length>1 ||
          /امتحان|اختبار|شهاد|مكتبه|بحث التخرج|واجب|الدكتور محمد|مشرفي|دعوه|اجتماع/.test(domainsText))
          complete = false
      } else complete = false
    }
  }
  return { clauses: clauses.filter((clause, index) =>
    clauses.findIndex(x => x.topic === clause.topic && x.operation === clause.operation && x.excludedOperation===clause.excludedOperation) === index), complete }
}

export function campusRequestPlan(question: string, previous?: string): CampusRequestPlan {
  const current = explicitParts(question)
  if (current.clauses.length || !previous) return current
  const prior = explicitParts(previous)
  // Bare follow-up inherits a unique cohort-launch request, not a stored date.
  if (isUnscopedCampusRemainder(question) && prior.complete && prior.clauses.length === 1 &&
      prior.clauses[0].operation === 'cohort-launch')
    return { clauses: [{ ...prior.clauses[0], relation: 'previous-topic' }], complete: true }
  if (!isCampusReferenceOnly(question)) return current
  // History is a topic hint only, never authorization or a result to
  // reuse. An ambiguous antecedent produces no inherited record read.
  if (!prior.complete || prior.clauses.length !== 1 ||
      !['status','invoice','cohort-launch','schedule','progress'].includes(prior.clauses[0].operation)) return current
  return { clauses: [{ ...prior.clauses[0], relation: 'previous-topic' }], complete: true }
}

/** Ordered positive-clause contract for the server-first reply.
 * Every segment keeps its own position in the normalized question and
 * closed evidence codes only — clause text itself never leaves here.
 * An unresolved positive segment is `clarify` at its own position; it
 * never disappears, never widens a neighbour's read, and never falls
 * back to a whole-desk candidate card. Negation is an `excluded`
 * segment, outside reading and outside mandatory-token checks. */
export type CampusRequestSegment = {
  index: number
  /** Span in the normalized question (see `normalize` above). */
  start: number
  end: number
  /** End of semantic target before a terminal style-only modifier. */
  targetEnd?:number
  state: 'resolved' | 'clarify' | 'compound-clarify' | 'excluded'
  topic?: string
  operation?: string
  relation?: 'previous-topic'
  exclusions?: {topic: string, operation?: string}[]
  evidence: string[]
}
export type CampusRequestSegments = {segments: CampusRequestSegment[], complete: boolean}
/** Server-supplied boundaries/operations: official program names must
 * never be split at their internal conjunction, and operations beyond
 * the planner's topics come from the server's current official tools —
 * never from a new per-question dictionary here. The resolver sees the
 * normalized clause on the server only; its text never leaves. */
export type CampusSegmentOptions = {
  protectedNames?: string[]
  protectedSpans?: {start: number, end: number}[]
  isLexicalWawWord?: (word:string)=>boolean
  /** First argument is the operation text: protected official-name
   * spans are removed whole, so a name can create neither intent nor
   * negation. Second is the true normalized clause at its original
   * position, for target determination only. Returned topic /
   * operation / evidence must be closed codes, never free text. */
  resolveOperation?: (clause: string, targetClause: string) =>
    {topic?: string, operation: string, evidence?: string} | undefined
}

type Span = {text: string, start: number}
type SegmentContext = {normalized: string, protectedRanges: {start: number, end: number}[]}
const substantive = (text: string) => text.replace(/^(?:طيب|كمان|ايضا|برضو)\s+/,'').trim().length >= 3
/** Original normalized text of a (masked) span, and its operation text
 * with every protected span removed whole. The mask only prevents
 * splitting; it never reaches intent, negation or target logic. */
function spanTexts(span: Span, ctx: SegmentContext) {
  const original = ctx.normalized.slice(span.start, span.start + span.text.length)
  const operation = original.split('').map((ch, i) =>
    ctx.protectedRanges.some(r => span.start + i >= r.start && span.start + i < r.end)
      ? ' ' : ch).join('').replace(/\s+/g, ' ').trim()
  return {original, operation}
}
const closedCode = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 64 &&
  /^[a-z][a-z0-9]*(?:[-.:][a-z0-9]+)*$/.test(value)
function validExternal(external: ReturnType<NonNullable<CampusSegmentOptions['resolveOperation']>>) {
  if (!external) return undefined
  if (!closedCode(external.operation) ||
      (external.topic !== undefined && !closedCode(external.topic)) ||
      (external.evidence !== undefined && !closedCode(external.evidence)))
    return 'invalid' as const
  return external
}
const classified = (span: Span, ctx: SegmentContext, options?: CampusSegmentOptions) => {
  const {original, operation} = spanTexts(span, ctx)
  return campusIsRefusal(operation) ||
    Boolean(readHintDetailed(operation, true)) ||
    Boolean(options?.resolveOperation?.(operation, original))
}

/** Split an attached conjunction the punctuation policy left whole:
 * known+unknown, unknown+known, and nominal unknown+unknown each keep
 * both sides as independent segments in question order. */
function expandSpan(span: Span, ctx: SegmentContext, options?: CampusSegmentOptions): Span[] {
  // A positive transition ends a refusal even without a conjunction:
  // «ما بدي تقسيط بدي فاتورتي» must not swallow the positive half.
  const transition = [...span.text.matchAll(/\s+(?=(?:بدي|اريد|عايز)\s)/g)]
    .find(m => !ctx.protectedRanges.some(r=>span.start+m.index>=r.start&&span.start+m.index<r.end) && campusIsRefusal(span.text.slice(0, m.index)))
  if (transition) {
    const leftText = span.text.slice(0, transition.index).trim()
    const rightRaw = span.text.slice(transition.index + transition[0].length)
    const rightText = rightRaw.trim()
    if (leftText && rightText && !campusIsRefusal(rightText))
      return [...expandSpan({text: leftText, start: span.start}, ctx, options),
        ...expandSpan({text: rightText, start: span.start + transition.index +
          transition[0].length + (rightRaw.length - rightRaw.trimStart().length)}, ctx, options)]
  }
  for (const match of span.text.matchAll(/\s+(?:و(?=\S)|او\s+)/g)) {
    if(match[0].trim()==='او'&&!campusIsRefusal(spanTexts(span,ctx).operation))continue
    const leftText = span.text.slice(0, match.index).trim()
    const rightRaw = span.text.slice(match.index + match[0].length)
    if(match[0].trim()==='و'&&options?.isLexicalWawWord?.('و'+(rightRaw.match(/^\S+/)?.[0]??'')))continue
    const rightText = rightRaw.trim()
    if (!leftText || !rightText || coordinatedExamRanks(leftText,rightText)) continue
    // A contrast plus a bare interrogative cannot be an independent
    // clause (the following waw may belong to a noun, e.g. وضع).
    if(/^(?:(?:بس|لكن|ولكن)\s+)?(?:شو|ايش|كم|قديش|كام|هل|وين|متى|متي|امتى|كيف|ليش)$/.test(leftText))continue
    const leftKnown = classified({text: leftText, start: span.start}, ctx, options)
    const rightKnown = classified({text: rightText, start: span.start + match.index + match[0].length + (rightRaw.length - rightRaw.trimStart().length)}, ctx, options)
    const nominalPair = !leftKnown && !rightKnown &&
      leftText.split(/\s+/).length >= 2 && rightText.split(/\s+/).length >= 2
    if (!((leftKnown && substantive(rightText)) ||
          (rightKnown && substantive(leftText)) || nominalPair)) continue
    const rightStart = span.start + match.index + match[0].length +
      (rightRaw.length - rightRaw.trimStart().length)
    return [...expandSpan({text: leftText, start: span.start}, ctx, options),
            ...expandSpan({text: rightText, start: rightStart}, ctx, options)]
  }
  return [span]
}

const unsupportedDomains: {code: string, term: RegExp, covers: RegExp}[] = [
  {code: 'exams', term: /امتحان|اختبار/, covers: /exam/},
  {code: 'assignments', term: /واجب/, covers: /assign/},
  {code: 'certificates', term: /شهاد/, covers: /certificat/},
  {code: 'library', term: /مكتبه/, covers: /librar/},
  {code: 'thesis', term: /بحث التخرج/, covers: /thesis/},
  {code: 'director', term: /الدكتور محمد/, covers: /director/},
  {code: 'supervisor', term: /مشرفي/, covers: /supervisor/},
  {code: 'invitation', term: /دعوه/, covers: /invit|meeting/},
  {code: 'meeting', term: /اجتماع/, covers: /meeting/},
]

function segmentOf(span: Span, index: number, ctx: SegmentContext,
    options?: CampusSegmentOptions): CampusRequestSegment {
  const base = {index, start: span.start, end: span.start + span.text.length}
  const {original, operation: text} = spanTexts(span, ctx)
  if (campusIsRefusal(text)) {
    const exclusions:{topic:string;operation?:string}[] = (Object.keys(terms) as CampusRequestTopic[])
      .filter(topic => terms[topic].test(text))
      .map(topic => {
        const operation = operationOfRefusal(topic, text)
        return {topic, ...(operation ? {operation} : {})}
      })
    // Negation knows the server resolver's domains exactly as the
    // positive path does: a refused external operation excludes, it
    // never falls through to a positive read of its continuation.
    if (!exclusions.length && options?.resolveOperation) {
      const rest = text.replace(refusalLead, '').trim()
      const external = validExternal(options.resolveOperation(rest, original))
      if (external && external !== 'invalid')
        exclusions.push({topic: external.topic ?? 'external',
          operation: external.operation})
    }
    if (!exclusions.length && /^(?:و?)(?:مش طالب|ما بطلب|لا اطلب)\s+/.test(text))
      return {...base, state:'excluded',exclusions:[],evidence:['explicit-refusal']}
    if (!exclusions.length)
      return {...base, state: 'clarify', evidence: ['refusal-unresolved']}
    return {...base, state: 'excluded', exclusions,
      evidence: exclusions.map(x => `excluded:${x.topic}${x.operation ? ':' + x.operation : ''}`)}
  }
  const hint = readHintDetailed(text, true)
  if (!hint) {
    const external = validExternal(options?.resolveOperation?.(text, original))
    if (external === 'invalid')
      return {...base, state: 'clarify', evidence: ['invalid-operation-code']}
    if (external) {
      // The external path gets the same partial-match guard as the
      // local hint path: another named domain in an unsplittable
      // clause clarifies instead of being silently dropped.
      const extra = (Object.keys(terms) as CampusRequestTopic[])
        .filter(topic => topic !== external.topic && terms[topic].test(text))
      const uncovered = unsupportedDomains
        .filter(d => d.term.test(text) &&
          !d.covers.test(`${external.topic ?? ''} ${external.operation}`)&&
          !(d.code==='supervisor'&&external.operation==='meetings.schedule'&&/موعد|لقاء|اجتماع/.test(text)&&!/رسائل|ملاحظات|اسم|من مشرفي/.test(text)))
      if (extra.length || uncovered.length)
        return {...base, state: 'clarify', topic: external.topic,
          operation: external.operation,
          evidence: [external.evidence ?? 'server-operation',
            ...extra.map(topic => `extra-domain:${topic}`),
            ...uncovered.map(d => `unsupported-domain:${d.code}`)]}
      return {...base, state: 'resolved', topic: external.topic,
        operation: external.operation, evidence: [external.evidence ?? 'server-operation']}
    }
    // An unsplittable compound the planner cannot resolve is its own
    // state at its own position — never a widened whole-desk card and
    // never a licence for an extra read.
    const compound = text.split(/\s+و(?=\S)/).map(x => x.trim())
      .filter(x => substantive(x)).length > 1
    return compound
      ? {...base, state: 'compound-clarify', evidence: ['compound-unresolved']}
      : {...base, state: 'clarify', evidence: ['unresolved']}
  }
  // A partial match carrying another domain unsplittably is not a
  // licence to read only the matched half: clarify at this position.
  const domainsText = hint.operation === 'cohort-launch'
    ? text.replace(/(?:الدفعه|دفعتي|دفعتنا|الفوج)/g, ' ')
    : hint.topic === 'training' ? text.replace(/(?:امتحان|اختبار) تجريبي/g, ' ') : text
  const extra = (Object.keys(terms) as CampusRequestTopic[])
    .filter(topic => topic !== hint.topic && terms[topic].test(domainsText))
  const unsupported = /امتحان|اختبار|شهاد|مكتبه|بحث التخرج|واجب|الدكتور محمد|مشرفي|دعوه|اجتماع/.test(domainsText)
  if (extra.length || unsupported || operationEvidence(hint.topic, text).length > 1)
    return {...base, state: 'clarify', topic: hint.topic, operation: hint.operation,
      evidence: [hint.evidence, ...extra.map(topic => `extra-domain:${topic}`),
        ...(unsupported ? ['unsupported-domain'] : [])]}
  return {...base, state: 'resolved', topic: hint.topic, operation: hint.operation,
    evidence: [hint.evidence]}
}

/** Local-only access to the true normalized target and title-free
 * operation wording. Use the same protected spans as the splitter. */
export function campusRequestSegmentText(question:string,segment:Pick<CampusRequestSegment,'start'|'end'|'targetEnd'>,
  protectedNames:readonly string[]=[]){
  const normalized=normalize(question)
  const protectedRanges:{start:number;end:number}[]=[]
  for(const name of protectedNames){
    const needle=normalize(name)
    if(!needle)continue
    for(let at=normalized.indexOf(needle);at>=0;at=normalized.indexOf(needle,at+1))
      protectedRanges.push({start:at,end:at+needle.length})
  }
  if(!Number.isInteger(segment.start)||!Number.isInteger(segment.end)||segment.start<0||
    segment.end<=segment.start||segment.end>normalized.length)throw Error('INVALID_CAMPUS_SEGMENT_SPAN')
  return spanTexts({text:normalized.slice(segment.start,segment.targetEnd??segment.end),start:segment.start},{normalized,protectedRanges})
}

export function campusRequestSegments(question: string, previous?: string,
    options?: CampusSegmentOptions): CampusRequestSegments {
  const normalized = normalize(question)
  if (previous && isCampusReferenceOnly(question)) {
    const prior = campusRequestPlan(question, previous)
    if (prior.complete && prior.clauses.length === 1 && prior.clauses[0].relation === 'previous-topic') {
      const clause = prior.clauses[0]
      return {complete: true, segments: [{index: 0, start: 0, end: normalized.length,
        state: 'resolved', topic: clause.topic,
        operation: clause.operation as Exclude<CampusRequestOperation,'excluded'>,
        relation: 'previous-topic', evidence: ['previous-topic']}]}
    }
  }
  // Mask conjunctions/punctuation inside official names at equal length,
  // so no splitter can cut a name and positions stay in normalized text.
  const protectedRanges = [...(options?.protectedSpans ?? [])]
  for (const name of options?.protectedNames ?? []) {
    const needle = normalize(name)
    for (let at = normalized.indexOf(needle); needle && at >= 0;
         at = normalized.indexOf(needle, at + 1))
      protectedRanges.push({start: at, end: at + needle.length})
  }
  const masked = normalized.split('').map((ch, i) =>
    protectedRanges.some(r => i >= r.start && i < r.end) && /[و؟?،,؛;!]/.test(ch)
      ? '\uE000' : ch).join('')
  const ctx: SegmentContext = {normalized, protectedRanges}
  const spans: Span[] = []
  let cursor = 0
  for (const part of campusRequestParts(masked)) {
    const at = masked.indexOf(part, cursor)
    const start = at >= 0 ? at : cursor
    spans.push(...expandSpan({text: part, start}, ctx, options))
    cursor = start + part.length
  }
  const segments = spans.map((span, i) => segmentOf(span, i, ctx, options))
  segments.forEach((segment, i) => {
    if (protectedRanges.some(r => segment.start < r.end && r.start < segment.end))
      segment.evidence.push('protected-name')
  })
  // A syntactically complete style/politeness suffix is not a source
  // request. Merge only into an already resolved adjacent clause, before
  // refusal propagation; unknown topics and independent questions stay.
  // A sequence of closed style/politeness atoms is still only metadata.
  // The entire suffix must match: any real topic or unresolved reference
  // prevents attachment. No user wording is used to select a record here.
  const atom = /^(?:و)?(?:(?:بلا|بدون|من دون) تفاصيل(?: (?:ثانيه|اضافيه|زياده|اخرى))?|بالضبط|بالتحديد|بدقه|باختصار|بالمختصر|ببساطه|بشكل مختصر|بشكل مبسط|لو سمحت|لو تكرمت|اذا سمحت|اذا تكرمت|من فضلك|الله يرضى عليك|شكرا|فقط|بس)(?=\s|$)/
  const styleSuffix=(text:string)=>{
    let rest=text.trim(),count=0
    while(rest&&count<12){const match=atom.exec(rest);if(!match)return false;rest=rest.slice(match[0].length).trim();count++}
    return count>0&&!rest
  }
  for(let i=1;i<segments.length;){
    const segment=segments[i],prior=segments[i-1]
    if(segment.state==='clarify'&&(prior.state==='resolved'||prior.state==='excluded')&&styleSuffix(spanTexts(spans[i],ctx).operation)){
      prior.targetEnd??=prior.end
      prior.end=segment.end
      prior.evidence.push('style-suffix')
      segments.splice(i,1);spans.splice(i,1)
    }else i++
  }
  segments.forEach((segment,index)=>{segment.index=index})
  // Negation scope continues across bare nominal continuations until a
  // clear positive transition: «ما بدي القسط والفاتورة» excludes both,
  // while «…بدي فاتورتي» / an interrogative starts a positive request.
  let negationScope = false
  segments.forEach((segment, i) => {
    const text = spanTexts(spans[i], ctx).operation
    const positive = /^(?:و?(?:بس|لكن|ولكن)\s+)?(?:و?(?:بدي|اريد|عايز|شو|ايش|كم|قديش|كام|هل|متى|متي|امتى|كيف|وين|ليش))(?=\s|$)/.test(text) ||
      /(?<!ما )(?:^|\s)(?:بدي|اريد|عايز)\s/.test(text)
    if (segment.state === 'excluded') { negationScope = true; return }
    // An unresolved refusal keeps the scope open: its bare nominal
    // continuation may be inside the negation, so it must not read.
    if (segment.evidence.includes('refusal-unresolved')) {
      negationScope = true; return
    }
    if (!negationScope) return
    // Explicit contrast starts a new positive request only when the
    // following nominal/imperative has independently resolved evidence.
    // Unknown contrast remains clarification, not an authorized read.
    const contrasted=/^(?:و?(?:بس|لكن|ولكن))\s+/.test(text)
    if (positive || contrasted&&segment.state==='resolved') { negationScope = false; return }
    if(contrasted){negationScope=false;return}
    const exclusions = segment.topic || segment.operation
      ? [{topic: segment.topic ?? 'external',
          ...(segment.operation ? {operation: segment.operation} : {})}]
      : (Object.keys(terms) as CampusRequestTopic[])
          .filter(topic => terms[topic].test(text))
          .map(topic => { const operation = operationOfRefusal(topic, text)
            return {topic, ...(operation ? {operation} : {})} })
    if (!exclusions.length) return
    segment.state = 'excluded'; segment.exclusions = exclusions
    delete segment.topic; delete segment.operation
    segment.evidence = [...exclusions.map(x =>
      `excluded:${x.topic}${x.operation ? ':' + x.operation : ''}`),
      ...(segment.evidence.includes('protected-name') ? ['protected-name'] : [])]
  })
  return {segments,
    complete: segments.length > 0 &&
      segments.every(s => s.state !== 'clarify' && s.state !== 'compound-clarify')}
}
