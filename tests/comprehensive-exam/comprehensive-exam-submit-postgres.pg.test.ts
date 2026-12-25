import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// Real-PostgreSQL counterpart of the fixture deadline-race cases
// (seq 3246): the STARTED claim in submitAttempt is an updateMany CAS
// whose atomicity a fake DB cannot prove, and the qualification
// transaction (Serializable, certificate unique scope) only races for
// real against PostgreSQL. Opt-in only, behind the same isolated-test
// guard as the other audit-postgres suites: a dedicated loopback
// academy_audit* database named by ACADEMY_AUDIT_TEST_DB (CI job
// audit-postgres, postgres:16, migrations applied first). Without it
// every case skips and nothing connects anywhere. DATABASE_URL /
// DIRECT_URL, when set, must match that target exactly — protocol,
// host, port and disposable database name, no query/hash retargeting.
//
// Cases (receipt times are the handler's explicit server-receipt
// parameter, deadline + 5s, inside the 15s submission grace):
//  1. Two concurrent submissions, winner correct / loser wrong: the
//     loser really waits on the attempt-row lock (proven from
//     pg_stat_activity/pg_blocking_pids/pg_locks, blocker = the exact
//     holder backend PID, never a pending-promise sleep), then
//     [200, 409], one stored answer set with the winner's score, one
//     certificate, one QUALIFY audit row, one completed enrollment.
//  2. GET reopen concurrent with the winning POST after zero: GET
//     shows no questions (410 while STARTED) and does not expire the
//     attempt; the POST still grades once and issues one certificate;
//     a later GET returns GRADED + the same serial.
//  3. The uniqueness constraints themselves: a second attempt for one
//     invitation, a second answer for one attempt+question, and a
//     second certificate for one enrollment+type+scope all reject.
//
// Gates are Prisma query-extension hooks on the app client: they only
// pause the winner after its claim update (row lock already held,
// before the answers write) so the race order is deterministic. All
// locking, CAS, grading and qualification are the real handler/lib
// code against real rows. Fixtures are synthetic and namespaced per
// run; no production/QA database, no real exam, no live AI.

type DbTarget = { protocol: string; hostname: string; port: string; pathname: string }
function parseDisposableDbTarget(raw: string, label: string): DbTarget {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error(`${label} is not a valid database URL`)
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`${label} must not carry a query string or hash`)
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`${label} must use the postgresql protocol`)
  }
  if (parsed.hostname !== '127.0.0.1') {
    throw new Error(`${label} must name a loopback database`)
  }
  if (!/^\/academy_audit(_[a-z0-9]+)?$/.test(parsed.pathname)) {
    throw new Error(`${label} must name a dedicated disposable academy_audit database`)
  }
  return { protocol: parsed.protocol, hostname: parsed.hostname, port: parsed.port || '5432', pathname: parsed.pathname }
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

const APP_NAME = 'comprehensive-submit-pg-app'
const RAW_NAME = 'comprehensive-submit-pg-raw'
const appUrl = new URL(url || 'postgresql://unused@127.0.0.1:1/academy_audit')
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

// Armed only inside the race cases; null everywhere else. The winner
// pauses at the answers write, after the STARTED->GRADED claim update
// inside the same transaction, so the attempt-row lock is held.
let claimGate: (Gate & { attemptId: string }) | null = null

const db = new PrismaClient({ datasources: { db: { url: appUrl.toString() } } }).$extends({
  query: {
    comprehensiveExamAnswer: {
      async createMany({ args, query }: any) {
        const rows = Array.isArray(args?.data) ? args.data : [args?.data]
        if (claimGate && rows.some((row: any) => row?.attemptId === claimGate!.attemptId)) {
          claimGate.entered()
          await claimGate.releasePromise
        }
        return query(args)
      },
    },
  },
})

const key = 'comprehensive-submit-pg-' + crypto.randomUUID()
const uid = (suffix: string) => `${key}-${suffix}`

mock.module('@/lib/db', () => ({ db }))

