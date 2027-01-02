import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/flexible_ci') {
    throw new Error('Local disposable flexible_ci database required')
  }
}

const db = new PrismaClient({
  datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})

const tag = 'study-mode-' + crypto.randomUUID().slice(0, 8)
const admin = { id: tag + '-adm', role: 'ADMIN', name: 'Admin QA', email: tag + '-adm@aact.test', emailVerifiedAt: new Date() }
const supervisor = { id: tag + '-sup', role: 'SUPERVISOR', name: 'Supervisor QA', email: tag + '-sup@aact.test', emailVerifiedAt: new Date() }
const studentAiUnprep = { id: tag + '-ai1', role: 'STUDENT', name: 'Student AI Unprep', email: tag + '-ai1@aact.test', emailVerifiedAt: new Date() }
const studentHumanUnprep = { id: tag + '-hum1', role: 'STUDENT', name: 'Student Human Unprep', email: tag + '-hum1@aact.test', emailVerifiedAt: new Date() }
const studentAiOnHumanPlan = { id: tag + '-ai2', role: 'STUDENT', name: 'Student AI OnHuman', email: tag + '-ai2@aact.test', emailVerifiedAt: new Date() }
const studentHumanReady = { id: tag + '-hum2', role: 'STUDENT', name: 'Student Human Ready', email: tag + '-hum2@aact.test', emailVerifiedAt: new Date() }
const studentSwitch = { id: tag + '-sw1', role: 'STUDENT', name: 'Student Switch', email: tag + '-sw1@aact.test', emailVerifiedAt: new Date() }
const studentRace = { id: tag + '-race1', role: 'STUDENT', name: 'Student Race', email: tag + '-race1@aact.test', emailVerifiedAt: new Date() }
const studentBuddy = { id: tag + '-race2', role: 'STUDENT', name: 'Student Buddy', email: tag + '-race2@aact.test', emailVerifiedAt: new Date() }
const studentFault = { id: tag + '-fault1', role: 'STUDENT', name: 'Student Fault Recovery', email: tag + '-fault1@aact.test', emailVerifiedAt: new Date() }
const studentUnpaidSwitch = { id: tag + '-unpaid1', role: 'STUDENT', name: 'Student Unpaid Switch', email: tag + '-unpaid1@aact.test', emailVerifiedAt: new Date() }

const legacyStudents = ['human','ai','paid','explicit','started','refund','race','double','unprepared','default','default-installment','same-choice'].map(label => ({
  id: tag+'-legacy-'+label, role:'STUDENT', name:'Legacy '+label, email:tag+'-legacy-'+label+'@aact.test', emailVerifiedAt:new Date(),
}))
const legacyProgramId = tag+'-legacy-program'

const users = [
  ...legacyStudents,
  admin,
  supervisor,
  studentAiUnprep,
  studentHumanUnprep,
  studentAiOnHumanPlan,
  studentHumanReady,
  studentSwitch,
  studentRace,
  studentBuddy,
  studentFault,
  studentUnpaidSwitch,
]

const unprepProgramId = tag + '-prog-unprep'
const humanPlanProgramId = tag + '-prog-human'
const selfStudyPlanProgramId = tag + '-prog-self'
const serviceProgramId = tag + '-svc'
const readyCohortId = tag + '-coh-ready'
const raceCohortId = tag + '-coh-race'
const selfCohortId = tag + '-coh-self'
const tradBookId = tag + '-book-trad'
const unlinkedDraftBookId = tag + '-book-unlinked-draft'
const milestoneBookId = tag + '-book-milestone'
const milestoneId = tag + '-ms-1'

let actor: any = admin
let failNextEnrollmentCreate = false

function wrapFaultyDb<T extends object>(client: T): T {
  return new Proxy(client, {
    get(target: any, prop: string | symbol) {
      if (prop === 'enrollment') {
        return new Proxy(target.enrollment, {
          get(eTarget: any, eProp: string | symbol) {
            if (eProp === 'create') {
              return async (...args: any[]) => {
                if (failNextEnrollmentCreate) {
                  failNextEnrollmentCreate = false
                  throw new Error('INJECTED_POST_SWITCH_ACTIVATION_FAULT')
                }
                return eTarget.create(...args)
              }
            }
            const v = eTarget[eProp]
            return typeof v === 'function' ? v.bind(eTarget) : v
          },
        })
      }
      if (prop === '$transaction' && typeof target.$transaction === 'function') {
        return (fn: any, opts?: any) =>
          typeof fn === 'function'
            ? target.$transaction((tx: any) => fn(wrapFaultyDb(tx)), opts)
            : target.$transaction(fn, opts)
      }
      const val = target[prop]
      return typeof val === 'function' ? val.bind(target) : val
    },
  })
}

const dbForRoutes = wrapFaultyDb(db)
mock.module('@/lib/db', () => ({ db: dbForRoutes }))
mock.module('@/lib/auth', () => ({
  requireUser: async () => actor,
  requireAdmin: async () => {
    if (!actor || actor.role !== 'ADMIN') throw new Error('UNAUTHORIZED')
    return actor
  },
  getCurrentUser: async () => actor,
  getSessionUserForStatus: async () => actor,
  hashPassword: async (p: string) => 'hashed-' + p,
  verifyPassword: async () => true,
  setSessionCookie: async () => {},
}))

const admissionsApi = await import('../../src/app/api/admissions/route')
const programsApi = await import('../../src/app/api/programs/route')
const myCohortsApi = await import('../../src/app/api/my/learning-cohorts/route')
const { readCampusContext } = await import('../../src/lib/campus-context')
const switchApi = await import('../../src/app/api/my/study-mode-switch/route')
const preCohortRefundsApi = await import('../../src/app/api/learning-cohorts/pre-cohort-refunds/route')
const readinessApi = await import('../../src/app/api/admin/program-readiness/route')
const launchApi = await import('../../src/app/api/learning-cohorts/launch/route')
const cohortsApi = await import('../../src/app/api/learning-cohorts/route')
const settlePayment = await import('../../src/lib/settle-payment')
const tuitionInstallments = await import('../../src/lib/tuition-installments')
const materialPolicy = await import('../../src/lib/learning-material-policy')

const paidAt = new Date('2026-12-02T10:00:00Z')

function appId(u: { id: string }, suffix = 'app') {
  return `${u.id}-${suffix}`
}

