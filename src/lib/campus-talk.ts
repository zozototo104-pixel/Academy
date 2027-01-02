import { campusPublicServiceAccessReply } from './campus-public-service-access'
import { studyModeLabelAr } from './study-mode-choice'
import { asksProgramProgress } from './supervisor-record-question'
import { studentSchedule, type ScheduleEntry } from './campus-schedule'
import { campusDoor, paymentReview, restrictedCampusAccount } from './campus-door'
import { officeIntent } from './campus-specialties'
import { emailSteps, passwordRecoverySteps, examStepsFor, retrySteps, raiseSteps, grantStepsFor, registrationStepsFor, trackingSteps, paymentSteps } from './campus-procedures'
import { directory, faculty, halls } from '../components/campus/campus-data'
import { asksGradeReview, asksTuitionInstallment, asksExamRecord, campusDestination, suggest, type CampusIntent } from './campus-intents'
import { campusActionSupportedScopes, type CampusOfficialActionKind } from './campus-dialogue-actions'
import type { CampusContext } from './campus-context'

const publishing = /(?:نشر|انشر|تحكيم|احكم).{0,30}(?:بحث|بحوث|ابحاث|ورق)|(?:بحث|بحوث|ابحاث|ورق).{0,30}(?:تحكيم|للنشر|نشره)/
const ceremony = /حفل.{0,18}تخرج|حفل.{0,18}تخرجي|احتفال.{0,18}تخرج|تخرج.{0,28}(?:حفل|احتفال)|صور[هة] التخرج|منصه التخرج/
const explicitCertificateDocument = (text: string) =>
  /شهاد[هة]|شهادتي|شهاداتي/.test(text) &&
  /بدون.{0,8}(?:حفل|احتفال)|ما بدي.{0,10}(?:حفل|احتفال)|لا اريد.{0,10}(?:حفل|احتفال)|الشهاد[هة] (?:بس|فقط)|(?:بس|فقط) الشهاد[هة]/.test(text)
// The fallback service door must follow the official destination/role guard.
// A role that cannot open a destination is never handed that button, and the
// door never invents a different destination for it.
const serviceDoorKinds: Readonly<Record<string, CampusOfficialActionKind>> = {
  '/dashboard?tab=supervision': 'open_supervision',
  '/dashboard?tab=lectures': 'open_lectures',
  '/dashboard?tab=certs': 'open_certificates',
  '/dashboard?tab=payments': 'open_payments',
  '/apply?tab=track': 'track_application',
  '/login': 'open_login',
  '/contact': 'open_support_contact',
}
function serviceDoorAllowed(href: string, role: string | undefined): boolean {
  const kind = serviceDoorKinds[href]
  // A context without a role keeps the previous behaviour; every live campus
  // context carries the verified role, and the click guard still re-checks it.
  return !kind || !role || campusActionSupportedScopes(kind, role).length > 0
}

const desks = [
  'reception', 'admissions-officer', 'finance-scholarships', 'academic-supervisor',
  'advisor', 'lecturer', 'exams-appeals', 'research', 'administration', 'support',
] as const
type Desk = typeof desks[number]
export type Question = { desk: Desk; question: string; programId?: string }
type Card = CampusContext['cards'][number]

// The action label may change independently of the record it opens.
const isSemesterAppeal = (card: Card) => card.recordType === 'semester-appeals' || card.label === 'حالة الفصل والالتماس'
const isExamRecord = (card: Card) => isSemesterAppeal(card) ||
  ['امتحانات البرنامج','فتح التقييمات','مراجعة درجات الامتحانات'].includes(card.label)

function isDesk(value: unknown): value is Desk {
  return desks.some(desk => desk === value)
}

export function parseCampusQuestion(value: unknown): Question | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { desk: office, question, programId } = value as Record<string, unknown>
  const desk = office === 'faculty-exams' ? 'exams-appeals' : office
  if (!isDesk(desk) || typeof question !== 'string' || !question.trim() || question.length > 500) return null
  if (programId != null && (typeof programId !== 'string' || programId.length > 128)) return null
  return { desk, question: question.trim(), programId: programId?.trim() || undefined }
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـ]/g, '').replace(/ى/g, 'ي')
}

type Topic = {
  desk: Desk
  advice: string
  cards?: (card: Card) => boolean
  personal?: boolean
  showSupervisor?: boolean
}

// Keep tuition, eligibility and academic decisions outside the language layer.
// Only the session reader supplies facts. No provider receives a student's data.
function resolveTopic(intent: CampusIntent, text: string, signedIn = false, state?: string): Topic {
  switch (intent) {
    case 'bug': return { desk: 'support',
      advice: 'احتفظ بنص الخطأ واسم الصفحة ووقت المشكلة. احفظ بياناتك قبل التحديث، ثم جرّب متصفحًا محدثًا. إذا وقع العطل بعد الإرسال أو الدفع فتأكد من حالة الطلب أو الفاتورة قبل تكراره. أرسل للدعم الخطوات وصورة بعد إخفاء بياناتك الخاصة.' }
    case 'login':
      if (!/نسيت|استعاد|باسورد|كلم[ةه] (?:السر|المرور)/.test(text)) return { desk: 'support', advice: emailSteps }
      return { desk: 'support', advice: passwordRecoverySteps + '\n' + emailSteps }
    case 'escalate':
      if (/رقمكم|واتس|العنوان|موقعكم|ايميل|اتواصل مع الاكاديمي/.test(text))
        return { desk: 'reception', advice: 'اختر وسيلة التواصل الرسمية أدناه. اذكر البرنامج والخدمة المطلوبة. عند متابعة طلب سابق جهّز كود التتبّع لمراسلتك الخاصة مع الإدارة، ولا تضعه في الحوار العام.' }
      return { desk: 'administration',
      advice: 'للتصعيد افتح التواصل مع الأكاديمية وأرسل ملخصًا واحدًا. مثال «راجعت مكتب … بخصوص … بتاريخ … وكانت النتيجة … وأطلب مراجعة …». أرفق الإثبات بعد إخفاء أي رمز أو بيانات مالية واحتفظ بنسخة للمتابعة. لم تُرسل شكوى من هذا الحوار.' }
    case 'scholarship': return { desk: 'finance-scholarships', cards: card => ['مراجعة المنحة', 'منحة ممتلئة'].includes(card.label),
        advice: grantStepsFor(signedIn) }
    case 'installments': return { desk: 'finance-scholarships', personal: true,
      cards: card => ['خطة الرسوم والتقسيط','حالة التقسيط','مراجعة الفاتورة','سجل المدفوعات'].includes(card.label),
      advice: 'للتقسيط، افتح المدفوعات واختر خطة البرنامج. إن ظهر التماس التقسيط فاكتب المبلغ المتاح والسبب والجدول المقترح ثم أرسله وتابع القرار. عند وجود فاتورة مفتوحة تابعها قبل إنشاء دفعة أخرى. للاسترداد أرسل للإدارة رقم الفاتورة وسبب الطلب وتاريخ الدفع واطلب قرارًا مكتوبًا. لا يُعتمد أي منهما تلقائيًا.' }
    case 'pay': return { desk: 'finance-scholarships',
      advice: paymentSteps,
      personal: true, cards: card => ['مراجعة الفاتورة','سجل المدفوعات'].includes(card.label) }
    case 'appeal':
    case 'attempts':
    case 'renew':
      return { desk: 'exams-appeals', personal: true,
        advice: intent !== 'appeal' || /التماس|اعترض|اعتراض|اعاد|اعيد|انتهي|انتهت|الوقت خلص|خلص الوقت|خلص وقت|فاتني|راح علي|رسبت|تظلم/.test(text)
          ? retrySteps
          : /(?:اقدم|تقديم|ابدا|ادخل|افتح|اعمل|احل).{0,28}(?:امتحان|اختبار)|امتحن|اختبر/.test(text)
            ? examStepsFor(signedIn) : /رفع|اعتماد|خلصت|انهيت|سلمت/.test(text) ? raiseSteps : examStepsFor(signedIn),
        cards: card => card.label === 'فتح التقييمات' || card.label.includes('التماس') || isSemesterAppeal(card) || (intent === 'renew' && card.label === 'فتح البرنامج') }
    case 'certificates':
      if (ceremony.test(text)) return { desk: 'research',
        advice: 'سجّل الدخول بحساب الخريج وافتح «شهاداتي» ثم «حفلات تخرّجي». اختر دعوة البرنامج الصحيح وراجع الموعد. إذا لم تظهر الدعوة راجع حالة الشهادة وأي شرط معلّق قبل التواصل مع الإدارة. ادخل القاعة وحرّك شخصيتك نحو المنصة حتى يظهر «استلام الشهادة» قرب اللجنة. استلم مرة واحدة ثم اختر «تحميل الصورة التذكارية». إذا انقطع الاتصال بعد الاستلام افتح رابط الدعوة نفسه لاستعادة الصورة فقط. لا يُعاد الحفل ولا تصدر شهادة ثانية. لتنزيل الشهادة نفسها ارجع إلى «شهاداتي».' }

      if (/تحقق|صح[ةه]|اصلي[ةه]|مزور|توثيق/.test(text)) return { desk: 'research',
        advice: 'افتح التحقق الرسمي من الشهادة وأدخل معرّف الوثيقة في النموذج هناك. طابق بيانات النتيجة مع الوثيقة. إذا لم تظهر نتيجة، راجع الكتابة واطلب من الإدارة التحقق قبل الحكم على صلاحيتها.' }
      return { desk: 'research', personal: true,
      advice: 'افتح شهاداتي واختر وثيقة البرنامج الصحيح. راجع كتابة اسمك وعنوان البرنامج قبل تنزيل النسخة المتاحة. إن لم تظهر، تحقق من اعتماد النتيجة أولًا، ثم أرسل للإدارة اسم البرنامج وتاريخ إتمامه لطلب مراجعة الإصدار.',
      cards: card => card.label === 'فتح الشهادات' || !!card.completionId }
    case 'research':
      if (publishing.test(text)) return { desk: 'research',
        advice: 'سجّل الدخول وافتح «بوابة الباحث». راجع حالة اعتمادك ثم اختر «رفع بحث علمي جديد (نشر أو تحكيم)» إذا كان متاحًا. أرفق ملف البحث وأكمل العنوان والملخص والكلمات المفتاحية والتخصص. إذا كان البحث محكّمًا واخترت النشر، أقرّ بالتحكيم وأدخل أسماء اللجنة وأرفق إثباتها إن توفر، ثم أرسل طلب النشر للإدارة. إذا احتجت تحكيمًا، اختر مسار التحكيم وسرعته وراجع الرسوم قبل الإرسال. سدّد فاتورة التحكيم إذا صدرت، ثم تابع حالة البحث وملاحظات اللجنة في البوابة. عند طلب تعديلات اختر «تعديل ورفع النسخة المعدّلة» ثم احفظ وأرسل النسخة الجديدة. الإرسال لا يضمن النشر.' }
      if (/مراجع|اقتراح موضوع|موضوع بحث|خطة البحث|خطه البحث|مصادر|كيف اكتب/.test(text)) return { desk: 'research',
        advice: 'ابدأ بسؤال محدّد يذكر الفئة والمشكلة والنطاق. مثال «ما علاقة انتظام الحضور بإتمام المقررات لدى طلاب التعليم عن بُعد؟». اكتب الهدف وكيف تقيس كل متغيّر، ثم حدّد العيّنة وطريقة جمع البيانات وراجع الموافقات المطلوبة مع المشرف قبل الجمع. لكل مرجع سجّل المؤلف والعنوان والسنة والناشر والرابط أو المعرّف، واربط كل اقتباس بمصدره. استخدم الأبحاث المنشورة في المكتبة لمقارنة المناهج، وراجع نمط التوثيق المعتمد لبرنامجك قبل التسليم.' }

      if (/باحث|اعتماد بحثي|اعتماد باحث/.test(text)) return { desk: 'research',
        advice: 'راجع شروط اعتماد الباحث في خدمة الأبحاث، وافتح الطلب إذا كان التقديم متاحًا.',
        cards: card => card.href.startsWith('/apply?program=') }
      return { desk: 'research', personal: true,
        advice: 'اختر برنامجك ثم بحث التخرج. راجع حالة آخر تسليم وملاحظات المشرف. عند طلب التعديل جهّز النسخة المصححة وارفعها في نفس الملف ثم تأكد من ظهور حالة التسليم. إذا جُدولت المناقشة فراجع موعدها وتعليمات الدخول من حسابك.',
        cards: card => card.label === 'بحث التخرج' || card.href.includes('tab=thesis') }
    case 'mode': return { desk: 'admissions-officer',
      cards: card => card.label === 'أنماط الدراسة والدفعة',
      advice: 'عند التسجيل تختار نمطًا واحدًا: ذاتي بالذكاء يبدأ فورًا، أو محاضر بشري ينتظر إطلاق الدفعة، بنفس الرسوم والقواعد. لا تبديل بعد الاختيار، إلا أن المنتظر قبل الإطلاق يستطيع التحويل مجانًا للذاتي في نفس البرنامج.' }
    case 'lecture':
      if (/دفعتي|اسم الدفعة|جدول الدفعة/.test(text) && !/محاضر|زوم|zoom|lecture/.test(text)) return { desk: 'lecturer',
      advice: 'راجع جدول الدراسة في البرنامج لمعرفة مواعيد دفعتك.',
      personal: true, cards: card => card.label === 'جدول الدراسة' }
      if (state === 'GRADUATED') return { desk: 'lecturer', personal: true,
        advice: 'تخرجت من هذا البرنامج، فلا محاضرات قادمة ولا انضمام جديد لهذا التسجيل. وجهتك قاعة الخريجين وشهادتك.',
        cards: card => ['حالة المحاضرات'].includes(card.label) }
      if (state === 'EXPIRED') return { desk: 'lecturer', personal: true,
        advice: 'انتهت مدة دراستك في هذا البرنامج، فلا انضمام لمحاضرات جديدة قبل مراجعة التجديد مع الإدارة.',
        cards: card => ['حالة المحاضرات'].includes(card.label) }
      return { desk: 'lecturer',
      advice: 'طابق اسم دفعتك ووقت المحاضرة بتوقيت غزة ثم اختر المحاضرة في جدول البرنامج. افتح «المحاضرات» في برنامجك واضغط الانضمام عند إتاحته. عند استخدام Zoom اسمح بفتح نافذته. الانضمام وحده لا يُحتسب حضورًا، المشرف يؤكد الحضور الفعلي. راجع «حضوري وغيابي» وابحث عن «حضور مؤكّد». إن لم يظهر رغم حلول الموعد فتأكد من البرنامج والدفعة وأرسل للدعم عنوان اللقاء ووقته دون مشاركة رابط خاص.',
      personal: true, cards: card => ['فتح المحاضرات','حالة المحاضرات','جدول الدراسة'].includes(card.label) }
    case 'contact': return { desk: 'advisor',
      advice: 'افتح الإشراف في البرنامج المحدد. عند وجود مشرف بشري راجع اسم المستلم، اذكر الوحدة وما حاولت حله ثم أرسل الرسالة. لطلب لقاء اقترح وقتين ومنطقتك الزمنية وانتظر تأكيد المشرف. إذا ظهر المشرف الذكي اطرح سؤال الدرس في محادثته.',
    personal: true, showSupervisor: true }
    case 'progress':
      if (/واجب|تكليف/.test(text)) return { desk: 'academic-supervisor', personal: true,
        advice: 'حدّد الفصل وعنوان الواجب من القائمة المنشورة. اقرأ تعليمات التسليم ثم أرفق الملف في بطاقة الواجب وأكّد الإرسال. تحقّق من ظهور التسليم، فالرفع وحده لا يثبت الاجتياز. إذا أُغلقت النافذة راجع أهلية التماس إعادة التسليم في البطاقة.' }
      if (/كتاب|كتب/.test(text)) return { desk: 'academic-supervisor', personal: true,
        advice: 'طابق الكتاب والفصل في مواد البرنامج. قد تتدرج إتاحة المحتوى حسب خطة دفعتك. عند غياب مادة اذكر عنوانها ورقم الفصل للمشرف ليتحقق من إتاحتها لحسابك.' }
      return { desk: 'academic-supervisor', personal: true,
        cards: card => ['تقدّمي في الوحدات','حالة الفصل الثاني','فتح البرنامج'].includes(card.label),
        advice: 'ابدأ بأول وحدة متبقية أعلاه ثم راجع واجباتها ونتائج اختباراتها. إكمال القراءة وحده لا يعني اعتماد نتيجة الفصل.' }
    case 'semester-two': return { desk: 'academic-supervisor', personal: true,
      cards: card => isSemesterAppeal(card) || ['حالة الفصل الثاني','تقدّمي في الوحدات','فتح البرنامج'].includes(card.label),
      advice: 'طابق البرنامج ثم افتح «تحقّق من الفصول والامتحانات والاعتراضات» في مكتب المتابعة الدراسية. راجع سبب الإغلاق المعروض. إذا كان المطلوب نتيجة لم تعتمد بعد، تابع اعتمادها مع المشرف قبل إعادة الاختبار. عند استكمال المتطلبات أعد التحقق وراجع جدول البرنامج.' }
    case 'status': return { desk: 'admissions-officer',
      advice: trackingSteps,
      personal: true, cards: card => card.href === '/apply?tab=track' }
    case 'register': return { desk: 'admissions-officer',
      advice: registrationStepsFor(signedIn),
      cards: card => card.href.startsWith('/apply?program=') }
  }
}

