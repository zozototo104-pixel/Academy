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
const storage = await import('@/lib/storage')
const notifications = await import('@/lib/notify')
const staged: string[] = [], removed: string[] = []
let onStage: () => Promise<unknown> = async () => null
mock.module('@/lib/storage', () => ({
  ...storage,
  storeFileBuffer: async () => {
    const key = 'assignments/test-only/' + crypto.randomUUID() + '.pdf'
    staged.push(key)
    await onStage()
    return { provider: 'LOCAL', key, url: null }
  },
  deleteStoredFile: async (key: string) => { removed.push(key); return true },
}))
mock.module('@/lib/notify', () => ({ ...notifications, notify: async () => null }))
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


function submitFirst(assignmentId: string, body?: FormData) {
  userId = users.a
  return route.POST(new NextRequest('http://localhost/api/assignments', {
    method: 'POST',
    ...(body ? { body } : {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assignmentId, answerText: 'إجابة تجريبية جديدة' }),
    }),
  }))
}
const submissionFor = (assignmentId: string) => db.assignmentSubmission.findUnique({
  where: { assignmentId_userId: { assignmentId, userId: users.a } },
})
function updateRelease(releasedAt: Date | null) {
  return db.learningMaterialMilestone.update({ where: { id: key('releaseA') }, data: { releasedAt } })
}

pg('first submission honors withdrawn and restored sources, without changing an existing revision', async () => {
  const entry = await db.programAssignment.create({ data: assignment('first', { sourceKnowledgeIds: [key('knowledgeA')] }) })
  const visibleFirst = await db.programAssignment.create({ data: assignment('visibleFirst', { sourceKnowledgeIds: [key('knowledgeA')] }) })
  expect((await submitFirst(visibleFirst.id)).status).toBe(200)
  expect(await submissionFor(visibleFirst.id)).toMatchObject({ status: 'SUBMITTED' })
  await db.assignmentSubmission.update({
    where: { assignmentId_userId: { assignmentId: visibleFirst.id, userId: users.a } },
    data: { status: 'NEEDS_REVISION', answerText: 'مسودة سابقة' },
  })
  await updateRelease(null)
  try {
    const denied = await submitFirst(entry.id)
    expect(denied.status).toBe(403)
    expect((await denied.json()).code).toBe('ASSIGNMENT_SOURCE_NOT_RELEASED')
    expect(await submissionFor(entry.id)).toBeNull()
    expect((await submitFirst(visibleFirst.id)).status).toBe(200)
    expect(await submissionFor(visibleFirst.id)).toMatchObject({ status: 'SUBMITTED', answerText: 'إجابة تجريبية جديدة' })
  } finally {
    await updateRelease(startedAt)
  }
  expect((await submitFirst(entry.id)).status).toBe(200)
  expect(await submissionFor(entry.id)).toMatchObject({ status: 'SUBMITTED' })
})

pg('a first attachment staged during withdrawal cannot create a submission and is the only attachment removed', async () => {
  const entry = await db.programAssignment.create({ data: assignment('duringUpload', { unitId: key('unitA') }) })
  const form = new FormData()
  form.set('assignmentId', entry.id)
  form.set('file', new File(['%PDF-1.4\n%%EOF'], 'synthetic.pdf', { type: 'application/pdf' }))
  const priorStaged = staged.length, priorRemoved = removed.length
  onStage = () => updateRelease(null)
  try {
    const denied = await submitFirst(entry.id, form)
    expect(denied.status).toBe(403)
    expect((await denied.json()).code).toBe('ASSIGNMENT_SOURCE_NOT_RELEASED')
    expect(await submissionFor(entry.id)).toBeNull()
    expect(staged.slice(priorStaged)).toHaveLength(1)
    expect(removed.slice(priorRemoved)).toEqual(staged.slice(priorStaged))
  } finally {
    onStage = async () => null
    await updateRelease(startedAt)
  }
})