async function seedPaidAdmission(opts: {
  id: string
  user: { id: string; name: string; email: string }
  programId: string
  programTitle: string
  studyModeChoice: 'AI_SELF_STUDY' | 'HUMAN_LECTURER' | null
  priceDollars?: number
  status?: string
}) {
  const price = opts.priceDollars ?? 500
  await db.admissionApplication.create({
    data: {
      id: opts.id,
      reference: 'REF-' + opts.id,
      fullName: opts.user.name,
      email: opts.user.email,
      phone: '+970591234567',
      country: 'الأردن',
      education: 'BACHELOR',
      program: opts.programTitle,
      programId: opts.programId,
      userId: opts.user.id,
      status: opts.status ?? 'AWAITING_TUITION',
      approvedAt: new Date(),
      studyModeChoice: opts.studyModeChoice,
      initialStudyModeChoice: opts.studyModeChoice,
      deferredStudyProgramId: opts.studyModeChoice === 'HUMAN_LECTURER' ? opts.programId : null,
      acknowledged: true,
      acknowledgedAt: new Date(),
    },
  })
  await db.payment.createMany({
    data: [
      {
        id: opts.id + '-fee',
        admissionId: opts.id,
        userId: opts.user.id,
        invoiceNo: 'INV-FEE-' + opts.id,
        purpose: 'APPLICATION_FEE',
        description: 'رسوم تقديم',
        amount: 30,
        amountCents: 3000,
        status: 'PAID',
        receiptNo: 'REC-FEE-' + opts.id,
        paidAt,
        payerName: opts.user.name,
        payerEmail: opts.user.email,
      },
      {
        id: opts.id + '-tui',
        admissionId: opts.id,
        userId: opts.user.id,
        invoiceNo: 'INV-TUI-' + opts.id,
        purpose: 'TUITION',
        description: 'رسوم دراسية',
        amount: price,
        amountCents: price * 100,
        status: 'PAID',
        receiptNo: 'REC-TUI-' + opts.id,
        paidAt,
        payerName: opts.user.name,
        payerEmail: opts.user.email,
      },
    ],
  })
}

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({
    data: users.map((u) => ({
      id: u.id,
      role: u.role,
      name: u.name,
      email: u.email,
      emailVerifiedAt: u.emailVerifiedAt,
      password: 'test-only-password',
      status: 'ACTIVE',
    })),
  })

  await db.program.createMany({
    data: [
      {
        id: unprepProgramId,
        slug: unprepProgramId,
        titleAr: 'برنامج بلا تجهيز مسبق ' + tag,
        description: 'وصف برنامج دراسي كامل غير مجهز مسبقاً لاختبار آلية الدراسة والانتظار.',
        category: 'DIPLOMA',
        active: true,
        price: 500,
        maxStudyDays: 365,
        registrationStatus: 'OPEN',
      },
      {
        id: humanPlanProgramId,
        slug: humanPlanProgramId,
        titleAr: 'برنامج بخطة بشرية معتمدة ' + tag,
        description: 'وصف برنامج دراسي كامل مجهز بخطة محاضر بشري معتمدة ومشرف نشط.',
        category: 'DIPLOMA',
        active: true,
        price: 500,
        maxStudyDays: 365,
        registrationStatus: 'OPEN',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
      {
        id: selfStudyPlanProgramId,
        slug: selfStudyPlanProgramId,
        titleAr: 'برنامج خطة ذاتية ' + tag,
        description: 'وصف برنامج دراسي بخطة تعلم ذاتي لمنع إطلاق دفعة بشرية عليه.',
        category: 'DIPLOMA',
        active: true,
        price: 500,
        maxStudyDays: 365,
        registrationStatus: 'OPEN',
        academicApproved: true,
        academicReadinessStatus: 'APPROVED',
      },
      {
        id: serviceProgramId,
        slug: serviceProgramId,
        titleAr: 'خدمة مهنية ' + tag,
        description: 'خدمة مهنية عابرة لا ينطبق عليها اختيار آلية الدراسة.',
        category: 'SERVICE',
        active: true,
        price: 50,
        maxStudyDays: 30,
        registrationStatus: 'OPEN',
      },
    ],
  })

  await db.programLearningPlan.createMany({
    data: [
      {
        programId: humanPlanProgramId,
        supervisorId: supervisor.id,
        status: 'APPROVED',
        approvedAt: new Date(),
        teachingMode: 'HUMAN_LED',
        contentPolicy: 'PRELOADED',
        startPolicy: 'MANUAL',
        deferredEnrollmentEnabled: true,
        progressiveMaterialsEnabled: true,
      },
      {
        programId: selfStudyPlanProgramId,
        supervisorId: supervisor.id,
        status: 'APPROVED',
        approvedAt: new Date(),
        teachingMode: 'SELF_STUDY',
        contentPolicy: 'PRELOADED',
        startPolicy: 'MANUAL',
        deferredEnrollmentEnabled: true,
      },
    ],
  })

  await db.book.createMany({
    data: [
      {
        id: tradBookId,
        programId: humanPlanProgramId,
        title: 'الكتاب التقليدي المعتمد',
        semester: 1,
        availableToLegacyStudents: true,
      },
      {
        id: unlinkedDraftBookId,
        programId: humanPlanProgramId,
        title: 'كتاب مسودة غير مصنّف ولا مرتبط بمرحلة',
        semester: 1,
        availableToLegacyStudents: false,
      },
      {
        id: milestoneBookId,
        programId: humanPlanProgramId,
        title: 'ملف دفعة بشرية حصري غير مفرج عنه',
        semester: 1,
        availableToLegacyStudents: false,
      },
    ],
  })

  await db.learningMaterialMilestone.create({
    data: {
      id: milestoneId,
      programId: humanPlanProgramId,
      title: 'مادة دفعة بشرية فقط',
      semester: 1,
      dueAt: new Date(Date.now() + 7 * 86400_000),
      status: 'EXPECTED',
      bookId: milestoneBookId,
      releasedAt: null,
    },
  })

  await db.learningCohort.createMany({
    data: [
      {
        id: readyCohortId,
        programId: humanPlanProgramId,
        title: 'دفعة جاهزة',
        status: 'COLLECTING',
        planRevision: 1,
        startPolicy: 'MANUAL',
        maximumStudents: 2,
        scheduledStartAt: null,
      },
      {
        id: selfCohortId,
        programId: selfStudyPlanProgramId,
        title: 'دفعة على خطة ذاتية',
        status: 'SCHEDULE_APPROVED',
        planRevision: 1,
        startPolicy: 'MANUAL',
        scheduledStartAt: new Date(Date.now() - 60_000),
      },
    ],
  })
})

afterAll(async () => {
  if (!url) return
  const programIds = [unprepProgramId, humanPlanProgramId, selfStudyPlanProgramId, serviceProgramId, legacyProgramId]
  const userIds = users.map((u) => u.id)
  await db.auditLog.deleteMany({ where: { OR: [{ actorId: { in: userIds } }, { entityId: { in: programIds } }] } }).catch(() => {})
  await db.notification.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await db.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequest: { programId: { in: programIds } } } }).catch(() => {})
  await db.learningCohortRefundRequest.deleteMany({ where: { programId: { in: programIds } } }).catch(() => {})
  await db.learningCohortWaitingHistory.deleteMany({ where: { cohort: { programId: { in: programIds } } } }).catch(() => {})
  await db.learningWaitingRegistration.deleteMany({ where: { programId: { in: programIds } } }).catch(() => {})
  await db.learningCohortMember.deleteMany({ where: { cohort: { programId: { in: programIds } } } }).catch(() => {})
  await db.learningMaterialMilestone.deleteMany({ where: { programId: { in: programIds } } }).catch(() => {})
  await db.learningCohort.deleteMany({ where: { programId: { in: programIds } } }).catch(() => {})
  await db.programLearningPlan.deleteMany({ where: { programId: { in: programIds } } }).catch(() => {})
  await db.tuitionInstallmentAppeal.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await db.payment.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  const enrs = await db.enrollment.findMany({ where: { userId: { in: userIds } }, select: { id: true } }).catch(() => [])
  if (enrs.length) {
    await db.enrollmentSemesterState.deleteMany({ where: { enrollmentId: { in: enrs.map((e) => e.id) } } }).catch(() => {})
  }
  await db.enrollment.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await db.admissionApplication.deleteMany({ where: { userId: { in: userIds } } }).catch(() => {})
  await db.book.deleteMany({ where: { programId: { in: programIds } } }).catch(() => {})
  await db.program.deleteMany({ where: { id: { in: programIds } } }).catch(() => {})
  await db.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {})
  await db.$disconnect()
})

