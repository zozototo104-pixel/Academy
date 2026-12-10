import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { manualUnitInclude, unitPackageRevision } from '../../src/lib/manual-unit-package'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const target = new URL(url)
  if (target.hostname !== '127.0.0.1' || target.pathname !== '/flexible_ci') throw Error('Dedicated loopback flexible_ci database required')
}
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const tag = 'author-scope-' + crypto.randomUUID()
const own = tag + '-program', foreign = tag + '-outside'
const cohortA = tag + '-a', cohortB = tag + '-b', outside = tag + '-outside-cohort', cancelled = tag + '-cancelled'
const cohortIds = [cohortA, cohortB, outside, cancelled]
function person(label: string, role = 'SUPERVISOR') {
  return { id: tag + '-' + label, name: label, role, email: tag + '-' + label + '@example.test', password: 'test-only' }
}
const admin = person('admin', 'ADMIN'), planSupervisor = person('plan-supervisor'), outsideSupervisor = person('outside-supervisor')
const planLecturer = person('plan-lecturer'), cohortLecturer = person('cohort-lecturer'), cohortSupervisor = person('cohort-supervisor')
const individualSupervisor = person('individual-supervisor'), unaffiliated = person('no-assignment'), student = person('student', 'STUDENT')
const users = [admin, planSupervisor, outsideSupervisor, planLecturer, cohortLecturer, cohortSupervisor, individualSupervisor, unaffiliated, student]
let actor = admin

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({
  requireUser: async () => actor,
  requireAdmin: async () => { if (actor.role !== 'ADMIN') throw Error('UNAUTHORIZED'); return actor },
}))
mock.module('@/lib/notify', () => ({ notifyProgramNeedsQualityApproval: async () => {} }))

const draftRoute = await import('../../src/app/api/supervisor/cohort-unit-drafts/route')
const commonRoute = await import('../../src/app/api/supervisor/manual-units/route')
const versionRoute = await import('../../src/app/api/admin/cohort-curriculum/route')
const publishRoute = await import('../../src/app/api/admin/cohort-curriculum/publish/route')

const drafts = '/api/supervisor/cohort-unit-drafts'
const shared = '/api/supervisor/manual-units'
const request = (path: string, method = 'GET', body?: unknown) => new NextRequest('http://localhost' + path, {
  method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
})
const details = (cohort: string) => draftRoute.GET(request(drafts + '?cohortId=' + encodeURIComponent(cohort)))
const list = () => draftRoute.GET(request(drafts))
const fields = () => ({
  programId: own, title: 'Synthetic shared learning unit', summary: 'An isolated authoring test', semester: 1,
  sourceBookId: null, objectives: ['Explain the principle'], content: [{ heading: 'Principle', body: 'A test explanation.' }],
  guide: { title: 'Study guide', overview: 'Overview', objectives: ['Explain the principle'], keyTerms: ['Principle'],
    sections: [{ title: 'Principle', summary: 'Explanation', outcomes: ['Explain it'] }], activities: ['Practice it'],
    discussionQuestions: ['Why does the principle work?'], sourceKnowledgeIds: [] },
  exam: { title: 'Unit practice', passScore: 60, questions: [1, 2, 3].map(i => ({
    type: 'MCQ', text: 'Independent test question ' + i, options: ['First', 'Second'], correctAnswer: '0', points: 10,
  })) }, reviewedExam: true,
})
const bundle = (cohortId: string) => ({ ...fields(), cohortId, planRevision: 1, requestId: crypto.randomUUID(), acknowledgeCohort: true })
const save = (body: ReturnType<typeof bundle> & { unitId?: string; expectedRevision?: string }) => draftRoute.POST(request(drafts, 'POST', body))
const auditCount = (entityId: string) => db.auditLog.count({ where: { entityId } })

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: users })
  await db.program.createMany({ data: [own, foreign].map(id => ({ id, slug: id, titleAr: id, description: 'Isolated authoring', category: 'DIPLOMA', semestersCount: 2 })) })
  for (const [programId, supervisorId] of [[own, planSupervisor.id], [foreign, outsideSupervisor.id]]) {
    await db.programLearningPlan.create({ data: { programId, supervisorId, teachingMode: 'HUMAN_LED', status: 'APPROVED', approvedAt: new Date() } })
  }
  await db.learningCohort.createMany({ data: cohortIds.map(id => ({ id, title: id, programId: id === outside ? foreign : own,
    planRevision: 1, startPolicy: 'MANUAL', status: id === cancelled ? 'CANCELLED' : 'COLLECTING' })) })
  await db.learningCohortSupervision.create({ data: { cohortId: cohortA, supervisorId: cohortSupervisor.id } })
  await db.learningCohortLecturerAssignment.create({ data: { cohortId: cohortA, lecturerId: cohortLecturer.id } })
  await db.learningLecturerAssignment.create({ data: { programId: own, lecturerId: planLecturer.id } })
  await db.admissionApplication.create({ data: {
    reference: tag + '-admission', fullName: student.name, email: student.email, phone: '0000000', country: 'QA',
    education: 'OTHER', program: own, programId: own, userId: student.id, supervisorId: individualSupervisor.id,
  } })
})
afterAll(async () => {
  if (url) {
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(a => a.id) } } })
    await db.admissionApplication.deleteMany({ where: { reference: tag + '-admission' } })
    await db.cohortManualUnitDraft.deleteMany({ where: { cohortId: { in: cohortIds } } })
    await db.unit.deleteMany({ where: { programId: { in: [own, foreign] } } })
    await db.cohortCurriculumVersion.deleteMany({ where: { cohortId: { in: cohortIds } } })
    await db.learningCohortLecturerAssignment.deleteMany({ where: { cohortId: { in: cohortIds } } })
    await db.learningCohortSupervision.deleteMany({ where: { cohortId: { in: cohortIds } } })
    await db.program.deleteMany({ where: { id: { in: [own, foreign] } } })
    await db.user.deleteMany({ where: { id: { in: users.map(a => a.id) } } })
  }
  await db.$disconnect()
})