const { openAttempt, submitAttempt } = await import('../../src/app/api/comprehensive-exams/attempt/handler')
const { buildComprehensiveAttemptDisplay, buildComprehensiveAttemptSnapshot } = await import(
  '../../src/lib/comprehensive-exam-phase2'
)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// submitAttempt opens its claim transaction with no options, so
// Prisma's defaults bound it (maxWait 2s, timeout 5s). Lock proof and
// gate release are budgeted inside that 5s.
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
        timer = setTimeout(() => reject(new Error(`${label} gate not reached within ${LOCK_PROOF_BUDGET_MS}ms`)), LOCK_PROOF_BUDGET_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

type LockWait = {
  pid: number
  wait_event_type: string | null
  query: string
  blockers: number[]
  waiting_locktypes: string[] | null
  has_granted_attempt_relation: boolean
}

// The winner backend, identified before the loser starts: the one app
// backend inside a transaction holding a granted relation lock on
// ComprehensiveExamAttempt (RowExclusiveLock from the claim UPDATE).
async function findLockHolderPid(): Promise<number> {
  const deadline = Date.now() + LOCK_PROOF_BUDGET_MS
  let holders: { pid: number }[] = []
  for (;;) {
    holders = await raw.$queryRaw<{ pid: number }[]>`
      SELECT DISTINCT a.pid
        FROM pg_stat_activity a
        JOIN pg_locks l ON l.pid = a.pid AND l.granted AND l.locktype = 'relation'
       WHERE a.datname = current_database()
         AND a.application_name = ${APP_NAME}
         AND a.pid <> pg_backend_pid()
         AND a.xact_start IS NOT NULL
         AND l.relation = '"ComprehensiveExamAttempt"'::regclass
         AND l.mode IN ('RowShareLock', 'RowExclusiveLock')`
    if (holders.length === 1) return holders[0].pid
    if (Date.now() >= deadline) {
      throw new Error(`expected exactly one ${APP_NAME} backend holding a granted ComprehensiveExamAttempt relation lock, found ${holders.length}: ${JSON.stringify(holders)}`)
    }
    await sleep(25)
  }
}

async function waitForLockWait(blockerPid: number): Promise<LockWait> {
  const deadline = Date.now() + LOCK_PROOF_BUDGET_MS
  let last: LockWait[] = []
  for (;;) {
    last = await raw.$queryRaw<LockWait[]>`
      SELECT a.pid,
             a.wait_event_type,
             a.query,
             pg_blocking_pids(a.pid) AS blockers,
             (SELECT array_agg(DISTINCT l.locktype)
                FROM pg_locks l
               WHERE l.pid = a.pid AND NOT l.granted) AS waiting_locktypes,
             EXISTS (SELECT 1
                       FROM pg_locks l
                      WHERE l.pid = a.pid AND l.granted AND l.locktype = 'relation'
                        AND l.relation = '"ComprehensiveExamAttempt"'::regclass) AS has_granted_attempt_relation
        FROM pg_stat_activity a
       WHERE a.datname = current_database()
         AND a.application_name = ${APP_NAME}
         AND cardinality(pg_blocking_pids(a.pid)) > 0`
    const match = last.find(
      (row) =>
        row.wait_event_type === 'Lock' &&
        /ComprehensiveExamAttempt/.test(row.query) &&
        row.blockers.length === 1 &&
        row.blockers[0] === blockerPid,
    )
    if (match) return match
    if (Date.now() >= deadline) {
      throw new Error(
        `no ${APP_NAME} backend blocked on ComprehensiveExamAttempt by holder pid ${blockerPid} within ${LOCK_PROOF_BUDGET_MS}ms; snapshot: ` +
          JSON.stringify(last.map((row) => ({ ...row, query: row.query.slice(0, 200) }))),
      )
    }
    await sleep(25)
  }
}

type Fixture = {
  token: string
  attemptId: string
  invitationId: string
  candidateId: string
  examId: string
  userId: string
  programId: string
  specializationId: string
  questionId: string
  correctDisplayIndex: number
  wrongDisplayIndex: number
  deadlineMs: number
  receiptMs: number
}

async function seed(scenario: string): Promise<Fixture> {
  const programId = uid(`${scenario}-program`)
  const specializationId = uid(`${scenario}-specialization`)
  const examId = uid(`${scenario}-exam`)
  const userId = uid(`${scenario}-user`)
  const candidateId = uid(`${scenario}-candidate`)
  const invitationId = uid(`${scenario}-invitation`)
  const attemptId = uid(`${scenario}-attempt`)
  const questionId = uid(`${scenario}-question`)
  const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
  const email = `${uid(scenario)}@aact.test`
  const durationMin = 10
  const startedAt = new Date(Date.now() - durationMin * 60_000)
  const deadlineMs = startedAt.getTime() + durationMin * 60_000
  const receiptMs = deadlineMs + 5_000 // after zero, inside the 15s grace

  await raw.program.createMany({
    data: [
      { id: programId, slug: uid(`${scenario}-program`), titleAr: 'برنامج معادلة اصطناعي', description: 'fixture', category: 'ACCREDITATION' },
      { id: specializationId, slug: uid(`${scenario}-spec`), titleAr: 'تخصص اصطناعي', description: 'fixture', category: 'MASTERS' },
    ],
  })
  await raw.user.create({ data: { id: userId, email, password: 'fixture-only', name: 'مرشح اصطناعي', role: 'STUDENT' } })
  await raw.comprehensiveExam.create({
    data: {
      id: examId,
      programId,
      specializationProgramId: specializationId,
      level: 'MASTERS',
      title: 'امتحان شامل اصطناعي',
      status: 'READY',
      passScore: 60,
      durationMin,
      totalPoints: 2,
    },
  })
  await raw.comprehensiveExamCandidate.create({
    data: {
      id: candidateId,
      examId,
      userId,
      fullName: 'مرشح اصطناعي',
      nationalId: uid(`${scenario}-national`),
      email,
      externalCertificateFileKey: 'fixture',
      externalCertificateFileName: 'fixture.pdf',
      idDocumentFileKey: 'fixture',
      idDocumentFileName: 'fixture.pdf',
      status: 'APPROVED',
    },
  })
  await raw.comprehensiveExamInvitation.create({
    data: { id: invitationId, candidateId, token, expiresAt: new Date(Date.now() + 86_400_000), status: 'USED' },
  })
  const snapshot = buildComprehensiveAttemptSnapshot([
    { id: questionId, order: 1, type: 'TF', text: 'سؤال اصطناعي', options: JSON.stringify(['صح', 'خطأ']), correctAnswer: '0' },
  ])
  await raw.comprehensiveExamAttempt.create({
    data: {
      id: attemptId,
      invitationId,
      candidateId,
      examId,
      questionSnapshot: JSON.stringify({ questions: snapshot, durationMin, passScore: 60 }),
      status: 'STARTED',
      startedAt,
    },
  })
  const display = buildComprehensiveAttemptDisplay(attemptId, snapshot)
  const correctDisplayIndex = display[0].displayToReal.indexOf(0)
  return {
    token,
    attemptId,
    invitationId,
    candidateId,
    examId,
    userId,
    programId,
    specializationId,
    questionId,
    correctDisplayIndex,
    wrongDisplayIndex: correctDisplayIndex === 0 ? 1 : 0,
    deadlineMs,
    receiptMs,
  }
}

function submitRequest(fixture: Fixture, selectedOption: number) {
  return new NextRequest('http://localhost/api/comprehensive-exams/attempt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: fixture.token, answers: [{ questionId: fixture.questionId, selectedOption }] }),
  })
}

