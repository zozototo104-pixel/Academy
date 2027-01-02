// Single registry for Haris's staff data map (2026-12-22): every campus
// employee/station, its specialty, the official data source it reads, how
// the signed-in account binds to that data, and where an out-of-specialty
// question is directed. Readers themselves stay where they already live;
// this map only names ownership so planning, referral and tests cannot
// drift apart. Human-readable twin: خريطة-بيانات-موظفي-المقر-الكاملة.md.

import type {CampusLanguageSymbol} from './campus-semantic-language'
import type {CampusToolName} from './campus-agent'

export type CampusDeskId =
  | 'reception' | 'admissions-officer' | 'finance-scholarships'
  | 'academic-supervisor' | 'advisor' | 'lecturer' | 'exams-appeals'
  | 'research' | 'administration' | 'support' | 'library' | 'director-office'

export type CampusStaffDataEntry = {
  desk: CampusDeskId
  roleAr: string
  specialtyAr: string
  /** Tool names this desk owns; every campus tool has exactly one owner. */
  tools: readonly string[]
  /** Official reader module(s) that supply the facts. */
  source: string
  /** Prisma models the reader binds to the account. */
  models: readonly string[]
  /** How the account binds automatically on entry. */
  accountBindingAr: string
  /** Actions allowed at this desk (through the platform service itself). */
  actionsAr: string
}

