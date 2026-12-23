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
  support: /تذكر[هة]|تذكرتي|تذاكر|(?:طلب|طلبات) الدعم|بلاغ الدعم|بلاغي|شكواي|شكوتي/,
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
const refusalLead = /^(?:و?(?:ما بدي|لا اريد|مش بدي|مش عايز|ما عايز|بدون|بلا)\s+|مش (?:ال|فاتور))/
export function campusIsRefusal(part:string):boolean {
  return refusalLead.test(normalize(part)) && !/^(?:مش عارف|مش فاهم|مش متاكد|مش قادر)/.test(normalize(part))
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

function readHint(part: string): ReadHint | undefined {
  if(terms['academic-record'].test(part))return {topic:'academic-record',operation:'transcript'}
  if(terms.training.test(part)&&!/ساعات|مد[هة]|رسوم|شهاد|وين|اين|طابق|كيف اروح/.test(part)&&
    /بدي|اريد|ممكن|شو|ايش|كم|متاح|انشط[هة]|اتدرب|تجريبي|تمارين/.test(part))return {topic:'training',operation:'plan'}
  if (/(?:كلم[هة] (?:المرور|السر)|باسورد|باسوورد)/.test(part) &&
      /نسيت|ناسي|استعاد|ارجع|استرجع|اغير|ما بتذكر/.test(part))
    return { topic: 'support', operation: 'access-guidance' }
  if (/^(?:كيف|شو طريق[هة]|شو خطوات) (?:اسجل|التسجيل|اقدّم|اقدم|التقديم)/
      .test(part) && !/دخول|حساب|دفع|التحقق/.test(part))
    return { topic: 'admissions', operation: 'application-guidance' }
  if (/فاتور/.test(part) && /كم|قديش|قيم[هة]|مبلغ|رقم|فاتورتي|اصدار|صدرت/.test(part) &&
      !/استحق|موعد السداد|اليوم|متبقي الخطة|خط[هة] الرسوم/.test(part))
    return { topic: 'finance', operation: 'invoice' }
  if (/(?:^|\s)(?:دفعت|سددت|دفعنا|سددنا)(?:$|\s|[؟?])/.test(part) &&
      /كم|قديش|كام|هل|شو|ايش/.test(part))
    return {topic:'finance',operation:'invoice'}
  if (/قسط|اقساط|تقسيط/.test(part) && /كم|قديش|باقي|ضايل|متبقي|حال[هة]|وضع|قسطي|اقساطي|تقسيطي/.test(part) && !/فاتور/.test(part))
    return {topic:'finance',operation:'installments'}
  // Cohort launch is the learner's reservation, not a lecture calendar
  // or the date of an application. The route binds it to the chosen program.
  const cohortSubject = /(?:الدفعه|دفعتي|دفعتنا|الفوج|فوجي|فوجنا)/
  const launchVerb = /(?:اطلاق|انطلاق|بدء|تفعيل|(?:ب?[يتن])?(?:بدا|بلش|فتح|نطلق))/
  if (cohortSubject.test(part) && launchVerb.test(part) &&
      /(?:متى|متي|امتى|امتي|امتا|كم|قديش|موعد|وقت|تاريخ|باقي|ضايل|متبقي|هل|شو)/.test(part) &&
      !/محاضر(?:تي|ات|ه)|امتحان|اختبار|فاتور|قسط|سداد|دفع رسوم|شهاد/.test(part) &&
      !/(?:الدفعه (?:الاولى|الاولي|الثانيه|التانيه)|دفعه ماليه)/.test(part))
    return { topic: 'admissions', operation: 'cohort-launch' }
  if (/محاضرتي|محاضراتي|الدفعة تبعتي/.test(part) && /موعد|امتى|امتي|متى|متي|جدول|الجا[ييةه]/.test(part))
    return { topic: 'lectures', operation: 'schedule' }
  if (/خط[هة] (?:ال)?دراس[هة]|تقدمي/.test(part) && /كم|قديش|باقي|ضايل|متبقي|وصلت|شو وضع|تقدمي/.test(part))
    return { topic: 'program', operation: 'progress' }
  // Inventory/status is distinct from opening or explaining a lesson.
  if (/وحدات|منهج/.test(part) && /وحداتي|منهجي|شو|ايش|بدي|اريد|ما هي|اي وحد/.test(part) &&
      !/شرح|اقرا|قراء|افتح|فتح وحد|امتحان|اختبار|تسليم/.test(part))
    return {topic:'program',operation:'units'}
  // Do not treat someone else's ticket or a request for instructions as
  // a personal read. The official reader still enforces ownership.
  if(campusSupportTarget(part).kind!=='none')return {topic:'support',operation:'status'}
  if (terms.support.test(part) && status.test(part) &&
      (personal.test(part) || /تذكرتي|طلبي للدعم/.test(part))) return { topic: 'support', operation: 'status' }
  if ((terms.admissions.test(part) || /قبولي/.test(part)) &&
      (/(?:وثائقي|مستنداتي|اوراقي|قبولي)/.test(part) ||
       (personal.test(part) && status.test(part)))) return { topic: 'admissions', operation: 'status' }
  // Public availability and a person's entitlement are independent
  // dimensions. A declarative noun need not follow an interrogative.
  // If both scopes occur in an unsplittable clause, keep it unresolved
  // for the server's bounded card candidates rather than select one.
  const {personal:ownGrant,public:publicGrant}=campusScholarshipScopes(part)
  if (ownGrant && publicGrant) return undefined
  if (publicGrant) return {topic:'scholarships',operation:'offers'}
  if (ownGrant) return {topic:'scholarships',operation:'status'}
}

// Use one clause boundary policy across the planner and scoped readers.
// A conjunction can introduce either an interrogative or an independently
// meaningful noun-first request. Do not split every word starting with و:
// the word may be a record noun, or a continuation of the same request.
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
      if (!readHint(left) || !right) continue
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
