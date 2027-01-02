/** Closed administrative source fields. The noun identifies the record;
 * a lifecycle qualifier identifies the official count, not an FAQ answer. */
const overviewAdminCountLabels={
  activeStudents:'حساب طالب نشط',activeSupervisors:'حساب مشرف نشط',graduatedEnrollments:'تسجيل مصنّف خريجًا',openPrograms:'برنامج مفتوح التسجيل (نشط)',
  pendingAdmissions:'طلب التحاق بانتظار المعالجة أو الرسم أو المراجعة',documentsNeedReplacement:'طلب التحاق مطلوب استبدال مستنداته (العدد للطلبات، لا للوثائق)',unassignedHumanAdmissions:'طلب التحاق بإشراف بشري أو مختلط بلا مشرف معيّن',
  unpaidInvoices:'فاتورة غير مسددة',pendingPaymentProofs:'إثبات دفع بانتظار المراجعة',verifiedWaiversPendingApproval:'فاتورة بإعفاء متحقق بانتظار الاعتماد',
  pendingRefundRequests:'طلب استرداد بانتظار القرار',pendingInstallmentAppeals:'التماس تقسيط معلق',pendingExtensionRequests:'طلب تمديد معلق',
  pendingReopenAppeals:'التماس إعادة فتح معلق',pendingUnitGradeReviews:'اعتراض درجة وحدة بانتظار المراجعة',pendingFinalGradeReviews:'اعتراض نتيجة فصل بانتظار المراجعة',
  submittedLearningPlans:'خطة تعلم مسلّمة',collectingCohorts:'دفعة قيد التجميع',activeThesisSubmissions:'تسليم بحث تخرج مسلّم نهائيًا أو في حالة تعديل الخطة القديمة أو مجدول',
  pendingResearchSubmissions:'تسليم بحث علمي مسلّم أو قيد المراجعة',openCampusTickets:'تذكرة مقر غير مغلقة',activeCampusVisitors:'حاضر في غرفة الزيارة بالمقر الآن',
  activeDirectorBookings:'حجز مدير نشط',pendingDirectorRecommendations:'توصية مدير بانتظار القرار',
} as const
/** Calendar-day counters are separate from the old all-time queue overview. */
export const dailyAdminCountLabels={
  submittedApplicationsToday:'طلب التحاق أو خدمة سُجّل تقديمه اليوم بتوقيت غزة',
  submittedAdmissionsToday:'طلب التحاق سُجّل تقديمه اليوم بتوقيت غزة',
  submittedServicesToday:'طلب خدمة سُجّل تقديمه اليوم بتوقيت غزة',
  resubmittedDocumentsToday:'طلب أُعيد تقديم مرفقاته اليوم بتوقيت غزة',
  admissionsReviewReadyAfterFeeToday:'طلب التحاق مكتمل وجاهز الآن للمراجعة بعد تسوية رسمه اليوم بتوقيت غزة',
  invoicesCreatedToday:'فاتورة أُنشئت اليوم بتوقيت غزة (لا يعني أنها سُددت)',
  paymentProofsReceivedToday:'إثبات دفع قُدّم اليوم بتوقيت غزة',
  refundRequestsReceivedToday:'طلب استرداد قُدّم اليوم بتوقيت غزة',
  installmentAppealsReceivedToday:'التماس تقسيط قُدّم اليوم بتوقيت غزة',
  paymentsSettledToday:'دفعة مؤكدة السداد بتاريخ اليوم بتوقيت غزة',
  paymentProofsReviewedToday:'إثبات دفع روجع اليوم بتوقيت غزة (مقبول أو مرفوض)',
  installmentAppealsDecidedToday:'التماس تقسيط حُسم اليوم بتوقيت غزة',
  extensionRequestsReceivedToday:'طلب تمديد قُدّم اليوم بتوقيت غزة',
  reopenAppealsReceivedToday:'التماس إعادة فتح قُدّم اليوم بتوقيت غزة',
  unitGradeReviewAppealsReceivedToday:'اعتراض درجة وحدة قُدّم اليوم بتوقيت غزة',
  finalGradeReviewAppealsReceivedToday:'اعتراض نتيجة فصل قُدّم اليوم بتوقيت غزة',
  extensionRequestsDecidedToday:'طلب تمديد حُسم اليوم بتوقيت غزة',
  reopenAppealsDecidedToday:'التماس إعادة فتح حُسم اليوم بتوقيت غزة',
  unitGradeReviewsCompletedToday:'اعتراض درجة وحدة روجع اليوم بتوقيت غزة',
  finalGradeReviewsCompletedToday:'اعتراض نتيجة فصل روجع اليوم بتوقيت غزة',
  campusTicketsReceivedToday:'تذكرة مقر أُنشئت اليوم بتوقيت غزة',
  campusTicketsClosedToday:'تذكرة مقر أُغلقت اليوم بتوقيت غزة',
  directorBookingsCreatedToday:'حجز مدير أُنشئ اليوم بتوقيت غزة',
  directorRecommendationsReceivedToday:'توصية مدير أُنشئت اليوم بتوقيت غزة',
  directorRecommendationsDecidedToday:'توصية مدير حُسمت اليوم بتوقيت غزة',
} as const
/** Exact official lifecycle counters whose meaning differs from the
 * narrower overview fields above. They are selectable individually and
 * deliberately excluded from the overview, so neither old field is
 * silently broadened nor different states are summed under one label. */