pg('authoring follows the actual cohort and program assignments, not an individual student assignment', async () => {
  const expected = [
    [cohortLecturer, [cohortA]], [cohortSupervisor, [cohortA]],
    [planLecturer, [cohortA, cohortB]], [planSupervisor, [cohortA, cohortB]],
    [outsideSupervisor, [outside]], [individualSupervisor, []], [unaffiliated, []],
  ] as const
  for (const [a, allowed] of expected) {
    actor = a
    const res = await list()
    expect(res.status).toBe(200)
    const mapped = await res.json() as { cohorts: Array<{ id: string }> }
    expect(mapped.cohorts.map(c => c.id).sort()).toEqual([...allowed].sort())
    for (const id of cohortIds) expect((await details(id)).status).toBe((allowed as readonly string[]).includes(id) ? 200 : 403)
  }
  actor = student
  expect((await list()).status).toBe(403)
  expect((await save(bundle(cohortA))).status).toBe(403)
  actor = admin
  expect((await details(cohortA)).status).toBe(200)
  expect((await details(cancelled)).status).toBe(403)
})

pg('an assigned author can save an isolated draft but only administration can review, stage or publish', async () => {
  actor = cohortLecturer
  const pkg = bundle(cohortA)
  const saved = await save(pkg)
  expect(saved.status).toBe(200)
  const created = await db.cohortManualUnitDraft.findUniqueOrThrow({ where: { id: pkg.requestId } })
  expect(created).toMatchObject({ cohortId: cohortA, createdById: cohortLecturer.id, status: 'DRAFT', revision: 1 })
  expect(await db.unit.count({ where: { programId: own } })).toBe(0)
  for (const [author, target] of [[cohortSupervisor, cohortA], [planLecturer, cohortB], [planSupervisor, cohortB]] as const) {
    actor = author
    const candidate = bundle(target)
    expect((await save(candidate)).status).toBe(200)
    expect(await db.cohortManualUnitDraft.findUniqueOrThrow({ where: { id: candidate.requestId } }))
      .toMatchObject({ createdById: author.id, cohortId: target, status: 'DRAFT' })
    const unassigned = bundle(author.id === cohortSupervisor.id ? cohortB : outside)
    if (unassigned.cohortId === outside) unassigned.programId = foreign
    expect((await save(unassigned)).status).toBe(403)
    expect(await auditCount(unassigned.requestId)).toBe(0)
  }
  expect(await db.unit.count({ where: { programId: own } })).toBe(0)
  for (const a of [cohortLecturer, cohortSupervisor, planLecturer, planSupervisor]) {
    actor = a
    const response = await details(cohortA)
    const body = await response.json()
    expect(body.canReview).toBe(false)
    expect(body.curriculumVersions).toBeUndefined()
    expect((await draftRoute.PATCH(request(drafts, 'PATCH', { cohortId: cohortA, unitId: created.id, expectedRevision: '1', action: 'review' }))).status).toBe(403)
    expect((await versionRoute.POST(request('/api/admin/cohort-curriculum', 'POST', {
      cohortId: cohortA, planRevision: 1, requestId: crypto.randomUUID(), drafts: [{ id: created.id, revision: 1 }],
    }))).status).toBe(403)
    expect((await publishRoute.POST(request('/api/admin/cohort-curriculum/publish', 'POST', {
      cohortId: cohortA, versionId: crypto.randomUUID(), planRevision: 1, versionRevision: 1,
    }))).status).toBe(403)
  }
  actor = cohortLecturer
  expect((await save(bundle(cohortB))).status).toBe(403)
  expect((await save({ ...bundle(cohortA), unitId: created.id, expectedRevision: '1', title: 'Revised QA draft' })).status).toBe(200)
  expect(await auditCount(created.id)).toBe(2)
  actor = admin
  const review = await draftRoute.PATCH(request(drafts, 'PATCH', { cohortId: cohortA, unitId: created.id, expectedRevision: '2', action: 'review' }))
  expect(review.status).toBe(200)
  expect((await db.cohortManualUnitDraft.findUniqueOrThrow({ where: { id: created.id } })).status).toBe('REVIEWED')
  expect(await db.cohortCurriculumVersion.count({ where: { cohortId: cohortA } })).toBe(0)
})

