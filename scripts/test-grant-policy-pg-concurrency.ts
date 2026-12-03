/**
 * اختبار تنافس حقيقي على PostgreSQL لقفل تعديل/حذف المنحة وإبطال المعاينة القديمة.
 *
 * ماذا يثبت على قاعدة حقيقية، للطالب وللاعتماد معًا:
 *  F) تعديل يتسابق مع إصدار (طالب): الإصدار يمسك قفل التعريف أولًا
 *     (150ms ثم يمسكه 500ms) — التعديل ينتظر القفل، ثم يعيد فحص
 *     الحيوية داخل المعاملة ويرى العملية المُصدَرة فيرفض (409).
 *  G) حذف يتسابق مع إصدار (طالب): الحذف ينتظر القفل ثم يرفض برمز
 *     GRANT_POLICY_HAS_LIVE_OPERATIONS النظيف، وتبقى المنحة.
 *  H) معاينة قديمة بعد تغيير الشروط (طالب): تغيير القيمة يرفع
 *     updatedAt (إصدار الشروط)، فيتغير توقيع المعاينة — فالمعاينة
 *     القديمة مرفوضة عند الإصدار.
 *  I) تعديل يتسابق مع إصدار (اعتماد، شركة): نفس قفل التعريف يرفض
 *     التعديل بعد إصدار عملية اعتماد.
 *  J) حذف يتسابق مع إصدار (اعتماد، شركة): نفس الرفض النظيف.
 *  K) معاينة قديمة بعد تغيير الشروط (اعتماد): التوقيع يتغير.
 *  CONTROL) النمط القديم (فحص ثم تعديل بلا قفل): تعديل يفحص الحيوية
 *     خارج المعاملة ثم يعدّل — فينجح ويغيّر القيمة بعد أن صدر الكود.
 *     هذا السيناريو يوثّق الثغرة التي أغلقها الإصلاح؛ هو الوحيد الذي
 *     يُتوقع أن «ينجح» التعديل فيه.
 *
 * حدود الإثبات بصراحة: دوال المسار نفسها ليست قابلة للاستيراد من
 * سكربت، فالمعاملات هنا تعيد تنفيذ نمطها حرفيًا (نفس القفل، نفس
 * الترتيب، نفس إعادة الفحص داخل المعاملة) — ومنطق المسار نفسه مثبت
 * في مجموعة الاختبارات الوهمية (tests/payments/payment-settlement.test.ts
 * التي تؤكد أن المسار يأخذ القفل ويرفض عند إصدار يتزامن معه). ما
 * يثبته هذا السكربت هو أن النمط يُسلسل فعلًا على PostgreSQL حقيقية.
 *
 * Environment: مثل سكربت test-grants-pg-concurrency.ts (حاوية docker
 * postgres:16 على المنفذ 55434 أو GRANTS_PG_TEST_DATABASE_URL).
 * Exit codes: 0 = كل التأكيدات نجحت · 1 = تأكيد فشل · 2 = البيئة لم تُجهز.
 */
import { spawn } from 'node:child_process'

