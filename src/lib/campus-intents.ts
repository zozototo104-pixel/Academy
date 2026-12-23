import { campusIsRefusal, campusRequestParts } from './campus-request-plan'

// The desk shortcuts and HTTP answers share the same ordered Arabic intents.
// Specific phrases take precedence over
// generic words like طلب and برنامج, while still offering other matches.
export const visits = [
  { id: "register", label: "أسجّل في برنامج", match: /تسجيل|سجل|التحاق|قبول|برنامج|برامج|تقديم|اقدم|تخصص|معادل|التحق|قدملي|انضم للبرنامج|register/ },
  { id: "status", label: "أتتبّع طلبي", match: /طلب|كود التتبع|تتبع|متابع.*قبول|تم قبولي|قبلتوني|ناقص|نواقص|مستند|مرفق|وثيق|وثائق|اوراق/ },
  { id: "pay", label: "أدفع فاتورة", match: /دفع(?!تي|ة|ات|ه)|سدد|سداد|فاتور|فواتير|رسوم|مبلغ|وصل الدفع|ايصال|حوال[ةه]|تحويل بنكي|usdt|باينانس|علي مصاري|(?:كم|قديش) علي[ا]?(?=$|[^ء-ي])(?!\s+(?:(?:من|عدد)\s+)?(?:ال)?(?:امتحان|اختبار|واجب|تكليف|محاول|وحد[ةه]|وحدات|قراء|محاضر|درس))|شو علي[ا]? (?:دفع|فلوس|مصاري|رسوم|فاتور|فواتير|مبلغ|قسط|اقساط|سداد)|ذمتي|invoice|payment/ },
  { id: "scholarship", label: "أستفسر عن منحة", match: /منح|اعفاء|اعفا|كود الخصم|قائمه الانتظار|قائمة الانتظار|خصم دراسي/ },
  { id: "contact", label: "أسأل مشرفي", match: /مشرف|اشراف|supervisor/ },
  { id: "lecture", label: "أحضر محاضرة", match: /محاضر|لقاء|زوم|zoom|lecture|دفعتي|اسم الدفعة|جدول الدفعة/ },
  { id: "appeal", label: "امتحان أو التماس", match: /امتحان|اختبار|امتحن|اختبر|رفع (?:ال)?(?:درج|علام|نتيج|اجاب)|ارفع (?:ال)?(?:درج|علام|نتيج|اجاب)|التماس|اعتراض|تقييم|exam/ },
  { id: "login", label: "أحتاج دعمًا", match: /دخول|حساب|تفعيل البريد|تاكيد البريد|التحقق من البريد|مرور|دعم|باسورد|باسوورد|رمز التحقق/ },
  { id: "research", label: "البحوث والمناقشات", match: /(?:^|\s)(?:ال)?بحث|بحوث|ابحاث|باحث|رسالتي|الرسالة|رسالة (ال)?(ماجستير|دكتوراه|تخرج)|اطروح|مناقش/ },
  { id: "certificates", label: "شهاداتي", match: /شهاد|وثيقة التخرج|^(?:ال)?تخرج$/ },
  { id: "semester-two", label: "فتح الفصل الثاني", match: /فصل.*(ثاني|تاني|٢|2|مقفل|مغلق|مسكر)|فتح الفصل|مقفل|مغلق/ },
  { id: "installments", label: "التقسيط والاسترداد", match: /قسط|اقساط|تقسيط|استرد|استرجاع/ },
  { id: "progress", label: "تقدّمي وجدولي", match: /قراء[هة]|اقرا|درس|تقدمي|وصلت|جدول|مواعيدي|وحدات|وحد[هة]|فصل|دروسي|دراستي/ },
  { id: "mode", label: "أنماط الدراسة", match: /نمط|انماط|الي[هة] الدراس|دراس.*ذاتي|ذكاء اصطناعي|محاضر بشري|الفرق بين.*(?:بشري|ذكاء)/ },
  { id: "attempts", label: "محاولات الامتحان", match: /محاول/ },
  { id: "renew", label: "تجديد الفصل", match: /تجديد|تمديد|اجدد|انتهت مدة/ },
  { id: "bug", label: "عطل تقني", match: /عطل|خلل|لا يعمل|لا تعمل|مش شغال|خطا/ },
  { id: "escalate", label: "أراجع الإدارة", match: /لم تحل|لم يعرف المكتب|احكي مع حدا|تواصل مع الاكاديمي|تصعيد|اشتك|شكو[ىي]|شكاي[هة]|(?:^|مكتب |مع |اراجع )الادار[ةه](?:$|[؟?])|الادار[ةه] (?:عن|بخصوص)/ },
] as const;

