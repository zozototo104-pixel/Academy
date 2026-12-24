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
  userRole: 'STUDENT', userStatus: 'ACTIVE', approvedAt: new Date('2026-11-26'), financiallyEligible: true,
  activity: {
    unitExamAttempts: 0, programExamAttempts: 0, assignmentSubmissions: 0,
    lectureAttendance: 0, thesisSubmissions: 0, certificates: 0, cohortMemberships: 0,
    refundRequests: 0, semesterApprovals: 0, extensionRequests: 0, intentDecisions: 0, withdrawnDecisions: 0, raisedDecisions: 0, decidedDecisions: 0, nonNoneDecisions: 0, closedSemesterStates: 0, semesterResults: 0, readyGraduationRequests: 0, reopenAppeals: 0, graduationRequests: 0, priorCohortMemberships: 0,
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
      approvedAt: new Date('2026-11-26'), user: { role: 'STUDENT', status: 'ACTIVE' },
      supervisorId: null, programRef: { titleAr: 'دبلوم التحكيم', price: 320 },
      learningWaitingRegistration: null as any,
      payments: [
        { id: 'pay1', purpose: 'APPLICATION_FEE', amount: 30, status: 'PAID' },
        { id: 'pay2', purpose: 'TUITION', amount: 320, status: 'PAID' },
      ] as any[],
    },
    enrollment: {
      id: 'enr1', userId:'u1', programId:'p1', status: 'ACTIVE', studyMode: null as string | null, completedUnits: '[]',
      examReadiness: '[]', finalScore: null, certificateNo: null, createdAt: new Date('2026-12-24'), admissionId: null as string | null,
      academicStartedAt: null, renewedUntil: null, extensionDays: 0, followUpCount: 2,
      lastFollowUpAt: new Date('2026-12-23'), lastReminderAt: new Date('2026-12-23'), cohortCurriculumVersionId: null,
    },
    enrollmentPayments: [] as any[],
    audits: [] as any[], notifications: [] as any[], waitingCreated: 0, userProgramWaitingRow: null as any, certificateWhere: null as any, certificatesByAdmission: 0,
    competingAdmission: null as null | {
      id: string; userId: string; programId: string; status: string
      approvedAt: Date | null; studyModeChoice: string | null
      deferredStudyProgramId: string | null
      learningWaitingRegistration: { programId: string; activatedAt: Date | null; releasedAt: Date | null } | null
    },
    semesterStates: [
      { id: 'st1', enrollmentId: 'enr1', semester: 1, status: 'OPEN', openedAt: new Date('2026-12-24'), submissionDeadline: new Date('2027-02-01'), nextSemesterStartsAt: new Date('2027-02-02'), closedAt: null, result: null, approvedScore: null, createdAt: new Date('2026-12-24'), updatedAt: new Date('2026-12-24') },
      { id: 'st2', enrollmentId: 'enr1', semester: 2, status: 'OPEN', openedAt: new Date('2027-02-02'), submissionDeadline: new Date('2027-04-01'), nextSemesterStartsAt: null, closedAt: null, result: null, approvedScore: null, createdAt: new Date('2026-12-24'), updatedAt: new Date('2026-12-24') },
    ] as any[],
    semesterDecisions: [
      { id: 'dec1', enrollmentId: 'enr1', semester: 1, intent: null, status: 'NONE', raiseSource: null, intentAt: null, raisedAt: null, withdrawnAt: null, decidedAt: null, scoreAtIntent: null, scoreAtRaise: null, createdAt: new Date('2026-12-24'), updatedAt: new Date('2026-12-24') },
    ] as any[],
  }
  const tx: any = {
    $queryRaw: async () => [{ id: 'adm1' }],
    admissionApplication: {
      findUnique: async () => ({...state.admission,enrollment:state.enrollment.admissionId===state.admission.id?{...state.enrollment,payments:state.enrollmentPayments}:null}),
      // Evaluate the actual where the source sends against the typed
      // competing row, so a narrowed query cannot pass by fixture fiat.
      findFirst: async ({ where }: any) => {
        const row = state.competingAdmission
        if (!row) return null
        if (row.userId !== where.userId || row.programId !== where.programId) return null
        if (where.id?.not && row.id === where.id.not) return null
        const matches = (cond: any): boolean => {
          if (cond.approvedAt?.not === null && !row.approvedAt) return false
          if (cond.status?.notIn && cond.status.notIn.includes(row.status)) return false
          if (cond.status?.in && !cond.status.in.includes(row.status)) return false
          if (cond.studyModeChoice && row.studyModeChoice !== cond.studyModeChoice) return false
          if (cond.deferredStudyProgramId && row.deferredStudyProgramId !== cond.deferredStudyProgramId) return false
          if (cond.learningWaitingRegistration?.is) {
            const w = row.learningWaitingRegistration
            if (!w || w.programId !== cond.learningWaitingRegistration.is.programId
              || w.activatedAt || w.releasedAt) return false
          }
          if (cond.OR && !cond.OR.some(matches)) return false
          return true
        }
        return matches(where) ? { id: row.id } : null
      },
      update: async ({ data }: any) => Object.assign(state.admission, data),
    },
    enrollment: {
      findUnique: async () => state.enrollment,
      update: async ({ data }: any) => Object.assign(state.enrollment, data),
    },
    payment:{findMany:async()=>state.enrollmentPayments},
    programLearningPlan: { findUnique: async () => ({ teachingMode: 'HUMAN_LED' }) },
    learningCohort: { findFirst: async () => null },
    examAttempt: { count: async () => 0 },
    programExamAttempt: { count: async () => 0 },
    assignmentSubmission: { count: async () => 0 },
    lectureAttendance: { count: async () => 0 },
    thesisSubmission: { count: async () => 0 },
    certificate: { count: async ({ where }: any) => { state.certificateWhere = where; return state.certificatesByAdmission } },
    learningCohortMember: { count: async () => 0 },
    learningCohortRefundRequest: { count: async () => 0, findMany: async () => [] },
    learningCohortRefundPaymentClaim: { findMany: async () => [] },
    tuitionInstallmentAppeal: { findFirst: async () => null },
    semesterResultApproval: { count: async () => 0 },
    programExtensionRequest: { count: async () => 0 },
    semesterDecision: {
      count: async ({ where }: any) => state.semesterDecisions.filter((d) => typeof where.status === 'string' ? d.status === where.status : d.status !== where.status.not).length,
      findMany: async () => state.semesterDecisions,
    },
    graduationRequest: { count: async () => 0 },
    reopenAppeal: { count: async () => 0 },
    enrollmentSemesterState: {
      count: async ({ where }: any) => state.semesterStates.filter((st) =>
        where.status ? st.status === where.status : (st.result !== null || st.approvedScore !== null || st.closedAt !== null)).length,
      findMany: async () => state.semesterStates,
      update: async ({ where, data }: any) => Object.assign(state.semesterStates.find((st) => st.id === where.id), data),
    },
    learningWaitingRegistration: {
      findUnique: async () => state.userProgramWaitingRow ?? state.admission.learningWaitingRegistration,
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


test('dry-run separates raw status from actualCompleted; partial waiting is repairable, foreign FK refused', async () => {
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
  expect(dry.alreadyWaiting).toBe(false)
  expect(dry.actualCompleted).toBe(false)
  // Partial: raw WAITING status but FK missing — not completed, repairable
  // only with the previewed expectedEnrollmentId verified under lock.
  state.enrollment.status = WAITING_HUMAN_ENROLLMENT_STATUS
  state.admission.status = 'AWAITING_TUITION'
  state.admission.studyModeChoice = 'HUMAN_LECTURER'
  const partialDry = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف لحالة انتظار جزئية', dryRun: true,
  }) as any
  expect(partialDry.alreadyWaiting).toBe(true)
  expect(partialDry.actualCompleted).toBe(false)
  expect(partialDry.eligible).toBe(true)
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'إصلاح انتظار جزئي بمعرف خاطئ', expectedEnrollmentId: 'enr-other',
  })).rejects.toMatchObject({ issues: expect.arrayContaining(['EXPECTED_ENROLLMENT_MISMATCH']) })
  const repaired = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'إصلاح انتظار جزئي بالمعرف المعاين', expectedEnrollmentId: partialDry.enrollmentId,
  }) as any
  expect(repaired.alreadyRecovered).toBe(false)
  expect(state.enrollment.admissionId).toBe('adm1')
  const completedDry = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف بعد اكتمال الإصلاح', dryRun: true,
  }) as any
  expect(completedDry.actualCompleted).toBe(true)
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

