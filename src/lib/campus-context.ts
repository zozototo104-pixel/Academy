import {campusEnrollmentProgramState,campusApplicationProgramState,campusOwnWaitingReservation} from './campus-account-program-state'
import {confirmedWaitingStart} from './campus-cohort-reservation'
import {campusStaffCountIntent,campusAdminCountFields} from './campus-admin-fields'
import {campusSupervisorCountFields} from './campus-supervisor-fields'
import {campusActorEmailDigest,campusSupervisorRosterDigest,type CampusReadBinding,type CampusBoundScope} from './campus-read-binding'
import { zonedTimeToUtc } from './lectures/recurrence'
import type { ScheduleEntry } from './campus-schedule'
import type { StudentExamFact } from './student-exam-summary'
import { directorMayOwnCase } from './campus-director-read'
import { accountMeetings } from './account-meetings'
import { bookingLabel, bookingStatus } from './campus-office'
import { paymentProofView, visibleOnStudentInvoiceList } from './payment-proof-view'
import { assignmentReminders, canRemindPayment, isExamDueToday, isLectureDueToday, type CampusTodayTask } from './campus-today'
import { asksTuitionInstallment } from './campus-intents'
import { isPrePlanHumanWaitingStatus } from './learning-waiting-registration'
import { assignedStaffFacts, staffSchedule, staffCertificates } from './campus-staff'
import { supervisorProgress } from './campus-supervisor-progress'
import { supervisorAppealScope } from './supervisor-appeal-scope'
import { cutoff } from './campus-presence'
import { getAcademicCohortScope, getCurrentCohortContentScope } from './cohort-curriculum-scope'
import { visibleStudyBooks } from './learning-material-policy'
import { visibleProgressUnits, unitProgress } from './unit-progress'
import { isStudyAdmission, pendingAdmissionStatuses } from './admission-stats'
import { parseStudentStudyMode, isHumanLecturerAdmission } from '@/lib/study-mode-choice'
import { resolveAdmissionRequiredDocuments } from '@/lib/admission-required-documents'
import { extractAdmissionDocumentReplacement } from '@/lib/admission-document-replacement'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { db } from '@/lib/db'
import { getSessionUserForStatus } from '@/lib/auth'
import { shouldRequireEmailVerification } from '@/lib/email-verification'
import { isVerifiedStudent, studentAdmissionOwnershipWhere, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { excludeTrainerPayments } from '@/lib/trainer-portal-scope'
import { isGenericAllSpecializationsProgram } from '@/lib/program-tracks'
import { ACADEMIC_RESEARCHER_SLUG, isAcademicResearchIntakeOpen } from '@/lib/academic-research'
import { canModifyEnrollmentStudy, canReadEnrollmentStudy, enrollmentArchiveMode, studyPeriodFields, OPEN_ENROLLMENT_STATUSES, WAITING_HUMAN_ENROLLMENT_STATUS } from '@/lib/enrollment-status'
import { getActiveLectureProgramIds } from '@/lib/lectures/access'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { countOccupiedSeats, scholarshipOrganizationEnabled } from '@/lib/scholarship-waitlist'
import { buildAssessmentPolicy, getAssessmentMaxAttempts } from '@/lib/assessment-attempt-policy'

export type CampusProgram = { cohortLaunch?: { status: 'approved'; startsAt: string } | { status: 'none' | 'ambiguous' }; officeAppointment?:ScheduleEntry; researchRequired?: boolean | null; state?: "pending"|"waiting"|"unpaid"|"rejected"|"active"|"GRADUATED"|"EXPIRED"; note?:string; uploadingDocuments?:boolean; study?:boolean; lectures?:boolean; humanSupervisor?:boolean; studyMode?:string; id: string; title: string; supervisor: string | null; applicantOnly?: boolean }
import { campusGrantPublicDetails } from '@/lib/campus-grants'

type CampusCard = { recordType?: 'semester-appeals'; ceremonyReceived?:boolean; completionId?:string; proofPending?:boolean; reading?:import('./campus-study-plan').Reading[]; work?:string[]; passed?:boolean; sessionId?:string; waiver?: 'REQUESTED' | 'VERIFIED'; desk: string; title: string; detail: string; label: string; href: string; programId?: string; startsAt?: string; endsAt?: string }
export type CampusContext = { personalMeetings?:ScheduleEntry[] | null; role?:string; supervisorDirectorAccess?:boolean; staffSummary?:string; staffFacts?:Record<string,string>; admin?: boolean; paidTransactions?: number; name: string | null; programs: CampusProgram[]; cards: CampusCard[]; grantStatus?: 'verified' | 'unverified' | 'disabled'; todayTasks?: CampusTodayTask[] }

export const applicationLabels: Record<string, string> = {
  UPLOADING_DOCUMENTS: 'رفع المستندات', AWAITING_FEE: 'بانتظار رسوم التقديم', UNDER_REVIEW: 'قيد الدراسة',
  DOCUMENTS_NEED_REPLACEMENT: 'مطلوب استبدال مستندات', AWAITING_TUITION: 'راجع تفاصيل القبول والرسوم',
  SUPERVISOR_ASSIGNED: 'تم تعيين مشرف', THESIS: 'إعداد بحث التخرج', SCHEDULED: 'مجدول للمناقشة',
  RESULT_APPROVED: 'تم اعتماد النتيجة', CERTIFIED: 'تم إصدار الشهادة', REJECTED: 'غير مقبول', PENDING: 'تم التقديم',
}

export async function readCampusPublicCards(): Promise<{ cards: CampusCard[]; grantStatus: 'verified' | 'unverified' | 'disabled' }> {
  const programs = await db.program.findMany({
    where: { active: true, registrationStatus: 'OPEN' },
    select: { id: true, slug: true, titleAr: true, titleEn: true, price: true, category: true, credentialType: true, active: true, registrationStatus: true, admissionRules: true },
    orderBy: [{ order: 'asc' }, { titleAr: 'asc' }],
  })
  // Mirror public catalogue exclusions. Expose published requirements without returning raw rules.
  const offers = programs.filter(p =>
    !isGenericAllSpecializationsProgram(p) && !p.slug.startsWith('qa-full-journey-') &&
    p.slug !== 'launch-quality-diagnostic-program' && !p.titleAr.startsWith('برنامج جودة رحلة كاملة QA') &&
    !p.titleEn?.startsWith('QA Full Journey Program') &&
    (p.slug !== ACADEMIC_RESEARCHER_SLUG || isAcademicResearchIntakeOpen(p))
  ).map(p => ({
    desk: p.slug === ACADEMIC_RESEARCHER_SLUG ? 'research' : 'admissions-officer',
    title: p.titleAr, programId: p.id, detail: [
      'التقديم مفتوح.',
      typeof p.price === 'number' && Number.isFinite(p.price) && p.price > 0
        ? 'الرسوم الدراسية الأساسية قبل الخصومات: ' + p.price.toFixed(2) + ' دولار.' : '',
      (() => {
        const { requiredDocs } = resolveAdmissionRequiredDocuments({ slug: p.slug, category: p.category, admissionRules: p.admissionRules })
        return requiredDocs.length ? 'الوثائق المطلوبة: ' + requiredDocs.map(doc => doc.label).join('، ') + '.' : ''
      })(),
      'راجع الشروط والتكلفة النهائية في نموذج الطلب.',
    ].filter(Boolean).join(' '),
    href: '/apply?program=' + encodeURIComponent(p.id), label: 'فتح طلب الالتحاق',
  }))
  const eligible = new Map(programs.filter(p =>
    offers.some(offer => offer.programId === p.id && offer.desk === 'admissions-officer') &&
    !['SERVICE', 'ACCREDITATION'].includes(p.category) && p.credentialType !== 'SERVICE',
  ).map(program => [program.id, program]))
  // A disabled feed cannot establish that the academy has no active grants.
  if (!scholarshipOrganizationEnabled()) return { cards: offers, grantStatus: 'disabled' }
  if (!eligible.size) return { cards: offers, grantStatus: 'verified' }

  const now = new Date()
  const grants: CampusCard[] = []
  let grantStatus: 'verified' | 'unverified' = 'verified'
  try {
    const campaigns = await db.scholarshipDefinition.findMany({
      where: {
        active: true, accreditationTypes: { isEmpty: true },
        AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gte: now } }] }],
        OR: [{ scope: 'GENERAL' }, { scope: 'PROGRAM', programs: { some: { programId: { in: [...eligible.keys()] } } } }],
      },
      select: { id: true, title: true, scope: true, coverage: true, valueMode: true, value: true,
        startsAt: true, endsAt: true, programs: { select: { programId: true, seats: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    for (const campaign of campaigns) {
      if (campaign.scope !== 'GENERAL' && campaign.scope !== 'PROGRAM') continue
      const targets = campaign.scope === 'GENERAL'
        ? [...eligible.keys()].map(programId => ({ programId, seats: null }))
        : campaign.programs
      for (const target of targets) {
        const program = eligible.get(target.programId)
        if (!program) continue
        let remaining: number | null = null
        if (target.seats != null) {
          try {
            const occupied = await countOccupiedSeats(db, campaign.id, target.programId)
            remaining = Math.max(0, target.seats - occupied)
          } catch {
            grantStatus = 'unverified'
            continue
          }
        }
        const details = campusGrantPublicDetails(campaign, { price: program.price, seats: target.seats, remaining })
        if (!details) { grantStatus = 'unverified'; continue }
        grants.push({
          desk: 'finance-scholarships', title: campaign.title, programId: program.id,
          label: remaining === 0 ? 'منحة ممتلئة' : 'مراجعة المنحة',
          href: '/apply?program=' + encodeURIComponent(program.id),
          startsAt: campaign.startsAt?.toISOString(),
          endsAt: campaign.endsAt?.toISOString(),
          detail: program.titleAr + ' · ' + details,
        })
      }
    }
  } catch {
    grantStatus = 'unverified'
  }
  return { cards: [...offers, ...grants], grantStatus }
}

const programLink = (id: string) => '/dashboard/program/' + encodeURIComponent(id)

// Voice/library facts come from the same settings + entitlement the pass UI
// reads, so a spoken answer can never quote a stale price or permission.
async function accessCards(user: { id: string; role: string; status: string; emailVerifiedAt?:Date|null } | null): Promise<CampusCard[]> {
  try {
    const { price, entitlement, automaticVoice, planRestriction } = await import('@/lib/campus-access')
    const cards: CampusCard[] = []
    for (const plan of ['voice', 'library'] as const) {
      const [offer, annual] = await Promise.all([price(plan), price(plan, true)])
      const restriction = user ? await planRestriction(user,plan) : null
      const held = user && !restriction ? await entitlement(user.id, plan).catch(() => null) : null
      const automatic = plan === 'voice' && automaticVoice(user)
      const until = held?.until ? ' حتى ' + new Date(held.until).toLocaleString('ar', { timeZone: 'Asia/Gaza' }) + ' بتوقيت غزة' : ''
      const priceText = offer ? (offer.cents / 100).toFixed(2) + ' دولار لمدة ' + offer.days + ' يوم' +
        (annual ? '، أو ' + (annual.cents / 100).toFixed(2) + ' دولار لمدة ' + annual.days + ' يوم' : '') + '، بلا تجديد تلقائي'
        : annual ? (annual.cents / 100).toFixed(2) + ' دولار لمدة ' + annual.days + ' يوم، بلا تجديد تلقائي' : 'البيع غير مفعّل حاليًا من الإدارة'
      const state = restriction ? restriction : automatic ? 'مفعّل مجانًا وتلقائيًا لحساب الإدارة مع كل الموظفين'
        : held?.enabled ? 'اشتراكك مفعّل' + until
        : held?.waiting ? 'تم السداد وينتظر تفعيل الإدارة لحسابك'
        : user ? 'غير مفعّل لحسابك حاليًا' : 'يحتاج حساب طالب مؤكدًا للشراء والتفعيل'
      cards.push({ desk: 'reception', title: plan === 'voice' ? 'الصوت الحي' : 'اشتراك المكتبة',
        detail: state + ' · ' + priceText + (plan === 'voice' ? ' · الصوت يحتاج تفعيل الإدارة حتى بعد السداد، والكتابة متاحة دائمًا' : ' · الاشتراك يفتح قراءة وتحميل الكتب المنشورة للمشتركين'),
        label: plan === 'voice' ? 'حالة الصوت الحي' : 'حالة اشتراك المكتبة', href: '/campus' })
    }
    return cards
  } catch { return [] }
}

// Catalogue dates are informational. A pending applicant's date must come
// from their own current reservation, never from another cohort in the catalogue.
async function modeCards(offers: CampusCard[], ownCohorts?: ReadonlyMap<string, Date | null>): Promise<CampusCard[]> {
  const eligibleOffers = offers.filter((o): o is CampusCard & { programId: string } => o.desk === 'admissions-officer' && !!o.programId)
  const ids = [...new Set(eligibleOffers.filter(o => !ownCohorts?.has(o.programId)).map(o => o.programId))]
  const cohorts = ids.length ? await Promise.resolve().then(() => db.learningCohort.findMany({
    where: { programId: { in: ids }, activatedAt: null,
      status: { in: ['COLLECTING', 'RECOMMENDED', 'SCHEDULE_APPROVED'] },
      plan: { status: 'APPROVED', teachingMode: { not: 'SELF_STUDY' }, program: { active: true },
        supervisor: { role: 'SUPERVISOR', status: 'ACTIVE' } } },
    select: { programId: true, title: true, status: true, minimumStudents: true, maximumStudents: true,
      planRevision: true, scheduledStartAt: true, activatedAt: true,
      plan: { select: { revision: true, deferredEnrollmentEnabled: true } },
      _count: { select: {
        waitingRegistrations: { where: { releasedAt: null, activatedAt: null } },
        members: { where: { releasedAt: null } },
      } } },
    orderBy: [{ scheduledStartAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  })).catch(() => null) : []
  const date = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeZone: 'Asia/Gaza' })
  return eligibleOffers.map(offer => {
    const personal = ownCohorts?.has(offer.programId)
    const matching = personal ? [] : (cohorts ?? []).filter(c => c.programId === offer.programId &&
      !c.activatedAt && c.planRevision === c.plan.revision)
    const approved = matching.find(c => c.status === 'SCHEDULE_APPROVED' && c.scheduledStartAt)
    const collecting = matching.find(c => c.status === 'COLLECTING' && c.plan.deferredEnrollmentEnabled &&
      !c._count.members && (c.maximumStudents == null || c._count.waitingRegistrations < c.maximumStudents))
    const start = personal ? ownCohorts?.get(offer.programId) : approved?.scheduledStartAt
    const cohort = approved ?? collecting ?? matching.find(c => c.status === 'RECOMMENDED' || c.status === 'COLLECTING')
    const seats = collecting?.maximumStudents != null
      ? 'المقاعد المتبقية في دفعة التجميع ' + (collecting.maximumStudents - collecting._count.waitingRegistrations) + ' من ' + collecting.maximumStudents
      : collecting?.minimumStudents != null ? 'الحد الأدنى للدفعة ' + collecting.minimumStudents + ' طالبًا' : ''
    return { desk: 'admissions-officer', programId: offer.programId, title: offer.title,
      detail: ['الدراسة الذاتية بالذكاء الاصطناعي تبدأ فورًا بلا انتظار، والمحاضر البشري ينتظر إطلاق الدفعة، وبنفس الرسوم والقواعد ولا تبديل بعد الاختيار إلا تحويل المنتظر مجانًا للذاتي قبل الإطلاق',
        personal ? (start ? 'تاريخ الإطلاق من حجزك الحالي' : 'لا يظهر موعد معتمد في طلبك الحالي')
          : cohort ? 'الدفعة الحالية «' + cohort.title + '»' + (approved ? ' بموعد معتمد' : cohort.status === 'RECOMMENDED' ? ' قيد مراجعة الموعد' : ' قيد التجميع')
          : cohorts === null ? 'تعذّر التحقق من جدول الدفعات' : 'لا دفعة بشرية مجمّعة معلنة حاليًا لهذا البرنامج',
        start ? 'موعد الدفعة ' + date.format(start) : '', seats].filter(Boolean).join(' · '),
      label: 'أنماط الدراسة والدفعة', href: offer.href }
  })
}

async function readPersonalMeetingSchedule(userId: string, now: Date, time: Intl.DateTimeFormat): Promise<ScheduleEntry[] | null> {
  const invites = await accountMeetings(userId, now).catch(() => null)
  return invites?.filter(({meeting}) => ['LIVE','SCHEDULED'].includes(meeting.effectiveStatus))
    .sort((a,b) => +a.meeting.startsAt - +b.meeting.startsAt)
    .map(({inviteId, meeting}) => ({
      kind: 'دعوة شخصية' as const, startsAt: meeting.startsAt.toISOString(),
      detail: [meeting.title, meeting.hostName, time.format(meeting.startsAt)+' بتوقيت غزة',
        meeting.joinOpen ? 'الدخول متاح الآن' : 'لم يفتح الدخول بعد'].filter(Boolean).join(' · '),
      label: (meeting.joinOpen ? 'دخول اللقاء · ' : 'تفاصيل اللقاء · ') + meeting.title,
      href: '/campus/meeting/claimed/'+encodeURIComponent(inviteId),
    })) ?? null
}

type CampusExamRead = { status: 'ok'; facts: StudentExamFact[] } | { status: 'unavailable' | 'not_accessible' | 'empty' | 'clarify' }

/** Server-only read. Never accepts a user, exam or unit ID from the browser/model. */
export async function readCampusExamFacts(programId: string,bound?:CampusBoundScope): Promise<CampusExamRead> {
  if (!programId) return { status: 'not_accessible' }
  let result: CampusExamRead = { status: 'not_accessible' }
  try {
    let binding:CampusReadBinding|undefined
    if(bound){
      const {verifyBoundTrainingScope}=await import('./campus-study-plan')
      const gate=await verifyBoundTrainingScope(bound,programId)
      if(gate!=='allowed')return {status:gate==='denied'?'not_accessible':gate}
      await readCampusContext(programId,true,false,"",false,undefined,read=>{result=read},actual=>{binding=actual})
      const captured=binding as CampusReadBinding|undefined
      if(!captured||captured.actorId!==bound.actorId||captured.role!==bound.role||
        bound.actorEmailDigest&&captured.actorEmailDigest!==bound.actorEmailDigest)return {status:'not_accessible'}
      const ids=captured.enrolled.filter(r=>r.programId===programId).map(r=>r.enrollmentId)
      if(ids.length!==1||ids[0]!==bound.enrollmentIds[0])return {status:'unavailable'}
      const fresh=await verifyBoundTrainingScope(bound,programId)
      if(fresh!=='allowed')return {status:fresh==='denied'?'not_accessible':fresh}
    }else await readCampusContext(programId, true, false, "", false, undefined, read => { result = read })
    return result
  } catch {
    return { status: 'unavailable' }
  }
}

export async function readCampusContext(selectedProgramId?: string, includeExams = false, includeAssignments = false, question = "", includePlan = false, today?: {userId:string;at:Date}, onExamRead?: (read: CampusExamRead) => void, onReadBinding?: (binding:CampusReadBinding)=>void, onViewer?: (id:string, role:string)=>void): Promise<CampusContext> {
  const wantsInstallments = asksTuitionInstallment(question)
  // Status-aware read: suspended accounts get their restricted identity
  // (name + DISABLED role, public cards only), never a visitor disguise.
  // A temporary session read failure is not a guest: let the campus error
  // boundary provide a retry instead of answering for the wrong audience.
  const [user, publicView] = await Promise.all([
    getSessionUserForStatus({ propagateLookupFailure: true }), readCampusPublicCards(),
  ])
  if (user?.status === "ACTIVE") onViewer?.(user.id, user.role)
  if (today && (!user || user.id !== today.userId || user.status !== 'ACTIVE' || !isVerifiedStudent(user))) throw Error('CAMPUS_TODAY_AUTH_CHANGED')
  // Internal request binding reuses this very session and the exact records
  // already selected below. It never appears in the returned CampusContext.
  const reportBinding=(role:string,enrolled:CampusReadBinding['enrolled']=[],admissions:CampusReadBinding['admissions']=[],certificates?:CampusReadBinding['certificates'],supervisorRosterDigest?:string,supervisorPrograms?:CampusReadBinding['supervisorPrograms'])=>{
    if(!onReadBinding)return
    onReadBinding({actorId:user?.id??null,...(user?.email?{actorEmailDigest:campusActorEmailDigest(user.email)}:{}),role,enrolled,admissions,...(certificates?{certificates}:{}),...(supervisorRosterDigest?{supervisorRosterDigest}:{}),...(supervisorPrograms?{supervisorPrograms}:{}),
      publicProgramIds:[...new Set(publicView.cards.filter(card=>card.label==='فتح طلب الالتحاق'&&!!card.programId).map(card=>card.programId!))]})
  }
  const todayTasks: CampusTodayTask[] = []
  if (user?.role === 'ADMIN' && user.status === 'ACTIVE') {
    // A typed staff count does not need the welcome dashboard and must
    // not fail when an unrelated queue is unavailable. Its route planner
    // binds the session and independently reads each requested field.
    if(onReadBinding&&(campusAdminCountFields(question).length||campusStaffCountIntent(question))){
      reportBinding(user.role)
      return {...publicView,role:user.role,admin:true,name:user.name,programs:[],staffFacts:{}}
    }
    // Match the dashboard and never substitute zero when the read fails.
    const paidTransactions = await db.payment.count({ where: { status: 'PAID', refundClaim: null } }).catch(() => undefined)
    const [requests, admissions, unpaid, visitors, appeals, training, revenue, waivers, reviewUnits, reviewFinals] = await Promise.all([
      db.humanHandoffRequest.count({ where: { source: 'CAMPUS', status: { not: 'CLOSED' } } }),
      db.admissionApplication.findMany({ where: { status: { in: pendingAdmissionStatuses } },
        select: { programRef: { select: { slug: true, category: true } } } }),
      db.payment.count({ where: { status: 'UNPAID' } }),
      db.campusPresence.count({ where: { room: 'visit', updatedAt: { gte: cutoff() } } }),
      db.reopenAppeal.count({ where: { status: 'PENDING' } }),
      db.campusPresence.count({ where: { room: 'visit', place: 'practice', updatedAt: { gte: cutoff() } } }),
      db.payment.groupBy({ by:['currency'],where:{status:'PAID',refundClaim:null},_sum:{amount:true} }),
      db.payment.count({where:{waiverCodes:{some:{status:'VERIFIED'}}}}),
      db.examAttempt.count({where:{appealStatus:'PENDING'}}),
      db.programExamAttempt.count({where:{appealStatus:'PENDING'}}),
    ])
    const admissionCount = admissions.filter(isStudyAdmission).length
    const staffSummary = 'طلبات الالتحاق المعلقة ' + admissionCount +
      ' · طلبات المقر المفتوحة ' + requests + ' · الفواتير غير المسددة ' + unpaid +
      ' · الحاضرون خلال آخر ٣٥ ثانية ' + visitors + ' · منهم في التدريب ' + training +
      ' · التماسات إعادة الفتح المعلقة ' + appeals +
      (paidTransactions == null ? '' : ' · العمليات المدفوعة ' + paidTransactions)
    let campusToday: string | undefined
    const campusOverview = /المقر|حرك[ةه] اليوم/.test(question) &&
      /وضع|أحوال|احوال|حال[ةه]|حرك[ةه]|أخبار|اخبار|ملخص|تقرير|كيف|نشاط|اليوم/.test(question) &&
      !/أمس|امس|أسبوع|اسبوع|الشهر|السابق|الماضي/.test(question)
    if (campusOverview) {
      const now = new Date()
      const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Gaza'}).format(now)
      const received = await db.humanHandoffRequest.count({where:{
        source:'CAMPUS',createdAt:{gte:zonedTimeToUtc(day,'00:00','Asia/Gaza'),lte:now}
      }}).catch(()=>undefined)
      campusToday = received == null ? 'تعذّر التحقق من طلبات اليوم.' :
        received === 0 ? 'ما وصل المقر أي طلب مراجعة اليوم بتوقيت غزة.' :
        'طلبات المراجعة الواردة اليوم بتوقيت غزة، بما فيها المغلقة، عددها '+received+'.'
    }
    const staffFacts = {
      ...(campusToday ? {campusToday} : {}),
      ...await staffCertificates(question),
      ...(wantsInstallments ? {
        installments:'التماسات التقسيط بانتظار قرار الإدارة '+await db.tuitionInstallmentAppeal.count({where:{status:'PENDING'}}),
      } : {}),
      admissions:'طلبات الالتحاق المعلقة '+admissionCount,
      requests:'طلبات المقر المفتوحة '+requests,
      issues: requests === 0
        ? 'ما في بلاغات أو طلبات مراجعة مفتوحة بالمقر حاليًا. هذا بحسب سجل المقر فقط، وحالة الموقع التقنية تحتاج فحصًا منفصلًا.'
        : 'في المقر '+requests+' من البلاغات وطلبات المراجعة المفتوحة. افتح الطلبات لمراجعتها والرد عليها. العدد لا يعني وجود أعطال تقنية بالضرورة.',
      presence:'الحاضرون خلال آخر ٣٥ ثانية '+visitors+' · منهم في التدريب '+training,
      unpaid:'الفواتير غير المسددة '+unpaid,
      appeals:'التماسات إعادة الفتح المعلقة '+appeals,
      ...(question ? {schedule:await staffSchedule(user,question),research:'تسليمات الرسائل '+await db.thesisSubmission.count()} : {}),
      finance: 'المبالغ المدفوعة حسب العملة · ' + (revenue.map(r=>String(r._sum?.amount ?? 0)+' '+r.currency).join('، ') || 'لا دفعات مسجلة') +
        ' · فواتير بانتظار اعتماد الإعفاء ' + waivers,
      exams: 'طلبات مراجعة الدرجات المعلقة · الوحدات ' + reviewUnits + ' · الفصول ' + reviewFinals,
    }
    // The welcome dashboard is not a default answer to an unrecognised question.
    // Keep current occupancy separate from daily intake and the all-time open queue.
    const scopedSummary = !question ? staffSummary
      : campusToday && /زار|زيار|زوار|دخل|دخول/.test(question)
        ? 'لا يتوفر إجمالي زوار اليوم في عدّاد الحضور. '+staffFacts.presence
      : campusToday ? [staffFacts.presence,campusToday,staffFacts.requests+' من جميع الأيام.'].join('\n')
      : /ملخص عام|مؤشرات المنصة|تقرير عام/.test(question) ? staffSummary
      : 'حدّد ما تريد مراجعته بحساب الإدارة، مثل طلبات القبول أو البلاغات أو الحضور، حتى أتحقق من السجل المناسب.'
    reportBinding(user.role)
    return { ...publicView, role: user.role, staffSummary:scopedSummary, staffFacts, cards: [...publicView.cards, ...await modeCards(publicView.cards), ...await accessCards(user)], admin: true, paidTransactions, name: user.name, programs: [] }
  }
  if (user?.status === 'ACTIVE' && user.role === 'SUPERVISOR') {
    const scope = await supervisorAppealScope(user)
    const pairs = scope && 'OR' in scope ? scope.OR : []
    const assignedProgramIds=[...new Set((pairs??[]).map(p=>p.programId))]
    const assignedPrograms=onReadBinding&&assignedProgramIds.length
      ? (await db.program.findMany({where:{id:{in:assignedProgramIds}},select:{id:true,titleAr:true}})).map(p=>({id:p.id,title:p.titleAr}))
      : []
    if(onReadBinding&&(campusSupervisorCountFields(question).length||campusStaffCountIntent(question))){
      reportBinding(user.role,[],[],undefined,campusSupervisorRosterDigest(pairs??[]),assignedPrograms)
      return {...publicView,role:user.role,supervisorDirectorAccess:directorMayOwnCase(user),name:user.name,programs:[],staffFacts:{}}
    }
    const appeals = scope ? await db.reopenAppeal.count({ where: { ...scope, status: 'PENDING' } }) : 0
    const registrations = pairs?.length ? await db.enrollment.findMany({
      where:{OR:pairs,status:{in:[...OPEN_ENROLLMENT_STATUSES]}},
      include:{program:{select:studyPeriodFields}},
    }) : []
    const graduates = registrations.filter(e=>enrollmentArchiveMode(e)==='GRADUATED').length
    const currentRows = registrations.filter(e=>!enrollmentArchiveMode(e))
    const current = currentRows.length
    // One scope everywhere: students with a current registration, not every
    // historical assignment ever made to this supervisor.
    const currentStudents = new Set(currentRows.map(e=>e.userId)).size
    const staffFacts = {
      students:'عدد طلابك بتسجيلات جارية '+currentStudents,
      ...await staffCertificates(question,pairs ?? []),
      ...(question ? {...await assignedStaffFacts(pairs ?? []),schedule:await staffSchedule(user,question)} : {}),
      appeals:'التماسات إعادة الفتح المعلقة لطلابك '+appeals,
      academic:'تسجيلات طلابك الجارية '+current+' · تسجيلات التخرّج '+graduates+
        await supervisorProgress(user.id,currentRows,question) }
    reportBinding(user.role,[],[],undefined,campusSupervisorRosterDigest(pairs??[]),assignedPrograms)
    return { ...publicView, role: user.role, supervisorDirectorAccess: directorMayOwnCase(user), staffFacts, name: user.name, programs: [], cards: [...publicView.cards, ...await modeCards(publicView.cards)],
      staffSummary: !question || /ملخص|تقرير عام/.test(question)
        ? staffFacts.students + ' · التماسات إعادة الفتح المعلقة ' + appeals
        : /طالب|طلاب|تسجيل/.test(question) ? staffFacts.students
        : 'حدّد ما تريد مراجعته ضمن نطاق إشرافك، مثل لقاءاتك أو التماسات طلابك أو تقدمهم.' }
  }
  if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) {
    const role = !user ? 'GUEST' : user.status !== 'ACTIVE' ? 'DISABLED' :
      user.role === 'VISITOR' && !shouldRequireEmailVerification(user) ? 'VISITOR' : 'UNVERIFIED'
    // Claimed meeting invitations belong to the verified visitor's account, not to an enrolment.
    const personalMeetings = user && role === 'VISITOR'
      ? await readPersonalMeetingSchedule(user.id, new Date(), new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza' }))
      : undefined
    reportBinding(role)
    return { name: user?.name ?? null, role, programs: [], ...publicView,
      ...(personalMeetings !== undefined ? { personalMeetings } : {}),
      cards: [...publicView.cards, ...await modeCards(publicView.cards), ...await accessCards(null)] }
  }

  // Ownership predicates are shared with the student portal. No record repair or writes on this path.
  // Closed history must never displace outstanding invoices.
  const invoicesFor = (statuses: string[]) => db.payment.findMany({
    where: {
      AND: [
        studentPaymentOwnershipWhere(user), excludeTrainerPayments, { OR: [{ userId: null }, { userId: user.id }] },
        ...(selectedProgramId ? [
          { OR: [{ admissionId: null }, { admission: { is: { ...studentAdmissionOwnershipWhere(user), programId: selectedProgramId } } }] },
          { OR: [{ enrollmentId: null }, { enrollment: { is: { userId: user.id, programId: selectedProgramId } } }] },
          { OR: [{ admissionId: { not: null } }, { enrollmentId: { not: null } }] },
        ] : []),
      ],
      status: { in: statuses },
    },
    select: { refundClaim: { select: { amountCents: true, currency: true, refundRequest: { select: { status: true, dueCents: true, currency: true, dueBy: true } } } }, proofs: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } },
      status:true, receiptNo:true, invoiceNo: true, purpose:true, description:true, waiverStatus: true, amount: true, amountCents: true, originalAmount:true, originalAmountCents:true, waivedAmount:true, waivedAmountCents:true, paidAt:true, createdAt:true, currency: true, admissionId: true,
      enrollmentId: true, enrollment: { select: { userId: true, programId: true, admissionId: true, program: { select: { titleAr: true } } } },
      waiverCodes: { where: { status: { in: ['ISSUED', 'VERIFIED'] } }, select: { status: true }, take: 1 } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 21,
  })
  const [applications, outstanding, history, enrollments, certificates] = await Promise.all([
    db.admissionApplication.findMany({
      where: studentAdmissionOwnershipWhere(user),
      select: {
        id: true, programId: true, program: true, status: true, supervisionMode: true, studyModeChoice:true, deferredStudyProgramId:true, notes: true,
        files: { select: { docType: true } },
        programRef: { select: { slug: true, category: true, admissionRules: true } },
        supervisor: { select: { id:true, name: true, status: true, role: true } },
        learningWaitingRegistration: { select: { userId: true, programId: true, activatedAt: true, releasedAt: true,
          plan: { select: { revision: true, status: true, teachingMode: true, program: { select: { active: true } },
            supervisor: { select: { role: true, status: true } } } },
          cohort: { select: { programId: true, planRevision: true, status: true, scheduledStartAt: true, activatedAt: true } },
        } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    invoicesFor(['UNPAID', 'PENDING']),
    invoicesFor(['PAID', 'WAIVED']),
    db.enrollment.findMany({
      where: { userId: user.id, status: { in: [...OPEN_ENROLLMENT_STATUSES, 'EXPIRED', 'PENDING_PAYMENT', WAITING_HUMAN_ENROLLMENT_STATUS] } },
      select: {
        id: true, programId: true, studyMode:true, status: true, createdAt: true, academicStartedAt: true, renewedUntil: true, extensionDays: true, certificateNo: true, completedUnits: true, finalScore: true,
        program: { select: { titleAr: true, ...studyPeriodFields } },
        cohortMemberships: {
          where: { releasedAt: null, cohort: { status: 'SCHEDULE_APPROVED', activatedAt: { not: null } } },
          select: { cohort: { select: { programId: true, title: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
    }),
    db.certificate.findMany({
      where: {
        valid: true, revokedAt: null,
        OR: [{ userId: user.id }, { userId: null, admission: { is: { userId: user.id } } },
          { userId: null, enrollment: { is: { userId: user.id, status: 'COMPLETED' } } }],
      },
      select: {
        id: true, type: true, ceremony:{select:{userId:true,completedAt:true}}, userId: true, admissionId: true, enrollmentId: true, serial: true,
        program: true, grade: true, legacy: true,
        enrollment: { select: { userId: true, programId: true } },
        admission:{select:{programId:true}},
      },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    }),
  ])

  const cards: CampusCard[] = []
  const programs: CampusProgram[] = []
  // Read the same eligibility and balance as PaymentsTab, only for the requested account.
  if (wantsInstallments) {
    const { getAdmissionTuitionPlan } = await import('./tuition-installments')
    for (const app of applications) {
      if (!app.programId || (selectedProgramId && app.programId !== selectedProgramId) || !isStudyAdmission(app)) continue
      const plan = await getAdmissionTuitionPlan(app.id).catch(()=>null)
      const balance = plan && plan.totalTuition > 0
        ? 'المسدّد أو المعفى '+plan.paidTuition+' من '+plan.totalTuition+' دولار · المتبقي '+plan.remainingTuition+' دولار'
        : ''
      const eligibility = !plan ? 'تعذّر تحديث خطة الرسوم. افتح المالية وأعد المحاولة.' :
        plan.canRequestInstallmentAppeal ? 'يمكنك تقديم التماس تقسيط. القرار للإدارة.' :
        plan.installmentAppealBlockedReason
      cards.push({desk:'finance-scholarships',programId:app.programId,title:app.program,
        detail:[balance,eligibility].filter(Boolean).join(' · '),label:'خطة الرسوم والتقسيط',href:'/dashboard?tab=payments&plan='+encodeURIComponent(app.id)})
    }
  }
  const byAdmission = new Map(applications.map(a => [a.id, a]))
  // Read one past each cap so older finance records are never hidden silently:
  // the desk shows the newest 20 and says plainly when more exist.
  if (outstanding.length > 20) cards.push({ desk: 'finance-scholarships',
    title: 'فواتير غير مدفوعة أقدم غير معروضة هنا',
    detail: 'يوجد أكثر من 20 فاتورة غير مدفوعة في سجلك؛ المعروض هنا أحدث 20 فقط، والأقدم منها ما زال قائمًا في سجل المدفوعات.',
    label: 'سجل المدفوعات الكامل', href: '/dashboard?tab=payments' })
  if (history.length > 20) cards.push({ desk: 'finance-scholarships',
    title: 'فواتير مدفوعة أو معفاة أقدم غير معروضة هنا',
    detail: 'يوجد أكثر من 20 فاتورة مدفوعة أو معفاة في سجلك؛ المعروض هنا أحدث 20 فقط.',
    label: 'سجل المدفوعات الكامل', href: '/dashboard?tab=payments' })
  const todayApprovedInstallments = new Map<string, boolean>()
  for (const invoice of [...outstanding.slice(0, 20), ...history.slice(0, 20)]) {
    const application = invoice.admissionId ? byAdmission.get(invoice.admissionId) : null
    if (invoice.admissionId && !application) continue
    const registered = invoice.enrollment
    if (invoice.enrollmentId && registered?.userId !== user.id) continue
    if (application?.programId && registered?.programId && application.programId !== registered.programId) continue
    if (selectedProgramId && (application?.programId ?? registered?.programId) !== selectedProgramId) continue
    const proof = paymentProofView(invoice)
    const proofPending = proof?.status === 'PENDING'
    const paymentProgramId = application?.programId ?? registered?.programId
    if (today && paymentProgramId && invoice.invoiceNo && canRemindPayment(invoice)) {
      const linkedAdmissionId = invoice.admissionId || registered?.admissionId
      const ownedLink = linkedAdmissionId ? byAdmission.get(linkedAdmissionId) : undefined
      // A full tuition invoice superseded by the official installment plan
      // cannot be a payable reminder. Use the same visibility rule as the
      // student invoice list, including legally active waiver workflows.
      if (invoice.purpose === 'TUITION' && linkedAdmissionId && ownedLink?.programId === paymentProgramId &&
          !todayApprovedInstallments.has(linkedAdmissionId)) {
        const { getAdmissionTuitionPlan } = await import('./tuition-installments')
        const plan = await getAdmissionTuitionPlan(linkedAdmissionId)
        todayApprovedInstallments.set(linkedAdmissionId, plan?.appealStatus === 'APPROVED' || plan?.tuitionReferenceOnly === true)
      }
      const approved = linkedAdmissionId && todayApprovedInstallments.get(linkedAdmissionId) ? new Set([linkedAdmissionId]) : new Set<string>()
      if ((!linkedAdmissionId || ownedLink?.programId === paymentProgramId) &&
          visibleOnStudentInvoiceList(invoice, approved)) todayTasks.push({
        kind:'payment',programId:paymentProgramId,resourceId:invoice.invoiceNo,title:'مراجعة فاتورة '+invoice.invoiceNo,
        programTitle:application?.program || registered?.program.titleAr || undefined,
      })
    }
    const cents = (value: number | null | undefined, fallback: number | null | undefined) =>
      value != null ? value : Math.round((fallback ?? 0) * 100)
    const currentCents = cents(invoice.amountCents, invoice.amount)
    const totalCents = cents(invoice.originalAmountCents, invoice.originalAmount) || currentCents
    const waivedCents = cents(invoice.waivedAmountCents, invoice.waivedAmount) ||
      (invoice.status === 'WAIVED' ? totalCents : 0)
    const paidCents = invoice.status === 'PAID' ? currentCents : 0
    const remainingCents = invoice.status === 'UNPAID' || invoice.status === 'PENDING' ? currentCents : 0
    const money = (value: number) => (value / 100).toFixed(2) + ' ' + invoice.currency
    const purpose = ({ APPLICATION_FEE: 'رسوم التقديم وحجز المقعد', TUITION: 'رسوم دراسية',
      ACCREDITATION_APP: 'رسوم طلب الاعتماد', ACCREDITATION: 'رسوم الاعتماد', OTHER: invoice.description || 'رسوم أخرى' } as Record<string,string>)[invoice.purpose] || invoice.description || invoice.purpose
    cards.push({
      desk: 'finance-scholarships', title: 'فاتورة ' + invoice.invoiceNo, proofPending,
      waiver: invoice.status !== 'UNPAID' ? undefined : invoice.waiverStatus === 'REQUESTED' ? 'REQUESTED' : invoice.waiverStatus === 'VERIFIED' ? 'VERIFIED' : undefined,
      detail: [application?.program || registered?.program.titleAr, purpose,
        'الإجمالي ' + money(totalCents), 'المدفوع ' + money(paidCents),
        waivedCents ? 'المعفى ' + money(waivedCents) : '', 'المتبقي ' + money(remainingCents),
        invoice.status === 'UNPAID' || invoice.status === 'PENDING' ? 'الاستحقاق: غير مسجل' : '',
        invoice.paidAt ? 'تاريخ السداد ' + new Date(invoice.paidAt).toLocaleDateString('ar', { timeZone: 'Asia/Gaza' }) : '',
        invoice.status === 'PAID' ? 'مدفوعة' + (invoice.receiptNo ? ' · إيصال ' + invoice.receiptNo : '') +
          (invoice.refundClaim?.refundRequest ? ' · ' + (({
            REQUESTED: 'طلب الاسترداد قيد مراجعة الإدارة ولم يُصرف بعد · حصة هذه الفاتورة ' + (invoice.refundClaim.amountCents / 100).toFixed(2) + ' ' + invoice.refundClaim.currency,
            APPROVED: 'اعتُمد طلب الاسترداد وبانتظار الصرف · حصة هذه الفاتورة ' + (invoice.refundClaim.amountCents / 100).toFixed(2) + ' ' + invoice.refundClaim.currency + (invoice.refundClaim.refundRequest.dueBy ? ' حتى ' + new Date(invoice.refundClaim.refundRequest.dueBy).toLocaleDateString('ar', { timeZone: 'Asia/Gaza' }) : ''),
            PAID: 'صُرف الاسترداد · حصة هذه الفاتورة ' + (invoice.refundClaim.amountCents / 100).toFixed(2) + ' ' + invoice.refundClaim.currency,
            REJECTED: 'رُفض طلب الاسترداد وبقي الإيصال قائمًا',
          } as Record<string,string>)[invoice.refundClaim.refundRequest.status] ?? 'حالة طلب الاسترداد ' + invoice.refundClaim.refundRequest.status) : '') :
        invoice.status === 'WAIVED' ? 'مُعفاة' :
        proof ? proof.label + '. ' + proof.detail :
        invoice.waiverStatus === 'VERIFIED' ? 'تم التحقق من الكود بانتظار اعتماد الإدارة' :
          invoice.waiverStatus === 'REQUESTED' ? 'راجع خانة كود الإعفاء قبل الدفع' : invoice.status === 'UNPAID' ? 'غير مدفوعة' :
          invoice.status === 'PENDING' ? 'قيد المراجعة ولم يُؤكد السداد' : ''].filter(Boolean).join(' · '),
      href: '/dashboard?tab=payments&invoice=' + encodeURIComponent(invoice.invoiceNo), label: invoice.status === 'PAID' || invoice.status === 'WAIVED' ? 'سجل المدفوعات' : 'مراجعة الفاتورة',
      programId: application?.programId ?? registered?.programId ?? undefined,
    })
  }

  const now = new Date()
  const time = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza' })
  const [allowed, personalMeetings] = await Promise.all([
    getActiveLectureProgramIds(user.id, false, true),
    today ? [] : readPersonalMeetingSchedule(user.id, now, time),
  ])
  const allowedLectures = new Set(allowed)
  const lectureIds: string[] = []
  const assessmentAdmissions: string[] = []
  const { graduationResearchRequirement, readEnrollmentSnapshot } = await import('@/lib/rules-snapshot')
  const requirements = new Map(await Promise.all(enrollments.filter(e=>e.status!==WAITING_HUMAN_ENROLLMENT_STATUS).map(async e =>
    [e.id, graduationResearchRequirement(await readEnrollmentSnapshot(db, e.id))] as const)))
  for (const enrollment of enrollments) {
    const id = enrollment.programId
    const title = enrollment.program.titleAr
    if (enrollment.status === WAITING_HUMAN_ENROLLMENT_STATUS) {
      programs.push({id,title,supervisor:null,state:'waiting',study:false,lectures:false,applicantOnly:true,studyMode:'HUMAN_LECTURER',note:'بانتظار إطلاق الدفعة البشرية. لم تبدأ مدة الدراسة.'})
      continue
    }
    const archive = enrollmentArchiveMode(enrollment, now)
    if (enrollment.status === 'PENDING_PAYMENT') {
      programs.push({ id, title, supervisor: null, applicantOnly: true, state: 'unpaid' })
      continue
    }
    const entry: CampusProgram = { id, title, researchRequired:requirements.get(enrollment.id), supervisor: null, state: campusEnrollmentProgramState(enrollment,now), study: canModifyEnrollmentStudy(enrollment) }
    // Half-active phases carry one explicit meaning everywhere (door, desk,
    // greeting): registered and supervised, but unit study is not open.
    if (!archive && enrollment.status !== 'ACTIVE') entry.note =
      enrollment.status === 'THESIS' ? 'أنت في مرحلة إعداد بحث التخرج؛ متابعة الرسالة والمناقشة من قسم البحث، ولا وحدات دراسة جديدة الآن.'
      : enrollment.status === 'SUPERVISOR_ASSIGNED' ? 'تم تعيين مشرفك وبانتظار تفعيل الدراسة؛ تابع الإشراف ولا وحدات مفتوحة بعد.'
      : enrollment.status === 'COMPLETED' ? 'لا توجد شهادة صادرة مرتبطة بهذا التسجيل حتى الآن. يمكنك متابعة ما تبقّى من الدراسة وفق إتاحة كل نشاط.'
      : 'تسجيلك قائم في مرحلة ' + enrollment.status + '؛ راجع حالة البرنامج لمعرفة الخطوة التالية.'
    const enrollmentMode = parseStudentStudyMode(enrollment.studyMode)
    if (enrollmentMode) entry.studyMode = enrollmentMode
    programs.push(entry)
    if (archive) {
      cards.push({ desk: archive === 'EXPIRED' ? 'exams-appeals' : 'research', programId: id, title,
        detail: archive === 'EXPIRED' ? 'انتهت مدة الدراسة. راجع الخيارات المتاحة في البرنامج.' : 'برنامج مكتمل',
        label: 'فتح البرنامج', href: programLink(id) })
      if (archive === 'GRADUATED') cards.push({ desk: 'lecturer', programId: id, title,
        detail: 'برنامجك مكتمل، فلا محاضرات قادمة مرتبطة بهذا التسجيل. المحاضرات تخص الدفعات الجارية فقط.',
        label: 'حالة المحاضرات', href: programLink(id) })
      continue
    }
    const assigned = applications.filter(a => a.programId === id && ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED'].includes(a.status))
    // An ambiguous historical match must never pick a human message recipient.
    const app = assigned.length === 1 ? assigned[0] : null
    const mode = entry.studyMode ?? parseStudentStudyMode(app?.studyModeChoice)
      ?? (app && isHumanLecturerAdmission(app) ? 'HUMAN_LECTURER' : undefined)
    if(mode) entry.studyMode=mode
    if (app) {
      if (!selectedProgramId || id === selectedProgramId) assessmentAdmissions.push(app.id)
      if (['HUMAN', 'HYBRID'].includes(app.supervisionMode) && app.supervisor?.status === 'ACTIVE' && app.supervisor.role === 'SUPERVISOR') {
        entry.humanSupervisor = true
        entry.supervisor = app.supervisor.name
        if (!today && app.supervisor.id && (!selectedProgramId || selectedProgramId === id)) {
          const slot = await db.campusOfficeLine.findFirst({
            where: { visitor: user.id, host: app.supervisor.id, scope: 'advisor', reference: app.id },
            select: { appointment: true, booking: true },
          }).catch(() => null)
          const state = bookingStatus(slot ?? undefined, now)
          if (slot?.appointment && state && state !== 'expired') {
            entry.officeAppointment = {
              kind:'موعد إشراف', startsAt:slot.appointment.toISOString(), pending:state==='requested',
              href:programLink(id)+'?tab=supervision&campusMeeting=1', label:'فتح الإشراف',
              detail:[bookingLabel(state), app.supervisor.name,
              time.format(slot.appointment)+' بتوقيت غزة'].join(' · '),
            }
          }
        }
        // Keep direct writes in the canonical supervision page. The campus DTO
        // deliberately carries no recipient binding for a stale open form.
      } else if (app.supervisionMode === 'AI') {
        entry.supervisor = 'المشرف الأكاديمي الذكي'
      }
    }
    cards.push({ desk: 'advisor', programId: id, title, detail: entry.supervisor ?? 'راجع تعيين المشرف في صفحة الإشراف.',
      label: 'فتح الإشراف', href: programLink(id) + '?tab=supervision' })
    if (enrollment.status !== 'ACTIVE') continue
    // The list limit below is applied after intersecting the optional
    // selector with the actor's active programmes, never to an arbitrary ID.
    entry.lectures = mode !== 'AI_SELF_STUDY' && allowedLectures.has(id)
    if (entry.lectures && (!selectedProgramId || id === selectedProgramId)) lectureIds.push(id)
    for (const { cohort } of enrollment.cohortMemberships) {
      if (cohort.programId === id) cards.push({ desk: 'lecturer', programId: id, title, detail: 'دفعتك · ' + cohort.title,
        href: programLink(id) + '?section=schedule', label: 'جدول الدراسة' })
    }
  }

  // Only check a second semester actually recorded for this student's
  // enrolment. The gate is not permission to start an exam or submit work.
  const active = enrollments.filter(e => e.status === 'ACTIVE' && !enrollmentArchiveMode(e, now))
  if (active.length) {
    const states = await db.enrollmentSemesterState.findMany({
      where: { semester: 2, enrollmentId: { in: active.map(e => e.id) } },
      select: { enrollmentId: true, status: true },
    })
    if (states.length) {
      const { progressionGate } = await import('@/lib/progression')
      for (const state of states) {
        const enrollment = active.find(e => e.id === state.enrollmentId)
        if (!enrollment) continue
        const { id, programId, program } = enrollment
        const gate = await progressionGate(db, { id, userId: user.id, programId }, 2, program.category)
          .catch(() => ({ open: false, reasons: ['تعذّر التحقق من متطلبات الانتقال'] }))
        const detail = state.status === 'CLOSED' ? 'الفصل الثاني مغلق في سجل الدراسة.'
          : gate.open ? 'استوفيت متطلبات الانتقال للفصل الثاني. راجع مواعيد الأنشطة في البرنامج.'
          : gate.reasons.join(' · ') || 'راجع متطلبات الانتقال في البرنامج.'
        cards.push({ desk: 'academic-supervisor', title: program.titleAr, programId, detail,
          label: 'حالة الفصل الثاني', href: programLink(programId) })
      }
    }
  }

  if (lectureIds.length) {
    const batches = await Promise.all(lectureIds.map(programId=>db.lectureSession.findMany({
      where: { series: studentLectureAudience(user.id, [programId]), status: { in: ['SCHEDULED', 'LIVE'] }, endsAt: { gt: now } },
      select: { id:true, title: true, startsAt: true, endsAt: true, series: { select: { programId: true, unitId: true } }, status: true, lecturer: { select: { name: true } } },
      orderBy: { startsAt: 'asc' }, take: 12,
    })))
    const sessions=batches.flat().sort((a,b)=>a.startsAt.getTime()-b.startsAt.getTime())
    const date = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza' })
    for (const session of sessions) {
      const id = session.series.programId
      if (today && isLectureDueToday(session,today.at)) {
        const { lectureOpen } = await import('./campus-lecture-gate')
        const { joinOpensAt } = await import('./lectures/student')
        if (await lectureOpen(user.id,session.series)) todayTasks.push({kind:'lecture',programId:id,resourceId:session.id,title:session.title,
          dueAt:session.startsAt.toISOString(),endsAt:session.endsAt.toISOString(),joinOpensAt:joinOpensAt(session).toISOString()})
      }
      cards.push({ desk: 'lecturer', programId: id, title: session.title, sessionId:session.id,
        startsAt: session.startsAt.toISOString(), endsAt: session.endsAt.toISOString(),
        detail: [session.lecturer?.name, date.format(session.startsAt) + ' بتوقيت غزة'].filter(Boolean).join(' · '),
        href: programLink(id) + '?tab=lectures', label: 'فتح المحاضرات' })
    }
  }

  if (assessmentAdmissions.length) {
    const [assessments, maxAttempts] = await Promise.all([
      db.supervisorAssessment.findMany({
        where: { studentId: user.id, admissionId: { in: assessmentAdmissions }, status: 'PUBLISHED' },
        select: { title: true, admissionId: true, attempts: { where: { studentId: user.id }, select: { passed: true } } },
        orderBy: { createdAt: 'desc' }, take: 12,
      }),
      getAssessmentMaxAttempts(),
    ])
    for (const assessment of assessments) {
      const id = byAdmission.get(assessment.admissionId)?.programId
      if (!id) continue
      const policy = buildAssessmentPolicy({ maxAttempts, completedAttempts: assessment.attempts.length, passed: assessment.attempts.some(a => a.passed === true) })
      cards.push({ desk: 'exams-appeals', programId: id, title: 'تقييم المشرف · ' + assessment.title,
        detail: policy.passed ? 'اجتزت التقييم' : 'المحاولات المتبقية حسب حد التقييم · ' + policy.attemptsLeft,
        label: 'فتح التقييمات', href: programLink(id) + '?tab=supervision' })
    }
  }

  const humanApplications = applications.filter(app => app.programId && app.studyModeChoice === 'HUMAN_LECTURER' &&
    isPrePlanHumanWaitingStatus(app.status) &&
    (!selectedProgramId || app.programId === selectedProgramId))
  const waitingRead = humanApplications.length ? await import('./learning-waiting-registration').then(async rules => {
    const programIds = [...new Set(humanApplications.map(app => app.programId!))]
    const [prePlan, registrations] = await Promise.all([
      rules.readPrePlanHumanAdmissions(db, user.id),
      db.enrollment.findMany({ where: { userId: user.id, programId: { in: programIds } }, select: { programId: true } }),
    ])
    const enrolled = new Set(registrations.map(e => e.programId))
    const proposed = new Map(prePlan.filter(a => a.programId && !enrolled.has(a.programId)).map(a => [a.id,a]))
    const checked = new Map<string, Promise<Set<string>>>()
    return {
      enrolled, proposed,
      async refundBlocked(programId: string) {
        let check = checked.get(programId)
        if (!check) {
          check = rules.cohortRefundBlockedUsers(db, programId, [user.id])
          checked.set(programId, check)
        }
        return (await check).has(user.id)
      },
    }
  }) : null
  const ownCohortSchedules = new Map<string, Date | null>()
  const ambiguousOwnCohorts = new Set<string>()
  for (const app of applications) {
    // Requests can predate enrolment. Expose their program for filtering,
    // without granting study or supervision tools.
    if (app.programId && !programs.some(p => p.id === app.programId)) {
      programs.push({ id: app.programId, title: app.program, supervisor: null, applicantOnly: true,
        ...(app.status === 'UPLOADING_DOCUMENTS' ? { uploadingDocuments: true } : {}),
        note: app.status === 'UPLOADING_DOCUMENTS' ? 'لم يكتمل تقديم طلب القبول. راجع المستندات وأكمل تقديم الطلب نفسه.'
          : app.status === 'DOCUMENTS_NEED_REPLACEMENT' ? 'مطلوب استبدال مستندات في طلب القبول. راجع مكتب القبول لاستبدالها.' : ['CERTIFIED','RESULT_APPROVED','SCHEDULED','THESIS','SUPERVISOR_ASSIGNED'].includes(app.status)
        ? applicationLabels[app.status] + ' · لا يظهر تسجيل دراسي مرتبط بهذا الطلب. راجع حالة الطلب مع الإدارة.' : undefined,
        state: campusApplicationProgramState(app.status), studyMode: parseStudentStudyMode(app.studyModeChoice) ?? undefined })
    }
    const waiting = app.learningWaitingRegistration
    const reserved = campusOwnWaitingReservation(app,user.id)
    const applicant = programs.find(p => p.id === app.programId && p.applicantOnly)
    const prePlan = waitingRead?.proposed.get(app.id)
    // Pre-plan human waiting is waiting, not unpaid: the door must say
    // «بانتظار التجهيز أو إطلاق الدفعة» with the free-transfer card, never
    // «استكمل الدفع أولًا» as if payment alone opened the hall.
    if ((reserved || prePlan) && applicant && applicant.state !== 'rejected') applicant.state = 'waiting'
    if (app.programId && (prePlan || reserved || (app.studyModeChoice === 'HUMAN_LECTURER' && isPrePlanHumanWaitingStatus(app.status)))) {
      const start = reserved && app.studyModeChoice !== 'AI_SELF_STUDY' ? confirmedWaitingStart(waiting, app.programId) : null
      // Multiple current requests for the same program are ambiguous.
      if (ownCohortSchedules.has(app.programId)) ambiguousOwnCohorts.add(app.programId)
      ownCohortSchedules.set(app.programId, ownCohortSchedules.has(app.programId) ? null : start)
    }
    const canReviewSwitch = app.programId && (!selectedProgramId || app.programId === selectedProgramId) &&
      waitingRead && !waitingRead.enrolled.has(app.programId) &&
      app.studyModeChoice === 'HUMAN_LECTURER' && (reserved || prePlan?.programId === app.programId)
    if (canReviewSwitch && app.programId && !(await waitingRead.refundBlocked(app.programId))) {
      cards.push({desk:'admissions-officer',programId:app.programId,title:app.program,
        detail:'قبل إطلاق دفعتك يمكنك التحويل مجانًا إلى الدراسة الذاتية بالذكاء الاصطناعي في نفس البرنامج فقط. يتغيّر نمط الدراسة وتبقى في برنامجك الحالي. لا توجد رسوم تحويل. تبقى رسوم البرنامج مستحقة حسب فاتورتك. افتح بطاقة انتظار الدفعة هنا وراجع التأكيد قبل التحويل.',
        href:'/campus/counter/cohorts?programId='+encodeURIComponent(app.programId),label:'التحويل مجانًا إلى الدراسة بالذكاء الاصطناعي'})
    }
    cards.push({ desk: 'admissions-officer', programId: app.programId ?? undefined, title: app.program,
      detail: reserved ? 'مقعد انتظار بانتظار إطلاق الدفعة' : [
        applicationLabels[app.status] ?? 'راجع حالة الطلب',
        prePlan ? 'المسار البشري بانتظار التجهيز أو إطلاق الدفعة؛ لا يوجد حجز مقعد حتى الآن.' : '',
        ...(() => {
          if (!['UPLOADING_DOCUMENTS','STAGED','PENDING','DOCUMENTS_NEED_REPLACEMENT'].includes(app.status)) return []
          const docs = resolveAdmissionRequiredDocuments({ slug: app.programRef?.slug, category: app.programRef?.category, admissionRules: app.programRef?.admissionRules })
          const uploaded = new Set((app.files ?? []).map(f => f.docType))
          const missing = docs.requiredDocs.filter(doc => !uploaded.has(doc.type))
          const replacement = app.status === 'DOCUMENTS_NEED_REPLACEMENT' ? extractAdmissionDocumentReplacement(app.notes) : null
          const replacementLabels = replacement?.docTypes.map(type => docs.allKnownDocs.find(doc => doc.type === type)?.label ?? type) ?? []
          return [
            missing.length ? 'الوثائق الناقصة: ' + missing.map(doc => doc.label).join('، ') : '',
            replacementLabels.length ? 'المطلوب استبدال: ' + replacementLabels.join('، ') : '',
            replacement?.note ? 'ملاحظة الإدارة: ' + replacement.note : '',
          ].filter(Boolean)
        })(),
      ].filter(Boolean).join(' · '),
      href: '/apply?tab=track', label: 'تتبّع الطلب' })
  }
  // Never adopt an unlinked legacy thesis or choose between registrations here.
  const candidates = applications.filter(a => a.status !== 'REJECTED' && a.programId && a.programRef &&
    applications.filter(b => b.status !== 'REJECTED' && b.programId === a.programId).length === 1)
  if (candidates.length) {
    const submissions = await db.thesisSubmission.findMany({
      where: { userId: user.id, admissionId: { in: candidates.map(a => a.id) } },
      select: { admissionId: true, status: true, defenseDate: true },
    })
    if (submissions.length) {
      const { getServiceFlow } = await import('@/lib/service-flows')
      const labels: Record<string, string> = {
        SUBMITTED: 'تم تسليم البحث', NEEDS_REVISION: 'مطلوب تعديل البحث',
        SCHEDULED: 'حُدّدت المناقشة', RESULT_APPROVED: 'اعتُمدت النتيجة',
      }
      for (const submission of submissions) {
        const app = candidates.find(a => a.id === submission.admissionId)
        if (!app?.programId || !app.programRef ||
            submissions.filter(t => t.admissionId === submission.admissionId).length !== 1) continue
        const flow = getServiceFlow(app.programRef.slug)
        if (flow ? !flow.isStudyProgram : app.programRef.category === 'SERVICE') continue
        const registration = enrollments.find(e => e.programId === app.programId && e.status !== 'PENDING_PAYMENT')
        if (!registration ||
            requirements.get(registration.id) !== true) continue
        const date = submission.status === 'SCHEDULED' && submission.defenseDate
          ? ' · ' + submission.defenseDate.toLocaleString('ar', { timeZone: 'Asia/Gaza' }) + ' بتوقيت غزة' : ''
        cards.push({ desk: 'research', title: app.program, programId: app.programId,
          detail: (labels[submission.status] ?? 'راجع حالة بحثك') + date, label: 'بحث التخرج',
          href: programLink(app.programId) + '?tab=thesis' })
      }
    }
  }
  // The general award and the ceremony use separate per-program slots.
  // A newer award of another type must not hide the completion certificate.
  const presentedCertificates = new Set<string | null>()
  const presentedCompletions = new Set<string | null>()
  const held = new Map<string | null, { card: CampusCard; ceremony: boolean }>()
  for (const certificate of certificates) {
    const application = certificate.admissionId ? byAdmission.get(certificate.admissionId) : null
    if (certificate.userId !== user.id && (certificate.userId !== null || (!application && certificate.enrollment?.userId !== user.id))) continue
    if (certificate.admissionId && !application) continue
    const registered = certificate.enrollment
    if (certificate.enrollmentId && registered?.userId !== user.id) continue
    if (application?.programId && registered?.programId && application.programId !== registered.programId) continue
    const generalProgramId = application?.programId ?? registered?.programId ?? null
    const isCompletion = certificate.type === 'PROGRAM_COMPLETION'
    const graduation = !isCompletion ? undefined : certificate.enrollmentId
      ? enrollments.find(e => e.id === certificate.enrollmentId)
      : !certificate.legacy && certificate.serial ? enrollments.find(e =>
          e.certificateNo === certificate.serial && ['COMPLETED', 'CERTIFIED'].includes(e.status)) : undefined
    const ceremonyProgramId = graduation?.programId ?? generalProgramId
    const historical = certificate.legacy && graduation?.status === 'COMPLETED' && !graduation.certificateNo
    // Match the hall: exact verified enrollment/serial, or an owned legacy award.
    const ceremonyEligible = isCompletion && (!certificate.ceremony || certificate.ceremony.userId === user.id) &&
      (graduation ? (historical || (enrollmentArchiveMode(graduation) === 'GRADUATED' && graduation.certificateNo === certificate.serial)) &&
        (!application?.programId || application.programId === graduation.programId) :
        certificate.legacy && !certificate.enrollmentId)
    const showGeneral = !presentedCertificates.has(generalProgramId)
    const showCompletion = ceremonyEligible && !presentedCompletions.has(ceremonyProgramId)
    if (!showGeneral && !showCompletion) continue
    const eligibility = await evaluateCertificateRecordEligibility(certificate)
    if (!eligibility.ok) {
      const heldProgramId = showCompletion ? ceremonyProgramId : generalProgramId
      if (isCompletion && (!held.has(heldProgramId) || (showCompletion && !held.get(heldProgramId)?.ceremony))) {
        held.set(heldProgramId, { ceremony: showCompletion, card: { desk: 'research', title: certificate.program, programId: heldProgramId ?? undefined,
          detail: 'بانتظار التحقق من الاستحقاق. ' + (eligibility.error || 'تواصل مع مكتب الشهادات لمراجعة السجل.'),
          href: '/dashboard?tab=certs', label: 'مراجعة استحقاق الشهادة' } })
      }
      continue
    }
    if (showGeneral) presentedCertificates.add(generalProgramId)
    if (showCompletion) presentedCompletions.add(ceremonyProgramId)
    const ceremony = showCompletion && certificate.ceremony?.userId === user.id ? certificate.ceremony : null
    cards.push({ desk: 'research', completionId: showCompletion ? certificate.id : undefined,
      ceremonyReceived: !!ceremony?.completedAt, title: certificate.program,
      programId: (showCompletion ? ceremonyProgramId : generalProgramId) ?? undefined,
      detail: ['شهادة صادرة', certificate.serial ? 'رقمها ' + certificate.serial : '', certificate.grade ? 'التقدير ' + certificate.grade : '',
        ceremony ? (ceremony.completedAt?'اكتمل الحفل وتم الاستلام':'بدأ الحفل ولم يتم الاستلام بعد'):''].filter(Boolean).join(' · '),
      href: '/dashboard?tab=certs', label: showGeneral ? 'فتح الشهادات' : 'شهادة إتمام البرنامج' })
  }
  // A held general record is a fallback, not a second status for a displayed award.
  for (const [id, { card, ceremony }] of held) {
    if (!presentedCompletions.has(id) && (ceremony || !presentedCertificates.has(id))) cards.push(card)
  }
  // Progress, semester-end/appeal state and installment state as live cards.
  try {
    const own = enrollments.filter(e => canReadEnrollmentStudy(e) && (!selectedProgramId || e.programId === selectedProgramId))
    const todayOwn=today?own.filter(e=>canModifyEnrollmentStudy(e)):[]
    const deadlines = todayOwn.length
      ? await (await import('./student-assignments')).studentAssignments(user,selectedProgramId,{submissionStatusOnly:true,enrollmentIds:todayOwn.map(e=>e.id)}) : []
    const date = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeZone: 'Asia/Gaza' })
    const extensions = own.length ? await db.programExtensionRequest.findMany({
      where: { userId: user.id, enrollmentId: { in: own.map(e => e.id) } },
      select: { enrollmentId: true, programId: true, semester: true, status: true, requestedDays: true, grantedDays: true, validUntil: true, adminNote: true },
      orderBy: { createdAt: 'desc' }, take: 6,
    }).catch(() => []) : []
    if (extensions.length > 5) cards.push({ desk: 'admissions-officer',
      title: 'طلبات تجديد أو تمديد أقدم غير معروضة هنا',
      detail: 'يوجد أكثر من 5 طلبات تجديد أو تمديد في سجلك؛ المعروض هنا أحدث 5 فقط.',
      label: 'فتح لوحة الطالب', href: '/dashboard' })
    for (const request of extensions.slice(0, 5)) {
      const enrollment = own.find(e => e.id === request.enrollmentId)
      if (!enrollment || enrollment.programId !== request.programId) continue
      cards.push({ desk: 'admissions-officer', programId: request.programId, title: enrollment.program.titleAr,
        detail: 'طلب ' + (request.semester ? 'تجديد الفصل ' + request.semester : 'تجديد أو تمديد البرنامج') + ': ' +
          (({ PENDING: 'قيد مراجعة الإدارة', APPROVED: 'معتمد', REJECTED: 'مرفوض' } as Record<string,string>)[request.status] ?? request.status) +
          ' · المدة المطلوبة ' + request.requestedDays + ' يومًا' +
          (request.grantedDays != null ? ' · المدة المعتمدة ' + request.grantedDays + ' يومًا' : '') +
          (request.validUntil ? ' · سارٍ حتى ' + date.format(request.validUntil) : '') +
          (request.adminNote ? ' · ملاحظة الإدارة: ' + request.adminNote : ''),
        label: 'حالة طلب التجديد أو التمديد', href: programLink(request.programId) })
    }
    const appeals = own.length ? await db.reopenAppeal.findMany({
      where: { userId: user.id, enrollmentId: { in: own.map(e => e.id) } },
      select: { enrollmentId: true, unitId:true, semester: true, status: true, decisionDeadline: true },
      orderBy: { createdAt: 'desc' },
    }).catch(() => null) : []
    const { enrollmentStudyEnd } = await import('@/lib/program-duration')
    for (const enrollment of own) {
      const id = enrollment.programId
      const todayWindow = today && canModifyEnrollmentStudy(enrollment)
        ? await (async () => {
          const { windowContextFor, submissionWindowCheck } = await import('./semester-lifecycle')
          const context = await windowContextFor(db,user.id,id)
          if (!context || context.enrollment.id !== enrollment.id || context.enrollment.status !== enrollment.status)
            throw Error('CAMPUS_TODAY_ENROLLMENT_CHANGED')
          const windows = new Map<string,Promise<Awaited<ReturnType<typeof submissionWindowCheck>>>>()
          return {
            context,
            check(semester:number,unitId:string|null=null) {
              const key=JSON.stringify([semester,unitId])
              if(!windows.has(key)) windows.set(key,submissionWindowCheck(db,{
                ...context,semester,unitId,now:today.at,includeClosesAt:true,requireVerifiedRead:true,
              }))
              return windows.get(key)!
            },
          }
        })() : null
      if (today && todayWindow && ['ACTIVE','COMPLETED'].includes(todayWindow.context.enrollment.status)) {
        const candidates=assignmentReminders(deadlines,id,today.at)
        const academic= candidates.length ? await getAcademicCohortScope(db,user.id,id) : null
        const teachingUnits=academic ? await db.unit.findMany({
          where:{programId:id,...academic.unit},
          select:{id:true,semester:true},
        }) : []
        for(const task of candidates) {
          const row=deadlines.find(a=>a.id===task.resourceId)!
          const unitId=teachingUnits.some(u=>u.id===row.unitId&&u.semester===row.semester)?row.unitId:null
          const window=await todayWindow.check(row.semester,unitId)
          if(!window.ok)continue
          if(window.closesAt && task.dueAt && +window.closesAt<Date.parse(task.dueAt))
            task.dueAt=window.closesAt.toISOString()
          todayTasks.push(task)
        }
      }
      if (includeAssignments && canModifyEnrollmentStudy(enrollment) &&
          (selectedProgramId === id || (!selectedProgramId && programs.length === 1))) {
        const { studentAssignments } = await import('./student-assignments')
        const assignments = await studentAssignments(user,id).catch(()=>null)
        const lines = assignments?.map(a=>{
          const status = !a.submission ? 'لم تسلّم بعد' : a.submission.status==='GRADED' ?
            'صُحّح الواجب' + (a.submission.score!=null?' · '+a.submission.score+' من '+a.points:'') :
            a.submission.status==='NEEDS_REVISION' ? 'مطلوب تعديل' : 'تم التسليم'
          return 'الفصل '+a.semester+' · '+a.title+' · '+status+(a.dueAt?' · موعد التسليم '+date.format(a.dueAt):'')
        })
        cards.push({desk:'academic-supervisor',programId:id,title:enrollment.program.titleAr,
          work:includePlan && lines?.length ? lines.filter((_,i)=>{
            const submission=assignments?.[i]?.submission
            return !submission || submission.status==='NEEDS_REVISION'
          }) : undefined,
          label:'واجبات البرنامج',href:programLink(id) + '?section=assignments',detail:!lines?'تعذّر تحميل الواجبات. افتح البرنامج للتحقق.':
            lines.join('\n') || 'لا تظهر واجبات منشورة ومتاحة في هذا البرنامج.'})
      }
      const detailRequested = !!today || (includeExams && (selectedProgramId === id || (!selectedProgramId && programs.length === 1)))
      let reading: CampusCard['reading']
      const archive = enrollmentArchiveMode(enrollment, now)
      const progressDetail = await (async () => {
        const [academic, current, program] = await Promise.all([
          getAcademicCohortScope(db, user.id, id), getCurrentCohortContentScope(db, user.id, id),
          db.program.findUniqueOrThrow({ where: { id }, select: {
            academicApproved:true, academicReadinessStatus:true,
            learningPlan: { select: { progressiveMaterialsEnabled: true } },
            books: { where: visibleStudyBooks(user.id), select: { id: true } },
            units: { orderBy: { order: 'asc' }, select: { id: true, title: true, semester: true, status: true,
              sourceBookId: true, cohortCurriculumVersionId: true } },
          } }),
        ])
        const done = JSON.parse(enrollment.completedUnits || '[]')
        const result = unitProgress(program.units, academic.versionId, done)
        if (detailRequested && canModifyEnrollmentStudy(enrollment)) {
          const typedRequested = !!onExamRead && selectedProgramId === id
          const visible = visibleProgressUnits(today || typedRequested ? program.units.filter(unit=>unit.status==='APPROVED') : program.units,current.versionId,
            !!program.learningPlan?.progressiveMaterialsEnabled,new Set(program.books.map(b=>b.id)))
          try {
            const { studentExamSummary, studentExamReadBundle } = await import('./student-exam-summary')
            const unitIds = visible.map(u => u.id)
            const typed = typedRequested ? await studentExamReadBundle(user.id, id, unitIds, today?.at) : null
            const exams = typed ? typed.cards : await studentExamSummary(user.id, id, unitIds, today?.at)
            if (typed) onExamRead?.(typed.accessible ? { status: 'ok', facts: typed.facts } : { status: 'not_accessible' })
            for (const exam of exams) {
              const { todayExam, ...card } = exam
              if (today && todayExam && program.academicApproved && program.academicReadinessStatus==='APPROVED' &&
                  (todayExam.expiredUnitId
                    ? appeals && !appeals.some(a=>a.enrollmentId===enrollment.id && a.unitId===todayExam.expiredUnitId)
                    : isExamDueToday(todayExam.dueAt,today.at)))
                todayTasks.push({kind:'exam',programId:id,resourceId:todayExam.id,title:exam.title,dueAt:todayExam.dueAt})
              cards.push({desk:'exams-appeals',programId:id,...card,label:'امتحانات البرنامج',href:programLink(id) + '?section=exams'})
            }
            if (!exams.length) cards.push({desk:'exams-appeals',programId:id,title:enrollment.program.titleAr,
              detail:'لا يظهر امتحان وحدة أو فصل منشور ضمن المواد المتاحة لك.',label:'امتحانات البرنامج',href:programLink(id) + '?section=exams'})
          } catch (error) {
            if (today) throw error
            if (selectedProgramId === id) onExamRead?.({ status: 'unavailable' })
            cards.push({desk:'exams-appeals',programId:id,title:enrollment.program.titleAr,
              detail:'تعذّر التحقق من رصيد المحاولات الآن. افتح صفحة البرنامج للتحقق.',label:'امتحانات البرنامج',href:programLink(id) + '?section=exams'})
          }
        }
        const remaining = visibleProgressUnits(result.remaining.filter(unit=>unit.status==='APPROVED'), current.versionId,
          !!program.learningPlan?.progressiveMaterialsEnabled, new Set(program.books.map(b => b.id)))
        const [next] = remaining
        if ((today || (includePlan && selectedProgramId===id)) && canModifyEnrollmentStudy(enrollment)) {
          const { progressionGate } = await import('./progression')
          const semesters = [...new Set(remaining.map(u=>u.semester))]
          const gates = new Map(await Promise.all(semesters.map(async semester=>[semester,
            await progressionGate(db,{id:enrollment.id,userId:user.id,programId:id},semester,enrollment.program.category)
          ] as const)))
          reading = remaining.map(u=>{
            const gate = gates.get(u.semester)
            const title = 'الفصل '+u.semester+' · '+u.title
            if (!program.academicApproved || program.academicReadinessStatus!=='APPROVED') return {title,reason:'المنهج قيد التجهيز'}
            if (!gate?.open) return {title,reason:gate?.reasons[0] || 'الفصل غير متاح حاليًا'}
            return {title,href:'/unit/'+encodeURIComponent(u.id)}
          })
          if (today) {
            const {getSemesterStanding}=await import('./student-standing')
            const standings=new Map<number,Awaited<ReturnType<typeof getSemesterStanding>>>()
            // A missed reading window must not mask the next eligible unit.
            // Only the official window supplies its deadline.
            for (const [index,item] of reading.entries()) {
              if(!item.href)continue
              const unit=remaining[index]
              let standing=standings.get(unit.semester)
              if(!standing){
                standing=await getSemesterStanding(db,{userId:user.id,programId:id,enrollmentId:enrollment.id,
                  enrollment,program:enrollment.program,semester:unit.semester,now:today.at})
                standings.set(unit.semester,standing)
              }
              const row=standing.units.rows.find(item=>item.unitId===unit.id)
              if(row?.windowEndAt && !row.windowEnded && !standing.enrollment.periodEnded){
                const window=await todayWindow!.check(unit.semester)
                if(!window.ok)continue
                const dueAt=window.closesAt&&+window.closesAt<Date.parse(row.windowEndAt)
                  ?window.closesAt.toISOString():row.windowEndAt
                todayTasks.push({kind:'reading',programId:id,resourceId:unit.id,title:item.title,dueAt})
                break
              }
            }
          }
        }
        if (archive === 'GRADUATED') return 'البرنامج مكتمل. لا وحدات مطلوبة منك حاليًا. سجل قراءة الوحدات المؤرشف يعرض ' +
          result.completedCount + ' من ' + result.totalUnits + ' وحدة.'
        return 'أنجزت ' + result.completedCount + ' من ' + result.totalUnits + ' وحدة (' + result.progress +
          '٪) · المتبقي ' + result.remaining.length + (next && canModifyEnrollmentStudy(enrollment)
            ? '، أول وحدة ظاهرة «' + next.title + '» في الفصل ' + next.semester : '')
      })().catch(error => {
        if (today) throw error
        if (selectedProgramId === id) onExamRead?.({ status: 'unavailable' })
        return 'تعذّر التحقق من تقدم الوحدات. افتح البرنامج لتحديث السجل.'
      })
      cards.push({ desk: 'academic-supervisor', programId: id, title: enrollment.program.titleAr,
        reading, detail: progressDetail, label: 'تقدّمي في الوحدات', href: programLink(id) + '?section=units' })
      const end = enrollmentStudyEnd(enrollment, enrollment.program)
      const ownAppeals = appeals?.filter(a => a.enrollmentId === enrollment.id)
      cards.push({ desk: 'exams-appeals', programId: enrollment.programId, title: enrollment.program.titleAr,
        detail: [archive ? '' : end ? 'تنتهي مدة الدراسة في ' + date.format(end) : 'لا تاريخ انتهاء محسوب لهذا التسجيل',
          archive === 'GRADUATED' ? 'التسجيل مكتمل، فلا التماس إعادة فتح لوحداته' :
          archive === 'EXPIRED' ? 'انتهت المدة، فالطريق طلب تجديد أو تمديد من لوحة الطالب لا التماس إعادة فتح' :
          '',
          !ownAppeals ? 'تعذّر التحقق من الالتماسات' : ownAppeals.length ? ownAppeals.map(a=>'التماس الفصل ' + a.semester + ' · ' +
            (({ PENDING: 'قيد المراجعة', APPROVED: 'مقبول', REJECTED: 'مرفوض', ARCHIVED: 'مؤرشف' } as Record<string,string>)[a.status] ?? a.status) +
            (a.status==='PENDING' ? ' · مهلة البت حتى '+date.format(a.decisionDeadline) : '')).join('\n') : 'لا التماس إعادة فتح مسجل'].filter(Boolean).join(' · '),
        recordType: 'semester-appeals', label: 'فتح لوحة البرنامج', href: programLink(enrollment.programId) })
    }
    const installment = await db.tuitionInstallmentAppeal.findMany({
      where: { OR: [{ userId: user.id }, { admissionId: { in: applications.map(a => a.id) } }],
        ...(selectedProgramId ? { AND: [{ OR: [{ programId: selectedProgramId },
          { programId: null, admissionId: { in: applications.filter(a => a.programId === selectedProgramId).map(a => a.id) } }] }] } : {}) },
      select: { admissionId: true, programId: true, status: true, requestedInitialAmount: true, approvedInitialAmount: true, proposedSchedule: true },
      orderBy: { createdAt: 'desc' }, take: 6,
    }).catch(() => [])
    if (installment.length > 5) cards.push({ desk: 'finance-scholarships',
      title: 'طلبات تقسيط أقدم غير معروضة هنا',
      detail: 'يوجد أكثر من 5 طلبات تقسيط في سجلك؛ المعروض هنا أحدث 5 فقط، وقرارات التقسيط الأقدم غير معروضة في وجهة خطة الرسوم الحالية.',
      label: 'عرض خطة الرسوم الحالية', href: '/dashboard?tab=payments' })
    for (const plan of installment.slice(0, 5)) {
      if (selectedProgramId && plan.programId && plan.programId !== selectedProgramId) continue
      const boundProgramId = plan.programId ?? applications.find(a => a.id === plan.admissionId)?.programId ?? undefined
      const title = programs.find(p => p.id === boundProgramId)?.title ?? 'طلب التقسيط'
      cards.push({ desk: 'finance-scholarships', programId: boundProgramId, title,
        detail: 'حالة طلب التقسيط: ' + (({ PENDING: 'قيد المراجعة', APPROVED: 'مقبول', REJECTED: 'مرفوض', CANCELLED: 'ملغي' } as Record<string,string>)[plan.status] ?? plan.status) +
          (plan.approvedInitialAmount != null ? ' · الدفعة الأولى المعتمدة ' + plan.approvedInitialAmount.toFixed(2) + ' دولار' :
           ' · المبلغ الأول المطلوب ' + plan.requestedInitialAmount.toFixed(2) + ' دولار') +
          (plan.proposedSchedule ? ' · الجدول المقترح: ' + plan.proposedSchedule : ''),
        label: 'حالة التقسيط', href: '/dashboard?tab=payments&plan='+encodeURIComponent(plan.admissionId) })
    }
  } catch (error) { if (today) throw error /* ordinary context may still show facts above */ }
  // The same owner-scoped fact serves both the mode card and the dialogue.
  // Missing field means no verified waiting-reservation read for this
  // program, not a confirmed absence of a date. Multiple requests need
  // disambiguation even if a public or one of the private rows has a date.
  for (const program of programs) {
    if (program.state !== 'waiting' || !ownCohortSchedules.has(program.id)) continue
    const start = ownCohortSchedules.get(program.id)
    program.cohortLaunch = ambiguousOwnCohorts.has(program.id) ? { status: 'ambiguous' }
      : start ? { status: 'approved', startsAt: start.toISOString() } : { status: 'none' }
  }
  const modeOffers = [...publicView.cards]
  for (const program of programs) {
    if (!ownCohortSchedules.has(program.id) || modeOffers.some(c => c.desk === 'admissions-officer' && c.programId === program.id)) continue
    // The student's own reservation remains visible after public registration closes.
    modeOffers.push({ desk: 'admissions-officer', programId: program.id, title: program.title,
      detail: '', label: 'حالة انتظار الدفعة', href: '/campus/counter/cohorts?programId=' + encodeURIComponent(program.id) })
  }
  if(onReadBinding){
    // Study-state filters above are not financial ownership filters.
    // A historical or unfamiliar enrolment status may still own a real
    // invoice, so capture only IDs for all of this verified user's rows.
    const financialEnrollmentIds=await db.enrollment.findMany({where:{userId:user.id},select:{id:true,programId:true}})
    reportBinding(user.role,financialEnrollmentIds.map(en=>({programId:en.programId,enrollmentId:en.id})),
      applications.map(app=>({programId:app.programId,admissionId:app.id})),
      certificates.flatMap(cert=>{
        const a=cert.admission?.programId??null,e=cert.enrollment?.programId??null
        if(a&&e&&a!==e)return []
        return [{programId:a??e,certificateId:cert.id}]
      }))
  }
  return { role: user.role, name: user.name, programs, personalMeetings, ...(today ? {todayTasks} : {}), cards: [...cards, ...publicView.cards, ...await modeCards(modeOffers, ownCohortSchedules), ...await accessCards(user)], grantStatus: publicView.grantStatus }
}