export type CampusIntent = typeof visits[number]["id"];

export function suggest(question: string) {
  const q = question.normalize("NFKC").toLowerCase().replace(/[أإآٱ]/g, "ا")
    .replace(/[ً-ْـٰ]/g, "").replace(/\s+/g, " ").trim();
  const matches = visits.filter(v => v.match.test(q));
  const preferred: CampusIntent[] = [
    "bug", "escalate", "installments", "scholarship", "attempts", "renew",
    "semester-two", "mode", "certificates", "research", "appeal", "contact", "lecture",
    "pay", "progress", "login",
  ];
  if (/وثائق.*تسجيل|تسجيل.*وثائق/.test(q)) preferred.unshift("register");
  if (/وصل.*طلب|طلب.*وصل/.test(q)) preferred.unshift("status");
  if (/معادل/.test(q)) preferred.unshift("register");
  if (/تسجيل الدخول|كلم[هة] المرور/.test(q)) preferred.unshift("login");
  if (/تتبع|متابع|حال[ةه]|طلبي|تم قبولي|قبلتوني|نواقص|ناقص|مستند|مرفق|وثيق|وثائق|اوراق/.test(q)) preferred.push("status");
  if (!preferred.includes("register")) preferred.push("register");
  if (!preferred.includes("status")) preferred.push("status");
  if (/منح|اعفا/.test(q) && !/استرداد|تقسيط/.test(q)) preferred.unshift("scholarship");
  else if (/دفع|سداد|فاتور/.test(q) && !/منح|اعفا|استرد|تقسيط|قسط|دفعتي/.test(q) && /رسوم|التحاق/.test(q)) preferred.unshift("pay");
  return matches.sort((a, b) => preferred.indexOf(a.id) - preferred.indexOf(b.id));
}


// Shared between map search and the desk reply. Match whole book words so
// "مكتب" and "كتابة" cannot redirect a visitor to the library.
export function campusDestination(text: string) {
  const q = text.normalize("NFKC").replace(/[أإآٱ]/g,"ا").replace(/[ً-ْـٰ]/g,"")
    .replace(/ة/g,"ه").replace(/[^ء-ي0-9]+/g," ").trim();
  if (/مكتبه|محاضر(?:ات|ه) (?:ال)?ورقي|شروح الوحد|ابحاث منشور|بحث منشور/.test(q)) return "library";
  if (/^(?:(?:بدي|وين|اين|فين|عندكم|الاقي|اريد|احمل|تحميل|اقرا|قراءه|ابحث عن|عن|علي|على|في|ممكن) )*(?:ال)?(?:كتب|كتاب)(?:$| عام| للقراءه| للتحميل)/.test(q)) return "library";
  if (/قاعه (?:ال)?محاضر(?:ه|ات)|^وين المحاضرات$|^المحاضرات$/.test(q)) return "lecture-hall";
  if (/(?:امتحان|اختبار) تجريبي|اتدرب علي الامتحان|اتدرب على الامتحان/.test(q)) return "practice";
  if (/^(?:وين اروح|مين بساعدني|انا ضايع|الاستقبال)$/.test(q)) return "reception";
}