function openRequest(fixture: Fixture) {
  return new NextRequest(`http://localhost/api/comprehensive-exams/attempt?token=${fixture.token}`)
}

async function storedOutcome(fixture: Fixture) {
  const [attempt, answers, certificates, enrollments] = await Promise.all([
    raw.comprehensiveExamAttempt.findUnique({ where: { id: fixture.attemptId } }),
    raw.comprehensiveExamAnswer.findMany({ where: { attemptId: fixture.attemptId } }),
    raw.certificate.findMany({ where: { comprehensiveExamId: fixture.examId } }),
    raw.enrollment.findMany({ where: { userId: fixture.userId } }),
  ])
  return { attempt, answers, certificates, enrollments }
}

afterAll(async () => {
  claimGate = null
  // Without the explicit disposable DB opt-in, do not initialize Prisma on disconnect.
  if (!url) return
  if (url) {
    const certs = await raw.certificate.findMany({ where: { comprehensiveExamId: { startsWith: key } }, select: { id: true } })
    await raw.auditLog.deleteMany({ where: { entity: 'Certificate', entityId: { in: certs.map((c) => c.id) } } })
    await raw.certificate.deleteMany({ where: { comprehensiveExamId: { startsWith: key } } })
    await raw.enrollment.deleteMany({ where: { userId: { startsWith: key } } })
    await raw.comprehensiveExamAttempt.deleteMany({ where: { id: { startsWith: key } } })
    await raw.comprehensiveExamInvitation.deleteMany({ where: { id: { startsWith: key } } })
    await raw.comprehensiveExamCandidate.deleteMany({ where: { id: { startsWith: key } } })
    await raw.comprehensiveExam.deleteMany({ where: { id: { startsWith: key } } })
    await raw.program.deleteMany({ where: { id: { startsWith: key } } })
    await raw.user.deleteMany({ where: { id: { startsWith: key } } })
  }
  await raw.$disconnect()
  await (db as any).$disconnect()
})

