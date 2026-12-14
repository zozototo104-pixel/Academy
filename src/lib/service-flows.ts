import { buildAcademicProgramProfile } from '@/lib/program-tracks'

export type ServiceFlowKind =
  | 'DEGREE_STUDY'
  | 'COURSE_DIPLOMA'
  | 'CERTIFICATE_EQUIVALENCY'
  | 'EXPERIENCE_EQUIVALENCY'
  | 'ACCREDITATION_MEMBERSHIP'
  | 'READY_PACKAGE'
  | 'CUSTOM_PACKAGE'
  | 'CONSULTING'
  | 'ACADEMIC_RESEARCHER'

export interface ServiceFlowMetric {
  label: string
  value: string
}

export interface ServiceFlowOption {
  title: string
  price?: string
  description?: string
}

export interface ServiceFlow {
  slug: string
  kind: ServiceFlowKind
  officialPath: string
  kicker: string
  title: string
  summary: string
  cardAction: string
  primaryAction: string
  secondaryAction?: string
  metrics: ServiceFlowMetric[]
  highlights: string[]
  steps: string[]
  requiredDocuments: string[]
  outputs: string[]
  options?: ServiceFlowOption[]
  notes?: string[]
  isStudyProgram: boolean
}

export const SERVICE_FLOWS: Record<string, ServiceFlow> = {
  'training-certificates-equivalency': {
    slug: 'training-certificates-equivalency',
    kind: 'CERTIFICATE_EQUIVALENCY',
    officialPath: '/ar/services/training-certificates-equivalency',
    kicker: 'اعتماد دولي وتوثيق مهني',
    title: 'الشهادات التدريبية ونظام معادلة الخبرات المهنية',
    summary: 'إصدار شهادات تدريبية مهنية ومعادلة خبرات ومهارات عملية للأفراد، مع رقم تحقق إلكتروني فريد ودعم مهني بعد الإصدار.',
    cardAction: 'طلب معادلة الشهادات',
    primaryAction: 'طلب معادلة الشهادات التدريبية',
    secondaryAction: 'استشارة حول الشهادات',
    metrics: [
      { label: 'درجات متوفرة', value: '4 درجات' },
      { label: 'المسار', value: 'شهادة/معادلة' },
      { label: 'التحقق', value: 'رقم تحقق' },
    ],
    highlights: [
      'درجة خبير ومستشار تدريبي دولي',
      'الرخصة الدولية للتدريب ITL للمدربين',
      'شهادات حضور واجتياز دورات معتمدة',
      'العضوية المهنية الذهبية للأفراد والشركات',
      'إمكانية تصديق الشهادة حسب الطلب',
    ],
    steps: [
      'إنشاء حساب وفتح ملف مهني خاص',
      'إرفاق الشهادات التدريبية المحلية أو الأونلاين',
      'إرفاق السيرة الذاتية ووثائق الخبرة الداعمة',
      'دراسة الملف من الإدارة ولجنة الاعتماد',
      'إصدار الوثيقة برقم تحقق إلكتروني قابل للفحص',
    ],
    requiredDocuments: [
      'شهادة تدريبية محلية أو أونلاين لمعادلتها',
      'سيرة ذاتية تدعم التخصص المطلوب',
      'وثائق خبرة أو عمل في نفس مجال التخصص لمدة لا تقل عن عام',
      'هوية أو جواز سفر وصورة شخصية عند الحاجة',
    ],
    outputs: [
      'شهادة تدريب دولية معتمدة',
      'بطاقة عضوية أو اعتماد عند انطباقها',
      'رقم تحقق إلكتروني فريد',
      'إمكانية طلب تصديقات رسمية إضافية',
    ],
    isStudyProgram: false,
  },
  'accreditation-membership-license': {
    slug: 'accreditation-membership-license',
    kind: 'ACCREDITATION_MEMBERSHIP',
    officialPath: '/ar/services/accreditation-membership-license',
    kicker: 'الاعتماد الدولي والتميز المؤسسي',
    title: 'نظام الاعتماد الدولي والعضوية الأمريكية',
    summary: 'اعتماد مهني للمدربين والمستشارين والمراكز والمؤسسات، مع رخص تدريب دولية ووثائق عضوية مسجلة وقابلة للتحقق.',
    cardAction: 'تقديم طلب الاعتماد',
    primaryAction: 'طلب الاعتماد والعضوية',
    secondaryAction: 'استشارة الاعتماد',
    metrics: [
      { label: 'درجات الاعتماد', value: '4 درجات' },
      { label: 'الاشتراك', value: 'سنوي/دائم' },
      { label: 'الإصدار', value: '4 أيام عمل' },
    ],
    highlights: [
      'مدرب دولي أو مدرب مدربين معتمد',
      'الرخصة الدولية للتدريب ITL المهنية',
      'خبير دولي أو مستشار تدريبي دولي',
      'مدقق دولي أو مدير تدريب دولي',
      'اعتماد دوراتك التدريبية بشهادات موثقة من الأكاديمية',
      'خصم خاص على الخدمات والحقائب والدبلومات',
    ],
    steps: [
      'تسجيل الحساب واختيار طلب الاعتماد والعضوية',
      'تعبئة استمارة المدرب أو المؤسسة بدقة',
      'إرفاق الشهادات المهنية والهوية والصورة والسيرة الذاتية',
      'سداد رسوم الاشتراك السنوي أو الدائم حسب الاختيار',
      'مراجعة الطلب وإصدار الوثائق خلال 4 أيام عمل',
    ],
    requiredDocuments: [
      'مؤهل أكاديمي أو مهني في مجال العمل أو التخصص',
      'شهادات تدريبية في مجال التدريب أو المجال المهني',
      'إثبات تقديم دورات أو ممارسة التخصص عملياً',
      'صور الشهادات المهنية والبطاقة الشخصية وصورة شخصية حديثة',
    ],
    outputs: [
      'شهادة اعتماد وعضوية مهنية',
      'رخصة تدريب دولية أو درجة مهنية حسب الطلب',
      'بطاقة كارنيه شخصية مغلفة',
      'إدراج في دليل أو سجلات المعتمدين عند تفعيل الخدمة',
      'Roll-up إعلاني فاخر عند انطباق الباقة',
    ],
    options: [
      { title: 'اشتراك سنوي للأفراد', price: '150$' },
      { title: 'اشتراك دائم للأفراد', price: '350$' },
    ],
    isStudyProgram: false,
  },
  'ready-packages-self-learning': {
    slug: 'ready-packages-self-learning',
    kind: 'READY_PACKAGE',
    officialPath: '/ar/services/ready-packages-self-learning',
    kicker: 'الحقائب الجاهزة للتنزيل والتدريب الفوري',
    title: 'الحقائب التدريبية الاحترافية الجاهزة',
    summary: 'حقائب تدريبية جاهزة ومتكاملة معدة مسبقاً، تغطي تخصصات متعددة وتسلّم بصيغ مفتوحة قابلة للتعديل بعد إتمام الطلب.',
    cardAction: 'تصفح وشراء الحقائب',
    primaryAction: 'طلب حقيبة جاهزة',
    secondaryAction: 'طلب عينة مجانية',
    metrics: [
      { label: 'الكتالوج', value: '+100 حقيبة' },
      { label: 'التسليم', value: 'تحميل فوري' },
      { label: 'الصيغ', value: 'Word/PPT/PDF' },
    ],
    highlights: [
      'حقائب مصنفة تغطي القيادة والموارد البشرية والتربية الخاصة والأمن والسلامة',
      'روابط تنزيل سريعة بعد إتمام الدفع',
      'تنظيم احترافي من التقييم القبلي حتى التقييم النهائي',
      'ملفات مفتوحة وقابلة للتعديل',
    ],
    steps: [
      'تصفح كتالوج الحقائب الجاهزة',
      'اختيار الحقيبة أو التصنيف المطلوب',
      'إتمام الدفع أو طلب عينة مجانية عند توفرها',
      'استلام رابط تحميل ملفات الحقيبة على البريد',
      'استخدام الدليل والعرض والاختبارات وفق التسلسل التدريبي',
    ],
    requiredDocuments: [
      'بيانات المشتري أو المؤسسة',
      'البريد الإلكتروني المعتمد لتسليم الروابط',
      'إثبات الدفع عند اختيار مراجعة يدوية',
    ],
    outputs: [
      'دليل الحقيبة ومخططها',
      'عرض PowerPoint فاخر',
      'أنشطة واختبارات تفاعلية',
      'خرائط ذهنية وجداول توضيحية',
      'مصادر ومراجع موثقة',
      'ملفات تقييم قبلي وبعدي',
    ],
    isStudyProgram: false,
  },
  'professional-experience-equivalency': {
    slug: 'professional-experience-equivalency',
    kind: 'EXPERIENCE_EQUIVALENCY',
    officialPath: '/ar/services/professional-experience-equivalency',
    kicker: 'معادلة الخبرة المهنية وسنوات العمل',
    title: 'طلب معادلة الخبرة المهنية',
    summary: 'تحويل سنوات الخبرة العملية والمهارات المهنية إلى شهادة أمريكية مهنية معتمدة، بعد دراسة السيرة الذاتية والمرفقات وتحكيمها من لجنة مختصة.',
    cardAction: 'تقديم طلب المعادلة',
    primaryAction: 'تقديم طلب معادلة الخبرة',
    secondaryAction: 'استشارة معادلة الخبرة',
    metrics: [
      { label: 'دراسة الملف', value: '48 ساعة' },
      { label: 'الإصدار', value: '3 أيام عمل' },
      { label: 'الرسوم', value: '50$–350$' },
    ],
    highlights: [
      'تدقيق كامل للسيرة الذاتية والمرفقات',
      'إشعار رسمي بالقبول والمعادلة خلال 48 ساعة',
      'إصدار نسخة إلكترونية قابلة للتحقق خلال 3 أيام عمل',
      'إمكانية شحن النسخ الأصلية الفاخرة بالبريد السريع',
    ],
    steps: [
      'إنشاء الحساب وملء بيانات المعادلة',
      'اختيار نوع المعادلة أو الدرجة المهنية المطلوبة',
      'رفع السيرة الذاتية وشهادات الخبرة والدورات',
      'دراسة الملف من لجنة الاعتماد المهني',
      'إصدار الشهادة أو تقرير المعادلة والنسخ الإلكترونية',
    ],
    requiredDocuments: [
      'سيرة ذاتية محدثة وتفصيلية بكافة الخبرات',
      'شهادات خبرة من جهات العمل السابقة إن وجدت',
      'شهادات دورات تدريبية محلية أو أونلاين',
      'استمارة معلومات المعادلة والدرجة المهنية المطلوبة',
    ],
    outputs: [
      'شهادة مهنية أمريكية معادلة حسب التخصص',
      'نسخة إلكترونية قابلة للتحقق',
      'رقم اعتماد فريد',
      'تقرير دراسة أو توصية لجنة عند الحاجة',
    ],
    options: [
      { title: 'طلب درجة تخصص باعتماد دولي', price: '350$' },
      { title: 'معادلة شهادة دورة تدريبية', price: '50$' },
      { title: 'معادلة شهادات علمية وخبرات مهنية', price: '150$' },
    ],
    isStudyProgram: false,
  },
  'preparing-new-packages': {
    slug: 'preparing-new-packages',
    kind: 'CUSTOM_PACKAGE',
    officialPath: '/ar/services/preparing-new-packages',
    kicker: 'خدمة إعداد المناهج والحقائب المهنية',
    title: 'إعداد حقائب تدريبية احترافية مخصصة',
    summary: 'تصميم وإعداد حقيبة تدريبية جديدة باسم العميل أو علامته التجارية في جميع التخصصات، وفق معايير علمية وبصيغ مفتوحة قابلة للتعديل.',
    cardAction: 'اطلب حقيبتك المخصصة',
    primaryAction: 'طلب إعداد حقيبة تدريبية',
    secondaryAction: 'طلب نموذج تصميم مجاني',
    metrics: [
      { label: 'مراحل العمل', value: '4 مراحل' },
      { label: 'المرفقات', value: '8 عناصر' },
      { label: 'الصيغ', value: 'DOCX/PPTX/PDF' },
    ],
    highlights: [
      'دليل المدرب ودليل المتدرب بصيغ Word قابلة للتعديل',
      'عرض PowerPoint احترافي مدعوم بصور وخرائط',
      'نسخ PDF جاهزة للطباعة',
      'أنشطة واختبارات وقياس أثر',
      'مصادر ومراجع علمية موثقة',
    ],
    steps: [
      'تواصل مباشر لتحديد موضوع الحقيبة ومحاورها',
      'تخطيط مشترك وبناء الهيكل العلمي',
      'بدء إعداد النصوص والتصميم بعد اعتماد العرض أو الرسوم',
      'تسليم الملفات المفتوحة Word وPPT وPDF مع البونص',
    ],
    requiredDocuments: [
      'موضوع الحقيبة وأهدافها التدريبية',
      'الفئة المستهدفة وساعات التدريب المطلوبة',
      'المحاور أو المراجع المقترحة من العميل',
      'الشعار والهوية البصرية عند رغبة العميل',
    ],
    outputs: [
      'دليل مدرب مالي وتنظيمي',
      'دليل متدرب تفاعلي',
      'عرض PowerPoint فاخر',
      'أنشطة واختبارات تقييمية',
      'خرائط ذهنية وجداول بيانية',
      'مصادر ومراجع موثقة',
      'استمارات تقييم وقياس أثر',
      'حقيبة صوتية ومرئية ملحقة عند توفرها',
    ],
    isStudyProgram: false,
  },
  'training-courses-diplomas': {
    slug: 'training-courses-diplomas',
    kind: 'COURSE_DIPLOMA',
    officialPath: '/ar/services/training-courses-diplomas',
    kicker: 'التعليم والتدريب المهني المتقدم',
    title: 'الدورات التدريبية والدبلومات الدولية المعتمدة',
    summary: 'دورات ودبلومات تخصصية معتمدة دولياً تعتمد التدريب العملي والتطبيقي واختباراً تقييمياً شاملاً ووثائق تخرج مهنية.',
    cardAction: 'تصفح الدورات وسجل',
    primaryAction: 'تسجيل وحجز مقعد',
    secondaryAction: 'استشارة مجانية مع الخبير',
    metrics: [
      { label: 'نماذج دبلومات', value: '3 مسارات' },
      { label: 'الساعات', value: '80–120 ساعة' },
      { label: 'التقييم', value: 'اختبار شامل' },
    ],
    highlights: [
      'شهادة دبلوم تدريبي مهني دولي معتمد',
      'بطاقة كارنيه العضوية الشخصية المغلفة',
      'خطاب بيان الدرجات والساعات التفصيلي',
      'اختبار تقييمي شامل في نهاية الدورة',
      'تواصل مباشر ومستمر مع مدرب الدورة',
    ],
    steps: [
      'اختيار الدبلوم أو الدورة المناسبة',
      'تسجيل الحساب وحجز المقعد',
      'سداد الرسوم أو انتظار اعتماد القبول',
      'دراسة المحتوى وحضور الأنشطة أو التعلم الذاتي',
      'اجتياز الاختبار الشامل وإصدار الوثائق',
    ],
    requiredDocuments: [
      'بيانات شخصية أساسية',
      'إثبات هوية عند إصدار الوثائق',
      'أي شهادات سابقة مطلوبة لمسار متقدم عند الحاجة',
    ],
    outputs: [
      'شهادة دبلوم تدريبي مهني دولي',
      'كارنيه عضوية شخصية',
      'بيان درجات وساعات تفصيلي',
      'إمكانية طلب تصديق الشهادة من الخارجية الأمريكية',
    ],
    options: [
      { title: 'الدبلوم المهني التدريبي في إدارة الأعمال', price: '120 ساعة' },
      { title: 'الدبلوم المهني التدريبي في الإدارة المالية والاستثمار', price: '90 ساعة' },
      { title: 'الدبلوم المهني التدريبي في القيادة والريادة الإدارية', price: '80 ساعة' },
    ],
    isStudyProgram: true,
  },
  'consulting-section': {
    slug: 'consulting-section',
    kind: 'CONSULTING',
    officialPath: '/ar/services/consulting-section',
    kicker: 'استشارات تخصصية بمعايير عالمية',
    title: 'قسم الاستشارات المهنية والتطوير المؤسسي',
    summary: 'حلول استشارية إدارية ومالية وقانونية وسلوكية عبر جلسات فيديو مباشرة ومواعيد منظمة مع مستشارين خبراء، مع إمكانية طلب شهادة مستشار بعد قبول الملف واعتماده من الإدارة.',
    cardAction: 'حجز استشارة أو شهادة مستشار',
    primaryAction: 'طلب استشارة أو شهادة مستشار',
    secondaryAction: 'تواصل مع المستشار العام',
    metrics: [
      { label: 'المجالات', value: '4 مجالات' },
      { label: 'الجلسة', value: 'فيديو مباشر' },
      { label: 'الموعد', value: 'من الإدارة' },
    ],
    highlights: [
      'الاستشارات الإدارية وتطوير الأعمال',
      'الاستشارات المالية والاستثمارية',
      'الاستشارات السلوكية والنفسية',
      'الاستشارات القانونية والامتثال',
      'إشعار بريد إلكتروني فوري بتفاصيل الموعد',
    ],
    steps: [
      'تقديم طلب الاستشارة وتحديد المجال والاحتياج أو طلب شهادة مستشار',
      'مراجعة الطلب من الإدارة وتحديد المستشار والموعد أو متطلبات الاعتماد',
      'إرسال إشعار بريد إلكتروني فوري بتفاصيل الجلسة أو نتيجة قبول الشهادة',
      'دخول غرفة الجلسة أو الرابط المعتمد بنقرة واحدة عند وجود جلسة',
      'توثيق المخرجات أو التوصيات أو إصدار شهادة المستشار بعد الاعتماد عند الحاجة',
    ],
    requiredDocuments: [
      'وصف مختصر للمشكلة أو الاحتياج',
      'بيانات التواصل والوقت المناسب للجلسة',
      'مرفقات داعمة اختيارية حسب نوع الاستشارة',
      'سيرة ذاتية وشهادات خبرة أو تدريب عند طلب شهادة مستشار',
    ],
    outputs: [
      'جلسة استشارية مباشرة',
      'توصيات مهنية أو تقرير موجز عند الاتفاق',
      'شهادة مستشار أو اعتماد استشاري عند طلبها وقبولها من الإدارة',
      'خطة متابعة أو عرض خدمة إضافية عند الحاجة',
    ],
    isStudyProgram: false,
  },
  'professional-doctorate-masters': {
    slug: 'professional-doctorate-masters',
    kind: 'DEGREE_STUDY',
    officialPath: '/ar/services/professional-doctorate-masters',
    kicker: 'التعليم العالي المهني المعتمد',
    title: 'برامج الماجستير والدكتوراة المهنية التدريبية',
    summary: 'دراسات عليا مهنية مرنة للقادة والمدراء تعتمد المناهج التطبيقية والأبحاث والمشاريع، مع إشراف أكاديمي ووثائق تخرج قابلة للتحقق.',
    cardAction: 'استكشف الخدمة',
    primaryAction: 'تقديم طلب التسجيل الفوري',
    secondaryAction: 'استشارة أكاديمية مجانية',
    metrics: [
      { label: 'التخصصات', value: '6 تخصصات' },
      { label: 'الماجستير', value: '180 ساعة' },
      { label: 'الدكتوراه', value: '240 ساعة' },
    ],
    highlights: [
      'شهادة ماجستير أو دكتوراه مهنية معتمدة دولياً',
      'بطاقة كارنيه العضوية والدرجة المهنية',
      'سجل أكاديمي وكشف درجات وساعات تفصيلي Transcript',
      'إشراف أكاديمي مباشر ومستمر',
      'توثيق رقمي فوري للتحقق من الشهادات',
    ],
    steps: [
      'اختيار التخصص المهني المناسب',
      'تقديم طلب الانضمام ورفع الوثائق',
      'مراجعة القبول وتعيين المشرف',
      'دراسة المراجع وتنفيذ المشاريع أو الأبحاث التطبيقية',
      'مناقشة البحث وإصدار وثائق التخرج',
    ],
    requiredDocuments: [
      'مؤهل سابق مناسب للدرجة المطلوبة',
      'هوية أو جواز سفر وصورة شخصية',
      'سيرة ذاتية وخبرات مهنية داعمة',
      'أي وثائق معادلة خبرات أو شهادات إضافية عند الطلب',
    ],
    outputs: [
      'شهادة الماجستير أو الدكتوراه المهنية',
      'Transcript وسجل أكاديمي تفصيلي',
      'بطاقة درجة أو عضوية مهنية',
      'إمكانية طلب التصديقات الرسمية حسب الطلب',
    ],
    options: [
      { title: 'إدارة الأعمال MBA / DBA', price: '180 / 240 ساعة' },
      { title: 'الإدارة المالية والاستثمار', price: '180 / 240 ساعة' },
      { title: 'إدارة الأزمات والكوارث', price: '180 / 240 ساعة' },
      { title: 'القيادة والريادة الإدارية', price: '180 / 240 ساعة' },
    ],
    isStudyProgram: true,
  },
  'academic-researcher-accreditation': {
    slug: 'academic-researcher-accreditation',
    kind: 'ACADEMIC_RESEARCHER',
    officialPath: '/research',
    kicker: 'البحث العلمي والنشر والتحكيم الأكاديمي',
    title: 'برنامج اعتماد الباحث الأكاديمي والبحوث المحكّمة',
    summary: 'اعتماد سنوي رسمي للباحثين الأكاديميين يمنح الباحث شهادة اعتماد قابلة للتحقق وكارنيه باحث وزاوية بحثية عامة داخل المنصة لنشر البحوث المحكّمة أو إرسالها للتحكيم العلمي المتخصص.',
    cardAction: 'تقديم طلب باحث أكاديمي',
    primaryAction: 'تقديم طلب اعتماد باحث أكاديمي',
    secondaryAction: 'تصفح البحوث الأكاديمية',
    metrics: [
      { label: 'مدة الاعتماد', value: 'سنوي (12 شهراً)' },
      { label: 'الوثائق', value: 'شهادة + كارنيه' },
      { label: 'المسارات', value: 'نشر / تحكيم علمي' },
    ],
    highlights: [
      'شهادة اعتماد باحث أكاديمي رسمية برقم تحقق وQR',
      'كارنيه باحث أكاديمي معتمد من الأكاديمية',
      'زاوية بحثية عامة باسم الباحث لعرض بحوثه المنشورة للزوار',
      'إمكانية طلب نشر البحوث المحكّمة مسبقاً بصيغ متعددة (PDF/Word وغيرها)',
      'خدمة التحكيم العلمي المتخصص عبر محكّمين معتمدين',
    ],
    steps: [
      'تقديم طلب باحث أكاديمي ورفع المرفقات المطلوبة عبر المنصة',
      'استلام إشعار بالبريد الإلكتروني ودراسة الطلب من قبل الإدارة',
      'الموافقة الإدارية وإشعار المتقدم بسداد رسوم الاعتماد السنوي أو استخدام منحة معتمدة',
      'تفعيل بوابة الباحث الأكاديمي وإتاحة الشهادة والكارنيه والزاوية البحثية',
      'رفع البحوث العلمية للنشر (مع إقرار التحكيم) أو لطلب التحكيم العلمي',
    ],
    requiredDocuments: [
      'المؤهل العلمي أو الشهادة الأكاديمية',
      'السيرة الذاتية الأكاديمية والبحثية (CV)',
      'إثبات الهوية أو جواز السفر',
      'صورة شخصية حديثة للكارنيه',
      'نماذج أبحاث أو خبرات بحثية سابقة (إن وجدت)',
    ],
    outputs: [
      'شهادة اعتماد باحث أكاديمي سنوية قابلة للتحقق الإلكتروني',
      'كارنيه باحث أكاديمي رسمي',
      'صفحة وزاوية باحث عامة في قسم البحوث الأكاديمية',
      'إتاحة رفع البحوث العلمية للنشر أو التحكيم العلمي',
    ],
    isStudyProgram: false,
  },
}

