import { expect, mock, test } from 'bun:test'

// Synthetic gates (seq2091-2097, 2112-2119): waiting enrollment is refused
// by unit/progress/lifecycle/outbox, empty choice is clarification (never
// AI, never a seat), and documented AI / launched ACTIVE keep their paths.
const waitingEnrollment = {
  id: 'enr1', userId: 'u1', programId: 'p1', status: 'WAITING_HUMAN_COHORT',
  createdAt: new Date('2026-11-26'), academicStartedAt: null, extensionDays: 0,
  renewedUntil: null, certificateNo: null, completedUnits: '[]',
  program: { category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2, learningPlan: { progressiveMaterialsEnabled: false } },
}
const examState = { draftCreates: 0, attemptCreates: 0, flipOnLock: false, startedReads: 0 }
const fakeDb: any = {
  unit: { findUnique: async () => ({ id: 'unit1', programId: 'p1', semester: 1, status: 'APPROVED', cohortCurriculumVersionId: null, program: { id: 'p1', titleAr: 'برنامج', slug: 'p', category: 'DIPLOMA' }, exam: null }) },
  enrollment: { findUnique: async () => waitingEnrollment },
  exam: { findUnique: async () => ({
    id: 'exam1', status: 'READY', passScore: 50, title: 'اختبار',
    unitId: 'unit1',
    unit: { programId: 'p1', semester: 1, sourceBookId: null, cohortCurriculumVersionId: null,
      title: 'وحدة', program: { id: 'p1', titleAr: 'برنامج', learningPlan: { progressiveMaterialsEnabled: false } } },
  }) },
  question: { findMany: async () => [{ id: 'q1', order: 1, type: 'MCQ', text: 'س', options: '["أ","ب"]', points: 1 }] },
  examAttempt: {
    findFirst: async ({ where }: any) => (where?.status === 'STARTED' && examState.startedReads++ === 0 ? { id: 'att0' } : null),
    count: async ({ where }: any) => (where?.examId && !where?.userId ? 1 : 0),
    findMany: async () => [],
    create: async () => { examState.attemptCreates++; return { id: 'att1', createdAt: new Date() } },
  },
  examDraft: {
    findUnique: async () => null,
    create: async () => { examState.draftCreates++; return { updatedAt: new Date() } },
    deleteMany: async () => ({ count: 0 }),
  },
  setting: { findMany: async () => [] },
  answer: { count: async () => 0 },
  // Simulated row lock: recovery committing first flips the enrollment to
  // WAITING before the locked recheck reads it.
  $queryRaw: async (strings: any) => {
    const sql = Array.isArray(strings) ? strings.join(' ') : String(strings)
    if (sql.includes('"ExamAttempt"')) return [{ id: 'att0', began: new Date('2026-12-24T10:00:00Z') }]
    if (examState.flipOnLock) waitingEnrollment.status = 'WAITING_HUMAN_COHORT'
    return [{ id: 'enr1' }]
  },
  $transaction: async (fn: any) => fn(fakeDb),
}
mock.module('next/server', () => ({
  NextResponse: class { status: number; body: any
    constructor(body: any, init: any = {}) { this.body = body; this.status = init.status ?? 200 }
    async json() { return this.body }
    static json(body: any, init: any = {}) { const r: any = new (this as any)(body, init); return r } },
  NextRequest: class {},
}))
mock.module('@prisma/client', () => ({ Prisma: {}, PrismaClient: class {} }))
mock.module('@/lib/mailer', () => ({ sendEmail: async () => {}, sendEmailDetailed: async () => 'SKIPPED', emailTemplate: () => '' }))
mock.module('@/lib/db', () => ({ db: fakeDb }))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: 'u1', role: 'STUDENT' }) }))
mock.module('@/lib/tuition-installments', () => ({
  getStudentTuitionPlan: async () => null,
  enforceSemesterTuitionGate: async () => ({ ok: true }),
  tuitionPaidTotal: (rows: any[]) => rows.filter(r => r.status === 'PAID' || r.status === 'WAIVED')
    .reduce((sum, r) => sum + Number(r.amount || 0), 0),
  inferTotalTuition: (rows: any[], price: number) => price,
  TUITION_PAYMENT_SELECT: { id: true },
  getAdmissionTuitionPlan: async () => null,
  TUITION_PURPOSES: ['TUITION', 'TUITION_INSTALLMENT'],
  roundMoney: (n: number) => Math.round(n * 100) / 100,
}))