test('1) Unprepared program: AI activates traditionally, Human waits without fake plan, Quality Center separates & deduplicates tracks, pre-plan refund works with tracking parity', async () => {
  if (!url) return

  // Programs API exposes non-PII humanTrackStatus on study programs only, never on services.
  actor = studentAiUnprep
  const progRes = await programsApi.GET(new NextRequest('http://localhost/api/programs?summary=1'))
  expect(progRes.status).toBe(200)
  const progJson = await progRes.json()
  const unprepProg = progJson.programs.find((p: any) => p.id === unprepProgramId)
  const readyProg = progJson.programs.find((p: any) => p.id === humanPlanProgramId)
  const svcProg = progJson.programs.find((p: any) => p.id === serviceProgramId)
  expect(unprepProg?.humanTrackStatus).toEqual({
    planReady: false,
    hasSupervisor: false,
    teachingMode: null,
    cohortReady: false,
    cohortStatus: null,
    scheduledStartAt: null,
    maximumStudents: null,
    availableSeats: null,
  })
  expect(readyProg?.humanTrackStatus?.planReady).toBe(true)
  expect(readyProg?.humanTrackStatus?.hasSupervisor).toBe(true)
  expect(readyProg?.humanTrackStatus?.cohortReady).toBe(false)
  expect(readyProg?.humanTrackStatus?.cohortStatus).toBe('COLLECTING')
  expect(readyProg?.humanTrackStatus?.scheduledStartAt).toBeNull()
  expect(readyProg?.humanTrackStatus?.maximumStudents).toBe(2)
  expect(readyProg?.humanTrackStatus?.availableSeats).toBe(2)
  expect(svcProg?.humanTrackStatus).toBeUndefined()

  // Reject invalid 3rd student mode ('HYBRID') on POST /api/admissions.
  const badRes = await admissionsApi.POST(
    new NextRequest('http://localhost/api/admissions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fullName: 'طالب تجريبي ثلاثي',
        email: studentAiUnprep.email,
        phone: '+970591234567',
        country: 'الأردن',
        nationalId: '9988776655',
        birthDate: '1995-05-05',
        education: 'BACHELOR',
        program: 'برنامج بلا تجهيز مسبق ' + tag,
        programId: unprepProgramId,
        studyModeChoice: 'HYBRID',
        acknowledged: 'true',
        stagedUpload: 'true',
      }),
    }),
  )
  expect(badRes.status).toBe(400)
  const badBody = await badRes.json()
  expect(badBody.code).toBe('INVALID_STUDY_MODE')

  // Seed paid AI student and paid Human student on the unprepared program (ZERO ProgramLearningPlan exists).
  const aiAppId = appId(studentAiUnprep)
  const humAppId = appId(studentHumanUnprep)
  await seedPaidAdmission({
    id: aiAppId,
    user: studentAiUnprep,
    programId: unprepProgramId,
    programTitle: 'برنامج بلا تجهيز مسبق ' + tag,
    studyModeChoice: 'AI_SELF_STUDY',
  })
  await seedPaidAdmission({
    id: humAppId,
    user: studentHumanUnprep,
    programId: unprepProgramId,
    programTitle: 'برنامج بلا تجهيز مسبق ' + tag,
    studyModeChoice: 'HUMAN_LECTURER',
  })

  await settlePayment.finalizeAdmissionAfterSettlement(db, aiAppId, { source: 'PAYMENT', resume: true })
  await settlePayment.finalizeAdmissionAfterSettlement(db, humAppId, { source: 'PAYMENT', resume: true })

  // AI student activated traditionally with studyMode='AI_SELF_STUDY'.
  const aiEnrollment = await db.enrollment.findUnique({
    where: { userId_programId: { userId: studentAiUnprep.id, programId: unprepProgramId } },
  })
  expect(aiEnrollment?.status).toBe('ACTIVE')
  expect(aiEnrollment?.studyMode).toBe('AI_SELF_STUDY')

  // Human student stays waiting without any premature enrollment or fake plan.
  const humEnrollment = await db.enrollment.findUnique({
    where: { userId_programId: { userId: studentHumanUnprep.id, programId: unprepProgramId } },
  })
  expect(humEnrollment).toBeNull()
  const fakePlan = await db.programLearningPlan.findUnique({ where: { programId: unprepProgramId } })
  expect(fakePlan).toBeNull()

  // Student Human sees WAITING_PREPARATION and canSwitchToAiSelfStudy=true in /api/my/learning-cohorts.
  actor = studentHumanUnprep
  const myCohortsRes = await myCohortsApi.GET()
  expect(myCohortsRes.status).toBe(200)
  const myCohortsJson = await myCohortsRes.json()
  const prePlanRow = myCohortsJson.cohorts.find((c: any) => c.admissionId === humAppId)
  expect(prePlanRow).toBeTruthy()
  expect(prePlanRow.status).toBe('WAITING_PREPARATION')
  expect(prePlanRow.financiallyEligible).toBe(true)
  expect(prePlanRow.canSwitchToAiSelfStudy).toBe(true)

  // The same owned pre-plan application must offer the same program in Campus,
  // without inventing a seat or exposing it to an AI student on that program.
  actor = { ...studentHumanUnprep, status: 'ACTIVE' }
  const campusBeforePlan = await readCampusContext(unprepProgramId)
  const switchCard = campusBeforePlan.cards.find(card => card.label.startsWith('التحويل مجانًا'))
  expect(switchCard?.programId).toBe(unprepProgramId)
  expect(switchCard?.href).toBe('/campus/counter/cohorts?programId=' + unprepProgramId)
  expect(campusBeforePlan.cards.find(card => card.label === 'تتبّع الطلب')?.detail).toContain('لا يوجد حجز مقعد')
  const noOtherProgram = await readCampusContext(humanPlanProgramId)
  expect(noOtherProgram.cards.some(card => card.label.startsWith('التحويل مجانًا'))).toBe(false)
  actor = { ...studentAiUnprep, status: 'ACTIVE' }
  const otherCampus = await readCampusContext(unprepProgramId)
  expect(otherCampus.cards.some(card => card.label.startsWith('التحويل مجانًا'))).toBe(false)

  // Quality Center RBAC: Student & Supervisor blocked; Admin gets separated, deduplicated AI & Human lists.
  actor = studentHumanUnprep
  expect((await readinessApi.GET(new NextRequest('http://localhost/api/admin/program-readiness'))).status).toBe(401)
  actor = supervisor
  expect((await readinessApi.GET(new NextRequest('http://localhost/api/admin/program-readiness'))).status).toBe(401)

  actor = admin
  const readinessRes = await readinessApi.GET(new NextRequest('http://localhost/api/admin/program-readiness'))
  expect(readinessRes.status).toBe(200)
  const readinessJson = await readinessRes.json()
  const aiCard = readinessJson.aiReadinessItems.find((p: any) => p.id === unprepProgramId)
  const humCard = readinessJson.humanReadinessItems.find((p: any) => p.id === unprepProgramId)
  expect(aiCard).toBeTruthy()
  expect(aiCard.aiTrack.applicantsCount).toBe(1) // deduplicated: 1 admission + 1 enrollment of same student = 1!
  expect(aiCard.aiTrack.enrolledCount).toBe(1)
  expect(aiCard.aiTrack.financiallyReadyCount).toBe(1)
  expect(humCard).toBeTruthy()
  expect(humCard.humanTrack.applicantsCount).toBe(1)
  expect(humCard.humanTrack.financiallyReadyCount).toBe(1)
  expect(humCard.humanTrack.launchEligibleCount).toBe(1)
  expect(humCard.humanTrack.planStatus).toBe('NONE')
  expect(humCard.humanTrack.availableSeats).toBeNull()

  // Pre-plan / pre-cohort refund RBAC: Supervisor gets 403.
  actor = supervisor
  const supRefundRes = await preCohortRefundsApi.GET(
    new NextRequest(`http://localhost/api/learning-cohorts/pre-cohort-refunds?programId=${unprepProgramId}`),
  )
  expect(supRefundRes.status).toBe(403)

  // Admin requests pre-plan refund (cohortId: null) for Human waiting student.
  actor = admin
  const reqRefundRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'refund',
        programId: unprepProgramId,
        admissionId: humAppId,
        reason: 'استرداد قبل تجهيز الخطة والدفعة',
      }),
    }),
  )
  expect(reqRefundRes.status).toBe(201)
  const reqRefundJson = await reqRefundRes.json()
  const preRefundId = reqRefundJson.refund.id as string
  expect(reqRefundJson.refund.cohortId).toBeNull()
  expect(reqRefundJson.refund.dueCents).toBe(50000)

  // Duplicate refund request on same payment is blocked with 409.
  const dupRefundRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'refund',
        programId: unprepProgramId,
        admissionId: humAppId,
        reason: 'محاولة تكرار استرداد',
      }),
    }),
  )
  expect(dupRefundRes.status).toBe(409)

  actor = { ...studentHumanUnprep, status: 'ACTIVE' }
  const campusRefundPending = await readCampusContext(unprepProgramId)
  expect(campusRefundPending.cards.some(card => card.label.startsWith('التحويل مجانًا'))).toBe(false)

  // While refund is pending (REQUESTED), student cannot switch to AI.
  actor = studentHumanUnprep
  const blockedSwitch = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: humAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
    }),
  )
  expect(blockedSwitch.status).toBe(409)

  // Post-activation refund ban still applies to active AI student on pre-cohort endpoint!
  actor = admin
  const activeRefundBlocked = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'refund',
        programId: unprepProgramId,
        admissionId: aiAppId,
        reason: 'محاولة استرداد بعد بدء الدراسة',
      }),
    }),
  )
  expect(activeRefundBlocked.status).toBe(409)

  // Admin settles pre-plan refund: APPROVED -> PAID.
  const approveRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'settleRefund',
        programId: unprepProgramId,
        refundId: preRefundId,
        decision: 'APPROVED',
        reason: 'اعتماد الاسترداد قبل الدفعة',
      }),
    }),
  )
  expect(approveRes.status).toBe(200)

  const payRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'settleRefund',
        programId: unprepProgramId,
        refundId: preRefundId,
        decision: 'PAID',
        reason: 'تم صرف المبلغ للعميل',
        payoutReference: 'BANK-PRE-' + tag,
        paidCents: 50000,
        currency: 'USD',
      }),
    }),
  )
  expect(payRes.status).toBe(200)

  // Tracking API parity (dot d4120db): GET /api/admissions?mine=1 matches getAdmissionTuitionPlan after PAID refund!
  actor = studentHumanUnprep
  const [trackRes, planTotals] = await Promise.all([
    admissionsApi.GET(new NextRequest('http://localhost/api/admissions?mine=1')),
    tuitionInstallments.getAdmissionTuitionPlan(humAppId),
  ])
  expect(trackRes.status).toBe(200)
  const trackJson = await trackRes.json()
  const trackedApp = trackJson.applications.find((a: any) => a.id === humAppId)
  expect(planTotals?.paidTuition).toBe(0)
  expect(planTotals?.remainingTuition).toBe(500)
  expect(trackedApp?.tuitionPlan?.paidTuition).toBe(0)
  expect(trackedApp?.tuitionPlan?.remainingTuition).toBe(500)
  expect(trackedApp?.hasPaidRefund).toBe(true)

  // Switching to AI after PAID refund succeeds (0 fee) but MUST NOT activate enrollment using refunded payment!
  const switchAfterRefund = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: humAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
    }),
  )
  expect(switchAfterRefund.status).toBe(200)
  const switchAfterRefundJson = await switchAfterRefund.json()
  expect(switchAfterRefundJson.feeCents).toBe(0)
  expect(switchAfterRefundJson.activated).toBe(false)
  const stillNoEnrollment = await db.enrollment.findUnique({
    where: { userId_programId: { userId: studentHumanUnprep.id, programId: unprepProgramId } },
  })
  expect(stillNoEnrollment).toBeNull()
})

