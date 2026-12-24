import { expect, mock, test } from 'bun:test'

mock.module('@/lib/db', () => ({ db: {} }))
mock.module('@/lib/mailer', () => ({ sendEmail: async () => {}, sendEmailDetailed: async () => 'SKIPPED', emailTemplate: () => '' }))
import {
  assessHumanWaitingRecovery,
  recoverHumanWaitingEnrollment,
  WAITING_HUMAN_ENROLLMENT_STATUS,
  type HumanWaitingRecoveryInput,
} from '../../src/lib/human-waiting-recovery'

const clean: HumanWaitingRecoveryInput = {
  admissionStatus: 'SUPERVISOR_ASSIGNED',
  studyModeChoice: null,
  enrollmentStatus: 'ACTIVE',
  enrollmentStudyMode: null,
  completedUnits: '[]',
  examReadiness: '[]',
  finalScore: null,
  certificateNo: null,
  plan: { teachingMode: 'HUMAN_LED' },
  launchedCohort: false,
  waitingRegistration: null,
  activity: {
    unitExamAttempts: 0, programExamAttempts: 0, assignmentSubmissions: 0,
    lectureAttendance: 0, thesisSubmissions: 0, certificates: 0, cohortMemberships: 0,
    refundRequests: 0, semesterApprovals: 0, extensionRequests: 0, raisedDecisions: 0, readyGraduationRequests: 0,
  },
}

test('legacy human student wrongfully activated with zero activity is recoverable', () => {
  expect(assessHumanWaitingRecovery(clean)).toEqual([])
})

test('any academic activity blocks recovery', () => {
  for (const key of Object.keys(clean.activity) as (keyof typeof clean.activity)[]) {
    const input = { ...clean, activity: { ...clean.activity, [key]: 1 } }
    expect(assessHumanWaitingRecovery(input).length).toBeGreaterThan(0)
  }
  expect(assessHumanWaitingRecovery({ ...clean, completedUnits: '["u1"]' })).toContain('COMPLETED_UNITS_EXIST')
  expect(assessHumanWaitingRecovery({ ...clean, finalScore: 80 })).toContain('FINAL_SCORE_EXISTS')
})

test('AI choice, launched cohort and self-study plan block recovery', () => {
  expect(assessHumanWaitingRecovery({ ...clean, studyModeChoice: 'AI_SELF_STUDY' })).toContain('STUDENT_CHOICE_IS_AI_SELF_STUDY')
  expect(assessHumanWaitingRecovery({ ...clean, launchedCohort: true })).toContain('COHORT_ALREADY_LAUNCHED')
  expect(assessHumanWaitingRecovery({ ...clean, plan: { teachingMode: 'SELF_STUDY' } })).toContain('PLAN_IS_NOT_HUMAN_LED')
  expect(assessHumanWaitingRecovery({ ...clean, admissionStatus: 'CERTIFIED' })).toContain('ADMISSION_NOT_IN_RECOVERABLE_STAGE')
})