export const CAMPUS_STAFF_DATA_MAP: readonly CampusStaffDataEntry[] = [
  { desk: 'reception', roleAr: 'مسؤولة الاستقبال',
    specialtyAr: 'الإرشاد وتوجيه الشخص للمكتب المتخصص وأجندة اليوم',
    tools: ['today.tasks', 'account.context'],
    source: 'campus-context.ts + campus-today*.ts',
    models: ['User', 'Session', 'AdmissionApplication', 'Enrollment', 'Notification'],
    accountBindingAr: 'الهوية والصفة بكل برنامج من الجلسة الموثقة؛ الزائر بلا حساب يبقى زائرًا',
    actionsAr: 'إرشاد ومشي وفتح وجهة المكتب؛ لا تنفيذ مالي أو أكاديمي' },
  { desk: 'admissions-officer', roleAr: 'مسؤولة القبول والتسجيل',
    specialtyAr: 'البرامج وشروط القبول والوثائق ونمط الدراسة وحالة الطلب',
    tools: ['admissions.status', 'admissions.cohort_launch', 'programs.catalog', 'admissions.application_help'],
    source: 'campus-admission-facts.ts + campus-catalog-facts.ts + campus-context.ts',
    models: ['AdmissionApplication', 'AdmissionDocument', 'LearningWaitingRegistration', 'Program'],
    accountBindingAr: 'الطلب بـuserId وprogramId؛ الزائر يرى الكتالوج العام فقط',
    actionsAr: 'بدء/إكمال طلب ورفع وثيقة عبر خدمة المنصة؛ لا قبول نهائي من المقر' },
  { desk: 'finance-scholarships', roleAr: 'مسؤولة الدفع والمنح',
    specialtyAr: 'الفواتير وخطة الرسوم وإثباتات الدفع والتقسيط والمنح والإعفاءات',
    tools: ['finance.invoices', 'finance.installments', 'scholarships.offers', 'scholarships.status'],
    source: 'campus-finance-facts.ts + campus-installment-facts.ts + campus-scholarship-facts.ts',
    models: ['Payment', 'PaymentProof', 'TuitionInstallmentAppeal', 'ScholarshipDefinition', 'ScholarshipGrantOperation', 'ScholarshipWaitlistEntry'],
    accountBindingAr: 'بـuserId وadmissionId وenrollmentId وprogramId؛ خطة المنتظر تُقرأ حتى بلا فواتير',
    actionsAr: 'رفع إثبات دفع وطلب تقسيط عبر المنصة؛ المال لا يتحرك داخلها والتأكيد للإدارة' },
  { desk: 'academic-supervisor', roleAr: 'المشرفة الأكاديمية',
    specialtyAr: 'تقدم الدراسة والوحدات والواجبات ومهلة الفصل والانتقال للفصل الثاني',
    tools: ['program.progress', 'program.units', 'assignments.list','training.plan'],
    source: 'campus-study-facts.ts + campus-assignment-facts.ts + campus-study-plan.ts',
    models: ['Enrollment', 'Unit', 'ProgramAssignment', 'AssignmentSubmission', 'EnrollmentSemesterState'],
    accountBindingAr: 'بـuserId وprogramId المختار؛ تعدد البرامج يُفصل لكل برنامج',
    actionsAr: 'فتح وحدة/واجب وتسليم عبر المنصة وينسجل؛ لا اعتماد نتيجة' },
  { desk: 'exams-appeals', roleAr: 'مسؤولة الامتحانات والالتماسات',
    specialtyAr: 'الامتحانات والمحاولات والدرجات وأهلية الالتماس وإعادة الفتح وتمديد الفصل',
    tools: ['exams.list', 'exams.attempts', 'exams.appeal_eligibility', 'reviews.status','academic-record.transcript'],
    source: 'campus-context.ts (exam facts) + campus-review-facts.ts + official transcript route',
    models: ['Exam', 'ExamAttempt', 'ProgramExam', 'ProgramExamAttempt', 'ReopenAppeal', 'ProgramExtensionRequest', 'MercyRequest', 'ExceptionalReview', 'EnrollmentSemesterState'],
    accountBindingAr: 'المحاولة والالتماس بـuserId وenrollmentId وprogramId وunitId',
    actionsAr: 'بدء/استئناف امتحان بضغطة صريحة وتقديم التماس عبر المنصة؛ فحص الإتاحة قراءة فقط' },
  { desk: 'advisor', roleAr: 'مكتب مشرف البرنامج',
    specialtyAr: 'تعيين المشرف ومراسلته وطلب لقاء وملاحظات الإشراف وتقييماته',
    tools: ['supervisor.notes', 'supervisor.students', 'meetings.schedule'],
    source: 'campus-supervision-facts.ts + campus-supervisor-facts.ts + campus-meeting-facts.ts',
    models: ['AdmissionApplication', 'SupervisorChannelMessage', 'SupervisorAssessment', 'StudentFollowUpLog', 'AdminMeeting'],
    accountBindingAr: 'الطالب يرى مشرفه هو؛ المشرف يرى طلابه المعيّنين فقط',
    actionsAr: 'مراسلة وحجز لقاء عبر المنصة؛ لا وعد برد أو موعد بلا سجل' },
  { desk: 'lecturer', roleAr: 'مكتب المحاضِرة',
    specialtyAr: 'مواعيد المحاضرات والدفعة والحضور وشرح الدروس',
    tools: ['lectures.schedule'],
    source: 'campus-lecture-facts.ts',
    models: ['LectureSeries', 'LectureSession', 'LectureAttendance', 'Unit', 'Book'],
    accountBindingAr: 'ببرنامج الشخص ودفعته؛ الحضور بـuserId',
    actionsAr: 'مقعد/دخول محاضرة عبر المنصة؛ الحضور الرسمي بتأكيد المحاضر أو الإدارة' },
  { desk: 'research', roleAr: 'مسؤولة البحوث والشهادات',
    specialtyAr: 'الرسالة والمناقشة وبرنامج الباحث والشهادات والتحقق منها',
    tools: ['thesis.status', 'certificates.status'],
    source: 'campus-thesis-facts.ts + campus-certificate-facts.ts',
    models: ['ThesisSubmission', 'AcademicResearcherProfile', 'AcademicResearchSubmission', 'Certificate', 'GraduationRequest'],
    accountBindingAr: 'بـuserId وadmissionId وenrollmentId؛ التحقق العام برقم الشهادة التسلسلي فقط',
    actionsAr: 'متابعة ورفع عبر المنصة؛ لا إصدار شهادة من الحوار' },
  { desk: 'administration', roleAr: 'مسؤولة الإدارة',
    specialtyAr: 'التصعيد والقرارات ومعاملات المنصة التشغيلية',
    tools: ['admin.transactions'],
    source: 'campus-admin-facts.ts',
    models: ['AdmissionApplication', 'Payment', 'ReopenAppeal', 'HumanHandoffRequest', 'CampusPresence'],
    accountBindingAr: 'الإدارة بصلاحيتها؛ غير الإدارة لا يرى معاملات المنصة ولا بيانات غيره',
    actionsAr: 'متابعة وتصعيد وتسجيل طلب مراجعة بشرية؛ لا قرار يُدّعى بلا سجل' },
  { desk: 'support', roleAr: 'مسؤولة الدعم الفني',
    specialtyAr: 'الدخول وتأكيد البريد وكلمة المرور والأعطال وطلبات الدعم',
    tools: ['support.status', 'support.access_help'],
    source: 'campus-support-facts.ts',
    models: ['User', 'HumanHandoffRequest', 'CampusTicketReply', 'ContactMessage'],
    accountBindingAr: 'طلب الدعم بـrequesterId؛ الزائر رسالة تواصل بلا بيانات حساب',
    actionsAr: 'إرشاد آمن وطلب مراجعة بشرية؛ لا كلمة سر أو مفتاح بالحوار أبدًا' },
  { desk: 'library', roleAr: 'المكتبة العامة',
    specialtyAr: 'كتب ووحدات وأدلة مصرحة للشخص والبحث وشرح مادة مصرحة',
    tools: ['library.search', 'library.explain'],
    source: 'campus-library-facts.ts',
    models: ['Book', 'Unit', 'ProgramStudyGuide'],
    accountBindingAr: 'الاستحقاق من برنامج الشخص وحالته؛ المحتوى المقيد محجوب عن غير المستحق',
    actionsAr: 'قراءة وشرح داخل المقر؛ لا بيع أو إعارة' },
  { desk: 'director-office', roleAr: 'مكتب الدكتور محمد — مدير الأكاديمية',
    specialtyAr: 'القضايا المستعصية الموثقة بعد قرار سابق فقط',
    tools: ['director.case'],
    source: 'campus-director-read.ts + campus-director-eligibility.ts',
    models: ['ReopenAppeal', 'TuitionInstallmentAppeal', 'CampusDirectorBooking', 'CampusDirectorRecommendation'],
    accountBindingAr: 'صاحب القضية وحده؛ شخص واحد بالمقابلة والباقي انتظار أو موعد',
    actionsAr: 'طلب/حجز مقابلة عند توفرها؛ توصية فقط والاعتماد لحارس والتنفيذ بعده' },
]

