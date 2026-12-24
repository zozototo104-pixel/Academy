import { expect, test } from 'bun:test'
import { findEnrollmentFinanceActivationOrigins, resolveEnrollmentTuitionOrigin, CohortFinanceOriginError } from '@/lib/tuition-installments'
const createdAt = new Date('2026-12-01T08:00:00Z')
const launch = new Date('2026-12-24T08:00:00Z')
const base = { userId: 'student', programId: 'programme', enrollmentId: 'enrollment', createdAt }
function audit(admissionId = 'original-admission', extra: Record<string, unknown> = {}) {
  return { entityId: admissionId, details: JSON.stringify({ enrollmentId: base.enrollmentId, enrollmentCreatedAt: createdAt.toISOString(), programId: base.programId, userId: base.userId, admissionId, admissionEnrollmentLink: 'Enrollment.admissionId', previousEnrollmentStatus: 'ACTIVE', linkIdentity: { admissionId, enrollmentId: base.enrollmentId, userId: base.userId, programId: base.programId }, waitingRegistrationCreated: true, paymentsPreserved: 1, ...extra }) }
}
function fixture(input: { status: string; academicStartedAt: Date | null; createdAt?: Date; admissionId?: string | null; logs?: any[]; wait?: any; activated?: any[]; direct?: any[]; admissionCreatedAt?: Date; noPlan?: boolean; existingWaiting?: boolean; studyMode?: string; switchLogs?: any[]; switchedAt?: Date; released?: any; launchAdmission?: any }) {
  const calls: any = { audit: [], pending: [], activation: [], admission: [] }
  const tx: any = {
    enrollment: { findMany: async () => [{ id: base.enrollmentId, createdAt: input.createdAt ?? createdAt, academicStartedAt: input.academicStartedAt, admissionId: input.admissionId === undefined ? 'original-admission' : input.admissionId, status: input.status, studyMode: input.studyMode ?? 'HUMAN_LECTURER' }] },
    auditLog: { findMany: async (query: any) => { calls.audit.push(query); return query.where.action === 'STUDY_MODE_SWITCHED_TO_AI' ? (input.switchLogs ?? []) : input.logs ?? [audit()] } },
    programLearningPlan: { findUnique: async () => input.noPlan ? null : { programId: base.programId } },
    learningWaitingRegistration: {
      findUnique: async () => input.released !== undefined ? input.released : input.existingWaiting ? { admissionId: 'original-admission' } : null,
      findFirst: async (query: any) => { calls.pending.push(query); return input.wait === undefined ? { admissionId: 'original-admission' } : input.wait },
      findMany: async (query: any) => { calls.activation.push(query); return input.activated ?? [{ admissionId: 'original-admission' }] },
    },
    payment: { findMany: async () => input.direct ?? [] },
    admissionApplication: { findFirst: async () => input.switchedAt ? { studyModeChoice: 'AI_SELF_STUDY', studyModeSwitchedAt: input.switchedAt } : input.launchAdmission === undefined ? { programId: base.programId, studyModeChoice: 'HUMAN_LECTURER' } : input.launchAdmission, findMany:  async (query: any) => {
      calls.admission.push(query)
      const id = query.where.id
      return id ? [{ id, createdAt: input.admissionCreatedAt ?? new Date('2026-11-01'), payments: [{ id: 'receipt', purpose: 'TUITION_INSTALLMENT', amount: 80, status: 'PAID' }] }] : []
    } },
  }
  return { tx, calls }
}
test('old active enrollment still uses exact historical createdAt and does not read recovery audit', async () => {
  const { tx, calls } = fixture({ status: 'ACTIVE', academicStartedAt: null })
  expect(await findEnrollmentFinanceActivationOrigins(tx, { ...base, admissionId: null, status: 'ACTIVE', academicStartedAt: null, studyMode: null })).toEqual([{ admissionId: 'original-admission' }])
  expect(calls.audit).toHaveLength(0)
  expect(calls.activation[0].where).toMatchObject({ activatedAt: createdAt, cohort: { is: { activatedAt: createdAt, members: { some: { enrollmentId: base.enrollmentId } } } } })
})
test('restored waiting enrollment preserves exact admission and paid receipt before academic start', async () => {
  const { tx, calls } = fixture({ status: 'WAITING_HUMAN_COHORT', academicStartedAt: null })
  const result = await resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId, enrollmentId: base.enrollmentId })
  expect(result.admission?.id).toBe('original-admission')
  expect(result.admission?.payments[0]).toMatchObject({ id: 'receipt', status: 'PAID', amount: 80 })
  expect(calls.pending[0].where).toEqual({ admissionId: 'original-admission', userId: base.userId, programId: base.programId, activatedAt: null, releasedAt: null })
  expect(calls.admission[0].where.id).toBe('original-admission')
  expect(calls.activation).toHaveLength(0)
})
test('after launch audit-bound admission and new activation time must both agree', async () => {
  const { tx, calls } = fixture({ status: 'ACTIVE', academicStartedAt: launch })
  const result = await resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId, enrollmentId: base.enrollmentId })
  expect(result.admission?.id).toBe('original-admission')
  expect(result.admission?.payments[0]).toMatchObject({ id: 'receipt', amount: 80 })
  expect(calls.activation[0].where).toMatchObject({ activatedAt: launch, cohort: { is: { activatedAt: launch } } })
})
test('missing, false or ambiguous recovery audit fails closed; never guesses another admission', async () => {
  for (const logs of [[], [audit('x', { enrollmentId: 'different-enrollment' })], [audit('x', { programId: 'different-program' })], [audit('x', { enrollmentCreatedAt: launch.toISOString() })], [audit('x'), audit('y')]]) {
    const { tx, calls } = fixture({ status: 'WAITING_HUMAN_COHORT', academicStartedAt: null, logs })
    await expect(resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
    expect(calls.admission).toHaveLength(0)
  }
})
test('released waiting registration, wrong launch origin and conflicting payment link are refused', async () => {
  for (const scenario of [
    { status: 'WAITING_HUMAN_COHORT', academicStartedAt: null, wait: null },
    { status: 'WAITING_HUMAN_COHORT', academicStartedAt: launch },
    { status: 'ACTIVE', academicStartedAt: launch, activated: [{ admissionId: 'other-admission' }] },
    { status: 'ACTIVE', academicStartedAt: launch, direct: [{ purpose: 'TUITION_INSTALLMENT', admissionId: 'other-admission' }] },
  ]) {
    const { tx } = fixture(scenario)
    await expect(resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
  }
})

test('restored enrollment requires explicit FK matching audit and waiting, with no fallback', async () => {
  for (const admissionId of [null, 'different-admission']) {
    const { tx, calls } = fixture({ status: 'WAITING_HUMAN_COHORT', academicStartedAt: null, admissionId })
    await expect(resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
    expect(calls.admission).toHaveLength(0)
  }
})
test('ordinary new enrollment with FK uses only that admission, but rejects conflicting prior origin', async () => {
  const normal = fixture({ status: 'ACTIVE', academicStartedAt: null, logs: [], activated: [] })
  expect((await resolveEnrollmentTuitionOrigin(normal.tx, { userId: base.userId, programId: base.programId })).admission?.id).toBe('original-admission')
  expect(normal.calls.admission[0].where.id).toBe('original-admission')
  const wrong = fixture({ status: 'ACTIVE', academicStartedAt: null, logs: [], activated: [{ admissionId: 'other' }] })
  await expect(resolveEnrollmentTuitionOrigin(wrong.tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
})
test('recorded recovery with missing academic start cannot silently become a legacy active enrollment', async () => {
  const { tx } = fixture({ status: 'ACTIVE', academicStartedAt: null })
  await expect(resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
})

test('verified recovery before the first learning plan retains finance origin without inventing a waiting row', async () => {
  const { tx } = fixture({ status: 'WAITING_HUMAN_COHORT', academicStartedAt: null, wait: null, noPlan: true, logs: [audit('original-admission', { waitingRegistrationCreated: false })] })
  expect((await resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).admission?.payments[0]?.amount).toBe(80)
  const released = fixture({ status: 'WAITING_HUMAN_COHORT', academicStartedAt: null, wait: null, noPlan: true, existingWaiting: true, logs: [audit('original-admission', { waitingRegistrationCreated: false })] })
  await expect(resolveEnrollmentTuitionOrigin(released.tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
})
test('recovery audit with wrong user or embedded admission is not accepted as exact binding', async () => {
  for (const extra of [{ userId: 'other' }, { admissionId: 'other' }, { admissionEnrollmentLink: 'unproved' }]) {
    const { tx } = fixture({ status: 'WAITING_HUMAN_COHORT', academicStartedAt: null, logs: [audit('original-admission', extra)] })
    await expect(resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
  }
})

const decision = { details: JSON.stringify({ programId: base.programId, from: 'HUMAN_LECTURER', to: 'AI_SELF_STUDY', feeCents: 0, previousCohortId: 'cohort' }) }
const releasedWaiting = { admissionId: 'original-admission', userId: base.userId, programId: base.programId, activatedAt: null, releasedAt: new Date('2026-12-23'), cohortId: null }
test('confirmed free switch preserves exact financial origin before and after AI academic start, without fake cohort launch', async () => {
  for (const [status, academicStartedAt, studyMode] of [['WAITING_HUMAN_COHORT', null, 'HUMAN_LECTURER'], ['ACTIVE', launch, 'AI_SELF_STUDY']] as const) {
    const { tx, calls } = fixture({ status, academicStartedAt, studyMode, switchLogs: [decision], switchedAt: new Date('2026-12-23'), released: releasedWaiting, activated: [] })
    expect((await resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).admission?.payments[0]).toMatchObject({ id: 'receipt', amount: 80 })
    expect(calls.activation).toHaveLength(0)
  }
})
test('AI mode flag alone, wrong decision, unreleased row or switch after start cannot prove origin', async () => {
  const baseSwitch = { status: 'ACTIVE', academicStartedAt: launch, studyMode: 'AI_SELF_STUDY', switchedAt: new Date('2026-12-23'), released: releasedWaiting }
  for (const overrides of [
    { switchLogs: [] },
    { switchLogs: [{ details: JSON.stringify({ programId: 'other', to: 'AI_SELF_STUDY', from: 'HUMAN_LECTURER', feeCents: 0 }) }] },
    { switchLogs: [decision], released: { ...releasedWaiting, releasedAt: null } },
    { switchLogs: [decision], switchedAt: new Date('2026-12-25') },
  ]) {
    const { tx } = fixture({ ...baseSwitch, ...overrides })
    await expect(resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).rejects.toBeInstanceOf(CohortFinanceOriginError)
  }
})

test('partial WAITING-only audit or two original ACTIVE recoveries cannot establish finance origin', async () => {
  for (const logs of [[audit('original-admission', { previousEnrollmentStatus: 'WAITING_HUMAN_COHORT' })], [audit(), audit()]]) {
    const { tx } = fixture({ status:'WAITING_HUMAN_COHORT', academicStartedAt:null, logs })
    await expect(resolveEnrollmentTuitionOrigin(tx,{userId:base.userId,programId:base.programId})).rejects.toBeInstanceOf(CohortFinanceOriginError)
  }
})


test('new human cohort launch requires exact academic clock and canonical activation without a recovery audit', async () => {
  const fresh = { status: 'ACTIVE', academicStartedAt: launch, createdAt: launch, logs: [], studyMode: 'HUMAN_LECTURER' }
  const { tx, calls } = fixture(fresh)
  expect((await resolveEnrollmentTuitionOrigin(tx, { userId: base.userId, programId: base.programId })).admission?.id).toBe('original-admission')
  expect(calls.activation[0].where).toMatchObject({ activatedAt: launch, cohort: { is: { activatedAt: launch, members: { some: { enrollmentId: base.enrollmentId } } } } })
  const legacy=fixture({...fresh,launchAdmission:{programId:base.programId,studyModeChoice:null,deferredStudyProgramId:base.programId}})
  expect((await resolveEnrollmentTuitionOrigin(legacy.tx,{userId:base.userId,programId:base.programId})).admission?.id).toBe('original-admission')
  for (const change of [{createdAt}, {status:'WAITING_HUMAN_COHORT'}, {studyMode:'AI_SELF_STUDY'}, {activated:[]}, {activated:[{admissionId:'other'}]}, {activated:[{admissionId:'original-admission'}, {admissionId:'other'}]}, {launchAdmission:null}, {launchAdmission:{programId:base.programId,studyModeChoice:'AI_SELF_STUDY'}}, {launchAdmission:{programId:base.programId,studyModeChoice:null,deferredStudyProgramId:'other'}}]) {
    const refused=fixture({...fresh,...change})
    await expect(resolveEnrollmentTuitionOrigin(refused.tx,{userId:base.userId,programId:base.programId})).rejects.toBeInstanceOf(CohortFinanceOriginError)
  }
})