test('direct API: waiting enrollment cannot read a shared unit', async () => {
  const { GET } = await import('../../src/app/api/unit/route')
  const res: any = await GET({ nextUrl: new URL('http://x/api/unit?id=unit1') } as any)
  expect(res.status).toBe(403)
  expect((await res.json()).code).toBe('ENROLLMENT_NOT_ACTIVE')
})

test('direct API: waiting enrollment cannot decide or mark ready in progress', async () => {
  const { POST } = await import('../../src/app/api/progress/route')
  for (const action of ['SEMESTER_DECISION', 'READY_FOR_EXAM']) {
    const res: any = await POST({ json: async () => ({ programId: 'p1', semester: 1, action, intent: 'EARLY_FINISH', consentToZeros: true }) } as any)
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('WAITING_HUMAN_COHORT')
  }
})

test('lifecycle scan skips waiting enrollment with OPEN state and old dates', async () => {
  const { scanDeadlineWarnings } = await import('../../src/lib/lifecycle-scans')
  let outbox = 0
  const client: any = {
    enrollmentSemesterState: { findMany: async ({ where }: any) => where.id ? [] : [{ id: 's1', enrollmentId: 'enr1', semester: 1, submissionDeadline: new Date(Date.now() + 86400000) }] },
    enrollment: { findUnique: async () => waitingEnrollment },
    program: { findUnique: async () => ({ category: 'DIPLOMA', maxStudyDays: 90, semestersCount: 2 }) },
    unit: { findMany: async () => [] },
    notificationOutbox: { createMany: async () => { outbox++ }, findUnique: async () => ({ id: 'o1' }) },
    setting: (() => { let row: any = null; return {
      createMany: async ({ data }: any) => { if (!row) row = { ...data[0] }; return { count: 1 } },
      findUnique: async () => row,
      updateMany: async ({ where, data }: any) => { if (row && row.value === where.value) { row = { ...row, ...data }; return { count: 1 } } return { count: 0 } },
    } })(),
  }
  const result = await scanDeadlineWarnings(client, new Date()).catch((e: any) => ({ warned: -1, error: String(e?.message || e) }))
  expect((result as any).warned).toBe(0)
  expect(outbox).toBe(0)
})

