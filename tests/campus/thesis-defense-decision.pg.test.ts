import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'
import { PrismaClient } from '@prisma/client'

// Acceptance proof for the headquarters defence-decision reader on actual
// PostgreSQL: the real readCampusThesisFacts call, with its nested
// defenseSelect (latest session unfiltered, outcomeDecisions filtered by
// the session relation matching the admission), executed against seeded
// rows. No database mock: the only module substitutions are the session
// actor and the db module pointing at this real client, exactly like
// dialogue-official-persistence.pg.test.ts, whose disposable-database
// guard this file reuses unchanged. Test-only: no product behaviour,
// policy, grade, or accreditation path is touched, and nothing here
// proves the live smart dialogue.
const opt = process.env.AACT_CAMPUS_DIALOGUE_PG_PROOF === '1'
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (opt) {
  if (!url) throw Error('Disposably provisioned flexible_ci is required')
  const target = new URL(url)
  if (
    target.protocol !== 'postgresql:' ||
    target.hostname !== '127.0.0.1' ||
    target.port !== '5432' ||
    target.pathname !== '/flexible_ci'
  ) {
    throw Error('This defence-decision test accepts only loopback /flexible_ci')
  }
}

const db = new PrismaClient({
  datasources: { db: { url: opt && url ? url : 'postgresql://unused@127.0.0.1:1/flexible_ci' } },
})
const tag = 'defense-decision-pg-' + crypto.randomUUID().slice(0, 12)
const programId = tag + '-program'
const defenseAt = new Date(Date.now() - 86_400_000)
const futureAt = new Date(Date.now() + 7 * 86_400_000)

type TestActor = { id: string; name: string; role: string; status: string; email: string; emailVerifiedAt: Date }
const studentA: TestActor = {
  id: tag + '-student-a',
  name: 'Defence Decision Student A',
  role: 'STUDENT',
  status: 'ACTIVE',
  email: tag + '-a@example.test',
  emailVerifiedAt: new Date(),
}
const studentB: TestActor = {
  id: tag + '-student-b',
  name: 'Defence Decision Student B',
  role: 'STUDENT',
  status: 'ACTIVE',
  email: tag + '-b@example.test',
  emailVerifiedAt: new Date(),
}
const actors = [studentA, studentB]
const session = new AsyncLocalStorage<TestActor>()

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  getCurrentUser: async () => session.getStore() ?? null,
  getSessionUserForStatus: async () => session.getStore() ?? null,
  requireUser: async () => {
    const actor = session.getStore()
    if (!actor) throw Error('UNAUTHORIZED')
    return actor
  },
}))

const { readCampusThesisFacts } = await import('../../src/lib/campus-thesis-facts')

type Seeded = {
  actor: TestActor
  admissionId: string
  enrollmentId: string
  thesisId: string
  sessionId: string
}
const seeded = new Map<string, Seeded>()
let verified = false

async function seedStudent(
  actor: TestActor,
  admissionStatus: string,
  submission: { status: string; passed: boolean | null },
  decisionKind: string,
): Promise<Seeded> {
  const admission = await db.admissionApplication.create({
    data: {
      id: actor.id + '-admission',
      reference: actor.id + '-reference',
      fullName: actor.name,
      email: actor.email,
      phone: '000',
      country: 'PS',
      education: 'MASTER',
      program: 'برنامج قرار المناقشة التجريبي',
      programId,
      userId: actor.id,
      status: admissionStatus,
    },
  })
  const enrollment = await db.enrollment.create({
    data: {
      userId: actor.id,
      programId,
      status: 'ACTIVE',
      studyMode: 'AI_SELF_STUDY',
      academicStartedAt: new Date(Date.now() - 30 * 86_400_000),
      admissionId: admission.id,
    },
  })
  await db.enrollmentRulesSnapshot.create({
    data: {
      enrollmentId: enrollment.id,
      userId: actor.id,
      programId,
      weightsJson: JSON.stringify({ thesis: 40, defense: 20, final_exam: 40 }),
      weightSource: 'category_default',
      requirementsJson: JSON.stringify({ semestersCount: 2, requiredComponents: ['thesis', 'defense'] }),
      basis: 'ENROLLMENT',
    },
  })
  const thesis = await db.thesisSubmission.create({
    data: {
      userId: actor.id,
      admissionId: admission.id,
      title: tag + '-thesis-title-' + actor.id,
      abstract: 'Synthetic defence-decision fixture',
      status: submission.status,
      passed: submission.passed,
      defenseDate: defenseAt,
    },
  })
  const defenseSession = await db.defenseSession.create({
    data: {
      thesisId: thesis.id,
      admissionId: admission.id,
      fileVersion: 1,
      planVersion: 0,
      attempt: 1,
      title: tag + '-session-' + actor.id,
      scheduledAt: defenseAt,
      mode: 'ACADEMY',
      state: 'COMPLETED',
      createdById: actor.id,
    },
  })
  await db.defenseOutcomeDecision.create({
    data: {
      sessionId: defenseSession.id,
      phase: 'DECISION',
      kind: decisionKind,
      requestId: tag + '-request-' + actor.id,
      payloadHash: tag + '-hash-' + actor.id,
      fileVersion: 1,
      planVersion: 0,
      committeeRevision: 0,
      lifecycleRevision: 0,
      defenseScore: 0,
      evaluationApprovalId: tag + '-approval-' + actor.id,
      reason: tag + '-private-reason-' + actor.id,
      studentInstructions: tag + '-private-instructions-' + actor.id,
      actorId: actor.id,
      actorName: 'Synthetic committee',
    },
  })
  const row: Seeded = {
    actor,
    admissionId: admission.id,
    enrollmentId: enrollment.id,
    thesisId: thesis.id,
    sessionId: defenseSession.id,
  }
  seeded.set(actor.id, row)
  return row
}