type CampusReply = {
  publicAccessCondition?: string
  schedule?: ScheduleEntry[]
  hallId?: string
  desk: Desk
  intent?: string
  answer: string
  actions?: { label: string; href: string }[]
  researcher?: boolean
}


// Absence is a fact too: name what was looked for, why it is missing and the
// next step. A record holder never receives a bare generic fallback.
function absence(intent: string, context: CampusContext, programTitle?: string): string {
  const where = programTitle ? ' لبرنامج «' + programTitle + '»' : ''
  if (context.role==='VISITOR') return 'حسابك حساب زائر. تظهر الخدمات الدراسية الشخصية بعد الالتحاق وتفعيل البرنامج.'
  if (!context.name) return 'هذا يخص سجلًا شخصيًا، وأنت تتصفح كزائر فلا أرى سجلات أحد. سجّل الدخول بحساب الطالب ثم أعد السؤال لأقرأ سجلك أنت.'
  switch (intent) {
    case 'lecture': return 'لا محاضرة قادمة مسجلة' + where + ' في جدولك الآن. راجع اللقاءات والتسجيلات المتاحة في قاعة المحاضرات.'
    case 'research': return 'لا تسليم رسالة أو بحث تخرج مسجل' + where + ' في سجلك. راجع متطلبات البحث في برنامجك لمعرفة إن كانت مرحلتك تسمح بالتسليم.'
    case 'certificates': return 'لا شهادة صادرة أو معلّقة' + where + ' في سجلك. الشهادة تظهر بعد إتمام البرنامج واعتماد النتيجة واستيفاء الرسوم. راجع حالة إتمامك في لوحة الطالب.'
    case 'pay': return 'لا فاتورة غير مسددة' + where + ' في سجلك المعروض. راجع سجل المدفوعات في لوحتك للتحقق من كل الفواتير والإيصالات.'
    case 'installments': return 'لا طلب تقسيط مسجل' + where + ' في سجلك، ولا فاتورة مفتوحة معروضة هنا. التقسيط يُطلب من المدفوعات بذكر المبلغ المتاح والجدول المقترح، وقراره للإدارة.'
    case 'progress': return 'لا وحدات معتمدة محسوبة' + where + ' بعد في سجلك. إن بدأت حديثًا فتقدّمك يظهر بعد إكمال أول وحدة، وإن أتممت وحدات ولم تظهر فاطلب مراجعة بشرية من هذا المكتب.'
    case 'contact': return 'لا مشرف معيّن ظاهر' + where + ' في جلستك. التعيين يظهر في صفحة الإشراف بعد قبول الطلب، وإن طال الانتظار اطلب مراجعة بشرية.'
    case 'status': return 'لا طلب التحاق ظاهر في جلستك. إن قدمت بحساب آخر سجّل به، أو تتبّع الطلب بكود التتبع من صفحة التتبع.'
    case 'appeal': case 'attempts': case 'renew': return 'لا تقييم أو التماس ظاهر' + where + ' في سجلك. المحاولات والالتماسات تظهر داخل البرنامج عند نشر التقييم أو إغلاق نافذة الوحدة.'
    case 'mode': return 'لا دفعة بشرية معلنة لهذا البرنامج حاليًا، والدراسة الذاتية بالذكاء متاحة للبدء فورًا بنفس الرسوم.'
    default: return 'بحثت في سجلك' + where + ' ولم أجد ما يطابق هذا السؤال تحديدًا. اكتب اسم الخدمة أو البرنامج، أو اطلب مراجعة بشرية من هذا المكتب وسيراجعها موظف.'
  }
}

const compositeTopics: { id: string; title: string; match: RegExp; desk: Desk;
  cards: (card: Card) => boolean }[] = [
  { id: 'lecture', title: 'المحاضرات', match: /محاضر|زوم|zoom/, desk: 'lecturer',
    cards: c => ['فتح المحاضرات','حالة المحاضرات','جدول الدراسة'].includes(c.label) },
  { id: 'research', title: 'الرسالة والبحث', match: /رسال|اطروح|مناقش|بحث التخرج/, desk: 'research',
    cards: c => c.label === 'بحث التخرج' || c.href.includes('tab=thesis') },
  { id: 'certificates', title: 'الشهادة', match: /شهاد/, desk: 'research',
    cards: c => ['فتح الشهادات','شهادة إتمام البرنامج','مراجعة استحقاق الشهادة'].includes(c.label) },
  { id: 'pay', title: 'الدفع والفواتير', match: /فاتور|فواتير|ادفع|سداد|دفع(?!تي)/, desk: 'finance-scholarships',
    cards: c => ['مراجعة الفاتورة','سجل المدفوعات'].includes(c.label) },
  { id: 'scholarship', title: 'المنح', match: /منح|اعفا/, desk: 'finance-scholarships',
    cards: c => ['مراجعة المنحة','منحة ممتلئة'].includes(c.label) },
  { id: 'assignments', title:'الواجبات',match:/واجب|تكليف/,desk:'academic-supervisor',
    cards:c=>c.label==='واجبات البرنامج' },
  { id: 'progress', title: 'التقدّم', match: /تقدم|وصلت|وحدات|دراستي|قراء[هة]|اقرا/, desk: 'academic-supervisor',
    cards: c => ['تقدّمي في الوحدات','حالة الفصل الثاني'].includes(c.label) },
  { id: 'appeal', title: 'الامتحانات والالتماسات', match: /امتحان|اختبار|التماس|محاول|لمتحان|امتحنات|اختبارت/, desk: 'exams-appeals',
    cards: c => isExamRecord(c) || c.label.includes('التماس') },
  { id: 'contact', title: 'المشرف', match: /مشرف/, desk: 'advisor',
    cards: c => c.label === 'فتح الإشراف' },
  { id: 'status', title: 'طلب الالتحاق', match: /طلب الالتحاق|حالة طلبي|تتبع/, desk: 'admissions-officer',
    cards: c => c.href === '/apply?tab=track' },
  { id: 'installments', title: 'التقسيط والاسترداد', match: /تقسيط|قسط|اقساط|استرد/, desk: 'finance-scholarships',
    cards: c => ['خطة الرسوم والتقسيط','حالة التقسيط','مراجعة الفاتورة'].includes(c.label) },
]