test('eligibility matrix: empty choice is clarification only, documented AI stays AI', async () => {
  const { eligibleAiSelfStudyAdmissions, eligibleClarificationAdmissions, eligibleWaitingAdmissions } =
    await import('../../src/lib/learning-waiting-registration')
  const mk = (choice: string | null, deferred: string | null = null, waitingRow: any = null) => ({
    admissionApplication: { findMany: async ({ where }: any) => {
      const matches = (cond: any): boolean => {
        if (!cond) return true
        if (cond.OR) return cond.OR.some(matches)
        if ('learningWaitingRegistration' in cond) {
          const is = cond.learningWaitingRegistration?.is
          if (!waitingRow) return false
          if (is && (waitingRow.programId !== is.programId || waitingRow.releasedAt !== is.releasedAt || waitingRow.activatedAt !== is.activatedAt)) return false
        }
        if ('studyModeChoice' in cond && cond.studyModeChoice !== choice) return false
        if ('deferredStudyProgramId' in cond) {
          const v = cond.deferredStudyProgramId
          if (v && typeof v === 'object' && 'not' in v) return deferred !== v.not
          return deferred === v
        }
        return true
      }
      if (!matches(where)) return []
      return [{
        id: 'adm1', userId: 'u1', supervisorId: null, supervisorAt: null, supervisionMode: null,
        thesisDeadline: null, email: 's@example.com', fullName: 'طالب', studyModeChoice: choice,
        deferredStudyProgramId: deferred,
        learningWaitingRegistration: waitingRow,
        payments: [
          { id: 'fee', purpose: 'APPLICATION_FEE', status: 'PAID', amount: 30 },
          { id: 'inst', purpose: 'TUITION_INSTALLMENT', status: 'PAID', amount: 80 },
        ],
        programRef: { price: 320 },
      }]
    } },
    tuitionInstallmentAppeal: { findMany: async () => [{ admissionId: 'adm1', status: 'APPROVED', approvedInitialAmount: 80 }] },
    learningCohortRefundRequest: { findMany: async () => [] },
    learningCohortRefundPaymentClaim: { findMany: async () => [] },
  }) as any
  const reservations = [{ admissionId: 'adm1', userId: 'u1', programId: 'p1' }]
  expect((await eligibleAiSelfStudyAdmissions(mk(null), 'p1', reservations)).size).toBe(0)
  expect((await eligibleWaitingAdmissions(mk(null), 'p1', reservations)).size).toBe(0)
  expect((await eligibleClarificationAdmissions(mk(null), 'p1', reservations)).size).toBe(1)
  expect((await eligibleAiSelfStudyAdmissions(mk('AI_SELF_STUDY'), 'p1', reservations)).size).toBe(1)
  expect((await eligibleWaitingAdmissions(mk('HUMAN_LECTURER'), 'p1', reservations)).size).toBe(1)
  expect((await eligibleWaitingAdmissions(mk(null, 'p1'), 'p1', reservations)).size).toBe(1)
  // seq2192/2196: documented prior row (exact user/program, unreleased,
  // unactivated) preserves legacy eligibility with null choice and no
  // deferredStudyProgramId; a brand-new null-choice admission (above, size
  // 0) and mismatched/released rows never open a reservation.
  const row = { userId: 'u1', programId: 'p1', releasedAt: null, activatedAt: null }
  expect((await eligibleWaitingAdmissions(mk(null, null, row), 'p1', reservations)).size).toBe(1)
  expect((await eligibleWaitingAdmissions(mk(null, null, { ...row, userId: 'other' }), 'p1', reservations)).size).toBe(0)
  expect((await eligibleWaitingAdmissions(mk(null, null, { ...row, programId: 'p2' }), 'p1', reservations)).size).toBe(0)
  expect((await eligibleWaitingAdmissions(mk(null, null, { ...row, releasedAt: new Date() }), 'p1', reservations)).size).toBe(0)
  expect((await eligibleWaitingAdmissions(mk(null, null, { ...row, activatedAt: new Date() }), 'p1', reservations)).size).toBe(0)
  // Clarification track unchanged for the new null-choice admission.
  expect((await eligibleClarificationAdmissions(mk(null), 'p1', reservations)).size).toBe(1)
})

test('outbox: study notice queued before recovery is suppressed, delivered history untouched', async () => {
  const { dispatchOutboxBatch } = await import('../../src/lib/outbox')
  const row: any = {
    id: 'o1', kind: 'DEADLINE_WARNING', idempotencyKey: 'deadline:enr1:semester:1:2026-12-25',
    recipientUserId: 'u1', recipientRole: null, title: 'تنبيه', body: 'موعد', link: '/dashboard',
    status: 'PENDING', emailStatus: 'PENDING', createdAt: new Date('2026-12-20'),
  }
  const delivered = [{ id: 'n-old', userId: 'u1', title: 'مسلم سابقًا' }]
  const client: any = {
    notificationOutbox: {
      findMany: async ({ where }: any) => where.status === 'PENDING' ? [row] : [],
      updateMany: async ({ data }: any) => { Object.assign(row, data); return { count: 1 } },
    },
    notification: { createMany: async () => { throw new Error('must not deliver') } },
    enrollment: { findUnique: async () => ({ userId: 'u1', status: 'WAITING_HUMAN_COHORT', academicStartedAt: null }) },
    user: { findUnique: async () => ({ id: 'u1', email: 's@example.com', name: 'طالب' }) },
    $queryRaw: async () => [{ id: 'enr1' }],
    $transaction: async (fn: any) => fn(client),
  }
  const result = await dispatchOutboxBatch(client, 10, ['o1'])
  expect(result.platformSent).toBe(0)
  expect(row.status).toBe('SKIPPED')
  expect(delivered).toHaveLength(1)
})