test('2) Approved human plan: AI skips waiting & sees traditional books without milestone leak; Human waits with zero early access', async () => {
  if (!url) return

  const ai2AppId = appId(studentAiOnHumanPlan)
  const hum2AppId = appId(studentHumanReady)
  await seedPaidAdmission({
    id: ai2AppId,
    user: studentAiOnHumanPlan,
    programId: humanPlanProgramId,
    programTitle: 'برنامج بخطة بشرية معتمدة ' + tag,
    studyModeChoice: 'AI_SELF_STUDY',
  })
  await seedPaidAdmission({
    id: hum2AppId,
    user: studentHumanReady,
    programId: humanPlanProgramId,
    programTitle: 'برنامج بخطة بشرية معتمدة ' + tag,
    studyModeChoice: 'HUMAN_LECTURER',
  })

  await settlePayment.finalizeAdmissionAfterSettlement(db, ai2AppId, { source: 'PAYMENT', resume: true })
  await settlePayment.finalizeAdmissionAfterSettlement(db, hum2AppId, { source: 'PAYMENT', resume: true })

  // AI student on human-plan program activates immediately, gets studyMode='AI_SELF_STUDY', and NO waiting registration.
  const ai2Enr = await db.enrollment.findUnique({
    where: { userId_programId: { userId: studentAiOnHumanPlan.id, programId: humanPlanProgramId } },
  })
  expect(ai2Enr?.status).toBe('ACTIVE')
  expect(ai2Enr?.studyMode).toBe('AI_SELF_STUDY')
  expect(await db.learningWaitingRegistration.findUnique({ where: { admissionId: ai2AppId } })).toBeNull()

  // AI student sees traditional book ONLY — never unreleased human-cohort milestone book!
  const aiVisibleBooks = await db.book.findMany({
    where: { programId: humanPlanProgramId, ...materialPolicy.visibleStudyBooks(studentAiOnHumanPlan.id) },
    select: { id: true },
  })
  const aiBookIds = aiVisibleBooks.map((b) => b.id)
  expect(aiBookIds).toEqual([tradBookId])
  expect(aiBookIds).not.toContain(milestoneBookId)
  expect(aiBookIds).not.toContain(unlinkedDraftBookId)

  // Human student stays in LearningWaitingRegistration with ZERO enrollment and ZERO book visibility!
  const hum2Waiting = await db.learningWaitingRegistration.findUnique({ where: { admissionId: hum2AppId } })
  expect(hum2Waiting).toBeTruthy()
  expect(hum2Waiting?.activatedAt).toBeNull()
  expect(
    await db.enrollment.findUnique({
      where: { userId_programId: { userId: studentHumanReady.id, programId: humanPlanProgramId } },
    }),
  ).toBeNull()
  const humVisibleBooks = await db.book.findMany({
    where: { programId: humanPlanProgramId, ...materialPolicy.visibleStudyBooks(studentHumanReady.id) },
    select: { id: true },
  })
  expect(humVisibleBooks).toHaveLength(0)

  // Assign hum2 to readyCohortId and verify real availableSeats drops from 2 -> 1 in /api/programs.
  actor = admin
  const rev = (await db.learningCohort.findUniqueOrThrow({ where: { id: readyCohortId } })).revision
  const assignRes = await cohortsApi.PATCH(
    new NextRequest('http://localhost/api/learning-cohorts', {
      method: 'PATCH',
      body: JSON.stringify({ cohortId: readyCohortId, revision: rev, action: 'addWaiting', admissionId: hum2AppId }),
    }),
  )
  expect(assignRes.status).toBe(200)

  const progRes = await programsApi.GET(new NextRequest('http://localhost/api/programs?summary=1'))
  const progJson = await progRes.json()
  const readyProg = progJson.programs.find((p: any) => p.id === humanPlanProgramId)
  expect(readyProg?.humanTrackStatus?.availableSeats).toBe(1)
})

test('3) Free switch HUMAN->AI: zero fee, frees seat, activates AI enrollment, idempotent, blocks reverse switch, blocks SELF_STUDY launch', async () => {
  if (!url) return

  const swAppId = appId(studentSwitch)
  await seedPaidAdmission({
    id: swAppId,
    user: studentSwitch,
    programId: humanPlanProgramId,
    programTitle: 'برنامج بخطة بشرية معتمدة ' + tag,
    studyModeChoice: 'HUMAN_LECTURER',
  })
  await settlePayment.finalizeAdmissionAfterSettlement(db, swAppId, { source: 'PAYMENT', resume: true })

  // Assign studentSwitch to readyCohortId (occupying the 2nd and final seat).
  actor = admin
  const revBefore = (await db.learningCohort.findUniqueOrThrow({ where: { id: readyCohortId } })).revision
  const addRes = await cohortsApi.PATCH(
    new NextRequest('http://localhost/api/learning-cohorts', {
      method: 'PATCH',
      body: JSON.stringify({ cohortId: readyCohortId, revision: revBefore, action: 'addWaiting', admissionId: swAppId }),
    }),
  )
  expect(addRes.status).toBe(200)

  // Reverse switch targetMode='HUMAN_LECTURER' rejected with 409.
  actor = studentSwitch
  const revSwitchRes = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: swAppId, targetMode: 'HUMAN_LECTURER', confirmed: true }),
    }),
  )
  expect(revSwitchRes.status).toBe(409)

  // Free switch HUMAN -> AI succeeds with 0 fee, frees cohort seat, activates AI_SELF_STUDY enrollment.
  const swRes = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: swAppId, targetMode: 'AI_SELF_STUDY', reason: 'أرغب بالبدء الفوري', confirmed: true }),
    }),
  )
  expect(swRes.status).toBe(200)
  const swJson = await swRes.json()
  expect(swJson.feeCents).toBe(0)
  expect(swJson.activated).toBe(true)
  expect(swJson.studyModeChoice).toBe('AI_SELF_STUDY')
  expect(swJson.initialStudyModeChoice).toBe('HUMAN_LECTURER')
  expect(swJson.enrollmentStudyMode).toBe('AI_SELF_STUDY')

  // Zero transfer/deferral fee invoices issued.
  const feeRows = await db.payment.findMany({
    where: { userId: studentSwitch.id, purpose: { in: ['COHORT_TRANSFER_FEE', 'COHORT_DEFERRAL_FEE'] } },
  })
  expect(feeRows).toHaveLength(0)

  // Seat freed & waiting history preserved.
  const waitingRow = await db.learningWaitingRegistration.findUnique({ where: { admissionId: swAppId } })
  expect(waitingRow?.cohortId).toBeNull()
  expect(waitingRow?.releasedAt).not.toBeNull()
  const historyRow = await db.learningCohortWaitingHistory.findUnique({
    where: { cohortId_admissionId: { cohortId: readyCohortId, admissionId: swAppId } },
  })
  expect(historyRow?.releasedAt).not.toBeNull()

  // Idempotent repeat switch returns 200 with alreadySwitched=true and no duplicate enrollment.
  const swRetry = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: swAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
    }),
  )
  expect(swRetry.status).toBe(200)
  expect((await swRetry.json()).alreadySwitched).toBe(true)
  const enrCount = await db.enrollment.count({
    where: { userId: studentSwitch.id, programId: humanPlanProgramId },
  })
  expect(enrCount).toBe(1)

  // Launching a cohort on a SELF_STUDY plan is strictly refused with 409.
  actor = admin
  const selfRev = (await db.learningCohort.findUniqueOrThrow({ where: { id: selfCohortId } })).revision
  const selfLaunchRes = await launchApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/launch', {
      method: 'POST',
      body: JSON.stringify({ cohortId: selfCohortId, revision: selfRev }),
    }),
  )
  expect(selfLaunchRes.status).toBe(409)
})

