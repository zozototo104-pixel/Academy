import { expect, mock, test } from 'bun:test'

// learning-waiting-registration reaches tuition-installments -> db; the fake
// client below is the only database these synthetic cases touch.
mock.module('@/lib/db', () => ({ db: {} }))
const { reserveDeferredAdmission } = await import('../../src/lib/learning-waiting-registration')

type Case = {
  studyModeChoice: string | null
  plan: { teachingMode: string; startPolicy: string; status: string; deferredEnrollmentEnabled: boolean } | null
  launched: boolean
  waitingRow?: { userId: string; programId: string; releasedAt: Date | null; activatedAt: Date | null } | null
  dbError?: boolean
  legacyDeferredProgramId?: string | null
}

// New approved installment ($80 of $320) on an AWAITING_TUITION admission.
function fakeClient(c: Case) {
  const state = {
    audits: [] as any[], notifications: [] as any[],
    waitingCreated: 0, admissionUpdates: 0, enrollmentCreates: 0,
  }
  const plan = c.plan && {
    ...c.plan, supervisorId: 'sup1', program: { titleAr: 'دبلوم التحكيم' },
  }
  const app = {
    id: 'adm1', userId: 'u1', supervisorId: null, supervisorAt: null, supervisionMode: null,
    thesisDeadline: null, email: 'student@example.com', fullName: 'طالب',
    studyModeChoice: c.studyModeChoice, deferredStudyProgramId: c.legacyDeferredProgramId ?? null,
    payments: [
      { id: 'fee', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30 },
      { id: 'tui', purpose: 'TUITION', status: 'UNPAID', amount: 320, originalAmount: 320 },
      { id: 'inst', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 80 },
    ],
    programRef: { price: 320 },
    learningWaitingRegistration: c.waitingRow ?? null,
  }
  const tx: any = {
    $queryRaw: async () => [{ deferredStudyProgramId: c.legacyDeferredProgramId ?? null, studyModeChoice: c.studyModeChoice }],
    admissionApplication: {
      findMany: async () => [app],
      update: async () => { state.admissionUpdates++ },
    },
    tuitionInstallmentAppeal: {
      findMany: async () => [{ admissionId: 'adm1', status: 'APPROVED', approvedInitialAmount: 80 }],
    },
    learningCohortRefundRequest: { findMany: async () => [] },
    learningCohortRefundPaymentClaim: { findMany: async () => [] },
    learningWaitingRegistration: {
      findUnique: async () => c.waitingRow ?? null,
      create: async () => { state.waitingCreated++; return { reservedAt: new Date() } },
    },
    enrollment: {
      findUnique: async () => null,
      create: async () => { state.enrollmentCreates++ },
    },
    programLearningPlan: { findUnique: async () => plan },
    learningCohort: { findFirst: async () => (c.launched ? { id: 'cohort1' } : null) },
    auditLog: {
      findFirst: async () => null,
      create: async ({ data }: any) => state.audits.push(data),
    },
    notification: { create: async ({ data }: any) => state.notifications.push(data) },
    user: { findMany: async () => [] },
  }
  const client: any = {
    admissionApplication: {
      findUnique: async () => ({
        deferredStudyProgramId: c.legacyDeferredProgramId ?? null,
        studyModeChoice: c.studyModeChoice,
        learningWaitingRegistration: c.waitingRow ?? null,
      }),
    },
    programLearningPlan: { findUnique: async () => { if (c.dbError) throw Object.assign(new Error('db down'), { code: 'P1001' }); return plan } },
    learningCohort: { findFirst: async () => (c.launched ? { id: 'cohort1' } : null) },
    enrollment: { findUnique: async () => null },
    $transaction: async (fn: any) => fn(tx),
  }
  return { state, client }
}

const humanMinimum = { teachingMode: 'HUMAN_LED', startPolicy: 'MINIMUM', status: 'DRAFT', deferredEnrollmentEnabled: false }

test('new installment, human/minimum program not launched, empty choice: held, no activation, no invented choice', async () => {
  const { state, client } = fakeClient({ studyModeChoice: null, plan: humanMinimum, launched: false })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(true)
  expect(state.enrollmentCreates).toBe(0)
  expect(state.waitingCreated).toBe(0)
  expect(state.admissionUpdates).toBe(0)
  expect(state.audits).toHaveLength(1)
  expect(state.audits[0].action).toBe('LEARNING_STUDY_MODE_CLARIFICATION_REQUIRED')
  expect(JSON.parse(state.audits[0].details).studyModeChoice).toBeNull()
  expect(state.notifications).toHaveLength(1)
  expect(state.notifications[0].body).toContain('لم تبدأ مدة دراستك')
})

test('hybrid/minimum policy also holds an empty choice', async () => {
  const { client } = fakeClient({
    studyModeChoice: null,
    plan: { ...humanMinimum, teachingMode: 'HYBRID' },
    launched: false,
  })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(true)
})