export const exactAdminCountLabels={
  paidTransactions:'عملية مدفوعة دون طلب استرداد (إجمالي السجل)',
  thesisFinalStageQueue:'ملف بحث تخرج في مرحلة التسليم النهائي أو تعديل البحث النهائي أو جدولة المناقشة',
  thesisSubmissionsNotResultApproved:'تسليم بحث تخرج لم تُعتمد نتيجته بعد (كل الحالات عدا اعتماد النتيجة)',
  pendingPublicationResearchSubmissions:'تسليم بحث علمي لمسار النشر بانتظار المعالجة (مسلّم)',
  pendingPeerReviewResearchSubmissions:'تسليم بحث علمي لمسار التحكيم بانتظار رسم المراجعة أو قيد التحكيم أو مطلوب تعديله',
} as const
export const adminCountLabels={...overviewAdminCountLabels,...exactAdminCountLabels,...dailyAdminCountLabels} as const
export type CampusAdminDailyField=keyof typeof dailyAdminCountLabels
export const campusAdminOverviewFields=Object.keys(overviewAdminCountLabels) as (keyof typeof overviewAdminCountLabels)[]
export type CampusAdminField=keyof typeof adminCountLabels
export const campusAdminFields=Object.keys(adminCountLabels) as CampusAdminField[]
// Model-selected groups are closed projections of the canonical count
// fields. Not another reader, not an inferred sum: overlapping counters
// describe work items separately and never imply unique people.
export const campusAdminGroups = {
  admissionQueue:['pendingAdmissions','documentsNeedReplacement','unassignedHumanAdmissions'],
  financeQueue:['unpaidInvoices','pendingPaymentProofs','verifiedWaiversPendingApproval','pendingRefundRequests','pendingInstallmentAppeals'],
  appealQueue:['pendingExtensionRequests','pendingReopenAppeals','pendingUnitGradeReviews','pendingFinalGradeReviews','pendingInstallmentAppeals'],
  academicQueue:['submittedLearningPlans','collectingCohorts','activeThesisSubmissions','pendingResearchSubmissions'],
  managementQueue:['openCampusTickets','activeDirectorBookings','pendingDirectorRecommendations'],
  admissionReceivedToday:['submittedAdmissionsToday','resubmittedDocumentsToday'],
  financeReceivedToday:['invoicesCreatedToday','paymentProofsReceivedToday','refundRequestsReceivedToday','installmentAppealsReceivedToday'],
  financeCompletedToday:['paymentsSettledToday','paymentProofsReviewedToday','installmentAppealsDecidedToday'],
  appealReceivedToday:['extensionRequestsReceivedToday','reopenAppealsReceivedToday','unitGradeReviewAppealsReceivedToday','finalGradeReviewAppealsReceivedToday','installmentAppealsReceivedToday'],
  appealCompletedToday:['extensionRequestsDecidedToday','reopenAppealsDecidedToday','unitGradeReviewsCompletedToday','finalGradeReviewsCompletedToday','installmentAppealsDecidedToday'],
  managementReceivedToday:['campusTicketsReceivedToday','directorBookingsCreatedToday','directorRecommendationsReceivedToday'],
  managementCompletedToday:['campusTicketsClosedToday','directorRecommendationsDecidedToday'],
} as const satisfies Readonly<Record<string,readonly CampusAdminField[]>>
export type CampusAdminSelection=CampusAdminField|keyof typeof campusAdminGroups
export const campusAdminSelectionLabels={...adminCountLabels,...Object.fromEntries(Object.entries(campusAdminGroups).map(([name,fields])=>[name,fields.map(field=>adminCountLabels[field]).join('؛ ')]))} as Readonly<Record<CampusAdminSelection,string>>
export function campusAdminSelectedFields(selection:unknown):readonly CampusAdminField[]|undefined{
  if(typeof selection!=='string')return undefined
  if(Object.hasOwn(adminCountLabels,selection))return [selection as CampusAdminField]
  if(Object.hasOwn(campusAdminGroups,selection))return campusAdminGroups[selection as keyof typeof campusAdminGroups]
  return undefined
}
const normalize=(q:string)=>q.normalize('NFKC').replace(/[أإآٱ]/g,'ا').replace(/[ً-ْـ]/g,'').replace(/ة/g,'ه').replace(/ى/g,'ي')
/** A quantitative request concerning a staff record remains a typed
 * count request even if the exact lifecycle qualifier is unsupported.
 * This prevents a generic staff dashboard from answering a different question. */
