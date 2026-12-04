// Read-only presentation: the server remains the sole authority for transitions.
export type JourneyState = 'DONE' | 'CURRENT' | 'BLOCKED' | 'ATTENTION' | 'HISTORICAL'
export type JourneyStage = { id: string; title: string; state: JourneyState; detail: string }
type JourneyFacts = {
  admissionStatus?: string | null
  enrollmentStatus?: string | null
  gate?: { open: boolean; reasons: string[] } | null
  titleRequest?: { status: string; adminNote?: string | null } | null
  titleScopeClear?: boolean
  deadlineExpired?: boolean
  thesis?: {
    status: string
    title?: string | null
    downloadUrl?: string | null
    fileVersion?: number
    revisionRequestedVersion?: number | null
    supervisorReadyVersion?: number | null
    extractionStatus?: string | null
    extractionError?: string | null
    defenseDate?: string | null
    defenseStatus?: string | null
    defenseSessions?: { state: string; outcomeDecisions?: {kind:string}[] }[]
    defenseCompletedAt?: string | null
    passed?: boolean | null
  } | null
}

// A missing historical committee verdict is not a failed verdict.
export function thesisResultLabel(passed?: boolean | null): string {
  return passed === true ? 'النتيجة: ناجح — مبارك!' :
    passed === false ? 'النتيجة: لم يجتز — راجع ملاحظات اللجنة أعلاه' :
    'النتيجة: قرار الاجتياز غير محدد — راجع الإدارة'
}