pgTest('two concurrent submissions inside grace: loser waits on the attempt-row lock, [200,409], one result and one certificate', async () => {
  const fixture = await seed('race')
  const gate = makeGate()
  claimGate = { ...gate, attemptId: fixture.attemptId }
  let winner: Promise<Response> | undefined
  let loser: Promise<Response> | undefined
  try {
    winner = submitAttempt(submitRequest(fixture, fixture.correctDisplayIndex), fixture.receiptMs)
    void winner.catch(() => undefined)
    await awaitGateOrSettled(gate.enteredPromise, winner, 'winner submission')
    const holderPid = await findLockHolderPid()
    loser = submitAttempt(submitRequest(fixture, fixture.wrongDisplayIndex), fixture.receiptMs)
    void loser.catch(() => undefined)
    const wait = await waitForLockWait(holderPid)
    expect(wait.waiting_locktypes?.length).toBeGreaterThan(0)
    expect(wait.waiting_locktypes?.every((t) => t === 'tuple' || t === 'transactionid')).toBe(true)
    // OID comparison in PostgreSQL, not regclass::text (quoted name).
    expect(wait.has_granted_attempt_relation).toBe(true)
    gate.release()
    const [winnerRes, loserRes] = await Promise.all([winner, loser])
    expect([winnerRes.status, loserRes.status].sort()).toEqual([200, 409])
    const winnerBody = await winnerRes.json()
    expect(winnerBody).toMatchObject({ ok: true, passed: true, qualified: true })
    expect(typeof winnerBody.certificateSerial).toBe('string')
    const loserBody = await loserRes.json()
    expect(loserBody.code).toBe('ALREADY_SUBMITTED')
  } finally {
    gate.release()
    claimGate = null
    await Promise.allSettled([winner, loser].filter((work): work is Promise<Response> => work !== undefined))
  }
  const { attempt, answers, certificates, enrollments } = await storedOutcome(fixture)
  expect(attempt?.status).toBe('GRADED')
  expect(attempt?.passed).toBe(true)
  expect(attempt?.submittedAt?.getTime()).toBe(fixture.receiptMs)
  expect(answers).toHaveLength(1)
  expect(answers[0].isCorrect).toBe(true)
  expect(certificates).toHaveLength(1)
  expect(certificates[0].certificateScope).toBe(fixture.specializationId)
  expect(enrollments).toHaveLength(1)
  expect(enrollments[0].status).toBe('COMPLETED')
  expect(enrollments[0].certificateNo).toBe(certificates[0].serial)
  const audits = await raw.auditLog.findMany({ where: { action: 'QUALIFY_COMPREHENSIVE_EXAM', entityId: certificates[0].id } })
  expect(audits).toHaveLength(1)
})