const ENV_URL = process.env.GRANTS_PG_TEST_DATABASE_URL || ''
const DOCKER_CONTAINER = `aact-grant-policy-pg-${process.pid}`
const DOCKER_URL = 'postgresql://grants_test:grants_test_only@localhost:55434/academy_grants_test'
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
  console.log(`[STAGE 0] Starting disposable docker postgres:16 as ${DOCKER_CONTAINER} on port 55434`)
  await runCommand('docker', ['rm', '-f', DOCKER_CONTAINER])
  const run = await runCommand('docker', [
    'run', '-d', '--name', DOCKER_CONTAINER,
    '-e', 'POSTGRES_USER=grants_test',
    '-e', 'POSTGRES_PASSWORD=grants_test_only',
    '-e', 'POSTGRES_DB=academy_grants_test',
    '-p', '55434:5432',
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
  return DOCKER_URL
}


// --- Mirrors of the route's transactions (same lock, same order) ---
// src/app/api/admin/payments/waivers/route.ts: updateOrganizedPolicy,
// deleteGrantPolicy, reserveGrantOperation, reserveAccreditationGrantOperation.

const LIVE_STATUSES = ['ISSUING', 'ISSUED', 'INCOMPLETE', 'APPROVED']

function grantError(message: string, code = 'GRANT_NOT_ELIGIBLE', status = 409) {
  return Object.assign(new Error(message), { code, status })
}

// Issuance (student), mirroring reserveGrantOperation: lock the user row,
// lock the definition row, hold the lock, then insert the operation.
async function issuePattern(db: any, args: { userId: string; definitionId: string; programId: string; holdMs?: number }) {
  return db.$transaction(async (tx: any) => {
    const userRows = await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${args.userId} FOR UPDATE`
    if (userRows.length !== 1) throw new Error('USER_LOCK_MISS')
    const policyRows = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (policyRows.length !== 1) throw new Error('DEFINITION_LOCK_MISS')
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

// Issuance (accreditation), mirroring reserveAccreditationGrantOperation:
// lock the agent row, the user row, then the definition row, hold, insert.
async function accreditationIssuePattern(db: any, args: { agentId: string; userId: string; definitionId: string; accreditationType: string; holdMs?: number }) {
  return db.$transaction(async (tx: any) => {
    const agentRows = await tx.$queryRaw`SELECT id FROM "AgentApplication" WHERE id = ${args.agentId} FOR UPDATE`
    if (agentRows.length !== 1) throw new Error('AGENT_LOCK_MISS')
    const userRows = await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${args.userId} FOR UPDATE`
    if (userRows.length !== 1) throw new Error('USER_LOCK_MISS')
    const policyRows = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (policyRows.length !== 1) throw new Error('DEFINITION_LOCK_MISS')
    if (args.holdMs) await sleep(args.holdMs)
    return tx.scholarshipGrantOperation.create({
      data: {
        definitionId: args.definitionId, userId: args.userId,
        admissionId: null, programId: null,
        agentId: args.agentId, accreditationType: args.accreditationType,
        status: 'ISSUED', expectedCodes: 1, expectedCents: 5000,
      },
    })
  })
}

// Update, mirroring updateOrganizedPolicy: THE definition-row lock first,
// then the liveness re-check inside the transaction, then the mutation.
// A financial change on a live policy is refused (409).
async function updatePattern(db: any, args: { definitionId: string; value: number }) {
  return db.$transaction(async (tx: any) => {
    const locked = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (locked.length !== 1) throw grantError('تعريف المنحة غير موجود')
    const stored = await tx.scholarshipDefinition.findUnique({ where: { id: args.definitionId } })
    if (!stored) throw grantError('تعريف المنحة غير موجود')
    const [linkCount, liveOpCount] = await Promise.all([
      tx.scholarshipGrantLink.count({ where: { definitionId: args.definitionId } }),
      tx.scholarshipGrantOperation.count({ where: { definitionId: args.definitionId, status: { in: LIVE_STATUSES } } }),
    ])
    const isLive = linkCount > 0 || liveOpCount > 0
    if (isLive && args.value !== stored.value) {
      throw grantError('لا يمكن تعديل الحقول المالية لهذه المنحة بعد إصدار أكواد منها (القيمة)')
    }
    return tx.scholarshipDefinition.update({ where: { id: args.definitionId }, data: { value: args.value } })
  })
}

// Delete, mirroring deleteGrantPolicy: the same definition-row lock, the
// liveness re-check inside the transaction, then the delete.
async function deletePattern(db: any, args: { definitionId: string }) {
  return db.$transaction(async (tx: any) => {
    const locked = await tx.$queryRaw`SELECT id FROM "ScholarshipDefinition" WHERE id = ${args.definitionId} FOR UPDATE`
    if (locked.length !== 1) throw grantError('تعريف المنحة غير موجود', 'GRANT_NOT_ELIGIBLE', 404)
    const [linkCount, liveOpCount] = await Promise.all([
      tx.scholarshipGrantLink.count({ where: { definitionId: args.definitionId } }),
      tx.scholarshipGrantOperation.count({ where: { definitionId: args.definitionId, status: { in: LIVE_STATUSES } } }),
    ])
    if (linkCount > 0 || liveOpCount > 0) {
      throw grantError('لا يمكن حذف هذه المنحة: صدرت منها أكواد', 'GRANT_POLICY_HAS_LIVE_OPERATIONS')
    }
    await tx.scholarshipGrantOperation.deleteMany({ where: { definitionId: args.definitionId, status: { in: ['TARGETED', 'CANCELLED'] } } })
    return tx.scholarshipDefinition.delete({ where: { id: args.definitionId } })
  })
}

// CONTROL — the OLD check-then-update pattern (no lock): liveness is read
// outside the transaction, then the update runs inside a transaction that
// takes no definition lock. This is the vulnerable shape the fix replaced.
async function oldUpdatePattern(db: any, args: { definitionId: string; value: number }) {
  const [linkCount, liveOpCount] = await Promise.all([
    db.scholarshipGrantLink.count({ where: { definitionId: args.definitionId } }),
    db.scholarshipGrantOperation.count({ where: { definitionId: args.definitionId, status: { in: LIVE_STATUSES } } }),
  ])
  const isLive = linkCount > 0 || liveOpCount > 0
  if (isLive && args.value !== (await db.scholarshipDefinition.findUnique({ where: { id: args.definitionId } }))?.value) {
    throw grantError('لا يمكن تعديل الحقول المالية لهذه المنحة بعد إصدار أكواد منها (القيمة)')
  }
  return db.$transaction(async (tx: any) => {
    return tx.scholarshipDefinition.update({ where: { id: args.definitionId }, data: { value: args.value } })
  })
}

// Quote signature, mirroring grantQuote / grantAccreditationQuote: the
// policy id, the payment id, the financial terms (coverage, valueMode,
// value), the terms version (updatedAt), and the computed amounts.
async function quoteSignature(db: any, args: { definitionId: string; paymentId: string }) {
  const policy = await db.scholarshipDefinition.findUnique({ where: { id: args.definitionId } })
  const payment = await db.payment.findUnique({ where: { id: args.paymentId } })
  if (!policy || !payment) throw new Error('QUOTE_SEED_MISS')
  const baseCents = payment.amountCents as number
  const percent = policy.value / 100 // stored basis points -> percent
  const grantCents = Math.floor((baseCents * percent) / 100)
  return [policy.id, payment.id, policy.coverage, policy.valueMode,
    policy.value, policy.updatedAt.toISOString(), baseCents, grantCents, baseCents, payment.id].join(':')
}

async function main() {
  const databaseUrl = await resolveDatabaseUrl()
  console.log('[STAGE 1] prisma db push --skip-generate against the throwaway database')
  const env = { ...process.env, DATABASE_URL: databaseUrl, DIRECT_URL: databaseUrl }
  const push = await runCommand('bunx', ['prisma', 'db', 'push', '--skip-generate'], env)
  if (push.code !== 0) {
    throw new StageError(`[ENV] GRANT_POLICY_PG stage 1: prisma db push failed (exit ${push.code}).\n${outputTail(push.stdout + '\n' + push.stderr, 40)}`)
  }
  process.env.DATABASE_URL = databaseUrl
  const { db } = await import('@/lib/db')
  dbRef = db

  // Seeds: one student, one agent (COMPANY), one student policy and one
  // accreditation policy per scenario family (fresh policy per race so
  // scenarios never interfere).
  await db.user.createMany({
    data: [
      { id: 'pg-p-user-s', email: 's@grant-policy.test', name: 'S', password: '<redacted>', role: 'STUDENT', status: 'ACTIVE' },
      { id: 'pg-p-user-a', email: 'a@grant-policy.test', name: 'A', password: '<redacted>', role: 'AGENT', status: 'ACTIVE' },
    ],
  })
  const agent = await db.agentApplication.create({
    data: {
      id: 'pg-p-agent-company', userId: 'pg-p-user-a', kind: 'ACCREDITATION',
      accreditationType: 'COMPANY', orgName: 'شركة اختبار التنافس', repName: 'Agent Rep',
      email: 'a@grant-policy.test', phone: '', country: 'PS', status: 'PENDING',
    },
  })
  const studentPayment = await db.payment.create({
    data: {
      id: 'pg-p-pay-student', userId: 'pg-p-user-s', purpose: 'TUITION', status: 'UNPAID',
      description: 'رسوم دراسية — اختبار تنافس', amount: 199.99, amountCents: 19999, invoiceNo: 'PG-POLICY-INV-S',
    },
  })
  const accPayment = await db.payment.create({
    data: {
      id: 'pg-p-pay-acc', userId: 'pg-p-user-a', agentId: agent.id, purpose: 'ACCREDITATION',
      status: 'UNPAID', description: 'رسوم فئة اعتماد — اختبار تنافس', amount: 200, amountCents: 20000,
      invoiceNo: 'PG-POLICY-INV-ACC',
    },
  })
  const makeStudentPolicy = (suffix: string) => db.scholarshipDefinition.create({
    data: {
      title: 'منحة سباق ' + suffix, scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'اختبار تنافس', active: true,
      programs: { create: [{ programId: 'pg-p-program', seats: 1 }] },
    },
  })
  const makeAccPolicy = (suffix: string) => db.scholarshipDefinition.create({
    data: {
      title: 'منحة اعتماد سباق ' + suffix, scope: 'PROGRAM', coverage: 'TUITION',
      valueMode: 'PERCENT', value: 2500, reason: 'اختبار تنافس', active: true,
      accreditationTypes: ['COMPANY'],
    },
  })
  // The issue starts first and holds the definition lock; the challenger
  // starts 150ms later, while the issue is still inside its transaction.
  // That is the race: the challenger must serialize after the issue and
  // see the committed operation.
  const raceAgainstIssue = async (issue: Promise<any>, challenger: () => Promise<any>) => {
    const issuePromise = issue
    await sleep(150)
    const challengerPromise = challenger()
    return Promise.allSettled([issuePromise, challengerPromise])
  }

  // CONTROL: the old check-then-update pattern. The update checks liveness
  // outside the transaction (sees nothing — the issue has not committed),
  // then its transaction updates the value after waiting on the row lock.
  // It SUCCEEDS while the code exists: the vulnerability, documented.
  const controlPolicy = await makeStudentPolicy('control')
  const controlRace = await raceAgainstIssue(
    issuePattern(db, { userId: 'pg-p-user-s', definitionId: controlPolicy.id, programId: 'pg-p-program', holdMs: 500 }),
    () => oldUpdatePattern(db, { definitionId: controlPolicy.id, value: 5000 }),
  )
  const controlPolicyAfter = await db.scholarshipDefinition.findUnique({ where: { id: controlPolicy.id } })
  const controlOps = await db.scholarshipGrantOperation.count({ where: { definitionId: controlPolicy.id, status: 'ISSUED' } })
  check('CONTROL: the old check-then-update pattern changes the value after the code was issued (the vulnerability)',
    controlRace[1].status === 'fulfilled' && controlPolicyAfter?.value === 5000 && controlOps === 1,
    `update=${controlRace[1].status} value=${controlPolicyAfter?.value} operations=${controlOps}`)

  // F: student update vs issue — the update must be refused (409).
  const policyF = await makeStudentPolicy('F')
  const raceF = await raceAgainstIssue(
    issuePattern(db, { userId: 'pg-p-user-s', definitionId: policyF.id, programId: 'pg-p-program', holdMs: 500 }),
    () => updatePattern(db, { definitionId: policyF.id, value: 5000 }),
  )
  const policyFAfter = await db.scholarshipDefinition.findUnique({ where: { id: policyF.id } })
  check('F: student update racing an issuance is refused with GRANT_NOT_ELIGIBLE',
    raceF[1].status === 'rejected' && (raceF[1] as PromiseRejectedResult).reason?.code === 'GRANT_NOT_ELIGIBLE',
    `update=${raceF[1].status} code=${(raceF[1] as PromiseRejectedResult).reason?.code}`)
  check('F: the financial value is unchanged after the refused update',
    policyFAfter?.value === 2500, `value=${policyFAfter?.value}`)
  check('F: the issued operation still exists',
    (await db.scholarshipGrantOperation.count({ where: { definitionId: policyF.id, status: 'ISSUED' } })) === 1, 'operations=1')

  // G: student delete vs issue — the delete must be refused cleanly.
  const policyG = await makeStudentPolicy('G')
  const raceG = await raceAgainstIssue(
    issuePattern(db, { userId: 'pg-p-user-s', definitionId: policyG.id, programId: 'pg-p-program', holdMs: 500 }),
    () => deletePattern(db, { definitionId: policyG.id }),
  )
  check('G: student delete racing an issuance is refused with GRANT_POLICY_HAS_LIVE_OPERATIONS',
    raceG[1].status === 'rejected' && (raceG[1] as PromiseRejectedResult).reason?.code === 'GRANT_POLICY_HAS_LIVE_OPERATIONS',
    `delete=${raceG[1].status} code=${(raceG[1] as PromiseRejectedResult).reason?.code}`)
  check('G: the policy still exists after the refused delete',
    (await db.scholarshipDefinition.findUnique({ where: { id: policyG.id } })) !== null, 'policy exists')

  // H: student stale quote — the signature changes after a terms change.
  const policyH = await makeStudentPolicy('H')
  const sigH1 = await quoteSignature(db, { definitionId: policyH.id, paymentId: studentPayment.id })
  const updatedH = await updatePattern(db, { definitionId: policyH.id, value: 5000 })
  const sigH2 = await quoteSignature(db, { definitionId: policyH.id, paymentId: studentPayment.id })
  check('H: student quote signature changes after a financial terms change',
    sigH1 !== sigH2, `before=${sigH1.slice(0, 40)}... after=${sigH2.slice(0, 40)}...`)
  check('H: the terms version (updatedAt) advanced with the change',
    updatedH.updatedAt.getTime() > policyH.updatedAt.getTime(),
    `before=${policyH.updatedAt.toISOString()} after=${updatedH.updatedAt.toISOString()}`)

  // I: accreditation (COMPANY) update vs issue — the update must be refused.
  const policyI = await makeAccPolicy('I')
  const raceI = await raceAgainstIssue(
    accreditationIssuePattern(db, { agentId: agent.id, userId: 'pg-p-user-a', definitionId: policyI.id, accreditationType: 'COMPANY', holdMs: 500 }),
    () => updatePattern(db, { definitionId: policyI.id, value: 5000 }),
  )
  const policyIAfter = await db.scholarshipDefinition.findUnique({ where: { id: policyI.id } })
  check('I: accreditation update racing an issuance is refused with GRANT_NOT_ELIGIBLE',
    raceI[1].status === 'rejected' && (raceI[1] as PromiseRejectedResult).reason?.code === 'GRANT_NOT_ELIGIBLE',
    `update=${raceI[1].status} code=${(raceI[1] as PromiseRejectedResult).reason?.code}`)
  check('I: the accreditation financial value is unchanged after the refused update',
    policyIAfter?.value === 2500, `value=${policyIAfter?.value}`)

  // J: accreditation (COMPANY) delete vs issue — the delete must be refused.
  const policyJ = await makeAccPolicy('J')
  const raceJ = await raceAgainstIssue(
    accreditationIssuePattern(db, { agentId: agent.id, userId: 'pg-p-user-a', definitionId: policyJ.id, accreditationType: 'COMPANY', holdMs: 500 }),
    () => deletePattern(db, { definitionId: policyJ.id }),
  )
  check('J: accreditation delete racing an issuance is refused with GRANT_POLICY_HAS_LIVE_OPERATIONS',
    raceJ[1].status === 'rejected' && (raceJ[1] as PromiseRejectedResult).reason?.code === 'GRANT_POLICY_HAS_LIVE_OPERATIONS',
    `delete=${raceJ[1].status} code=${(raceJ[1] as PromiseRejectedResult).reason?.code}`)
  check('J: the accreditation policy still exists after the refused delete',
    (await db.scholarshipDefinition.findUnique({ where: { id: policyJ.id } })) !== null, 'policy exists')

  // K: accreditation stale quote — the signature changes after a terms change.
  const policyK = await makeAccPolicy('K')
  const sigK1 = await quoteSignature(db, { definitionId: policyK.id, paymentId: accPayment.id })
  const updatedK = await updatePattern(db, { definitionId: policyK.id, value: 5000 })
  const sigK2 = await quoteSignature(db, { definitionId: policyK.id, paymentId: accPayment.id })
  check('K: accreditation quote signature changes after a financial terms change',
    sigK1 !== sigK2, `before=${sigK1.slice(0, 40)}... after=${sigK2.slice(0, 40)}...`)
  check('K: the accreditation terms version (updatedAt) advanced with the change',
    updatedK.updatedAt.getTime() > policyK.updatedAt.getTime(),
    `before=${policyK.updatedAt.toISOString()} after=${updatedK.updatedAt.toISOString()}`)

  if (failures.length) {
    console.error(`\nGRANT_POLICY_PG: ${failures.length} assertion(s) failed`)
    process.exitCode = 1
  } else {
    console.log('\nGRANT_POLICY_PG: all assertions passed')
  }
}

main()
  .catch((error) => {
    if (error instanceof StageError) {
      console.error(error.message)
      process.exitCode = error.exitCode
    } else {
      console.error('GRANT_POLICY_PG unexpected failure:', error)
      process.exitCode = 1
    }
  })
  .finally(async () => {
    try { await dbRef?.$disconnect() } catch (e) { void e }
    if (startedContainer) await runCommand('docker', ['rm', '-f', DOCKER_CONTAINER])
  })
