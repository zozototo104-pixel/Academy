import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const u = new URL(url)
  if (u.hostname !== '127.0.0.1' || u.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const key = 'progress-fixture-' + crypto.randomUUID()
const id = (name: string) => key + '-' + name
const program = id('program'), ordinary = id('ordinary')
const student = { id: id('student'), role: 'STUDENT', name: 'QA student' }
const teacher = { id: id('teacher'), role: 'SUPERVISOR', name: 'QA teacher' }
const own = id('own'), sibling = id('sibling'), ownVersion = id('v-own'), siblingVersion = id('v-sibling')
const bookA = id('book-a'), bookB = id('book-b'), citation = id('citation'), citationVisible = id('citable')
const sharedUnit = id('shared'), ownUnit = id('own-unit'), withdrawn = id('withdrawn-unit'), siblingUnit = id('sibling-unit'), ordinaryUnit = id('ordinary-unit')
const linked = id('linked-assignment'), cited = id('cited-assignment'), accessible = id('accessible-assignment'), siblingTask = id('sibling-assignment')
const enrollment = id('enrollment'), legacy = id('legacy'), final = id('final')
const now = new Date(Date.now() - 60000)

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => student }))
// Keep this route-level suite local: verify progress and readiness writes but
// do not trigger the unrelated graduation request or semester follow-up.
const graduation = mock(async () => null)
const followUp = mock(async () => undefined)
mock.module('@/lib/enrollment-completion', () => ({ registerGraduationRequest: graduation }))
mock.module('@/lib/semester-raise-hooks', () => ({ matureSemesterRaisesAfterGrading: followUp }))
const route = await import('../../src/app/api/progress/route')
const { calculateSemesterReadiness } = await import('../../src/lib/semester-readiness')
const { calculateFinalGrade } = await import('../../src/lib/final-grade')

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: [student, teacher].map(a => ({ ...a, email: a.id + '@example.test', password: 'test-only' })) })
  await db.program.createMany({ data: [program, ordinary].map(id => ({
    id, titleAr: id, slug: id, price: 0, category: 'DIPLOMA', description: 'Local QA', semestersCount: 1, maxStudyDays: 90,
  })) })
  await db.programLearningPlan.create({ data: { programId: program, supervisorId: teacher.id, status: 'APPROVED', approvedAt: now, progressiveMaterialsEnabled: true } })
  for (const [cohortId, versionId] of [[own, ownVersion], [sibling, siblingVersion]]) {
    await db.learningCohort.create({ data: { id: cohortId, programId: program, title: cohortId, planRevision: 1, startPolicy: 'MANUAL', status: 'SCHEDULE_APPROVED', scheduledStartAt: now, activatedAt: now } })
    await db.cohortCurriculumVersion.create({ data: { id: versionId, cohortId, planRevision: 1, revision: 1, manifest: {}, createdById: teacher.id, activatedAt: now } })
  }
  await db.enrollment.createMany({ data: [
    { id: enrollment, userId: student.id, programId: program, cohortCurriculumVersionId: ownVersion, createdAt: now, completedUnits: JSON.stringify([sharedUnit, siblingUnit]) },
    { id: legacy, userId: student.id, programId: ordinary, createdAt: now },
  ] })
  await db.learningCohortMember.create({ data: { cohortId: own, enrollmentId: enrollment, createdAt: now } })
  for (const b of [bookA, bookB]) {
    await db.book.create({ data: { id: b, programId: program, title: b, semester: 1 } })
    await db.learningMaterialMilestone.create({ data: { id: b + '-release', programId: program, title: b, semester: 1, dueAt: now, releasedAt: now, releaseCohortId: own, status: 'CONFIRMED', bookId: b } })
  }
  await db.bookKnowledgeItem.createMany({ data: [
    { programId: program, bookId: bookB, id: citation, title: citation, summary: 'Synthetic citation' },
    { programId: program, bookId: bookA, id: citationVisible, title: citationVisible, summary: 'Synthetic citation' },
  ] })
  const addUnit = (id: string, order: number, versionId: string | null, sourceBookId: string | null, programId = program) =>
    db.unit.create({ data: { id, order, status: 'APPROVED', title: id, content: '[]', programId, sourceBookId, cohortCurriculumVersionId: versionId,
      exam: { create: { id: id + '-exam', title: id + '-exam', questions: { create: { type: 'MCQ', order: 1, text: 'Question' } } } },
    } })
  await addUnit(sharedUnit, 1, null, bookA)
  await addUnit(ownUnit, 2, ownVersion, bookA)
  await addUnit(withdrawn, 3, ownVersion, bookB)
  await addUnit(siblingUnit, 4, siblingVersion, bookA)
  await addUnit(ordinaryUnit, 1, null, null, ordinary)
  await db.programAssignment.createMany({ data: [
    { id: linked, title: linked, unitId: withdrawn, cohortCurriculumVersionId: ownVersion },
    { id: cited, title: cited, sourceKnowledgeIds: [citation] },
    { id: accessible, title: accessible, unitId: ownUnit, sourceKnowledgeIds: [citationVisible] },
    { id: siblingTask, title: siblingTask, unitId: siblingUnit, cohortCurriculumVersionId: siblingVersion },
  ].map(a => ({ ...a, programId: program, description: 'QA task', weight: 10 })) })
  await db.programExam.create({ data: { id: final, programId: program, title: 'Shared final', status: 'READY', questions: {
    create: { order: 1, type: 'MCQ', text: 'A?', points: 10 },
  } } })
})