test('recovery preserves every original row: windows suspended, decisions untouched, full audit snapshot', async () => {
  const { state, client } = fakeClient()
  const statesBefore = JSON.parse(JSON.stringify(state.semesterStates))
  const decisionsBefore = JSON.parse(JSON.stringify(state.semesterDecisions))
  await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })
  // No row deleted: same ids, same original dates, only status suspended.
  expect(state.semesterStates.map((st) => st.id)).toEqual(['st1', 'st2'])
  expect(state.semesterStates.every((st) => st.status === 'SUSPENDED_WAITING')).toBe(true)
  expect(JSON.parse(JSON.stringify(state.semesterStates.map(({ status, ...rest }) => rest))))
    .toEqual(statesBefore.map(({ status, ...rest }: any) => rest))
  expect(JSON.parse(JSON.stringify(state.semesterDecisions))).toEqual(decisionsBefore)
  const details = JSON.parse(state.audits[0].details)
  expect(details.suspendedSemesterStates.map((st: any) => st.id)).toEqual(['st1', 'st2'])
  expect(details.suspendedSemesterStates[0].submissionDeadline).toContain('2027-02-01')
  expect(details.preservedSemesterDecisions).toHaveLength(1)
  expect(details.preservedSemesterDecisions[0].status).toBe('NONE')
  expect(details.staleSemesterStatesRemoved).toBeUndefined()
  expect(details.staleDecisionsRemoved).toBeUndefined()
})