function dedupeLines(lines: string[]) {
  const seen = new Set<string>()
  return lines.filter(line => {
    const key = normalize(line)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function compositeReply(topics: typeof compositeTopics, context: CampusContext,
  programId: string | undefined, programTitle: string | undefined): CampusReply {
  const sections: string[] = []
  const actions: { label: string; href: string }[] = []
  const expired = context.programs.find(p=>p.id===programId && p.state==='EXPIRED')
  if (expired) {
    sections.push('انتهت مدة الدراسة في «'+expired.title+'». يمكنك مراجعة التجديد والنتائج السابقة من البرنامج.')
    actions.push({label:'مراجعة التجديد',href:'/dashboard/program/'+encodeURIComponent(expired.id)})
  }
  topics.forEach((topic, index) => {
    const cards = context.cards.filter(c => c.desk === topic.desk && topic.cards(c) &&
      (!programId || c.programId === programId))
    if (topic.id === 'certificates') cards.sort(completionFirst)
    const lines = cards.map(c => c.title + ' — ' + c.detail)
    if (topic.id === 'contact' && programTitle) {
      const program = context.programs.find(p => p.id === programId) ??
        (context.programs.length === 1 ? context.programs[0] : undefined)
      if (program?.supervisor) lines.unshift('مشرفك في «' + program.title + '» هو ' + program.supervisor)
    }
    if (!lines.length && expired) lines.push(topic.id==='lecture'
      ? 'لا توجد محاضرات متاحة لهذا التسجيل بعد انتهاء مدته.'
      : 'لا يظهر سجل مؤكّد لهذا البند في «'+expired.title+'». راجع تفاصيل البرنامج أو تواصل مع الإدارة.')
    if (!lines.length && topic.id==='lecture' && context.programs.some(p=>p.id===programId && p.state==='active' && p.studyMode==='AI_SELF_STUDY'))
      lines.push('الدراسة ذاتية في «'+programTitle+'»، ولا توجد محاضرات دفعة لهذا النمط.')
    if (topic.id==='lecture' && programId && context.programs.some(p=>p.id===programId && p.lectures && p.state==='active')) {
      const base='/campus/lectures/'+encodeURIComponent(programId)
      const meetings={label:'لقاءاتي مع المشرف',href:base+'?view=meetings'}
      const recordings={label:'المحاضرات المنشورة',href:base+'?view=recordings'}
      if (cards.some(c=>c.label==='فتح المحاضرات')) {
        actions.push(meetings,recordings)
      } else {
        lines.push('لا لقاءات جارية أو قادمة في جدول «'+programTitle+'». يمكنك تصفّح التسجيلات المنشورة في القاعة.')
        actions.push(recordings,meetings)
      }
      lines.push('اعتماد الحضور الرسمي بيد المحاضر أو الإدارة. الجلوس في القاعة وحده لا يسجّل حضورك.')
      sections.push((index+1)+') '+topic.title+': '+lines[0]+(lines.length>1?'\n'+lines.slice(1).join('\n'):''))
      return
    }
    if (!lines.length && context.programs.some(p=>p.id===programId && p.state==='GRADUATED')) {
      lines.push('تخرجت من «'+programTitle+'». '+(topic.id==='research'?'لا تسليم رسالة مؤكد في سجلك لهذا البرنامج.':'لا يظهر سجل مؤكد لهذا البند.')+' راجع شؤون الخريجين.')
      if (!actions.some(a=>a.href==='/campus/graduation')) actions.push({href:'/campus/graduation',label:'الانتقال لقاعة الخريجين'})
    } else if (!lines.length) {
      lines.push(absence(topic.id, context, programTitle))
      if (topic.id==='research' && programId && context.programs.some(p=>p.id===programId && p.state==='active'))
        actions.push({label:'مراجعة متطلبات البحث',href:'/dashboard/program/'+encodeURIComponent(programId)+'?tab=thesis'})
    }
    sections.push((index + 1) + ') ' + topic.title + ': ' + lines[0] + (lines.length > 1 ? '\n' + lines.slice(1).join('\n') : ''))
    for (const card of cards) if (!actions.some(a => a.href === card.href))
      actions.push({ label: card.label + ' · ' + card.title, href: card.href })
  })
  return { desk: topics[0].desk, intent: topics.map(t => t.id).join('+'),
    answer: dedupeLines(sections.flatMap(section=>section.split('\n'))).join('\n'), actions }
}

// A newer accreditation must never displace the programme completion in a reply.
function completionFirst(a: Card, b: Card) {
  return Number(!!b.completionId) - Number(!!a.completionId)
}

function certificateDocumentReply(context: CampusContext, programId?: string): CampusReply {
  const records=context.cards.filter(c=>c.desk==='research' && ['فتح الشهادات','شهادة إتمام البرنامج','مراجعة استحقاق الشهادة'].includes(c.label) && (!programId||c.programId===programId))
  const pending=records.some(c=>c.label==='مراجعة استحقاق الشهادة')
  const certificateDoor = serviceDoorAllowed('/dashboard?tab=certs', context.role)
  const actions: {label:string;href:string}[] = certificateDoor
    ? [{label:'فتح شهاداتي',href:'/dashboard?tab=certs'}] : []
  const lines=records.sort(completionFirst).map(c=>c.title+' — '+c.detail)
  if (!context.name) lines.push('سجّل الدخول بحساب الطالب الذي أنهيت منه البرنامج.')
  else if (!records.length) lines.push('لا تظهر شهادة مؤكدة ضمن السجلات المتاحة لهذا الاختيار. راجع حالة إتمام البرنامج واعتماد النتيجة.')
  // The wording follows the door: a role that cannot open the certificates
  // office is never told to open it, and no personal record is claimed for it.
  lines.push(certificateDoor
    ? 'افتح «شهاداتي» من هذا المكتب. اختر البرنامج وراجع بيانات الوثيقة قبل تحميلها.'
    : 'عرض الشهادات الشخصية يخص حساب الطالب صاحب الشهادة، ودور حسابك الحالي لا يفتح هذا المكتب.')
  if (pending && certificateDoor) {
    lines.push('راجع سبب التعليق أعلاه. إذا سبق أن دفعت، لا تدفع مرة ثانية. طابق الإيصال مع فاتورة البرنامج واطلب من الإدارة مراجعة الربط قبل إصدار الشهادة أو إتاحة الحفل.')
    if (serviceDoorAllowed('/dashboard?tab=payments', context.role))
      actions.push({label:'مراجعة الفواتير والإيصالات',href:'/dashboard?tab=payments'})
  }
  return {desk:'research',intent:'certificates',answer:lines.join('\n'),actions}
}

export function answerCampusQuestion(query: Question, context: CampusContext, previous?: string): CampusReply | null {
  const restriction = restrictedCampusAccount(context)
  // A mode comparison is public even if the word "lecturer" also matches a session.
  const wording = normalize(query.question)
  const compareModes = /فرق|قارن|مقارن|اختلاف/.test(wording) &&
    /ذاتي|ذكاء/.test(wording) && /بشري/.test(wording) &&
    !/موعد|لقاء|جلس[هة]|محاضرات|محاضرتي|امتحان|فاتور|تحويل|احول|طلبي|منح|واجب|وحدات/.test(wording)
  const publicTopic = compareModes || /منح|اعفا|برامج|برنامج|تسجيل|اسجل|انماط|اقسام|زائر|رسوم|دفع|تقسيط|مكتب|قاعات|تحقق من شهاد/.test(normalize(query.question))
  const personalTopic = /برامجي|برنامجي|تسجيلي|وحداتي|واجباتي|اختباراتي|محاولاتي|فاتورتي|فواتيري|طلبي|حسابي|شهادتي|شهاداتي|مشرفي|محاضرتي|محاضراتي|تقدمي|دراستي|امتحاني|امتحاناتي|رسالتي|مواعيدي/.test(normalize(query.question))
  const staleProgram = !!query.programId && !context.programs.some(p=>p.id===query.programId) && !context.cards.some(c=>c.programId===query.programId)
  if (restriction && (staleProgram || !(restriction.intent === 'verify-email' && publicTopic && !personalTopic)))
    return { desk: 'support', intent: restriction.intent, answer: restriction.message,
      actions: [{ label: restriction.label, href: restriction.href }] }
  const { programId } = query
  const selected = context.programs.find(p => p.id === programId)
  if (programId && !selected && ((context.role==='STUDENT' && personalTopic) || !context.cards.some(card => card.programId === programId))) return null

  // A tuition appeal belongs to finance. Keep any other exam question intact.
  const text = normalize(query.question).replace(/التماس(?:ات)? (?:ال)?(?:تقسيط|اقساط|قسط)/g, 'تقسيط')
  const modeProgram = (!context.role || context.role==='STUDENT') ? selected ?? (!programId && context.programs.length===1 ? context.programs[0] : undefined) : undefined
  if (compareModes && !modeProgram?.applicantOnly && modeProgram?.state!=='waiting') {
    const label = studyModeLabelAr(modeProgram?.studyMode)
    const record = modeProgram && label ? 'نمط الدراسة المسجّل في «'+modeProgram.title+'» هو '+label+'.' : ''
    return {desk:'admissions-officer',intent:'mode',actions:[],answer:[
      record,
      'الدراسة الذاتية بالذكاء الاصطناعي تبدأ فور التفعيل. الدراسة بمحاضر بشري تنتظر إطلاق الدفعة وتتابع جدول محاضراتها. الرسوم والقواعد واحدة في النمطين.',
      'ويمكن دعوة طالب الدراسة الذاتية إلى لقاء خاص مع دكتور دون تغيير نمط الدراسة.'
    ].filter(Boolean).join('\n')}
  }
  const installments = asksTuitionInstallment(text)
  if (context.role==='STUDENT' && (publishing.test(text) || /بواب[هة] الباحث|اعتماد الباحث|ابحاثي المنشور/.test(text))) {
    const portal=context.cards.find(c=>c.href==='/dashboard?tab=researcher')
    return {desk:'research',intent:'researcher',researcher:true,
      answer:portal?.detail ?? 'تعذّر تحديث سجل النشر. افتح بوابة الباحث لإعادة المحاولة.',
      actions:[{label:'بوابة الباحث · النشر والتحكيم',href:'/dashboard?tab=researcher'}]}
  }
  const publicVisitor = context.role==='GUEST' || context.role==='VISITOR' || context.role==='UNVERIFIED'
  if (!context.staffSummary && /^كيف اتواصل مع (?:الادار[هة]|الدعم)[؟?]?$/.test(text))
    return {desk:'support',intent:'support',answer:[selected?.title,context.name?'أرسل تفاصيل المشكلة للإدارة عبر نموذج التواصل واذكر مرجع الطلب إن وجد.':'اكتب بريدك وسؤالك في نموذج التواصل العام. لا ترسل كلمة المرور أو رمز التحقق.'].filter(Boolean).join(' — '),
      actions:[{label:'تواصل مع الإدارة',href:'/contact'}]}
  if (publicVisitor && /^ما طرق الدفع[؟?]?$/.test(text))
    return {desk:'finance-scholarships',intent:'pay',answer:'الدفع مباشر أو عبر USDT بحسب الوسائل المفعّلة على الفاتورة بعد تقديم الطلب. ارفع الإثبات وانتظر تأكيد الإدارة. لا تحوّل أي مبلغ قبل ظهور التعليمات الرسمية.',
      actions:[{label:'البرامج والتقديم',href:'/apply'}]}
  if (publicVisitor && /حسابي (?:موقوف|معطل|مغلق)|تعطيل (?:هذا )?الحساب|ايقاف حسابي/.test(text))
    return {desk:'support',intent:'support',answer:'إذا ظهرت لك رسالة تعطيل الحساب عند الدخول، تواصل مع الإدارة لمراجعتها. لا ترسل كلمة المرور أو رمز التحقق.',
      actions:[{label:'طلب مراجعة الحساب',href:'/contact'}]}
  // Follow-up on an existing personal ticket must not reopen login or
  // send a supervisor to their student roster. The hub owns ticket access.
  const ticketFollowUp = /(?:طلب|تذكر[هة]|تذكرت|بلاغ)(?:ي)? (?:ب?ال)?دعم/.test(text) ||
    (/(?:^|\s)[وبلف]?(?:بلاغي|شكواي|شكوتي|البلاغ|الشكوي|الشكو[هة]|التذكر[هة])(?=$|[^ء-ي])/.test(text) &&
      /شو صار|ايش صار|وين وصل|حال[هة]|رد|تابع|متابع|اجاب|جاوب|اغلق|اتسكر/.test(text))
  if (ticketFollowUp && context.admin && context.role==='ADMIN' && !(context.staffSummary && context.staffFacts?.requests))
    return {desk:'administration',intent:'staff',answer:'تعذّر التحقق من عدد البلاغات المفتوحة الآن.',
      actions:[{label:'مراجعة بلاغات وطلبات المقر',href:'/admin?tab=campus&section=requests'}]}
  if (!context.admin && ticketFollowUp) {
    if (context.role==='GUEST')
      return {desk:'support',intent:'support',answer:'متابعة طلب الزائر عبر قناة التواصل العامة.',
        actions:[{label:'التواصل مع الأكاديمية',href:'/contact'}]}
    if (context.role==='VISITOR' || context.role==='STUDENT' || context.role==='SUPERVISOR')
      return {desk:'support',intent:'support',answer:'طلبات المراجعة والردود المتاحة لهذا الحساب في قسم متابعة الطلبات.',
        actions:[{label:'متابعة طلباتي',href:'/campus#review'}]}
  }
  const unpaid = /غير (?:ال)?(?:مدفوع|مسدد)|لم (?:تدفع|يدفع|تسدد|يسدد)|مش (?:مدفوع|مسدد)|ما دفع/.test(text)
  const countPayments = !installments && !unpaid && !/محاضر|جلسات|شهاد|تخرج|التحاق|قبول|التماس|مراجع|اعفا|منح|تقسيط|استرداد|ايراد|رسالة|الرسائل/.test(text) && /دفع|مدفوع|سداد|دفعات/.test(text) && /كم|عدد|عداد|احصا|مجموع العمليات/.test(text) && !/مبلغ|قيمه|قيمة|قيمت|دولار|اليوم|الشهر|امس|اسبوع/.test(text)
  if (context.role==='SUPERVISOR' && countPayments) return {
    desk:'advisor', intent:'staff', answer:'لا يظهر عدد عمليات الدفع المسدّدة في نطاق الإشراف. يمكنك متابعة طلابك المعيّنين أو طلب مراجعة من الإدارة.',
    actions:[{label:'طلابي',href:'/supervisor?section=students'},{label:'مراجعة الإدارة',href:'/contact'}],
  }
  if (context.admin && countPayments) {
    return { desk:'administration', intent:'admin-payments',
      answer: context.paidTransactions === undefined ? 'تعذّر جلب عدد عمليات الدفع الآن. افتح لوحة الإدارة وأعد المحاولة.' :
        'عدد عمليات الدفع المسدّدة في المنصة هو ' + context.paidTransactions + '. يشمل هذا العداد العمليات المدفوعة دون طلب استرداد، ويستثني الفواتير غير المسدّدة والمُعفاة.',
      actions:[{href:'/admin',label:'فتح لوحة الإدارة'}] }
  }
  if (context.staffSummary) {
    const admin = !!context.admin
    if (!admin && context.role==='SUPERVISOR' && /اصعد|تصعيد|ارفع شكوي/.test(text)) {
      return {desk:'administration',intent:'staff',
        answer:'المشرف · '+context.name+'\nافتح طلب المراجعة في هذا المكتب، واكتب المشكلة من دون كلمات مرور أو رموز تحقق. بعد الإرسال يظهر رقم الطلب لمتابعة رد الإدارة.',
        actions:[{label:'فتح طلب مراجعة للإدارة',href:'/campus#review'}]}
    }
    const lecture = /محاضر|جلسات|حضور/.test(text)
    const review = (asksExamRecord(text) || asksGradeReview(text)) && !installments
    const finance = /مالي[ةه]|منح|دفع|مدفوع|سداد|اعفا|تقسيط|استرداد|فاتور|فواتير|رسوم|ايراد/.test(text)
    const research = /رسال[ةه]|الرسائل الجامعي|تسليمات الرسائل|رسائل طلابي|بحث|مناقش/.test(text)
    const facts = context.staffFacts
    const problems = admin && /مشاكل|مشكل(?:ات|[ةه])|شكاو|شكوي|بلاغ|اعطال|عطل|خلل|اخطاء|مشكله/.test(text)
    // «شو وضع المقر اليوم» سؤال عن حال المقر الآن، لا طلب ملخص الإدارة
    // كله: الحاضرون والبلاغات المفتوحة فقط للمخول، وبنطاق المشرف طلابه.
    const campusToday = /وضع المقر|حال المقر|اخبار المقر|المقر اليوم/.test(text)
    const requests = problems || campusToday || (admin && ticketFollowUp) || (!review && (/طلبات المراجع|طلب مراجع|دعم|لم يعرف/.test(text) || (admin && /معامل(?:ات|[ةه])|معلق(?:ات|[ةه])|مهام اليوم|لازم اخلص/.test(text))))
    const detail = [
      !campusToday && /التحاق|قبول|تسجيل/.test(text) && facts?.admissions,
      requests && admin && (problems || campusToday ? facts?.issues ?? facts?.requests ?? 'تعذّر التحقق من بلاغات المقر. افتح طلبات المراجعة للتحقق.' : facts?.requests),
      (/حاضرون|متصل|التدريب|المقر الان/.test(text) || campusToday) && facts?.presence,
      campusToday && !admin && facts?.appeals,
      (/تقدم|وحدات|قراء[هة]|تسجيل/.test(text) || (!research && /طلابي/.test(text))) && facts?.academic,
      installments && (admin ? facts?.installments : 'قرارات التقسيط لدى الإدارة.'+(facts?.finance ? ' '+facts.finance : '')),
      !installments && (!asksGradeReview(text) || /اعاد[هة] فتح/.test(text)) && /التماس|اعاد[ةه] فتح/.test(text) && facts?.appeals,
      review && /محاول/.test(text) && !/طلاب|طالب/.test(text) &&
        (admin ? 'حساب الإدارة' : 'حساب المشرف') + ' لا يملك محاولات شخصية. حدّد الطالب والاختبار ضمن صلاحيتك لمراجعة حالته.',
      review && facts?.exams,
      (unpaid || /فواتير|فاتور/.test(text)) && facts?.unpaid,
      (finance || unpaid) && !installments && (!unpaid || !facts?.unpaid || /اعفا|ايراد|مبالغ/.test(text)) && facts?.finance,
      (lecture || /مواعيد/.test(text)) && facts?.schedule,
      research && facts?.research,
      /شهاد|تخرج|خريج/.test(text) && facts?.certificates,
    ].filter(Boolean).map((line,index,all)=>all.length>1 ? (index+1)+') '+line : line)
    const campus = /لم يعرف|زر|حسابي|المقر|شكوي|مشكله|المذاكر|دعم/.test(text)
    const adminDesk = requests ? 'requests' : /المذاكر/.test(text) ? 'study' : undefined
    // The academy reviews tuition appeals on the admission card.
    const queue = installments || /التحاق|قبول/.test(text) ? 'admissions' :
      lecture ? 'lectures' : finance || unpaid ? 'finance' : /شهاد/.test(text) ? 'certs' :
      /نشر|باحث|ابحاث/.test(text) ? 'academic-research' : research ? 'thesis' :
      review ? 'attempts' : /مشرف/.test(text) ? 'supervisors' : undefined
    const href = admin ? (adminDesk ? '/admin?tab=campus&section='+adminDesk : campus ? '/admin?tab=campus' : queue ? '/admin?tab='+queue : '/admin') :
      '/supervisor?section=' + (lecture ? 'lectures' : review ? 'review' : 'students')
    const staffDesk = /حسابي|زر|صفح|دعم|عطل/.test(text) ? 'support'
      : lecture ? 'lecturer' : finance || unpaid || installments ? 'finance-scholarships'
      : review || /التماس|امتحان|محاولات|درجات/.test(text) ? 'exams-appeals'
      : research || /شهاد|تخرج/.test(text) ? 'research'
      : /التحاق|قبول|تسجيل|برامج/.test(text) ? 'admissions-officer'
      : admin ? 'administration' : 'advisor'
    // Root logic (Haris): the staff gate answers only questions inside the
    // asker's staff scope, with only the facts that question asked for.
    // Anything else falls through to the general reply logic — the full
    // staff summary is never a fallback answer to an unmatched question.
    if (!detail.length && /انا زائر|أنا زائر/.test(text)) return { desk: 'reception', intent: 'staff',
      answer: 'أنت مسجل دخولك بحساب ' + (admin ? 'الإدارة' : 'المشرف') + '، فتظهر لك خدمات نطاقك لا صفحات الزوار. اسأل عن طلبات المقر أو طلابك ضمن صلاحيتك.',
      actions: [{ href, label: admin ? 'فتح الإدارة' : 'طلابي' }] }
    if (!detail.length && /فاتورتي|دراستي|محاولاتي|رسالتي|شهادتي|برنامجي|تقدمي|مواعيدي|فصلي|التماسا|التماسًا|ادفع|تقسيط|استرداد|وصلت|عندي سؤال عن الدرس|المحاضرات والرسالة/.test(text))
      return { desk: staffDesk, intent: 'staff',
        answer: 'حسابك حساب ' + (admin ? 'إدارة' : 'مشرف') + '، فلا سجل طالب شخصي لهذا السؤال في جلستك. حدّد الطالب والبرنامج ضمن صلاحيتك، أو اسأل عن نطاق عملك.',
        actions: [{ href, label: admin ? 'فتح الإدارة' : 'طلابي' }] }
    if (!detail.length && /طلابي|غير المسددة|التماس.*معل|شهادات المعلقة|طلبات المقر|حاضرون|بلاغات|عمليات الدفع/.test(text))
      return { desk: staffDesk, intent: 'staff',
        answer: 'تعذّر التحقق من هذه الحقيقة في نطاق ' + (admin ? 'الإدارة' : 'إشرافك') + ' الآن. افتح القسم المختص للتحقق بدل رقم غير مؤكد.',
        actions: [{ href, label: admin ? 'فتح الإدارة' : 'طلابي' }] }
    if (detail.length) return { desk: staffDesk, intent: 'staff',
      hallId: /المذاكر/.test(text) ? 'study-hall' : lecture ? 'lecture-hall' : undefined,
      answer: detail.join('\n'),
      actions: [{ href, label: admin ? (requests ? 'مراجعة بلاغات وطلبات المقر' : installments ? 'مراجعة التقسيط في طلبات الالتحاق' : 'فتح الإدارة') : lecture ? 'محاضراتي' : review ? 'المراجعات' : 'طلابي' }] }
  }
  if ((context.role==='STUDENT' || (context.name && !publicVisitor)) && /لا استطيع الدخول|حسابي مغلق|حسابي ما (?:بيفتح|يفتح|بيشتغل)|لا يفتح حسابي|الدخول الي حسابي|زر او صفح|مشكلتي|لم يعرف المكتب|احتاج دعما|محتاج دعم|بدي دعم|اريد دعم|احتاج مساعد|محتاج مساعد/.test(text)) {
    const issue = /زر او صفح/.test(text)
      ? 'احفظ ما كتبته قبل تحديث الصفحة. إذا بقي العطل، اذكر اسم الصفحة والزر ورسالة الخطأ في طلب المراجعة.'
      : /مشكلتي/.test(text)
      ? 'إذا أرسلت طلبًا من قبل، راجع رد الإدارة في «متابعة طلباتي». إذا لم تفتح طلبًا، اذكر المكتب وما جرّبته لحل المشكلة.'
      : /لم يعرف المكتب/.test(text)
      ? 'يمكنك طلب مراجعة بشرية من هنا. اكتب السؤال الذي لم يُجب عنه الموظف وحدّد المكتب ليصل إلى الإدارة.'
      : /الدخول|حسابي/.test(text)
      ? 'إذا تعذّر الدخول من جهاز آخر، تأكد من استخدام بريد هذا الحساب. عند نسيان كلمة المرور استخدم استعادتها من شاشة الدخول. لا ترسل كلمة المرور أو رمز التحقق.'
      : 'ما الذي تحتاج مساعدة فيه؟ اذكر اسم الخدمة وما حدث معك. يمكنك رفع طلب مراجعة بشرية من هنا.'
    return {desk:'support',intent:'support',answer:'أهلًا '+context.name+'، جلستك الحالية فعّالة. '+issue,
      actions:[{label:'طلب مراجعة أو متابعة طلباتي',href:'/campus#review'}]}
  }
  const record = selected ?? (!programId && context.programs.length === 1 ? context.programs[0] : undefined)
  const wantsDocument = explicitCertificateDocument(text)
  const topics = compositeTopics.filter(t => t.match.test(text))
  const directMeeting = /لقاء|اجتماع|مقابل[هة] مع|موعد.{0,15}(?:دكتور|مشرف|محاضر|استاذ)/.test(text)
  // Visitors have no cohort. For personal calendar questions only, show their
  // claimed invitations under their own label, never as program lectures.
  const visitorCalendar = context.role === 'VISITOR' &&
    topics.length === 1 && topics[0].id === 'lecture' &&
    /محاضراتي|محاضرتي|(?:عندي|الي|علي)\s+(?:من\s+)?محاضر|محاضر(?:ات|ة|ه)\s+(?:الي|عندي)/.test(text) &&
    !/كيف|شلون|ازاي|تسجيل|مسجل|شريح|فيديو|ملفات|بدون|ما بدي|لا اريد|مش حاب|باستثناء/.test(text)
  const personalMeeting = directMeeting && !/محاضراتي|محاضرتي|محاضرات الدفع/.test(text)
  if ((context.role === 'STUDENT' || context.role === 'VISITOR') && (personalMeeting || visitorCalendar) &&
      !/امتحان|واجب|اختبار|شهاد|تخرج|مناقش|فاتور|تقسيط|درس|وحدات|منح|دفع|مشكلة/.test(text)) {
    const program = record?.state === 'active' ? record : undefined
    const schedule = studentSchedule(context, program)
    const next = schedule[0]
    if (next) return { desk:'lecturer', intent:'personal-meetings', schedule,
      answer:next.kind+' · '+next.detail, actions:[{label:next.label,href:next.href}] }
    const lines = [context.personalMeetings === null ? 'تعذّر تحديث دعوات حسابك. أعد السؤال للتحقق من المواعيد.' :
      'لا تظهر دعوة شخصية سارية للقاء قادم أو جارٍ على حسابك. إذا وصلك رابط دعوة جديد فافتحه لاستلامها بحسابك.']
    if (program?.humanSupervisor) {
      lines.push('يمكنك طلب موعد مع '+(program.supervisor || 'مشرفك')+' من مكتب الاجتماعات.')
      return {desk:'advisor',intent:'personal-meetings',hallId:'meetings',answer:lines.join('\n'),
        actions:[{label:'مراسلة المشرف',href:'/dashboard/program/'+encodeURIComponent(program.id)+'?tab=supervision'}]}
    }
    if (program?.studyMode==='AI_SELF_STUDY') lines.push('دراستك الذاتية في «'+program.title+'» لا تمنع دعوة خاصة مع الدكتور.')
    else if (!record && context.programs.length>1) lines.push('لمراجعة موعد الإشراف اختر البرنامج المقصود.')
    return {desk:'lecturer', intent:'personal-meetings',answer:lines.join('\n'),
      actions:[{label:'مراجعة موعد مع الإدارة',href:'/campus#review'}]}
  }
  const reading = asksProgramProgress(text) || /قراء[ةه]|اقرا|وحدات|وحد[هة]|دروس/.test(text)
  const exams = asksExamRecord(text) || asksGradeReview(text) || /لمتحان|امتحنات|اختبارت/.test(text)
  const identity = /برامجي|برنامجي|انا زائر|كيف اسجل|حالة طلبي|حال[هة] طلب الالتحاق|حال[هة] قبولي|وين اروح|اين اذهب/.test(text)
  if (!programId && context.programs.length > 1 && (installments || reading || identity || exams || wantsDocument || ceremony.test(text) || /درس|واجب|تكليف|مواعيدي|مشرفي|رسالتي|شهاداتي|محاضرتي|وصلت في دراستي|حال[هة] طلبي/.test(text)))
    return { desk: exams ? 'exams-appeals' : query.desk, intent: exams ? 'appeal' : 'choose-program', answer: 'اختر البرنامج المقصود أولًا من القائمة: ' + context.programs.map(p => p.title).join('، ') }

  const offers = context.cards.filter(c => c.href.startsWith('/apply?program=') && c.label === 'فتح طلب الالتحاق')
  const named = offers.filter(c => c.title && text.includes(normalize(c.title)))
  if (!named.length && previous && previous.length <= 500 && /^(?:شو المنح|في منحة|هل في منح|هل يوجد منح|بدي اقدم طلب التحاق عليه|بدي اسجل فيه|المنح|منح|بدي منحة|كم الرسوم|كم تكلف|كيف اسجل|وبعدين|وكيف|كم سعره|شو رسومه|بدي اقدم عليه|شو وثائقه|كيف اقدم عليها|كيف اتحقق)/.test(text)) {
    const priorOffers = offers.filter(c => c.title && normalize(previous).includes(normalize(c.title)))
    if (priorOffers.length === 1) named.push(priorOffers[0])
  }
  const exact = named.filter(c => !named.some(other => other.title.length > c.title.length && normalize(other.title).includes(normalize(c.title))))
  // A course title may contain words such as "اختبار" or "بحث".
  // Resolve an explicit application before treating those words as a personal lookup.
  if (publicVisitor && /(?:اقدم|تقديم|قدملي|قدم لي) طلب التحاق|سجلني (?:في|ب)/.test(text) &&
      !/منح|اعفا|تقسيط|استرداد|فاتور|رسوم|كم سعر/.test(text)) {
    if (!exact.length && offers.length && /طلب التحاق[؟?!. ]*$/.test(text)) {
      const choices = offers.slice(0, 3)
      return {desk:'admissions-officer',intent:'register',
        answer:['اختر برنامجًا لفتح طلبه هنا، ثم حدّد نمط الدراسة وأرفق الوثائق وراجع البيانات قبل الإرسال.',
          ...choices.map(c=>c.title+' — '+c.detail)].join('\n'),
        actions:[...choices.map(c=>({label:'ابدأ طلب '+c.title,href:c.href})),{label:'كل البرامج',href:'/apply'}]}
    }
    if (!exact.length) return {desk:'admissions-officer',intent:'register',
      answer:offers.length ? 'لم أحدد برنامجًا مفتوحًا بهذا الاسم. اكتب اسم البرنامج كما يظهر في قائمة التقديم.' : 'لا يظهر برنامج مفتوح للتقديم الآن. يمكنك الاستفسار من القبول.',
      actions:offers.length ? [{label:'عرض البرامج المفتوحة',href:'/apply'}] : [{label:'تواصل مع القبول',href:'/contact'}]}
    return {desk:'admissions-officer',intent:'register',
      answer:exact.map(c=>c.title+' — '+c.detail).join('\n')+'\nراجع شروط البرنامج واختر نمط الدراسة وأرفق الوثائق قبل تأكيد الطلب.',
      actions:exact.map(c=>({label:'ابدأ طلب '+c.title,href:c.href}))}
  }
  // A compound public question must not fall through to personal
  // certificate retrieval or a student's payment dashboard.
  if (publicVisitor && !publishing.test(text) && (wantsDocument || !ceremony.test(text)) &&
      (wantsDocument || /شهاداتي|شهادتي|تحقق من شهاد|فاتورتي|فواتيري/.test(text)) &&
      topics.every(t=>['research','certificates','pay'].includes(t.id))) {
    const facts:string[]=[]
    const actions:NonNullable<CampusReply['actions']>=[]
    const certificate=wantsDocument || topics.some(t=>t.id==='certificates')
    if (certificate) {
      facts.push('يمكنك التحقق من وثيقة صادرة عبر صفحة التحقق العامة. تظهر الشهادات الشخصية لصاحبها بعد اعتماد التخرج.')
      actions.push({label:'التحقق من شهادة',href:'/verify'})
    }
    if (topics.some(t=>t.id==='research')) {
      facts.push('تظهر متابعة الرسالة بعد الالتحاق ببرنامج يتطلبها وفتح مرحلتها.')
      actions.push({label:'برامج القبول',href:'/apply'})
    }
    if (topics.some(t=>t.id==='pay')) {
      facts.push('لا تتاح فواتير الطالب في جلسة الزائر. يمكن الاستفسار من المالية عبر التواصل الرسمي.')
      actions.push({label:'التواصل مع المالية',href:'/contact'})
    }
    if (actions.length) return {desk:certificate?'research':'finance-scholarships',
      intent:topics.length>1?topics.map(t=>t.id).join('+'):certificate?'certificates':'pay',answer:facts.join('\n'),actions}
  }
  if (context.role==='STUDENT' && wantsDocument && !/تحقق|صح[ةه]|مزور|توثيق|اصلي/.test(text))
    return certificateDocumentReply(context,programId ?? record?.id)
  if (publicVisitor && /رسالتي|رساله التخرج|رسالة التخرج/.test(text) && topics.length<=1 && !publishing.test(text))
    return {desk:'research',intent:'research',answer:'تظهر متابعة الرسالة بعد الالتحاق ببرنامج يتطلبها وفتح مرحلتها. راجع متطلبات البرنامج قبل التقديم.',
      actions:[{label:'برامج القبول',href:'/apply'}]}
  if (publicVisitor && /لم يعرف المكتب|مشكلتي|شكوي|تصعيد/.test(text))
    return {desk:'support',intent:'support',answer:'أنت تتصفح كزائر. أرسل سؤالك واسم المكتب عبر نموذج التواصل العام دون كلمات مرور أو أكواد.',
      actions:[{label:'التواصل مع الأكاديمية',href:'/contact'}]}
  if (publicVisitor && /كيف ادفع|التقسيط|الاسترداد|اين اذهب لسؤالي/.test(text)) {
    const offers=context.cards.filter(c=>c.label==='فتح طلب الالتحاق' && (!programId || c.programId===programId))
    const finance=!/اين اذهب/.test(text)
    const step=finance?'تظهر الفاتورة بعد تقديم الطلب بحسب حالته. راجع المالية قبل التحويل. التقسيط والاسترداد يخضعان للمراجعة.':
      'ابدأ بمكتب القبول والتسجيل للبرامج، والمالية والمنح للرسوم.'
    return {desk:finance?'finance-scholarships':'reception',intent:finance?'pay':'where',
      answer:[step,...(offers.length ? offers.map(c=>c.title+' · '+c.detail) : ['لا يظهر برنامج مفتوح للتقديم.'])].join('\n'),
      actions:offers.length ? offers.map(c=>({label:c.title,href:c.href})) : [{label:'التواصل مع الأكاديمية',href:'/contact'}]}
  }
  if (publicVisitor && /مشرفي|مشرفتي|محاضرتي|كيف تعمل المحاضرات/.test(text) && topics.length<=1) {
    return campusPublicServiceAccessReply(/مشرفي|مشرفتي/.test(text)?'advisor':'lecturer')
  }
  if (publicVisitor && /التماس|اعتراض علي درج|محاولاتي/.test(text) && topics.length<=1)
    return {desk:'exams-appeals',intent:'appeal',answer:'الالتماس لطالب مسجل بعد ظهور نتيجة أو إغلاق نافذة وحدة، ويُقدَّم من برنامجه داخل المنصة ويراجعه المشرف أو الإدارة. كزائر لا يظهر لك سجل امتحان؛ بعد الالتحاق والتفعيل ستجد حالتك ومحاولاتك هنا.',
      actions:[{label:'البرامج والتقديم',href:'/apply'}]}
  if (publicVisitor && (reading || exams || /مشرفي|محاضرتي|تقدمي|وصلت في دراستي|انتهت مد[هة] فصلي|مواعيدي|الدرس|الرسال[هة] والشهاد|الفصل الثاني|محاولاتي/.test(text))) {
    const offer = context.cards.find(c=>c.label==='فتح طلب الالتحاق')
    return {desk:query.desk,intent:'visitor',answer:'أنت تتصفح كزائر. تظهر الدراسة والمحاضرات حسب البرنامج بعد القبول والتفعيل، وتظهر الشهادة بعد اعتماد التخرج.' +
      (offer ? ' من البرامج المفتوحة «'+offer.title+'».' : ' لا يظهر برنامج مفتوح الآن.'),
      actions: offer ? [{label:offer.label,href:offer.href}] : [{label:'تواصل مع الأكاديمية',href:'/contact'}]}
  }
  if (record) {
    const own = context.cards.filter(c => c.programId === record.id)
    const action = (c: Card) => ({ label: c.label, href: c.href })
    const title = '«' + record.title + '»' + (record.studyMode === 'HUMAN_LECTURER' ? ' · محاضر بشري' :
      record.studyMode === 'AI_SELF_STUDY' ? ' · دراسة ذاتية بالذكاء الاصطناعي' : '')
    const programPage = '/dashboard/program/'+encodeURIComponent(record.id)
    if (record.state==='GRADUATED' && ceremony.test(text) && !wantsDocument && topics.length<=1) {
      const certificate = own.find(c=>c.completionId)
      const held = own.find(c=>c.label==='مراجعة استحقاق الشهادة')
      const detail = certificate?.detail || held?.detail || 'لم تظهر شهادة إتمام مؤكدة لهذا البرنامج. راجع شؤون الخريجين للتحقق من الدعوة.'
      return {desk:'research',intent:'certificates',answer:[title,detail,certificate?.ceremonyReceived ?
        'سبق أن استلمت الشهادة. يمكنك استعادة صورة الحفل دون تكرار الاستلام.' :
        certificate ? 'تحقّق من دعوة هذا البرنامج في قاعة الخريجين.' : ''].filter(Boolean).join('\n'),
        actions:held && !certificate ? [action(held)] : [{label:certificate?.ceremonyReceived?'استعادة صورة الحفل':'قاعة الخريجين',href:'/campus/graduation'}]}
    }
    if (record.state==='EXPIRED' && /اجدد|تجديد|امدد|تمديد|اعيد تفعيل/.test(text)) {
      return {desk:'administration',intent:'renew',
        answer:[title,'انتهت مدة دراستك في هذا البرنامج، فلا دراسة أو امتحانات جديدة على هذا التسجيل قبل قرار التجديد.',
          'التجديد يمر بمراجعة الإدارة: افتح برنامجك وراجع حالة التسجيل، ثم اطلب مراجعة بشرية من مكتب الإدارة واذكر اسم البرنامج وتاريخ انتهاء المدة. لا يبدأ التجديد ولا تُحتسب مدة جديدة قبل اعتماد الإدارة.'].join('\n'),
        actions:[{label:'مراجعة البرنامج والتجديد',href:programPage},{label:'طلب مراجعة من الإدارة',href:'/campus#review'}]}
    }
    const asksOwnProgram = /^(?:(?:ما|شو|ايش|ما هي|ما هو|وين) )?(?:برامجي|برنامجي)[؟?!. ]*$/.test(text)
    if (!installments && record.state && !record.applicantOnly && (asksOwnProgram || /حال[هة] طلب|طلبي|كيف اسجل|كيف التحق/.test(text))) {
      const application = own.find(c=>c.label==='تتبّع الطلب')
      const status = record.state==='GRADUATED' ? 'تخرّجت من هذا البرنامج.' :
        record.state==='EXPIRED' ? 'انتهت مدة الدراسة. راجع إمكانية التجديد.' : 'أنت مسجّل حاليًا في هذا البرنامج.'
      const newProgram = record.state==='GRADUATED' && /اسجل|التحق/.test(text)
      return {desk:'admissions-officer',intent:'status',answer:[title,status,
        asksOwnProgram ? '' : application ? 'حالة طلب الالتحاق · '+application.detail : 'لا يظهر طلب قبول منفصل مرتبط بهذا التسجيل.',
        newProgram?'يمكنك التقدّم لبرنامج جديد من القبول.':''].filter(Boolean).join('\n'),
        actions:newProgram?[{label:'برامج جديدة',href:'/apply'}]:[application&&!asksOwnProgram?action(application):{label:'فتح البرنامج',href:programPage}]}
    }
    if (installments && !/استرد|استرجاع/.test(text) && topics.length===1 && topics[0].id==='installments') {
      const admission = record.applicantOnly ? own.find(c=>c.label==='تتبّع الطلب') : undefined
      if (record.state==='rejected') return {desk:'finance-scholarships',intent:'installments',
        answer:title+'\nطلبك غير مقبول لهذا البرنامج. راجع قرار القبول قبل بحث التقسيط. لا تحوّل أي مبلغ بناءً على تقدير الرسوم.',
        actions:[admission ? action(admission) : {label:'مراجعة طلب الالتحاق',href:'/apply?tab=track'}]}
      const plans=own.filter(c=>c.label==='خطة الرسوم والتقسيط' || c.label==='حالة التقسيط')
      if (!plans.length && !record.applicantOnly) {
        const bills=own.filter(c=>['مراجعة الفاتورة','سجل المدفوعات'].includes(c.label))
        return {desk:'finance-scholarships',intent:'installments',
          answer:[title,...bills.map(c=>c.detail),'لا تظهر خطة رسوم مرتبطة بطلب التحاق لهذا البرنامج. راجع المالية للتحقق من أهلية التقسيط.'].join('\n'),
          actions:[{label:'مراجعة المالية',href:'/dashboard?tab=payments'}]}
      }
      if (plans.length) return {desk:'finance-scholarships',intent:'installments',
        answer:[title,admission?.detail,...plans.map(c=>c.detail)].filter(Boolean).join('\n'),actions:[action(plans[0])]}
    }
    if (record.applicantOnly && !/عطل|مشكله|شكوي|دعم|كلم[هة] المرور|حسابي ما|لا استطيع الدخول|زر او صفح|اقسام المقر|اين اذهب لسؤالي|انا زائر|لم يعرف المكتب/.test(text)) {
      const cards = own.filter(c => c.label === 'تتبّع الطلب' || c.label === 'مراجعة الفاتورة' || c.label.startsWith('التحويل مجانًا'))
      const review = record.state === 'unpaid' && paymentReview(cards,record.id)
      const status = review || (record.state === 'waiting' ? 'بانتظار إطلاق الدفعة' : record.state === 'unpaid' ? 'بانتظار السداد'
        : record.state === 'rejected' ? 'طلبك غير مقبول لهذا البرنامج. راجع حالة الطلب أو تواصل مع الإدارة.' : 'تابع طلب التحاقك أولًا')
      const onlyPending = review && !cards.some(c=>c.label==='مراجعة الفاتورة' && !c.proofPending)
      if (topics.length<=1 && !/منح|اعفا|استرداد/.test(text) && (installments || /كيف ادفع|اسدد|فاتور|فواتير/.test(text))) {
        const bills = own.filter(c=>['مراجعة الفاتورة','سجل المدفوعات'].includes(c.label))
        const tracking = own.find(c=>c.label==='تتبّع الطلب')
        return {desk:'finance-scholarships',intent:installments?'installments':'payment-history',
          answer:installments ? [title,onlyPending ? null : review || (record.state==='waiting' ? status : tracking?.detail) || status,...bills.map(c=>c.title+' · '+c.detail),
            !bills.length && 'لم تظهر فاتورة مسجلة لحسابك في هذا البرنامج.',
            'لم تظهر خطة تقسيط مرتبطة بهذا الطلب. راجع المالية للتحقق من أهليتك.'].filter(Boolean).join('\n')
            : bills.length ? [...bills.map(c=>c.title+' · '+c.detail),
              ...(bills.some(c=>c.proofPending) && bills.some(c=>!c.proofPending && c.label==='مراجعة الفاتورة')
                ? ['توجد فواتير أخرى مفتوحة غير الفاتورة قيد المراجعة؛ راجع كل فاتورة على حدة قبل أي تحويل.'] : [])].join('\n')
            : 'لم تظهر فاتورة مسجلة لحسابك في هذا البرنامج.',
          actions:bills.length ? bills.map(action) : [tracking ? action(tracking) : {label:'متابعة الطلب',href:'/apply?tab=track'},
            {label:'مراجعة المدفوعات',href:'/dashboard?tab=payments'}]}
      }
      // Answer only the parts asked about. The applicant gate used to dump
      // tracking, switch and status cards around every finance answer.
      // A bare follow-up inherits the previous topic only at the same
      // finance/admissions desks and for the same programme; a desk or
      // programme change, or an ambiguous reference, never reuses it.
      const priorText = previous && previous.length <= 500 ? normalize(previous) : ''
      const priorGrant = /منح|اعفا/.test(priorText)
      const priorInvoice = /فاتور|فواتير/.test(priorText)
      const bareFollow = !topics.length && !/اسجل|التحق|تسجيل|التحاق|طلبي|برنامج|نمط|احول|تحويل|تبديل|انتقل/.test(text) &&
        (/^(?:طيب\s*)?(?:و?كيف|قديش|كم|وين|شو|وبعدين|بعدين|ليه|ليش|متي)/.test(text) ||
          /اقدم عليها|عليها[؟? ]*$/.test(text))
      const followDesk = ['finance-scholarships','admissions-officer','reception'].includes(query.desk)
      const priorOtherProgram = context.programs.some(other => other.id !== record.id &&
        other.title.length > 2 && priorText.includes(normalize(other.title)))
      const inherit = bareFollow && followDesk && !priorOtherProgram
      const asksGrant = topics.some(t=>t.id==='scholarship') || /منح|اعفا/.test(text) ||
        (inherit && priorGrant && !priorInvoice)
      const asksInvoice = /فاتور|فواتير|كيف ادفع|اسدد|سداد|دفعاتي|مدفوعاتي|ادفع|بدفع/.test(text) ||
        (inherit && priorInvoice && !priorGrant)
      const asksSwitch = /تحويل|احول|اتحول|انتقل|تبديل|اغير.*(?:نمط|مسار)|بدل البشري/.test(text)
      const asksStatus = /حالة طلب|طلبي|مقعدي|انتظار|اطلاق الدفعه|إطلاق الدفعة|كيف اسجل|كيف التحق|وضع المقر|شو وضعي|ما وضعي/.test(text)
      // Abu Musab criterion: the bubble must answer the question asked from
      // the record, never restate the waiting notice shown before the press.
      // Appointment, invoices and exam eligibility are separate facts, and a
      // follow-up in the same round inherits its own topic.
      const priorExam = /محاول|امتحان|اختبار|التماس/.test(priorText)
      const priorAppointment = /موعد|متى|متي/.test(priorText) &&
        /اطلاق|دفع[ةه]|تبدا|تبدأ|انتظار/.test(priorText)
      const examFollow = bareFollow && priorExam && !priorGrant && !priorInvoice && !priorOtherProgram &&
        ['exams-appeals','admissions-officer','reception'].includes(query.desk)
      const appointmentFollow = bareFollow && priorAppointment && !priorOtherProgram && followDesk
      const asksAppointment = (/موعد|متى|متي|امتى/.test(text) &&
          /اطلاق|دفع[ةه]|تبدا|تبدأ|بداي[ةه]|انتظار|يفتح|بيفتح|بتفتح|تفتح/.test(text)) ||
        appointmentFollow || (examFollow && /موعد|متى|متي|يفتح|بيفتح/.test(text))
      const asksExam = topics.some(t=>t.id==='appeal') || examFollow
      const asksMode = /فرق|انماط|نمط/.test(text) && /ذاتي|محاضر|بشري|ذكاء/.test(text)
      const asksLesson = /اشرحلي|اشرح لي|اشرح |فهمني|وضحلي|مش فاهم/.test(text)
      const ambiguousFollow = bareFollow && !asksGrant && !asksInvoice && !asksSwitch && !asksStatus &&
        !asksAppointment && !asksExam && !asksMode && !asksLesson
      const grants = asksGrant ? context.cards.filter(c => c.programId === record.id &&
        ['مراجعة المنحة','منحة ممتلئة'].includes(c.label)) : []
      const bills = asksInvoice ? own.filter(c=>['مراجعة الفاتورة','سجل المدفوعات'].includes(c.label)) : []
      const waiverBills = asksGrant && !asksInvoice ? own.filter(c => c.waiver && c.label === 'مراجعة الفاتورة') : []
      const switchCard = asksSwitch ? cards.find(c=>c.label.startsWith('التحويل مجانًا')) : undefined
      const tracking = cards.find(c=>c.label==='تتبّع الطلب')
      const grantLines = asksGrant ? [
        ...grants.map(c=>c.title+' · '+c.detail),
        ...waiverBills.map(c=>'إعفاء فاتورتك: '+c.title+' · '+c.detail),
        ...(/كيف (?:اقدم|استفيد)|اقدم عليها|التقديم عليها/.test(text) ? [grantStepsFor(true)] : []),
        ...(grants.length || waiverBills.length ? [] :
          [context.grantStatus === 'disabled' ? 'قائمة المنح غير مفعّلة في بيئة المعاينة هذه، فلا أستطيع تسمية منح منها الآن.'
            : context.grantStatus === 'unverified' ? 'تعذّر التحقق من منح هذا البرنامج الآن، فلا أستطيع تأكيد وجود منحة أو عدمها.'
            : 'لا تظهر منحة متاحة حاليًا لهذا البرنامج. المنحة لا تُحجز بالسؤال عنها، وتُصدر بقرار الإدارة.']),
      ] : []
      const sections: { at: number; lines: string[] }[] = []
      const at = (pattern: RegExp) => { const found = text.search(pattern); return found < 0 ? Number.MAX_SAFE_INTEGER : found }
      if (asksGrant) sections.push({ at: at(/منح|اعفا/), lines: grantLines })
      if (asksInvoice) sections.push({ at: at(/فاتور|فواتير|كيف ادفع|اسدد|سداد|دفعاتي|مدفوعاتي|ادفع|بدفع/),
        lines: [...(bills.length ? bills.map(c=>c.title+' · '+c.detail)
          : ['لم تظهر فاتورة مسجلة لحسابك في هذا البرنامج.']),
          ...(asksGrant && /تغطي|كلها|كامل/.test(text) &&
            !own.some(c=>c.waiver && c.label==='مراجعة الفاتورة')
            ? ['لا يظهر في سجلك إعفاء مؤكد يغطي الرسوم كلها؛ التغطية بحسب قرار المنحة وبندها، وما لم يصدر إعفاء للفاتورة يبقى المستحق كما هو مسجل فيها.'] : [])] })
      if (asksMode) sections.push({ at: at(/فرق|انماط|نمط/), lines: [
        'الفرق بين النمطين في «'+record.title+'»: الدراسة الذاتية بالذكاء الاصطناعي تبدأ فورًا، والمحاضر البشري ينتظر إطلاق الدفعة، وبنفس الرسوم والقواعد.',
        record.studyMode === 'HUMAN_LECTURER'
          ? 'نمطك الحالي هو المحاضر البشري؛ وقبل الإطلاق تستطيع التحويل مجانًا إلى الدراسة الذاتية في نفس البرنامج إن أردت البدء فورًا، ولا تبديل بعد إطلاق الدفعة.'
          : 'نمطك الحالي هو الدراسة الذاتية بالذكاء الاصطناعي، فتبدأ فورًا دون انتظار دفعة.'] })
      if (asksLesson) {
        const unit = query.question.match(/وحدة\s+([^؟?]+)/)?.[1]?.trim()
        sections.push({ at: 0, lines: [
          'طلبت شرح '+(unit ? 'وحدة «'+unit+'»' : 'الدرس')+' في «'+record.title+'». وحدات برنامجك تفتح بعد إطلاق الدفعة وتفعيل تسجيلك، فلا تظهر مادة الوحدة في سجلك بعد.',
          'اكتب المفهوم الذي توقفت عنده وما فهمته منه، وسأشرح الفكرة العامة بمثال الآن؛ أما شرح وحدتك نفسها فيبدأ من مادتها بعد فتحها في حسابك.'] })
      }
      if (ambiguousFollow) sections.push({ at: 0,
        lines: [query.desk === 'exams-appeals'
          ? 'على شو بتسأل بالضبط؟ حدّد إن قصدك محاولات الامتحان ولا الالتماس ولا نتيجة فصل، حتى أجاوبك من سجلك بدون تخمين.'
          : 'على شو بتسأل بالضبط؟ حدّد إن قصدك المنحة ولا الفاتورة ولا حالة طلبك، حتى أجاوبك من سجلك بدون تخمين.'] })
      if (asksSwitch) sections.push({ at: at(/تحويل|احول|اتحول|انتقل|تبديل|اغير|بدل البشري/),
        lines: [switchCard ? switchCard.detail : 'لا يظهر خيار تحويل مؤكد لهذا الحساب والبرنامج الآن.'] })
      if (/وين اروح|اين اذهب|أين أذهب|وين مكتب/.test(text)) sections.push({ at: 0,
        lines: ['مكانك الآن مكتب القبول والمالية لمتابعة طلبك، لأن برنامجك لم يبدأ بعد.', tracking ? tracking.detail : status] })
      if (/تقسيط|استرداد|استرجاع/.test(text)) {
        const plans = own.filter(c=>['خطة الرسوم والتقسيط','حالة التقسيط'].includes(c.label))
        const paidBills = own.filter(c=>['سجل المدفوعات','مراجعة الفاتورة'].includes(c.label))
        sections.push({ at: at(/تقسيط|استرداد|استرجاع/), lines: [
          ...(plans.length ? plans.map(c=>c.detail) : ['لا تظهر خطة تقسيط مرتبطة بهذا الطلب؛ التقسيط يحتاج طلبًا واعتماد الإدارة.']),
          ...(/استرداد|استرجاع/.test(text) ? [paidBills.length
            ? 'فواتيرك: ' + paidBills.map(c=>c.title+' · '+c.detail).join('؛ ') + '. الاسترداد لا يُعتمد تلقائيًا؛ يحتاج قرار الإدارة.'
            : 'لا تظهر فاتورة مدفوعة في سجلك لهذا البرنامج، فلا يوجد مبلغ مدفوع لاسترداده. الاسترداد لا يُعتمد تلقائيًا.'] : []),
        ] })
      }
      const otherTopics = topics.filter(t=>!['scholarship','pay','where','installments','appeal'].includes(t.id) && !(asksMode && t.id==='lecture'))
      const examTime = asksExam && /موعد|متي|امتي|وقت|يفتح|تفتح/.test(text)
      if (examTime) sections.push({ at: at(/موعد|متي|امتي|وقت|يفتح|تفتح/),
        lines:['لا يظهر عندي موعد مؤكد للامتحان في «'+record.title+'». راجع جدول الامتحانات بعد تفعيل الدراسة.'] })
      if (asksAppointment && (!examTime || /اطلاق|دفع[ةه]/.test(text))) {
        const launchDetail = tracking?.detail ?? ''
        // The announced cohort date comes from the programme's mode card,
        // which reads the cohort's scheduled/planned start fields; the
        // tracking card carries no launch date, so never mine it for one.
        const announced = own.find(c=>c.label==='أنماط الدراسة والدفعة')?.detail
          .match(/موعد الدفعة ([^·]+)/)?.[1]?.trim()
        sections.push({ at: at(/موعد|متى|متي|امتى/), lines: announced
          ? ['موعد الدفعة الحالية المعلن لبرنامج «'+record.title+'» في السجل: '+announced+'.',
             'عند الإطلاق سيصلك إشعار وتبدأ الدراسة من حسابك.']
          : record.state === 'waiting'
          ? ['لا يظهر عندي موعد مؤكد لإطلاق دفعة «'+record.title+'» حتى الآن، فلا أذكر لك تاريخًا غير مؤكد.',
             launchDetail.includes('لا يوجد حجز مقعد')
               ? 'المسار البشري بانتظار التجهيز أو إطلاق الدفعة، ولا حجز مقعد مسجل لك حتى الآن.'
               : 'مقعدك محفوظ في الدفعة بانتظار اكتمالها وإطلاقها.',
             'الخطوة التالية: عند تحديد الموعد وإطلاق الدفعة سيصلك إشعار وتبدأ الدراسة من حسابك؛ تابع حالة طلبك من القبول.']
          : record.state === 'unpaid'
          ? ['لا يظهر عندي موعد مؤكد لبدء «'+record.title+'» حتى الآن.',
             review ? 'يبدأ بعد تأكيد السداد وتفعيل الطلب؛ تابع حالة فاتورتك من المالية.'
               : 'يبدأ بعد إتمام السداد وتفعيل الطلب؛ راجع فاتورتك من المالية.']
          : [title, tracking ? tracking.detail : status] })
      }
      if (asksExam) sections.push({ at: topics.some(t=>t.id==='appeal') ? at(/امتحان|اختبار|التماس|محاول/) : 0,
        lines: ['الامتحانات والالتماسات: ' + (review
          ? 'الامتحان غير مفتوح لك بعد في '+title+'، لأن تأكيد السداد وتفعيل البرنامج لم يكتملا. لا يظهر سجل محاولات لحسابك في هذا البرنامج، فلا يوجد عدد محاولات مسجل أذكره لك. بعد التفعيل تظهر أهليتك ومحاولاتك داخل البرنامج.'
          : record.state === 'waiting'
          ? 'الامتحان غير مفتوح لك بعد في '+title+'، لأن الدراسة لم تبدأ قبل إطلاق الدفعة. لا يظهر سجل محاولات لحسابك في هذا البرنامج، فلا يوجد عدد محاولات مسجل أذكره لك. بعد إطلاق الدفعة وتفعيل تسجيلك تظهر أهليتك ومحاولاتك داخل البرنامج.'
          : record.state === 'unpaid'
          ? 'الامتحان غير مفتوح لك بعد في '+title+'، لأن السداد وتفعيل الطلب لم يكتملا. لا يظهر سجل محاولات لحسابك في هذا البرنامج، فلا يوجد عدد محاولات مسجل أذكره لك. بعد التفعيل تظهر أهليتك ومحاولاتك داخل البرنامج.'
          : status)] })
      if ((asksStatus && !asksAppointment && !asksExam) ||
          (!sections.length && !otherTopics.length)) sections.push({ at: at(/حالة طلب|طلبي|مقعدي|انتظار|اطلاق|إطلاق|كيف اسجل|كيف التحق/),
        lines: [title, tracking ? tracking.detail.split('/').map(part=>part.trim()).filter(Boolean).join(' / ') : status,
          record.state === 'waiting' ? 'عند إطلاق الدفعة سيصلك إشعار وتبدأ الدراسة من حسابك.' :
          record.state === 'unpaid' ? 'راجع فاتورتك من المالية لإتمام السداد وتفعيل الطلب.' : ''] })
      for (const topic of otherTopics) sections.push({ at: at(topic.match),
        lines: [topic.title+': '+(review ? 'يبدأ بعد تأكيد السداد وتفعيل البرنامج، ولا يظهر سجل له قبل ذلك.'
          : record.state === 'waiting' ? 'لم تبدأ الدراسة بعد، فيبدأ هذا السجل بعد إطلاق الدفعة وتفعيل حسابك في البرنامج.'
          : record.state === 'unpaid' ? 'يبدأ بعد إتمام السداد وتفعيل الطلب، ولا يظهر سجل له قبل ذلك.'
          : status)] })
      sections.sort((a,b)=>a.at-b.at)
      const relevantActions = [
        ...grants.filter(c=>c.label==='مراجعة المنحة').map(action),
        ...bills.map(action), ...waiverBills.map(action),
        ...(switchCard ? [action(switchCard)] : []),
        ...((asksStatus || asksAppointment) && tracking ? [action(tracking)] : []),
      ].filter((item,index,all)=>all.findIndex(other=>other.href===item.href && other.label===item.label)===index)
      const topicIntent = (topic: typeof otherTopics[number]) =>
        topic.id === 'appeal' && /محاول/.test(text) ? 'attempts' : topic.id
      return { desk: asksGrant || asksInvoice ? 'finance-scholarships'
          : asksLesson ? 'lecturer'
          : asksExam && !asksSwitch ? 'exams-appeals'
          : otherTopics.length && !asksSwitch ? otherTopics[0].desk
          : ambiguousFollow ? query.desk : 'admissions-officer',
        intent: [asksMode && 'mode', asksLesson && 'lesson',
          asksGrant && 'scholarship', asksInvoice && 'payment-history', asksSwitch && 'switch-study',
          asksAppointment && 'appointment',
          asksExam && (/محاول/.test(text) || examFollow ? 'attempts' : 'appeal'),
          ...otherTopics.map(topicIntent),
          ambiguousFollow && 'clarify',
          !asksMode && !asksLesson && !asksGrant && !asksInvoice && !asksSwitch && !asksAppointment && !asksExam &&
            !otherTopics.length && !ambiguousFollow && 'status']
          .filter(Boolean).join('+'),
        answer: sections.flatMap(section=>section.lines).filter(line=>line.trim()).join('\n'),
        actions: relevantActions.length ? relevantActions
          : otherTopics.length || ambiguousFollow || asksExam ? []
          : [{label:'متابعة الطلب',href:'/apply?tab=track'}] }
    }
    if (record.state && /مواعيدي|جدول دراستي/.test(text)) {
      if (record.state==='EXPIRED') return {desk:'academic-supervisor',intent:'schedule',
        answer:title+' · انتهت مدة الدراسة. راجع التجديد قبل متابعة المواعيد.',actions:[{label:'مراجعة التجديد',href:programPage}]}
      const schedule = own.filter(c=>c.sessionId || isSemesterAppeal(c) || c.label==='جدول الدراسة')
      return {desk:'academic-supervisor',intent:'schedule',answer:[title,record.state==='GRADUATED'?
        'تخرّجت ولا توجد مواعيد دراسة جديدة. راجع دعوة الحفل في قاعة الخريجين.':
        schedule.map(c=>c.title+' · '+c.detail).join('\n') || 'لا تظهر مواعيد مؤكدة. راجع جدول البرنامج.'].join('\n'),
        actions:record.state==='GRADUATED'?[{label:'قاعة الخريجين',href:'/campus/graduation'}]:[{label:'جدول البرنامج',href:programPage+'?section=schedule'}]}
    }
    if (record.state && !reading && !exams && !/واجب|تكليف|تقسيط|استرداد/.test(text) && /كيف ادفع|فاتور|فواتير|علي مصاري|كم علي|شو علي دفع/.test(text) && topics.length<=1) {
      const bills = own.filter(c=>['مراجعة الفاتورة','سجل المدفوعات'].includes(c.label))
      const open = bills.filter(c=>c.label==='مراجعة الفاتورة')
      if(open.some(c=>c.proofPending)) return {desk:'finance-scholarships',intent:'payment-history',
        answer:[title,...bills.map(c=>c.title+' · '+c.detail)].join('\n'), actions:bills.map(action)}
      if(!bills.length) return {desk:'finance-scholarships',intent:'payment-history',
        answer:title+'\nلم تظهر فاتورة مرتبطة بهذا البرنامج في سجل المدفوعات المتاح. راجع فواتير الحساب قبل أي تحويل.',
        actions:[{label:'عرض فواتير الحساب',href:'/dashboard?tab=payments'}]}
      if(!open.length) return {desk:'finance-scholarships',intent:'payment-history',
        answer:[title,...bills.map(c=>c.title+' · '+c.detail),'لا تظهر فاتورة مفتوحة لهذا البرنامج. لا تُعِد سداد فاتورة مدفوعة أو مُعفاة.'].join('\n'),
        actions:bills.map(action)}
    }
    if ((record.state==='active' || record.state==='GRADUATED') && topics.length===1 && topics[0].id==='research' &&
        /رسالتي|رسالة التخرج|رساله التخرج|بحث التخرج|مناقش/.test(text) && !publishing.test(text)) {
      const thesis=own.find(c=>c.label==='بحث التخرج')
      if(record.researchRequired===false) return {desk:'research',intent:'research',
        answer:title+' · بحث التخرج غير مطلوب في هذا البرنامج. يمكنك متابعة النشر العلمي من بوابة الباحث.',
        actions:[{label:'بوابة الباحث',href:'/dashboard?tab=researcher'}]}
      if(thesis || record.researchRequired===true) return {desk:'research',intent:'research',
        answer:'بحث التخرج في '+title+' · '+(thesis?.detail ?? 'بحث التخرج مطلوب. لم يظهر تسليم مرتبط بهذا التسجيل. راجع الخطة وشروط التسليم في مكتب البحث.'),
        actions:[{label:'بحث التخرج والمناقشة',href:programPage+'?tab=thesis'}]}
      return {desk:'research',intent:'research',
        answer:title+' · لا تظهر في سجل التسجيل قواعد كافية لتأكيد متطلب البحث. افتح مكتب الأبحاث لمراجعة حالة الطلب قبل التسليم.',
        actions:[{label:'مراجعة حالة البحث',href:programPage+'?tab=thesis'}]}
    }
    if (record.state==='active' && topics.length===1 && topics[0].id==='assignments')
      return compositeReply(topics,context,record.id,record.title)
    if (record.state==='active' && exams && topics.length<=1) {
      const review = own.find(c=>c.label==='مراجعة درجات الامتحانات')
      if (review && asksGradeReview(text) && !/اعاد[هة] فتح|محاولات/.test(text)) {
        return {desk:'exams-appeals', intent:'exam-records', answer:title+'\n'+review.detail, actions:[action(review)]}
      }
      const outstanding = /علي[اي]?|عندي|باقي|متبقي|شو احل|المطلوب/.test(text) && /امتحان|اختبار/.test(text) && !/التماس|مراجع|درج|نتيج/.test(text)
      const all = own.filter(c=>c.desk==='exams-appeals' && isExamRecord(c))
      const appealFirst = /التماس|اعاد[هة] فتح/.test(text)
      all.sort((a,b)=>Number(isSemesterAppeal(a)!==appealFirst)-Number(isSemesterAppeal(b)!==appealFirst))
      const records = outstanding ? all.filter(c=>!c.passed && !isSemesterAppeal(c)) : all
      if (outstanding && all.some(c=>c.passed) && !records.length) {
        return {desk:'exams-appeals',intent:'exam-records',answer:title+' · اجتزت جميع الامتحانات المنشورة الظاهرة لهذا البرنامج.',
          actions:[action(all.find(c=>c.passed)!)]}
      }
      const raise = /(?:ارفع|رفع).{0,24}(?:نتيج|درج).{0,16}اعتماد/.test(text)
      const lines = records.map((c,i)=>(i+1)+') '+c.title+' — '+c.detail)
      if (!records.some(c=>c.label==='امتحانات البرنامج')) lines.push(record.note ?? 'لا يظهر رصيد موثّق لامتحانات الوحدات والفصول. راجع حالة الدراسة في البرنامج.')
      const actions = Array.from(new Map(records.map(c=>[c.href,action(c)])).values())
      return {desk:'exams-appeals',intent:raise ? 'raise-result' : 'exam-records',
        answer:[title,raise ? 'راجع حالة رفع كل فصل في لوحة النتائج أدناه. إذا ظهر «مراجعة ورفع نتيجة الفصل» راجع الأعمال الناقصة قبل التأكيد. السؤال وحده لا يرفع النتيجة.' : '',...lines].filter(Boolean).join('\n'),
        actions:actions.length?actions:[{label:'فتح البرنامج',href:'/dashboard/program/'+encodeURIComponent(record.id)}]}
    }
    if (record.state==='active' && record.lectures && topics.length===1 && topics[0].id==='lecture')
      return compositeReply(topics,context,record.id,record.title)
    if (record.state==='active' && topics.length===1 && topics[0].id==='lecture' && record.studyMode==='AI_SELF_STUDY') {
      const progress=own.find(c=>c.label==='تقدّمي في الوحدات')
      const schedule = studentSchedule(context,record)
      const next = schedule[0]
      if (next) return {desk:'lecturer',intent:'personal-meetings',schedule,
        answer:title+' · لا محاضرات دفعة لهذا النمط.\n'+next.kind+' · '+next.detail,
        actions:[{label:next.label,href:next.href}]}
      return {desk:'lecturer',intent:'lecture',answer:title+' · لا محاضرات دفعة لهذا النمط.'+(progress?'\n'+progress.detail:''),
        actions: progress ? [action(progress)] : [{label:'فتح البرنامج',href:'/dashboard/program/'+encodeURIComponent(record.id)}]}
    }
    if ((record.state === 'GRADUATED' || record.state==='EXPIRED') && topics.length === 1 && ['research','certificates'].includes(topics[0].id) && !publishing.test(text)) {
      return compositeReply(topics,context,record.id,record.title)
    }
    if (topics.length > 1 && record.state && !publishing.test(text)) return compositeReply(topics,context,record.id,record.title)
    if (record.state && (reading || (identity && record.state !== 'active') || (record.state !== 'active' && exams) || (record.state !== 'active' && /كيف (?:ا)?سجل|كيف (?:ا)?تقدم|كيف التحق/.test(text)) ||
        (record.state !== 'active' && /مشرف|التماس|محاول|امتحان|واجب|محاضر|تقدم|درس|فصل|وصلت|دراستي/.test(text)))) {
      const graduate = record.state === 'GRADUATED'
      const expired = record.state === 'EXPIRED'
      const progress = own.find(c=>c.label==='تقدّمي في الوحدات')
      const stateDesk = /محاضر/.test(text) ? 'lecturer' : /التماس|امتحان|محاول/.test(text) ? 'exams-appeals'
        : /مشرف/.test(text) ? 'advisor' : 'academic-supervisor'
      return {desk:stateDesk,intent:'progress',
        answer: [title, graduate ? 'أنت خريج هذا البرنامج، تخرجت وانتهى الإشراف، ولا محاولات امتحان جديدة أو محاضرات أو التماس إعادة فتح لهذا التسجيل.' :
          expired ? 'انتهت مدة الدراسة. راجع التجديد من البرنامج.' : 'أنت مسجّل في هذا البرنامج.',
          progress?.detail ?? record.note ?? 'لا يظهر تقدّم وحدات مؤكد لهذا التسجيل. راجع صفحة البرنامج.'].join('\n'),
        actions: graduate ? [{label:'الانتقال لقاعة الخريجين',href:'/campus/graduation'}] :
          expired ? [{label:'مراجعة التجديد',href:programPage}] :
          [progress ? action(progress) : {label:'فتح البرنامج',href:'/dashboard/program/'+encodeURIComponent(record.id)}] }
    }
  }
  if(context.admin && /ادار|متابع|مراقب|مين انا|صلاحي|المذاكر|الطلاب/.test(text)){
    const lecture=/محاضر/.test(text)
    return {desk:'administration',intent:'monitor',hallId:lecture?'lecture-hall':'study-hall',
      answer:'أهلًا '+context.name+'، حسابك إداري. افتح قاعة المذاكرة واختر الطالب لمتابعة نشاطه الحالي. من قاعة المحاضرات اختر اللقاء لمتابعة الحضور والأسئلة والسبورة. المذاكرة لا تُحتسب حضورًا رسميًا.'}
  }
  if(/تحويل|احول|اتحول|انتقل|انتقال|تبديل|ابدل|اغير|بدل البشري/.test(text)&&/ذاتي|ذكاء|بشري|المحاضر|الدفعه|مسار|مجان|بدون رسوم/.test(text)){
    const choices=context.cards.filter(c=>c.label.startsWith('التحويل مجانًا')&&(!programId||c.programId===programId))
    if (!choices.length && /مجان|بدون رسوم/.test(text) && /ذاتي|ذكاء|بشري|محاضر|تخصص|برنامج|دفع[هة]/.test(text)) {
      return {desk:'admissions-officer',intent:'switch-study',answer:'التحويل المجاني للطالب المنتظر قبل إطلاق الدفعة يعني الانتقال من المحاضر البشري إلى الدراسة الذاتية بالذكاء الاصطناعي في نفس البرنامج فقط. لا يتضمن الانتقال إلى برنامج مختلف. لا يظهر لي الآن خيار تحويل مؤكد لهذا الحساب والبرنامج. راجع بطاقة انتظار الدفعة في لوحة الطالب.'}
    }
    if(choices.length)return {desk:'admissions-officer',intent:'switch-study',answer:choices.map(c=>c.title+' · '+c.detail).join('\n'),
      actions:choices.map(c=>({href:c.href,label:c.label}))}
  }
  if (/شهاداتي|شهادتي|وين الشهادات|اين الشهادات|وين شهادات|اين شهادات/.test(text) && !ceremony.test(text) && !/تحقق|صح[ةه]|مزور|توثيق|اصلي/.test(text))
    return certificateDocumentReply(context,programId)
  if (/مصعد|اسانسير|اصنصير|اسنصير|(?:اطلع|انزل|اصعد|اروح|ارجع) (?:علي |الي |ع)?(?:ال|لل)?طابق/.test(text))
    return {desk:query.desk,intent:'where',answer:'في التجوّل ثلاثي الأبعاد اضغط «المصعد ↕» من أي مكان أو المس باب المصعد المعدني. «أنت هنا» تحدد طابقك. اختر الأرضي للبهو والاستقبال، الأول للمشرفين والمحاضِرة والمكتبة، أو الثاني للقاعات والأنشطة. للعودة افتح المصعد مرة أخرى واختر الأرضي. في العرض الخفيف افتح الخريطة واختر الطابق ثم الوجهة و«انتقل الآن».'}
  const destination = campusDestination(text)
  const hall = halls.find(h => h.id === destination || text.replace(/ة/g,'ه').includes(normalize(h.role).replace(/ة/g,'ه')))
  if (hall && (destination === hall.id || /وين|مكان|كيف اصل|كيف اروح|كيف ادخل|دلني|اين|فين|وديني|خذني|بدي اروح/.test(text) || text === normalize(hall.role))) {
    const detail = hall.id === 'practice' ? ' التمارين للمراجعة. تسليم الواجبات والامتحانات الرسمية يُحفظ في سجلك.' : ''
    return {desk:query.desk, intent:'where', hallId:hall.id, answer:hall.role+' في طابق الأنشطة الثاني. اختر «فتح '+hall.role+'» هنا، أو من الخريطة اختر «الثاني · الأنشطة» ثم «'+hall.role+'». للتجوّل اختر «دلّني مشيًا» واتبع المسار إلى المصعد ثم إلى باب القاعة. الخدمات المتاحة تشمل '+hall.specialty+'.'+detail}
  }
  const accessCard = (label: string) => context.cards.find(c => c.label === label)
  if (/صوت|صوتي[ةه]|اتكلم صوت|احكي صوت|الميكروفون/.test(text)) {
    const card = accessCard('حالة الصوت الحي')
    return { desk: query.desk, intent: 'voice', actions: card ? [{ label: card.label, href: card.href }] : [],
      answer: (card ? card.title + ' — ' + card.detail + '\n' : '') +
        'من بطاقة المحادثة الصوتية في هذا المكتب أنشئ فاتورة الاشتراك بحساب طالب مؤكّد واسددها من المدفوعات، ثم تنتظر تفعيل الإدارة. بعد التفعيل حدّث الصلاحية ووافق على معالجة الصوت واسمح بالميكروفون ثم ابدأ، ويمكنك الإيقاف في أي وقت.' }
  }
  if (destination === "library" || /مكتب[ةه]|تحميل كتاب|كتب عام|ابحاث منشور|بحث منشور|محاضرات ورقي|شروح الوحد|المحاضره الورقيه/.test(text)) {
    const card = accessCard('حالة اشتراك المكتبة')
    return { desk: query.desk, intent: 'library', actions: card ? [{ label: card.label, href: card.href }] : [],
      answer: 'المكتبة في الطابق الأول، وفيها أبحاث وكتب اختارتها الإدارة للقراءة العامة.' +
        (card ? '\n' + card.title + ' — ' + card.detail : '') +
        '\nابحث عن البحث باسم الباحث أو التخصص، أو اختر الكتب وابحث باسم البرنامج أو المؤلف، ثم افتح «شروح الكتاب» للمحاضرات المرتبطة به واختر المطالعة أو التحميل.' }
  }
  const staff = directory.find(person => person.id === query.desk)
  const shortcut = (publicVisitor && /^(?:هل )?انا زائر[هة]?[؟?]?$/.test(text) ? {id:'visitor'} : undefined) ??
    staff?.topics.find(t => normalize(t.question) === text) ??
    directory.flatMap(p => p.topics).find(t => normalize(t.question) === text)
  const guide = (intent: string, answer: string, desk: Desk = query.desk,
    actions: { label: string; href: string }[] = []) =>
    ({ desk, intent, answer, actions, researcher: false })
  const programTitle = selected?.title ??
    (!programId && context.programs.length === 1 ? context.programs[0].title : undefined)
  // Ready questions are buttons only: every answer below is built from the
  // live context (guest = public facts, record holder = their own record).
  if (shortcut?.id === 'thesis' || (compositeTopics.filter(t => t.match.test(text)).length >= 2 && /(?:^|\s)و(?:ال)?(?:محاضر|رسال|شهاد|فاتور|منح|تقدم|امتحان|مشرف|تقسيط|طلب)|،/.test(text))) {
    const topics = shortcut?.id === 'thesis'
      ? compositeTopics.filter(t => ['lecture','research','certificates'].includes(t.id))
      : compositeTopics.filter(t => t.match.test(text))
    if (!programId && context.programs.length > 1)
      return guide('choose-program', 'اختر البرنامج الذي تقصده ثم أعد السؤال حتى لا تختلط بيانات برامجك. برامجك: ' +
        context.programs.map(p => '«' + p.title + '»').join('، ') + '.', topics[0].desk)
    return compositeReply(topics, context, programId, programTitle)
  }
  if (shortcut && ['where','tour','visitor','lesson','unknown'].includes(shortcut.id)) {
    const offers = context.cards.filter(c => c.href.startsWith('/apply?program=') && c.label === 'فتح طلب الالتحاق')
    const grants = context.cards.filter(c => c.label === 'مراجعة المنحة')
    if (shortcut.id === 'tour') return guide('tour',
      [(context.name ? 'أهلًا ' + context.name + '، ' : '') + 'أقسام المقر:',
       'الثاني · ' + halls.filter(h=>(context.programs.length ? context.programs : [undefined]).some(p=>campusDoor(h.id,context,p).access!=='hidden')).map(h => h.role).join('، '),
       ...directory.map(p => (faculty.includes(p) ? 'الأول' : 'الأرضي') + ' · ' + p.role + ' — ' + p.specialty)].join('\n'),
      'reception')
    if (shortcut.id === 'visitor') {
      if (context.role==='VISITOR') return guide('visitor',
        'أهلًا '+(context.name ?? '')+'، أنت مسجّل بحساب زائر. يمكنك استعراض البرامج والمنح والمواد العامة.',
        'reception',[{label:'البرامج والتقديم',href:'/apply'}])
      if (context.name) return guide('visitor',
        'أنت مسجل دخولك باسم ' + context.name + '، فتظهر لك سجلاتك أنت لا صفحات الزوار.' +
        (context.programs.length ? ' برامجك: ' + context.programs.map(p => '«' + p.title + '»').join('، ') + '.' : ' لا برنامج مسجل في جلستك بعد.') +
        ' اسأل أي مكتب عن فاتورتك أو تقدمك أو شهادتك وسيجيب من سجلك.',
        'reception', [{ label: 'فتح لوحة الطالب', href: '/dashboard' }])
      return guide('visitor',
        'كـزائر ترى الحقائق العامة الحية فقط: ' + offers.length + ' برنامجًا مفتوحًا للتقديم' +
        (offers.length ? '، منها ' + offers.slice(0, 3).map(c => '«' + c.title + '»').join('، ') : '') +
        (context.grantStatus==='unverified' ? '، وتعذّر التحقق من حصر المنح حاليًا' : '، و' + grants.length + ' منحة متاحة حاليًا') +
        (grants.length ? '، منها ' + grants.slice(0, 3).map(c => '«' + c.title + '»').join('، ') : '') +
        '. لا ترى سجلات أي طالب. للخدمات الشخصية أنشئ حسابًا وأكّد بريدك ثم سجّل دخولك.\n' + emailSteps,
        'reception', offers.slice(0, 3).map(c => ({ label: 'طلب التحاق · ' + c.title, href: c.href })))
    }
    if (shortcut.id === 'where') {
      const unpaid = context.cards.find(c => c.label === 'مراجعة الفاتورة')
      const waiting = context.cards.find(c => c.label.startsWith('التحويل مجانًا'))
      const cert = context.cards.find(c => ['فتح الشهادات','شهادة إتمام البرنامج','مراجعة استحقاق الشهادة'].includes(c.label))
      const hint = unpaid ? 'عندك فاتورة مفتوحة: ' + unpaid.title + ' — ' + unpaid.detail + '، ومكتبها المالية والمنح في الأرضي.'
        : waiting ? 'أنت منتظر إطلاق دفعة في «' + waiting.title + '»، ومكتبك القبول والتسجيل في الأرضي.'
        : cert ? 'عندك شهادة في سجلك: ' + cert.title + ' — ' + cert.detail + '، ومكتبها البحوث والشهادات في الأول.'
        : context.name && context.programs.length ? 'برامجك: ' + context.programs.map(p => '«' + p.title + '»').join('، ') + '. اكتب موضوعك وسأدلّك على المكتب المختص.'
        : 'اكتب موضوعًا قصيرًا مثل «منحة» أو «فاتورة» أو «شهادة» وسأدلّك على المكتب المختص، أو اختر من أقسام المقر.'
      return guide('where', (context.name ? 'أهلًا ' + context.name + '. ' : '') + hint +
        '\nالمكاتب: ' + directory.map(p => p.role).join('، ') + '.', 'reception',
        unpaid ? [{ label: unpaid.label + ' · ' + unpaid.title, href: unpaid.href }] : [])
    }
    if (shortcut.id === 'lesson') {
      const progress = context.cards.find(c => c.label === 'تقدّمي في الوحدات' && (!programId || c.programId === programId))
      return guide('lesson',
        (progress ? 'من سجلك: ' + progress.title + ' — ' + progress.detail + '\n' : absence('progress', context, programTitle) + '\n') +
        'اكتب عنوان الوحدة أو المفهوم الذي توقفت عنده وما فهمته وأين بدأت الصعوبة، لأشرح الفكرة بمثال من درسك أنت.',
        'lecturer', progress ? [{ label: progress.label + ' · ' + progress.title, href: progress.href }] : [])
    }
    return guide('unknown',
      'إذا لم يعرف المكتب الجواب، اطلب «مراجعة بشرية» من داخل هذا المكتب نفسه: اكتب طلبك وسيصل إشعار للإدارة وتتابع الرد هنا، أو افتح التواصل مع الأكاديمية. اذكر المكتب الذي راجعته وسؤالك وما جربته، ولا تضع أكوادًا أو كلمات مرور.',
      'administration', [{ label: 'تواصل مع الأكاديمية', href: '/contact' }])
  }
  if (/^(?:وين|اين|فين|كيف (?:اصل|اروح)|دلني علي) (?:مكتب )?(?:ال)?(?:مالي[ةه]|محاسب[ةه]|دفع)[؟? ]*$/.test(text))
    return guide('where', 'مكتب المالية والمنح في الطابق الأرضي. اختر زيارة المكتب مباشرة أو اتبع الإرشاد للمشي إليه. هناك يمكنك مراجعة الفواتير والمنح والتقسيط.', 'finance-scholarships')
  if (/اقسام المقر|المكاتب المتاح|^(?:مين بساعدني|وين اروح|انا ضايع)[؟? ]*$/.test(text))
    return guide('tour', ['اختر مكتبًا حسب سؤالك:', 'الثاني · '+halls.map(h=>h.role).join('، '), ...directory.map(p => (faculty.includes(p) ? 'الأول' : 'الأرضي') + ' · ' + p.role + ' — ' + p.specialty)].join('\n'), 'reception')
  if (/^(?:وين|اين|فين|كيف اصل) (?:مكتب )?(?:ال)?(?:قبول|تسجيل|الدعم|دعم|ادار[ةه]|امتحانات|شهادات|بحوث|اشراف|محاضرات)[؟? ]*$/.test(text)) {
    const target: Desk = /دعم/.test(text) ? 'support' : /ادار/.test(text) ? 'administration'
      : /امتحان/.test(text) ? 'exams-appeals' : /شهاد|بحوث/.test(text) ? 'research'
      : /اشراف/.test(text) ? 'advisor' : /محاضرات/.test(text) ? 'lecturer' : 'admissions-officer'
    const office = directory.find(p => p.id === (target === 'exams-appeals' ? 'faculty-exams' : target))
    if (office) return guide('where', office.role + ' في الطابق ' + (faculty.includes(office) ? 'الأول' : 'الأرضي') +
      '. اختصاص المكتب هو ' + office.specialty + '. اختر الزيارة المباشرة أو الإرشاد مشيًا.', target)
  }
  if (/دوام|ساعات العمل/.test(text))
    return guide('unknown', 'لا يعرض دليل المقر ساعات دوام مؤكدة. افتح التواصل مع الأكاديمية وحدّد المكتب واليوم الذي ترغب بمراجعته.', 'reception')

  const prior = previous && previous.length <= 500 ? suggest(previous)[0]?.id : undefined
  const follow = /^(?:و?بعدين|وكيف|كيف (?:اقدم|اتحقق|باكد|اتاكد|حي[تا]كد|بتم التحقق)|شو بعد|شو بصير|شو الخطو|كيف هيك|وضح|اشرح اكثر|وين احط الكود|كيف اتاكد)/.test(text)
  let intent = officeIntent(query.desk, text, suggest(query.question)[0]?.id)
  if(/(?:مين|من|اسم|تواصل|احكي|اراسل|اكلم|كيف اتصل).*مشرف|مشرفي|مشرف البرنامج/.test(text)&&!/تقييم|امتحان|اختبار/.test(text))intent='contact'
  if (publishing.test(text)) intent='research'
  if (ceremony.test(text)) intent='certificates'
  if(/خطتي الدراس|خطه الدراس|خطة الدراس|جدول دراستي/.test(text))intent='progress'
  if (/^(?:شو|ايش|ما|مين|كيف).*(?:شغلك|اختصاصك|بتساعدني|مهامك|وظيفتك|خدماتكم|بتعمل)/.test(text) && !intent && staff)
    return guide('office', staff.role + ' · ' + staff.specialty + '\n' + staff.topics.map(t => '• ' + t.question).join('\n'))
  const lesson = /اشرحلي|اشرح لي|اشرح |مش فاهم|فهمني|ما معني|ما مفهوم|وضحلي|مثال علي|مثال عن/.test(text)
  if ((!intent && (/الدرس|شرح الماد|سؤال عن الماد/.test(text) || (lesson && ['lecturer','advisor','academic-supervisor'].includes(query.desk)))) ||
      (lesson && (intent === 'progress' || intent === 'lecture') && !/موعد|جدول|تقدمي|نسبه|مغلق|مقفل|واجب|تسليم/.test(text)))
    return guide('lesson', 'اكتب عنوان الوحدة واسم الدرس أو المفهوم الذي توقفت عنده. حدّد ما فهمته وأين بدأت الصعوبة لأشرح الفكرة بمثال. إن كان السؤال عن ملاحظة على إجابتك، افتح الإشراف وأرسل اسم التقييم دون بيانات خاصة.', 'lecturer')
  if ((prior === 'appeal' || prior === 'attempts') && /كيف اعيد|انتهي الموعد|فاتني|ارفعها|خلص الوقت|خلصت شو/.test(text)) intent = 'appeal'
  if (prior === 'scholarship' && /^(?:و?كيف|وين|شو|متي|وبعدين)/.test(text) && /كود|تحقق|تاكيد|انتظار|اعتماد/.test(text) && !/البريد|حسابي|دخول/.test(text)) intent = 'scholarship'
  else if (prior === 'scholarship' && follow && (!intent || ['register', 'status'].includes(intent))) intent = 'scholarship'
  else if (!intent && follow && prior) intent = prior
  // A signed-in student's own tuition-plan balance / paid state is his
  // finance record, never the published catalogue: «كم باقي من خطة
  // الرسوم؟» with a programme already selected must not ask for the
  // programme name or route to admissions (final audit A088DF4).
  const personalTuitionBalance = context.role === 'STUDENT' &&
    (/(?:باقي|متبقي|ضايل|تبقي).{0,24}(?:رسوم|خط[ةه] (?:ال)?رسوم)|(?:رسوم|خط[ةه] الرسوم).{0,24}(?:باقي|متبقي)|(?:دفعت|سددت) (?:ال)?رسوم|علي (?:رسوم|دفع)/.test(text))
  if (personalTuitionBalance) intent = 'installments'
  if (!personalTuitionBalance && exact.length && (!intent || (intent === 'status' && !/طلبي|حال[ةه]|تتبع|ناقص/.test(text)))) intent = 'register'
  if (/^(?:بدي|اريد|ممكن|كيف).*(?:اقدم طلب التحاق|تقدملي طلب|تسجلني|سجلني)/.test(text) && !/منح|اعفا|دفع/.test(text)) intent = 'register'
  // Published tuition and the student's outstanding invoices are separate records.
  if (intent !== 'scholarship' && intent !== 'installments' && !/حجز المقعد/.test(text) &&
      /سعر|تكلف[ةه]|بكم|رسوم|كم حق|قديش حق/.test(text) && !/فاتور|فواتير|ذمتي|ادفع|بدفع|الدفع|سداد|اسدد|علي دفع/.test(text)) {
    if (exact.length !== 1) return guide('register', 'اكتب اسم البرنامج كاملًا لأحدّد رسومه المنشورة. افتح قائمة البرامج لاختيار الاسم، ثم راجع التكلفة النهائية في نموذج الالتحاق.', 'admissions-officer')
    const [offer] = exact
    return { ...guide('register', offer.title + ' — ' + offer.detail, 'admissions-officer'),
      actions: [{ label: offer.label, href: offer.href }] }
  }
  if (!intent && staff && !/مرحبا|السلام عليكم|اهلا|صباح الخير|مساء الخير/.test(text)) {
    // Root logic: an unmatched question gets a short clarification bound to
    // this desk — never a dump of the asker's record or a topics list.
    return guide('unknown',
      'ما طابقت سؤالك مع خدمة محددة في ' + staff.role + '. حدّد الموضوع بكلمة مثل «فاتورة» أو «منحة» أو «امتحان» أو «شهادة»، أو اطلب مراجعة بشرية من هذا المكتب وسيصل طلبك للإدارة.')
  }
  if (!intent) {
    const answer = /مرحبا|السلام عليكم|اهلا|صباح الخير|مساء الخير/.test(text)
      ? 'أهلًا بك في الأكاديمية! كيف أساعدك في زيارتك اليوم؟'
      : (context.name ? 'بحثت في سجلك ولم أطابق سؤالك مع خدمة محددة. ' : 'كـزائر أرى البرامج والمنح المفتوحة فقط. ') +
        'اكتب اسم الخدمة مثل «فاتورة» أو «منحة» أو «شهادة» أو «مشرفي»، أو اطلب مراجعة بشرية من هذا المكتب.'
    return { desk: query.desk, answer }
  }

  const topic = resolveTopic(intent, text, !!context.name, (selected ?? (context.programs.length===1 ? context.programs[0] : undefined))?.state)
  const { desk, advice } = topic
  if (topic.personal && selected && context.programs.some(p =>
    p.id !== selected.id && p.title.length > 2 && text.includes(normalize(p.title)) &&
    !normalize(selected.title).includes(normalize(p.title)))) {
    return guide(intent, 'اسم البرنامج في سؤالك يختلف عن الاختيار الحالي. اختر البرنامج المقصود ثم أعد السؤال.', desk)
  }
  if (topic.personal && !programId && context.programs.length > 1) {
    return { desk, intent, answer: 'اختر البرنامج الذي تقصده ثم أعد السؤال حتى لا تختلط بيانات برامجك. برامجك: ' +
      context.programs.map(p => '«' + p.title + '»').join('، ') + '.' }
  }
  const program = selected ?? (!programId && context.programs.length === 1 ? context.programs[0] : undefined)
  if (program && 'applicantOnly' in program && program.applicantOnly &&
      ['progress', 'semester-two', 'lecture', 'contact', 'appeal', 'attempts', 'renew'].includes(intent)) {
    return { desk: 'admissions-officer' as const, intent: 'status' as const, answer: 'تابع طلب التحاقك أولًا. لا يظهر تسجيل دراسي لهذا البرنامج بعد.' }
  }
  if (topic.showSupervisor && program?.supervisor) {
    return { desk, intent, actions:[{href:'/dashboard/program/'+encodeURIComponent(program.id)+'?tab=supervision',label:'فتح الإشراف والتواصل مع المشرف'}], answer: [program.title, 'المشرف المعيّن لك هو ' + program.supervisor + '.', advice].join('\n') }
  }

  // Public offers are independent of the active enrolment. Private records
  // must match an explicit selection; don't substitute another programme.
  const topicCards = context.cards.filter(card => card.desk === desk && topic.cards?.(card))
  const ownMode = intent === 'mode' && program?.studyMode
    ? 'نمطك الحالي في «' + program.title + '» هو ' +
      (program.studyMode === 'AI_SELF_STUDY' ? 'الدراسة الذاتية بالذكاء الاصطناعي' : 'المحاضر البشري') + '.'
    : undefined
  if (ownMode && program?.state==='active' && /برنامجي|نمطي|نمط دراستي/.test(text)) {
    const progress=context.cards.find(c=>c.programId===program.id && c.label==='تقدّمي في الوحدات')
    return {desk:'admissions-officer',intent:'mode',answer:[ownMode,progress?.detail].filter(Boolean).join('\n'),
      actions:[{label:'فتح البرنامج · '+program.title,href:'/dashboard/program/'+encodeURIComponent(program.id)}]}
  }
  const grantProgram = intent === 'scholarship' && exact.length === 1 ? exact[0] : undefined
  if (grantProgram && programId && grantProgram.programId !== programId)
    return guide(intent, 'البرنامج المذكور يختلف عن اختيارك. اختر البرنامج المقصود أولًا حتى تظهر منحته فقط.', desk)
  const cards = topicCards.filter(card => {
    if (grantProgram && card.programId && card.programId !== grantProgram.programId) return false
    if (intent === 'register' && exact.length) return exact.includes(card)
    if (!programId || card.programId === programId) return true
    if (intent === 'scholarship') return !card.programId
    return (intent === 'register' || intent === 'research') && card.href.startsWith('/apply?program=')
  })
  // Resolve names before the programme filter. A longer campaign name
  // must not match a shorter campaign merely because the latter is in scope.
  const mentioned = new Set<string>()
  if (intent === 'scholarship') {
    const names = [...new Set(topicCards.map(card => normalize(card.title)).filter(Boolean))]
      .sort((a, b) => b.length - a.length)
    const word = (char: string) => /[\p{L}\p{N}_]/u.test(char)
    let remaining = text
    for (const name of names) {
      let cursor = 0
      let start: number
      while ((start = remaining.indexOf(name, cursor)) >= 0) {
        const end = start + name.length
        const previous = remaining[start - 1] || ''
        const beginsWord = !word(previous) || (/[وف]/u.test(previous) && !word(remaining[start - 2] || ''))
        if (beginsWord && !word(remaining[end] || '')) {
          mentioned.add(name)
          remaining = remaining.slice(0, start) + '\u0000' + remaining.slice(end)
          cursor = start + 1
        } else cursor = end
      }
    }
  }
  const matches = cards.filter(card => card.title && (intent === 'scholarship'
    ? mentioned.has(normalize(card.title))
    : text.includes(normalize(card.title))))
  const candidates = mentioned.size || matches.length ? matches : cards
  const grantOpen = (card: CampusContext['cards'][number]) => card.label === 'مراجعة المنحة'
  // Count availability against the full matching set, before limiting display.
  // For a named grant, prioritize open places only within that campaign.
  const ranked = intent === 'scholarship'
    ? [...candidates.filter(grantOpen), ...candidates.filter(card => !grantOpen(card))]
    : candidates
  const relevant = ranked.slice(0, intent === 'scholarship' ? 8 : intent==='pay'?20:3)
  const facts = relevant
    .map(card => [card.title, card.detail].filter(Boolean).join(' — '))
  if (intent === 'scholarship') {
    if (context.grantStatus === 'disabled' && !candidates.length)
      facts.push('قائمة المنح غير مفعّلة حاليًا. لا أستطيع تأكيد عرض متاح. اطلب من مكتب القبول التحقق من منح البرنامج.')
    if (context.grantStatus === 'verified') facts.push('المنح المنتهية لا تظهر ضمن عروض التقديم. راجع تاريخ انتهاء المنحة والمقاعد المتاحة قبل التقديم.')
    if (context.grantStatus === 'unverified') facts.push('تعذّر التحقق من كل المنح الآن. راجع نموذج الطلب أو أعد المحاولة.')
    else if (context.grantStatus === 'verified' && !candidates.some(grantOpen)) {
      const title = grantProgram?.title || programId && (selected?.title || context.cards.find(card =>
        card.programId === programId && card.desk === 'admissions-officer' && card.label === 'فتح طلب الالتحاق',
      )?.title)
      if (mentioned.size && !matches.length) facts.push('لا تظهر المنحة المذكورة للبرنامج المحدد.')
      else if (matches.length) facts.push('المنحة المذكورة ليست متاحة حاليًا.')
      else if (title) facts.push('لا تظهر منح متاحة حاليًا لبرنامج «' + title + '».')
      else if (programId) facts.push('لا تظهر منح متاحة حاليًا للبرنامج المحدد.')
      else facts.push('لا تظهر منح عامة متاحة حاليًا في الأكاديمية.')
    }
    if (candidates.length > relevant.length) facts.push('لمراجعة بقية العروض افتح صفحة طلب الالتحاق.')
  }
  if (intent === 'register' && !facts.length) facts.push('لا يظهر برنامج مفتوح مطابق حاليًا. تأكد من اسم البرنامج وحالة التسجيل قبل تعبئة الطلب.')
  if (topic.personal && !facts.length) facts.push(absence(intent, context, program?.title))
  if (ownMode) facts.unshift(ownMode)
  if(intent==='pay' && context.role==='STUDENT' && !relevant.length)
    return {desk,intent,answer:facts.join('\n'),actions:[{label:'عرض فواتير الحساب',href:'/dashboard?tab=payments'}]}
  if(intent==='pay' && relevant.some(c=>c.proofPending))
    return {desk,intent,answer:facts.join('\n'),actions:relevant.map(c=>({href:c.href,label:c.label+' · '+c.title}))}
  if(intent==='pay' && relevant.length && relevant.every(c=>c.label==='سجل المدفوعات')){
    return {desk,intent,answer:[...facts,'لا تُعِد سداد فاتورة مدفوعة أو مُعفاة. راجع سجل المدفوعات للاطلاع على إيصالاتك.'].join('\n'),
      actions:relevant.map(c=>({href:c.href,label:c.label+' · '+c.title}))}
  }
  if (intent === 'scholarship' && /ادفع|اسدد|الدفع/.test(text)) facts.push(paymentSteps)
  const actions = relevant.filter(c=>c.label!=='منحة ممتلئة').map(({ href, label, title }) => ({
    href, label: intent === 'register' ? 'ابدأ طلب ' + title
      : intent === 'scholarship' ? 'طلب التحاق · ' + (offers.find(o => o.href === href)?.title ?? title)
      : relevant.length > 1 ? label + ' · ' + title : label,
  }))
  if (intent === 'scholarship') {
    if (grantProgram && candidates.some(grantOpen) && !actions.some(action => action.href === grantProgram.href))
      actions.push({ href: grantProgram.href, label: 'طلب الالتحاق · ' + grantProgram.title })
    const invoiceScope = programId || grantProgram?.programId
    if (invoiceScope || context.programs.length <= 1) {
      for (const bill of context.cards.filter(c => c.waiver && c.label === 'مراجعة الفاتورة' &&
        (!invoiceScope || c.programId === invoiceScope))) {
        facts.unshift(bill.title + ' — ' + bill.detail)
        actions.unshift({ href: bill.href + '&waiver=1', label: (bill.waiver === 'VERIFIED' ? 'متابعة الاعتماد' : 'تحقق من الكود') + ' · ' + bill.title })
      }
    }
  }
  // No campaign for this selection. Never substitute another program's grant
  // or instruct the student to redeem an unissued code.
  if (intent==='scholarship' && context.grantStatus==='verified' && !mentioned.size &&
      !candidates.length && !actions.length && !/كود|رمز|تحقق|اعتماد|انتظار|اعفا/.test(text)) {
    return {desk,intent,answer:[...facts,'للاستفسار عن عروض لاحقة، تواصل مع المالية واذكر اسم البرنامج.'].join('\n'),
      actions:[{label:'الاستفسار عن المنح',href:'/contact'}]}
  }
  if (intent === 'register' && relevant.length && !matches.length && cards.length > relevant.length)
    facts.unshift('هذه أمثلة من البرامج المفتوحة. ابحث باسم التخصص في قائمة التقديم لاختيار برنامج آخر.')
  if (intent === 'certificates' && ceremony.test(text)) actions.unshift({label:'حفلات تخرّجي',href:'/campus/graduation'})
  const researcher = intent === 'research' && (publishing.test(text) || /باحث|اعتماد بحثي/.test(text))
  // A service door, not a record claim: when no card exists (guest, or no
  // record yet) the desk still hands over the specialist service link.
  if (!actions.length) {
    const door: Record<string, { label: string; href: string }> = {
      contact: { label: 'فتح الإشراف والمراسلة', href: '/dashboard?tab=supervision' },
      lecture: { label: 'فتح المحاضرات', href: '/dashboard?tab=lectures' },
      certificates: { label: 'فتح شهاداتي', href: '/dashboard?tab=certs' },
      pay: { label: 'فتح فواتيرك', href: '/dashboard?tab=payments' },
      installments: { label: 'فتح فواتيرك', href: '/dashboard?tab=payments' },
      status: { label: 'تتبّع طلبك', href: '/apply?tab=track' },
      login: { label: 'تسجيل الدخول', href: '/login' },
      escalate: { label: 'تواصل مع الأكاديمية', href: '/contact' },
      bug: { label: 'تواصل مع الأكاديمية', href: '/contact' },
    }
    for (const key of Object.keys(door)) if (!serviceDoorAllowed(door[key].href, context.role)) delete door[key]
    if (intent==='scholarship' && context.grantStatus==='unverified')
      actions.push({label:'الاستفسار عن المنح',href:'/contact'})
    if (intent==='research' && !researcher && program?.state==='active')
      actions.push({label:'مراجعة متطلبات البحث',href:'/dashboard/program/'+encodeURIComponent(program.id)+'?tab=thesis'})
    if (door[intent]) actions.push(door[intent])
  }
  if (intent === 'scholarship' && relevant.length && !facts.some(fact=>fact.includes('لا يحجز')))
    facts.push('عرض المنحة لا يحجز مقعدًا ولا يغيّر الفاتورة؛ الإصدار والاعتماد بقرار الإدارة.')
  const guidance = context.name ? advice.replace(/سجّل الدخول بحساب الخريج وافتح|سجّل الدخول وافتح/g, 'افتح') : advice
  const asksHow = /كيف|خطوات|طريقه|اجراءات|تسجيل دخول|حساب جديد|بتغطي|تغطي|شو يشمل|ماذا يشمل|شكوى|شكوي|ما حدا رد|تصعيد|مشكلتي|لم تحل|لا استطيع الدخول|الدخول الي حسابي|زر او صفح|لا تعمل|عطل|تفعيل|افعل حسابي|رابط التفعيل|كود|رمز|استفيد|اقدم|تقديم|اسجل|ادفع|اسدد|تحقق|اعتماد|انتظار|شروط|وثائق|مستندات|ماذا افعل|شو اعمل|بعدين|نسيت|استعاد|استرداد|تقسيط|اختبر|امتحان|التماس|انتهي|اعيد|اعترض|درجتي|ليش|لازم|بالترتيب|مقفل/.test(text)
  return { desk, intent, actions, researcher,
    answer: dedupeLines([...(facts.length ? facts : ['لا تظهر بيانات مؤكدة لهذا السؤال الآن.']), ...(asksHow ? [guidance] : [])].flatMap(part=>part.split('\n'))).join('\n') }
}