afterAll(async () => {
  if (url) {
    await db.learningCohortMember.deleteMany({ where: { enrollmentId: enrollment } })
    await db.enrollment.deleteMany({ where: { id: { in: [enrollment, legacy] } } })
    await db.learningMaterialMilestone.deleteMany({ where: { programId: program } })
    await db.programAssignment.deleteMany({ where: { programId: program } })
    await db.unit.deleteMany({ where: { programId: { in: [program, ordinary] } } })
    await db.cohortCurriculumVersion.deleteMany({ where: { cohortId: { in: [own, sibling] } } })
    await db.program.deleteMany({ where: { id: { in: [program, ordinary] } } })
    await db.user.deleteMany({ where: { id: { in: [teacher.id, student.id] } } })
  }
  await db.$disconnect()
})

const get = (p = program) => route.GET(new NextRequest('http://localhost/api/progress?programId=' + p))
const post = (data: Record<string, unknown>) => route.POST(new NextRequest('http://localhost/api/progress', {
  method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' },
}))
const withdraw = () => db.learningMaterialMilestone.update({ where: { id: bookB + '-release' }, data: { releasedAt: null, revision: { increment: 1 } } })
const readinessCounts = ({ missingAssignments, missingUnitExams, assignments, ...counts }: Awaited<ReturnType<typeof calculateSemesterReadiness>>) => {
  void missingAssignments; void missingUnitExams; void assignments
  return counts
}

pg('GET keeps the pinned progress denominator and projects withdrawn/sibling content out of every title list', async () => {
  const initial = await get()
  expect(initial.status).toBe(200)
  const start = await initial.json()
  expect(start.units.map((u: { id: string }) => u.id)).toEqual([sharedUnit, ownUnit, withdrawn])
  expect(start.progress).toBe(33)
  expect(start.program.assignments.map((a: { id: string }) => a.id).sort()).toEqual([linked, cited, accessible].sort())
  const official = await calculateSemesterReadiness(student.id, program, 1)
  const gradeBefore = await calculateFinalGrade({ userId: student.id, programId: program })
  await withdraw()
  const afterResponse = await get()
  expect(afterResponse.status).toBe(200)
  const data = await afterResponse.json()
  expect(data.units.map((u: { id: string }) => u.id)).toEqual([sharedUnit, ownUnit])
  expect(data.program.unitsCount).toBe(2)
  expect(data.program.assignments).toEqual([{ id: accessible, title: accessible, semester: 1, points: 10, status: 'PUBLISHED' }])
  expect(data.progress).toBe(33)
  expect(data.completedUnits).toEqual([sharedUnit])
  expect(readinessCounts(data.semesterExams[0].readiness)).toEqual(readinessCounts(official))
  expect(await calculateSemesterReadiness(student.id, program, 1)).toEqual(official)
  expect(await calculateFinalGrade({ userId: student.id, programId: program })).toEqual(gradeBefore)
  expect(data.gradeProgress.components).toEqual(start.gradeProgress.components)
  const serialized = JSON.stringify(data)
  for (const secret of [siblingUnit, withdrawn, siblingTask, linked, cited, citationVisible, citation]) expect(serialized).not.toContain(secret)
})