test('decided decision, closed state or semester result blocks recovery and launch recompute', () => {
  expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, decidedDecisions: 1 } })).toContain('DECIDED_SEMESTER_DECISION_EXISTS')
  expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, closedSemesterStates: 1 } })).toContain('CLOSED_SEMESTER_STATE_EXISTS')
  expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, semesterResults: 1 } })).toContain('SEMESTER_RESULT_EXISTS')
})


test('automatic recovery is NONE-only: INTENT/WITHDRAWN/RAISED/DECIDED block dry-run and confirm with zero writes', async () => {
  for (const status of ['INTENT', 'WITHDRAWN', 'RAISED', 'DECIDED']) {
    const { state, client } = fakeClient()
    state.semesterDecisions[0].status = status
    const dry = await recoverHumanWaitingEnrollment(client, {
      admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
      reason: 'فحص جاف قبل إرجاع التسجيل للانتظار', dryRun: true,
    }) as any
    expect(dry.eligible).toBe(false)
    expect(dry.issues).toContain(`${status}_SEMESTER_DECISION_EXISTS`)
    await expect(recoverHumanWaitingEnrollment(client, {
      admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
      reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
    })).rejects.toMatchObject({ status: 409, issues: expect.arrayContaining([`${status}_SEMESTER_DECISION_EXISTS`]) })
    // Zero deletes, zero notifications, zero partial writes.
    expect(state.enrollment.status).toBe('ACTIVE')
    expect(state.admission.status).toBe('SUPERVISOR_ASSIGNED')
    expect(state.semesterStates.every((st) => st.status === 'OPEN')).toBe(true)
    expect(state.semesterDecisions).toHaveLength(1)
    expect(state.audits).toHaveLength(0)
    expect(state.notifications).toHaveLength(0)
    expect(state.waitingCreated).toBe(0)
  }
})