export function getServiceFlow(slug?: string | null): ServiceFlow | null {
  if (!slug) return null
  return SERVICE_FLOWS[slug] || null
}

export function isAcademicResearcherFlow(flow: ServiceFlow | null | undefined): boolean {
  return flow?.kind === 'ACADEMIC_RESEARCHER'
}

// The equivalency service is identified by its flow KIND, not by a flag,
// a slug literal, or a program name: exactly one service flow carries
// CERTIFICATE_EQUIVALENCY. The comprehensive exam, the admissions form
// and the admissions approval all resolve the equivalency service
// through this helper, so renaming the program never breaks the link.
export function isCertificateEquivalencyFlow(flow: ServiceFlow | null | undefined): boolean {
  return flow?.kind === 'CERTIFICATE_EQUIVALENCY'
}

export function serviceDocType(index: number): string {
  return `FLOW_DOC_${index + 1}`
}

export function getServiceDocumentOptions(flow?: ServiceFlow | null) {
  if (!flow) return []
  return flow.requiredDocuments.map((label, index) => ({ type: serviceDocType(index), value: serviceDocType(index), label }))
}

export function getDefaultRequiredServiceDocumentTypes(flow?: ServiceFlow | null): string[] {
  if (!flow || flow.isStudyProgram) return []
  const all = getServiceDocumentOptions(flow).map((d) => d.type)
  switch (flow.kind) {
    case 'READY_PACKAGE':
    case 'CONSULTING':
      return []
    case 'CUSTOM_PACKAGE':
      return all.slice(0, 3)
    case 'EXPERIENCE_EQUIVALENCY':
      return all.slice(0, 3)
    case 'ACADEMIC_RESEARCHER':
      return all.slice(0, 4)
    case 'CERTIFICATE_EQUIVALENCY':
    case 'ACCREDITATION_MEMBERSHIP':
      return all
    default:
      return all
  }
}