// Synthetic in-memory transaction: proves same-row waiting, preserved
// payments, audit + notification, and idempotent replay without a database.
function fakeClient() {
  const state = {
    admission: {
      id: 'adm1', userId: 'u1', programId: 'p1', status: 'SUPERVISOR_ASSIGNED',
      fullName: 'طالب', email: 'student@example.com', studyModeChoice: null as string | null,
      initialStudyModeChoice: null as string | null, thesisDeadline: new Date('2027-05-28'),
      supervisorId: null, programRef: { titleAr: 'دبلوم التحكيم' },
      learningWaitingRegistration: null as any,
      payments: [{ id: 'pay1', amount: 80, status: 'PAID' }, { id: 'pay2', amount: 320, status: 'UNPAID' }],
    },
    enrollment: {
      id: 'enr1', status: 'ACTIVE', studyMode: null as string | null, completedUnits: '[]',
      examReadiness: '[]', finalScore: null, certificateNo: null, createdAt: new Date('2026-12-24'), admissionId: null as string | null,
    },
    audits: [] as any[], notifications: [] as any[], waitingCreated: 0,
  }
  const tx: any = {
    $queryRaw: async () => [{ id: 'adm1' }],
    admissionApplication: {
      findUnique: async () => state.admission,
      update: async ({ data }: any) => Object.assign(state.admission, data),
    },
    enrollment: {
      findUnique: async () => state.enrollment,
      update: async ({ data }: any) => Object.assign(state.enrollment, data),
    },
    programLearningPlan: { findUnique: async () => ({ teachingMode: 'HUMAN_LED' }) },
    learningCohort: { findFirst: async () => null },
    examAttempt: { count: async () => 0 },
    programExamAttempt: { count: async () => 0 },
    assignmentSubmission: { count: async () => 0 },
    lectureAttendance: { count: async () => 0 },
    thesisSubmission: { count: async () => 0 },
    certificate: { count: async () => 0 },
    learningCohortMember: { count: async () => 0 },
    learningCohortRefundRequest: { count: async () => 0 },
    semesterResultApproval: { count: async () => 0 },
    programExtensionRequest: { count: async () => 0 },
    semesterDecision: { count: async () => 0, deleteMany: async () => ({ count: 0 }) },
    graduationRequest: { count: async () => 0 },
    enrollmentSemesterState: { deleteMany: async () => ({ count: 0 }) },
    learningWaitingRegistration: {
      create: async ({ data }: any) => {
        state.waitingCreated++
        state.admission.learningWaitingRegistration = { activatedAt: null, releasedAt: null, cohortId: null, ...data }
      },
    },
    auditLog: { create: async ({ data }: any) => state.audits.push(data) },
    notification: { create: async ({ data }: any) => state.notifications.push(data) },
  }
  return { state, client: { $transaction: async (fn: any) => fn(tx) } as any }
}

test('recovery returns same enrollment to waiting, preserves payments, replays idempotently', async () => {
  const { state, client } = fakeClient()
  const first = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })
  expect(first).toEqual({ alreadyRecovered: false, enrollmentId: 'enr1', admissionId: 'adm1' })
  expect(state.enrollment.id).toBe('enr1')
  expect(state.enrollment.status).toBe(WAITING_HUMAN_ENROLLMENT_STATUS)
  expect(state.enrollment.studyMode).toBe('HUMAN_LECTURER')
  expect(state.enrollment.createdAt).toEqual(new Date('2026-12-24'))
  expect((state.enrollment as any).academicStartedAt).toBeNull()
  expect(JSON.parse(state.audits[0].details).enrollmentCreatedAt).toContain('2026-12-24')
  expect(state.admission.status).toBe('AWAITING_TUITION')
  expect(state.admission.studyModeChoice).toBe('HUMAN_LECTURER')
  expect(state.admission.thesisDeadline).toBeNull()
  expect(state.admission.payments).toHaveLength(2)
  expect(state.waitingCreated).toBe(1)
  expect(state.audits).toHaveLength(1)
  expect(state.audits[0].action).toBe('LEARNING_HUMAN_WAITING_RECOVERED')
  expect(state.notifications).toHaveLength(1)
  expect(state.notifications[0].body).toContain('لم تبدأ')

  const replay = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })
  expect(replay.alreadyRecovered).toBe(true)
  expect(state.waitingCreated).toBe(1)
  expect(state.audits).toHaveLength(1)
  expect(state.notifications).toHaveLength(1)
})


test('refund or an existing decision blocks recovery', () => {
  expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, refundRequests: 1 } })).toContain('REFUND_REQUEST_EXISTS')
  expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, semesterApprovals: 1 } })).toContain('SEMESTER_DECISION_EXISTS')
  expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, extensionRequests: 1 } })).toContain('EXTENSION_DECISION_EXISTS')
})

test('academic start is independent: createdAt stays, duration runs from launch', async () => {
  const { enrollmentAcademicStart, getEnrollmentDeadline } = await import('../../src/lib/program-duration')
  const enrollment = { createdAt: new Date('2026-11-26'), academicStartedAt: new Date('2027-02-01') }
  expect(enrollmentAcademicStart(enrollment)).toEqual(new Date('2027-02-01'))
  expect(enrollment.createdAt).toEqual(new Date('2026-11-26'))
  expect(getEnrollmentDeadline(enrollmentAcademicStart(enrollment), { category: 'DIPLOMA' }, 0))
    .toEqual(new Date('2027-05-02'))
  expect(enrollmentAcademicStart({ createdAt: new Date('2026-11-26'), academicStartedAt: null }))
    .toEqual(new Date('2026-11-26'))
})