/** Stations without their own speaking employee: data comes from the owner. */
export const CAMPUS_STATION_OWNERS: Readonly<Record<string, CampusDeskId>> = {
  'lecture-hall': 'lecturer',
  practice: 'academic-supervisor',
  'research-centre': 'research',
  meetings: 'advisor',
  career: 'admissions-officer',
  graduation: 'research',
  alumni: 'research',
  international: 'admissions-officer',
  lounge: 'reception',
  'study-hall': 'academic-supervisor',
}

/** Candidate-read policy for the staff card, not authorization.
 * Every official reader still validates the live session and record.
 * Explicit operations (exam references, library searches, procedures,
 * agendas and the director's case) must never be guessed by a default
 * card read. Public catalogue and authenticated role sources are distinct.
 */
type DefaultReaderScope = 'public'|'student'|'verified-account'|'supervisor'|'admin'|'review-role'|'explicit'
export const CAMPUS_CARD_READER_SCOPES: Readonly<Record<string,DefaultReaderScope>> = {
  'account.context':'public',
  'today.tasks':'explicit',
  'programs.catalog':'public',
  'admissions.application_help':'explicit',
  'admissions.status':'student',
  'admissions.cohort_launch':'student',
  'finance.invoices':'student',
  'finance.installments':'student',
  'scholarships.offers':'public',
  'scholarships.status':'student',
  'program.progress':'student',
  'program.units':'student',
  'assignments.list':'student',
  'exams.list':'student',
  'exams.attempts':'explicit',
  'exams.appeal_eligibility':'explicit',
  'reviews.status':'review-role',
  'supervisor.notes':'student',
  'supervisor.students':'supervisor',
  'meetings.schedule':'verified-account',
  'lectures.schedule':'student',
  'thesis.status':'student',
  'certificates.status':'student',
  'admin.transactions':'admin',
  'support.status':'verified-account',
  'support.access_help':'explicit',
  'director.case':'explicit',
  'library.search':'explicit',
  'library.explain':'explicit',
  'training.plan':'explicit',
  'academic-record.transcript':'explicit',
}
export function staffCardAllowsCandidate(tool:string,role?:string|null):boolean {
  const scope=CAMPUS_CARD_READER_SCOPES[tool]
  if(scope==='public')return true
  if(scope==='student')return role==='STUDENT'
  if(scope==='supervisor')return role==='SUPERVISOR'
  if(scope==='admin')return role==='ADMIN'
  if(scope==='review-role')return role==='STUDENT'||role==='SUPERVISOR'||role==='ADMIN'
  if(scope==='verified-account')return role==='STUDENT'||role==='SUPERVISOR'||role==='ADMIN'||role==='VISITOR'
  return false
}

