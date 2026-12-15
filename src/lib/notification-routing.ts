export interface NotificationRouteInput {
  type?: string | null
  title?: string | null
  body?: string | null
  link?: string | null
}

export type AdminNotificationSection = 'reopen-appeals' | 'mercy' | 'extensions'

export type SupervisorNotificationSection = 'students' | 'lectures' | 'content' | 'review' | 'learning-plans'

export const ALLOWED_ADMIN_TABS = new Set<string>([
  'admissions',
  'service-requests',
  'rules',
  'students',
  'supervisors',
  'agents',
  'representatives',
  'books',
  'knowledge-ai-repair',
  'study-schedule',
  'quality',
  'learning-plans',
  'attempts',
  'grading-review',
  'thesis',
  'ai',
  'comprehensive-exams',
  'academic-research',
  'finance',
  'certs',
  'legacy-graduates',
  'system',
  'announcements',
  'lectures',
  'meetings',
  'ai-stage-profiles',
  'ai-monitoring',
  'settings',
  'admins',
  'audit',
  'messages',
  'admin-messages',
  'student-follow-up',
  'whatsapp-inbox',
])

export const ALLOWED_ADMIN_SECTIONS = new Set<AdminNotificationSection>([
  'reopen-appeals',
  'mercy',
  'extensions',
])

export const ALLOWED_DASHBOARD_TABS = new Set<string>([
  'programs',
  'supervision',
  'lectures',
  'guide',
  'payments',
  'deliverables',
  'notifications',
  'messages',
  'thesis',
  'transcript',
  'certs',
  'researcher',
])

export const ALLOWED_SUPERVISOR_SECTIONS = new Set<SupervisorNotificationSection>([
  'students',
  'lectures',
  'content',
  'review',
  'learning-plans',
])

export function normalizeNotificationText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
}

function combinedText(n: NotificationRouteInput): string {
  return normalizeNotificationText(`${n.type || ''} ${n.title || ''} ${n.body || ''} ${n.link || ''}`)
}

function isProgramExtensionNotice(text: string): boolean {
  if (text.includes('بحث التخرج') || text.includes('تمديد البحث') || text.includes('الرساله')) return false
  return (
    text.includes('التماس تجديد')
    || text.includes('طلب تجديد')
    || text.includes('طلبات التمديد')
    || text.includes('طلب تمديد')
  )
}