test('outbox expiry: genuine EXPIRED passes, stale waiting suppressed, payment receipt unaffected', async () => {
  const { dispatchOutboxBatch } = await import('../../src/lib/outbox')
  const run = async (key: string, enrollment: any, recipientUserId = 'u1') => {
    const row: any = {
      id: 'o-' + key.split(':')[0] + '-' + enrollment.status, kind: 'GENERAL', idempotencyKey: key,
      recipientUserId, recipientRole: null, title: 'إشعار', body: 'نص', link: '/dashboard',
      status: 'PENDING', emailStatus: 'PENDING', createdAt: new Date('2026-12-20'),
    }
    let delivered = 0
    const client: any = {
      notificationOutbox: {
        findMany: async ({ where }: any) => where.status === 'PENDING' ? [row] : [],
        updateMany: async ({ data }: any) => { Object.assign(row, data); return { count: 1 } },
      },
      notification: { createMany: async ({ data }: any) => { delivered += data.length; return { count: data.length } } },
      enrollment: { findUnique: async () => enrollment },
      user: { findUnique: async () => ({ id: recipientUserId, email: 's@example.com', name: 'طالب' }) },
      $queryRaw: async () => [{ id: 'enr1' }],
      $transaction: async (fn: any) => fn(client),
    }
    const result = await dispatchOutboxBatch(client, 10, [row.id])
    return { row, result, delivered }
  }
  // Legacy enrollment closed EXPIRED before enqueue: notice must pass.
  const genuine = await run('enrollment-expired:enr1:0:0',
    { userId: 'u1', status: 'EXPIRED', academicStartedAt: null })
  expect(genuine.result.platformSent).toBe(1)
  expect(genuine.delivered).toBe(1)
  expect(genuine.row.status).toBe('SENT')
  // Recovered waiting enrollment: stale expiry notice is suppressed.
  const stale = await run('enrollment-expired:enr1:0:0',
    { userId: 'u1', status: 'WAITING_HUMAN_COHORT', academicStartedAt: null })
  expect(stale.result.platformSent).toBe(0)
  expect(stale.delivered).toBe(0)
  expect(stale.row.status).toBe('SKIPPED')
  // Expiry notice predating the official launch is suppressed even if EXPIRED.
  const preLaunch = await run('enrollment-expired:enr1:0:0',
    { userId: 'u1', status: 'EXPIRED', academicStartedAt: new Date('2026-12-21') })
  expect(preLaunch.result.platformSent).toBe(0)
  expect(preLaunch.row.status).toBe('SKIPPED')
  // Wrong owner never receives the expiry notice.
  const wrongOwner = await run('enrollment-expired:enr1:0:0',
    { userId: 'someone-else', status: 'EXPIRED', academicStartedAt: null })
  expect(wrongOwner.result.platformSent).toBe(0)
  expect(wrongOwner.row.status).toBe('SKIPPED')
  // Payment receipt is not a study notice: guard never touches it.
  const receipt = await run('payment-receipt:pay1:u1',
    { userId: 'u1', status: 'WAITING_HUMAN_COHORT', academicStartedAt: null })
  expect(receipt.result.platformSent).toBe(1)
  expect(receipt.delivered).toBe(1)
  expect(receipt.row.status).toBe('SENT')
})