pgTest('GET reopen concurrent with POST after zero inside grace: no questions, no expiry, one graded result', async () => {
  const fixture = await seed('reopen')
  const gate = makeGate()
  claimGate = { ...gate, attemptId: fixture.attemptId }
  let serial: string
  let post: Promise<Response> | undefined
  try {
    post = submitAttempt(submitRequest(fixture, fixture.correctDisplayIndex), fixture.receiptMs)
    void post.catch(() => undefined)
    await awaitGateOrSettled(gate.enteredPromise, post, 'submission')
    // Reopen received after zero, while the claim transaction is held:
    // it must show no questions and must not expire the attempt.
    const getRes = await openAttempt(openRequest(fixture), fixture.receiptMs)
    expect(getRes.status).toBe(410)
    const getBody = await getRes.json()
    expect(getBody.code).toBe('ATTEMPT_EXPIRED')
    expect(getBody.questions).toBeUndefined()
    gate.release()
    const postRes = await post
    expect(postRes.status).toBe(200)
    serial = (await postRes.json()).certificateSerial
    expect(typeof serial).toBe('string')
  } finally {
    gate.release()
    claimGate = null
    if (post) await Promise.allSettled([post])
  }
  const { attempt, answers, certificates } = await storedOutcome(fixture)
  expect(attempt?.status).toBe('GRADED')
  expect(answers).toHaveLength(1)
  expect(certificates).toHaveLength(1)
  expect(certificates[0].serial).toBe(serial!)
  // Result inquiry after the grace end returns the stored result.
  const again = await openAttempt(openRequest(fixture), fixture.deadlineMs + 60_000)
  expect(again.status).toBe(200)
  expect(await again.json()).toMatchObject({ status: 'GRADED', certificateSerial: serial! })
})

async function expectUniqueViolation(work: Promise<unknown>, fields: string[]) {
  let error: unknown
  try { await work } catch (caught) { error = caught }
  expect(error).toBeDefined()
  expect(error).toMatchObject({ code: 'P2002' })
  const target = (error as {meta?: {target?: unknown}}).meta?.target
  expect(Array.isArray(target)).toBe(true)
  expect([...(target as string[])].sort()).toEqual([...fields].sort())
}

pgTest('uniqueness constraints reject a second attempt, answer and certificate', async () => {
  const fixture = await seed('unique')
  const res = await submitAttempt(submitRequest(fixture, fixture.correctDisplayIndex), fixture.receiptMs)
  expect(res.status).toBe(200)
  const { certificates, enrollments } = await storedOutcome(fixture)
  expect(certificates).toHaveLength(1)
  expect(enrollments).toHaveLength(1)

  await expectUniqueViolation(
    raw.comprehensiveExamAttempt.create({
      data: { invitationId: fixture.invitationId, candidateId: fixture.candidateId, examId: fixture.examId, status: 'STARTED' },
    }),
    ['invitationId'],
  )
  await expectUniqueViolation(
    raw.comprehensiveExamAnswer.create({
      data: { attemptId: fixture.attemptId, questionId: fixture.questionId, selectedOption: 0, isCorrect: true, points: 2 },
    }),
    ['attemptId','questionId'],
  )
  await expectUniqueViolation(
    raw.certificate.create({
      data: {
        type: 'COMPREHENSIVE_EXAM',
        holderName: 'مرشح اصطناعي',
        program: 'تخصص اصطناعي',
        userId: fixture.userId,
        enrollmentId: enrollments[0].id,
        certificateScope: fixture.specializationId,
        comprehensiveExamId: fixture.examId,
        serial: uid('unique-serial-2'),
        qrToken: uid('unique-qr-2'),
      },
    }),
    ['enrollmentId','type','certificateScope'],
  )
  const after = await storedOutcome(fixture)
  expect(after.certificates).toHaveLength(1)
  expect(after.answers).toHaveLength(1)
})
