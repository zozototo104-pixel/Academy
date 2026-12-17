import type { CampusIntent } from './campus-intents'
import type { Question } from './campus-talk'

// All office-specific interpretation runs after authentication. It can suggest
// a topic only. Program selection, cards and actions stay with the server.
export const responsibilities: Record<Question['desk'], string> = {
  reception: 'حدّد هدف الزيارة والمرحلة الحالية. وضّح الفرق بين الزائر والطالب، واذكر المكتب والطابق والخطوة التالية. لا تفترض تسجيلًا سابقًا.',
  'admissions-officer': 'اشرح اختيار البرنامج وشروط القبول والوثائق ونمط الدراسة وإكمال الطلب وتتبع النواقص. ميّز بين الطلب المستلم والتسجيل المعتمد.',
  'finance-scholarships': 'ميّز بين رسوم التقديم والدراسة والرصيد والفاتورة. اشرح التحقق من الإعفاء وانتظار المقعد والإثبات والتقسيط والاسترداد دون وعد مالي.',
  'academic-supervisor': 'فرّق بين إكمال الوحدة واجتياز اختبارها وتسليم الواجب واعتماد النتيجة. اشرح كيفية معالجة مانع الانتقال المحدد دون استنتاجه من السؤال.',
  advisor: 'اشرح مهام المشرف الذكي والبشري وتحديد المستلم وطلب اللقاء ومتابعة الملاحظات وتقييمات المشرف. لا تحجز موعدًا أو توحِ بأن رسالة أرسلت.',
  lecturer: 'اربط الدرس بالوحدة والكتاب المقرر. اشرح المفهوم على مراحل بمثال وسؤال للفهم، وحدّد كيفية متابعة المحاضرات والدفعة دون اختلاق تسجيل أو رابط.',
  'exams-appeals': 'فرّق بين امتحان الوحدة والفصل وتقييم المشرف. وضّح الفرق بين الاعتراض على الدرجة والتماس إعادة الفتح وتجديد المدة. لا تفترض عدد المحاولات.',
  research: 'اشرح موضوع البحث والمراجع وخطوات المراجعة والتعديل والمناقشة واعتماد الباحث والشهادات والتحقق منها. افصل متطلبات التخرج عن خدمات الباحث.',
  support: 'حدّد إن كان الخلل في الدخول أو التفعيل أو المتصفح أو رفع الملف. ابدأ بخطوة آمنة لا تضيع البيانات ثم بيّن ما يرفق مع البلاغ بعد إخفاء الأسرار.',
  administration: 'ميّز بين طلب متابعة وشكوى وقرار يحتاج اعتمادًا. اقترح نصًا موجزًا يتضمن الجهة وما حدث والمطلوب. لا تؤكد قرارًا أو مهلة أو استلامًا دون سجل.',
}