export function deriveThesisJourney(facts: JourneyFacts): JourneyStage[] {
  const t = facts.thesis
  const status = t?.status || ''
  const final = ['SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED'].includes(status)
  const result = status === 'RESULT_APPROVED'
  const scheduled = status === 'SCHEDULED' || result
  const outcome = t?.defenseSessions?.[0]?.outcomeDecisions?.at(-1)?.kind
  const pendingOutcome = ['CONDITIONAL_PASS','REVISION_REQUIRED','REDEFENSE_REQUIRED'].includes(outcome || '')
  const inactiveDefense = ['CANCELLED','POSTPONED'].includes(t?.defenseSessions?.[0]?.state || '')
  const planApproved = ['PLAN_APPROVED', 'FINAL_NEEDS_REVISION', 'SUBMITTED', 'SCHEDULED', 'RESULT_APPROVED'].includes(status)
  const titleApproved = facts.titleRequest?.status === 'APPROVED'
  const open = facts.gate?.open === true
  const titleOpen = open && facts.titleScopeClear !== false
  const file = Boolean(t?.downloadUrl)
  const freshFile = file && (t?.revisionRequestedVersion == null || (t?.fileVersion ?? 0) > t.revisionRequestedVersion)
  const ready = file && t?.extractionStatus === 'READY'
  const reviewed = ready && typeof t?.fileVersion === 'number' && t.fileVersion > 0 && t.supervisorReadyVersion === t.fileVersion
  const completedAttempt = t?.defenseSessions?.[0]?.state === 'COMPLETED'
  const completeDefense = completedAttempt || (t?.defenseStatus === 'COMPLETED' && Boolean(t.defenseCompletedAt))
  const pendingInstruction = outcome === 'CONDITIONAL_PASS'
    ? 'اكتملت المحاولة السابقة؛ قدّم النسخة المعدلة لاعتماد اللجنة، ولا يلزم موعد جديد لإقرار الاجتياز المشروط.'
    : outcome === 'REVISION_REQUIRED'
      ? 'اكتملت المحاولة السابقة؛ استكمل تعديل البحث واعتماد جاهزيته ثم أعد المناقشة.'
      : 'اكتملت المحاولة السابقة؛ بانتظار تحديد موعد إعادة المناقشة.'
  const stages: JourneyStage[] = []
  const add = (id: string, title: string, state: JourneyState, detail: string) => stages.push({ id, title, state, detail })
  add('eligibility', 'التأهل الأكاديمي', open ? 'DONE' : t ? 'HISTORICAL' : 'BLOCKED',
    open ? 'تحققت شروط فتح المسار حسب القواعد الأكاديمية.' : facts.gate?.reasons?.join('؛ ') || 'تنتظر تحقق شروط التسجيل واعتماد النتائج.')
  add('title', 'اختيار عنوان البحث', facts.titleRequest || t?.title ? 'DONE' : titleOpen ? 'CURRENT' : 'BLOCKED',
    facts.titleRequest || t?.title ? 'يوجد عنوان مسجل.' : facts.titleScopeClear === false ? 'يلزم تحديد نطاق التسجيل لدى الإدارة.' : 'اختر عنوانًا من البنك أو اقترح عنوانًا للاعتماد.')
  add('titleApproval', 'اعتماد العنوان', titleApproved ? 'DONE' : facts.titleRequest?.status === 'PENDING' ? 'CURRENT' :
    ['REJECTED', 'NEEDS_REVISION'].includes(facts.titleRequest?.status || '') ? 'ATTENTION' : t?.title ? 'HISTORICAL' : 'BLOCKED',
    titleApproved ? 'العنوان معتمد رسميًا.' : facts.titleRequest?.adminNote || (facts.titleRequest?.status === 'PENDING' ?
      'بانتظار قرار اعتماد العنوان.' : t?.title ? 'عنوان محفوظ سابقًا؛ لا يفترض وجود قرار اعتماد مستقل.' : 'يلزم تقديم مقترح عنوان أولًا.'))
  add('plan', 'إعداد خطة البحث واعتمادها', planApproved ? 'DONE' : status === 'PLAN_SUBMITTED' ? 'CURRENT' :
    ['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(status) ? 'ATTENTION' : open && titleApproved ? 'CURRENT' : 'BLOCKED',
    planApproved ? 'الخطة معتمدة بحسب حالة البحث.' : status === 'PLAN_SUBMITTED' ? 'تنتظر مراجعة الخطة.' :
      ['PLAN_NEEDS_REVISION', 'NEEDS_REVISION'].includes(status) ? 'راجع الملاحظات وقدّم الخطة المعدلة.' : 'أعد الخطة بعد اعتماد العنوان.')
  add('preparation', 'إعداد البحث والملف', freshFile ? 'DONE' : planApproved && open && !scheduled ? 'CURRENT' : scheduled ? 'HISTORICAL' : 'BLOCKED',
    freshFile ? 'توجد نسخة مرفوعة لهذا التسجيل.' : status === 'FINAL_NEEDS_REVISION' ? 'ارفع نسخة أحدث تستجيب للملاحظات.' : 'أكمل البحث ثم ارفع ملف PDF أو DOCX بعد اعتماد الخطة.')
  add('submission', 'تسليم النسخة النهائية', final ? file ? 'DONE' : 'HISTORICAL' :
    status === 'FINAL_NEEDS_REVISION' || (planApproved && facts.deadlineExpired) ? 'ATTENTION' : planApproved && open ? 'CURRENT' : 'BLOCKED',
    final ? file ? 'سُجل التسليم النهائي.' : 'سجل تسليم سابق بلا ملف متاح للتحقق هنا.' :
    facts.deadlineExpired ? 'انتهت المهلة؛ اطلب تمديدًا وانتظر اعتماده.' :
    status === 'FINAL_NEEDS_REVISION' ? 'يلزم تسليم النسخة المعدلة رسميًا.' : 'ارفع الملف ثم أكد التسليم النهائي.')
  add('analysis', 'قراءة الملف والتحليل العلمي', ready ? 'DONE' : t?.extractionStatus === 'FAILED' ? 'ATTENTION' :
    file && ['UPLOADED', 'EXTRACTING', 'ANALYZING'].includes(t?.extractionStatus || '') ? 'CURRENT' : scheduled ? 'HISTORICAL' : 'BLOCKED',
    ready ? 'التقرير مكتمل بحسب حالة المعالجة.' : t?.extractionStatus === 'FAILED' ? t.extractionError || 'لم تكتمل المعالجة؛ راجع حالة التقرير.' :
    file && !scheduled ? 'المعالجة مرتبطة بالنسخة المرفوعة وتستمر في الخلفية.' : 'لا توجد قراءة مكتملة موثقة للنسخة الحالية.')
  add('review', 'اعتماد الجاهزية للمناقشة', reviewed ? 'DONE' : scheduled ? 'HISTORICAL' :
    status === 'SUBMITTED' && ready ? 'CURRENT' : status === 'FINAL_NEEDS_REVISION' ? 'ATTENTION' : 'BLOCKED',
    reviewed ? 'اعتمد المراجع جاهزية النسخة الحالية.' : scheduled ? 'توجد جدولة أو نتيجة سابقة؛ لا نؤكد اعتماد نسخة بلا سجل مطابق.' :
      status === 'FINAL_NEEDS_REVISION' ? 'استكمل التعديلات المطلوبة.' : 'يلزم تسليم البحث واكتمال التحليل ومراجعة بشرية.')
  add('schedule', 'جدولة المناقشة', pendingOutcome && completedAttempt ? outcome === 'CONDITIONAL_PASS' ? 'DONE' : 'ATTENTION' : inactiveDefense ? 'ATTENTION' : scheduled && t?.defenseDate ? 'DONE' : result ? 'HISTORICAL' :
    status === 'SUBMITTED' && reviewed ? 'CURRENT' : 'BLOCKED',
    pendingOutcome && completedAttempt ? pendingInstruction : inactiveDefense ? 'لا يوجد موعد نافذ؛ تحدد الإدارة موعداً جديداً بعد الإلغاء أو التأجيل.' : scheduled && t?.defenseDate ? 'تم تحديد موعد المناقشة.' : 'تحدد الإدارة الموعد والطريقة واللجنة بعد اعتماد الجاهزية.')
  add('defense', 'تنفيذ المناقشة', completeDefense ? 'DONE' : result ? 'HISTORICAL' :
    t?.defenseStatus === 'NEEDS_REVIEW' ? 'ATTENTION' : status === 'SCHEDULED' && t?.defenseDate ? 'CURRENT' : 'BLOCKED',
    completeDefense ? pendingOutcome ? pendingInstruction : 'اكتملت الجلسة وفق السجل.' : t?.defenseStatus === 'NEEDS_REVIEW' ? 'تحتاج الجلسة مراجعة اللجنة البشرية.' :
    result ? 'توجد نتيجة تاريخية؛ تفاصيل اكتمال الجلسة غير موثقة هنا.' :
    'تنعقد المناقشة حسب الموعد والطريقة المعتمدة؛ الذكاء ليس شرطًا لاكتمال الدرجة البشرية.')
  add('result', 'اعتماد النتيجة النهائية', pendingOutcome ? 'ATTENTION' : result ? t?.passed === true ? 'DONE' : 'ATTENTION' : completeDefense ? 'CURRENT' : 'BLOCKED',
    pendingOutcome ? pendingInstruction + ' لم تعتمد نتيجة نهائية بعد.' : result ? t?.passed === false ? 'تم تسجيل عدم الاجتياز؛ راجع الإدارة لمعرفة الإجراء التالي.' :
      t?.passed === true ? 'النتيجة المعتمدة: مجتاز.' : 'تم اعتماد نتيجة؛ قرار الاجتياز غير محدد.' : 'تعتمد الإدارة نتيجة اللجنة بعد اكتمال المناقشة.')
  const certified = facts.admissionStatus === 'CERTIFIED'
  add('graduation', 'معاملة التخرج والشهادة', certified ? 'DONE' : result && t?.passed === true ? 'CURRENT' : 'BLOCKED',
    certified ? 'حالة القبول تشير إلى إصدار الشهادة.' : result && t?.passed === true ?
      facts.enrollmentStatus === 'COMPLETED' ? 'التسجيل مكتمل؛ راجع الشهادة وحالة المصادقة.' :
      'يُراجع التراكمي النهائي والرسوم والمصادقة؛ نجاح البحث لا يعني إصدار الشهادة تلقائيًا.' : 'بانتظار استكمال شروط التخرج والقرار الأكاديمي النهائي.')
  return stages
}
