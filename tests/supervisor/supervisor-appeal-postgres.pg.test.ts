import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// Real-PostgreSQL counterpart of the mocked concurrent-appeal case in
// supervisor-powers.test.ts. Opt-in only, behind the same isolated-test
// guard as the other audit-postgres suites: a dedicated loopback
// academy_audit* database named by ACADEMY_AUDIT_TEST_DB (CI job
// audit-postgres in .github/workflows/ci.yml, postgres:16 service,
// migrations applied before the step). Without it every case skips and
// nothing connects anywhere. DATABASE_URL/DIRECT_URL, when set, must
// match that target exactly — protocol, host, port and disposable
// database name, with no query/hash that could retarget the connection
// (options/host overrides included) — so a stray deployed URL can never
// be picked up.
//
// What only real PostgreSQL can prove here:
//  1. Two concurrent decisions on one appeal through the official
//     PATCH /api/supervisor/appeals route serialize on the admission-row
//     FOR UPDATE lock + the GRADED+PENDING CAS: exactly one 200, one 409,
//     one saved decision, one student notification.
//  2. A supervision transfer (the official admin PATCH updating the same
//     admission row) racing the decision, in both orders: whichever
//     transaction commits first wins, the other waits on the row lock and
//     then sees the committed state — never a decision by a supervisor
//     whose transfer already committed, never a transfer overwriting a
//     decision mid-flight.
//  3. Failure to persist a decision notification rolls back the decision;
//     intentional QA suppression remains unchanged. An already committed
//     durable reopening event survives distribution failure and is retried.
//  4. Transfer during list retrieval and reordering of preexisting rows
//     under the admission lock must never return or authorize stale scope.
//
// The gates below are Prisma query-extension hooks on the app client:
// they only pause/signal at a named write so the race order is
// deterministic. All locking, CAS and notification writes are the real
// route/service code against real rows. That the losing transaction
// really waits on the admission-row lock is proven from
// pg_stat_activity/pg_blocking_pids/pg_locks (see waitForLockWait):
// the waiting statement is the AdmissionApplication statement, its
// blockers are exactly the backend PID of the specific transaction
// that took the row lock first (snapshotted before the waiter starts,
// never matched by client name alone), and the ungranted lock is the
// tuple/transactionid lock PostgreSQL reports for a held row, with
// the relation lock already granted. Never from a promise still
// being pending after a sleep. Fixtures are synthetic
// and namespaced per run; no production/QA database is touched.

type DbTarget = { protocol: string; hostname: string; port: string; pathname: string }
function parseDisposableDbTarget(raw: string, label: string): DbTarget {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`${label} is not a valid database URL`)
  }
  // No query/hash: parameters such as options= or host= could silently
  // retarget an otherwise loopback-looking URL. Connection parameters
  // this suite needs are appended internally below, after the guard.
  if (parsed.search || parsed.hash) {
    throw new Error(`${label} must not carry a query string or hash`)
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`${label} must use the postgresql protocol`)
  }
  if (parsed.hostname !== '127.0.0.1') {
    throw new Error(`${label} must name a loopback database`)
  }
  // Disposable name only, exactly: academy_audit or academy_audit_<suffix>
  // with a plain suffix — no encoded separators, no trailing segments.
  if (!/^\/academy_audit(_[a-z0-9]+)?$/.test(parsed.pathname)) {
    throw new Error(`${label} must name a dedicated disposable academy_audit database`)
  }
  return {
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    port: parsed.port || '5432',
    pathname: parsed.pathname,
  }
}

const url = process.env.ACADEMY_AUDIT_TEST_DB
if (url) {
  const target = parseDisposableDbTarget(url, 'ACADEMY_AUDIT_TEST_DB')
  for (const key of ['DATABASE_URL', 'DIRECT_URL'] as const) {
    const other = process.env[key]
    if (!other) continue
    const candidate = parseDisposableDbTarget(other, key)
    if (
      candidate.protocol !== target.protocol ||
      candidate.hostname !== target.hostname ||
      candidate.port !== target.port ||
      candidate.pathname !== target.pathname
    ) {
      throw new Error(`${key} must match ACADEMY_AUDIT_TEST_DB exactly (protocol/host/port/database)`)
    }
  }
}
const pgTest = url ? test : test.skip

// Distinct application names so pg_stat_activity can attribute a lock
// wait to this suite's app client (routes) vs its raw client (fixtures
// and the held transfer transaction), never to another suite.
const APP_NAME = 'supervisor-appeal-pg-app'
const RAW_NAME = 'supervisor-appeal-pg-raw'

const appUrl = new URL(url || 'postgresql://unused@127.0.0.1:1/academy_audit')
// Concurrent decision/transfer transactions plus the post-commit notify
// must not starve each other for connections.
appUrl.searchParams.set('connection_limit', '4')
appUrl.searchParams.set('application_name', APP_NAME)
const rawUrl = new URL(url || 'postgresql://unused@127.0.0.1:1/academy_audit')
rawUrl.searchParams.set('connection_limit', '2')
rawUrl.searchParams.set('application_name', RAW_NAME)
const raw = new PrismaClient({ datasources: { db: { url: rawUrl.toString() } } })

