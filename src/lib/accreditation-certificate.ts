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

// تعريف واحد صارم لتسوية فاتورة رسوم فئة الاعتماد، يستخدمه كل
// مسار يصدر شهادة: تسوية الدفع، الإصدار اليدوي، واستئناف القبول.
// مسددة PAID، أو معفاة WAIVED بصفر فعلي في المبلغ والسنتات معاً —
// إعفاء متناقض (مبلغ موجب وسنتات صفر، أو العكس) ليس تسوية أبداً،
// فلا يصدر مسارٌ شهادةً يرفضها مسار آخر لنفس الفاتورة.
export function accreditationCategoryInvoiceSettled(
  payment: { status?: string | null; amount?: number | null; amountCents?: number | null } | null | undefined,
): boolean {
  if (!payment) return false
  if (payment.status === 'PAID') return true
  return payment.status === 'WAIVED' &&
    (payment.amountCents === 0 || (payment.amountCents == null && payment.amount === 0)) &&
    (payment.amount == null || payment.amount === 0)
}

// شهادة اعتماد ملغاة على الطلب (إلغاء فردي للشهادة أو سحب الاعتماد):
// وجودها يعني أن الاعتماد صدر ثم سُحب، فلا يُبعث بإصدار يدوي أو
// استئناف قبول — إعادة الاعتماد قرار مستقل أو طلب جديد. بلا أي
// شهادة أصلاً (إصدار أول) لا ينطبق هذا الحارس.
export function hasRevokedAccreditationCertificate(
  certificates: Array<{ type?: string | null; valid?: boolean | null; revokedAt?: string | Date | null }> | null | undefined,
): boolean {
  return (certificates || []).some(
    (c) => c.type === 'ACCREDITATION' && (c.valid === false || Boolean(c.revokedAt)),
  )
}