export function buildServiceProfileFromFlow(flow: ServiceFlow) {
  const options = flow.options?.map((o) => [o.title, o.price, o.description].filter(Boolean).join(' — ')).filter(Boolean) || []
  return {
    degreeLabel: flow.isStudyProgram ? 'برنامج دراسي' : 'خدمة مهنية عابرة',
    specialization: flow.kicker,
    academicTitle: flow.title,
    levelDescription: flow.summary,
    creditHoursLabel: flow.isStudyProgram ? undefined : 'لا توجد ساعات دراسية؛ خدمة تنفيذ وتسليم حسب الطلب',
    durationLabel: flow.metrics.map((m) => `${m.label}: ${m.value}`).join(' — '),
    learningOutcomes: flow.highlights,
    skills: flow.outputs,
    studyPlan: flow.steps.map((step, index) => ({
      title: `مرحلة ${index + 1}`,
      description: step,
      deliverable: flow.outputs[index] || flow.outputs[0] || 'مخرج خدمة موثق',
    })),
    graduationRequirements: flow.requiredDocuments,
    assessmentComponents: options.length ? options : flow.steps,
    thesisRequirement: flow.isStudyProgram ? undefined : 'لا يوجد بحث تخرج أو امتحان فصلي؛ تعتمد الخدمة على مراجعة الإدارة وتسليم المخرج المتفق عليه.',
    qualityControls: [
      'مطابقة المرفقات أو البيانات لمتطلبات الخدمة المختارة',
      'مراجعة إدارية قبل اعتماد الطلب أو التسليم النهائي',
      'توثيق المخرجات في بوابة العميل وسجل الإدارة',
      ...(flow.notes || []),
    ],
  }
}