type Gate = { entered: () => void; enteredPromise: Promise<void>; release: () => void; releasePromise: Promise<void> }
function makeGate(): Gate {
  let entered!: () => void
  let release!: () => void
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
  const releasePromise = new Promise<void>((resolve) => { release = resolve })
  return { entered, enteredPromise, release, releasePromise }
}

// Armed only inside the race cases; null everywhere else.
let decisionGate: (Gate & { attemptId: string }) | null = null
let transferGate: (Gate & { admissionId: string }) | null = null
const failNotificationFor = new Set<string>()
let afterAppealRead: {kind:'unit'|'reopen'; run:()=>Promise<unknown>} | null = null
let failReopenNotice = false
const failPlatformDeliveryFor=new Set<string>()
let emailDeliveryAttempts=0
let failEmailDelivery=false

const db = new PrismaClient({ datasources: { db: { url: appUrl.toString() } } }).$extends({
  query: {
    examAttempt: {
      async findMany({args,query}:any) {
        const rows=await query(args)
        if(afterAppealRead?.kind==='unit') {const hook=afterAppealRead;afterAppealRead=null;await hook.run()}
        return rows
      },
      async updateMany({ args, query }: any) {
        // The decision transaction already holds the admission-row lock
        // when it reaches this CAS write; pausing here holds that lock.
        if (decisionGate && args?.where?.id === decisionGate.attemptId) {
          decisionGate.entered()
          await decisionGate.releasePromise
        }
        return query(args)
      },
    },
    admissionApplication: {
      async update({ args, query }: any) {
        if (transferGate && args?.where?.id === transferGate.admissionId) transferGate.entered()
        return query(args)
      },
    },
    reopenAppeal: {
      async findMany({args,query}:any) {
        const rows=await query(args)
        if(afterAppealRead?.kind==='reopen') {const hook=afterAppealRead;afterAppealRead=null;await hook.run()}
        return rows
      },
    },
    notificationOutbox: {
      async createMany({args,query}:any) {
        if(failReopenNotice&&args.data.some((row:any)=>row.kind==='REOPEN_APPEAL_DECIDED'))throw Error('injected reopening notice failure')
        return query(args)
      },
    },
    notification: {
      async createMany({args,query}:any) {
        if(args.data.some((row:any)=>failPlatformDeliveryFor.has(row.userId)))throw Error('injected post-commit platform failure')
        return query(args)
      },
      async create({ args, query }: any) {
        if (failNotificationFor.has(args?.data?.userId)) {
          throw new Error('injected notification write failure')
        }
        return query(args)
      },
    },
  },
})

const key = 'supervisor-appeal-pg-' + crypto.randomUUID()
const uid = (suffix: string) => `${key}-${suffix}`
let actor: { id: string; name: string; role: string } | null = null

mock.module('@/lib/db', () => ({ db }))
const originalMailer=await import('@/lib/mailer')
mock.module('@/lib/mailer',()=>({...originalMailer,
  sendEmail:async()=>false,
  sendEmailDetailed:async()=>{emailDeliveryAttempts++;return failEmailDelivery?'FAILED':'SKIPPED'},
}))
mock.module('@/lib/auth', () => ({
  requireUser: async () => {
    if (!actor) throw new Error('UNAUTHORIZED')
    return actor
  },
  getCurrentUser: async () => actor,
  requireAdmin: async()=>{if(actor?.role!=='ADMIN')throw Error('UNAUTHORIZED');return actor},
}))
// Graduation eligibility after an approved appeal is a different
// service with its own suites; the fixture has no enrollment, and this
// candidate must not grow one implicitly.
mock.module('@/lib/enrollment-completion', () => ({
  registerGraduationRequest: async () => ({ registered: false, certificateNo: null }),
  completeEnrollmentIfEligible: async () => ({ ok: false }),
}))

const { PATCH: decideAppeal, GET:listAppeals } = await import('../../src/app/api/supervisor/appeals/route')
const { POST:decideReopen }=await import('../../src/app/api/admin/reopen-appeals/route')
const { PATCH:decideProgramAppeal }=await import('../../src/app/api/program-exam/appeal/route')
const {dispatchOutboxBatch}=await import('../../src/lib/outbox')
const { PATCH: patchAdmission } = await import('../../src/app/api/admin/admissions/route')

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// resolveExamAppeal opens its interactive transaction with no options
// (src/lib/supervisor-grade-review.ts), so Prisma's defaults bound it:
// maxWait 2s to start, timeout 5s once running. Every gate wait below
// is budgeted inside that 5s — proof of the lock wait must finish and
// the gate must release with margin to commit, and a gate whose work
// settles first fails immediately instead of hanging until the
// transaction expires underneath it.
const OFFICIAL_TX_TIMEOUT_MS = 5_000
const LOCK_PROOF_BUDGET_MS = 3_000

