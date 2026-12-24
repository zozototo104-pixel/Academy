import { parseStudentStudyMode, isHumanLecturerAdmission } from '@/lib/study-mode-choice'
import { resolveAdmissionRequiredDocuments } from '@/lib/admission-required-documents'
import { evaluateCertificateRecordEligibility } from '@/lib/certificate-eligibility'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { isVerifiedStudent, studentAdmissionOwnershipWhere, studentPaymentOwnershipWhere } from '@/lib/student-record-ownership'
import { excludeTrainerPayments } from '@/lib/trainer-portal-scope'
import { isGenericAllSpecializationsProgram } from '@/lib/program-tracks'
import { ACADEMIC_RESEARCHER_SLUG, isAcademicResearchIntakeOpen } from '@/lib/academic-research'
import { enrollmentArchiveMode, studyPeriodFields, OPEN_ENROLLMENT_STATUSES } from '@/lib/enrollment-status'
import { isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { studentLectureAudience } from '@/lib/lectures/cohort-audience'
import { countOccupiedSeats, scholarshipOrganizationEnabled } from '@/lib/scholarship-waitlist'
import { buildAssessmentPolicy, getAssessmentMaxAttempts } from '@/lib/assessment-attempt-policy'

type CampusProgram = { studyMode?:string; id: string; title: string; supervisor: string | null; applicantOnly?: boolean }
import { campusGrantPublicDetails } from '@/lib/campus-grants'

type CampusCard = { sessionId?:string; waiver?: 'REQUESTED' | 'VERIFIED'; desk: string; title: string; detail: string; label: string; href: string; programId?: string; startsAt?: string; endsAt?: string }
export type CampusQueueItem = { queue: string; title: string; program?: string; waitingDays: number; amount?: string }
export type CampusContext = { admin?: boolean; supervisor?: boolean; paidTransactions?: number; operations?: Record<string, number>; operationsDetail?: CampusQueueItem[]; supervisedStudents?: { name: string; program: string; status: string; waitingDays: number; thesisDeadline?: string }[]; name: string | null; programs: CampusProgram[]; cards: CampusCard[]; grantStatus?: 'verified' | 'unverified' }

const applicationLabels: Record<string, string> = {
  UPLOADING_DOCUMENTS: 'رفع المستندات', AWAITING_FEE: 'بانتظار رسوم التقديم', UNDER_REVIEW: 'قيد الدراسة',
  DOCUMENTS_NEED_REPLACEMENT: 'مطلوب استبدال مستندات', AWAITING_TUITION: 'راجع تفاصيل القبول والرسوم',
  SUPERVISOR_ASSIGNED: 'تم تعيين مشرف', THESIS: 'إعداد بحث التخرج', SCHEDULED: 'مجدول للمناقشة',
  RESULT_APPROVED: 'تم اعتماد النتيجة', CERTIFIED: 'تم إصدار الشهادة', REJECTED: 'غير مقبول', PENDING: 'تم التقديم',
}

async function publicCards(): Promise<{ cards: CampusCard[]; grantStatus: 'verified' | 'unverified' }> {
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
  if (!scholarshipOrganizationEnabled()) return { cards: offers, grantStatus: 'unverified' }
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

export async function readCampusContext(selectedProgramId?: string): Promise<CampusContext> {
  const [user, publicView] = await Promise.all([getCurrentUser(), publicCards()])
  if (user?.role === 'ADMIN' && user.status === 'ACTIVE') {
    // Match the dashboard and never substitute zero when the read fails.
    // Operational counts come from the platform's own records so the
    // administration employee can answer about the offices' real work.
    const [paidTransactions, admissionsUnderReview, documentsToReplace, awaitingTuition, unpaidInvoices, pendingProofs, verifiedWaivers, activeEnrollments, submittedTheses] = await Promise.all([
      db.payment.count({ where: { status: 'PAID', refundClaim: null } }).catch(() => undefined),
      db.admissionApplication.count({ where: { status: 'UNDER_REVIEW' } }).catch(() => undefined),
      db.admissionApplication.count({ where: { status: 'DOCUMENTS_NEED_REPLACEMENT' } }).catch(() => undefined),
      db.admissionApplication.count({ where: { status: 'AWAITING_TUITION' } }).catch(() => undefined),
      db.payment.count({ where: { status: 'UNPAID', refundClaim: null } }).catch(() => undefined),
      db.paymentProof.count({ where: { status: 'PENDING' } }).catch(() => undefined),
      db.payment.count({ where: { status: 'UNPAID', waiverStatus: 'VERIFIED', refundClaim: null } }).catch(() => undefined),
      db.enrollment.count({ where: { status: 'ACTIVE' } }).catch(() => undefined),
      db.thesisSubmission.count({ where: { status: 'SUBMITTED' } }).catch(() => undefined),
    ])
    const operations = Object.fromEntries(Object.entries({
      admissionsUnderReview, documentsToReplace, awaitingTuition, unpaidInvoices,
      pendingPaymentProofs: pendingProofs, verifiedWaiversAwaitingApproval: verifiedWaivers,
      activeEnrollments, submittedTheses,
    }).filter(([, value]) => value !== undefined)) as Record<string, number>
    // Oldest stuck items per office queue, so the administration employee
    // can rank real problems instead of reciting counters. Bounded lists;
    // a failed read omits that queue rather than inventing emptiness.
    const waitingDays = (since: Date) => Number.isFinite(since?.getTime()) ? Math.max(0, Math.floor((Date.now() - since.getTime()) / 86400000)) : 0
    const [reviewQueue, documentsQueue, tuitionQueue, invoiceQueue, proofQueue, thesisQueue] = await Promise.all([
      db.admissionApplication.findMany({ where: { status: 'UNDER_REVIEW' }, select: { fullName: true, program: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 5 }).catch(() => []),
      db.admissionApplication.findMany({ where: { status: 'DOCUMENTS_NEED_REPLACEMENT' }, select: { fullName: true, program: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 5 }).catch(() => []),
      db.admissionApplication.findMany({ where: { status: 'AWAITING_TUITION' }, select: { fullName: true, program: true, createdAt: true }, orderBy: { createdAt: 'asc' }, take: 5 }).catch(() => []),
      db.payment.findMany({ where: { status: 'UNPAID', refundClaim: null }, select: { invoiceNo: true, amount: true, amountCents: true, currency: true, createdAt: true, admission: { select: { program: true } } }, orderBy: { createdAt: 'asc' }, take: 5 }).catch(() => []),
      db.paymentProof.findMany({ where: { status: 'PENDING' }, select: { createdAt: true, payment: { select: { invoiceNo: true } } }, orderBy: { createdAt: 'asc' }, take: 5 }).catch(() => []),
      db.thesisSubmission.findMany({ where: { status: 'SUBMITTED' }, select: { title: true, createdAt: true, admission: { select: { program: true } } }, orderBy: { createdAt: 'asc' }, take: 5 }).catch(() => []),
    ])
    const operationsDetail: CampusQueueItem[] = [
      ...reviewQueue.map(r => ({ queue: 'طلبات قيد دراسة القبول', title: r.fullName, program: r.program, waitingDays: waitingDays(r.createdAt) })),
      ...documentsQueue.map(r => ({ queue: 'مستندات مطلوب استبدالها', title: r.fullName, program: r.program, waitingDays: waitingDays(r.createdAt) })),
      ...tuitionQueue.map(r => ({ queue: 'مقبولون بانتظار الرسوم', title: r.fullName, program: r.program, waitingDays: waitingDays(r.createdAt) })),
      ...invoiceQueue.map(r => ({ queue: 'فواتير غير مدفوعة', title: r.invoiceNo, program: r.admission?.program, waitingDays: waitingDays(r.createdAt), amount: ((r.amountCents == null ? r.amount : r.amountCents / 100).toFixed(2) + ' ' + r.currency) })),
      ...proofQueue.map(r => ({ queue: 'إثباتات دفع بانتظار المراجعة', title: r.payment.invoiceNo, waitingDays: waitingDays(r.createdAt) })),
      ...thesisQueue.map(r => ({ queue: 'أبحاث مسلمة بانتظار المعالجة', title: r.title, program: r.admission?.program, waitingDays: waitingDays(r.createdAt) })),
    ]
    return { ...publicView, admin: true, paidTransactions, operations, operationsDetail, name: user.name, programs: [] }
  }
  if (user?.role === 'SUPERVISOR' && user.status === 'ACTIVE') {
    const supervised = await db.admissionApplication.findMany({
      where: { supervisorId: user.id, status: { notIn: ['REJECTED', 'CERTIFIED'] } },
      select: { fullName: true, program: true, status: true, createdAt: true, thesisDeadline: true },
      orderBy: { createdAt: 'asc' }, take: 100,
    }).catch(() => [])
    return {
      ...publicView, supervisor: true, name: user.name, programs: [],
      supervisedStudents: supervised.map((row) => ({
        name: row.fullName, program: row.program,
        status: applicationLabels[row.status] ?? row.status,
        waitingDays: Number.isFinite(row.createdAt?.getTime()) ? Math.max(0, Math.floor((Date.now() - row.createdAt.getTime()) / 86400000)) : 0,
        thesisDeadline: row.thesisDeadline?.toISOString().slice(0, 10),
      })),
    }
  }
  if (!user || user.status !== 'ACTIVE' || !isVerifiedStudent(user)) {
    return { name: null, programs: [], ...publicView }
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
      status: { in: statuses }, refundClaim: null,
    },
    select: { status:true, receiptNo:true, invoiceNo: true, waiverStatus: true, amount: true, amountCents: true, currency: true, admissionId: true,
      enrollmentId: true, enrollment: { select: { userId: true, programId: true, program: { select: { titleAr: true } } } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
  })
  const [applications, outstanding, history, enrollments, certificates] = await Promise.all([
    db.admissionApplication.findMany({
      where: studentAdmissionOwnershipWhere(user),
      select: {
        id: true, programId: true, program: true, status: true, supervisionMode: true, studyModeChoice:true, deferredStudyProgramId:true,
        programRef: { select: { slug: true, category: true } },
        supervisor: { select: { name: true, status: true, role: true } },
        learningWaitingRegistration: { select: { userId: true, programId: true, activatedAt: true, releasedAt: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    invoicesFor(['UNPAID']),
    invoicesFor(['PAID', 'WAIVED']),
    db.enrollment.findMany({
      where: { userId: user.id, status: { in: [...OPEN_ENROLLMENT_STATUSES, 'EXPIRED'] } },
      select: {
        id: true, programId: true, studyMode:true, status: true, createdAt: true, academicStartedAt: true, renewedUntil: true, extensionDays: true, certificateNo: true,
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
        id: true, type: true, userId: true, admissionId: true, enrollmentId: true, serial: true,
        program: true, grade: true, legacy: true,
        enrollment: { select: { userId: true, programId: true } },
      },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    }),
  ])

  const cards: CampusCard[] = []
  const programs: CampusProgram[] = []
  const byAdmission = new Map(applications.map(a => [a.id, a]))
  for (const invoice of [...outstanding, ...history]) {
    const application = invoice.admissionId ? byAdmission.get(invoice.admissionId) : null
    if (invoice.admissionId && !application) continue
    const registered = invoice.enrollment
    if (invoice.enrollmentId && registered?.userId !== user.id) continue
    if (application?.programId && registered?.programId && application.programId !== registered.programId) continue
    if (selectedProgramId && (application?.programId ?? registered?.programId) !== selectedProgramId) continue
    const amount = invoice.amountCents == null ? invoice.amount : invoice.amountCents / 100
    cards.push({
      desk: 'finance-scholarships', title: 'فاتورة ' + invoice.invoiceNo,
      waiver: invoice.status !== 'UNPAID' ? undefined : invoice.waiverStatus === 'REQUESTED' ? 'REQUESTED' : invoice.waiverStatus === 'VERIFIED' ? 'VERIFIED' : undefined,
      detail: [application?.program || registered?.program.titleAr, amount.toFixed(2) + ' ' + invoice.currency,
        invoice.status === 'PAID' ? 'مدفوعة' + (invoice.receiptNo ? ' · إيصال ' + invoice.receiptNo : '') :
        invoice.status === 'WAIVED' ? 'مُعفاة' :
        invoice.waiverStatus === 'VERIFIED' ? 'تم التحقق من الكود بانتظار اعتماد الإدارة' :
          invoice.waiverStatus === 'REQUESTED' ? 'راجع خانة كود الإعفاء قبل الدفع' : invoice.status === 'UNPAID' ? 'غير مدفوعة' : ''].filter(Boolean).join(' · '),
      href: '/dashboard?tab=payments&invoice=' + encodeURIComponent(invoice.invoiceNo), label: invoice.status === 'PAID' || invoice.status === 'WAIVED' ? 'سجل المدفوعات' : 'مراجعة الفاتورة',
      programId: application?.programId ?? registered?.programId ?? undefined,
    })
  }

  const now = new Date()
  const lectureIds: string[] = []
  const assessmentAdmissions: string[] = []
  for (const enrollment of enrollments) {
    const id = enrollment.programId
    const title = enrollment.program.titleAr
    const archive = enrollmentArchiveMode(enrollment, now)
    const entry: CampusProgram = { id, title, supervisor: null }
    programs.push(entry)
    if (archive) {
      cards.push({ desk: archive === 'EXPIRED' ? 'exams-appeals' : 'research', programId: id, title,
        detail: archive === 'EXPIRED' ? 'انتهت مدة الدراسة. راجع الخيارات المتاحة في البرنامج.' : 'برنامج مكتمل',
        label: 'فتح البرنامج', href: programLink(id) })
      continue
    }
    const assigned = applications.filter(a => a.programId === id && ['SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED'].includes(a.status))
    // An ambiguous historical match must never pick a human message recipient.
    const app = assigned.length === 1 ? assigned[0] : null
    const mode = parseStudentStudyMode(enrollment.studyMode) ?? parseStudentStudyMode(app?.studyModeChoice)
      ?? (app && isHumanLecturerAdmission(app) ? 'HUMAN_LECTURER' : undefined)
    if(mode) entry.studyMode=mode
    if (app) {
      if (!selectedProgramId || id === selectedProgramId) assessmentAdmissions.push(app.id)
      if (['HUMAN', 'HYBRID'].includes(app.supervisionMode) && app.supervisor?.status === 'ACTIVE' && app.supervisor.role === 'SUPERVISOR') {
        entry.supervisor = app.supervisor.name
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
    if (mode !== 'AI_SELF_STUDY' && (!selectedProgramId || id === selectedProgramId) && isLecturesEnabledForProgram(id)) lectureIds.push(id)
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
      select: { id:true, title: true, startsAt: true, endsAt: true, series: { select: { programId: true } }, lecturer: { select: { name: true } } },
      orderBy: { startsAt: 'asc' }, take: 12,
    })))
    const sessions=batches.flat().sort((a,b)=>a.startsAt.getTime()-b.startsAt.getTime())
    const date = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza' })
    for (const session of sessions) {
      const id = session.series.programId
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

  for (const app of applications) {
    // Requests can predate enrolment. Expose their program for filtering,
    // without granting study or supervision tools.
    if (app.programId && !programs.some(p => p.id === app.programId)) {
      programs.push({ id: app.programId, title: app.program, supervisor: null, applicantOnly: true, studyMode: parseStudentStudyMode(app.studyModeChoice) ?? undefined })
    }
    const waiting = app.learningWaitingRegistration
    const reserved = waiting && waiting.userId === user.id && waiting.programId === app.programId &&
      !waiting.activatedAt && !waiting.releasedAt && app.status === 'AWAITING_TUITION'
    if (reserved && app.programId && app.studyModeChoice === 'HUMAN_LECTURER' && !enrollments.some(e=>e.programId===app.programId)) {
      const {cohortRefundBlockedUsers}=await import('./learning-cohort-refund-claims')
      const blocked=await cohortRefundBlockedUsers(db,app.programId,[user.id])
      if (!blocked.has(user.id)) cards.push({desk:'admissions-officer',programId:app.programId,title:app.program,
        detail:'قبل إطلاق دفعتك يمكنك التحويل مجانًا إلى الدراسة الذاتية بالذكاء الاصطناعي في نفس البرنامج فقط. يتغيّر نمط الدراسة وتبقى في برنامجك الحالي. لا توجد رسوم تحويل. تبقى رسوم البرنامج مستحقة حسب فاتورتك. افتح لوحة الطالب واختر التحويل في بطاقة انتظار الدفعة ثم راجع التأكيد.',
        href:'/dashboard',label:'التحويل مجانًا إلى الدراسة بالذكاء الاصطناعي'})
    }
    cards.push({ desk: 'admissions-officer', programId: app.programId ?? undefined, title: app.program,
      detail: reserved ? 'مقعد انتظار بانتظار إطلاق الدفعة' : applicationLabels[app.status] ?? 'راجع حالة الطلب',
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
      const { graduationResearchRequirement, readEnrollmentSnapshot } = await import('@/lib/rules-snapshot')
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
        const registration = enrollments.find(e => e.programId === app.programId && ['ACTIVE','COMPLETED'].includes(e.status))
        if (!registration || enrollmentArchiveMode(registration, now) ||
            graduationResearchRequirement(await readEnrollmentSnapshot(db, registration.id)) !== true) continue
        const date = submission.status === 'SCHEDULED' && submission.defenseDate
          ? ' · ' + submission.defenseDate.toLocaleString('ar', { timeZone: 'Asia/Gaza' }) + ' بتوقيت غزة' : ''
        cards.push({ desk: 'research', title: app.program, programId: app.programId,
          detail: (labels[submission.status] ?? 'راجع حالة بحثك') + date, label: 'بحث التخرج',
          href: programLink(app.programId) + '?tab=thesis' })
      }
    }
  }
  // Keep the latest displayable award for each verified programme. A
  // standalone award never borrows the selected programme's identity.
  const presentedCertificates = new Set<string | null>()
  const held = new Map<string | null, CampusCard>()
  for (const certificate of certificates) {
    const application = certificate.admissionId ? byAdmission.get(certificate.admissionId) : null
    if (certificate.userId !== user.id && (certificate.userId !== null || (!application && certificate.enrollment?.userId !== user.id))) continue
    if (certificate.admissionId && !application) continue
    const registered = certificate.enrollment
    if (certificate.enrollmentId && registered?.userId !== user.id) continue
    if (application?.programId && registered?.programId && application.programId !== registered.programId) continue
    const programId = application?.programId ?? registered?.programId ?? null
    if (presentedCertificates.has(programId)) continue
    const eligibility = await evaluateCertificateRecordEligibility(certificate)
    if (!eligibility.ok) {
      if (certificate.type === 'PROGRAM_COMPLETION' && !held.has(programId)) {
        held.set(programId, { desk: 'research', title: certificate.program, programId: programId ?? undefined,
          detail: 'بانتظار التحقق من الاستحقاق. ' + (eligibility.error || 'تواصل مع مكتب الشهادات لمراجعة السجل.'),
          href: '/dashboard?tab=certs', label: 'مراجعة استحقاق الشهادة' })
      }
      continue
    }
    presentedCertificates.add(programId)
    cards.push({ desk: 'research', title: certificate.program, programId: programId ?? undefined,
      detail: 'شهادة صادرة', href: '/dashboard?tab=certs', label: 'فتح الشهادات' })
  }
  for (const [id, card] of held) if (!presentedCertificates.has(id)) cards.push(card)
  return { name: user.name, programs, cards: [...cards, ...publicView.cards], grantStatus: publicView.grantStatus }
}
