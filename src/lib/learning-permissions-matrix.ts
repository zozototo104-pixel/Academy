/**
 * Read-only three-role permissions reference for flexible learning and cohorts.
 * Every entry reflects the enforced server-side guards across the policy modules;
 * this module never grants, broadens, or alters runtime authorization.
 */
export interface LearningPermissionRow {
  id: string
  domain: string
  capability: string
  admin: string
  supervisor: string
  lecturer: string
  source: string
}

export const LEARNING_PERMISSIONS_MATRIX: readonly LearningPermissionRow[] = [
  {
    id: 'plan-settings',
    domain: 'الخطة التدريسية والسياسة',
    capability: 'إنشاء الخطة وتعديل إعدادات النمط والمحتوى وبدء الدراسة',
    admin: 'إنشاء وتعديل في حالة المسودة (DRAFT)',
    supervisor: 'اطلاع على خطته المكلّف بها فقط (لا تعديل مباشر للإعدادات)',
    lecturer: 'غير مخوّل',
    source: 'src/lib/learning-plan-policy.ts',
  },
  {
    id: 'plan-outline-and-decision',
    domain: 'الخطة التدريسية والسياسة',
    capability: 'إعداد نص الخطة وخطة التقييم ورفعها، والاعتماد أو الرفض أو الإعادة',
    admin: 'تعديل المسودة، والاعتماد أو الإعادة للتعديل أو الرفض مع السبب، أو إعادة فتح خطة معتمدة',
    supervisor: 'تعديل المسودة ورفع الإصدار للاعتماد (لا يعتمد خطته)',
    lecturer: 'غير مخوّل',
    source: 'src/lib/learning-plan-policy.ts',
  },
  {
    id: 'plan-policy-amendment',
    domain: 'الخطة التدريسية والسياسة',
    capability: 'اقتراح تعديل نمط التدريس أو سياسة المواد بعد إنشاء الخطة',
    admin: 'اعتماد (بشرط عدم وجود استخدام قائم) أو إعادة للتعديل أو رفض مع السبب',
    supervisor: 'اقتراح تعديل مرتبط بإصدار الخطة مع سبب؛ الاقتراح لا يغيّر المعتمد مباشرة',
    lecturer: 'غير مخوّل',
    source: 'src/lib/learning-plan-policy-amendment.ts',
  },
  {
    id: 'publication-and-deferred',
    domain: 'النشر والتسجيل المبكر والمؤجل',
    capability: 'نشر البرنامج للتسجيل المبكر وتفعيل أو تعطيل التسجيل المؤجل',
    admin: 'مخوّل وفق شروط الخطة المعتمدة ودون المساس بالتسجيلات القائمة',
    supervisor: 'اطلاع فقط على حالة النشر والتسجيل المؤجل',
    lecturer: 'غير مخوّل',
    source: 'src/app/api/learning-publication/route.ts',
  },
  {
    id: 'cohort-management-and-launch',
    domain: 'الدفعات وإطلاق الدراسة',
    capability: 'إنشاء الدفعة، ضم أو سحب الأعضاء والمنتظرين، اعتماد الموعد وإطلاق الدراسة',
    admin: 'إنشاء الدفعة وإدارة المقاعد واعتماد الموعد وإعادة الفتح والإلغاء وإطلاق الدراسة',
    supervisor: 'التوصية بموعد الإطلاق فقط أثناء مرحلة التجميع (COLLECTING)',
    lecturer: 'غير مخوّل',
    source: 'src/lib/learning-cohort-policy.ts',
  },
  {
    id: 'teaching-readiness',
    domain: 'جاهزية اللقاء الأول',
    capability: 'مراجعة المحاضر والموعد ورابط الاجتماع ورمز الدخول واعتماد الجاهزية',
    admin: 'اعتماد جاهزية اللقاء الأول (يُبطل تلقائيًا عند تغيير المحاضر أو الوقت أو الرابط)',
    supervisor: 'مراجعة البيانات والتوصية بالجاهزية؛ لا تعد الجاهزية اعتمادًا للمنهج',
    lecturer: 'غير مخوّل (يظهر بصفته المحاضر المكلّف باللقاء فقط)',
    source: 'src/lib/learning-teaching-readiness.ts',
  },
  {
    id: 'staff-assignments',
    domain: 'المشرفون والمحاضرون',
    capability: 'تعيين أو سحب مشرف الدفعة وتكليف المحاضرين للدفعة وإلغاء التكليف',
    admin: 'تعيين وسحب مشرف الدفعة، واعتماد أو رفض مقترح المحاضر، وتكليف المحاضرين وسحب التكليف',
    supervisor: 'اقتراح محاضر للدفعة ضمن خطته فقط (لا يغيّر التكليف مباشرة)',
    lecturer: 'اطلاع على تكليفاته النشطة فقط؛ سحب التكليف ينهي الوصول فورًا',
    source: 'src/lib/learning-cohort-supervision.ts',
  },
  {
    id: 'lectures-and-attendance',
    domain: 'المحاضرات والحضور',
    capability: 'جدولة اللقاءات، متابعة الدفعة، وتأكيد الحضور والغياب',
    admin: 'إدارة كاملة للقاءات والروابط والتسجيلات وتأكيد الحضور',
    supervisor: 'يدير سلاسل محاضراته ويؤكّد حضور لقائها عند غياب محاضر خاص للقاء؛ ومشرف الدفعة يطّلع على جدول دفعته للقراءة فقط',
    lecturer: 'يؤكّد حضور اللقاء المعيّن له شخصيًا فقط (`session.lecturerId`)؛ لا يؤكّد محاضر في الدفعة حضور لقاء محاضر آخر بمجرد تكليف الدفعة، ومحاولة الدخول ليست حضورًا مؤكّدًا',
    source: 'src/lib/lectures/manage.ts',
  },
  {
    id: 'material-intake-and-release',
    domain: 'تسليم المواد والإتاحة التدريجية',
    capability: 'تعريف المطلوب، تسليم المادة للمراجعة، تأكيد الاستلام، والإتاحة أو السحب',
    admin: 'إنشاء المتطلبات، تأكيد الاستلام، الإتاحة أو السحب للدفعة/البرنامج، واعتماد الكتب',
    supervisor: 'تسجيل الاستلام وإعادة جدولة موعد الاستلام ضمن خطته؛ لا نشر أو سحب أو اعتماد كتب',
    lecturer: 'تسليم المادة المكلّف بها للمراجعة فقط (EXPECTED → RECEIVED) بلا نشر تلقائي وبلا اعتماد كتب',
    source: 'src/lib/learning-material-policy.ts',
  },
  {
    id: 'finance-and-waiting-requests',
    domain: 'الأهلية المالية وطلبات الانتظار',
    capability: 'الاعتماد المالي، مراجعة إيصالات السداد، ومعالجة طلبات الانتظار (تأجيل/نقل/إلغاء)',
    admin: 'الاعتماد المالي والاطلاع على قيد السداد ومراجعة طلبات الانتظار',
    supervisor: 'اطلاع محدود على الأهلية وحالة الرسوم والمنحة وطلب التقسيط ضمن تكليفه، بلا مستندات دفع وبلا اعتماد مالي',
    lecturer: 'غير مخوّل',
    source: 'src/app/api/learning-cohorts/finance/route.ts',
  },
  {
    id: 'assignments-and-results',
    domain: 'الواجبات والتقييم والنتائج',
    capability: 'تصحيح الواجبات، التوصية بنتيجة الفصل، والاعتماد النهائي للدرجات والشهادات',
    admin: 'تصحيح الواجبات والاعتماد النهائي للنتائج والتخرج والشهادات (بحماية نسخة التسليم)',
    supervisor: 'تصحيح واجبات طلابه المعيّن عليهم فرديًا، والتوصية بنتيجة الفصل المرتبطة بنسخة الدرجات؛ لا اعتماد نهائي',
    lecturer: 'لا يعتمد النتائج أو الشهادات؛ لا يصحح الواجبات تلقائيًا بمجرد تكليف الدفعة ما لم يكن مشرفًا فرديًا للطالب',
    source: 'src/lib/supervisor-assignment-grading.ts',
  },
  {
    id: 'shared-oversight-and-audit',
    domain: 'ملف المتابعة المشترك والسجل الرقابي',
    capability: 'قراءة مؤشرات الدفعات والمواد والقرارات وسجل التدقيق',
    admin: 'جميع البرامج والدفعات وسجل التدقيق الكامل',
    supervisor: 'مشرف الخطة يقرأ برنامجه ودفعاته؛ ومشرف الدفعة يقرأ دفعته المحددة فقط',
    lecturer: 'غير مخوّل بملف المتابعة العام للبرنامج',
    source: 'src/lib/learning-overview-policy.ts',
  },
] as const
