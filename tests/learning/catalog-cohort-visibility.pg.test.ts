import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'catalog-scope-' + crypto.randomUUID() + '-'
const key = (suffix: string) => prefix + suffix
const programId = key('flex'), ordinary = key('shared')
const admin = { id: key('admin'), role: 'ADMIN' }
const supervisor = { id: key('supervisor'), role: 'SUPERVISOR' }
const learner = { id: key('student'), role: 'STUDENT' }
let actor: { id: string; role: string } | null = null
const stamp = new Date()
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ getCurrentUser: async () => actor }))
mock.module('@/lib/bootstrap', () => ({ ensureCoreSeed: async () => {} }))

const { GET } = await import('../../src/app/api/programs/route')

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: [admin, supervisor, learner].map(u => ({ ...u, name: 'Catalog fixture', email: u.id + '@example.test', password: 'unused' })) })
  await db.program.createMany({ data: [programId, ordinary].map(id => ({ id, slug: id, titleAr: id, description: 'Fixture', category: 'DIPLOMA' })) })
  for (const id of [programId, ordinary]) await db.programLearningPlan.create({ data: {
    programId: id, supervisorId: supervisor.id, status: 'APPROVED', approvedAt: stamp, progressiveMaterialsEnabled: id === programId, teachingMode: 'HUMAN_LED', startPolicy: 'MANUAL',
  } })
  const cohorts = await Promise.all([programId, ordinary].map(id => db.learningCohort.create({ data: {
    programId: id, title: 'QA cohort', planRevision: 1, startPolicy: 'MANUAL', status: 'SCHEDULE_APPROVED', activatedAt: stamp, scheduledStartAt: stamp,
  } })))
  const enrollment = await db.enrollment.create({ data: { userId: learner.id, programId, studyMode: 'HUMAN_LECTURER' } })
  await db.learningCohortMember.create({ data: { cohortId: cohorts[0].id, enrollmentId: enrollment.id } })
  const v = await db.cohortCurriculumVersion.create({ data: { id: key('version'), cohortId: cohorts[1].id, revision: 1, planRevision: 1, manifest: [], createdById: admin.id } })
  await db.unit.createMany({ data: [
    { id: key('shared-unit'), programId: ordinary, title: 'Shared unit', order: 1, status: 'APPROVED', content: '[]' },
    { id: key('staged-unit'), programId: ordinary, title: 'Staged unit', order: 2, status: 'APPROVED', content: '[]', cohortCurriculumVersionId: v.id },
  ] })
  await db.programAssignment.createMany({ data: [
    { id: key('shared-assignment'), programId: ordinary, title: 'Shared assignment', description: 'Fixture' },
    { id: key('staged-assignment'), programId: ordinary, title: 'Staged assignment', description: 'Fixture', cohortCurriculumVersionId: v.id },
  ] })
  await db.programStudyGuide.createMany({ data: [
    { id: key('shared-guide'), unitId: key('shared-unit'), programId: ordinary, title: 'Shared guide', overview: 'Fixture' },
    { id: key('staged-guide'), unitId: key('staged-unit'), programId: ordinary, title: 'Staged guide', overview: 'Fixture' },
  ] })
  for (const s of ['current', 'withdrawn']) {
    const bookId = key(s + '-book'), unitId = key(s + '-unit')
    await db.book.create({ data: { id: bookId, programId, title: s + ' fixture' } })
    await db.learningMaterialMilestone.create({ data: {
      id: key(s + '-release'), title: s + ' release', programId, bookId, semester: 1, dueAt: stamp,
      status: 'CONFIRMED', releasedAt: s === 'current' ? stamp : null,
      releaseCohortId: s === 'current' ? cohorts[0].id : null,
    } })
    await db.unit.create({ data: { id: unitId, programId, title: s + ' unit', order: s === 'current' ? 1 : 2, status: 'APPROVED', content: '[]', sourceBookId: bookId } })
    await db.programAssignment.create({ data: { id: key(s + '-assignment'), programId, unitId, title: s + ' assignment', description: 'Fixture' } })
    await db.programStudyGuide.create({ data: { id: key(s + '-guide'), programId, unitId, title: s + ' guide', overview: s + ' source', sections: '[]' } })
  }
})

afterAll(async () => {
  if (url) {
    const programs = { in: [programId, ordinary] }
    await db.programAssignment.deleteMany({ where: { programId: programs } })
    await db.programStudyGuide.deleteMany({ where: { programId: programs } })
    await db.unit.deleteMany({ where: { programId: programs } })
    await db.cohortCurriculumVersion.deleteMany({ where: { id: key('version') } })
    await db.learningCohortMember.deleteMany({ where: { cohort: { programId: programs } } })
    await db.learningMaterialMilestone.deleteMany({ where: { programId: programs } })
    await db.enrollment.deleteMany({ where: { programId: programs } })
    await db.program.deleteMany({ where: { id: programs } })
    await db.user.deleteMany({ where: { id: { in: [admin.id, supervisor.id, learner.id] } } })
  }
  await db.$disconnect()
})

async function detail(id: string) {
  const r = await GET(new NextRequest('https://example.test/api/programs?detail=' + id))
  expect(r.status).toBe(200)
  const { program } = await r.json()
  expect(program.id).toBe(id)
  return program
}

pg('shared catalogue and counts never include staged version resources, while ordinary lists keep their prior shape', async () => {
  actor = null
  const p = await detail(ordinary)
  expect(p.units.map((x: { id: string }) => x.id)).toEqual([key('shared-unit')])
  expect(p.assignments.map((x: { id: string }) => x.id)).toEqual([key('shared-assignment')])
  expect(p.studyGuides.map((x: { id: string }) => x.id)).toEqual([key('shared-guide')])
  expect(Object.keys(p.assignments[0]).sort()).toEqual(['id', 'points', 'semester', 'status', 'title'])
  const r = await GET(new NextRequest('https://example.test/api/programs?public=1&summary=1'))
  expect(r.status).toBe(200)
  expect((await r.json()).programs.find((x: { id: string }) => x.id === ordinary).unitsCount).toBe(1)
})

pg('a current learner sees only accessible source-linked assignment titles and guide summaries without citation metadata', async () => {
  actor = learner
  const p = await detail(programId)
  expect(p.assignments.map((x: { id: string }) => x.id)).toEqual([key('current-assignment')])
  expect(p.studyGuides.map((x: { id: string }) => x.id)).toEqual([key('current-guide')])
  expect(Object.keys(p.studyGuides[0]).sort()).toEqual(['id', 'overview', 'semester', 'title'])
  expect(JSON.stringify(p)).not.toContain('withdrawn source')
  actor = supervisor
  const staff = await detail(programId)
  expect(staff.studyGuides).toHaveLength(2)
})