export function asksExamRecord(question: string) {
  const text = campusRequestParts(String(question??'')).filter(part=>!campusIsRefusal(part))
    .filter(part=>!(/محاول/.test(part)&&/دخول|تسجيل|دفع|دعم|كلم[هة] (?:السر|المرور)/.test(part)&&!/امتحان|اختبار/.test(part))).join(' ')
  if (/امتحاناتي|اختباراتي|محاولاتي|امتحاني|اختباري|التماسي|(?:علي[اي]?|عندي|المتبقي[هة]?|المطلوب[هة]?).{0,24}(?:امتحان|اختبار|محاول)/.test(text) && !/تجريبي/.test(text)) return true
  return /محاول|امتحان|امتحن|اختبار|التماس|اعتراض|تقييم|نتيج|درجتي|علامتي|مراجع[ةه] الدرج/.test(text) &&
    !/تجريبي|ما هو|ما هي|ما معن[يى]/.test(text)
}

export function asksTuitionInstallment(question: string) {
  return /تقسيط|قسط|اقساط/.test(question.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,''))
}

export function asksGradeReview(question: string) {
  const text = question.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'')
  return /اعتراض|اعترض|مراجع|التماس/.test(text) && /درج|علام|نتيج|تصحيح/.test(text) &&
    !/واجب|تكليف|تقسيط|استرداد/.test(text)
}

// A narrow record question must not mix an issued bill, the overall
// study plan, and what is due today. Compound questions keep their
// ordinary multi-source routing. The server applies this only for the
// authenticated student and never takes facts from chat history.
export type CampusFinanceFocus = 'invoice' | 'invoice-overview' | 'plan' | 'due-date' | 'installments' | 'payment-status' | 'invoice-and-plan' | 'clarify'

export function campusFinanceFocus(
  question: string, previous: string | undefined, inFinanceDesk: boolean,
): CampusFinanceFocus | undefined {
  const bareAmount = /^(?:طيب\s*)?(?:قديش|كم|بكم|كام)(?:\s+(?:عليا|علي|المبلغ|المتبقي|متبقي|باقي|ضايل|المستحق))?[؟?!. ]*$/
  if (bareAmount.test(question.trim())) {
    if (!previous?.trim()) return inFinanceDesk && /^(?:طيب\s*)?(?:قديش|كم|بكم|كام)[؟?!. ]*$/.test(question.trim())
      ? 'clarify' : undefined
    if (bareAmount.test(previous.trim())) return undefined
    return campusFinanceFocus(previous, undefined, false)
  }
  const text = question.normalize('NFKC').replace(/[أإآٱ]/g, 'ا').replace(/[ً-ْـٰ]/g, '').trim()
    // Terminal qualifiers are not a second request. Preserve every
    // other separator, especially before a genuine second question.
    .replace(/[،,؛؟?]+\s*(?=(?:بالضبط|فقط|بس|بدون تفاصيل(?: ثاني[ةه]| اضافي[ةه])?)[؟?!. ]*$)/, ' ')
  if (/^(?:كم|قديش|كام) (?:مبلغ|قيم[ةه]) (?:ال)?فاتور[ةه](?:\s*[،,؛؟?]\s*|\s+)و\s*(?:كم|قديش|كام) (?:باقي|ضايل|المتبقي) من خط[ةه] (?:ال)?رسوم[؟?!. ]*$/.test(text))
    return 'invoice-and-plan'
  if (/^(?:في|هل في|هل هناك) رسوم (?:علي|عليا)(?:،)? حتى لو ما صدرت فاتور[ةه][؟?!. ]*$/.test(text))
    return 'plan'
  if (campusRequestParts(text).length > 1 || /،|؛|[؟?].+|و(?:شو|ايش|كم|قديش|متى|متي|كيف|ليش|هل)\s|وال(?:منح|تقسيط|اقساط|محاضر|امتحان|شهاد|قبول|فاتور|خطة)/.test(text))
    return undefined
  const bill = /فاتور|فواتير/.test(text)
  const plan = /خط[ةه] (?:ال)?رسوم|(?:باقي|متبقي|تبقى|ضايل|المتبقي).{0,20}الرسوم/.test(text)
  if ((bill && plan) || /منح|اعفا|استرداد/.test(text)) return undefined
  if (!bill && !plan && /^(?:كم|قديش|كام) (?:باقي|ضايل|المتبقي) (?:من )?(?:ال)?(?:اقساط|تقسيط)[؟?!. ]*$/.test(text))
    return 'installments'
  if (/تقسيط|اقساط/.test(text)) return undefined
  if ((bill && /موعد استحقاق|متى تستحق|متي تستحق|موعد السداد|متى ادفع|متي ادفع/.test(text)) ||
      (/اليوم/.test(text) && /استحق|مستحق|لازم ادفع|المطلوب (?:ادفع|دفع)/.test(text)))
    return 'due-date'
  if (plan) return 'plan'
  if (/^(?:(?:ما|شو|ايش) (?:حال[ةه]|وضع) فواتيري|(?:شو|ايش) فواتيري)[؟?!. ]*$/.test(text))
    return 'invoice-overview'
  if (bill && (/كم|قديش|مبلغ|قيم[ةه]|فقط|بدون تفاصيل|بس/.test(text) ||
      /^(?:(?:شو|ايش|ما|وين) (?:هو )?(?:رقم|حال[ةه]|وضع) فاتورتي|هل (?:صدرت|انصدرت) (?:ال)?فاتور[ةه])[؟?!. ]*$/.test(text)))
    return 'invoice'
  if (/^(?:هل )?دفعت (?:ال)?رسوم.*(?:لسا|لا|بعد|ام لا|ولا)/.test(text)) return 'payment-status'
  return undefined
}