export function buildServiceAdmissionDefaults(flow?: ServiceFlow | null) {
  if (!flow || flow.isStudyProgram) return null
  return {
    minEducation: 'NONE' as const,
    requireMasterForDoctorate: false as const,
    allowExperienceEquivalency: false as const,
    minYearsExperience: undefined,
    requiredDocuments: getDefaultRequiredServiceDocumentTypes(flow),
    minAge: undefined,
    customRules: `هذا الطلب خدمة عابرة وليس برنامجاً تعليمياً. تراجع الإدارة البيانات والمرفقات وفق مسار الخدمة: ${flow.primaryAction}.`,
    displayNote: flow.requiredDocuments.length
      ? `متطلبات الخدمة: ${flow.requiredDocuments.join('، ')}. لا يلزم رفع ملف أكاديمي جامعي إلا إذا كان مذكوراً ضمن متطلبات هذه الخدمة.`
      : 'هذه خدمة عابرة؛ لا يلزم ملف أكاديمي جامعي. اكتب تفاصيل الطلب في الملاحظات وارفع أي مرفق داعم عند الحاجة.',
    academicProfile: buildServiceProfileFromFlow(flow),
  }
}

type StudyProgramInput = {
  slug?: string | null
  titleAr: string
  titleEn?: string | null
  description?: string | null
  category: string
  hours?: number | null
  _count?: { units?: number | null } | null
}