test('4) True Concurrency Race: simultaneous student switch vs admin cohort launch yields strictly one winner and consistent final state', async () => {
  if (!url) return

  await db.learningCohort.create({
    data: {
      id: raceCohortId,
      programId: humanPlanProgramId,
      title: 'دفعة سباق الإطلاق والتحويل',
      status: 'SCHEDULE_APPROVED',
      planRevision: 1,
      startPolicy: 'MANUAL',
      minimumStudents: null,
      maximumStudents: 5,
      scheduledStartAt: new Date(Date.now() - 60_000),
    },
  })

  // Now that a SCHEDULE_APPROVED cohort with an approved start date exists on humanPlanProgramId,
  // GET /api/programs reports the approved date, but seats only from the collecting cohort.
  const approvedProgRes = await programsApi.GET(new NextRequest('http://localhost/api/programs?summary=1'))
  const approvedProgJson = await approvedProgRes.json()
  const approvedReadyProg = approvedProgJson.programs.find((p: any) => p.id === humanPlanProgramId)
  expect(approvedReadyProg?.humanTrackStatus?.planReady).toBe(true)
  expect(approvedReadyProg?.humanTrackStatus?.cohortReady).toBe(true)
  expect(approvedReadyProg?.humanTrackStatus?.cohortStatus).toBe('SCHEDULE_APPROVED')
  expect(approvedReadyProg?.humanTrackStatus?.scheduledStartAt).not.toBeNull()
  expect(approvedReadyProg?.humanTrackStatus?.maximumStudents).toBe(5)
  // Five unused places in the approved roster are not open for placement.
  expect(approvedReadyProg?.humanTrackStatus?.availableSeats).toBe(1)

  // With no collecting roster, the approved date still appears but no seats are advertised.
  await db.learningCohort.update({ where: { id: readyCohortId }, data: { status: 'CANCELLED' } })
  try {
    const closedOnly = await (await programsApi.GET(new NextRequest('http://localhost/api/programs?summary=1'))).json()
    const status = closedOnly.programs.find((p: any) => p.id === humanPlanProgramId)?.humanTrackStatus
    expect(status).toMatchObject({ cohortReady: true, cohortStatus: 'SCHEDULE_APPROVED', maximumStudents: 5, availableSeats: null })
  } finally {
    await db.learningCohort.update({ where: { id: readyCohortId }, data: { status: 'COLLECTING' } })
  }

  const raceAppId = appId(studentRace)
  const buddyAppId = appId(studentBuddy)
  await seedPaidAdmission({
    id: raceAppId,
    user: studentRace,
    programId: humanPlanProgramId,
    programTitle: 'برنامج بخطة بشرية معتمدة ' + tag,
    studyModeChoice: 'HUMAN_LECTURER',
  })
  await seedPaidAdmission({
    id: buddyAppId,
    user: studentBuddy,
    programId: humanPlanProgramId,
    programTitle: 'برنامج بخطة بشرية معتمدة ' + tag,
    studyModeChoice: 'HUMAN_LECTURER',
  })
  await settlePayment.finalizeAdmissionAfterSettlement(db, raceAppId, { source: 'PAYMENT', resume: true })
  await settlePayment.finalizeAdmissionAfterSettlement(db, buddyAppId, { source: 'PAYMENT', resume: true })

  // Place both students directly in raceCohortId (already SCHEDULE_APPROVED).
  await db.learningWaitingRegistration.updateMany({
    where: { admissionId: { in: [raceAppId, buddyAppId] } },
    data: { cohortId: raceCohortId },
  })
  const raceRevision = (await db.learningCohort.findUniqueOrThrow({ where: { id: raceCohortId } })).revision

  // Use a separate actor per concurrent call via sequential-safe wrapper or dedicated auth stub:
  // Because requireUser() reads `actor` synchronously on entry before the first await,
  // we set actor immediately before invoking each promise constructor.
  actor = studentRace
  const switchPromise = switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: raceAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
    }),
  )
  actor = admin
  const launchPromise = launchApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/launch', {
      method: 'POST',
      body: JSON.stringify({ cohortId: raceCohortId, revision: raceRevision }),
    }),
  )

  const [swRes, launchRes] = await Promise.all([switchPromise, launchPromise])
  expect([200, 409]).toContain(swRes.status)
  expect([200, 409]).toContain(launchRes.status)

  // Final database state for studentRace must be 100% mutually exclusive and consistent:
  const [raceEnrollments, raceWaiting, raceApp, raceFeeInvoices] = await Promise.all([
    db.enrollment.findMany({ where: { userId: studentRace.id, programId: humanPlanProgramId } }),
    db.learningWaitingRegistration.findUnique({ where: { admissionId: raceAppId } }),
    db.admissionApplication.findUniqueOrThrow({ where: { id: raceAppId } }),
    db.payment.findMany({ where: { userId: studentRace.id, purpose: { in: ['COHORT_TRANSFER_FEE', 'COHORT_DEFERRAL_FEE'] } } }),
  ])

  expect(raceFeeInvoices).toHaveLength(0)

  if (swRes.status === 200) {
    // Switch won: studentRace is AI_SELF_STUDY, released from waiting, never activated by cohort launch!
    expect(raceApp.studyModeChoice).toBe('AI_SELF_STUDY')
    expect(raceWaiting?.releasedAt).not.toBeNull()
    expect(raceWaiting?.activatedAt).toBeNull()
    expect(raceEnrollments).toHaveLength(1)
    expect(raceEnrollments[0].studyMode).toBe('AI_SELF_STUDY')
  } else {
    // Launch won: studentRace was activated as HUMAN_LECTURER, switch was rejected 409!
    expect(launchRes.status).toBe(200)
    expect(swRes.status).toBe(409)
    expect(raceApp.studyModeChoice).toBe('HUMAN_LECTURER')
    expect(raceWaiting?.activatedAt).not.toBeNull()
    expect(raceWaiting?.releasedAt).toBeNull()
    expect(raceEnrollments).toHaveLength(1)
    expect(raceEnrollments[0].studyMode).toBe('HUMAN_LECTURER')

    // Post-launch switch attempt MUST also be rejected 409!
    actor = studentRace
    const postLaunchSwitch = await switchApi.POST(
      new NextRequest('http://localhost/api/my/study-mode-switch', {
        method: 'POST',
        body: JSON.stringify({ admissionId: raceAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
      }),
    )
    expect(postLaunchSwitch.status).toBe(409)
  }
})

