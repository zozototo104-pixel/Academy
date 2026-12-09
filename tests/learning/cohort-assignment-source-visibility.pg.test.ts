import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { Prisma, PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci')) throw Error('Dedicated local flexible_ci required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const keyPrefix = 'assignment-source-' + crypto.randomUUID() + '-'
const key = (suffix: string) => keyPrefix + suffix
const programId = key('progressive'), traditional = key('traditional')
const actors = ['studentA','studentB','legacy','supervisor']
let userId = key('studentA')
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => ({ id: userId, name: 'Fixture student' }) }))
const route = await import('../../src/app/api/assignments/route')

const startedAt = new Date()
const dueAt = new Date(startedAt.getTime() + 7 * 86_400_000)
const users = { a: key('studentA'), b: key('studentB'), legacy: key('legacy') }
function assignment(name: string, overrides: Partial<Prisma.ProgramAssignmentCreateManyInput> = {}): Prisma.ProgramAssignmentCreateManyInput {
  return {
    id: key(name), programId, semester: 1, title: 'موضوع الواجب', description: 'نص تدريب من المصدر',
    rubric: 'قاعدة تصحيح من المصدر', dueAt, ...overrides,
  }
}

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: actors.map(s => ({ id: key(s), name: 'Fixture', email: key(s) + '@example.test', password: 'test-only', role: s === 'supervisor' ? 'SUPERVISOR' : 'STUDENT' })) })
  await db.program.createMany({ data: [programId, traditional].map(id => ({ id, slug: id, titleAr: 'برنامج الاختبار', description: 'Test only', category: 'DIPLOMA' })) })
  await db.programLearningPlan.create({ data: {
    programId, supervisorId: key('supervisor'), status: 'APPROVED', approvedAt: startedAt,
    teachingMode: 'HYBRID', contentPolicy: 'PROGRESSIVE', progressiveMaterialsEnabled: true,
  } })
  await db.learningCohort.createMany({ data: ['A','B'].map(s => ({
    id: key(s), title: s, programId, planRevision: 1, startPolicy: 'MANUAL', activatedAt: startedAt, status: 'SCHEDULE_APPROVED', scheduledStartAt: startedAt,
  })) })
  for (const s of ['A','B']) {
    const enrollment = await db.enrollment.create({ data: { userId: key('student' + s), programId, studyMode: 'HUMAN_LECTURER', createdAt: startedAt } })
    await db.learningCohortMember.create({ data: { cohortId: key(s), enrollmentId: enrollment.id } })
  }
  await db.enrollment.create({ data: { userId: users.legacy, programId, status: 'CERTIFIED', legacyBookAccess: true, createdAt: startedAt } })
  await db.enrollment.create({ data: { userId: users.a, programId: traditional, createdAt: startedAt } })
  for (const s of ['A','B','Legacy']) {
    const book = await db.book.create({ data: { id: key('book'+s), programId, title: 'Fixture book', availableToLegacyStudents: s === 'Legacy' } })
    await db.unit.create({ data: { id: key('unit'+s), programId, title: 'وحدة تجريبية', content: '[]', status: 'APPROVED', sourceBookId: book.id, order: 1, semester: 1 } })
    await db.bookKnowledgeItem.create({ data: { id: key('knowledge'+s), programId, bookId: book.id, title: 'الفكرة', summary: 'خلاصة المصدر' } })
    if (s !== 'Legacy') await db.learningMaterialMilestone.create({ data: {
      id: key('release'+s), title: 'تسليم المادة', programId, semester: 1, dueAt: startedAt, status: 'CONFIRMED', releasedAt: startedAt, releaseCohortId: key(s), bookId: book.id,
    } })
  }
  await db.programAssignment.createMany({ data: [
    assignment('unlinked'), assignment('emptyLinks', { sourceKnowledgeIds: [] }),
    assignment('aUnitA', { unitId: key('unitA') }),
    assignment('citedA', { sourceKnowledgeIds: [key('knowledgeA')] }),
    assignment('bookB', { unitId: key('unitB'), sourceKnowledgeIds: [key('knowledgeB')] }),
    assignment('mixed', { unitId: key('unitA'), sourceKnowledgeIds: [key('knowledgeB')] }),
    assignment('malformed', { sourceKnowledgeIds: { id: key('knowledgeA') } }),
    assignment('missingCitations', { sourceKnowledgeIds: [key('missingSource')] }),
    assignment('legacyInput', { unitId: key('unitLegacy') }),
    assignment('draft', { status: 'DRAFT' }),
    assignment('archived', { status: 'ARCHIVED' }),
    assignment('traditionalInput', { programId: traditional, unitId: key('historicalUnresolvedUnit'), sourceKnowledgeIds: [key('historicalReference')] }),
  ] })
})