function officialGraduateProfile(program: StudyProgramInput) {
  const base = buildAcademicProgramProfile({
    titleAr: program.titleAr,
    titleEn: program.titleEn,
    description: program.description,
    category: program.category,
    hours: program.hours,
    unitsCount: program._count?.units || undefined,
  })
  const isDoctorate = program.category === 'DOCTORATE'
  const isMasters = program.category === 'MASTERS'
  const mappedHours = isDoctorate ? '240 ساعة مهنية معادلة' : '180 ساعة مهنية معادلة'
  return {
    ...base,
    degreeLabel: isDoctorate ? 'دكتوراه مهنية تدريبية' : 'ماجستير مهني تدريبي',
    academicTitle: program.titleAr,
    creditHoursLabel: mappedHours,
    durationLabel: isDoctorate ? 'مسار دكتوراه مهني متقدم ينتهي بأطروحة ومناقشة' : 'مسار ماجستير مهني مرن ينتهي ببحث ومناقشة',
    levelDescription: `برنامج دراسات عليا مهني معتمد دولياً ضمن مسارات الأكاديمية الأمريكية. يعتمد المناهج المهنية التطبيقية، الدراسة الإلكترونية المرنة، الإشراف المباشر، المكتبة الرقمية، والتقييم بالأبحاث والمشاريع التطبيقية بدلاً من الامتحانات الورقية الجامدة. ${base.levelDescription}`,
    learningOutcomes: [
      'تطبيق مناهج مهنية حديثة مرتبطة بمتطلبات سوق العمل والقيادة التنفيذية.',
      'تطوير مهارات الإدارة والقيادة والتفكير الاستراتيجي وصناعة القرار.',
      'إنجاز مشروع أو بحث مهني يعالج تحدياً واقعياً في مجال التخصص.',
      'استخدام المكتبة الرقمية والكتب العلمية داخل بوابة الطالب لبناء المعرفة التطبيقية.',
      ...base.learningOutcomes,
    ].slice(0, 12),
    skills: Array.from(new Set([
      'القيادة التنفيذية',
      'التفكير الاستراتيجي',
      'تحليل الحالات العملية',
      'صياغة المقترحات المهنية',
      'كتابة البحث التطبيقي',
      ...base.skills,
    ])).slice(0, 12),
    graduationRequirements: [
      'استكمال ملف القبول والوثائق المطلوبة قبل الاعتماد النهائي.',
      'الالتزام بالمراجع والكتب الرقمية المقررة داخل بوابة الطالب.',
      'إنجاز المشاريع أو الأبحاث التطبيقية المطلوبة في البرنامج.',
      'اجتياز التقييمات المرتبطة بالمراجع والخطة الدراسية وفق حد النجاح المعتمد.',
      'تسليم البحث أو الأطروحة المهنية واجتياز المناقشة النهائية عند انطباقها.',
      'اعتماد السجل الأكاديمي قبل إصدار الشهادة ورقم التحقق.',
    ],
    assessmentComponents: [
      'تقييمات مبنية على المشاريع والأبحاث التطبيقية وليس على امتحانات ورقية جامدة فقط.',
      'متابعة المشرف الأكاديمي والمستشار الذكي لتقدم الطالب في الكتب والواجبات.',
      'اختبارات أو أسئلة تقيس الفهم والتحليل والتطبيق وفق المراجع المعتمدة.',
      'بحث تخرج أو أطروحة مهنية ومناقشة فيديو أمام لجنة عند انطباق الدرجة.',
      'سجل أكاديمي وكشف درجات وساعات مفصل بعد الاعتماد.',
    ],
    thesisRequirement: isDoctorate
      ? 'يشترط إعداد أطروحة مهنية تطبيقية ومناقشتها أمام لجنة، مع ربطها بخبرة الطالب وسياق التخصص.'
      : 'يشترط إعداد بحث تخرج مهني أو مشروع تطبيقي ومناقشته أو اعتماده وفق سياسة البرنامج.',
    qualityControls: [
      'مطابقة الخطة للمسار الرسمي المنشور في موقع الأكاديمية: تعليم مهني مرن، إشراف مباشر، مكتبة رقمية، وتحقق إلكتروني.',
      'ربط الأسئلة والمشاريع بمحتوى الكتب والمراجع الرقمية لا بالمعرفة العامة فقط.',
      'حفظ السجل الأكاديمي وكشف الدرجات والساعات التفصيلي داخل المنصة.',
      'إتاحة رقم تحقق إلكتروني للشهادة بعد الاعتماد النهائي.',
      'إمكانية طلب التصديقات الرسمية الإضافية حسب الطلب والإجراءات المتاحة.',
    ],
  }
}