test('assignment semester-2 anchor: decidedAt wins, legacy row keeps updatedAt before createdAt', async () => {
  const { semesterOpenedAtFromApproval } = await import('../../src/lib/assignment-due-date')
  expect(semesterOpenedAtFromApproval({ decidedAt: '2027-01-10', createdAt: '2027-01-01', updatedAt: '2027-02-01' }))
    .toEqual(new Date('2027-01-10'))
  // Legacy approval rows have decidedAt=null; their semester-2 assignment
  // deadlines were anchored to updatedAt. Falling back to the earlier
  // createdAt would move those deadlines backwards and shorten the
  // student's remaining time, so the historical order must stand.
  expect(semesterOpenedAtFromApproval({ decidedAt: null, createdAt: '2027-01-01', updatedAt: '2027-02-01' }))
    .toEqual(new Date('2027-02-01'))
})

test('reminder CAS: two sessions at a barrier, exactly one claims', async () => {
  const { claimDailyReminder } = await import('../../src/lib/student-reminders')
  const row: any = { id: 'enr1', status: 'ACTIVE', academicStartedAt: null, renewedUntil: null, extensionDays: 0, lastReminderAt: null }
  let release!: () => void
  const barrier = new Promise<void>((r) => { release = r })
  let arrived = 0
  const tx: any = { enrollment: { updateMany: async ({ where, data }: any) => {
    arrived++
    if (arrived === 2) release()
    await barrier
    const match = row.status === where.status
      && String(row.academicStartedAt ?? '') === String(where.academicStartedAt ?? '')
      && String(row.lastReminderAt ?? '') === String(where.lastReminderAt ?? '')
    if (!match) return { count: 0 }
    Object.assign(row, data)
    return { count: 1 }
  } } }
  const now = new Date('2026-12-24T08:00:00Z')
  const results = await Promise.all([claimDailyReminder(tx, { ...row }, now), claimDailyReminder(tx, { ...row }, now)])
  expect(results.filter(Boolean)).toHaveLength(1)
  // A recovery racing in between (status change) also loses the CAS.
  const stale = await claimDailyReminder(tx, { ...row, status: 'ACTIVE', lastReminderAt: null }, now)
  expect(stale).toBe(false)
})

test('direct API: exam-draft save rechecks enrollment under lock; recovery-first flip refuses, no draft saved', async () => {
  const { POST } = await import('../../src/app/api/exam-draft/route')
  const req = () => ({ json: async () => ({ examId: 'exam1', examType: 'UNIT', answers: [{ questionId: 'q1', selectedOption: 0 }] }) }) as any
  // ACTIVE at first read, recovery commits before the lock recheck.
  waitingEnrollment.status = 'ACTIVE'; examState.flipOnLock = true; examState.draftCreates = 0
  const refused: any = await POST(req())
  expect(refused.status).toBe(403)
  expect((await refused.json()).code).toBe('WAITING_HUMAN_COHORT')
  expect(examState.draftCreates).toBe(0)
  // Genuinely ACTIVE: draft saves.
  waitingEnrollment.status = 'ACTIVE'; examState.flipOnLock = false
  const saved: any = await POST(req())
  expect(saved.status).toBe(200)
  expect(examState.draftCreates).toBe(1)
  waitingEnrollment.status = 'WAITING_HUMAN_COHORT'
})

test('direct API: unit-exam start rechecks enrollment under lock; recovery-first flip refuses, no attempt created', async () => {
  const { GET } = await import('../../src/app/api/exam/detail/route')
  const req = () => ({ nextUrl: new URL('http://x/api/exam/detail?examId=exam1') }) as any
  waitingEnrollment.status = 'ACTIVE'; examState.flipOnLock = true; examState.attemptCreates = 0; examState.startedReads = 0
  const refused: any = await GET(req())
  expect(refused.status).toBe(403)
  expect((await refused.json()).code).toBe('WAITING_HUMAN_COHORT')
  expect(examState.attemptCreates).toBe(0)
  waitingEnrollment.status = 'WAITING_HUMAN_COHORT'; examState.flipOnLock = false
})
