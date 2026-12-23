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
  WHAT: 'شو ايش ماذا ما مين',
  WHETHER: 'هل ايمكن بقدر فيني مسموح',
  QUANTITY: 'كم كام قديش بكم مقدار عدد',
  WANT: 'بدي اريد عايز احتاج حاب حابب حابه',
  NOT: 'مش مو لا ليس لست',
  WITHOUT: 'بدون بلا',
  ONLY: 'فقط بس',
  AND: 'و كمان ايضا',
  OR: 'او ولا',
  WITH: 'مع',
  FROM: 'من',
  ABOUT: 'عن بخصوص',
  IN: 'في داخل',
  ON: 'على',
  LIABILITY_SELF: 'علي عليا',
  BEFORE: 'قبل',
  AFTER: 'بعد',
  NOW: 'الان هلا هلقيت حاليا حالي حاضر',
  ACADEMY: 'اكاديميه جامعه منصه',
  NEXT: 'الجاي الجايه القادم القادمه المقبل المقبله',
  PAST: 'السابق السابقه الماضي الماضيه مبارح امس',
  TODAY: 'اليوم',
  TOMORROW: 'بكره غدا',
  REMAINING: 'باقي متبقي المتبقي ضايل بقي تبقى',
  OPEN: 'فتح افتح يفتح بتفتح مفتوح مفتوحه',
  LAUNCH: 'اطلاق انطلاق انطلق ينطلق تنطلق ننطلق بتنطلق تفعيل',
  START: 'بدء بدا يبدا نبدا بلش بلشت نبلش بتبلش يبلش بدايه',
  CLOSED: 'مقفل مغلق مسكر',
  STATUS: 'حال حاله وضع صار وصل',
  MINE: 'تبعي تبعتي الخاصه خاصتي الي لي عندي باسمي لنفسي',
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
  APPLICATION: 'طلب طلبات التحاق قبول تسجيل انضم انضمام التحق التحاق سجل اسجل تسجل',
  DOCUMENT: 'وثائق اوراق مستند مستندات مرفق',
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
  ACTION_READ: 'اعرض عرض اطلع اقرأ اقرا',
  ACTION_EXPLAIN: 'اشرح شرح',
  PROCEDURE: 'خطوات خطوه اجراءات اجراء طريقه',
  ACTION_CANCEL: 'الغاء الغي اسحب سحب',
  ELIGIBILITY: 'اهليه يستحق استحقاق شروط شرط',
  COMPLETE: 'كامل مكتمل اكمل ناقص نواقص كله جميع',
  RESPONSE: 'رد جواب ردود',
  PRIVATE: 'خاص شخصي',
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
// Inputs containing contact data, tokens or credentials are not copied
// or broken into a potentially reconstructible sequence of grammar words.
const explicitPrivate = /@|https?:|www\.|(?:sk|pk|key|token)[-_][a-z0-9_-]+|(?:[0-9٠-٩۰-۹][\s.-]*){6}|(?:كلم[هة] (?:المرور|السر)|رمز التحقق|password|otp)\s*[:=]/i
function tokensFor(word: string): CampusLanguageSymbol[] | undefined {
  const direct = lexemes.get(word)
  if (direct) return [direct]
  // A clitic is emitted only if the rest is a known vocabulary word.
  // No suffix/prefix is ever applied to an arbitrary name or identifier.
  if (word.startsWith('و') && word.length > 1) {
    const rest = tokensFor(word.slice(1))
    if (rest) return ['AND', ...rest]
  }
  if (word.startsWith('ال') && lexemes.has(word.slice(2))) return [lexemes.get(word.slice(2))!]
  for (const [suffix, symbol] of [['نا','POSSESSIVE_SELF'],['ي','POSSESSIVE_SELF'],['ها','POSSESSIVE_OTHER'],['ه','POSSESSIVE_OTHER']] as const) {
    if (word.endsWith(suffix)) {
      const base = word.slice(0,-suffix.length), lexeme = lexemes.get(base)
      if (lexeme) return [lexeme,symbol]
    }
  }
}
export function projectCampusLanguage(question: string, privateValues: readonly (string|null|undefined)[] = []): CampusLanguageProjection {
  let normalized = normalize(question)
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