function officialDiplomaProfile(program: StudyProgramInput) {
  const base = buildAcademicProgramProfile({
    titleAr: program.titleAr,
    titleEn: program.titleEn,
    description: program.description,
    category: program.category,
    hours: program.hours,
    unitsCount: program._count?.units || undefined,
  })
  const flow = SERVICE_FLOWS['training-courses-diplomas']
  return {
    ...base,
    degreeLabel: 'دبلوم تدريبي مهني دولي',
    academicTitle: program.titleAr,
    levelDescription: `${flow.summary} يعتمد التدريب العملي والتطبيقي، اختباراً تقييمياً شاملاً، وتوثيقاً مهنياً يشمل الشهادة وبيان الدرجات والساعات عند الاعتماد. ${base.levelDescription}`,
    creditHoursLabel: program.hours ? `${program.hours} ساعة تدريبية` : '80–120 ساعة تدريبية حسب المسار',
    durationLabel: 'دورة أو دبلوم تدريبي مرن مع تقييم شامل في نهاية المسار',
    learningOutcomes: [
      'اكتساب مهارات عملية وتطبيقية في مجال الدبلوم المختار.',
      'تطبيق منهجيات علمية حديثة مرتبطة بسوق العمل.',
      'الاستعداد لاجتياز اختبار أو تقييم شامل في نهاية البرنامج.',
      'تعزيز السيرة المهنية بوثائق تدريبية دولية قابلة للتحقق.',
      ...base.learningOutcomes,
    ].slice(0, 12),
    skills: Array.from(new Set([
      'التطبيق العملي',
      'حل المشكلات المهنية',
      'إدارة الوقت',
      'التواصل المهني',
      'الثقة بالنفس',
      ...base.skills,
    ])).slice(0, 12),
    graduationRequirements: [
      'تعبئة بيانات التسجيل الأساسية واعتماد الهوية عند إصدار الوثائق.',
      'دراسة المحتوى أو حضور الأنشطة أو التعلم الذاتي حسب المسار.',
      'استكمال الأنشطة التطبيقية المطلوبة إن وجدت.',
      'اجتياز الاختبار أو التقييم الشامل في نهاية البرنامج.',
      'اعتماد الإدارة للسجل قبل إصدار الشهادة والوثائق.',
    ],
    assessmentComponents: [
      'اختبار تقييمي شامل في نهاية الدورة أو الدبلوم.',
      'أنشطة تدريبية وتطبيقات عملية مرتبطة بمجال البرنامج.',
      'متابعة مباشرة أو إرشاد مهني عند توفره في المسار.',
      'إصدار شهادة دبلوم تدريبي مهني وبيان درجات وساعات تفصيلي عند الاعتماد.',
    ],
    thesisRequirement: 'لا يشترط بحث تخرج أكاديمي؛ يعتمد المسار على المحتوى التدريبي والأنشطة أو الاختبار النهائي حسب البرنامج.',
    qualityControls: [
      'مطابقة الدبلوم لمسار الدورات والدبلومات الدولية المعتمدة المنشور في موقع الأكاديمية.',
      'ربط المحتوى بالمهارات العملية والتطبيقية لا بالنظريات المختصرة فقط.',
      'توثيق ساعات التدريب والدرجات داخل السجل الأكاديمي.',
      'إتاحة شهادة مهنية وبيان درجات وساعات بعد الاعتماد.',
    ],
  }
}

