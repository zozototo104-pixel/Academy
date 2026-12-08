// قواعد شهادة الاعتماد المشتركة بين الخادم والواجهة (دوال نقية قابلة للاختبار).
//
// اسم صاحب الشهادة: المستشار والمدرب أشخاص، فالشهادة باسمهم الشخصي
// (repName). الشركة/المؤسسة وفئة الجودة جهات، فالشهادة باسم الجهة
// (orgName) كما قرر حارس بتاريخ 2026-12-08.
export function accreditationHolderName(agent: {
  accreditationType?: string | null
  orgName?: string | null
  repName?: string | null
}): string {
  const person = agent.accreditationType === 'CONSULTANT' || agent.accreditationType === 'TRAINER'
  const preferred = person ? agent.repName : agent.orgName
  const fallback = person ? agent.orgName : agent.repName
  return String(preferred || fallback || '').trim()
}

export type ApplicationFeeState = 'PAID' | 'WAIVED' | 'UNPAID'

// حالة رسوم تقديم الاعتماد للعرض: المسددة PAID، والمعفاة بالمنحة
// WAIVED (أو مبلغ صفر دفاعياً) تُعرض «معفاة» لا «غير مسددة» —
// الصفر لا يحتاج تسديداً. التسوية نفسها صحيحة في payment-waivers.
export function applicationFeeState(
  fee: { status?: string | null; amount?: number | null; amountCents?: number | null } | null | undefined,
): ApplicationFeeState | null {
  if (!fee) return null
  if (fee.status === 'PAID') return 'PAID'
  if (fee.status === 'WAIVED' || fee.amount === 0 || fee.amountCents === 0) return 'WAIVED'
  return 'UNPAID'
}

export function applicationFeeSettled(
  fee: { status?: string | null; amount?: number | null; amountCents?: number | null } | null | undefined,
): boolean {
  const state = applicationFeeState(fee)
  return state === 'PAID' || state === 'WAIVED'
}

// بوابة رفع ملف شهادة جاهز وختمه: شهادات إتمام البرامج وشهادات
// الاعتماد. الخريجون السابقون وامتحانات المعادلة الشاملة لها مساراتها.
export function canUploadCertificateFile(cert: {
  type?: string | null
  legacy?: boolean | null
  comprehensiveExamId?: string | null
}): boolean {
  return !cert.legacy && !cert.comprehensiveExamId &&
    (cert.type === 'PROGRAM_COMPLETION' || cert.type === 'ACCREDITATION')
}
