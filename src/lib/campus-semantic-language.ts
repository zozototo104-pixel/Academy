import { CAMPUS_REPLY_PARTS_LIMIT } from './campus-dialogue-contract'
import { campusRequestParts } from './campus-request-plan'

/** A privacy-preserving linguistic view, not an intent classifier.
 * Every token is a fixed vocabulary symbol. Order, question operators,
 * negation and reference cues survive; user-authored words, codes and
 * record values never become string fields in the provider payload.
 * Unknown language is explicitly marked, not guessed or copied.
 */
const vocabulary = {
  WHEN: 'متى متي امتى امتي امتا موعد وقت تاريخ',
  HOW: 'كيف شلون ازاي',
  WHY: 'ليش ليه لماذا سبب',
  WHERE: 'وين اين فين',
  WHAT: 'شو ايش ماذا ما مين وش ايه اي',
  WHETHER: 'هل ايمكن بقدر فيني مسموح ممكن',
  QUANTITY: 'كم كام قديش بكم مقدار عدد',
  WANT: 'بدي بدنا اريد نريد عايز عايزين احتاج حاب حابب حابه حابين حبيت ناوي نفسي',
  NOT: 'مش مو لا ليس لست',
  WITHOUT: 'بدون بلا',
  ONLY: 'فقط بس',
  AND: 'و كمان ايضا',
  OR: 'او ولا',
  WITH: 'مع',
  FROM: 'من',
  ABOUT: 'عن بخصوص',
  IN: 'في داخل',
  ON: 'على ع',
  LIABILITY_SELF: 'علي عليا',
  BEFORE: 'قبل',
  AFTER: 'بعد',
  NOW: 'الان هلا هسا هسه هلقيت حاليا حالي حاضر',
  ACADEMY: 'اكاديميه جامعه منصه',
  NEXT: 'الجاي الجايه القادم القادمه المقبل المقبله',
  PAST: 'السابق السابقه الماضي الماضيه مبارح امس',
  TODAY: 'اليوم اليووم هاليوم',
  DAY: 'يوم نهار',
  TOMORROW: 'بكره غدا',
  REMAINING: 'باقي متبقي المتبقي ضايل بقي تبقى',
  OPEN: 'فتح افتح يفتح بتفتح مفتوح مفتوحه فاتح فاتحه',
  GATE: 'باب ابواب',
  LAUNCH: 'اطلاق انطلاق انطلق ينطلق تنطلق ننطلق بتنطلق تفعيل',
  START: 'بدء بدا ابدا يبدا نبدا بلش بلشت ابلش نبلش بتبلش يبلش بدايه',
  CLOSED: 'مقفل مغلق مسكر',
  STATUS: 'حال حاله وضع صار وصل',
  MINE: 'تبعي تبعتي الخاصه خاصتي الي لي عندي باسمي لنفسي مني',
  FIRST_PERSON: 'انا نحن احنا اني اننا',
  RELATIVE: 'اللي الذي التي الذين اللاتي',
  OTHER_PERSON: 'زميل زميلي شخص اخر صديق صديقي',
  STUDENT_ROLE: 'طالب طالبه طلبه طلاب',
  REFER_BACK: 'ها فيه فيها عنها عنه عليها عليه منها منه هادا هادي هذا هذه',
  INVOICE: 'فاتوره فاتور فواتير فاتورت',
  FEE: 'رسوم مبلغ مصاري رصيد قيمه',
  BATCH_OR_PAYMENT: 'دفعه دفعت دفع دفعات',
  COHORT: 'فوج افواج',
  INSTALLMENT: 'قسط اقساط تقسيط',
  SETTLEMENT: 'سداد سدد يسدد اسدد نسدد تسدد مسدد مدفوع دفعنا ادفع ندفع',
  PAYMENT_PROOF: 'اثبات اثباتات ايصال حواله تحويل',
  MY_PAST_ACTION: 'رفعته قدمته ارسلته سددت حولت قدمت رفعت ارسلت',
  WAITING: 'منتظر انتظار استنى يستنى نستنى منتظره',
  DURATION: 'مده فتره زمن',
  TIME_COUNT: 'انحسبت احتسبت محسوبه تحسب تحتسب',
  SCHOLARSHIP: 'منحه منح منحت اعفاء اعفائي',
  COVERAGE: 'تغطى تغطي بتغطي مشمول مشموله مغطى',
  CONTINUITY: 'تستمر مستمر مستمره استمرار تظل بتظل',
  APPLICATION: 'طلب طلبات التحاق قبول تسجيل انضم انضمام التحق التحاق سجل اسجل تسجل انتسب انتساب تسجيلات التحقت',
  DOCUMENT: 'وثيقه وثائق ورقه ورق اوراق مستند مستندات مرفق مرفقات',
  PROGRAM: 'برنامج برامج تخصص',
  PLAN: 'خطه مخطط',
  STUDY: 'دراسه دراسه دراست تقدمي تقدم',
  UNIT: 'وحده وحدات مساق مساقات',
  HUMAN: 'بشري بشريه',
  SELF_PACED: 'ذاتي ذاتيه',
  SUPERVISION: 'مشرف مشرفه اشراف',
  LECTURE: 'محاضره محاضرات محاضرت',
  MEETING: 'لقاء لقاءات اجتماع اجتماعات دعوه دعوات',
  EXAM: 'امتحان امتحانات اختبار اختبارات',
  ATTEMPT: 'محاوله محاولات',
  APPEAL: 'التماس اعتراض مراجعة مراجعه',
  ASSIGNMENT: 'واجب واجبات تكليف تكليفات',
  AGENDA: 'مهمه مهام جدول اجنده اولويه اولويات اعمال شغل نشاط انشطه',
  OBLIGATION: 'لازم مفروض مطلوب متوجب ينبغي يلزمني',
  ACTIVITY_SELF: 'اعمل اسوي انجز اخلص اباشر اتمم انهي اكمل اعمله اسويه',
  TIME_END: 'نهايه',
  HESITATION: 'محتار محتاره حيران حيرانه',
  GRADE: 'علامه علامات درجه درجات معدل نتيجه نتائج',
  CERTIFICATE: 'شهاده شهادات شهادت تخرج',
  THESIS: 'رساله رسالت بحث اطروحه مناقشه',
  TRAINING: 'تدريب دوره دورات',
  LIBRARY: 'مكتبه كتاب كتب مراجع مرجع',
  SUPPORT: 'دعم تذكره تذكرت تذاكر بلاغ عطل شكوى شكاوى',
  ACCOUNT: 'حساب حسابات دخول',
  PASSWORD: 'مرور سر باسورد باسوورد',
  ADMIN: 'اداره مدير اداري',
  ACTION_SUBMIT: 'قدم اقدم تقديم ارسل ارسال ارفع رفع',
  ACTION_READ: 'اعرض عرض اطلع اقرأ اقرا ورجيني فرجيني طلعلي اعطيني رتبلي دلني دل ورج فرج رتب',
  ACTION_EXPLAIN: 'اشرح شرح افهم فهم اتعلم تعلم',
  PROCEDURE: 'خطوات خطوه اجراءات اجراء طريقه كيفيه مسار',
  ACTION_CANCEL: 'الغاء الغي اسحب سحب',
  ELIGIBILITY: 'اهليه يستحق استحقاق شروط شرط متطلب متطلبات مطلوبات',
  COMPLETE: 'كامل مكتمل ناقص نواقص كله جميع',
  RESPONSE: 'رد جواب ردود',
  PRIVATE: 'خاص شخصي',
  CONDITION: 'لو اذا ان',
  STILL: 'لسه لسا مازال',
  OFFICE: 'مكتب مكاتب',
  DISCOURSE: 'مرحبا اهلا سلام طيب يعني شكرا عفوا تمام',
  NEW: 'جديد جديده حديث حديثه',
  GENERAL: 'عام عامه متاح متاحه متوفر متوفره معروض معروضه مطروح مطروحه عروض عندكم',
} as const