export function buildOfficialStudyAdmissionDefaults(program: StudyProgramInput) {
  const category = String(program.category || '').toUpperCase()
  const isDoctorate = category === 'DOCTORATE'
  const isMasters = category === 'MASTERS'
  const isDiploma = category === 'DIPLOMA'
  const profile = (isMasters || isDoctorate) ? officialGraduateProfile(program) : isDiploma ? officialDiplomaProfile(program) : buildAcademicProgramProfile({
    titleAr: program.titleAr,
    titleEn: program.titleEn,
    description: program.description,
    category: program.category,
    hours: program.hours,
    unitsCount: program._count?.units || undefined,
  })

  if (isDoctorate) {
    return {
      minEducation: 'BACHELOR' as const,
      requireMasterForDoctorate: true,
      allowExperienceEquivalency: true,
      minYearsExperience: 8,
      minAge: 24,
      requiredDocuments: ['DEGREE', 'TRANSCRIPT', 'ID', 'PHOTO', 'CV', 'EXPERIENCE'],
      customRules: 'وفق بيانات الأكاديمية الرسمية: مسار الدكتوراه المهنية مخصص للقادة والمهنيين، يعتمد دراسة إلكترونية مرنة، إشرافاً مباشراً، أطروحة/بحثاً مهنياً ومناقشة، ويمكن دراسة معادلة الخبرات عند وجود بكالوريوس وخبرة عملية موثقة. لا يعتمد القرار النهائي إلا بعد مراجعة الإدارة للوثائق والملف.',
      displayNote: 'يرجى إرفاق المؤهل السابق وكشف الدرجات والهوية والصورة والسيرة الذاتية وإثبات الخبرة؛ قد تطلب الإدارة وثائق إضافية قبل اعتماد القبول.',
      academicProfile: profile,
    }
  }

  if (isMasters) {
    return {
      minEducation: 'BACHELOR' as const,
      requireMasterForDoctorate: false,
      allowExperienceEquivalency: true,
      minYearsExperience: 3,
      minAge: 20,
      requiredDocuments: ['DEGREE', 'TRANSCRIPT', 'ID', 'PHOTO', 'CV', 'EXPERIENCE'],
      customRules: 'وفق بيانات الأكاديمية الرسمية: مسار الماجستير المهني يعتمد مناهج تطبيقية، دراسة إلكترونية مرنة، كتباً رقمية داخل البوابة، إشرافاً مباشراً، وتقييماً بالمشاريع أو البحث المهني. تقبل الإدارة دراسة الخبرات العملية الداعمة عند الحاجة ولا يعتمد القبول إلا بعد مراجعة الملف.',
      displayNote: 'يرجى إرفاق المؤهل السابق وكشف الدرجات والهوية والصورة والسيرة الذاتية وأي خبرات داعمة للتخصص المطلوب.',
      academicProfile: profile,
    }
  }

  if (isDiploma) {
    return {
      minEducation: 'HIGH_SCHOOL' as const,
      requireMasterForDoctorate: false,
      allowExperienceEquivalency: false,
      minYearsExperience: undefined,
      minAge: 16,
      requiredDocuments: ['ID', 'PHOTO'],
      customRules: 'وفق بيانات الأكاديمية الرسمية: الدبلومات والدورات التدريبية تعتمد محتوى تدريبي تطبيقي، اختباراً أو تقييماً شاملاً، وإصدار شهادة دبلوم تدريبي مهني وبيان درجات وساعات. لا يشترط مؤهل جامعي إلا إذا كان المسار متقدماً أو طلبت الإدارة ذلك.',
      displayNote: 'يكفي رفع الهوية والصورة لإصدار الوثائق، وقد تطلب الإدارة شهادات أو خبرات سابقة إذا كان المسار متقدماً.',
      academicProfile: profile,
    }
  }

  return {
    minEducation: 'HIGH_SCHOOL' as const,
    requireMasterForDoctorate: false,
    allowExperienceEquivalency: false,
    minYearsExperience: undefined,
    minAge: 16,
    requiredDocuments: ['ID', 'PHOTO', 'CV'],
    customRules: 'يُراجع الطلب وفق الملف الرسمي المنشور للأكاديمية ومتطلبات البرنامج المحدد، مع إبقاء القرار النهائي للإدارة بعد فحص الوثائق.',
    displayNote: 'يرجى إرفاق الوثائق الداعمة للتخصص المطلوب، وستراجع الإدارة الملف قبل الاعتماد.',
    academicProfile: profile,
  }
}

export function isOfficialServiceSlug(slug?: string | null): boolean {
  return Boolean(slug && SERVICE_FLOWS[slug])
}