async function readDecision(actor: TestActor) {
  const row = seeded.get(actor.id)
  if (!row) throw Error('fixture missing for ' + actor.id)
  const scope = {
    kind: 'programme' as const,
    role: 'STUDENT',
    actorId: actor.id,
    programId,
    enrollmentIds: [row.enrollmentId],
    admissionIds: [row.admissionId],
  }
  const result = await session.run(actor, () => readCampusThesisFacts(programId, scope))
  expect(result.status).toBe('ok')
  if (result.status !== 'ok') throw Error('thesis facts unavailable on PostgreSQL')
  expect(result.research).toHaveLength(1)
  const fact = result.research[0]
  expect(fact.state).toBe('RECORDED')
  if (fact.state !== 'RECORDED') throw Error('expected a recorded thesis fact')
  return { result, fact }
}

beforeAll(async () => {
  if (!opt) return
  const [target] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  if (target?.name !== 'flexible_ci') throw Error('Wrong test database')
  verified = true

  await db.user.createMany({
    data: actors.map(u => ({ ...u, password: 'fixture-never-login' })),
  })
  await db.program.create({
    data: {
      id: programId,
      slug: programId,
      titleAr: 'برنامج قرار المناقشة التجريبي',
      category: 'MASTERS',
      description: 'Synthetic defence-decision PG proof',
      active: true,
      registrationStatus: 'OPEN',
      price: 800,
    },
  })
  // A: completed current attempt, final pass approved on both records.
  await seedStudent(studentA, 'RESULT_APPROVED', { status: 'RESULT_APPROVED', passed: true }, 'PASSED')
  // B: completed current attempt, conditional pass still pending.
  await seedStudent(studentB, 'THESIS', { status: 'FINAL_NEEDS_REVISION', passed: null }, 'CONDITIONAL_PASS')
})