export function campusStaffCountIntent(question:string):boolean{
  const q=normalize(question)
  const quantity=/كم|قديش|عدد|اجمالي|مجموع|احص|مؤشرات|تقرير|ملخص/
  if(!quantity.test(q)||/كم (?:ثمن|سعر|مده|قيم[هة]|تكلف[هة]|مبلغ)|قديش (?:سعر|مده|قيم[هة]|تكلف[هة]|مبلغ)/.test(q))return false
  return /طلاب|طلابي|طالب|طلبه|مشرف|تسجيل|ملفات|قبول|التحاق|فاتور|فواتير|وثائق|وثيق[هة]|مرفق|مستند|بلاغ|تذكر|تذاكر|طلب|اعتراض|التماس|مراجع|تمديد|استرداد|محاضر|واجب|تكليف|بحث|بحوث|رسائل|دفعات|افواج|حجز|توصي|حضور|زوار|حاضر|برامج/.test(q)
    || /ملخص عام|مؤشرات المنصه|تقرير عام/.test(q)
}
/** Negated lifecycle qualifiers are not positive states. Only explicitly
 * modelled complements (unpaid invoice, unassigned human admission) may
 * be selected; every other negative qualifier is ambiguous by design. */
export function campusStaffUnsupportedNegation(question:string):boolean{
  const q=normalize(question)
    .replace(/غير (?:مدفوع|مسدد|محصل|معين)|(?:ما|لم) (?:اندفع|تندفع|تسدد|يعين|تعين)|(?:لم|ما) (?:يتم|تم) البت(?: فيها?| فيه)?|(?:بدون|بلا) (?:مشرف|تفاصيل)/g,' ')
  return /(?:^|\s)(?:غير|مش|مو|ليس|ليست|لم)(?=\s|$)|(?:^|\s)ما (?:تم|خلص|اتعالج|كان|صار|في|هو|هي)(?=\s|$)/.test(q)
}
const pending=/معلق|عالق|بانتظار|قيد|مراجع|معالج|غير منجز|ضايل|باقي|مطلوب|ما (?:تم|خلص|اتعالج)|(?:لم|ما) (?:يتم|تم) البت/
const active=/نشط|فعال|مفعل|شغال|حالي|جاري|الان|هسا|هلا/
const open=/مفتوح|فاتح|متاح|جاري/
const closed=/مكتمل|متخرج|تخرج|خريج/
const unpaid=/غير (?:مدفوع|مسدد)|(?:ما|لم) (?:اندفع|تندفع|تسدد|تندفع)|غير محصل/
// Inflected decision verbs are not submission events. Neither a contracted
// geographic restriction nor a sub-day period may be rounded to the whole day.
const admissionDecisionVerb=/(?:^|\s)(?:ان|ات)?(?:رفض|قبل|اعتمد|اغلق|الغ[ىي])(?:ت|نا|ناه|ناها|ناهم|ناهن|وا|وه|وها|وهم|ه|ها|هم|هن|تم)?(?=\s|[؟?,،.!]|$)|تم (?:رفض|قبول|اعتماد|الغاء|اغلاق)/
const documentResubmission=/استبدال\s+(?:ال)?(?:مرفق|مستند|وثيق|ورق|ملف)|تبديل\s+(?:ال)?(?:مرفق|مستند|وثيق|ورق|ملف)|(?:اعاد|اعاده|اعيد|عاود) (?:رفع|تقديم) (?:ال)?(?:مرفق|مستند|وثيق)|(?:جدد|اجدد|تجدد|جددت|جددنا|تجديد) (?:ال)?(?:مرفق|مستند|وثيق)|رفعت (?:من جديد|مر[هة] ثاني[هة])/