test('documented AI_SELF_STUDY choice keeps the immediate path', async () => {
  const { state, client } = fakeClient({ studyModeChoice: 'AI_SELF_STUDY', plan: humanMinimum, launched: false })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(false)
  expect(state.audits).toHaveLength(0)
})

test('immediate program with empty choice keeps activating as before', async () => {
  const { state, client } = fakeClient({
    studyModeChoice: null,
    plan: { teachingMode: 'SELF_STUDY', startPolicy: 'IMMEDIATE', status: 'APPROVED', deferredEnrollmentEnabled: false },
    launched: false,
  })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(false)
  expect(state.audits).toHaveLength(0)
})

test('a later launched cohort does not reactivate an empty-choice student by payment', async () => {
  const { state, client } = fakeClient({ studyModeChoice: null, plan: humanMinimum, launched: true })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(true)
  expect(state.enrollmentCreates).toBe(0)
  expect(state.waitingCreated).toBe(0)
  expect(state.admissionUpdates).toBe(0)
})

test('explicit human on HUMAN_LED/IMMEDIATE plan: held pre-plan, no reservation row created', async () => {
  const { state, client } = fakeClient({
    studyModeChoice: 'HUMAN_LECTURER',
    plan: { teachingMode: 'HUMAN_LED', startPolicy: 'IMMEDIATE', status: 'APPROVED', deferredEnrollmentEnabled: true },
    launched: false,
  })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(true)
  expect(state.waitingCreated).toBe(0)
  expect(state.enrollmentCreates).toBe(0)
})

test('documented legacy waiting row with null choice is preserved, not activated', async () => {
  const { state, client } = fakeClient({
    studyModeChoice: null, plan: humanMinimum, launched: false,
    waitingRow: { userId: 'u1', programId: 'p1', releasedAt: null, activatedAt: null },
  })
  expect(await reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).toBe(true)
  expect(state.enrollmentCreates).toBe(0)
})

test('mismatched documented row is an explicit error, never silently activated', async () => {
  const { client } = fakeClient({
    studyModeChoice: null, plan: humanMinimum, launched: false,
    waitingRow: { userId: 'someone-else', programId: 'p1', releasedAt: null, activatedAt: null },
  })
  await expect(reserveDeferredAdmission(client, 'adm1', 'u1', 'p1'))
    .rejects.toThrow('DEFERRED_ADMISSION_WAITING_IDENTITY_MISMATCH')
})

test('DB error during policy read propagates, never swallowed into activation', async () => {
  const { client } = fakeClient({ studyModeChoice: null, plan: humanMinimum, launched: false, dbError: true })
  await expect(reserveDeferredAdmission(client, 'adm1', 'u1', 'p1')).rejects.toThrow('db down')
})

test('approved explicit human deferred MANUAL and DATE use canonical waiting row and audit', async () => {
  for (const startPolicy of ['MANUAL','DATE']) {
    const { client, state } = fakeClient({ studyModeChoice:'HUMAN_LECTURER', launched:false, plan:{ teachingMode:'HUMAN_LED', startPolicy, status:'APPROVED', deferredEnrollmentEnabled:true } })
    expect(await reserveDeferredAdmission(client,'adm1','u1','p1')).toBe(true)
    expect(state.waitingCreated).toBe(1)
    expect(state.audits.map(x=>x.action)).toContain('LEARNING_WAITING_REGISTERED')
    expect(state.enrollmentCreates).toBe(0)
  }
})
test('documented legacy deferred consent retains same MANUAL/DATE rights without inventing study mode', async () => {
  for (const startPolicy of ['MANUAL','DATE']) {
    const { client,state }=fakeClient({studyModeChoice:null,legacyDeferredProgramId:'p1',launched:false,plan:{teachingMode:'HYBRID',startPolicy,status:'APPROVED',deferredEnrollmentEnabled:true}})
    expect(await reserveDeferredAdmission(client,'adm1','u1','p1')).toBe(true)
    expect(state.waitingCreated).toBe(1)
    expect(state.admissionUpdates).toBe(0)
  }
})
test('explicit human deferred but draft or disabled plan holds without inventing a reservation', async () => {
  for (const overrides of [{ status:'DRAFT' },{ deferredEnrollmentEnabled:false }]) {
    const {client,state}=fakeClient({studyModeChoice:'HUMAN_LECTURER',launched:false,plan:{teachingMode:'HUMAN_LED',startPolicy:'MANUAL',status:'APPROVED',deferredEnrollmentEnabled:true,...overrides}})
    expect(await reserveDeferredAdmission(client,'adm1','u1','p1')).toBe(true)
    expect(state.waitingCreated).toBe(0)
    expect(state.enrollmentCreates).toBe(0)
  }
})
