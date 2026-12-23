/** Closed administrative source fields. The noun identifies the record;
 * a lifecycle qualifier identifies the official count, not an FAQ answer. */
export const adminCountLabels={
  activeStudents:'طالب نشط',activeSupervisors:'مشرف نشط',graduatedEnrollments:'تسجيل مكتمل',openPrograms:'برنامج مفتوح',
  pendingAdmissions:'طلب التحاق بانتظار المعالجة',documentsNeedReplacement:'وثيقة تحتاج استبدالًا',unassignedHumanAdmissions:'طلب بشري بلا مشرف معيّن',
  unpaidInvoices:'فاتورة غير مسددة',pendingPaymentProofs:'إثبات دفع بانتظار المراجعة',verifiedWaiversPendingApproval:'إعفاء متحقق بانتظار الاعتماد',
  pendingRefundRequests:'طلب استرداد بانتظار القرار',pendingInstallmentAppeals:'التماس تقسيط معلق',pendingExtensionRequests:'طلب تمديد معلق',
  pendingReopenAppeals:'التماس إعادة فتح معلق',pendingUnitGradeReviews:'مراجعة درجة وحدة معلقة',pendingFinalGradeReviews:'مراجعة نتيجة فصل معلقة',
  submittedLearningPlans:'خطة تعلم مسلّمة',collectingCohorts:'دفعة قيد التجميع',activeThesisSubmissions:'بحث تخرج نشط',
  pendingResearchSubmissions:'بحث بانتظار المراجعة',openCampusTickets:'تذكرة مقر مفتوحة',activeCampusVisitors:'حاضر في المقر الآن',
  activeDirectorBookings:'حجز مدير نشط',pendingDirectorRecommendations:'توصية مدير بانتظار القرار',
} as const
export type CampusAdminField=keyof typeof adminCountLabels
export const campusAdminFields=Object.keys(adminCountLabels) as CampusAdminField[]
const normalize=(q:string)=>q.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي')
/** A quantitative request concerning a staff record remains a typed
 * count request even if the exact lifecycle qualifier is unsupported.
 * This prevents a generic staff dashboard from answering a different question. */
export function campusStaffCountIntent(question:string):boolean{
  const q=normalize(question)
  const quantity=/كم|قديش|عدد|اجمالي|مجموع|احص|مؤشرات|تقرير|ملخص/
  if(!quantity.test(q)||/كم (?:ثمن|سعر|مده|قيم[هة]|تكلف[هة]|مبلغ)|قديش (?:سعر|مده|قيم[هة]|تكلف[هة]|مبلغ)/.test(q))return false
  return /طلاب|طلابي|طالب|طلبه|مشرف|تسجيل|ملفات|قبول|التحاق|فاتور|فواتير|وثائق|مستند|بلاغ|تذكر|تذاكر|طلب|اعتراض|التماس|مراجع|تمديد|استرداد|محاضر|واجب|تكليف|بحث|بحوث|رسائل|دفعات|افواج|حجز|توصي|حضور|زوار|حاضر|برامج/.test(q)
    || /ملخص عام|مؤشرات المنصه|تقرير عام/.test(q)
}
/** Negated lifecycle qualifiers are not positive states. Only explicitly
 * modelled complements (unpaid invoice, unassigned human admission) may
 * be selected; every other negative qualifier is ambiguous by design. */