/** A document's replacement state and the completed re-submission event
 * are different counters. A bare document amendment reference must
 * never fall through to the first-submission count. Recognize an event
 * in either noun/verb order, with a positive completion signal. */
function dailyDocumentEvent(q:string):'resubmitted'|'ambiguous'|'none'{
  const hasDocument=/مرفق|مستند|وثيق|ورق|ملف/.test(q)
  if(!hasDocument)return 'none'
  const need=/بحاجه|يحتاج|تحتاج|بدها|بدهم|بده|مطلوب|ناقص|بانتظار|لم (?:يرفع|يقدم|يستبدل)|بدون|بلا/.test(q)
  if(need)return 'ambiguous'
  const replacement=/بديل|بديله|استبدال|استبدل|تبديل|بدل|تجديد|جدد|اعاد|اعاده|اعيد|عاود|من جديد|مر[هة] ثاني[هة]/.test(q)
  const completion=/(?:^|\s)(?:ان|ات|ا)?(?:رفع|قدم|استبدل|بدل|جدد)(?:ت|نا|له|لها|لهم|ه|ها|هم|وا|وها|وه|ناه|ناها|تم)?(?=\s|[؟?,،.!]|$)|(?:اعاد|اعاده|اعيد|عاود) (?:رفع|تقديم)|تم (?:رفع|تقديم|استبدال|تبديل)/.test(q)
  if(replacement&&completion||documentResubmission.test(q)&&!/(?:^|\s)طلب(?:ات)? (?:استبدال|تبديل)(?=\s|$)/.test(q))return 'resubmitted'
  return 'ambiguous'
}

// Specific campus subject shared by the counter and the requests tab.
// A bare "طلب" or "تذكرة" cannot identify a navigation destination.
export function mentionsCampusRequests(text:string):boolean{
  return /(?:طلب(?:ات)?|بلاغ(?:ات)?|تذكره|تذاكر)\s+(?:ال)?مقر(?!\p{L})/u.test(normalize(text))
}

export function campusAdminPeriod(question:string){
  const q=normalize(question)
  const today=/(?:^|\s)(?:اليوم|اليووم|هاليوم|باليوم|بهاليوم|واليوم)(?=\s|[؟?,،.!]|$)/.test(q)
  const anotherPeriod=/(?:^|\s)(?:امس|امبارح|البارح|غدا|بكره|الشهر|الاسبوع|السنه|العام)(?=\s|[؟?,،.!]|$)|من (?:اول|بداي[هة]|[٠-٩0-9])|(?:منذ|خلال|بين)\s|[٠-٩0-9]{1,2}[-/][٠-٩0-9]{1,2}/.test(q)
  // "Until today" and partial-day ranges do not mean the whole civil day.
  const narrowTime=/(?:^|\s)(?:لليوم|لهاليوم|حت[ىي] اليوم|لحد اليوم|لغايه اليوم|لحد هلا|من الصبح|الصبح|الصباح|المساء|الليل|صباح|صباحا|مساء|مساءا|الظهر|بعد الظهر|قبل الظهر|العصر|الفجر|الساع[هة])(?=\s|[؟?,،.!]|$)|اليوم\s+(?:بعد|قبل|من|لحد)\s+(?!سداد|دفع|تسويه|اعتماد)|(?:^|\s)اخر\s+(?:[٠-٩0-9]+\s+)?(?:دقيق|ساع|يوم|اسبوع|شهر)/.test(q)
  if(anotherPeriod||narrowTime)return 'unsupported'
  if(today)return 'today'
  return /(?:^|\s)(?:الان|حاليا|هسا|هلا|اجمالي|بالمجمل)(?=\s|[؟?,،.!]|$)/.test(q)?'current':undefined
}