afterAll(async () => {
  if (url) {
    await db.learningMaterialMilestone.deleteMany({ where: { programId } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: [key('A'), key('B')] } } })
    await db.enrollment.deleteMany({ where: { programId: { in: [programId, traditional] } } })
    await db.program.deleteMany({ where: { id: { in: [programId, traditional] } } })
    await db.user.deleteMany({ where: { id: { in: actors.map(key) } } })
  }
  await db.$disconnect()
})

async function list(id: string, p?: string) {
  userId = id
  const response = await route.GET(new NextRequest('http://localhost/api/assignments' + (p ? '?programId=' + p : '')))
  expect(response.status).toBe(200)
  return (await response.json()).assignments as Array<{
    id: string; title: string; description: string; rubric: string | null; unitId: string | null; dueAt: string | null; submission: unknown
  }>
}
const names = (rows: { id: string }[]) => rows.map(r => r.id.slice(keyPrefix.length)).sort()

pg('cohort listings independently check unit and citation sources; ordinary plans and unsourced published assignments keep working', async () => {
  expect(names(await list(users.a))).toEqual(['aUnitA','citedA','emptyLinks','traditionalInput','unlinked'])
  expect(names(await list(users.b, programId))).toEqual(['bookB','emptyLinks','unlinked'])
  expect(names(await list(users.legacy, programId))).toEqual(['emptyLinks','legacyInput','unlinked'])
  expect(names(await list(users.a, traditional))).toEqual(['traditionalInput'])
})

pg('withdrawing material hides the prompt while retaining the student’s own submission, revision state, and deadline', async () => {
  const prompt = (await list(users.a, programId)).find(a => a.id === key('aUnitA'))
  expect(prompt).toMatchObject({
    title: 'موضوع الواجب', description: 'نص تدريب من المصدر', rubric: 'قاعدة تصحيح من المصدر', unitId: key('unitA'), dueAt: expect.any(String),
  })
  const saved = await db.assignmentSubmission.create({ data: {
    assignmentId: key('aUnitA'), userId: users.a, status: 'NEEDS_REVISION', answerText: 'إجابة الطالب الأصلية',
    feedback: 'راجع تنسيق الإجابة', gradedBy: key('supervisor'), fileStorageKey: 'assignments/fixture/answer.pdf', fileName: 'answer.pdf',
  } })
  await db.learningMaterialMilestone.update({ where: { id: key('releaseA') }, data: { releasedAt: null } })
  try {
    const rows = await list(users.a, programId)
    expect(names(rows)).toEqual(['aUnitA','emptyLinks','unlinked'])
    const retained = rows.find(a => a.id === key('aUnitA'))
    expect(retained).toMatchObject({
      title: 'تسليم واجب محفوظ', unitId: null, rubric: null, dueAt: prompt!.dueAt,
      submission: { id: saved.id, status: 'NEEDS_REVISION', answerText: 'إجابة الطالب الأصلية', feedback: 'راجع تنسيق الإجابة', fileName: 'answer.pdf' },
    })
    expect(JSON.stringify(retained)).not.toContain('نص تدريب من المصدر')
    expect(JSON.stringify(retained)).not.toContain(key('supervisor'))
    expect(names(await list(users.b, programId))).toEqual(['bookB','emptyLinks','unlinked'])
    await db.assignmentSubmission.update({ where: { id: saved.id }, data: { status: 'GRADED', score: 8, gradedAt: startedAt } })
    expect((await list(users.a, programId)).find(a => a.id === key('aUnitA'))?.submission).toMatchObject({
      id: saved.id, status: 'GRADED', score: 8, gradedAt: startedAt.toISOString(),
    })
  } finally {
    await db.learningMaterialMilestone.update({ where: { id: key('releaseA') }, data: { releasedAt: startedAt } })
  }
  expect((await list(users.a, programId)).find(a => a.id === key('aUnitA'))?.title).toBe(prompt!.title)
})