export function officeIntent(desk: Question['desk'], q: string, detected?: CampusIntent): CampusIntent | undefined {
  if (/كود.*اعفا|منح|اعفا/.test(q)) return detected
  if (/حجز المقعد|حجز مقعد|رسوم الحجز/.test(q) && !/ادفع|سداد/.test(q)) return 'scholarship'
  if (/تسجيل دخول|تسجيل الدخول|كود (?:التاكيد|تاكيد|التفعيل)|تفعيل بريدي|حساب جديد|تاكيد الايميل/.test(q)) return 'login'
  if (/ارفع.*(?:درج|علام|نتيج|اجاب)|رفع.*(?:للاعتماد|الدرج|العلام|النتيج)|اعتماد.*(?:درج|نتيج|علام)|اختبر|امتحن/.test(q) && !/بحث|منح/.test(q)) return 'appeal'
  if (/امتحان|اختبار/.test(q) && !/محاول|سداد|دفع|تجديد|اعتراض/.test(q)) return 'appeal'
  if (/اعتراض|اعترض|تظلم|التماس|اعادة فتح|اعاده فتح/.test(q) && !/تقسيط|مالي/.test(q)) return 'appeal'
  if (/تصعيد|شكوي|اشتكي|شكاي[هة]|اصعد|ما حدا رد|ما في رد/.test(q)) return 'escalate'
  if (/تفعيل (?:الحساب|حسابي|البريد)|رابط (?:التفعيل|التاكيد)|تغيير.*(?:بريد|كلم)|نسيت.*(?:بريد|سر)/.test(q)) return 'login'
  if (/معادل/.test(q)) return 'register'
  if (/عطل|خطا|مش شغال|لا يعمل|لا تعمل|تعذر رفع|مش راضي يرفع|علق معي/.test(q)) return 'bug'
  if (/دفع|سداد|فاتور/.test(q) && !/دفعتي|دفعه|الدفعة|استرداد|قسط/.test(q) && detected === 'pay') return 'pay'
  if (/تسجيل المحاضر|بث مباشر|محاضرتي|جدول المحاضر|رابط اللقاء/.test(q)) return 'lecture'
  if (/لقاء.*مشرف|موعد.*مشرف|مراسل.*مشرف|اسال مشرف/.test(q)) return 'contact'
  if (/تخرج|توثيق الشهاد|صح[ةه] الشهاد|كشف (?:ال)?(?:علامات|درجات)/.test(q) && !/بحث|مناقش|طلب قبول|ارفاق/.test(q)) return 'certificates'
  if (/مراجع|اقتراح موضوع|خطة البحث|تسليم البحث|بحثي|تعديل الرسال|المناقش[ةه]/.test(q)) return 'research'
  if (/واجب|تكليف|مهمات|انجازي|نسب[ةه] الانجاز|انهيت|خلصت الوحد|كتبي|الكتب المقرر/.test(q) && !/امتحان|اختبار|تقديم طلب/.test(q)) return 'progress'
  if (/علامتي|درجتي|نتيجتي|رسبت|معدلي|نجحت/.test(q) && !/فصل.*ثاني|تاني|محاول/.test(q)) return 'appeal'
  if (/شروط القبول|متطلبات القبول|سنوات الخبر|الحد الادني|شو ادرس|تخصص بناسب|مؤهل للتسجيل/.test(q)) return 'register'
  if (detected && !['status', 'register'].includes(detected)) return detected
  switch (desk) {
    case 'admissions-officer':
      if (/شو لازم|شو بحتاج|مطلوب مني|عمر|مؤهل|اوراق.*(?:تقديم|تسجيل)/.test(q) && !/طلبي|ناقص/.test(q)) return 'register'
      break
    case 'finance-scholarships':
      if (/الكود|خصم|المقاعد|انتظار|الكوبون/.test(q)) return 'scholarship'
      if (/باقي|متبقي|الرصيد|وصل|حوال|كم لازم|مصاري|بحول/.test(q)) return 'pay'
      break
    case 'academic-supervisor':
      if (/وين صرت|قديش خلصت|وين ابدا|شو ضايل|شو ناقص/.test(q)) return 'progress'
      break
    case 'advisor':
      if (/كيف اتواصل|موعد|اراسل|مقابل|ابعث|احجز|مين بتابع|استشار/.test(q)) return 'contact'
      break
    case 'lecturer':
      if (/موعد|الجدول|حضوري|الجلسه|الجلسة|فاتني|بث/.test(q)) return 'lecture'
      break
    case 'exams-appeals':
      if (/انتهي الموعد|فاتني|الوقت خلص|خلص الوقت|اعاده|ارفعها|اعتمده/.test(q)) return 'appeal'
      if (/رصيد|كم باقي|فرص|اعيد/.test(q)) return 'attempts'
      if (/موعد|نتيج|علام|درج|ليش مقفل/.test(q)) return 'appeal'
      break
    case 'research':
      if (/الاصدار|الوثيق|تنزيل|تحميل/.test(q)) return 'certificates'
      if (/رساله|رسال[ةه]|الباحث|موضوع|مصادر|توثيق|خطة/.test(q)) return 'research'
      break
    case 'support':
      if (/متصفح|الشاش|تحميل|موبايل|الجوال|صفحه|صفحة|زر|تعليق/.test(q)) return 'bug'
      break
    case 'administration':
      if (/قرار|المدير|مسؤول|بشري|الرد|ردوا|تاخر|متابع/.test(q)) return 'escalate'
      break
    case 'reception':
      if (/اتواصل|رقمكم|واتس|العنوان|موقعكم|ايميل/.test(q)) return 'escalate'
      break
  }
  return detected
}
