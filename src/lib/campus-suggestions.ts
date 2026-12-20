import type { CampusContext, CampusProgram } from './campus-context'

// Labels only. Every suggestion goes through the same free-text service.
export function campusSuggestions(desk:string, data:CampusContext, program:CampusProgram|undefined, defaults:string[]) {
  const exams = desk === 'faculty-exams' || desk === 'exams-appeals'
  if (data.role === 'DISABLED') return ['كيف أراجع إيقاف حسابي؟']
  if (data.role === 'UNVERIFIED') return ['كيف أؤكد بريدي؟','ما البرامج والمنح المتاحة؟']
  if (data.admin || data.role === 'SUPERVISOR') {
    const admin = !!data.admin
    if (exams) return admin ? ['كم التماس إعادة فتح معلّق؟','كم طلب مراجعة درجة؟'] : ['ما التماسات طلابي؟','ما امتحانات طلابي؟']
    switch(desk) {
      case 'admissions-officer': return [admin?'كم طلب التحاق قيد الدراسة؟':'ما حالة تسجيل طلابي؟']
      case 'finance-scholarships': return admin?['كم عدد الفواتير غير المسددة؟','ما الإيرادات والإعفاءات؟']:['ما حالة فواتير طلابي؟']
      case 'lecturer': return [admin?'ما محاضرات اليوم؟':'ما مواعيد محاضراتي؟']
      case 'research': return admin?['ما الشهادات المعلقة؟','ما تسليمات الرسائل؟']:['ما حالة رسائل طلابي؟']
      case 'support': case 'administration': return [admin?'كم طلب مراجعة مفتوح؟':'كيف أصعّد مشكلة للإدارة؟']
      default: return admin?['كم عدد المتصلين بالمقر الآن؟','ما طلبات القبول المعلقة؟']:['ما تقدم طلابي؟','ما التماسات طلابي؟']
    }
  }
  if (!program && data.programs.length>1) return ['ما برامجي؟']
  if (!program) {
    if (exams) return ['كيف تعمل امتحانات الوحدات؟','ما شروط الالتماس؟']
    if (desk==='finance-scholarships') return ['ما المنح المتاحة؟','ما طرق الدفع؟']
    if (desk==='research') return ['كيف أتحقق من شهادة؟']
    if (desk==='lecturer') return ['كيف تعمل المحاضرات؟']
    if (desk==='support') return ['كيف أتواصل مع الدعم؟']
    return ['ما البرامج المتاحة؟','كيف أقدم طلب التحاق؟']
  }
  if (desk==='support'||desk==='administration') return defaults
  if (desk==='finance-scholarships') return ['ما حالة فواتيري؟','ما المنح المتاحة؟','هل يمكنني التقسيط؟']
  if (program.applicantOnly) return program.state==='waiting'?['ما حالة دفعتي؟','كيف أنتقل للدراسة الذاتية؟']:
    program.state==='unpaid'?['ما حالة طلبي؟','كيف أسدد فاتورتي؟']:['ما حالة طلبي؟','كيف أتواصل مع الإدارة؟']
  if (program.state==='GRADUATED') return ['أين أجد شهادتي؟','كيف أحضر حفل التخرج؟']
  if (program.state==='EXPIRED') return ['كيف أجدد مدة الدراسة؟','أين وصلت في دراستي؟']
  if (program.study===false) return ['كيف أتابع رسالتي؟','ما حالة برنامجي؟']
  if (exams) return ['شو عليا امتحانات؟','كم محاولة بقيت لي؟','كيف أقدم التماسًا؟','كيف أرفع نتيجتي للاعتماد؟']
  if (desk==='reception') return ['شو عليّ قراءة؟','ما واجباتي وامتحاناتي؟']
  if (desk==='admissions-officer') return ['ما برنامجي ونمط دراستي؟','كيف أقدم طلب التحاق ببرنامج آخر؟']
  if (desk==='lecturer' && program.studyMode==='AI_SELF_STUDY') return ['هل عندي لقاء مباشر مع الدكتور؟','شو عليّ قراءة؟','عندي سؤال عن الدرس']
  return defaults
}