pg('pinned curricula control assignments sharing one book, preserve academic deadlines and recheck the first write', async () => {
  const p = key('versioned'), book = key('bothRead'), release = key('bothRelease')
  const student = { a: key('versionLearnerA'), b: key('versionLearnerB'), legacy: key('versionLegacy') }
  const cohort = { a: key('versionGroupA'), b: key('versionGroupB') }
  const version = { a: key('versionA'), b: key('versionB'), staged: key('versionStaged') }
  const unit = { shared: key('versionSharedUnit'), a: key('versionOnlyA'), b: key('versionOnlyB'), b2: key('versionOnlyB2'), b3: key('versionOnlyB3') }
  const start = new Date(startedAt)
  start.setDate(start.getDate() - 10)
  const plus = (days: number) => { const d = new Date(start); d.setDate(d.getDate() + days); return d.toISOString() }
  const row = (name: string, values: Partial<Prisma.ProgramAssignmentCreateManyInput> = {}) =>
    assignment(name, { programId: p, dueAt: null, ...values })
  const get = async (who: string, name: string) => (await list(who, p)).find(r => r.id === key(name))
  const send = (who: string, name: string, form?: FormData) => {
    userId = who
    return route.POST(new NextRequest('http://localhost/api/assignments', {
      method: 'POST', ...(form ? { body: form } : { headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assignmentId: key(name), answerText: 'إجابة لهذه الدفعة' }),
      }),
    }))
  }
  const saved = (who: string, name: string) => db.assignmentSubmission.findUnique({
    where: { assignmentId_userId: { assignmentId: key(name), userId: who } },
  })
  try {
    await db.user.createMany({ data: Object.values(student).map(id => ({ id, email: id + '@example.test', name: 'Test only', password: 'test-only' })) })
    await db.program.create({ data: { id: p, slug: p, titleAr: 'برنامج تجريبي للدفعات', description: 'Test only',
      category: 'DIPLOMA', semestersCount: 1, maxStudyDays: 30 } })
    await db.programLearningPlan.create({ data: { programId: p, supervisorId: key('supervisor'), status: 'APPROVED',
      approvedAt: start, teachingMode: 'HYBRID', contentPolicy: 'PROGRESSIVE', progressiveMaterialsEnabled: true } })
    await db.learningCohort.createMany({ data: (['a', 'b'] as const).map(k => ({
      id: cohort[k], programId: p, title: k, planRevision: 1, status: 'SCHEDULE_APPROVED', startPolicy: 'MANUAL',
      scheduledStartAt: start, activatedAt: start,
    })) })
    await db.cohortCurriculumVersion.createMany({ data: (['a', 'b', 'staged'] as const).map(k => ({
      id: version[k], cohortId: k === 'b' ? cohort.b : cohort.a, planRevision: 1, revision: k === 'staged' ? 2 : 1,
      manifest: [], createdById: key('supervisor'), activatedAt: k === 'staged' ? null : start,
    })) })
    let membershipA = ''
    for (const k of ['a', 'b'] as const) {
      const enrollment = await db.enrollment.create({ data: { userId: student[k], programId: p, status: 'ACTIVE',
        createdAt: start, studyMode: 'HUMAN_LECTURER', cohortCurriculumVersionId: version[k] } })
      const member = await db.learningCohortMember.create({ data: { cohortId: cohort[k], enrollmentId: enrollment.id } })
      if (k === 'a') membershipA = member.id
    }
    await db.enrollment.create({ data: { userId: student.legacy, programId: p, createdAt: start, legacyBookAccess: true } })
    await db.book.create({ data: { id: book, programId: p, title: 'مرجع مشترك بين المسارين', availableToLegacyStudents: true } })
    await db.learningMaterialMilestone.create({ data: { id: release, title: 'مرجع مشترك', programId: p, semester: 1,
      dueAt: start, bookId: book, status: 'CONFIRMED', releasedAt: start, releaseCohortId: null } })
    await db.unit.createMany({ data: Object.entries(unit).map(([k, id], i) => ({
      id, title: 'وحدة للاختبار', content: '[]', status: 'APPROVED', semester: 1, order: i + 1,
      programId: p, sourceBookId: book, cohortCurriculumVersionId: k === 'shared' ? null : k === 'a' ? version.a : version.b,
    })) })
    await db.programAssignment.createMany({ data: [
      row('versionShared', { unitId: unit.shared }),
      row('versionOwnA', { unitId: unit.a, cohortCurriculumVersionId: version.a }),
      row('versionOwnB', { unitId: unit.b, cohortCurriculumVersionId: version.b }),
      row('versionLinkedB', { unitId: unit.b }),
      row('versionMixedRefs', { unitId: unit.b, cohortCurriculumVersionId: version.a }),
      row('versionStage', { cohortCurriculumVersionId: version.staged }),
      row('versionFirstUpload', { unitId: unit.a, cohortCurriculumVersionId: version.a }),
      row('versionFirstAfterRelease', { unitId: unit.a, cohortCurriculumVersionId: version.a }),
    ] })

    expect(await get(student.a, 'versionShared')).toMatchObject({ dueAt: plus(15) })
    expect(await get(student.b, 'versionShared')).toMatchObject({ dueAt: plus(7) })
    expect(await get(student.legacy, 'versionShared')).toMatchObject({ dueAt: plus(30) })
    expect(await get(student.a, 'versionOwnA')).toMatchObject({ dueAt: plus(30), unitId: unit.a })
    expect(await get(student.b, 'versionOwnB')).toBeDefined()
    expect(await get(student.a, 'versionOwnB')).toBeUndefined()
    expect(await get(student.a, 'versionLinkedB')).toBeUndefined()
    expect(await get(student.a, 'versionMixedRefs')).toBeUndefined()
    expect(await get(student.a, 'versionStage')).toBeUndefined()
    expect(await get(student.legacy, 'versionOwnA')).toBeUndefined()
    expect((await send(student.a, 'versionShared')).status).toBe(200)
    expect((await send(student.b, 'versionShared')).status).toBe(400)
    const denied = await send(student.a, 'versionLinkedB')
    expect(denied.status).toBe(403)
    expect((await denied.json()).code).toBe('ASSIGNMENT_SOURCE_NOT_RELEASED')
    expect(await saved(student.a, 'versionLinkedB')).toBeNull()
    const revision = await db.assignmentSubmission.create({ data: {
      assignmentId: key('versionOwnA'), userId: student.a, status: 'NEEDS_REVISION', feedback: 'تعليق خاص بالطالب',
      answerText: 'الإجابة المحفوظة',
    } })

    const form = new FormData()
    form.set('assignmentId', key('versionFirstUpload'))
    form.set('file', new File(['%PDF-1.4\n%%EOF'], 'synthetic-cohort.pdf', { type: 'application/pdf' }))
    const pastStaged = staged.length, pastRemoved = removed.length
    onStage = () => db.learningCohortMember.update({ where: { id: membershipA }, data: { releasedAt: new Date() } })
    expect((await send(student.a, 'versionFirstUpload', form)).status).toBe(403)
    expect(await saved(student.a, 'versionFirstUpload')).toBeNull()
    expect(staged.slice(pastStaged)).toHaveLength(1)
    expect(removed.slice(pastRemoved)).toEqual(staged.slice(pastStaged))
    expect(await get(student.a, 'versionOwnA')).toMatchObject({ title: 'تسليم واجب محفوظ', rubric: null, unitId: null,
      dueAt: plus(30), submission: { id: revision.id, status: 'NEEDS_REVISION', feedback: 'تعليق خاص بالطالب' } })
    expect(await get(student.a, 'versionFirstAfterRelease')).toBeUndefined()
    expect((await send(student.a, 'versionFirstAfterRelease')).status).toBe(403)
    expect((await send(student.a, 'versionOwnA')).status).toBe(200)
    expect(await saved(student.a, 'versionOwnA')).toMatchObject({ id: revision.id, status: 'SUBMITTED' })
    await db.assignmentSubmission.update({ where: { id: revision.id }, data: { status: 'GRADED', score: 7, gradedAt: startedAt } })
    expect(await get(student.a, 'versionOwnA')).toMatchObject({ dueAt: plus(30), rubric: null,
      submission: { status: 'GRADED', score: 7 } })
  } finally {
    onStage = async () => null
    await db.assignmentSubmission.deleteMany({ where: { assignment: { programId: p } } })
    await db.programAssignment.deleteMany({ where: { programId: p } })
    await db.learningMaterialMilestone.deleteMany({ where: { programId: p } })
    await db.learningCohortMember.deleteMany({ where: { cohortId: { in: Object.values(cohort) } } })
    await db.enrollment.deleteMany({ where: { programId: p } })
    await db.unit.deleteMany({ where: { programId: p } })
    await db.cohortCurriculumVersion.deleteMany({ where: { id: { in: Object.values(version) } } })
    await db.program.deleteMany({ where: { id: p } })
    await db.user.deleteMany({ where: { id: { in: Object.values(student) } } })
  }
})