export function campusAdminCountFields(question:string):CampusAdminField[]{
  const q=normalize(question)
  const fields:CampusAdminField[]=[]
  if(campusStaffUnsupportedNegation(q))return fields
  if(!/كم|قديش|عدد|اجمالي|مجموع|احص|تقرير|ملخص|شو (?:عندنا|عندي|في)|مؤشرات/.test(q))return fields
  if(/مرفوض|ملغي|منتهي|تمت مراجع|تم اعتماده|مغلق/.test(q)&&!pending.test(q))return fields
  // Today means the civil day in Gaza, not the present queue. Dates other
  // than today (or an unsupported intersection) must not fall through to
  // an all-time count. Return exactly one typed daily field per clause.
  const period=campusAdminPeriod(q)
  if(period==='unsupported')return fields
  const today=period==='today'
  if(/(?:عملي(?:ه|ات)|دفع(?:ه|ات))\s+(?:(?:ال)?دفع\s+)?(?:ال)?(?:مدفوع|مسدد)/.test(q)){
    fields.push(today?'paymentsSettledToday':'paidTransactions')
    if(today)return fields
  }
  // These counters are platform-wide; do not silently answer a program-
  // or country-scoped admission count with the platform total.
  const afterAdmissionSubject=q.match(/(?:طلب(?:ات)?|التحاق|قبول|تسجيل)(?:\s|$)([\s\S]*)/)?.[1]??''
  const specificAdmissionScope=/ماجستير|دكتوراه|دبلوم|تخصص|برنامج/.test(q) ||
    /(?:^|\s)من\s+\S/.test(afterAdmissionSubject)
  if(today){
    if(specificAdmissionScope)return fields
    if(!/طلب|التحاق|قبول|تسجيل/.test(q)||/تمديد|استرداد|تقسيط|اعفاء|تذكر[هة]|دعم|اعتراض|التماس|حجز|توصي[هة]|بحث|محاضر[هة]/.test(q))return fields
    if(admissionDecisionVerb.test(q))return fields
    const documentEvent=dailyDocumentEvent(q)
    if(documentEvent==='resubmitted')return ['resubmittedDocumentsToday']
    if(/مراجعه|جاهز/.test(q)&&/رسم|رسوم|سداد|دفع|تسويه|اعفا/.test(q)&&!/خدم/.test(q)){
      if(/قبل\s|غير (?:مدفوع|مسدد)|بدون|بلا/.test(q)||!/(?:بعد|مدفوع|مسدد|تسويه|سوي|تم (?:سداد|دفع)|معف[ىي])/.test(q))return fields
      return ['admissionsReviewReadyAfterFeeToday']
    }
    if(documentEvent==='ambiguous')return fields
    // No mapping from a dated pending/processed/rejected/paid count to
    // submitted-today unless the dedicated lifecycle source supports it.
    if(pending.test(q)||admissionDecisionVerb.test(q)||/رسم|رسوم|مدفوع|مسدد|سداد|دفع|منح|اعفا|خصم|بدون|بلا|مقبول|مرفوض|ملغي|تم اعتماد|تمت مراجع|جاهز|ناقص|استبدال/.test(q))return fields
    // Both noun and verb identify admissions. Do not match التحقق.
    const admission=/التحاق|التحق(?!\p{L})|قبول|تسجيل/u.test(q)
    if(/خدم/.test(q))return admission?['submittedApplicationsToday']:['submittedServicesToday']
    if(admission)return ['submittedAdmissionsToday']
    return ['submittedApplicationsToday']
  }
  const add=(field:CampusAdminField,subject:RegExp,state:RegExp)=>{if(subject.test(q)&&state.test(q))fields.push(field)}
  // A generic overview cannot select many unrelated official queues.
  if(/ملخص عام|مؤشرات المنصه|تقرير عام/.test(q))return []
  add('activeStudents',/طلاب|طالب|طلبه/,active)
  add('activeSupervisors',/مشرف/,active)
  add('graduatedEnrollments',/تسجيل|طلاب|طالب|طلبه/,closed)
  add('openPrograms',/برامج|برنامج/,open)
  if(!specificAdmissionScope&&!admissionDecisionVerb.test(q)&&!documentResubmission.test(q))add('pendingAdmissions',/قبول|التحاق|تسجيل/,pending)
  // A plain current administrative admission-queue question may use the
  // official pending count with its explicit label, never a historical total.
  // If the speaker asks for a completed, dated, or otherwise qualified
  // lifecycle state, require the matching field instead of this default.
  const generalAdmissionQueue=/طلب(?:ات)?\s+(?:ال)?(?:التحاق|تحاق|قبول|تسجيل)/.test(q)
  const explicitOtherAdmissionState=/اجمالي|مجموع|كل الطلبات|منذ|وصل|مقدم|تم تقديم|انقدم|سجل|سداد|رسم|رسوم|دفع|مدفوع|مسدد|جاهز|مقبول|مرفوض|ملغي|مكتمل|منتهي|استبدال|تبديل|ناقص|انسحب|سحب|منح|اعفا|خصم|بدون|بلا|(?:^|\s)(?:رفض|رفضت|قبل|قبلت|اعتمد|اعتمدت|الغي)(?=\s|[؟?,،.!]|$)/.test(q)
  if(generalAdmissionQueue&&!specificAdmissionScope&&!admissionDecisionVerb.test(q)&&!documentResubmission.test(q)&&!explicitOtherAdmissionState&&!/خدم|استرداد|تمديد|اعتراض|التماس|بحث|دعم/.test(q)&&!fields.includes('pendingAdmissions'))fields.push('pendingAdmissions')
  add('documentsNeedReplacement',/وثائق|وثيق[هة]|مرفق|مستند|ورق|ملف(?:ات)?/,/استبدال|تبديل|ناقص/)
  add('unassignedHumanAdmissions',/مشرف/,/بلا|بدون|غير معين|ما تعين|لم يعين/)
  add('unpaidInvoices',/فاتور|فواتير/,unpaid)
  add('pendingPaymentProofs',/اثبات (?:دفع|سداد)|اثباتات (?:الدفع|السداد)/,pending)
  add('verifiedWaiversPendingApproval',/اعفا/,/اعتماد|بانتظار|معلق/)
  add('pendingRefundRequests',/استرداد|ارجاع رسوم/,pending)
  if(pending.test(q))add('pendingInstallmentAppeals',/التماس|اعتراض/,/تقسيط|قسط|اقساط/)
  add('pendingExtensionRequests',/تمديد|تجديد/,pending)
  if(pending.test(q))add('pendingReopenAppeals',/التماس|اعتراض/,/اعاده فتح/)
  if(pending.test(q))add('pendingUnitGradeReviews',/مراجع|اعتراض|التماس/,/(?:درج[هة]|نتيج[هة]|علام[هة]) (?:امتحان )?(?:ال)?وحد/)
  if(pending.test(q))add('pendingFinalGradeReviews',/مراجع|اعتراض|التماس/,/(?:نتيج[هة]|درج[هة]|علام[هة]) (?:امتحان )?(?:ال)?فصل/)
  add('submittedLearningPlans',/خط[هة] تعلم|خطط (?:ال)?تعلم/,/مسلم|مقدم|بانتظار|معلق/)
  add('collectingCohorts',/دفعات|دفعه|افواج|فوج/,/تجميع|انتظار/)
  add('activeThesisSubmissions',/رسائل? تخرج|بحث تخرج|بحوث تخرج/,active)
  add('pendingResearchSubmissions',/بحوث|ابحاث|بحث علمي/,pending)
  add('openCampusTickets',/تذكر[هة]|تذاكر|بلاغات|طلبات الدعم/,open)
  add('activeCampusVisitors',/حاضر|حضور|زوار/,/الان|حالي|مقر|هسا|هلا/)
  if(active.test(q)||open.test(q))add('activeDirectorBookings',/حجز|حجوزات/,/مدير|الدكتور محمد/)
  add('pendingDirectorRecommendations',/توصي[هة]|توصيات/,pending)
  return [...new Set(fields)]
}