// اختيار فاتورة الاستئناف حتمي حتى مع فواتير حية مكررة قديمة:
// المسوّاة أولاً (بالتعريف الصارم) ثم الأقدم إنشاءً. بلا ترتيب كان
// findFirst يرجع أي فاتورة، فيتغير السلوك بين تشغيل وآخر.
export function selectResumeCategoryInvoice<T extends {
  status?: string | null; amount?: number | null; amountCents?: number | null
  createdAt?: string | Date | null; id?: string | null
}>(invoices: T[]): T | null {
  if (!invoices.length) return null
  const byAge = [...invoices].sort((a, b) => {
    const at = a.createdAt ? new Date(a.createdAt).getTime() : 0
    const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0
    if (at !== bt) return at - bt
    return String(a.id || '').localeCompare(String(b.id || ''))
  })
  return byAge.find((inv) => accreditationCategoryInvoiceSettled(inv)) || byAge[0]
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

// تسميات فئات الاعتماد كما تظهر على الشهادة نفسها (نفس نصوص
// settle-payment وaccreditation-issue).
export const ACCREDITATION_TYPE_LABELS: Record<string, string> = {
  COMPANY: 'اعتماد هيئة تدريبية (شركة/مؤسسة/مركز)',
  CONSULTANT: 'اعتماد مستشار دولي',
  TRAINER: 'اعتماد مدرب دولي معتمد',
  QUALITY: 'اعتماد الجودة',
}

export function accreditationTypeLabel(type?: string | null): string {
  return (type && ACCREDITATION_TYPE_LABELS[type]) || 'اعتماد دولي'
}

// بوابة «بوابتي»: صفحة الممثلين (وكالة/تمثيل) غير صفحة المعتمدين.
// الوكيل يرى العقد والعمولات والمستحقات؛ المستشار/المدرب/الشركة/
// الجودة يرون اعتمادهم وشهاداتهم وكارنيههم فقط.
export type PortalViewKind = 'AGENCY' | 'ACCREDITATION'

export function portalViewKind(kind?: string | null): PortalViewKind {
  return kind === 'ACCREDITATION' ? 'ACCREDITATION' : 'AGENCY'
}

// شهادة كما تصل بوابة صاحبها: قائمة سماح صريحة بلا أي مفاتيح
// تخزين (uploadedFileKey/stampedFileKey/consultantCardFileKey لا
// تصل العميل أبداً). الكارنيه يُعرض بمسار مالك مخصص يتحقق من
// الملكية خادمياً، فيكفي العميلَ علمُ وجوده وبياناته الوصفية.
// الشهادة الملغية لا تعلن كارنيهاً أصلاً: المسار يرفضه، فلا تعرض
// البوابة ما لا يستطيع صاحبه فتحه.
export function mapPortalCertificate(cert: Record<string, any>) {
  const hasConsultantCard = Boolean(cert.consultantCardFileKey) && cert.valid === true && !cert.revokedAt
  return {
    id: cert.id,
    serial: cert.serial,
    qrToken: cert.qrToken ?? null,
    type: cert.type,
    holderName: cert.holderName,
    holderNameEn: cert.holderNameEn ?? null,
    program: cert.program,
    programEn: cert.programEn ?? null,
    grade: cert.grade ?? null,
    gradeEn: cert.gradeEn ?? null,
    country: cert.country ?? null,
    issuedAt: cert.issuedAt,
    valid: cert.valid,
    revokedAt: cert.revokedAt ?? null,
    hasConsultantCard,
    consultantCardFileName: hasConsultantCard ? (cert.consultantCardFileName ?? null) : null,
    consultantCardMime: hasConsultantCard ? (cert.consultantCardMime ?? null) : null,
    consultantCardUploadedAt: hasConsultantCard ? (cert.consultantCardUploadedAt ?? null) : null,
  }
}

// رفع الشهادة الجاهزة: الرفع المباشر الموقّع إلى التخزين قد يُحجب
// من المتصفح (CORS/شبكة من نطاق المعاينة مثلاً) فيفشل بـ Failed to
// fetch رغم سلامة الخادم. الملفات حتى 4MB تستطيع السفر عبر طلب
// multipart العادي (حد Vercel ~4.5MB)، فتسقط إليه بدل الخطأ؛
// الأكبر يبقى خطأ واضحاً لأن لا مسار بديلاً له.
export const MULTIPART_UPLOAD_FALLBACK_MAX_BYTES = 4 * 1024 * 1024

export function shouldFallbackToMultipartUpload(fileSizeBytes: number): boolean {
  return Number.isFinite(fileSizeBytes) && fileSizeBytes > 0 &&
    fileSizeBytes <= MULTIPART_UPLOAD_FALLBACK_MAX_BYTES
}

// حالة شهادة في بوابة صاحبها: ملغية صراحة (valid=false أو revokedAt).
export function portalCertificateRevoked(cert: {
  valid?: boolean | null
  revokedAt?: string | Date | null
}): boolean {
  return cert.valid === false || Boolean(cert.revokedAt)
}

// اسم بطاقة الاعتماد في البوابة يتبع الشهادة نفسها: إن صحّحت
// الإدارة اسم صاحب الشهادة («تعديل الاسم») ظهر المصحَّح في البطاقة
// أيضاً، لا اسم الطلب قبل التعديل. بلا شهادة بعد: قاعدة الفئة.
export function portalCardHolderName(
  contract: {
    accreditationType?: string | null
    orgName?: string | null
    repName?: string | null
  },
  certificates: Array<{
    type?: string | null
    holderName?: string | null
    valid?: boolean | null
    revokedAt?: string | Date | null
  }>,
): string {
  const named = certificates.filter(
    (c) => c.type === 'ACCREDITATION' && String(c.holderName || '').trim(),
  )
  // الشهادات مرتبة الأحدث أولاً: شهادة ملغية أحدث لا تحجب اسم
  // شهادة سارية أقدم تحت شارة «اعتماد ساري». الملغية تُستخدم فقط
  // إن لم توجد سارية (بطاقة «اعتماد ملغي» تحمل اسم آخر شهادة).
  const cert = named.find((c) => !portalCertificateRevoked(c)) || named[0]
  if (cert) return String(cert.holderName).trim()
  return accreditationHolderName(contract)
}

// تثبت حالة الإلغاء عندما تكون كل شهادات الاعتماد الصادرة ملغاة.
export function portalAccreditationRevoked(
  certificates: Array<{
    type?: string | null
    valid?: boolean | null
    revokedAt?: string | Date | null
  }>,
): boolean {
  const accreditation = certificates.filter((c) => c.type === 'ACCREDITATION')
  return accreditation.length > 0 && accreditation.every(portalCertificateRevoked)
}

// 'Approved' describes the application, not a credential that has not
// been issued yet. Only a valid accreditation certificate earns ACTIVE.
export function portalAccreditationStatus(
  certificates: Array<{
    type?: string | null
    valid?: boolean | null
    revokedAt?: string | Date | null
  }>,
): 'ACTIVE' | 'REVOKED' | 'PENDING_ISSUE' {
  const current = certificates.filter((c) => c.type === 'ACCREDITATION')
  if (current.some((c) => c.valid === true && !portalCertificateRevoked(c))) return 'ACTIVE'
  return portalAccreditationRevoked(current) ? 'REVOKED' : 'PENDING_ISSUE'
}