test('confirmation re-checks blockers under lock: decision appearing after dry-run stops all writes', async () => {
  const { state, client } = fakeClient()
  const dry = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف قبل إرجاع التسجيل للانتظار', dryRun: true,
  }) as any
  expect(dry.eligible).toBe(true)
  state.semesterDecisions[0].status = 'INTENT'
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })).rejects.toMatchObject({ status: 409, issues: expect.arrayContaining(['INTENT_SEMESTER_DECISION_EXISTS']) })
  expect(state.enrollment.status).toBe('ACTIVE')
  expect(state.audits).toHaveLength(0)
  expect(state.notifications).toHaveLength(0)
  expect(state.waitingCreated).toBe(0)
})

test('prior academic date, extension, appeal, graduation, curriculum or membership blocks recovery', () => {
  expect(assessHumanWaitingRecovery({ ...clean, academicStartedAt: new Date() })).toContain('ACADEMIC_START_ALREADY_RECORDED')
  expect(assessHumanWaitingRecovery({ ...clean, renewedUntil: new Date() })).toContain('RENEWAL_ALREADY_RECORDED')
  expect(assessHumanWaitingRecovery({ ...clean, extensionDays: 5 })).toContain('EXTENSION_ALREADY_GRANTED')
  expect(assessHumanWaitingRecovery({ ...clean, cohortCurriculumVersionId: 'v1' })).toContain('COHORT_CURRICULUM_ALREADY_PINNED')
  for (const key of ['reopenAppeals', 'graduationRequests', 'priorCohortMemberships'] as const) {
    expect(assessHumanWaitingRecovery({ ...clean, activity: { ...clean.activity, [key]: 1 } }).length).toBeGreaterThan(0)
  }
})

test('follow-up and reminder history is preserved, never zeroed, and snapshotted in audit', async () => {
  const { state, client } = fakeClient()
  await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })
  expect(state.enrollment.followUpCount).toBe(2)
  expect(state.enrollment.lastFollowUpAt).toEqual(new Date('2026-12-23'))
  expect(state.enrollment.lastReminderAt).toEqual(new Date('2026-12-23'))
  const details = JSON.parse(state.audits[0].details)
  expect(details.preservedEnrollmentFields.followUpCount).toBe(2)
  expect(details.preservedEnrollmentFields.lastReminderAt).toContain('2026-12-23')
})


test('seq2188: waiting row by user/program blocks even when admission relation absent', async () => {
  const { state, client } = fakeClient()
  state.userProgramWaitingRow = { admissionId: 'adm-other', userId: 'u1', programId: 'p1', activatedAt: null, releasedAt: null, cohortId: null }
  const dry = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف قبل إرجاع التسجيل للانتظار', dryRun: true,
  }) as any
  expect(dry.eligible).toBe(false)
  expect(dry.issues).toContain('WAITING_REGISTRATION_IDENTITY_MISMATCH')
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })).rejects.toMatchObject({ status: 409 })
  expect(state.enrollment.status).toBe('ACTIVE')
  expect(state.waitingCreated).toBe(0)
})