// A procedural follow-up may inherit the office, never an action or case
// status. A real compound question retains its other official paths.
export type CampusDirectorInquiry = 'procedure' | 'case' | 'booking' | 'recommendation'

export function campusDirectorInquiry(question: string, previous?: string): CampusDirectorInquiry | undefined {
  const director = /(?:الدكتور محمد|دكتور محمد|مدير الأكاديمية|مكتب المدير)/
  const text = question.normalize('NFKC').replace(/[ً-ْـٰ]/g, '').trim()
  if (campusRequestParts(text).length > 1 || /،|؛|[؟?].+|و(?:شو|ايش|كم|قديش|متى|متي|كيف|ليش|هل)\s/.test(text)) return undefined
  if ((director.test(text) || (previous && director.test(previous))) &&
      /تنفيذ|تنف[ّ]?ذ/.test(text) && /توصي[ةه]|حجز|موعد|اعتماد|موافق[ةه]/.test(text) &&
      /يعني|معناه|يدل|لحاله|لوحده|يعتبر/.test(text)) return 'procedure'
  if (director.test(text) || (previous && director.test(previous))) {
    if (/توصي[ةه]|توصيتي/.test(text) && /شو صار|ايش صار|حال[ةه]|وضع|اعتمد|تنفذ|انرفض/.test(text))
      return 'recommendation'
    if (/موعدي|حجزي|موعد المقابل[ةه]/.test(text) && /امتى|امتي|متى|متي|وين|حال[ةه]|شو صار|موعدي/.test(text))
      return 'booking'
  }
  if ((director.test(text) || (previous && director.test(previous))) &&
      /قضيتي|قضاياي|القضي[ةه] السابق[ةه]|القضايا السابق[ةه]/.test(text)) return 'case'
  if (director.test(text) && /رفض|مرفوض|عالق/.test(text) &&
      /تقسيط|التماس/.test(text) && /حجز|مقابل[ةه]|راجع|طلب|التماس/.test(text)) return 'case'
}