test('5) Post-switch activation fault recovery: preserves saved AI_SELF_STUDY + released seat, exposes resume path in tracking and my/learning-cohorts, and retry activates strictly one enrollment with zero fee', async () => {
  if (!url) return

  const faultAppId = appId(studentFault)
  await seedPaidAdmission({
    id: faultAppId,
    user: studentFault,
    programId: humanPlanProgramId,
    programTitle: 'برنامج بخطة بشرية معتمدة ' + tag,
    studyModeChoice: 'HUMAN_LECTURER',
  })
  await settlePayment.finalizeAdmissionAfterSettlement(db, faultAppId, { source: 'PAYMENT', resume: true })

  // Inject a one-time post-commit activation fault during the student's free switch.
  actor = studentFault
  failNextEnrollmentCreate = true
  const firstSwitchRes = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: faultAppId, targetMode: 'AI_SELF_STUDY', reason: 'اختبار تعافي التفعيل', confirmed: true }),
    }),
  )
  expect(firstSwitchRes.status).toBe(200)
  const firstJson = await firstSwitchRes.json()
  expect(firstJson.ok).toBe(true)
  expect(firstJson.feeCents).toBe(0)
  expect(firstJson.studyModeChoice).toBe('AI_SELF_STUDY')
  expect(firstJson.activated).toBe(false)
  expect(firstJson.activationPending).toBe(true)
  expect(firstJson.canResumeActivation).toBe(true)
  expect(typeof firstJson.activationError).toBe('string')

  // Waiting seat is already released and never re-reserved.
  const waitingAfterFault = await db.learningWaitingRegistration.findUnique({ where: { admissionId: faultAppId } })
  expect(waitingAfterFault?.releasedAt).not.toBeNull()
  expect(waitingAfterFault?.cohortId).toBeNull()

  // Both tracking (/api/admissions) and student cohorts (/api/my/learning-cohorts) still expose the saved AI mode + resume action after reload!
  const trackRes = await admissionsApi.GET(new NextRequest('http://localhost/api/admissions?ref=REF-' + faultAppId))
  expect(trackRes.status).toBe(200)
  const trackJson = await trackRes.json()
  expect(trackJson.application.studyModeChoice).toBe('AI_SELF_STUDY')
  expect(trackJson.application.canResumeAiActivation).toBe(true)
  expect(trackJson.application.canSwitchToAiSelfStudy).toBe(false)

  const myCohortsRes = await myCohortsApi.GET()
  expect(myCohortsRes.status).toBe(200)
  const myCohortsJson = await myCohortsRes.json()
  const pendingRow = myCohortsJson.cohorts.find((c: any) => c.admissionId === faultAppId)
  expect(pendingRow).toBeTruthy()
  expect(pendingRow.status).toBe('SWITCHED_ACTIVATION_PENDING')
  expect(pendingRow.studyModeChoice).toBe('AI_SELF_STUDY')
  expect(pendingRow.canResumeAiActivation).toBe(true)

  // Quality Center distinguishes paid-pending AI student (financiallyReadyCount = enrolledCount + 1)
  // without leaking them into humanTrack.launchEligibleCount.
  actor = admin
  const qcBeforeRes = await readinessApi.GET(new NextRequest('http://localhost/api/admin/program-readiness?programId=' + humanPlanProgramId))
  expect(qcBeforeRes.status).toBe(200)
  const qcBefore = (await qcBeforeRes.json()).item
  expect(qcBefore.aiTrack.financiallyReadyCount).toBe(qcBefore.aiTrack.enrolledCount + 1)

  // Unpaid student who switches HUMAN -> AI must have canResumeAiActivation=false in BOTH
  // tracking (/api/admissions) and student cohorts (/api/my/learning-cohorts), and must NOT
  // inflate aiTrack.financiallyReadyCount in Quality Center.
  const unpaidAppId = appId(studentUnpaidSwitch)
  await db.admissionApplication.create({
    data: {
      id: unpaidAppId,
      reference: 'REF-' + unpaidAppId,
      fullName: studentUnpaidSwitch.name,
      email: studentUnpaidSwitch.email,
      phone: '+970591234567',
      country: 'الأردن',
      education: 'BACHELOR',
      program: 'برنامج بخطة بشرية معتمدة ' + tag,
      programId: humanPlanProgramId,
      userId: studentUnpaidSwitch.id,
      status: 'AWAITING_TUITION',
      approvedAt: new Date(),
      studyModeChoice: 'HUMAN_LECTURER',
      initialStudyModeChoice: 'HUMAN_LECTURER',
      deferredStudyProgramId: humanPlanProgramId,
      acknowledged: true,
      acknowledgedAt: new Date(),
    },
  })
  await db.payment.createMany({
    data: [
      {
        id: unpaidAppId + '-fee',
        admissionId: unpaidAppId,
        userId: studentUnpaidSwitch.id,
        invoiceNo: 'INV-FEE-' + unpaidAppId,
        purpose: 'APPLICATION_FEE',
        description: 'رسوم تقديم',
        amount: 30,
        amountCents: 3000,
        status: 'PAID',
        receiptNo: 'REC-FEE-' + unpaidAppId,
        paidAt,
        payerName: studentUnpaidSwitch.name,
        payerEmail: studentUnpaidSwitch.email,
      },
      {
        id: unpaidAppId + '-tui',
        admissionId: unpaidAppId,
        userId: studentUnpaidSwitch.id,
        invoiceNo: 'INV-TUI-' + unpaidAppId,
        purpose: 'TUITION',
        description: 'رسوم دراسية غير مدفوعة',
        amount: 500,
        amountCents: 50000,
        status: 'UNPAID',
        payerName: studentUnpaidSwitch.name,
        payerEmail: studentUnpaidSwitch.email,
      },
    ],
  })
  actor = studentUnpaidSwitch
  const unpaidSwitchRes = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: unpaidAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
    }),
  )
  expect(unpaidSwitchRes.status).toBe(200)
  expect((await unpaidSwitchRes.json()).activated).toBe(false)

  const unpaidTrack = await (await admissionsApi.GET(new NextRequest('http://localhost/api/admissions?ref=REF-' + unpaidAppId))).json()
  expect(unpaidTrack.application.studyModeChoice).toBe('AI_SELF_STUDY')
  expect(unpaidTrack.application.canResumeAiActivation).toBe(false)

  const unpaidCohorts = await (await myCohortsApi.GET()).json()
  const unpaidRow = unpaidCohorts.cohorts.find((c: any) => c.admissionId === unpaidAppId)
  expect(unpaidRow?.status).toBe('SWITCHED_ACTIVATION_PENDING')
  expect(unpaidRow?.financiallyEligible).toBe(false)
  expect(unpaidRow?.canResumeAiActivation).toBe(false)

  actor = admin
  const qcWithUnpaid = (await (await readinessApi.GET(new NextRequest('http://localhost/api/admin/program-readiness?programId=' + humanPlanProgramId))).json()).item
  expect(qcWithUnpaid.aiTrack.financiallyReadyCount).toBe(qcBefore.aiTrack.financiallyReadyCount)
  expect(qcWithUnpaid.aiTrack.applicantsCount).toBe(qcBefore.aiTrack.applicantsCount + 1)

  // Retry switch/resume for paid studentFault after transient fault clears: activates strictly 1 AI_SELF_STUDY enrollment, 0 fees, no re-reservation.
  actor = studentFault
  const retryRes = await switchApi.POST(
    new NextRequest('http://localhost/api/my/study-mode-switch', {
      method: 'POST',
      body: JSON.stringify({ admissionId: faultAppId, targetMode: 'AI_SELF_STUDY', confirmed: true }),
    }),
  )
  expect(retryRes.status).toBe(200)
  const retryJson = await retryRes.json()
  expect(retryJson.ok).toBe(true)
  expect(retryJson.alreadySwitched).toBe(true)
  expect(retryJson.feeCents).toBe(0)
  expect(retryJson.activated).toBe(true)
  expect(retryJson.activationPending).toBe(false)
  expect(retryJson.enrollmentStudyMode).toBe('AI_SELF_STUDY')

  const [enrRows, feeRows, waitingAfterResume] = await Promise.all([
    db.enrollment.findMany({ where: { userId: studentFault.id, programId: humanPlanProgramId } }),
    db.payment.findMany({ where: { userId: studentFault.id, purpose: { in: ['COHORT_TRANSFER_FEE', 'COHORT_DEFERRAL_FEE'] } } }),
    db.learningWaitingRegistration.findUnique({ where: { admissionId: faultAppId } }),
  ])
  expect(enrRows).toHaveLength(1)
  expect(enrRows[0].studyMode).toBe('AI_SELF_STUDY')
  expect(feeRows).toHaveLength(0)
  expect(waitingAfterResume?.releasedAt).not.toBeNull()
  expect(waitingAfterResume?.cohortId).toBeNull()

  actor = admin
  const qcAfter = (await (await readinessApi.GET(new NextRequest('http://localhost/api/admin/program-readiness?programId=' + humanPlanProgramId))).json()).item
  expect(qcAfter.aiTrack.enrolledCount).toBe(qcBefore.aiTrack.enrolledCount + 1)
  expect(qcAfter.aiTrack.financiallyReadyCount).toBe(qcBefore.aiTrack.financiallyReadyCount)

  // Bare scholarshipFull=true flag WITHOUT a documented WAIVED/PAID tuition row must NOT pass
  // either AI activation readiness or human waiting eligibility; documented WAIVED tuition MUST pass.
  const waitingMod = await import('../../src/lib/learning-waiting-registration')
  await db.admissionApplication.update({ where: { id: unpaidAppId }, data: { scholarshipFull: true } })
  const aiBareFlag = await waitingMod.eligibleAiSelfStudyAdmissions(db, humanPlanProgramId, [{ admissionId: unpaidAppId, userId: studentUnpaidSwitch.id, programId: humanPlanProgramId }])
  expect(aiBareFlag.has(unpaidAppId)).toBe(false)
  await db.admissionApplication.update({ where: { id: unpaidAppId }, data: { studyModeChoice: 'HUMAN_LECTURER' } })
  const humanBareFlag = await waitingMod.eligibleWaitingAdmissions(db, humanPlanProgramId, [{ admissionId: unpaidAppId, userId: studentUnpaidSwitch.id, programId: humanPlanProgramId }])
  expect(humanBareFlag.has(unpaidAppId)).toBe(false)

  // Documented WAIVED full-scholarship tuition row passes BOTH modes according to each admission's mode.
  await db.payment.update({
    where: { id: unpaidAppId + '-tui' },
    data: { status: 'WAIVED', amount: 0, amountCents: 0, waivedAmount: 500, waivedAmountCents: 50000, originalAmount: 500, originalAmountCents: 50000, waiverType: 'FULL_SCHOLARSHIP', waiverStatus: 'APPROVED' },
  })
  const humanDocWaived = await waitingMod.eligibleWaitingAdmissions(db, humanPlanProgramId, [{ admissionId: unpaidAppId, userId: studentUnpaidSwitch.id, programId: humanPlanProgramId }])
  expect(humanDocWaived.has(unpaidAppId)).toBe(true)
  await db.admissionApplication.update({ where: { id: unpaidAppId }, data: { studyModeChoice: 'AI_SELF_STUDY' } })
  const aiDocWaived = await waitingMod.eligibleAiSelfStudyAdmissions(db, humanPlanProgramId, [{ admissionId: unpaidAppId, userId: studentUnpaidSwitch.id, programId: humanPlanProgramId }])
  expect(aiDocWaived.has(unpaidAppId)).toBe(true)
  // And AI_SELF_STUDY is strictly excluded from human waiting/launch eligibility even with documented waiver!
  const humanExcludesAi = await waitingMod.eligibleWaitingAdmissions(db, humanPlanProgramId, [{ admissionId: unpaidAppId, userId: studentUnpaidSwitch.id, programId: humanPlanProgramId }])
  expect(humanExcludesAi.has(unpaidAppId)).toBe(false)

  // Pre-cohort refund POST creation enforces exact same eligibility as GET:
  // 1) Unactivated AI_SELF_STUDY admission -> 409
  actor = admin
  const aiPreRefundRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'refund',
        programId: humanPlanProgramId,
        admissionId: unpaidAppId,
        reason: 'محاولة استرداد على طلب ذاتي غير مفعّل',
      }),
    }),
  )
  expect(aiPreRefundRes.status).toBe(409)
  expect((await aiPreRefundRes.json()).error).toContain('المسار البشري')

  // 2) Closed / REJECTED human-track admission -> 409
  await db.admissionApplication.update({
    where: { id: unpaidAppId },
    data: { studyModeChoice: 'HUMAN_LECTURER', status: 'REJECTED' },
  })
  const rejectedPreRefundRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'refund',
        programId: humanPlanProgramId,
        admissionId: unpaidAppId,
        reason: 'محاولة استرداد على طلب مرفوض مغلق',
      }),
    }),
  )
  expect(rejectedPreRefundRes.status).toBe(409)
  expect((await rejectedPreRefundRes.json()).error).toContain('مغلقة')

  // 3) Waiting student already attached to an active cohort (hum2AppId in readyCohortId) -> 409
  //    directing admin to the cohort's own refund route without creating a pre-cohort claim.
  const hum2AppId = appId(studentHumanReady)
  const cohortAttachedPreRefundRes = await preCohortRefundsApi.POST(
    new NextRequest('http://localhost/api/learning-cohorts/pre-cohort-refunds', {
      method: 'POST',
      body: JSON.stringify({
        action: 'refund',
        programId: humanPlanProgramId,
        admissionId: hum2AppId,
        reason: 'محاولة استرداد ما قبل الدفعة لطالب مرتبط بدفعة قائمة',
      }),
    }),
  )
  expect(cohortAttachedPreRefundRes.status).toBe(409)
  expect((await cohortAttachedPreRefundRes.json()).error).toContain('مرتبط بدفعة قائمة')
  const strayClaims = await db.learningCohortRefundRequest.count({
    where: { programId: humanPlanProgramId, cohortId: null, userId: { in: [studentUnpaidSwitch.id, studentHumanReady.id] } },
  })
  expect(strayClaims).toBe(0)
})


