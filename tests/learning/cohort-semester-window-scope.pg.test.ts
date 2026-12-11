import { afterAll, expect, test } from 'bun:test'
import { PrismaClient, type Prisma } from '@prisma/client'
import { ensureSemesterStates, renewableSemesters, submissionWindowCheck } from '@/lib/semester-lifecycle'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const day = (d: number) => new Date(Date.UTC(2026, 11, d))
const before = (d: number) => new Date(day(d).valueOf() - 1)
const started = day(1)
afterAll(() => db.$disconnect())

async function rehearsal(assertions: (tx: Prisma.TransactionClient) => Promise<void>) {
  const rollback = new Error('ROLL_BACK_FIXTURE')
  try {
    await db.$transaction(async tx => {
      await assertions(tx)
      throw rollback
    })
    throw Error('Fixture transaction unexpectedly committed')
  } catch (error) {
    if (error !== rollback) throw error
  }
}

async function seed(tx: Prisma.TransactionClient, semestersCount: number, maxStudyDays: number) {
  const key = crypto.randomUUID()
  const user = async (suffix: string, role = 'STUDENT') => tx.user.create({ data: {
    email: key + '-' + suffix + '@example.test', password: 'unused', name: suffix, role,
  } })
  const owner = await user('Owner', 'ADMIN'), supervisor = await user('Supervisor', 'SUPERVISOR')
  const program = await tx.program.create({ data: {
    slug: key, titleAr: 'Fixture', description: 'Fixture', category: 'DIPLOMA', maxStudyDays, semestersCount,
  } })
  const programId = program.id
  await tx.programLearningPlan.create({ data: {
    programId, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: started,
    teachingMode: 'HYBRID', contentPolicy: 'PROGRESSIVE', progressiveMaterialsEnabled: true,
  } })
  const unit = (name: string, order: number, versionId: string | null = null, semester = 1) => tx.unit.create({
    data: { programId, title: name, order, semester, status: 'APPROVED', content: '[]', cohortCurriculumVersionId: versionId },
  })
  const version = async (title: string, activate: boolean) => {
    const cohort = await tx.learningCohort.create({ data: {
      programId, title, planRevision: 1, startPolicy: 'MANUAL', status: 'SCHEDULE_APPROVED',
      scheduledStartAt: started, activatedAt: activate ? started : null,
    } })
    const issued = await tx.cohortCurriculumVersion.create({ data: {
      cohortId: cohort.id, planRevision: 1, revision: 1, manifest: [], createdById: owner.id,
      activatedAt: activate ? started : null,
    } })
    return { cohort, issued }
  }
  const enroll = async (who: string, pinned?: Awaited<ReturnType<typeof version>>) => {
    const enrol = await tx.enrollment.create({ data: {
      userId: (await user(who)).id, programId, createdAt: started,
      cohortCurriculumVersionId: pinned?.issued.id ?? null, studyMode: pinned ? 'HUMAN_LECTURER' : null,
    }, include: { program: true } })
    const member = pinned ? await tx.learningCohortMember.create({ data: { cohortId: pinned.cohort.id, enrollmentId: enrol.id } }) : null
    return { enrol, member }
  }
  return { program, unit, version, enroll }
}