export function resolveAdminTabForNotification(
  n: NotificationRouteInput,
  params?: URLSearchParams,
): string | null {
  const explicitTab = params?.get('tab') || params?.get('adminTab')
  if (explicitTab && ALLOWED_ADMIN_TABS.has(explicitTab)) return explicitTab
  const explicitSection = params?.get('section')
  if (explicitSection && ALLOWED_ADMIN_TABS.has(explicitSection)) return explicitSection

  const type = String(n.type || '').toUpperCase()
  // A legacy generic link carries no explicit destination. An authoritative
  // thesis kind must beat incidental lecture/payment text in the title.
  if (type === 'THESIS' || type === 'THESIS_ELIGIBLE') return 'thesis'
  const text = combinedText(n)

  // 1) Direct admin-student messages
  if (
    type === 'ADMIN_MESSAGE'
    || text.includes('admin-messages:')
    || text.includes('مراسله الاداره')
    || text.includes('برسائل الاداره')
  ) {
    return 'admin-messages'
  }

  // 2) Academic Research & Peer Review (must precede thesis / agents / certs)
  if (
    type === 'ACADEMIC_RESEARCH'
    || text.includes('باحث اكاديمي')
    || text.includes('البحوث الاكاديميه')
    || text.includes('تحكيم بحث')
    || text.includes('نشر بحث علمي')
    || text.includes('نتيجه تحكيم')
    || text.includes('تعيين المحكمين')
    || text.includes('تاخر محكم')
    || text.includes('نسخه معدله من بحث علمي')
    || text.includes('كارنيه الباحث')
  ) {
    return 'academic-research'
  }

  // 3) Grading review, reopen appeals, mercy requests, exam appeals, semester failure
  if (
    type === 'REOPEN_APPEAL'
    || type === 'MERCY'
    || type === 'EXCEPTIONAL_REVIEW'
    || type === 'SEMESTER_FAILED'
    || type === 'GRADING_REVIEW'
    || text.includes('التماس اعاده فتح')
    || text.includes('اعاده فتح الامتحان')
    || text.includes('اعاده فتح امتحان')
    || text.includes('طلب استرحام')
    || text.includes('استرحام جديد')
    || text.includes('نشاط علاجي')
    || text.includes('مراجعه استثنائيه')
    || text.includes('التماس مراجعه')
    || text.includes('اعتراض جديد')
    || text.includes('اعتراض علي نتيجه')
    || text.includes('تاكيد التصحيح')
    || text.includes('مراجعه التصحيح')
    || text.includes('بانتظار تاكيد التصحيح')
    || text.includes('توثيق رسوب')
    || text.includes('توصيه مشرف علي استرحام')
    || text.includes('توصيه مشرف علي التماس')
    || text.includes('تاخر التصحيح')
  ) {
    return 'grading-review'
  }

  // 4) Program/semester extension & renewal requests
  if (isProgramExtensionNotice(text)) return 'students'

  // 5) Graduation requests & semester finalization recommendations
  if (
    text.includes('طلب تخرج')
    || text.includes('معامله تخرج')
    || text.includes('graduation request')
    || text.includes('توصيه فصل')
    || text.includes('اعتماد نتيجه فصل')
  ) {
    return 'certs'
  }

  // 6) Quality center
  if (text.includes('جوده') || text.includes('quality') || text.includes('مراجعه الجوده')) {
    return 'quality'
  }

  // 7) Flexible learning plans, cohorts, waiting list, cohort refunds
  if (
    type.startsWith('LEARNING_')
    || text.includes('خطه تدريسيه')
    || text.includes('خطه برنامج')
    || text.includes('تعديل خطه')
    || text.includes('توصيه علي خطه')
    || text.includes('الخطط والدفعات')
    || text.includes('اطلاق دفعه')
    || text.includes('الدفعه الدراسيه')
    || text.includes('التعليم المرن')
    || text.includes('طلب استرداد')
    || text.includes('استرداد مالي')
    || text.includes('قائمه انتظار')
    || text.includes('جاهزيه التدريس')
  ) {
    return 'learning-plans'
  }

  // 8) Comprehensive exams & equivalency
  if (text.includes('امتحان شامل') || text.includes('الامتحان الشامل') || text.includes('معادله')) {
    return 'comprehensive-exams'
  }

  // 9) Lectures / Zoom sessions
  if (type.startsWith('LECTURE') || text.includes('محاضره') || text.includes('تذكير محاضره')) {
    return 'lectures'
  }

  // 10) WhatsApp inbox
  if (text.includes('whatsapp') || text.includes('واتساب') || text.includes('محادث')) {
    return 'whatsapp-inbox'
  }

  // 11) Contact messages
  if (text.includes('رسائل التواصل') || text.includes('طلب تواصل') || text.includes('contact message')) {
    return 'messages'
  }

  // 12) Finance / payments / installments / proofs / waivers
  if (
    type === 'PAYMENT'
    || text.includes('دفع')
    || text.includes('مالي')
    || text.includes('فاتور')
    || text.includes('تقسيط')
    || text.includes('كود اعفاء')
    || text.includes('اثبات دفع')
    || text.includes('حواله')
    || text.includes('منحه')
  ) {
    return 'finance'
  }

  // 13) Supervisors (book submissions & unit proposals)
  if (
    text.includes('كتاب جديد بانتظار استلام')
    || text.includes('اقتراح مشرف علي الوحدات')
    || text.includes('مقترح مشرف')
  ) {
    return 'supervisors'
  }

  // 14) Books & question bank edits
  if (
    text.includes('تعديل مشرف علي الاسئله')
    || text.includes('بنك الاسئله')
    || text.includes('استخراج المعرفه')
  ) {
    return 'books'
  }

  // 15) Certificates
  if (type === 'CERTIFICATE' || text.includes('شهاد')) return 'certs'

  // 16) Graduation thesis & defense
  if (
    type === 'DEFENSE'
    || text.includes('بحث التخرج')
    || text.includes('مناقش')
    || text.includes('مسوده البحث')
    || text.includes('عنوان البحث')
    || text.includes('رساله البحث')
    || text.includes('بحث')
  ) {
    return 'thesis'
  }

  // 17) Assignments & exam attempts
  if (
    type === 'ASSIGNMENT'
    || text.includes('واجب')
    || text.includes('assignment')
    || text.includes('اختبار')
    || text.includes('امتحان')
    || text.includes('محاوله')
  ) {
    return 'attempts'
  }

  // 18) Service requests
  if (text.includes('طلب خدمه') || text.includes('خدمات استشاريه')) {
    return 'service-requests'
  }

  // 19) Agents / institutional accreditation
  if (type === 'AGENT' || text.includes('وكال') || text.includes('وكيل') || text.includes('اعتماد')) {
    return 'agents'
  }

  // 20) Admissions
  if (type === 'ADMISSION' || text.includes('قبول') || text.includes('التحاق') || text.includes('طلب تقديم')) {
    return 'admissions'
  }

  return null
}

