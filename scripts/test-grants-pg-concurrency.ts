/**
 * اختبار تنافس حقيقي على PostgreSQL لإصدار المنح المنظمة.
 *
 * ماذا يثبت على قاعدة حقيقية:
 *  A) سباق مقعد أخير: معاملتا حجز متزامنتان على تعريف منحة بسقف مقعد واحد
 *     — واحدة فقط تلتزم بعملية، والأخرى تُرفض «المقاعد اكتملت» بعد انتظار
 *     قفل التعريف. لا مقعد مزدوج أبداً.
 *  B) سباق الطالب نفسه: معاملتان متزامنتان للطالب نفسه — قفل صف المستخدم
 *     يُسلسلهما، والثانية ترى العملية الحاجزة وتُرفض. لا منحتان أبداً.
 *  C) تحرير الانتهاء بكود حقيقي: releaseStaleGrantOperations من مكتبة طبقة
 *     التنظيم نفسها تُقفل عملية أكوادها كلها منتهية على المخطط الحقيقي.
 *  D) سباق دعوات الانتظار: مقعد واحد وطالبان منتظران ومنفّذان متزامنان
 *     يستدعيان notifyWaitlistForFreeSeats من المكتبة نفسها — دعوة واحدة
 *     فقط تخرج، للأول بترتيب التسجيل، وصف Outbox واحد فقط.
 *  E) سلامة التسوية: التحرير التلقائي لا يلغي أبداً عملية حية — عملية
 *     مُصدَرة بكود حي تبقى، وعملية INCOMPLETE بكود حي تبقى، وعملية
 *     ISSUING قديمة لها رابط تبقى؛ وحدها ISSUING المهجورة بلا روابط
 *     تُحرَّر.
 *
 * حدود الإثبات بصراحة: دالة الحجز داخل مسار الإدارة (reserveGrantOperation)
 * ليست قابلة للاستيراد من سكربت، فالمعاملة هنا تُعيد تنفيذ نمطها حرفياً
 * (قفل صف المستخدم ثم قفل صف التعريف بترتيب المسار نفسه، ثم عدّ العمليات
 * الحاجزة، ثم الإدراج) — ومنطق المسار نفسه مثبت في مجموعة الاختبارات
 * الوهمية (tests/payments/payment-settlement.test.ts). ما يثبته هذا
 * السكربت هو أن النمط يُسلسل فعلاً على PostgreSQL حقيقية، وأن جداول
 * التنظيم الجديدة وقيودها تعمل كما صُممت.
 *
 * Environment:
 *   GRANTS_PG_TEST_DATABASE_URL — optional. Otherwise a disposable docker
 *     postgres:16 container uses a Docker-assigned loopback port and is removed at exit.
 *   Safety: refuses to run unless the host is localhost AND the database
 *     name carries "test" as a whole token AND no "prod" marker — a
 *     substring rule is not a guard ("official_production" contains "ci").
 *
 * Exit codes: 0 = every assertion passed · 1 = an assertion failed ·
 * 2 = environment could not be prepared.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const ENV_URL = process.env.GRANTS_PG_TEST_DATABASE_URL || ''
const DOCKER_CONTAINER = `aact-grants-pg-${process.pid}-${randomUUID().slice(0, 12)}`
const PG_READY_DEADLINE_MS = 90_000

const failures: string[] = []
let dbRef: any = null
let startedContainer = false

class StageError extends Error { exitCode = 2 }

function sleep(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)) }

function check(label: string, ok: boolean, evidence: string) {
  if (ok) console.log(`[PASS] ${label} — ${evidence}`)
  else {
    console.error(`[FAIL] ${label} — ${evidence}`)
    console.log(`::error title=GRANTS_PG_FAIL::${label} — ${evidence}`.replace(/[%]/g, '%25').replace(/[\r\n]/g, ' '))
    failures.push(label)
  }
}

function runCommand(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: env || process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: stderr + String(error) }))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function outputTail(text: string, lines = 25): string {
  return text.split('\n').slice(-lines).join('\n').trim()
}

function assertSafeDatabaseUrl(rawUrl: string): string {
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch {
    throw new StageError('[ENV] GRANTS_PG stage 0: database URL is not parseable — refusing to continue')
  }
  const host = parsed.hostname.toLowerCase()
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, '')).toLowerCase()
  const localHost = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  // All three conditions must hold: a local host, a name carrying "test"
  // as a whole token, and no production marker anywhere in the name. A
  // substring rule alone is not a guard — "official_production" contains
  // "ci" and must never pass.
  const testToken = /(^|[^a-z0-9])test([^a-z0-9]|$)/.test(dbName)
  const productionName = dbName.includes('prod')
  if (!localHost || !testToken || productionName) {
    throw new StageError(`[ENV] GRANTS_PG stage 0: SAFETY REFUSAL — host "${host}", database "${dbName}": this script only runs against a localhost database whose name marks it as a test database and never against a production-named one.`)
  }
  return rawUrl
}

async function resolveDatabaseUrl(): Promise<string> {
  if (ENV_URL) {
    console.log('[STAGE 0] Using GRANTS_PG_TEST_DATABASE_URL from the environment')
    return assertSafeDatabaseUrl(ENV_URL)
  }
  console.log(`[STAGE 0] Starting disposable docker postgres:16 as ${DOCKER_CONTAINER} with an isolated loopback port`)
  const run = await runCommand('docker', [
    'run', '-d', '--name', DOCKER_CONTAINER,
    '-e', 'POSTGRES_USER=grants_test',
    '-e', 'POSTGRES_PASSWORD=grants_test_only',
    '-e', 'POSTGRES_DB=academy_grants_test',
    '-p', '127.0.0.1::5432',
    'postgres:16',
  ])
  if (run.code !== 0) {
    throw new StageError(`[ENV] GRANTS_PG stage 0: docker could not start the test PostgreSQL (exit ${run.code}).\n${outputTail(run.stderr || run.stdout)}`)
  }
  startedContainer = true
  const deadline = Date.now() + PG_READY_DEADLINE_MS
  for (;;) {
    const probe = await runCommand('docker', ['exec', DOCKER_CONTAINER, 'pg_isready', '-U', 'grants_test', '-d', 'academy_grants_test'])
    if (probe.code === 0) break
    if (Date.now() > deadline) throw new StageError('[ENV] GRANTS_PG stage 0: PostgreSQL did not become ready in time')
    await sleep(1000)
  }
  const mapping = await runCommand('docker', ['port', DOCKER_CONTAINER, '5432/tcp'])
  const binding = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(mapping.stdout.trim())
  if (mapping.code !== 0 || !binding || Number(binding[1]) > 65535) {
    throw new StageError('[ENV] GRANTS_PG stage 0: Docker did not report a valid loopback port; refusing to use an unknown database')
  }
  return assertSafeDatabaseUrl(`postgresql://grants_test:grants_test_only@127.0.0.1:${binding[1]}/academy_grants_test`)
}

// The reservation transaction, mirroring reserveGrantOperation in
// src/app/api/admin/payments/waivers/route.ts statement for statement:
// lock the student row, lock the definition row, re-check the
// one-scholarship hold, count occupied seats, insert the operation.
async function reservePattern(db: any, args: { userId: string; definitionId: string; programId: string; seats: number; holdMs?: number }) {
  return db.$transaction(async (tx: any) => {
    const userRows = await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${args.userId} FOR UPDATE`
    if (userRows.length !== 1) throw new Error('USER_LOCK_MISS')
    const policyRows = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (policyRows.length !== 1) throw new Error('DEFINITION_LOCK_MISS')
    const existing = await tx.scholarshipGrantOperation.findFirst({
      where: { userId: args.userId, status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] } },
      select: { id: true },
    })
    if (existing) throw new Error('ALREADY_RESERVED')
    const occupied = await tx.scholarshipGrantOperation.count({
      where: { definitionId: args.definitionId, programId: args.programId, status: { in: ['ISSUING', 'ISSUED', 'APPROVED', 'INCOMPLETE'] } },
    })
    if (occupied >= args.seats) throw new Error('GRANT_FULL')
    if (args.holdMs) await sleep(args.holdMs)
    return tx.scholarshipGrantOperation.create({
      data: {
        definitionId: args.definitionId, userId: args.userId,
        admissionId: 'adm-' + args.userId, programId: args.programId,
        status: 'ISSUED', expectedCodes: 1, expectedCents: 5000,
      },
    })
  })
}

async function main() {
  const databaseUrl = await resolveDatabaseUrl()
  console.log('[STAGE 1] prisma db push --skip-generate against the throwaway database')
  const env = { ...process.env, DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl }
  const push = await runCommand('bunx', ['prisma', 'db', 'push', '--skip-generate'], env)
  if (push.code !== 0) {
    throw new StageError(`[ENV] GRANTS_PG stage 1: prisma db push failed (exit ${push.code}).\n${outputTail(push.stdout + '\n' + push.stderr, 40)}`)
  }
  process.env.DATABASE_URL = databaseUrl
  const { db } = await import('@/lib/db')
  dbRef = db
  const { releaseStaleGrantOperations, notifyWaitlistForFreeSeats, joinScholarshipWaitlist } = await import('@/lib/scholarship-waitlist')

  await db.user.createMany({
    data: [
      { id: 'pg-g-user-a', email: 'a@grants.test', name: 'A', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' },
      { id: 'pg-g-user-b', email: 'b@grants.test', name: 'B', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' },
    ],
  })
  const definition = await db.scholarshipDefinition.create({
    data: {
      title: 'حملة سباق المقعد', scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'اختبار تنافس', active: true,
      programs: { create: [{ programId: 'pg-g-program', seats: 1 }] },
    },
  })

  // Scenario A: two different students race for the single seat.
  const raceA = await Promise.allSettled([
    reservePattern(db, { userId: 'pg-g-user-a', definitionId: definition.id, programId: 'pg-g-program', seats: 1, holdMs: 400 }),
    reservePattern(db, { userId: 'pg-g-user-b', definitionId: definition.id, programId: 'pg-g-program', seats: 1 }),
  ])
  const wonA = raceA.filter((r) => r.status === 'fulfilled')
  const lostA = raceA.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]
  check('A: exactly one racer reserves the last seat', wonA.length === 1, `fulfilled=${wonA.length}`)
  check('A: the loser is refused with GRANT_FULL after waiting on the lock',
    lostA.length === 1 && String(lostA[0]?.reason?.message || '').includes('GRANT_FULL'),
    `rejected=${lostA.length} reason=${String(lostA[0]?.reason?.message || '')}`)
  const afterA = await db.scholarshipGrantOperation.count({ where: { definitionId: definition.id } })
  check('A: exactly one operation exists after the race', afterA === 1, `operations=${afterA}`)

  // Scenario B: a FRESH student with no reservation races himself — the
  // user lock serializes both attempts, exactly one wins and the second
  // sees the occupying operation it just created.
  await db.user.create({ data: { id: 'pg-g-user-d', email: 'd@grants.test', name: 'D', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' } })
  const raceB = await Promise.allSettled([
    reservePattern(db, { userId: 'pg-g-user-d', definitionId: definition.id, programId: 'pg-g-program', seats: 99, holdMs: 300 }),
    reservePattern(db, { userId: 'pg-g-user-d', definitionId: definition.id, programId: 'pg-g-program', seats: 99 }),
  ])
  const wonB = raceB.filter((r) => r.status === 'fulfilled')
  const rejectedB = raceB.filter((r) => r.status === 'rejected') as PromiseRejectedResult[]
  check('B: a fresh student racing himself wins exactly once',
    wonB.length === 1 && rejectedB.length === 1 && String(rejectedB[0].reason?.message || '').includes('ALREADY_RESERVED'),
    `outcomes=${raceB.map((r) => r.status).join(',')}`)
  const afterB = await db.scholarshipGrantOperation.count({ where: { definitionId: definition.id, userId: 'pg-g-user-d' } })
  check('B: exactly one operation exists for the fresh student', afterB === 1, `operations=${afterB}`)

  // Scenario C: the shipped waitlist library closes a fully expired
  // reservation against the real schema and constraints.
  const staleUser = await db.user.create({ data: { email: 'c@grants.test', name: 'C', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' } })
  const staleOp = await db.scholarshipGrantOperation.create({
    data: {
      definitionId: definition.id, userId: staleUser.id, admissionId: 'adm-c',
      programId: 'pg-g-program-2', status: 'ISSUED', expectedCodes: 1, expectedCents: 5000,
    },
  })
  const payment = await db.payment.create({
    data: {
      userId: staleUser.id, purpose: 'TUITION', status: 'UNPAID', description: 'رسوم دراسية — اختبار تنافس',
      amount: 199.99, amountCents: 19999, invoiceNo: 'PG-GRANTS-INV-1',
    },
  })
  const code = await db.paymentWaiverCode.create({
    data: {
      paymentId: payment.id, codeHash: 'pg-grants-hash', codePreview: 'PG-GRANTS',
      waiverType: 'PARTIAL_TUITION', reason: 'اختبار تنافس', status: 'EXPIRED', expiresAt: new Date(Date.now() - 60_000),
    },
  })
  await db.scholarshipGrantLink.create({
    data: {
      definitionId: definition.id, operationId: staleOp.id, waiverCodeId: code.id,
      paymentId: payment.id, userId: staleUser.id, admissionId: 'adm-c',
      programId: 'pg-g-program-2', baseCents: 19999, grantCents: 5000,
    },
  })
  const released = await releaseStaleGrantOperations(db, {})
  const staleAfter = await db.scholarshipGrantOperation.findUnique({ where: { id: staleOp.id } })
  check('C: expiry release closes the stale operation on the real schema',
    released.some((op: any) => op.id === staleOp.id) && staleAfter?.status === 'CANCELLED',
    `released=${released.length} status=${staleAfter?.status}`)

  // Scenario D: one free seat, two waiting students, two concurrent
  // executors running the shipped notify pass — exactly one invitation
  // may leave, for the first student in registration order.
  process.env.SCHOLARSHIP_ORGANIZATION_ENABLED = '1'
  await db.user.createMany({
    data: [
      { id: 'pg-g-user-w1', email: 'w1@grants.test', name: 'W1', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' },
      { id: 'pg-g-user-w2', email: 'w2@grants.test', name: 'W2', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' },
    ],
  })
  const waitlistDefinition = await db.scholarshipDefinition.create({
    data: {
      title: 'حملة سباق الانتظار', scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'اختبار تنافس', active: true,
      programs: { create: [{ programId: 'pg-g-program', seats: 1 }] },
    },
  })
  const entryW1 = await db.scholarshipWaitlistEntry.create({
    data: {
      definitionId: waitlistDefinition.id, userId: 'pg-g-user-w1', admissionId: 'adm-w1',
      programId: 'pg-g-program', status: 'WAITING', createdAt: new Date(Date.now() - 2000),
    },
  })
  const entryW2 = await db.scholarshipWaitlistEntry.create({
    data: {
      definitionId: waitlistDefinition.id, userId: 'pg-g-user-w2', admissionId: 'adm-w2',
      programId: 'pg-g-program', status: 'WAITING', createdAt: new Date(Date.now() - 1000),
    },
  })
  const [invited1, invited2] = await Promise.all([
    notifyWaitlistForFreeSeats(db, waitlistDefinition.id, 'pg-g-program'),
    notifyWaitlistForFreeSeats(db, waitlistDefinition.id, 'pg-g-program'),
  ])
  const entryW1After = await db.scholarshipWaitlistEntry.findUnique({ where: { id: entryW1.id } })
  const entryW2After = await db.scholarshipWaitlistEntry.findUnique({ where: { id: entryW2.id } })
  const outboxCount = await db.notificationOutbox.count({ where: { kind: 'SCHOLARSHIP_WAITLIST_OPENING' } })
  check('D: two concurrent executors send exactly one invitation for one seat',
    invited1 + invited2 === 1 && outboxCount === 1,
    `invited=${invited1}+${invited2} outbox=${outboxCount}`)
  check('D: the invitation goes to the first in registration order only',
    entryW1After?.status === 'NOTIFIED' && entryW2After?.status === 'WAITING',
    `w1=${entryW1After?.status} w2=${entryW2After?.status}`)

  // Scenario E: automatic settlement must never cancel a live grant or
  // an unlinked ISSUING reservation. The code issuer can persist a live
  // waiver before the organizer links it, so old+unlinked is not evidence
  // of safe abandonment. Reconciliation/release is an explicit admin action.
  const settleUser = await db.user.create({ data: { email: 'e@grants.test', name: 'E', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' } })
  const seedLiveOperation = async (suffix: string, status: string, withLink: boolean, createdAt?: Date) => {
    const op = await db.scholarshipGrantOperation.create({
      data: {
        definitionId: definition.id, userId: settleUser.id, admissionId: 'adm-e-' + suffix,
        programId: 'pg-g-program-3', status, expectedCodes: 1, expectedCents: 5000,
        ...(createdAt ? { createdAt } : {}),
      },
    })
    if (withLink) {
      const livePayment = await db.payment.create({
        data: {
          userId: settleUser.id, purpose: 'TUITION', status: 'UNPAID', description: 'رسوم دراسية — اختبار تسوية',
          amount: 199.99, amountCents: 19999, invoiceNo: 'PG-GRANTS-INV-E-' + suffix,
        },
      })
      const liveCode = await db.paymentWaiverCode.create({
        data: {
          paymentId: livePayment.id, codeHash: 'pg-grants-hash-e-' + suffix, codePreview: 'PG-E-' + suffix,
          waiverType: 'PARTIAL_TUITION', reason: 'اختبار تسوية', status: 'ISSUED',
          expiresAt: new Date(Date.now() + 3600_000),
        },
      })
      await db.scholarshipGrantLink.create({
        data: {
          definitionId: definition.id, operationId: op.id, waiverCodeId: liveCode.id,
          paymentId: livePayment.id, userId: settleUser.id, admissionId: 'adm-e-' + suffix,
          programId: 'pg-g-program-3', baseCents: 19999, grantCents: 5000,
        },
      })
    }
    return op
  }
  const liveIssued = await seedLiveOperation('issued', 'ISSUED', true)
  const liveIncomplete = await seedLiveOperation('incomplete', 'INCOMPLETE', true)
  const oldIssuingLinked = await seedLiveOperation('issuing-linked', 'ISSUING', true, new Date(Date.now() - 3600_000))
  const oldIssuingAbandoned = await seedLiveOperation('issuing-abandoned', 'ISSUING', false, new Date(Date.now() - 3600_000))
  await releaseStaleGrantOperations(db, {})
  const statusOf = async (id: string) => (await db.scholarshipGrantOperation.findUnique({ where: { id } }))?.status
  check('E: settlement never cancels an ISSUED operation with a live code',
    (await statusOf(liveIssued.id)) === 'ISSUED', `status=${await statusOf(liveIssued.id)}`)
  check('E: settlement never cancels an INCOMPLETE operation with a live code',
    (await statusOf(liveIncomplete.id)) === 'INCOMPLETE', `status=${await statusOf(liveIncomplete.id)}`)
  check('E: settlement never cancels an old ISSUING operation that has a link',
    (await statusOf(oldIssuingLinked.id)) === 'ISSUING', `status=${await statusOf(oldIssuingLinked.id)}`)
  check('E: settlement retains old unlinked ISSUING for safe manual reconciliation',
    (await statusOf(oldIssuingAbandoned.id)) === 'ISSUING', `status=${await statusOf(oldIssuingAbandoned.id)}`)

  // F: pausing wins the definition lock. Call the actual waitlist library
  // while that row is locked, then commit the pause. It must reread active
  // after the lock, reject with the business error and write no queue row.
  const raceProgram = await db.program.create({ data: {
    slug: 'pg-grants-join-race', titleAr: 'اختبار الانتظار', description: 'isolated test', category: 'DIPLOMA',
  } })
  const raceStudent = await db.user.create({ data: {
    email: 'join-race@grants.test', name: 'Join race', password: 'test-only-not-a-login', role: 'STUDENT', status: 'ACTIVE',
  } })
  const raceAdmission = await db.admissionApplication.create({ data: {
    reference: 'PG-GRANTS-JOIN-RACE', fullName: raceStudent.name, email: raceStudent.email, phone: '0000000000',
    country: 'test', education: 'HIGH_SCHOOL', program: raceProgram.titleAr, programId: raceProgram.id, userId: raceStudent.id,
  } })
  const raceCampaign = await db.scholarshipDefinition.create({ data: {
    title: 'اختبار إيقاف المنحة', scope: 'PROGRAM', coverage: 'TUITION', valueMode: 'FULL',
    reason: 'isolated race test', active: true, programs: { create: { programId: raceProgram.id, seats: 1 } },
  } })
  await db.scholarshipGrantOperation.create({ data: {
    definitionId: raceCampaign.id, userId: settleUser.id, programId: raceProgram.id,
    status: 'APPROVED', expectedCodes: 1, expectedCents: 1000,
  } })
  const joinArgs = { userId: raceStudent.id, admissionId: raceAdmission.id, definitionId: raceCampaign.id }
  let signalLocked!: () => void
  const lockAcquired = new Promise<void>(resolve => { signalLocked = resolve })
  let releasePause!: () => void
  const pauseGate = new Promise<void>(resolve => { releasePause = resolve })
  const stop = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${raceCampaign.id} FOR UPDATE`
    signalLocked()
    await pauseGate
    await tx.scholarshipDefinition.update({ where: { id: raceCampaign.id }, data: { active: false } })
  }, { timeout: 15000 })
  await Promise.race([lockAcquired, stop])
  let joinSettled = false
  const joining = Promise.allSettled([joinScholarshipWaitlist(db, joinArgs)]).then(result => { joinSettled = true; return result[0] })
  try {
    // Observe actual PostgreSQL contention, not just an arbitrary sleep.
    const until = Date.now() + 3000
    let blocked = false
    while (Date.now() < until && !joinSettled) {
      const waits = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%ScholarshipDefinition%'`
      if (Number(waits[0].count) > 0) { blocked = true; break }
      await sleep(25)
    }
    check('F: join contends for the same definition lock as pause', blocked && !joinSettled, 'observed lock wait=' + blocked)
  } finally { releasePause() }
  await stop
  const joinOutcome = await joining
  check('F: join loses to committed pause with WAITLIST_CAMPAIGN_CLOSED',
    joinOutcome.status === 'rejected' && joinOutcome.reason?.code === 'WAITLIST_CAMPAIGN_CLOSED', 'outcome=' + joinOutcome.status)
  check('F: losing join leaves no waitlist row and reserves no additional seat',
    await db.scholarshipWaitlistEntry.count({ where: { definitionId: raceCampaign.id } }) === 0
      && await db.scholarshipGrantOperation.count({ where: { definitionId: raceCampaign.id } }) === 1,
    'waitlist=' + await db.scholarshipWaitlistEntry.count({ where: { definitionId: raceCampaign.id } }))

  // G: when joining commits first, a subsequent pause preserves the entry.
  await db.scholarshipDefinition.update({ where: { id: raceCampaign.id }, data: { active: true } })
  let signalJoined!: () => void
  let releaseJoin!: () => void
  const joinedGate = new Promise<void>(resolve => { signalJoined = resolve })
  const finishJoin = new Promise<void>(resolve => { releaseJoin = resolve })
  const winningJoin = db.$transaction(async tx => {
    const entry = await joinScholarshipWaitlist(tx, joinArgs)
    signalJoined()
    await finishJoin
    return entry
  }, { timeout: 15000 })
  await Promise.race([joinedGate, winningJoin])
  let stopSettled = false
  const laterStop = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${raceCampaign.id} FOR UPDATE`
    await tx.scholarshipDefinition.update({ where: { id: raceCampaign.id }, data: { active: false } })
  }, { timeout: 15000 }).then(() => { stopSettled = true })
  try {
    const until = Date.now() + 3000
    let blocked = false
    while (Date.now() < until && !stopSettled) {
      const waits = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%ScholarshipDefinition%'`
      if (Number(waits[0].count) > 0) { blocked = true; break }
      await sleep(25)
    }
    check('G: stop waits for in-flight joining transaction', blocked && !stopSettled, 'observed lock wait=' + blocked)
  } finally { releaseJoin() }
  const winner = await winningJoin
  await laterStop
  const savedWinner = await db.scholarshipWaitlistEntry.findUnique({ where: { id: winner.id } })
  check('G: committed join is retained when campaign stops afterwards',
    savedWinner?.status === 'WAITING' && (await db.scholarshipDefinition.findUnique({ where: { id: raceCampaign.id } }))?.active === false,
    'entry=' + savedWinner?.status)
  check('G: joining never reserves additional seats',
    await db.scholarshipGrantOperation.count({ where: { definitionId: raceCampaign.id } }) === 1, 'one original occupying operation')

  // H: use the real PostgreSQL transaction and force an actual unique-key
  // violation on the platform notification insert, after the waitlist and
  // outbox claims have been written. No schema changes or real mail sends.
  const faultCampaign = await db.scholarshipDefinition.create({ data: {
    title: 'Waitlist transaction rollback fixture', scope: 'PROGRAM', coverage: 'TUITION',
    valueMode: 'PERCENT', value: 2500, reason: 'isolated transaction test', active: true,
    programs: { create: [{ programId: 'pg-g-program', seats: 1 }] },
  } })
  const faultUsers = [
    { id: 'pg-g-user-h1', email: 'h1@grants.test', name: 'H1', password: 'test-only-not-a-login', role: 'STUDENT', status: 'DISABLED' },
    { id: 'pg-g-user-h2', email: 'h2@grants.test', name: 'H2', password: 'test-only-not-a-login', role: 'STUDENT', status: 'ACTIVE' },
    { id: 'pg-g-user-h3', email: 'h3@grants.test', name: 'H3', password: 'test-only-not-a-login', role: 'STUDENT', status: 'ACTIVE' },
  ]
  await db.user.createMany({ data: faultUsers })
  const faultEntries: Array<{ id: string; userId: string }> = []
  for (const [index, user] of faultUsers.entries()) {
    faultEntries.push(await db.scholarshipWaitlistEntry.create({ data: {
      definitionId: faultCampaign.id, programId: 'pg-g-program', userId: user.id,
      status: 'WAITING', createdAt: new Date(Date.now() - (3 - index) * 1000),
    } }))
  }
  const [disabledEntry, activeEntry, followingEntry] = faultEntries
  const recipientIds = faultUsers.map(user => user.id)
  const noticeWhere = { type: 'SCHOLARSHIP_WAITLIST_OPENING', userId: { in: recipientIds } }
  const outboxWhere = { kind: 'SCHOLARSHIP_WAITLIST_OPENING', recipientUserId: { in: recipientIds } }
  const duplicate = await db.notification.create({ data: {
    userId: activeEntry.userId, type: 'GRANTS_TEST_FIXTURE', title: 'Duplicate primary key fixture', body: 'Synthetic test only',
  } })
  let reachedInsert = false
  let pgConflict = false
  let claimsPersistedInsideTransaction = false
  const failingClient = {
    $transaction: (run: (tx: any) => Promise<number>) => db.$transaction(async tx => {
      // Forward every model used by the production pass to the same real
      // transaction; only inject a duplicate primary key at the final insert.
      return run({
        $queryRaw: tx.$queryRaw.bind(tx),
        scholarshipDefinition: tx.scholarshipDefinition,
        scholarshipGrantOperation: tx.scholarshipGrantOperation,
        scholarshipGrantLink: tx.scholarshipGrantLink,
        paymentWaiverCode: tx.paymentWaiverCode,
        scholarshipWaitlistEntry: tx.scholarshipWaitlistEntry,
        user: tx.user,
        notificationOutbox: tx.notificationOutbox,
        notification: { create: async ({ data }: any) => {
          reachedInsert = data.userId === activeEntry.userId
          const entry = await tx.scholarshipWaitlistEntry.findUnique({ where: { id: activeEntry.id } })
          const queued = await tx.notificationOutbox.findFirst({ where: outboxWhere })
          claimsPersistedInsideTransaction = entry?.status === 'NOTIFIED'
            && !!entry.releaseKey && queued?.status === 'SENT' && queued.recipientUserId === activeEntry.userId
          try {
            return await tx.notification.create({ data: { ...data, id: duplicate.id } })
          } catch (error) {
            pgConflict = typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002'
            throw error
          }
        } },
      })
    }),
  }
  const failedPass = await notifyWaitlistForFreeSeats(failingClient, faultCampaign.id, 'pg-g-program')
  check('H: actual PostgreSQL insert conflict occurs after both transactional claims',
    reachedInsert && pgConflict && claimsPersistedInsideTransaction && failedPass === 0,
    'insert=' + reachedInsert + ' conflict=' + pgConflict + ' claims=' + claimsPersistedInsideTransaction)
  const rolledBack = await db.scholarshipWaitlistEntry.findMany({ where: { definitionId: faultCampaign.id } })
  check('H: PostgreSQL rolls back every waitlist claim and queued/platform notice',
    rolledBack.length === 3 && rolledBack.every(entry => entry.status === 'WAITING' && entry.releaseKey === null)
      && await db.notificationOutbox.count({ where: outboxWhere }) === 0
      && await db.notification.count({ where: noticeWhere }) === 0,
    'waiting=' + rolledBack.filter(entry => entry.status === 'WAITING').length)
  const recovered = await notifyWaitlistForFreeSeats(db, faultCampaign.id, 'pg-g-program')
  const duplicatePass = await notifyWaitlistForFreeSeats(db, faultCampaign.id, 'pg-g-program')
  const restoredRows = await db.scholarshipWaitlistEntry.findMany({ where: { definitionId: faultCampaign.id } })
  const restoredOutbox = await db.notificationOutbox.findMany({ where: outboxWhere })
  const restoredNotices = await db.notification.findMany({ where: noticeWhere })
  check('H: retry invites only the first active student, once',
    recovered === 1 && duplicatePass === 0
      && restoredRows.find(entry => entry.id === disabledEntry.id)?.status === 'WAITING'
      && restoredRows.find(entry => entry.id === activeEntry.id)?.status === 'NOTIFIED'
      && restoredRows.find(entry => entry.id === followingEntry.id)?.status === 'WAITING'
      && restoredOutbox.length === 1 && restoredOutbox[0].status === 'SENT'
      && restoredOutbox[0].recipientUserId === activeEntry.userId && restoredOutbox[0].sentAt !== null
      && restoredNotices.length === 1 && restoredNotices[0].userId === activeEntry.userId,
    'retry=' + recovered + ' repeat=' + duplicatePass + ' outbox=' + restoredOutbox.length + ' notices=' + restoredNotices.length)

  // I: an old invitation to a now-disabled account must not consume the
  // opening budget. Preserve the old history and notify the next active one.
  await db.user.update({ where: { id: activeEntry.userId }, data: { status: 'DISABLED' } })
  const nextPass = await notifyWaitlistForFreeSeats(db, faultCampaign.id, 'pg-g-program')
  const finalPass = await notifyWaitlistForFreeSeats(db, faultCampaign.id, 'pg-g-program')
  const finalOutbox = await db.notificationOutbox.findMany({ where: outboxWhere })
  const finalNotices = await db.notification.findMany({ where: noticeWhere })
  const nextEntry = await db.scholarshipWaitlistEntry.findUnique({ where: { id: followingEntry.id } })
  check('I: previously invited inactive account does not block the next active account',
    nextPass === 1 && finalPass === 0 && nextEntry?.status === 'NOTIFIED'
      && finalOutbox.length === 2 && finalOutbox.every(row => row.status === 'SENT')
      && finalOutbox.some(row => row.recipientUserId === followingEntry.userId)
      && finalNotices.length === 2 && finalNotices.some(row => row.userId === followingEntry.userId),
    'next=' + nextPass + ' repeat=' + finalPass + ' outbox=' + finalOutbox.length + ' notices=' + finalNotices.length)

  if (failures.length) {
    console.error(`\nGRANTS_PG: ${failures.length} assertion(s) failed`)
    process.exitCode = 1
  } else {
    console.log('\nGRANTS_PG: all assertions passed')
  }
}

main()
  .catch((error) => {
    if (error instanceof StageError) {
      console.error(error.message)
      process.exitCode = error.exitCode
    } else {
      console.error('GRANTS_PG unexpected failure:', error)
      process.exitCode = 1
    }
  })
  .finally(async () => {
    try { await dbRef?.$disconnect() } catch (e) { void e }
    if (startedContainer) await runCommand('docker', ['rm', '-f', DOCKER_CONTAINER])
  })