export const CAMPUS_SERVICE_FIELDS:Readonly<Record<CampusToolName,readonly CampusLanguageSymbol[]>>={
 'account.context':['ACCOUNT','STUDY','DURATION','TIME_COUNT','HUMAN','SELF_PACED'],
 'support.status':['SUPPORT'],'support.access_help':['ACCOUNT','PASSWORD','SUPPORT'],
 'programs.catalog':['STUDY','HUMAN','SELF_PACED'],'scholarships.offers':['SCHOLARSHIP'],
 'scholarships.status':['SCHOLARSHIP'],'admissions.application_help':['APPLICATION','DOCUMENT','STUDY','HUMAN','SELF_PACED'],
 'admissions.status':['APPLICATION','DOCUMENT'],'admissions.cohort_launch':['COHORT','BATCH_OR_PAYMENT','HUMAN','STUDY'],
 'finance.invoices':['INVOICE','FEE','SETTLEMENT','BATCH_OR_PAYMENT','PAYMENT_PROOF'],
 'finance.installments':['FEE','PLAN','INSTALLMENT','STUDY','SETTLEMENT'],
 'exams.list':['EXAM'],'exams.attempts':['EXAM','ATTEMPT'],'exams.appeal_eligibility':['EXAM','APPEAL'],
 'assignments.list':['ASSIGNMENT'],'program.units':['UNIT','STUDY'],'program.progress':['STUDY','UNIT'],
 'training.plan':['TRAINING','PLAN'],'lectures.schedule':['LECTURE'],'supervisor.notes':['SUPERVISION'],
 'thesis.status':['THESIS'],'certificates.status':['CERTIFICATE'],'meetings.schedule':['MEETING','SUPERVISION'],
 'library.search':['LIBRARY'],'library.explain':['LIBRARY','UNIT','STUDY'],
 'today.tasks':['AGENDA'],'admin.transactions':['ADMIN'],'supervisor.students':['SUPERVISION'],
 'reviews.status':['APPEAL'],'director.case':['ADMIN'],'academic-record.transcript':['GRADE'],
}

const ownerByTool = new Map<string, CampusStaffDataEntry>()
for (const entry of CAMPUS_STAFF_DATA_MAP)
  for (const tool of entry.tools) ownerByTool.set(tool, entry)

export function staffOwnerOfTool(tool: string): CampusStaffDataEntry | undefined {
  return ownerByTool.get(tool)
}

/**
 * Out-of-specialty referral: when the planned tools belong to another
 * desk, offer its office as an optional in-campus destination. A plan
 * identifies the owner, not whether the reader succeeded. Reception agenda and
 * account identity are cross-desk by design and never refer away.
 */
export function staffReferralFact(
  currentDesk: string, toolNames: readonly string[],
): { type: string; source: string; value: string } | undefined {
  const owners = [...new Map(toolNames
    .map(name => staffOwnerOfTool(name))
    .filter((entry): entry is CampusStaffDataEntry =>
      !!entry && entry.desk !== currentDesk && entry.desk !== 'reception')
    .map(entry => [entry.desk, entry])).values()]
  if (!owners.length) return undefined
  const names = owners.map(({ desk, roleAr }) =>
    desk === 'library' || roleAr.startsWith('مكتب ') ? roleAr : 'مكتب ' + roleAr).join(' و')
  return {
    type: 'staff_referral',
    source: 'official-staff-data-map',
    value: 'للمتابعة عند الحاجة، توجّه إلى ' + names + ' داخل المقر.',
  }
}