test('waiting enrollment has no study access, archive, reminders, follow-up or extension', async () => {
  const { canReadEnrollmentStudy, canModifyEnrollmentStudy, enrollmentArchiveMode } =
    await import('../../src/lib/enrollment-status')
  const waiting = { status: WAITING_HUMAN_ENROLLMENT_STATUS, createdAt: new Date('2026-11-26'), academicStartedAt: null, program: { category: 'DIPLOMA' } }
  expect(canReadEnrollmentStudy(waiting)).toBe(false)
  expect(canModifyEnrollmentStudy(waiting)).toBe(false)
  expect(enrollmentArchiveMode(waiting, new Date('2027-06-01'))).toBeNull()
  // Reminder/follow-up scans only ever select ACTIVE/SUPERVISOR_ASSIGNED;
  // assert the constants at source (their modules pull the full mail/AI
  // chain, unavailable in this isolated run).
  const fs = await import('node:fs')
  for (const file of ['student-reminders', 'student-follow-up']) {
    const source = fs.readFileSync(new URL(`../../src/lib/${file}.ts`, import.meta.url), 'utf8')
    const line = source.split('\n').find((l) => l.includes('_ENROLLMENT_STATUSES =')) ?? ''
    expect(line).toContain("'ACTIVE'")
    expect(line).not.toContain(WAITING_HUMAN_ENROLLMENT_STATUS)
  }
  const { validateRenewalScope } = await import('../../src/lib/semester-lifecycle')
  const error = await validateRenewalScope({} as any,
    { ...waiting, certificateNo: null, renewedUntil: null, extensionDays: 0, program: { category: 'DIPLOMA' } } as any,
    null, new Date())
  expect(error).toContain('غير مؤهل للتجديد')
})


test('dry-run reports link/payments and writes nothing; strict replay rejects missing link', async () => {
  const { state, client } = fakeClient()
  const dry = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف قبل إرجاع التسجيل للانتظار', dryRun: true,
  }) as any
  expect(dry.dryRun).toBe(true)
  expect(dry.eligible).toBe(true)
  expect(dry.paymentIdsPreserved).toEqual(['pay1', 'pay2'])
  expect(state.enrollment.status).toBe('ACTIVE')
  expect(state.audits).toHaveLength(0)
  expect(state.notifications).toHaveLength(0)
  // Already waiting but official link missing: replay must refuse.
  state.enrollment.status = WAITING_HUMAN_ENROLLMENT_STATUS
  state.admission.status = 'AWAITING_TUITION'
  state.admission.studyModeChoice = 'HUMAN_LECTURER'
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'إعادة تحقق من رابط التسجيل بالطلب',
  })).rejects.toMatchObject({ issues: expect.arrayContaining(['ENROLLMENT_ADMISSION_LINK_MISSING_OR_DIFFERENT']) })
  // Different link also refused, never latest-application matching.
  state.enrollment.admissionId = 'adm-other'
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'إعادة تحقق من رابط التسجيل بالطلب',
  })).rejects.toMatchObject({ issues: expect.arrayContaining(['ENROLLMENT_LINKED_TO_OTHER_ADMISSION']) })
})

test('lock-not-available retries whole transaction bounded, exhaustion is explicit', async () => {
  const { state, client } = fakeClient()
  let attempts = 0
  const flaky = { $transaction: async (fn: any) => {
    attempts++
    if (attempts < 3) throw Object.assign(new Error('could not obtain lock'), { code: 'P2010', meta: { code: '55P03' } })
    return client.$transaction(fn)
  } } as any
  const result = await recoverHumanWaitingEnrollment(flaky, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل الدفعة',
  })
  expect(attempts).toBe(3)
  expect(result.alreadyRecovered).toBe(false)
  expect(state.notifications).toHaveLength(1)
  const locked = { $transaction: async () => { throw Object.assign(new Error('lock_not_available'), { code: '55P03' }) } } as any
  await expect(recoverHumanWaitingEnrollment(locked, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل الدفعة',
  })).rejects.toMatchObject({ status: 409, issues: ['RECOVERY_LOCK_UNAVAILABLE'] })
})
