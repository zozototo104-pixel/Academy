import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const target = new URL(url)
  if (target.hostname !== '127.0.0.1' || target.pathname !== '/flexible_ci') throw new Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const db = new PrismaClient(url ? { datasourceUrl: url } : undefined)
const prefix = 'qa-versioned-unit-' + crypto.randomUUID()
const key = (value: string) => prefix + '-' + value
const flexible = key('flexible'), classic = key('classic')
const a = key('cohort-a'), b = key('cohort-b')
const versionA = key('version-a'), versionB = key('version-b'), staged = key('staged'), older = key('older')
const admin = { id: key('admin'), role: 'ADMIN', name: 'Synthetic admin' }
const supervisor = { id: key('supervisor'), role: 'SUPERVISOR', name: 'Synthetic supervisor' }
const alice = { id: key('alice'), role: 'STUDENT', name: 'Synthetic A' }
const bob = { id: key('bob'), role: 'STUDENT', name: 'Synthetic B' }
const legacy = { id: key('legacy'), role: 'STUDENT', name: 'Synthetic traditional' }
const actors = [admin, supervisor, alice, bob, legacy]
let actor = alice
const stamp = new Date(Date.now() - 60_000)
const source = key('book'), milestone = key('material')
const enrollmentA = key('enr-a'), enrolledA = key('member-a')
const marker = 'Private synthetic section'
const selected = key('unit-a')

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
mock.module('@/lib/tuition-installments', () => ({ getStudentTuitionPlan: async () => null }))
const { GET } = await import('../../src/app/api/unit/route')

async function read(id: string, user = alice) {
  actor = user
  return GET(new NextRequest('https://example.test/api/unit?id=' + encodeURIComponent(id)))
}

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: actors.map(u => ({ ...u, email: u.id + '@example.test', password: 'test-only' })) })
  await db.program.createMany({ data: [flexible, classic].map(id => ({ id, slug: id, titleAr: 'Synthetic course', description: 'Synthetic course', category: 'DIPLOMA', maxStudyDays: 365 })) })
  await db.programLearningPlan.create({ data: { programId: flexible, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: stamp, teachingMode: 'HUMAN_LED', progressiveMaterialsEnabled: true } })
  await db.learningCohort.createMany({ data: [a, b].map(id => ({ id, programId: flexible, title: id, planRevision: 1, startPolicy: 'IMMEDIATE', status: 'SCHEDULE_APPROVED', scheduledStartAt: stamp, activatedAt: stamp })) })
  await db.cohortCurriculumVersion.createMany({ data: [
    { id: versionA, cohortId: a, revision: 2, activatedAt: stamp },
    { id: versionB, cohortId: b, revision: 1, activatedAt: stamp },
    { id: staged, cohortId: a, revision: 3, activatedAt: null },
    { id: older, cohortId: a, revision: 1, activatedAt: stamp },
  ].map(v => ({ ...v, planRevision: 1, createdById: admin.id, manifest: [] })) })
  await db.enrollment.createMany({ data: [
    { id: enrollmentA, userId: alice.id, programId: flexible, cohortCurriculumVersionId: versionA },
    { id: key('enr-b'), userId: bob.id, programId: flexible, cohortCurriculumVersionId: versionB },
    { id: key('ai-enr'), userId: legacy.id, programId: flexible, studyMode: 'AI_SELF_STUDY', legacyBookAccess: true },
    { id: key('classic-enr'), userId: legacy.id, programId: classic, status: 'EXPIRED' },
  ] })
  await db.learningCohortMember.createMany({ data: [
    { id: enrolledA, cohortId: a, enrollmentId: enrollmentA },
    { id: key('member-b'), cohortId: b, enrollmentId: key('enr-b') },
  ] })
  await db.book.create({ data: { id: source, programId: flexible, title: 'Approved synthetic book', availableToLegacyStudents: true } })
  await db.learningMaterialMilestone.create({ data: {
    id: milestone, programId: flexible, title: 'Synthetic source release', semester: 1, dueAt: stamp,
    status: 'CONFIRMED', bookId: source, releaseCohortId: a, releasedAt: stamp,
  } })
  await db.unit.createMany({ data: [
    { id: selected, cohortCurriculumVersionId: versionA },
    { id: key('unit-b'), cohortCurriculumVersionId: versionB },
    { id: key('unit-staged'), cohortCurriculumVersionId: staged },
    { id: key('unit-unpinned'), cohortCurriculumVersionId: older },
    { id: key('unit-own-draft'), cohortCurriculumVersionId: versionA, status: 'DRAFT' },
    { id: key('shared'), cohortCurriculumVersionId: null },
    { id: key('classic'), programId: classic, sourceBookId: null, cohortCurriculumVersionId: null },
  ].map((item, order) => ({ programId: flexible, sourceBookId: source, order, title: 'Synthetic unit',
    content: JSON.stringify([{ heading: marker, body: 'Synthetic content' }]), status: 'APPROVED', ...item })) })
  await db.exam.create({ data: { id: key('unit-exam'), unitId: selected, title: 'Synthetic unit exam', status: 'READY' } })
})