type Lexeme = keyof typeof vocabulary
export type CampusLanguageSymbol =
  | Lexeme | 'UNKNOWN' | 'PROTECTED' | 'PRIVATE_REFERENCE' | 'NUMBER_REFERENCE' | 'PLURAL' | 'POSSESSIVE_SELF' | 'POSSESSIVE_OTHER'
export type CampusLanguagePart = { symbols: CampusLanguageSymbol[]; incomplete: boolean }
export type CampusLanguageProjection = { parts: CampusLanguagePart[]; overflow: boolean }
function normalize(text: string) {
  return text.normalize('NFKC').replace(/[أإآٱ]/g,'ا')
    .replace(/[ً-ْـٰ\p{Cf}]/gu,'').replace(/ة/g,'ه').toLowerCase()
}
const lexemes = new Map<string, Lexeme>()
for (const [symbol, words] of Object.entries(vocabulary)) {
  for (const word of words.split(/\s+/)) lexemes.set(normalize(word), symbol as Lexeme)
}
/** The initial waw can be part of a recognized lexical word (وصل، وضع،
 * وثائق); splitting it must not invent a second request. */
export function isCampusLexicalWawWord(word:string):boolean {
  const normalized=normalize(word)
  const symbol=tokensFor(normalized)?.[0]
  return normalized.startsWith('و')&&normalized.length>1&&symbol!==undefined&&['STATUS','DOCUMENT','ASSIGNMENT','UNIT','WHEN'].includes(symbol)
}
// Inputs containing contact data, tokens or credentials are not copied
// or broken into a potentially reconstructible sequence of grammar words.
const explicitPrivate = /@|https?:|www\.|(?:sk|pk|key|token)[-_][a-z0-9_-]+|(?:[0-9٠-٩۰-۹][\s.-]*){6}|(?:كلم[هة] (?:المرور|السر)|رمز التحقق|password|otp)\s*[:=]/i
function tokensFor(word: string): CampusLanguageSymbol[] | undefined {
  const direct = lexemes.get(word)
  if (direct) return [direct]
  // Palestinian demonstrative h-al marks a known entity/time, not an
  // arbitrary label. Bare DAY alone is not today's calendar day.
  if(word.startsWith('هال')&&word.length>3){
    const stem=lexemes.get(word.slice(3))
    if(stem==='DAY')return ['TODAY']
    if(stem)return [stem]
  }
  // Inflected self-directed actions take an object pronoun, not
  // another account owner. Only a known verb stem is accepted.
  for(const suffix of ['ني','لي','ها','ه'] as const){
    if(!word.endsWith(suffix))continue
    const stem=word.slice(0,-suffix.length),action=lexemes.get(stem)??(/^[تب]/.test(stem)?lexemes.get(stem.slice(1)):undefined)
    if(action==='ACTIVITY_SELF')return ['ACTIVITY_SELF']
    if(action==='ACTION_READ'||action==='ACTION_EXPLAIN')return [action]
  }
  // A clitic is emitted only if the rest is a known vocabulary word.
  // No suffix/prefix is ever applied to an arbitrary name or identifier.
  if (word.startsWith('و') && word.length > 1) {
    const rest = tokensFor(word.slice(1))
    if (rest) return ['AND', ...rest]
  }
  if (word.startsWith('ال') && lexemes.has(word.slice(2))) return [lexemes.get(word.slice(2))!]
  // Arabic attached prepositions can preserve a known semantic noun,
  // without emitting the original word or guessing unknown names.
  if ((word.startsWith('ب') || word.startsWith('ل')) && word.length > 2) {
    const stem=word.slice(1)
    const item=lexemes.get(stem)??(stem.startsWith('ال')?lexemes.get(stem.slice(2)):word.startsWith('لل')?lexemes.get(stem.slice(1)):undefined)
    if(item) return [word.startsWith('ب')?'WITH':'ON',item]
  }
  for (const [suffix, symbol] of [['نا','POSSESSIVE_SELF'],['ي','POSSESSIVE_SELF'],['ها','POSSESSIVE_OTHER'],['ه','POSSESSIVE_OTHER']] as const) {
    if (word.endsWith(suffix)) {
      const base = word.slice(0,-suffix.length), lexeme = lexemes.get(base)??(base.endsWith('ت')?lexemes.get(base.slice(0,-1)+'ه'):undefined)
      if (lexeme) return [lexeme,symbol]
    }
  }
}
export function projectCampusLanguage(question: string, privateValues: readonly (string|null|undefined)[] = []): CampusLanguageProjection {
  // Epistemic uncertainty is not a refusal. Preserve it as its own
  // speech-act symbol across both the source and composition stages.
  let normalized = normalize(question).replace(/(?:^|\s)(?:مش|مو|ما)\s+(?:عارف|عارفه|فاهم|فاهمه|متاكد|متاكده|بعرف|بفهم)(?=\s|$)/gu,' محتار ')
  // An exact known private name/title is only a reference marker.
  // Its characters never reach the model; the rest of the question
  // can still describe what the person wants about their selected record.
  const privateStrings = privateValues.filter((value): value is string=>typeof value==='string'&&value.trim().length>=3)
    .map(normalize).sort((a,b)=>b.length-a.length)
  for(const value of privateStrings) normalized=normalized.split(value).join(' \uE000 ')
  const rawParts = campusRequestParts(normalized)
  const overflow = rawParts.length > CAMPUS_REPLY_PARTS_LIMIT
  return {overflow, parts:rawParts.slice(0,CAMPUS_REPLY_PARTS_LIMIT).map(part => {
    if (explicitPrivate.test(part)) {
      return {symbols:['PROTECTED'],incomplete:true}
    }
    const symbols: CampusLanguageSymbol[] = []
    let incomplete = false
    for (const word of part.match(/\uE000|[\p{L}]+|[\p{N}]+/gu) ?? []) {
      const found: CampusLanguageSymbol[] = word==='\uE000' ? ['PRIVATE_REFERENCE'] : /^\p{N}+$/u.test(word) ? ['NUMBER_REFERENCE'] : tokensFor(word) ?? ['UNKNOWN']
      if (found.includes('UNKNOWN')) incomplete = true
      for (const token of found) {
        if (token === 'UNKNOWN' && symbols.at(-1) === 'UNKNOWN') continue
        if (symbols.length >= 64) { incomplete = true; break }
        symbols.push(token)
      }
    }
    return {symbols,incomplete}
  })}
}


/** Public source selection cannot infer the role of an unclassified
 * word from where it appears in the sentence. Known discourse, action,
 * time and institutional words retain their semantics; an unknown
 * governing target (before or after the domain, with any preposition)
 * instead requires clarification. Verified official titles are removed
 * by the scoped planner before invoking this common guard. */
export function campusHasUnknownPublicTarget(text:string):boolean {
  const projection=projectCampusLanguage(text)
  return projection.overflow||projection.parts.some(part=>part.incomplete||
    part.symbols.some(symbol=>['UNKNOWN','PROTECTED','NUMBER_REFERENCE','OTHER_PERSON','POSSESSIVE_OTHER'].includes(symbol)))
}