test('seq2188: STUDENT ACTIVE, approvedAt and official financial eligibility are required', async () => {
  expect(assessHumanWaitingRecovery({ ...clean, userRole: 'ADMIN' })).toContain('STUDENT_ROLE_REQUIRED')
  expect(assessHumanWaitingRecovery({ ...clean, userStatus: 'DISABLED' })).toContain('STUDENT_NOT_ACTIVE')
  expect(assessHumanWaitingRecovery({ ...clean, approvedAt: null })).toContain('ADMISSION_NOT_APPROVED')
  expect(assessHumanWaitingRecovery({ ...clean, financiallyEligible: false })).toContain('FINANCIAL_ELIGIBILITY_NOT_MET')
  // Financially ineligible in the live read: tuition unpaid blocks, zero writes.
  const { state, client } = fakeClient()
  state.admission.payments[1].status = 'UNPAID'
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })).rejects.toMatchObject({ status: 409, issues: expect.arrayContaining(['FINANCIAL_ELIGIBILITY_NOT_MET']) })
  expect(state.enrollment.status).toBe('ACTIVE')
  expect(state.audits).toHaveLength(0)
  // Inactive student blocks the same way.
  const second = fakeClient()
  second.state.admission.user.status = 'DISABLED'
  await expect(recoverHumanWaitingEnrollment(second.client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })).rejects.toMatchObject({ issues: expect.arrayContaining(['STUDENT_NOT_ACTIVE']) })
})

test('seq2188: certificate is checked by admissionId and enrollmentId together', async () => {
  const { state, client } = fakeClient()
  state.certificatesByAdmission = 1
  await expect(recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })).rejects.toMatchObject({ issues: expect.arrayContaining(['CERTIFICATES_EXIST']) })
  expect(state.certificateWhere).toEqual({ OR: [{ enrollmentId: 'enr1' }, { admissionId: 'adm1' }] })
  expect(state.enrollment.status).toBe('ACTIVE')
})

test('seq2188: alreadyRecovered only on actual completion; partial waiting is completed', async () => {
  const { state, client } = fakeClient()
  await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'اختار الدراسة البشرية وفُعّل خطأ قبل تجهيز الدفعة',
  })
  // Partial: an OPEN window reappears while waiting -> not alreadyRecovered,
  // completion suspends it instead of reporting done.
  state.semesterStates[0].status = 'OPEN'
  const completed = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'استكمال إرجاع التسجيل للانتظار بأمان',
  })
  expect(completed.alreadyRecovered).toBe(false)
  expect(state.semesterStates[0].status).toBe('SUSPENDED_WAITING')
  // Fully complete now: replay is alreadyRecovered and preserves an
  // original approved thesis deadline instead of clearing it.
  state.admission.thesisDeadline = new Date('2027-05-28')
  const replay = await recoverHumanWaitingEnrollment(client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' }, reason: 'استكمال إرجاع التسجيل للانتظار بأمان',
  })
  expect(replay.alreadyRecovered).toBe(true)
  expect(state.admission.thesisDeadline).toEqual(new Date('2027-05-28'))
})

test('seq2272: approved legacy competitor blocks; unapproved claimless row does not', async () => {
  const legacy = fakeClient()
  legacy.state.competingAdmission = {
    id: 'adm2', userId: 'u1', programId: 'p1', status: 'SUPERVISOR_ASSIGNED',
    approvedAt: new Date('2026-11-20'), studyModeChoice: null,
    deferredStudyProgramId: null, learningWaitingRegistration: null,
  }
  const blocked = await recoverHumanWaitingEnrollment(legacy.client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف مع قبول منافس معتمد قديم', dryRun: true,
  }) as any
  expect(blocked.eligible).toBe(false)
  expect(blocked.issues).toContain('COMPETING_LEGACY_ADMISSION_EXISTS')
  expect(legacy.state.enrollment.admissionId).toBeNull()

  const claimless = fakeClient()
  claimless.state.competingAdmission = {
    id: 'adm3', userId: 'u1', programId: 'p1', status: 'UNDER_REVIEW',
    approvedAt: null, studyModeChoice: null,
    deferredStudyProgramId: null, learningWaitingRegistration: null,
  }
  const allowed = await recoverHumanWaitingEnrollment(claimless.client, {
    admissionId: 'adm1', actor: { id: 'admin1', name: 'الإدارة' },
    reason: 'فحص جاف مع طلب غير معتمد بلا مطالبة', dryRun: true,
  }) as any
  expect(allowed.issues).not.toContain('COMPETING_LEGACY_ADMISSION_EXISTS')
  expect(allowed.eligible).toBe(true)
})