pg('revoking a scoped author assignment removes draft rights without changing their existing authored records', async () => {
  actor = cohortLecturer
  const pkg = bundle(cohortA)
  expect((await save(pkg)).status).toBe(200)
  await db.learningCohortLecturerAssignment.update({ where: { cohortId_lecturerId: { cohortId: cohortA, lecturerId: actor.id } }, data: { active: false } })
  try {
    expect((await details(cohortA)).status).toBe(403)
    expect((await save({ ...pkg, unitId: pkg.requestId, expectedRevision: '1', title: 'Not persisted' })).status).toBe(403)
    expect((await draftRoute.DELETE(request(drafts, 'DELETE', { cohortId: cohortA, unitId: pkg.requestId, expectedRevision: '1', confirmCascade: true }))).status).toBe(403)
    expect((await db.cohortManualUnitDraft.findUniqueOrThrow({ where: { id: pkg.requestId } })).revision).toBe(1)
    expect(await auditCount(pkg.requestId)).toBe(1)
  } finally {
    await db.learningCohortLecturerAssignment.update({ where: { cohortId_lecturerId: { cohortId: cohortA, lecturerId: actor.id } }, data: { active: true } })
  }
  actor = cohortSupervisor
  await db.learningCohortSupervision.update({ where: { cohortId: cohortA }, data: { supervisorId: null } })
  try { expect((await details(cohortA)).status).toBe(403); expect((await save(bundle(cohortA))).status).toBe(403) }
  finally { await db.learningCohortSupervision.update({ where: { cohortId: cohortA }, data: { supervisorId: cohortSupervisor.id } }) }
  actor = planLecturer
  const assignment = { programId_lecturerId: { programId: own, lecturerId: planLecturer.id } }
  await db.learningLecturerAssignment.update({ where: assignment, data: { active: false } })
  try {
    expect((await details(cohortB)).status).toBe(403)
    expect((await save(bundle(cohortB))).status).toBe(403)
    expect((await commonRoute.GET(request(shared + '?programId=' + own))).status).toBe(403)
  } finally { await db.learningLecturerAssignment.update({ where: assignment, data: { active: true } }) }
})

pg('shared editor lists and orders shared units only and never changes a published cohort copy', async () => {
  const edition = await db.cohortCurriculumVersion.create({ data: {
    id: crypto.randomUUID(), cohortId: cohortA, revision: 1, planRevision: 1, manifest: {}, activatedAt: new Date(), createdById: admin.id,
  } })
  const frozen = await db.unit.create({ data: {
    programId: own, title: 'Published cohort copy', order: 80, semester: 1, content: '[]', status: 'APPROVED',
    cohortCurriculumVersionId: edition.id,
    exam: { create: { title: 'Frozen cohort exam', questions: {
      create: { order: 1, type: 'MCQ', text: 'Frozen question', options: '["First","Second"]', correctAnswer: '0' },
    } } },
  }, include: manualUnitInclude })
  for (const a of [cohortLecturer, cohortSupervisor, individualSupervisor, unaffiliated]) {
    actor = a
    expect((await commonRoute.GET(request(shared + '?programId=' + own))).status).toBe(403)
  }
  actor = planLecturer
  const creation = await commonRoute.POST(request(shared, 'POST', { ...fields(), acknowledgeShared: true }))
  expect(creation.status).toBe(200)
  const common = (await creation.json()).unit
  expect(common.order).toBe(1)
  expect(common.cohortCurriculumVersionId).toBeNull()
  for (const a of [admin, planSupervisor, planLecturer]) {
    actor = a
    const res = await commonRoute.GET(request(shared + '?programId=' + own))
    expect(res.status).toBe(200)
    expect((await res.json()).units.map((unit: { id: string }) => unit.id)).toEqual([common.id])
    const revision = unitPackageRevision(frozen)
    expect((await commonRoute.POST(request(shared, 'POST', {
      ...fields(), unitId: frozen.id, title: 'Should not change', expectedRevision: revision, acknowledgeShared: true,
    }))).status).toBe(404)
    expect((await commonRoute.DELETE(request(shared, 'DELETE', {
      programId: own, unitId: frozen.id, expectedRevision: revision, confirmCascade: true,
    }))).status).toBe(404)
  }
  const unchanged = await db.unit.findUniqueOrThrow({ where: { id: frozen.id }, include: manualUnitInclude })
  expect(unitPackageRevision(unchanged)).toBe(unitPackageRevision(frozen))
  expect(await auditCount(frozen.id)).toBe(0)
})