async function awaitGateOrSettled(gate: Promise<void>, work: Promise<unknown>, label: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      gate,
      work.then(
        () => { throw new Error(`${label} settled before its gate was reached`) },
        (error) => { throw new Error(`${label} failed before its gate was reached: ${String(error)}`) },
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} gate not reached within ${LOCK_PROOF_BUDGET_MS}ms (official transaction timeout ${OFFICIAL_TX_TIMEOUT_MS}ms)`)),
          LOCK_PROOF_BUDGET_MS,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

type LockWait = {
  pid: number
  application_name: string
  wait_event_type: string | null
  wait_event: string | null
  query: string
  blockers: number[]
  waiting_locktypes: string[] | null
  has_granted_admission_relation: boolean
}

// The specific transaction holding the admission-row lock, identified
// before the waiter starts: the one backend of the expected client
// inside a transaction holding a granted relation lock on
// AdmissionApplication (RowShareLock from SELECT ... FOR UPDATE, or
// RowExclusiveLock from the transfer UPDATE). Exactly one must exist;
// anything else is a broken fixture, not a lock proof.
async function findLockHolderPid(applicationName: string): Promise<number> {
  const deadline = Date.now() + LOCK_PROOF_BUDGET_MS
  let holders: { pid: number }[] = []
  for (;;) {
    holders = await raw.$queryRaw<{ pid: number }[]>`
      SELECT DISTINCT a.pid
        FROM pg_stat_activity a
        JOIN pg_locks l ON l.pid = a.pid AND l.granted AND l.locktype = 'relation'
       WHERE a.datname = current_database()
         AND a.application_name = ${applicationName}
         AND a.pid <> pg_backend_pid()
         AND a.xact_start IS NOT NULL
         AND l.relation = '"AdmissionApplication"'::regclass
         AND l.mode IN ('RowShareLock', 'RowExclusiveLock')`
    if (holders.length === 1) return holders[0].pid
    if (Date.now() >= deadline) {
      throw new Error(
        `expected exactly one ${applicationName} backend holding a granted AdmissionApplication relation lock, ` +
          `found ${holders.length}: ${JSON.stringify(holders)}`,
      )
    }
    await sleep(25)
  }
}

// Proof, not timing: poll pg_stat_activity until this suite's app
// backend is actually blocked (wait_event_type 'Lock') running the
// expected AdmissionApplication statement, with pg_blocking_pids
// naming exactly the holder transaction's PID. A held row reports an
// ungranted tuple/transactionid lock while the relation lock is
// already granted — that shape is asserted by the caller. Bounded by
// the caller's budget inside the official transaction timeout; on
// expiry the last snapshot is in the error so a failure shows what
// PostgreSQL actually reported instead of a bare pending promise.
async function waitForLockWait(
  expected: { queryPattern: RegExp; blockerPid: number },
  timeoutMs: number,
): Promise<LockWait> {
  const deadline = Date.now() + timeoutMs
  let last: LockWait[] = []
  for (;;) {
    last = await raw.$queryRaw<LockWait[]>`
      SELECT a.pid,
             a.application_name,
             a.wait_event_type,
             a.wait_event,
             a.query,
             pg_blocking_pids(a.pid) AS blockers,
             (SELECT array_agg(DISTINCT l.locktype)
                FROM pg_locks l
               WHERE l.pid = a.pid AND NOT l.granted) AS waiting_locktypes,
             EXISTS (SELECT 1
                       FROM pg_locks l
                      WHERE l.pid = a.pid AND l.granted AND l.locktype = 'relation'
                        AND l.relation = '"AdmissionApplication"'::regclass) AS has_granted_admission_relation
        FROM pg_stat_activity a
       WHERE a.datname = current_database()
         AND a.application_name = ${APP_NAME}
         AND cardinality(pg_blocking_pids(a.pid)) > 0`
    const match = last.find(
      (row) =>
        row.wait_event_type === 'Lock' &&
        expected.queryPattern.test(row.query) &&
        row.blockers.length === 1 &&
        row.blockers[0] === expected.blockerPid,
    )
    if (match) return match
    if (Date.now() >= deadline) {
      throw new Error(
        `no ${APP_NAME} backend blocked on the expected AdmissionApplication statement by holder pid ` +
          `${expected.blockerPid} within ${timeoutMs}ms; pg_stat_activity snapshot: ` +
          JSON.stringify(last.map((row) => ({ ...row, query: row.query.slice(0, 200) }))),
      )
    }
    await sleep(25)
  }
}

// The held-row lock shape: ungranted tuple/transactionid (never an
// ungranted relation lock — RowShare/RowExclusive on the relation do
// not conflict), with the AdmissionApplication relation lock granted.
function expectHeldRowLockShape(wait: LockWait) {
  expect(wait.waiting_locktypes?.length).toBeGreaterThan(0)
  expect(wait.waiting_locktypes?.every((t) => t === 'tuple' || t === 'transactionid')).toBe(true)
  // Compare the table's OID in PostgreSQL, not regclass::text, which
  // quotes this mixed-case Prisma table name.
  expect(wait.has_granted_admission_relation).toBe(true)
}

type Fixture = {
  admin: { id: string; name: string; role: string }
  oldSupervisor: { id: string; name: string; role: string }
  newSupervisor: { id: string; name: string; role: string }
  studentId: string
  programId: string
  admissionId: string
  attemptId: string
}

async function seed(scenario: string, studentEmail?: string): Promise<Fixture> {
  const admin = { id: uid(`${scenario}-admin`), name: 'Synthetic admin', role: 'ADMIN' }
  const oldSupervisor = { id: uid(`${scenario}-sup-old`), name: 'Synthetic supervisor old', role: 'SUPERVISOR' }
  const newSupervisor = { id: uid(`${scenario}-sup-new`), name: 'Synthetic supervisor new', role: 'SUPERVISOR' }
  const studentId = uid(`${scenario}-student`)
  const programId = uid(`${scenario}-program`)
  const unitId = uid(`${scenario}-unit`)
  const examId = uid(`${scenario}-exam`)
  const admissionId = uid(`${scenario}-admission`)
  const attemptId = uid(`${scenario}-attempt`)
  await raw.user.createMany({
    data: [
      { ...admin, email: `${admin.id}@example.test`, password: 'fixture-only', status: 'ACTIVE' },
      { ...oldSupervisor, email: `${oldSupervisor.id}@example.test`, password: 'fixture-only', status: 'ACTIVE' },
      { ...newSupervisor, email: `${newSupervisor.id}@example.test`, password: 'fixture-only', status: 'ACTIVE' },
      {
        id: studentId, name: 'Synthetic student', role: 'STUDENT', status: 'ACTIVE',
        email: studentEmail || `${studentId}@example.test`, password: 'fixture-only',
      },
    ],
  })
  await raw.program.create({
    data: {
      id: programId, slug: programId, titleAr: 'برنامج اختبار معزول',
      description: 'Synthetic only', category: 'DIPLOMA', price: 60, semestersCount: 1,
    },
  })
  await raw.unit.create({
    data: { id: unitId, programId, order: 1, semester: 1, status: 'APPROVED', title: 'وحدة اختبار', content: '[]' },
  })
  await raw.exam.create({ data: { id: examId, unitId, title: 'امتحان اختبار', status: 'READY', passScore: 60 } })
  await raw.admissionApplication.create({
    data: {
      id: admissionId, reference: uid(`${scenario}-ref`), fullName: 'Synthetic student',
      email: `${studentId}@example.test`, phone: '000', country: 'PS', education: 'BACHELOR',
      program: 'برنامج اختبار معزول', programId, userId: studentId, status: 'SUPERVISOR_ASSIGNED',
      supervisorId: oldSupervisor.id, supervisorAt: new Date(Date.now() - 60_000), supervisionMode: 'HYBRID',
    },
  })
  await raw.examAttempt.create({
    data: {
      id: attemptId, userId: studentId, examId, status: 'GRADED', score: 55, passed: false,
      aiGraded: true, appealStatus: 'PENDING', appealReason: 'أستحق أكثر', appealedAt: new Date(),
    },
  })
  return { admin, oldSupervisor, newSupervisor, studentId, programId, admissionId, attemptId }
}

function decide(fixture: Fixture, action: 'APPROVE' | 'REJECT', finalScore?: number) {
  return decideAppeal(new NextRequest('http://localhost/api/supervisor/appeals', {
    method: 'PATCH',
    body: JSON.stringify({ type: 'UNIT', attemptId: fixture.attemptId, action, response: 'تمت المراجعة', finalScore }),
  }))
}

const appealNotifications = (studentId: string) => raw.notification.count({
  where: { userId: studentId, title: 'تم البت في التماس مراجعة نتيجتك' },
})

afterAll(async () => {
  decisionGate = null
  transferGate = null
  failNotificationFor.clear()
  // Nothing connected when the isolated PostgreSQL suite was intentionally skipped.
  // An extended Prisma client can initialize its connection during disconnect.
  if (!url) return
  if (url) {
    await raw.notificationOutbox.deleteMany({where:{recipientUserId:{startsWith:key}}})
    await raw.reopenAppeal.deleteMany({where:{userId:{startsWith:key}}})
    await raw.enrollment.deleteMany({where:{userId:{startsWith:key}}})
    await raw.programExamAttempt.deleteMany({where:{userId:{startsWith:key}}})
    await raw.programExam.deleteMany({where:{programId:{startsWith:key}}})
    await raw.notification.deleteMany({ where: { userId: { startsWith: key } } })
    await raw.auditLog.deleteMany({ where: { entityId: { startsWith: key } } })
    await raw.examAttempt.deleteMany({ where: { id: { startsWith: key } } })
    await raw.exam.deleteMany({ where: { id: { startsWith: key } } })
    await raw.unit.deleteMany({ where: { id: { startsWith: key } } })
    await raw.admissionApplication.deleteMany({ where: { id: { startsWith: key } } })
    await raw.program.deleteMany({ where: { id: { startsWith: key } } })
    await raw.user.deleteMany({ where: { id: { startsWith: key } } })
  }
  await raw.$disconnect()
  await (db as any).$disconnect()
})

pgTest('concurrent decisions on one appeal save exactly one decision and one notification', async () => {
  const fixture = await seed('concurrent')
  actor = fixture.oldSupervisor
  const responses = await Promise.all([decide(fixture, 'APPROVE', 72), decide(fixture, 'REJECT')])
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409])

  const attempt = await raw.examAttempt.findUniqueOrThrow({ where: { id: fixture.attemptId } })
  expect(attempt.appealStatus).toBe('REVIEWED')
  expect(attempt.reviewedById).toBe(fixture.oldSupervisor.id)
  expect(attempt.reviewedAt).not.toBeNull()
  // The saved score is exactly the winner's: 72 if APPROVE won, the
  // original 55 if REJECT won — never a blend of both.
  const approveWon = responses[0].status === 200
  expect(attempt.score).toBe(approveWon ? 72 : 55)
  expect(attempt.passed).toBe(approveWon)
  expect(await appealNotifications(fixture.studentId)).toBe(1)
})

pgTest('decision first: a concurrent transfer waits on the row lock, then applies after the decision', async () => {
  const fixture = await seed('decision-first')
  actor = fixture.oldSupervisor
  decisionGate = { ...makeGate(), attemptId: fixture.attemptId }
  transferGate = { ...makeGate(), admissionId: fixture.admissionId }
  let decision: Promise<Response> | null = null
  let transfer: Promise<Response> | null = null
  try {
    decision = decide(fixture, 'APPROVE', 72)
    void decision.catch(() => undefined)
    // The decision transaction now holds the admission-row FOR UPDATE
    // lock, paused at its CAS write. Its 5s official timeout is
    // already running, so the proof budget starts here.
    await awaitGateOrSettled(decisionGate.enteredPromise, decision, 'decision')
    const gateAt = Date.now()
    const holderPid = await findLockHolderPid(APP_NAME)

    actor = fixture.admin
    transfer = patchAdmission(new NextRequest('http://localhost/api/admin/admissions', {
      method: 'PATCH',
      body: JSON.stringify({ id: fixture.admissionId, supervisorId: fixture.newSupervisor.id }),
    }))
    void transfer.catch(() => undefined)
    // The official transfer reached its admission-row update; prove from
    // pg_stat_activity/pg_blocking_pids that its backend is blocked on
    // that row lock by the decision transaction, not merely slow.
    await awaitGateOrSettled(transferGate.enteredPromise, transfer, 'transfer')
    const wait = await waitForLockWait(
      {
        queryPattern: /UPDATE\s+("public"\.)?"AdmissionApplication"/,
        blockerPid: holderPid,
      },
      Math.max(500, LOCK_PROOF_BUDGET_MS - (Date.now() - gateAt)),
    )
    expect(wait.blockers).toEqual([holderPid])
    expectHeldRowLockShape(wait)

    decisionGate.release()
    expect((await decision).status).toBe(200)
    expect((await transfer).status).toBe(200)
  } finally {
    // Always release the gates and let both transactions settle, even
    // when an assertion above failed, so no held lock leaks onwards.
    decisionGate?.release()
    transferGate?.release()
    decisionGate = null
    transferGate = null
    await Promise.race([
      Promise.allSettled([decision, transfer].filter((p): p is Promise<Response> => p !== null)),
      sleep(OFFICIAL_TX_TIMEOUT_MS),
    ])
  }

  const attempt = await raw.examAttempt.findUniqueOrThrow({ where: { id: fixture.attemptId } })
  expect(attempt).toMatchObject({ appealStatus: 'REVIEWED', score: 72, reviewedById: fixture.oldSupervisor.id })
  const admission = await raw.admissionApplication.findUniqueOrThrow({ where: { id: fixture.admissionId } })
  expect(admission.supervisorId).toBe(fixture.newSupervisor.id)
  expect(await appealNotifications(fixture.studentId)).toBe(1)
})

pgTest('transfer first: the previous supervisor waits, then is refused and nothing is decided', async () => {
  const fixture = await seed('transfer-first')
  actor = fixture.oldSupervisor
  const locked = makeGate()
  const commitGate = makeGate()
  // The official admin transfer is a single autocommit update of this
  // row (supervisorId/supervisorAt/supervisionMode, status preserved),
  // so it cannot be held pre-commit through the route. This held
  // transaction performs exactly that update to prove the decision
  // waits on the row lock and re-reads the committed assignment.
  let holderPid = 0
  const transfer = raw.$transaction(async (tx) => {
    const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    holderPid = pid
    await tx.admissionApplication.update({
      where: { id: fixture.admissionId },
      data: {
        supervisorId: fixture.newSupervisor.id,
        supervisorAt: new Date(),
        supervisionMode: 'HYBRID',
        titleApprovalSupervisorId: null,
        titleApprovalGrantedAt: null,
      },
    })
    locked.entered()
    await commitGate.releasePromise
    // This held transaction is the test's own, so it gets an explicit
    // longer timeout; the waiting decision remains bound by the
    // official 5s, which is what budgets the proof below.
  }, { timeout: 15_000, maxWait: 5_000 })
  let decision: Promise<Response> | null = null
  try {
    await awaitGateOrSettled(locked.enteredPromise, transfer, 'held transfer')
    // The PID captured inside the held transaction is the holder the
    // snapshot independently finds — the same specific transaction.
    expect(await findLockHolderPid(RAW_NAME)).toBe(holderPid)
    decision = decide(fixture, 'APPROVE', 72)
    const decisionAt = Date.now()
    void decision.catch(() => undefined)
    // Prove from pg_stat_activity/pg_blocking_pids that the decision
    // backend is blocked in its SELECT ... FOR UPDATE on
    // AdmissionApplication by the held transfer transaction (raw
    // client), not merely slow to start.
    const wait = await waitForLockWait(
      {
        queryPattern: /FROM\s+("public"\.)?"AdmissionApplication"[\s\S]*FOR UPDATE/i,
        blockerPid: holderPid,
      },
      Math.max(500, LOCK_PROOF_BUDGET_MS - (Date.now() - decisionAt)),
    )
    expect(wait.blockers).toEqual([holderPid])
    expectHeldRowLockShape(wait)
    commitGate.release()
    await transfer
    expect((await decision).status).toBe(403)
  } finally {
    // Always let the held transfer commit and the decision settle, even
    // when an assertion above failed, so no held lock leaks onwards.
    commitGate.release()
    await Promise.race([
      Promise.allSettled([transfer, ...(decision ? [decision] : [])]),
      sleep(OFFICIAL_TX_TIMEOUT_MS),
    ])
  }

  const attempt = await raw.examAttempt.findUniqueOrThrow({ where: { id: fixture.attemptId } })
  expect(attempt).toMatchObject({ appealStatus: 'PENDING', score: 55, reviewedById: null, reviewedAt: null })
  const admission = await raw.admissionApplication.findUniqueOrThrow({ where: { id: fixture.admissionId } })
  expect(admission.supervisorId).toBe(fixture.newSupervisor.id)
  expect(await appealNotifications(fixture.studentId)).toBe(0)

  // The current supervisor can still decide the untouched appeal.
  actor = fixture.newSupervisor
  expect((await decide(fixture, 'REJECT')).status).toBe(200)
  expect(await appealNotifications(fixture.studentId)).toBe(1)
})

pgTest('a notification write failure rolls the decision back; retry commits the decision and exactly one notice', async () => {
  const fixture = await seed('notify-failure')
  actor = fixture.oldSupervisor
  failNotificationFor.add(fixture.studentId)
  try {
    expect((await decide(fixture, 'APPROVE', 72)).status).toBe(500)
  } finally {
    failNotificationFor.delete(fixture.studentId)
  }
  const pending = await raw.examAttempt.findUniqueOrThrow({ where: { id: fixture.attemptId } })
  expect(pending).toMatchObject({ appealStatus: 'PENDING', score: 55, reviewedById: null })
  expect(await appealNotifications(fixture.studentId)).toBe(0)
  expect((await decide(fixture, 'APPROVE',72)).status).toBe(200)
  expect((await raw.examAttempt.findUniqueOrThrow({where:{id:fixture.attemptId}}))).toMatchObject({appealStatus:'REVIEWED',score:72,reviewedById:fixture.oldSupervisor.id})
  expect(await appealNotifications(fixture.studentId)).toBe(1)
  expect((await decide(fixture, 'REJECT')).status).toBe(409)
  expect(await appealNotifications(fixture.studentId)).toBe(1)
})

pgTest('a suppressed test-recipient notification leaves the saved decision untouched', async () => {
  const fixture = await seed('notify-suppressed', `${uid('notify-suppressed-student')}@aact.test`)
  actor = fixture.oldSupervisor
  expect((await decide(fixture, 'REJECT')).status).toBe(200)
  const attempt = await raw.examAttempt.findUniqueOrThrow({ where: { id: fixture.attemptId } })
  expect(attempt).toMatchObject({ appealStatus: 'REVIEWED', score: 55, reviewedById: fixture.oldSupervisor.id })
  expect(await appealNotifications(fixture.studentId)).toBe(0)
})


async function seedReopen(fixture:Fixture){
  const enrollment=await raw.enrollment.create({data:{userId:fixture.studentId,programId:fixture.programId,admissionId:fixture.admissionId,status:'ACTIVE'}})
  return raw.reopenAppeal.create({data:{userId:fixture.studentId,programId:fixture.programId,enrollmentId:enrollment.id,semester:1,reason:'Synthetic reopening',status:'PENDING',decisionDeadline:new Date(Date.now()+3600000)}})
}
const list=(reopen=false)=>listAppeals(new NextRequest('http://localhost/api/supervisor/appeals'+(reopen?'?view=reopen':'')))
pgTest('ordinary grade appeal list fails closed if the current supervisor transfers after the pending rows are queried',async()=>{
  const f=await seed('list-grade')
  actor=f.oldSupervisor
  const first=await list();expect(first.status).toBe(200);expect((await first.json()).appeals.some((a:any)=>a.id===f.attemptId)).toBe(true)
  afterAppealRead={kind:'unit',run:()=>raw.admissionApplication.update({where:{id:f.admissionId},data:{supervisorId:f.newSupervisor.id,supervisorAt:new Date()}})}
  const stale=await list();expect(stale.status).toBe(503);expect((await stale.json()).appeals).toBeUndefined()
  const former=await list();expect(former.status).toBe(200);expect((await former.json()).appeals.some((a:any)=>a.id===f.attemptId)).toBe(false)
  actor=f.newSupervisor
  const current=await list();expect(current.status).toBe(200);expect((await current.json()).appeals.some((a:any)=>a.id===f.attemptId)).toBe(true)
})
pgTest('ordinary reopen list follows current supervisor, and neither old nor new supervisor may decide an admin-only reopening',async()=>{
  const f=await seed('list-reopen');const appeal=await seedReopen(f)
  actor=f.oldSupervisor
  const first=await list(true);expect(first.status).toBe(200);expect((await first.json()).appeals.some((a:any)=>a.id===appeal.id)).toBe(true)
  afterAppealRead={kind:'reopen',run:()=>raw.admissionApplication.update({where:{id:f.admissionId},data:{supervisorId:f.newSupervisor.id,supervisorAt:new Date()}})}
  const stale=await list(true);expect(stale.status).toBe(503);expect((await stale.json()).appeals).toBeUndefined()
  const former=await list(true);expect((await former.json()).appeals).toEqual([])
  const decide=(approve:boolean)=>decideReopen(new NextRequest('http://localhost/api/admin/reopen-appeals',{method:'POST',body:JSON.stringify({appealId:appeal.id,approve})}))
  expect((await decide(true)).status).toBe(403)
  actor=f.newSupervisor;expect((await (await list(true)).json()).appeals.some((a:any)=>a.id===appeal.id)).toBe(true)
  expect((await decide(true)).status).toBe(403)
  expect((await raw.reopenAppeal.findUniqueOrThrow({where:{id:appeal.id}})).status).toBe('PENDING')
  expect((await raw.examAttempt.findUniqueOrThrow({where:{id:f.attemptId}})).score).toBe(55)
})
pgTest('admin-only reopening decision and durable outbox notice roll back together on notification failure',async()=>{
  const f=await seed('reopen-notice');const appeal=await seedReopen(f)
  actor=f.admin
  const decide=()=>decideReopen(new NextRequest('http://localhost/api/admin/reopen-appeals',{method:'POST',body:JSON.stringify({appealId:appeal.id,approve:false,note:'Synthetic decision'})}))
  const count=()=>raw.notificationOutbox.count({where:{recipientUserId:f.studentId,kind:'REOPEN_APPEAL_DECIDED'}})
  failReopenNotice=true
  try{expect((await decide()).status).toBe(500)}finally{failReopenNotice=false}
  expect((await raw.reopenAppeal.findUniqueOrThrow({where:{id:appeal.id}})).status).toBe('PENDING')
  expect(await count()).toBe(0)
  expect((await decide()).status).toBe(200)
  expect((await raw.reopenAppeal.findUniqueOrThrow({where:{id:appeal.id}})).status).toBe('REJECTED')
  expect(await count()).toBe(1)
  expect((await decide()).status).toBe(409)
  expect(await count()).toBe(1)
  expect((await raw.examAttempt.findUniqueOrThrow({where:{id:f.attemptId}})).score).toBe(55)
})
pgTest('official program appeal route already rolls back when notification fails and never changes the original score',async()=>{
 const f=await seed('program-atomic')
 const exam=await raw.programExam.create({data:{programId:f.programId,title:'Synthetic semester',semester:1,status:'READY',passScore:60}})
 const attempt=await raw.programExamAttempt.create({data:{userId:f.studentId,examId:exam.id,status:'GRADED',score:55,passed:false,appealStatus:'PENDING',appealReason:'Synthetic',appealedAt:new Date()}})
 await raw.admissionApplication.update({where:{id:f.admissionId},data:{supervisorId:f.newSupervisor.id,supervisorAt:new Date()}})
 const decide=()=>decideProgramAppeal(new NextRequest('http://localhost/api/program-exam/appeal',{method:'PATCH',body:JSON.stringify({attemptId:attempt.id,action:'APPROVE',finalScore:77})}))
 actor=f.oldSupervisor;expect((await decide()).status).toBe(403)
 actor=f.newSupervisor;failNotificationFor.add(f.studentId)
 try{expect((await decide()).status).toBe(500)}finally{failNotificationFor.delete(f.studentId)}
 expect(await raw.programExamAttempt.findUniqueOrThrow({where:{id:attempt.id}})).toMatchObject({score:55,finalScore:null,appealStatus:'PENDING'})
 expect((await decide()).status).toBe(200)
 expect(await raw.programExamAttempt.findUniqueOrThrow({where:{id:attempt.id}})).toMatchObject({score:55,finalScore:77,appealStatus:'REVIEWED',reviewedById:f.newSupervisor.id})
 expect(await raw.notification.count({where:{userId:f.studentId,title:'تمت مراجعة اعتراضك'}})).toBe(1)
 expect((await decide()).status).toBe(409)
})

pgTest('transfer on an older admission that becomes the latest while SELECT FOR UPDATE waits cannot authorize the old supervisor',async()=>{
 const f=await seed('older-row-transfer')
 const older=uid('older-row-transfer-historical')
 await raw.admissionApplication.create({data:{id:older,reference:older,userId:f.studentId,programId:f.programId,supervisorId:f.newSupervisor.id,supervisorAt:new Date(Date.now()-3600000),supervisionMode:'HYBRID',status:'SUPERVISOR_ASSIGNED',fullName:'Synthetic student',email:f.studentId+'@example.test',phone:'000',country:'TEST',education:'BACHELOR',program:'Synthetic'}})
 actor=f.oldSupervisor
 const locked=makeGate(),release=makeGate()
 let holderPid=0
 const transfer=raw.$transaction(async tx=>{
  holderPid=(await tx.$queryRaw<{pid:number}[]>`SELECT pg_backend_pid() AS pid`)[0].pid
  await tx.admissionApplication.update({where:{id:older},data:{supervisorAt:new Date()}})
  locked.entered();await release.releasePromise
 },{timeout:15000,maxWait:5000})
 let decision:Promise<Response>|null=null
 try{
  await awaitGateOrSettled(locked.enteredPromise,transfer,'older row transfer')
  decision=decide(f,'APPROVE',99);void decision.catch(()=>undefined)
  const wait=await waitForLockWait({queryPattern:/FROM\s+("public"\.)?"AdmissionApplication"[\s\S]*FOR UPDATE/i,blockerPid:holderPid},LOCK_PROOF_BUDGET_MS)
  expect(wait.blockers).toEqual([holderPid]);expectHeldRowLockShape(wait)
  release.release();await transfer
  expect((await decision).status).toBe(403)
 }finally{release.release();await Promise.allSettled([transfer,...(decision?[decision]:[])])}
 expect(await raw.examAttempt.findUniqueOrThrow({where:{id:f.attemptId}})).toMatchObject({appealStatus:'PENDING',score:55,reviewedById:null})
 expect(await appealNotifications(f.studentId)).toBe(0)
 actor=f.newSupervisor
 expect((await decide(f,'REJECT')).status).toBe(200);expect(await appealNotifications(f.studentId)).toBe(1)
})


pgTest('a committed reopening survives platform/email distribution failure; same durable event recovers without duplicating notice',async()=>{
 const f=await seed('reopen-delivery');const appeal=await seedReopen(f)
 actor=f.admin
 const request=new NextRequest('http://localhost/api/admin/reopen-appeals',{method:'POST',body:JSON.stringify({appealId:appeal.id,approve:false})})
 expect((await decideReopen(request)).status).toBe(200)
 const event=await raw.notificationOutbox.findUniqueOrThrow({where:{idempotencyKey:'reopen-appeal-decided:'+appeal.id+':REJECTED'}})
 const count=()=>raw.notification.count({where:{userId:f.studentId,type:'REOPEN_APPEAL_DECIDED'}})
 expect(event.status).toBe('PENDING');expect(await count()).toBe(0)
 failPlatformDeliveryFor.add(f.studentId)
 try{
  const failed=await dispatchOutboxBatch(db,1,[event.id])
  expect(failed.errors).toBe(1)
 }finally{failPlatformDeliveryFor.delete(f.studentId)}
 expect((await raw.reopenAppeal.findUniqueOrThrow({where:{id:appeal.id}})).status).toBe('REJECTED')
 expect((await raw.notificationOutbox.findUniqueOrThrow({where:{id:event.id}})).status).toBe('PENDING');expect(await count()).toBe(0)
 failEmailDelivery=true
 const attempts=emailDeliveryAttempts
 try{await dispatchOutboxBatch(db,1,[event.id])}finally{failEmailDelivery=false}
 expect(await count()).toBe(1)
 expect((await raw.notificationOutbox.findUniqueOrThrow({where:{id:event.id}}))).toMatchObject({status:'SENT',emailStatus:'FAILED'})
 expect(emailDeliveryAttempts).toBe(attempts+1)
 expect((await raw.reopenAppeal.findUniqueOrThrow({where:{id:appeal.id}})).status).toBe('REJECTED')
 await dispatchOutboxBatch(db,1,[event.id])
 expect(await count()).toBe(1)
 expect(await raw.notificationOutbox.count({where:{idempotencyKey:event.idempotencyKey}})).toBe(1)
})

pgTest('approved unit reopening commits a single admin grant and event, without changing any exam grade or granting a second decision',async()=>{
 const f=await seed('reopen-approved'),appeal=await seedReopen(f)
 const unit=await raw.unit.findFirstOrThrow({where:{programId:f.programId}})
 await raw.reopenAppeal.update({where:{id:appeal.id},data:{unitId:unit.id}})
 actor=f.admin
 const approve=()=>decideReopen(new NextRequest('http://localhost/api/admin/reopen-appeals',{method:'POST',body:JSON.stringify({appealId:appeal.id,approve:true})}))
 const results=await Promise.all([approve(),approve()])
 expect(results.map(r=>r.status).sort()).toEqual([200,409])
 expect(await raw.reopenAppeal.findUniqueOrThrow({where:{id:appeal.id}})).toMatchObject({status:'APPROVED',unitId:unit.id,decidedById:f.admin.id})
 expect(await raw.notificationOutbox.count({where:{idempotencyKey:'reopen-appeal-decided:'+appeal.id+':APPROVED'}})).toBe(1)
 expect(await raw.examAttempt.findUniqueOrThrow({where:{id:f.attemptId}})).toMatchObject({score:55,passed:false,appealStatus:'PENDING'})
})
