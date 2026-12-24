import { expect, mock, test } from 'bun:test'

// learning-waiting-registration reaches tuition-installments -> db; the fake
// client below is the only database these synthetic cases touch.
mock.module('@/lib/db', () => ({ db: {} }))
const { reserveDeferredAdmission } = await import('../../src/lib/learning-waiting-registration')

type Case = {
  studyModeChoice: string | null
  plan: { teachingMode: string; startPolicy: string; status: string; deferredEnrollmentEnabled: boolean } | null
  launched: boolean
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
    studyModeChoice: c.studyModeChoice, deferredStudyProgramId: null,
    payments: [
      { id: 'fee', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30 },
      { id: 'tui', purpose: 'TUITION', status: 'UNPAID', amount: 320, originalAmount: 320 },
      { id: 'inst', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 80 },
    ],
    programRef: { price: 320 },
  }
  const tx: any = {
    $queryRaw: async () => [{ deferredStudyProgramId: null, studyModeChoice: c.studyModeChoice }],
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
      findUnique: async () => null,
      create: async () => { state.waitingCreated++ },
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
        deferredStudyProgramId: null,
        studyModeChoice: c.studyModeChoice,
        learningWaitingRegistration: null,
      }),
    },
    programLearningPlan: { findUnique: async () => plan },
    learningCohort: { findFirst: async () => (c.launched ? { id: 'cohort1' } : null) },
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