afterAll(async () => {
  if (verified) {
    const thesisIds = [...seeded.values()].map(row => row.thesisId)
    const enrollmentIds = [...seeded.values()].map(row => row.enrollmentId)
    // Sessions and their decision rows cascade from the submission.
    await db.thesisSubmission.deleteMany({ where: { id: { in: thesisIds } } })
    await db.enrollmentRulesSnapshot.deleteMany({ where: { enrollmentId: { in: enrollmentIds } } })
    await db.enrollment.deleteMany({ where: { userId: { in: actors.map(u => u.id) } } })
    await db.admissionApplication.deleteMany({ where: { userId: { in: actors.map(u => u.id) } } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.user.deleteMany({ where: { id: { in: actors.map(u => u.id) } } })
  }
  await db.$disconnect()
})

const needed = opt ? test : test.skip

needed('completed current attempt decision is read from PostgreSQL for each student only', async () => {
  const a = await readDecision(studentA)
  expect(a.fact.stage).toBe('RESULT_APPROVED')
  expect(a.fact.decision).toEqual({ state: 'PASSED' })
  expect(a.fact.defense.state).toBe('COMPLETED')

  const b = await readDecision(studentB)
  expect(b.fact.stage).toBe('FINAL_NEEDS_REVISION')
  expect(b.fact.decision).toEqual({ state: 'CONDITIONAL_PASS' })
  expect(b.fact.defense.state).toBe('COMPLETED')

  // A/B isolation in the same programme: neither read carries the other
  // student's decision, title, reason, or instructions.
  const aJson = JSON.stringify(a.result)
  const bJson = JSON.stringify(b.result)
  expect(aJson).not.toContain('CONDITIONAL_PASS')
  expect(bJson).not.toContain('"PASSED"')
  for (const json of [aJson, bJson]) {
    expect(json).not.toContain('private-reason')
    expect(json).not.toContain('private-instructions')
    expect(json).not.toContain('thesis-title')
  }
})

needed('a status conflict announces no pass on PostgreSQL', async () => {
  const a = seeded.get(studentA.id)!
  try {
    // Admission disagrees with the approved submission: no pass claim.
    await db.admissionApplication.update({ where: { id: a.admissionId }, data: { status: 'THESIS' } })
    expect((await readDecision(studentA)).fact.decision).toEqual({ state: 'UNKNOWN' })
    await db.admissionApplication.update({ where: { id: a.admissionId }, data: { status: 'RESULT_APPROVED' } })

    // Final trace disagrees with passed: no pass claim either.
    await db.thesisSubmission.update({ where: { id: a.thesisId }, data: { passed: false } })
    expect((await readDecision(studentA)).fact.decision).toEqual({ state: 'UNKNOWN' })
  } finally {
    await db.admissionApplication.update({ where: { id: a.admissionId }, data: { status: 'RESULT_APPROVED' } })
    await db.thesisSubmission.update({ where: { id: a.thesisId }, data: { passed: true } })
  }
  expect((await readDecision(studentA)).fact.decision).toEqual({ state: 'PASSED' })
})

needed('a decision row beside a non-completed latest session claims nothing', async () => {
  const b = seeded.get(studentB.id)!
  try {
    await db.defenseSession.update({ where: { id: b.sessionId }, data: { state: 'SCHEDULED' } })
    expect((await readDecision(studentB)).fact.decision).toEqual({ state: 'UNKNOWN' })
  } finally {
    await db.defenseSession.update({ where: { id: b.sessionId }, data: { state: 'COMPLETED' } })
  }
  expect((await readDecision(studentB)).fact.decision).toEqual({ state: 'CONDITIONAL_PASS' })
})

needed('a newer attempt never revives the prior attempt decision', async () => {
  const b = seeded.get(studentB.id)!
  const newer = await db.defenseSession.create({
    data: {
      thesisId: b.thesisId,
      admissionId: b.admissionId,
      fileVersion: 2,
      planVersion: 0,
      attempt: 2,
      title: tag + '-session-b-attempt-2',
      scheduledAt: futureAt,
      mode: 'ACADEMY',
      state: 'SCHEDULED',
      createdById: studentB.id,
    },
  })
  try {
    await db.thesisSubmission.update({
      where: { id: b.thesisId },
      data: { status: 'SCHEDULED', passed: null, defenseDate: futureAt },
    })
    await db.admissionApplication.update({ where: { id: b.admissionId }, data: { status: 'SCHEDULED' } })
    const read = await readDecision(studentB)
    // NONE is explicit for the current attempt; the earlier conditional
    // pass is not carried onto the newer session.
    expect(read.fact.decision).toEqual({ state: 'NONE' })
    expect(read.fact.defense.state).toBe('SCHEDULED')
  } finally {
    await db.defenseSession.delete({ where: { id: newer.id } })
    await db.thesisSubmission.update({
      where: { id: b.thesisId },
      data: { status: 'FINAL_NEEDS_REVISION', passed: null, defenseDate: defenseAt },
    })
    await db.admissionApplication.update({ where: { id: b.admissionId }, data: { status: 'THESIS' } })
  }
  expect((await readDecision(studentB)).fact.decision).toEqual({ state: 'CONDITIONAL_PASS' })
})

needed('a foreign latest session decision is never read for this student', async () => {
  const a = seeded.get(studentA.id)!
  const b = seeded.get(studentB.id)!
  // Latest session on B's submission, bound to A's admission, carrying a
  // final NOT_PASSED row. The relation filter must keep its phase/kind
  // out of B's read entirely, and the unfiltered latest-session choice
  // must not fall back to B's own earlier attempt.
  const foreign = await db.defenseSession.create({
    data: {
      thesisId: b.thesisId,
      admissionId: a.admissionId,
      fileVersion: 2,
      planVersion: 0,
      attempt: 2,
      title: tag + '-session-foreign',
      scheduledAt: defenseAt,
      mode: 'ACADEMY',
      state: 'COMPLETED',
      createdById: studentB.id,
    },
  })
  try {
    await db.defenseOutcomeDecision.create({
      data: {
        sessionId: foreign.id,
        phase: 'DECISION',
        kind: 'NOT_PASSED',
        requestId: tag + '-request-foreign',
        payloadHash: tag + '-hash-foreign',
        fileVersion: 2,
        planVersion: 0,
        committeeRevision: 0,
        lifecycleRevision: 0,
        defenseScore: 0,
        evaluationApprovalId: tag + '-approval-foreign',
        reason: tag + '-private-reason-foreign',
        studentInstructions: tag + '-private-instructions-foreign',
        actorId: studentB.id,
        actorName: 'Synthetic committee',
      },
    })
    const read = await readDecision(studentB)
    expect(read.fact.decision).toEqual({ state: 'UNKNOWN' })
    expect(JSON.stringify(read.result)).not.toContain('NOT_PASSED')
    // A's own read is untouched by the foreign row on B's submission.
    expect((await readDecision(studentA)).fact.decision).toEqual({ state: 'PASSED' })
  } finally {
    await db.defenseSession.delete({ where: { id: foreign.id } })
  }
  expect((await readDecision(studentB)).fact.decision).toEqual({ state: 'CONDITIONAL_PASS' })
})