afterAll(async () => {
  if (url) {
    await db.learningMaterialMilestone.deleteMany({ where: { id: milestone } })
    await db.unit.deleteMany({ where: { programId: { in: [flexible, classic] } } })
    await db.enrollment.deleteMany({ where: { programId: { in: [flexible, classic] } } })
    await db.cohortCurriculumVersion.deleteMany({ where: { cohortId: { in: [a, b] } } })
    await db.program.deleteMany({ where: { id: { in: [flexible, classic] } } })
    await db.user.deleteMany({ where: { id: { in: actors.map(u => u.id) } } })
  }
  await db.$disconnect()
})

pg('unit route serves the exact current approved cohort version and no other version', async () => {
  const visible = await read(selected)
  expect(visible.status).toBe(200)
  expect(visible.headers.get('cache-control')).toBe('private, no-store')
  expect(await visible.json()).toMatchObject({ unit: {
    id: selected, content: [{ heading: marker }], exam: { id: key('unit-exam') },
  } })
  for (const [id, user] of [
    [key('unit-b'), alice], [key('unit-staged'), alice], [key('unit-unpinned'), alice],
    [key('unit-own-draft'), alice], [selected, bob], [selected, legacy], [selected, admin], [selected, supervisor],
  ] as const) {
    const hidden = await read(id, user)
    expect(hidden.status).toBe(404)
    expect(hidden.headers.get('cache-control')).toBe('private, no-store')
    expect(await hidden.json()).toEqual({ error: 'الوحدة غير موجودة' })
  }
})

pg('source withdrawal denies the current unit without modifying its academic pin', async () => {
  await db.learningMaterialMilestone.update({ where: { id: milestone }, data: { releasedAt: null } })
  try {
    const hidden = await read(selected)
    expect(hidden.status).toBe(403)
    expect(await hidden.json()).toMatchObject({ code: 'UNIT_SOURCE_NOT_RELEASED' })
    expect(await db.enrollment.findUnique({ where: { id: enrollmentA }, select: { cohortCurriculumVersionId: true } }))
      .toEqual({ cohortCurriculumVersionId: versionA })
  } finally {
    await db.learningMaterialMilestone.update({ where: { id: milestone }, data: { releasedAt: stamp } })
  }
})

pg('membership release revokes current unit content but does not write study history', async () => {
  await db.enrollment.update({ where: { id: enrollmentA }, data: { completedUnits: JSON.stringify([selected]), status: 'EXPIRED' } })
  try {
    const archive = await read(selected)
    expect(archive.status).toBe(200)
    expect(await archive.json()).toMatchObject({ archiveMode: 'EXPIRED', unit: { id: selected } })
    await db.learningCohortMember.update({ where: { id: enrolledA }, data: { releasedAt: new Date() } })
    const hidden = await read(selected)
    expect(hidden.status).toBe(404)
    await db.learningCohortMember.create({ data: { id: key('moved-member'), cohortId: b, enrollmentId: enrollmentA } })
    expect((await read(selected)).status).toBe(404)
    expect((await read(key('unit-b'))).status).toBe(404)
    expect(await db.enrollment.findUnique({ where: { id: enrollmentA }, select: { cohortCurriculumVersionId: true, completedUnits: true } }))
      .toEqual({ cohortCurriculumVersionId: versionA, completedUnits: JSON.stringify([selected]) })
  } finally {
    await db.learningCohortMember.deleteMany({ where: { id: key('moved-member') } })
    await db.learningCohortMember.update({ where: { id: enrolledA }, data: { releasedAt: null } })
    await db.enrollment.update({ where: { id: enrollmentA }, data: { completedUnits: '[]', status: 'ACTIVE' } })
  }
})

pg('traditional and direct self-study routes retain shared content and archive behavior', async () => {
  const traditional = await read(key('classic'), legacy)
  expect(traditional.status).toBe(200)
  expect(await traditional.json()).toMatchObject({ archiveMode: 'EXPIRED', unit: { id: key('classic') } })
  const shared = await read(key('shared'), legacy)
  expect(shared.status).toBe(200)
  expect(await shared.json()).toMatchObject({ unit: { id: key('shared') } })
})
