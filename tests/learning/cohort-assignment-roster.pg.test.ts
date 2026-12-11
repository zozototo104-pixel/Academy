import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const key = 'cohort-assignment-' + crypto.randomUUID()
const programId = key + '-program'
const user = (suffix: string, role: 'SUPERVISOR' | 'STUDENT') => ({ id: key + '-' + suffix, name: suffix, role })
const supervisor = user('supervisor', 'SUPERVISOR'), owner = user('owner', 'SUPERVISOR'), peer = user('peer', 'SUPERVISOR')
const assigned = user('assigned', 'STUDENT'), other = user('other', 'STUDENT'), released = user('released', 'STUDENT')
const people = [supervisor, owner, peer, assigned, other, released]
const cohort = key + '-a', sibling = key + '-b'
const enrollmentId = (id: string) => id + '-enrollment'
let actor = supervisor

mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
mock.module('@/lib/db', () => ({ db }))
const { GET } = await import('../../src/app/api/supervisor/assignments/route')
const { GET: readStudentAssignments } = await import('../../src/app/api/assignments/route')
const read = (id?: string) => GET(new NextRequest('http://localhost/api/supervisor/assignments?' + new URLSearchParams({
  mode: 'roster', semester: '1', programId, ...(id ? { cohortId: id } : {}),
})))

afterAll(async () => {
  if (url) {
    await db.programAssignment.deleteMany({ where: { programId } })
    await db.learningCohortSupervision.deleteMany({ where: { cohortId: cohort } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: [cohort, sibling] } } })
    await db.programExtensionRequest.deleteMany({ where: { programId } })
    await db.admissionApplication.deleteMany({ where: { programId } })
    await db.enrollment.deleteMany({ where: { programId } })
    await db.learningCohort.deleteMany({ where: { programId } })
    await db.programLearningPlan.deleteMany({ where: { programId } })
    await db.program.deleteMany({ where: { id: programId } })
    await db.user.deleteMany({ where: { id: { in: people.map(p => p.id) } } })
  }
  await db.$disconnect()
})

pg('an exact launched cohort gives its supervisor a read-only due-date roster without named admissions', async () => {
  const now = new Date()
  const day = 86400000
  const dueAt = new Date(now.getTime() + 2 * day)
  await db.user.createMany({ data: people.map(p => ({ ...p, email: p.id + '@example.test', password: 'fixture-only' })) })
  await db.program.create({ data: { id: programId, slug: programId, titleAr: 'QA', description: 'Fixture', category: 'DIPLOMA' } })
  await db.programLearningPlan.create({ data: { programId, supervisorId: owner.id, status: 'APPROVED', approvedAt: now } })
  await db.learningCohort.createMany({ data: [cohort, sibling].map(id => ({ id, programId, title: id, planRevision: 1, startPolicy: 'MANUAL', scheduledStartAt: now, activatedAt: now, status: 'SCHEDULE_APPROVED' })) })
  await db.learningCohortSupervision.create({ data: { cohortId: cohort, supervisorId: supervisor.id } })
  await db.enrollment.createMany({ data: [assigned, other, released].map(p => ({ id: enrollmentId(p.id), userId: p.id, programId })) })
  await db.learningCohortMember.createMany({ data: [
    { cohortId: cohort, enrollmentId: enrollmentId(assigned.id) },
    { cohortId: sibling, enrollmentId: enrollmentId(other.id) },
    { cohortId: cohort, enrollmentId: enrollmentId(released.id), releasedAt: now },
  ] })
  await db.programAssignment.create({ data: { programId, semester: 1, title: 'QA assignment', description: 'Fixture', type: 'SUMMARY', dueAt, status: 'PUBLISHED' } })
  expect((await (await read()).json()).students).toEqual([])
  const page = await read(cohort)
  expect(page.status).toBe(200)
  const body = await page.json()
  expect(body.total).toBe(1)
  expect(body.students.map((r: {userId: string}) => r.userId)).toEqual([assigned.id])
  expect(body.students[0].assignments[0]).toMatchObject({ dueAt: dueAt.toISOString(), status: 'NOT_SUBMITTED', submissionId: null, score: null })
  const shorter = new Date(now.getTime() + day)
  const longer = new Date(now.getTime() + 3 * day)
  const renewal = await db.programExtensionRequest.create({ data: {
    userId: assigned.id, programId, enrollmentId: enrollmentId(assigned.id), semester: 1,
    requestedDays: 7, reason: 'QA renewal', status: 'APPROVED', validUntil: shorter, decidedAt: now,
  } })
  const compareDisplayedDeadline = async (expected: Date) => {
    actor = assigned
    const student = await readStudentAssignments(new NextRequest('http://localhost/api/assignments?' + new URLSearchParams({ programId })))
    expect(student.status).toBe(200)
    expect((await student.json()).assignments.map((row: {dueAt: string}) => row.dueAt)).toEqual([expected.toISOString()])
    actor = supervisor
    const scoped = await read(cohort)
    expect(scoped.status).toBe(200)
    expect((await scoped.json()).students[0].assignments[0]).toMatchObject({
      dueAt: expected.toISOString(), status: 'NOT_SUBMITTED', submissionId: null, score: null,
    })
  }
  await compareDisplayedDeadline(dueAt)
  await db.programExtensionRequest.update({ where: { id: renewal.id }, data: { validUntil: longer } })
  await compareDisplayedDeadline(longer)
  expect((await read(sibling)).status).toBe(404)
  actor = peer
  expect((await read(cohort)).status).toBe(404)
  actor = owner
  expect((await (await read(sibling)).json()).students.map((r: {userId: string}) => r.userId)).toEqual([other.id])
  actor = supervisor
  await db.learningCohortSupervision.delete({ where: { cohortId: cohort } })
  expect((await read(cohort)).status).toBe(404)

  // The same ordering used by individual grading determines the current
  // assignment, even when two intake records have the same timestamp.
  await db.admissionApplication.createMany({ data: [
    { id: key + '-intake-a', supervisorId: supervisor.id, fullName: 'Previous intake' },
    { id: key + '-intake-z', supervisorId: owner.id, fullName: 'Current intake' },
  ].map(row => ({
    ...row, reference: row.id, userId: assigned.id, programId, program: programId,
    email: assigned.id + '@example.test', phone: '000', country: 'TEST',
    education: 'HIGH_SCHOOL', status: 'SUPERVISOR_ASSIGNED', createdAt: now,
  })) })
  const { currentAssignmentRosterPage } = await import('../../src/lib/supervisor-assignment-roster')
  const idsFor = (supervisorId: string) => currentAssignmentRosterPage(db, { programId, supervisorId, cursor: null, offset: 0, take: 21 })
  expect(await idsFor(owner.id)).toEqual({ ids: [enrollmentId(assigned.id)], total: 1 })
  expect(await idsFor(supervisor.id)).toEqual({ ids: [], total: 0 })
  actor = owner
  const current = await (await read()).json()
  expect(current.total).toBe(1)
  expect(current.students.map((row: { name: string }) => row.name)).toEqual(['Current intake'])
}, 30000)