test('6) Legacy unpaid applications can choose either study mode once, preserving booking and installments, with no premature enrollment or race leak', async () => {
  if (!url) return
  const [human, ai, paid, explicit, started, refund, race, double, unprepared, defaultAi, defaultInstallment, sameChoice] = legacyStudents
  await db.program.create({data:{
    id:legacyProgramId,slug:legacyProgramId,titleAr:'Legacy choice fixture',description:'Synthetic legacy applications',
    category:'DIPLOMA',active:true,price:500,maxStudyDays:365,registrationStatus:'OPEN',
  }})
  await db.programLearningPlan.create({data:{
    programId:legacyProgramId,supervisorId:supervisor.id,status:'APPROVED',approvedAt:new Date(),
    teachingMode:'HUMAN_LED',contentPolicy:'PRELOADED',startPolicy:'MANUAL',deferredEnrollmentEnabled:true,
  }})
  for (const student of legacyStudents) {
    const id=appId(student,'legacy')
    const programId=student===unprepared?unprepProgramId:legacyProgramId
    await seedPaidAdmission({id,user:student,programId,programTitle:'Legacy fixture',studyModeChoice:student===explicit?'AI_SELF_STUDY':null})
    if(student!==paid) await db.payment.update({where:{id:id+'-tui'},data:{status:'UNPAID',paidAt:null,receiptNo:null}})
    await db.tuitionInstallmentAppeal.create({data:{
      admissionId:id,userId:student.id,programId,requestedInitialAmount:100,
      status:student===ai?'PENDING':'APPROVED',approvedInitialAmount:student===ai?null:100,
      proposedSchedule:'Synthetic schedule',
    }})
  }
  const choose=(student:typeof human,mode:'AI_SELF_STUDY'|'HUMAN_LECTURER',id=appId(student,'legacy'))=>{
    actor=student
    return switchApi.POST(new NextRequest('http://localhost/api/my/study-mode-switch',{
      method:'POST',body:JSON.stringify({admissionId:id,targetMode:mode,legacyChoice:true}),
    }))
  }
  const listChoices=async(student:typeof human)=>{
    actor=student
    const res=await myCohortsApi.GET()
    expect(res.status).toBe(200)
    return (await res.json()).legacyStudyChoices as {id:string;programId:string}[]
  }
  await db.enrollment.create({data:{userId:started.id,programId:unprepProgramId,status:'ACTIVE'}})
  await db.learningCohortRefundRequest.create({data:{
    programId:legacyProgramId,userId:refund.id,admissionId:appId(refund,'legacy'),dueCents:0,
    reason:'Synthetic pending refund',requestedById:admin.id,status:'REQUESTED',
  }})
  for (const [student,mode] of [[human,'HUMAN_LECTURER'],[ai,'AI_SELF_STUDY']] as const) {
    const id=appId(student,'legacy')
    expect(await listChoices(student)).toEqual([expect.objectContaining({id,programId:legacyProgramId})])
    const beforePayments=await db.payment.findMany({where:{admissionId:id},orderBy:{id:'asc'}})
    const beforeAppeals=await db.tuitionInstallmentAppeal.findMany({where:{admissionId:id},orderBy:{id:'asc'}})
    const res=await choose(student,mode)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({studyModeChoice:mode,feeCents:0,alreadySelected:false})
    expect(await db.admissionApplication.findUnique({where:{id}})).toMatchObject({
      studyModeChoice:mode,initialStudyModeChoice:mode,status:'AWAITING_TUITION',
      deferredStudyProgramId:mode==='HUMAN_LECTURER'?legacyProgramId:null,
    })
    expect(await db.payment.findMany({where:{admissionId:id},orderBy:{id:'asc'}})).toEqual(beforePayments)
    expect(await db.tuitionInstallmentAppeal.findMany({where:{admissionId:id},orderBy:{id:'asc'}})).toEqual(beforeAppeals)
    expect(await db.enrollment.count({where:{userId:student.id}})).toBe(0)
    expect(await db.learningWaitingRegistration.count({where:{admissionId:id}})).toBe(0)
    expect(await listChoices(student)).toEqual([])
    expect((await (await choose(student,mode)).json()).alreadySelected).toBe(true)
    expect((await choose(student,mode==='HUMAN_LECTURER'?'AI_SELF_STUDY':'HUMAN_LECTURER')).status).toBe(409)
    expect(await db.auditLog.count({where:{entityId:id,action:'LEGACY_STUDY_MODE_SELECTED'}})).toBe(1)
    if(mode==='HUMAN_LECTURER') {
      actor=student
      const body=await (await myCohortsApi.GET()).json()
      expect(body.cohorts).toContainEqual(expect.objectContaining({admissionId:id,financiallyEligible:false,studyModeChoice:mode}))
    }
  }
  for(const student of [paid,explicit,started,refund,unprepared]){
    expect(await listChoices(student)).toEqual([])
    expect((await choose(student,'HUMAN_LECTURER')).status).toBe(409)
  }
  // The existing locked rejection must remain unchanged; only the student's
  // read surface now explains the reason even when there is no waiting row.
  actor=refund
  const blockedBody=await (await myCohortsApi.GET()).json()
  expect(blockedBody.legacyStudyChoices).toEqual([])
  expect(blockedBody.blockedLegacyStudyChoices).toEqual([expect.objectContaining({id:appId(refund,'legacy'),programId:legacyProgramId})])
  expect((await choose(refund,'AI_SELF_STUDY')).status).toBe(409)
  expect(await db.admissionApplication.findUniqueOrThrow({where:{id:appId(refund,'legacy')}})).toMatchObject({studyModeChoice:null})
  // Temporarily model the MINIMUM variant in this disposable programme only,
  // then restore the manual scheduling fixture before the later tests.
  await db.programLearningPlan.update({where:{programId:legacyProgramId},data:{startPolicy:'MINIMUM',minimumStudents:2}})
  try {
    actor=refund
    const clarification=await (await myCohortsApi.GET()).json()
    expect(clarification.legacyStudyChoices).toEqual([])
    expect(clarification.blockedLegacyStudyChoices).toEqual([])
    const row=clarification.cohorts.find((c:{admissionId:string})=>c.admissionId===appId(refund,'legacy'))
    expect(row).toMatchObject({status:'WAITING_CLARIFICATION',refundBlocked:true,canSwitchToAiSelfStudy:false,canResumeAiActivation:false})
    expect(row.financiallyEligible).toBeUndefined()
    actor=race
    const current=await (await myCohortsApi.GET()).json()
    expect(current.legacyStudyChoices).toContainEqual(expect.objectContaining({id:appId(race,'legacy')}))
    expect(current.blockedLegacyStudyChoices).toEqual([])
    expect(current.cohorts.find((c:{admissionId:string})=>c.admissionId===appId(race,'legacy'))).toMatchObject({status:'WAITING_CLARIFICATION',refundBlocked:false})
  }finally{
    await db.programLearningPlan.update({where:{programId:legacyProgramId},data:{startPolicy:'MANUAL',minimumStudents:null}})
  }
  expect((await choose(ai,'HUMAN_LECTURER',appId(race,'legacy'))).status).toBe(404)

  // Later normal settlement, not selection, activates AI and queues human.
  for(const [student,mode] of [[human,'HUMAN_LECTURER'],[ai,'AI_SELF_STUDY']] as const) {
    const id=appId(student,'legacy')
    await db.payment.update({where:{id:id+'-tui'},data:{status:'PAID',paidAt:new Date(),receiptNo:'REC-LATER-'+id}})
    await settlePayment.finalizeAdmissionAfterSettlement(db,id,{source:'PAYMENT',resume:true})
    const enrollment=await db.enrollment.findUnique({where:{userId_programId:{userId:student.id,programId:legacyProgramId}}})
    const waiting=await db.learningWaitingRegistration.findUnique({where:{admissionId:id}})
    if(mode==='HUMAN_LECTURER'){
      expect(enrollment).toBeNull()
      expect(waiting).toMatchObject({activatedAt:null,releasedAt:null})
    }else{
      expect(enrollment).toMatchObject({status:'ACTIVE',studyMode:'AI_SELF_STUDY'})
      expect(waiting).toBeNull()
    }
  }

  // No response to the optional offer must preserve the traditional AI path,
  // including when the student pays only the approved first installment.
  for (const [student, installment] of [[defaultAi,false],[defaultInstallment,true]] as const) {
    const id=appId(student,'legacy')
    expect(await listChoices(student)).toContainEqual(expect.objectContaining({id}))
    expect(await db.admissionApplication.findUniqueOrThrow({where:{id}})).toMatchObject({studyModeChoice:null,initialStudyModeChoice:null,deferredStudyProgramId:null})
    await db.payment.update({where:{id:id+'-tui'},data:{
      status:'PAID',paidAt:new Date(),receiptNo:'REC-DEFAULT-'+id,
      ...(installment?{amount:100,amountCents:10000,originalAmount:500,originalAmountCents:50000}:{}),
    }})
    if(installment) await db.payment.create({data:{
      id:id+'-balance',admissionId:id,userId:student.id,invoiceNo:'INV-BALANCE-'+id,
      purpose:'TUITION_INSTALLMENT',description:'Remaining tuition',amount:400,amountCents:40000,status:'UNPAID',
    }})
    await settlePayment.finalizeAdmissionAfterSettlement(db,id,{source:'PAYMENT',resume:true})
    const enrolled=await db.enrollment.findUnique({where:{userId_programId:{userId:student.id,programId:legacyProgramId}}})
    expect(enrolled).toMatchObject({status:'ACTIVE'})
    expect(enrolled?.studyMode).not.toBe('HUMAN_LECTURER')
    expect(await db.learningWaitingRegistration.count({where:{admissionId:id}})).toBe(0)
    expect(await db.auditLog.count({where:{entityId:id,action:'LEGACY_STUDY_MODE_SELECTED'}})).toBe(0)
    expect(await listChoices(student)).toEqual([])
    expect((await choose(student,'HUMAN_LECTURER')).status).toBe(409)
  }

  // Concurrent retries of the SAME choice both succeed, but only one writes.
  const sameResponses=await Promise.all([choose(sameChoice,'AI_SELF_STUDY'),choose(sameChoice,'AI_SELF_STUDY')])
  expect(sameResponses.map(r=>r.status)).toEqual([200,200])
  const sameBodies=await Promise.all(sameResponses.map(r=>r.json()))
  expect(sameBodies.map(r=>r.alreadySelected).sort()).toEqual([false,true])
  expect(await db.auditLog.count({where:{entityId:appId(sameChoice,'legacy'),action:'LEGACY_STUDY_MODE_SELECTED'}})).toBe(1)

  // Concurrent opposing choices: exactly one initial choice and one audit.
  const [one,two]=await Promise.all([choose(double,'AI_SELF_STUDY'),choose(double,'HUMAN_LECTURER')])
  expect([one.status,two.status].sort()).toEqual([200,409])
  const winner=one.status===200?one:two
  const loser=one.status===409?one:two
  const selected=await winner.json()
  const rejected=await loser.json()
  expect(rejected.code).toBe('LEGACY_CHOICE_ALREADY_SELECTED')
  expect(rejected.error).toContain('سبق حفظ اختيارك')
  expect(rejected.error).toContain(selected.studyModeChoice==='AI_SELF_STUDY'?'الدراسة بالذكاء الاصطناعي':'الدراسة بمحاضر بشري')
  expect(await db.admissionApplication.findUniqueOrThrow({where:{id:appId(double,'legacy')}})).toMatchObject({studyModeChoice:selected.studyModeChoice,initialStudyModeChoice:selected.studyModeChoice})
  expect(await db.auditLog.count({where:{entityId:appId(double,'legacy'),action:'LEGACY_STUDY_MODE_SELECTED'}})).toBe(1)

  // Concurrent settlement vs choice using actual PostgreSQL payment writes.
  const raceId=appId(race,'legacy')
  const [selection]=await Promise.all([
    choose(race,'HUMAN_LECTURER'),
    (async()=>{
      await db.payment.update({where:{id:raceId+'-tui'},data:{status:'PAID',paidAt:new Date(),receiptNo:'REC-RACE-'+raceId}})
      await settlePayment.finalizeAdmissionAfterSettlement(db,raceId,{source:'PAYMENT',resume:true})
    })(),
  ])
  expect([200,409]).toContain(selection.status)
  const saved=await db.admissionApplication.findUniqueOrThrow({where:{id:raceId}})
  const enrollment=await db.enrollment.findUnique({where:{userId_programId:{userId:race.id,programId:legacyProgramId}}})
  const waiting=await db.learningWaitingRegistration.findUnique({where:{admissionId:raceId}})
  if(selection.status===200){
    expect(saved.studyModeChoice).toBe('HUMAN_LECTURER')
    expect(enrollment).toBeNull()
    expect(waiting).toMatchObject({activatedAt:null,releasedAt:null})
  }else{
    expect(saved.studyModeChoice).toBeNull()
    expect(enrollment).toMatchObject({status:'ACTIVE'})
    expect(waiting).toBeNull()
  }
})