export function resolveAdminSectionForNotification(
  n: NotificationRouteInput,
  params?: URLSearchParams,
): AdminNotificationSection | null {
  const explicit = params?.get('section')
  if (explicit && ALLOWED_ADMIN_SECTIONS.has(explicit as AdminNotificationSection)) {
    return explicit as AdminNotificationSection
  }

  const type = String(n.type || '').toUpperCase()
  if (type === 'THESIS' || type === 'THESIS_ELIGIBLE') return null
  const text = combinedText(n)

  if (
    type === 'REOPEN_APPEAL'
    || text.includes('التماس اعاده فتح')
    || text.includes('اعاده فتح الامتحان')
    || text.includes('اعاده فتح امتحان')
    || text.includes('توصيه مشرف علي التماس')
  ) {
    return 'reopen-appeals'
  }

  if (type === 'MERCY' || text.includes('استرحام') || text.includes('نشاط علاجي')) {
    return 'mercy'
  }

  if (isProgramExtensionNotice(text)) {
    return 'extensions'
  }

  return null
}

export function resolveDashboardTabForNotification(
  n: NotificationRouteInput,
  params?: URLSearchParams,
): string | null {
  const explicit = params?.get('tab')
  if (explicit && ALLOWED_DASHBOARD_TABS.has(explicit)) return explicit

  const type = String(n.type || '').toUpperCase()
  if (type === 'THESIS' || type === 'THESIS_ELIGIBLE') return 'thesis'
  const text = combinedText(n)

  if (
    type === 'ADMIN_MESSAGE'
    || text.includes('admin-messages:')
    || text.includes('رسائل الاداره')
    || text.includes('مراسله الاداره')
  ) {
    return 'messages'
  }

  if (
    type === 'ACADEMIC_RESEARCH'
    || text.includes('باحث اكاديمي')
    || text.includes('كارنيه الباحث')
    || text.includes('نشر/تحكيم البحث')
    || text.includes('صفحه الباحث الاكاديمي')
    || text.includes('اعتمادك السنوي كباحث')
    || text.includes('التحكيم العلمي لبحثك')
  ) {
    if (text.includes('يرجي اتمام السداد') || text.includes('يرجي سداد فاتوره')) {
      return 'payments'
    }
    return 'researcher'
  }

  if (
    type === 'PAYMENT'
    || text.includes('فاتور')
    || text.includes('دفع')
    || text.includes('تقسيط')
    || text.includes('اعفاء')
    || text.includes('منحه')
    || text.includes('استرداد')
  ) {
    return 'payments'
  }

  if (type === 'CERTIFICATE' || text.includes('شهاد')) {
    return 'certs'
  }

  if (
    type === 'DEFENSE'
    || text.includes('بحث التخرج')
    || text.includes('مناقش')
    || text.includes('مسوده البحث')
    || text.includes('عنوان بحثك')
  ) {
    return 'thesis'
  }

  if (type.startsWith('LECTURE') || text.includes('محاضره') || text.includes('لقاء')) {
    return 'lectures'
  }

  if (
    type === 'REOPEN_APPEAL'
    || type === 'MERCY'
    || text.includes('اعاده فتح')
    || text.includes('استرحام')
  ) {
    return 'programs'
  }

  if (type === 'SUPERVISION' || text.includes('المشرف') || text.includes('اشرافك')) {
    return 'supervision'
  }

  if (text.includes('مخرج') || text.includes('خدمه')) {
    return 'deliverables'
  }

  if (
    type === 'ASSIGNMENT'
    || type === 'ADMISSION'
    || text.includes('واجب')
    || text.includes('امتحان')
    || text.includes('تمديد')
    || text.includes('تجديد')
    || text.includes('فصل')
  ) {
    return 'programs'
  }

  return null
}

export function resolveSupervisorSectionForNotification(
  n: NotificationRouteInput,
  params?: URLSearchParams,
): SupervisorNotificationSection | null {
  const explicit = params?.get('section')
  if (explicit && ALLOWED_SUPERVISOR_SECTIONS.has(explicit as SupervisorNotificationSection)) {
    return explicit as SupervisorNotificationSection
  }

  const type = String(n.type || '').toUpperCase()
  const text = combinedText(n)

  if (
    type === 'REOPEN_APPEAL'
    || type === 'MERCY'
    || type === 'EXCEPTIONAL_REVIEW'
    || text.includes('التماس')
    || text.includes('استرحام')
    || text.includes('اعتراض')
    || text.includes('تاكيد التصحيح')
    || text.includes('مراجعه التصحيح')
    || text.includes('محاوله بانتظار')
  ) {
    return 'review'
  }

  if (type.startsWith('LECTURE') || text.includes('محاضره')) {
    return 'lectures'
  }

  if (type.startsWith('LEARNING_') || text.includes('خطه تدريسيه') || text.includes('دفعه')) {
    return 'learning-plans'
  }

  if (text.includes('الكتاب') || text.includes('وحده') || text.includes('مقترح') || text.includes('اقتراح')) {
    return 'content'
  }

  if (text.includes('طالب') || text.includes('بحث') || text.includes('مناقش')) {
    return 'students'
  }

  return null
}