pg('the exact ordinary and cohort deadlines do not move when another version is added or membership ends', async () => {
  await rehearsal(async tx => {
    const { program, unit, version, enroll } = await seed(tx, 1, 30)
    const shared = await unit('Common', 1)
    const legacy = await enroll('Traditional')
    const legacyStates = await ensureSemesterStates(tx, legacy.enrol, program)
    expect(legacyStates.map(s => s.submissionDeadline.toISOString())).toEqual([day(31).toISOString()])
    const check = (enrollment: Parameters<typeof submissionWindowCheck>[1]['enrollment'], at: Date, unitId = shared.id) =>
      submissionWindowCheck(tx, { enrollment, program, unitId, semester: 1, now: at })
    expect(await check(legacy.enrol, day(21))).toEqual({ ok: true })

    const a = await version('Cohort A', true)
    const aOwn = await unit('A only', 2, a.issued.id)
    const source = await tx.book.create({ data: { programId: program.id, title: 'Source for cohort A' } })
    await tx.unit.update({ where: { id: aOwn.id }, data: { sourceBookId: source.id } })
    const release = await tx.learningMaterialMilestone.create({ data: {
      programId: program.id, bookId: source.id, semester: 1, title: 'A release', dueAt: started,
      status: 'CONFIRMED', releasedAt: started, releaseCohortId: a.cohort.id,
    } })
    const studentA = await enroll('Student A', a)
    expect(await check(studentA.enrol, before(16))).toEqual({ ok: true })
    expect(await check(studentA.enrol, day(16))).toMatchObject({ code: 'UNIT_WINDOW_ENDED' })

    const b = await version('Cohort B', true)
    await unit('B only one', 2, b.issued.id)
    const bOwn = await unit('B only two', 3, b.issued.id)
    const studentB = await enroll('Student B', b)
    expect(await check(legacy.enrol, day(21))).toEqual({ ok: true })
    expect(await check(legacy.enrol, before(31))).toEqual({ ok: true })
    expect(await check(legacy.enrol, day(31))).toMatchObject({ code: 'SEMESTER_WINDOW_ENDED' })
    expect(await check(studentA.enrol, before(16))).toEqual({ ok: true })
    expect(await check(studentA.enrol, day(16))).toMatchObject({ code: 'UNIT_WINDOW_ENDED' })
    expect(await check(studentA.enrol, day(21), aOwn.id)).toEqual({ ok: true })
    expect(await check(studentB.enrol, before(11))).toEqual({ ok: true })
    expect(await check(studentB.enrol, day(11))).toMatchObject({ code: 'UNIT_WINDOW_ENDED' })
    expect(await check(studentB.enrol, before(31), bOwn.id)).toEqual({ ok: true })

    await tx.learningMaterialMilestone.update({ where: { id: release.id }, data: { releasedAt: null, releaseCohortId: null } })
    expect(await check(studentA.enrol, before(16))).toEqual({ ok: true })
    expect(await check(studentA.enrol, day(16))).toMatchObject({ code: 'UNIT_WINDOW_ENDED' })
    await tx.learningCohortMember.update({ where: { id: studentA.member!.id }, data: { releasedAt: day(9) } })
    const { cohortCurriculumVersionId: _pin, ...withoutPreloadedPin } = studentA.enrol
    expect(await check(withoutPreloadedPin, before(16))).toEqual({ ok: true })
    expect(await check(withoutPreloadedPin, day(16))).toMatchObject({ code: 'UNIT_WINDOW_ENDED' })
    const unchanged = await tx.enrollmentSemesterState.findUniqueOrThrow({
      where: { enrollmentId_semester: { enrollmentId: legacy.enrol.id, semester: 1 } },
    })
    expect(unchanged.submissionDeadline?.toISOString()).toBe(day(31).toISOString())
    await tx.enrollmentSemesterState.update({ where: { id: unchanged.id }, data: { status: 'CLOSED' } })
    expect(await check(legacy.enrol, day(8))).toMatchObject({ code: 'SEMESTER_CLOSED' })
  })
})

pg('semester initialization and renewal exclude unrelated versions and a staged pin never changes deadlines', async () => {
  await rehearsal(async tx => {
    const { program, unit, version, enroll } = await seed(tx, 2, 60)
    await unit('Shared', 1)
    const a = await version('A', true)
    const b = await version('B', true)
    const staged = await version('Staged', false)
    await unit('Different programme length', 1, b.issued.id, 3)
    await unit('Unapproved programme length', 1, staged.issued.id, 4)
    const legacy = await enroll('Traditional'), current = await enroll('A student', a), future = await enroll('B student', b)
    expect((await ensureSemesterStates(tx, legacy.enrol, program)).map(s => [s.semester, s.submissionDeadline.toISOString()]))
      .toEqual([[1, day(31).toISOString()], [2, day(61).toISOString()]])
    expect((await ensureSemesterStates(tx, current.enrol, program)).map(s => s.semester)).toEqual([1, 2])
    expect((await ensureSemesterStates(tx, future.enrol, program)).map(s => s.semester)).toEqual([1, 2, 3])
    expect(await renewableSemesters(tx, legacy.enrol, day(25))).toEqual([])
    expect(await renewableSemesters(tx, current.enrol, day(25))).toEqual([])
    expect(await renewableSemesters(tx, future.enrol, day(25))).toEqual([1])
    const incorrect = await enroll('Invalid staged pin', staged)
    await expect(ensureSemesterStates(tx, incorrect.enrol, program)).rejects.toThrow('INVALID_ACADEMIC_COHORT_CURRICULUM_VERSION')
    expect(await tx.enrollmentSemesterState.count({ where: { enrollmentId: incorrect.enrol.id } })).toBe(0)
  })
})