export function campusStaffUnsupportedNegation(question:string):boolean{
  const q=normalize(question)
    .replace(/غير (?:مدفوع|مسدد|محصل|معين)|(?:ما|لم) (?:اندفع|تندفع|تسدد|يعين|تعين)|(?:بدون|بلا) (?:مشرف|تفاصيل)/g,' ')
  return /(?:^|\s)(?:غير|مش|مو|ليس|ليست|لم)(?=\s|$)|(?:^|\s)ما (?:تم|خلص|اتعالج|كان|صار|في|هو|هي)(?=\s|$)/.test(q)
}
const pending=/معلق|بانتظار|قيد|مراجع|معالج|غير منجز|ضايل|باقي|مطلوب|ما (?:تم|خلص|اتعالج)/
const active=/نشط|فعال|حالي|جاري|الان|هسا|هلا/
const open=/مفتوح|متاح|جاري/
const closed=/مكتمل|متخرج|تخرج|خريج/
const unpaid=/غير (?:مدفوع|مسدد)|(?:ما|لم) (?:اندفع|تندفع|تسدد|تندفع)|غير محصل/
export function campusAdminCountFields(question:string):CampusAdminField[]{
  const q=normalize(question)
  const fields:CampusAdminField[]=[]
  if(campusStaffUnsupportedNegation(q))return fields
  if(!/كم|قديش|عدد|اجمالي|مجموع|احص|تقرير|ملخص|شو (?:عندنا|عندي|في)|مؤشرات/.test(q))return fields
  if(/مرفوض|ملغي|منتهي|تمت مراجع|تم اعتماده|مغلق/.test(q)&&!pending.test(q))return fields
  const add=(field:CampusAdminField,subject:RegExp,state:RegExp)=>{if(subject.test(q)&&state.test(q))fields.push(field)}
  // A generic overview cannot select many unrelated official queues.
  if(/ملخص عام|مؤشرات المنصه|تقرير عام/.test(q))return []
  add('activeStudents',/طلاب|طالب|طلبه/,active)
  add('activeSupervisors',/مشرف/,active)
  add('graduatedEnrollments',/تسجيل|طلاب|طالب|طلبه/,closed)
  add('openPrograms',/برامج|برنامج/,open)
  add('pendingAdmissions',/قبول|التحاق|تسجيل/,pending)
  add('documentsNeedReplacement',/وثائق|مستند|ورق/,/استبدال|تبديل|ناقص/)
  add('unassignedHumanAdmissions',/مشرف/,/بلا|بدون|غير معين|ما تعين|لم يعين/)
  add('unpaidInvoices',/فاتور|فواتير/,unpaid)
  add('pendingPaymentProofs',/اثبات (?:دفع|سداد)|اثباتات (?:الدفع|السداد)/,pending)
  add('verifiedWaiversPendingApproval',/اعفا/,/اعتماد|بانتظار|معلق/)
  add('pendingRefundRequests',/استرداد|ارجاع رسوم/,pending)
  if(pending.test(q))add('pendingInstallmentAppeals',/التماس|اعتراض/,/تقسيط|قسط|اقساط/)
  add('pendingExtensionRequests',/تمديد|تجديد/,pending)
  if(pending.test(q))add('pendingReopenAppeals',/التماس|اعتراض/,/اعاده فتح/)
  if(pending.test(q))add('pendingUnitGradeReviews',/مراجع|اعتراض|التماس/,/درج[هة] وحد|نتيج[هة] وحد/)
  if(pending.test(q))add('pendingFinalGradeReviews',/مراجع|اعتراض|التماس/,/نتيج[هة] فصل|درج[هة] فصل/)
  add('submittedLearningPlans',/خط[هة] تعلم|خطط (?:ال)?تعلم/,/مسلم|مقدم|بانتظار|معلق/)
  add('collectingCohorts',/دفعات|دفعه|افواج|فوج/,/تجميع|انتظار/)
  add('activeThesisSubmissions',/رسائل? تخرج|بحث تخرج|بحوث تخرج/,active)
  add('pendingResearchSubmissions',/بحوث|ابحاث|بحث علمي/,pending)
  add('openCampusTickets',/تذكر[هة]|تذاكر|بلاغات|طلبات الدعم/,open)
  add('activeCampusVisitors',/حاضر|حضور|زوار/,/الان|حالي|مقر|هسا|هلا/)
  if(active.test(q))add('activeDirectorBookings',/حجز|حجوزات/,/مدير|الدكتور محمد/)
  add('pendingDirectorRecommendations',/توصي[هة]|توصيات/,pending)
  return [...new Set(fields)]
}