pg('marking ready preserves the frozen write and counts, but echoes no withheld titles or identifiers', async () => {
  await withdraw()
  const response = await post({ programId: program, action: 'READY_FOR_EXAM', semester: 1 })
  expect(response.status).toBe(200)
  const data = await response.json()
  const official = await calculateSemesterReadiness(student.id, program, 1)
  expect(readinessCounts(data.readiness)).toEqual(readinessCounts(official))
  expect(official.readyMarked).toBe(true)
  expect(official.complete).toBe(false)
  expect(official.missingAssignments.map(a => a.id)).toContain(linked)
  expect(data.readiness.missingAssignments.map((a: { id: string }) => a.id)).toEqual([accessible])
  expect(data.readiness.missingUnitExams.map((e: { id: string }) => e.id)).toEqual([sharedUnit + '-exam', ownUnit + '-exam'])
})

pg('ordinary unit completion records only current scope and preserves historical IDs without echoing them', async () => {
  const initial = await db.enrollment.findUniqueOrThrow({ where: { id: enrollment } })
  expect((await post({ programId: program, unitId: siblingUnit })).status).toBe(400)
  expect((await post({ programId: program, unitId: withdrawn })).status).toBe(403)
  expect(await db.enrollment.findUniqueOrThrow({ where: { id: enrollment } })).toEqual(initial)
  const ok = await post({ programId: program, unitId: ownUnit })
  expect(ok.status).toBe(200)
  expect(await ok.json()).toMatchObject({ completedUnits: [sharedUnit, ownUnit], progress: 67 })
  expect(JSON.parse((await db.enrollment.findUniqueOrThrow({ where: { id: enrollment } })).completedUnits)).toEqual([sharedUnit, siblingUnit, ownUnit])
  const calls = graduation.mock.calls.length
  await db.learningCohortMember.update({ where: { cohortId_enrollmentId: { cohortId: own, enrollmentId: enrollment } }, data: { releasedAt: new Date() } })
  expect((await post({ programId: program, unitId: ownUnit })).status).toBe(400)
  expect(graduation.mock.calls).toHaveLength(calls)
  const afterRelease = await get()
  expect(afterRelease.status).toBe(200)
  expect(await afterRelease.json()).toMatchObject({ units: [], completedUnits: [], progress: 67 })
})

pg('traditional program reads and completes a no-source unit', async () => {
  const before = await get(ordinary)
  expect(before.status).toBe(200)
  expect((await before.json()).units.map((u: { id: string }) => u.id)).toEqual([ordinaryUnit])
  const ok = await post({ programId: ordinary, unitId: ordinaryUnit })
  expect(ok.status).toBe(200)
  expect(await ok.json()).toMatchObject({ progress: 100, completedUnits: [ordinaryUnit], examsNotPassed: 1 })
})

pg('read-only progress projects the official unit exam state without starting or revealing another student attempt', async () => {
  const examId = ordinaryUnit + '-exam'
  const attempt = id('unit-display-attempt')
  const other = id('other-unit-display-attempt')
  const state = async () => {
    const read = await get(ordinary)
    expect(read.status).toBe(200)
    return (await read.json()).units.find((row: { id:string }) => row.id === ordinaryUnit)
  }
  try {
    await db.examAttempt.create({data:{id:other,examId,userId:teacher.id,status:'GRADED',score:100,passed:true}})
    expect(await state()).toMatchObject({examListState:'UNCONFIRMED',bestScore:null})
    await db.examAttempt.create({data:{id:attempt,examId,userId:student.id,status:'STARTED'}})
    expect(await state()).toMatchObject({examListState:'STARTED',bestScore:null})
    await db.examAttempt.update({where:{id:attempt},data:{status:'NEEDS_REVIEW'}})
    expect(await state()).toMatchObject({examListState:'REVIEW'})
    await db.examAttempt.update({where:{id:attempt},data:{status:'GRADED',score:100,passed:true}})
    expect(await state()).toMatchObject({examListState:'PASSED',bestScore:100})
    await db.exam.update({where:{id:examId},data:{status:'DRAFT'}})
    expect(await state()).toMatchObject({examListState:'UNPUBLISHED'})
    expect(await db.examAttempt.count({where:{examId}})).toBe(2)
  } finally {
    await db.examAttempt.deleteMany({where:{id:{in:[attempt,other]}}})
    await db.exam.update({where:{id:examId},data:{status:'READY'}})
  }
})
