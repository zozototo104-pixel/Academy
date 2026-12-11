import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
const pg = url ? test : test.skip
if (url) {
  const target = new URL(url)
  if (target.hostname !== '127.0.0.1' || target.pathname !== '/flexible_ci') throw new Error('Dedicated local flexible_ci database required')
}
const db = new PrismaClient(url ? { datasourceUrl: url } : undefined)
const tag = 'qa-curriculum-' + crypto.randomUUID()
const program = tag + '-program', a = tag + '-a', b = tag + '-b'
const admin = { id: tag + '-admin', role: 'ADMIN', name: 'QA admin' }
const supervisor = { id: tag + '-supervisor', role: 'SUPERVISOR', name: 'QA supervisor' }
const student = { id: tag + '-student', role: 'STUDENT', name: 'QA student' }
let actor = admin

mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => {
  if (actor.role !== 'ADMIN') throw Error('UNAUTHORIZED')
  return actor
} }))

const { GET, POST } = await import('../../src/app/api/admin/cohort-curriculum/route')
const { captureCohortDraftSourceEvidence } = await import('../../src/lib/cohort-draft-source-evidence')
const stamp = new Date()

function request(body: unknown) {
  return new NextRequest('https://example.test/api/admin/cohort-curriculum', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  })
}

async function createDraft(cohortId = a, state = 'REVIEWED', sourceBookId: string | null = null) {
  const id = crypto.randomUUID()
  const scope = { cohortId, programId: program, semester: 1, sourceBookId }
  const source = sourceBookId ? await db.$transaction(tx => captureCohortDraftSourceEvidence(tx, scope)) : undefined
  const payload = {
    ...scope, planRevision: 1, requestId: id,
    title: 'Synthetic curriculum', summary: 'Summary',
    objectives: ['Explain one'], content: [{ heading: 'Section', body: 'Sample content' }],
    guide: { title: 'Guide', overview: 'Overview', objectives: ['Explain'], keyTerms: ['Sample'],
      sections: [{ title: 'One', summary: 'Summary', outcomes: ['Describe'] }],
      activities: ['Practice'], discussionQuestions: ['Explain 1?'], sourceKnowledgeIds: [] },
    exam: { title: 'Sample assessment', passScore: 60, questions: [1, 2, 3].map(i => ({
      type: 'MCQ', text: 'Synthetic question ' + i, options: ['A', 'B'], correctAnswer: '0', points: 10,
    })) }, reviewedExam: true, acknowledgeCohort: true, _sourceEvidence: source,
  }
  return db.cohortManualUnitDraft.create({
    data: { id, cohortId, planRevision: 1, revision: 2, status: state,
      reviewedAt: state === 'REVIEWED' ? stamp : null, reviewedById: state === 'REVIEWED' ? admin.id : null,
      createdById: supervisor.id, updatedById: supervisor.id, payload: JSON.stringify(payload) },
  })
}

beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: [admin, supervisor, student].map(u => ({ ...u, email: u.id + '@example.test', password: 'test-only' })) })
  await db.program.create({ data: { id: program, slug: program, titleAr: 'QA curriculum', description: 'Synthetic fixture', category: 'DIPLOMA' } })
  await db.enrollment.create({ data: { userId: student.id, programId: program, completedUnits: '["legacy-unit"]' } })
  await db.programLearningPlan.create({ data: { programId: program, supervisorId: supervisor.id, status: 'APPROVED', teachingMode: 'HUMAN_LED', approvedAt: stamp, progressiveMaterialsEnabled: true } })
  await db.learningCohort.createMany({ data: [a, b].map(id => ({ id, programId: program, title: id, planRevision: 1, startPolicy: 'IMMEDIATE' })) })
})

afterAll(async () => {
  if (url) {
    await db.auditLog.deleteMany({ where: { actorId: admin.id } })
    await db.cohortCurriculumVersion.deleteMany({ where: { cohortId: { in: [a, b] } } })
    await db.cohortManualUnitDraft.deleteMany({ where: { cohortId: { in: [a, b] } } })
    await db.learningMaterialMilestone.deleteMany({ where: { programId: program } })
    await db.enrollment.deleteMany({ where: { programId: program } })
    await db.program.deleteMany({ where: { id: program } })
    await db.user.deleteMany({ where: { id: { in: [admin.id, supervisor.id, student.id] } } })
  }
  await db.$disconnect()
})

pg('stage exact reviewed versions once; immutable copy, no student rows or disclosure', async () => {
  const draft = await createDraft()
  const requestId = crypto.randomUUID()
  const body = { cohortId: a, planRevision: 1, requestId, drafts: [{ id: draft.id, revision: draft.revision }] }
  const created = await POST(request(body))
  expect(created.status).toBe(201)
  expect(await created.json()).toMatchObject({ version: { id: requestId, revision: 1, activatedAt: null, replayed: false } })
  const repeated = await POST(request(body))
  expect(repeated.status).toBe(200)
  expect(await repeated.json()).toMatchObject({ version: { id: requestId, activatedAt: null, replayed: true } })
  expect(await db.auditLog.count({ where: { entityId: requestId, action: 'COHORT_CURRICULUM_STAGED' } })).toBe(1)
  await db.cohortManualUnitDraft.update({ where: { id: draft.id }, data: { payload: '{}', revision: { increment: 1 }, status: 'DRAFT' } })
  const staged = await db.cohortCurriculumVersion.findUniqueOrThrow({ where: { id: requestId } })
  expect(staged.manifest).toMatchObject([{ id: draft.id, revision: draft.revision, payload: { title: 'Synthetic curriculum' } }])
  expect(await db.unit.count({ where: { programId: program } })).toBe(0)
  expect(await db.programAssignment.count({ where: { programId: program } })).toBe(0)
  expect(await db.enrollment.findUnique({
    where: { userId_programId: { userId: student.id, programId: program } },
  })).toMatchObject({ cohortCurriculumVersionId: null, completedUnits: '["legacy-unit"]' })
})

pg('stage rejects wrong cohort, unreviewed or stale source and teaching-only users', async () => {
  const other = await createDraft(b)
  const waiting = await createDraft(a, 'DRAFT')
  const book = await db.book.create({ data: { programId: program, title: 'QA book', storageKey: 'test-object' } })
  const release = await db.learningMaterialMilestone.create({
    data: { programId: program, bookId: book.id, semester: 1, title: 'QA source release', dueAt: stamp,
      status: 'CONFIRMED', releasedAt: stamp, releaseCohortId: a },
  })
  const sourced = await createDraft(a, 'REVIEWED', book.id)
  await db.learningMaterialMilestone.update({ where: { id: release.id }, data: { releasedAt: null, revision: { increment: 1 } } })
  const count = await db.cohortCurriculumVersion.count({ where: { cohortId: a } })
  const input = (item: { id: string; revision: number }) => request({
    cohortId: a, planRevision: 1, requestId: crypto.randomUUID(), drafts: [{ id: item.id, revision: item.revision }],
  })
  expect((await POST(input(other))).status).toBe(409)
  expect((await POST(input(waiting))).status).toBe(409)
  expect((await POST(input(sourced))).status).toBe(409)
  actor = supervisor
  try {
    expect((await POST(input(sourced))).status).toBe(403)
  } finally { actor = admin }
  expect(await db.cohortCurriculumVersion.count({ where: { cohortId: a } })).toBe(count)
})

pg('active admin can read immutable reviewed content one unit at a time without publishing it', async () => {
  actor=admin
  const original=await createDraft(b)
  const id=crypto.randomUUID()
  const response=await POST(request({cohortId:b,planRevision:1,requestId:id,drafts:[{id:original.id,revision:original.revision}]}))
  expect(response.status).toBe(201)
  const get=(cohortId=b,draftId?:string)=>GET(new NextRequest('https://example.test/api/admin/cohort-curriculum?cohortId='+cohortId+'&versionId='+id+(draftId?'&draftId='+draftId:'')))
  const summary=await get()
  expect(summary.status).toBe(200)
  expect(summary.headers.get('cache-control')).toBe('private, no-store')
  expect(await summary.json()).toMatchObject({version:{id,activatedAt:null},units:[{id:original.id,revision:2,title:'Synthetic curriculum',semester:1}]})
  await db.cohortManualUnitDraft.update({where:{id:original.id},data:{payload:'{}',revision:{increment:1},status:'DRAFT'}})
  const detail=await get(b,original.id)
  expect(detail.status).toBe(200)
  const result=await detail.json()
  expect(result.unit).toMatchObject({title:'Synthetic curriculum',summary:'Summary',content:[{heading:'Section',body:'Sample content'}],exam:{title:'Sample assessment'}})
  expect(result.unit.exam.questions).toHaveLength(3)
  expect(result.unit.exam.questions[0]).toMatchObject({text:'Synthetic question 1',correctAnswer:'0'})
  expect(result.unit.guide).not.toHaveProperty('sourceKnowledgeIds')
  expect(result.unit).not.toHaveProperty('_sourceEvidence')
  expect(result.unit).not.toHaveProperty('requestId')
  expect((await get(a,original.id)).status).toBe(404)
  expect((await get(b,crypto.randomUUID())).status).toBe(404)
  actor=supervisor
  try{expect((await get(b,original.id)).status).toBe(403)}
  finally{actor=admin}
  await db.user.update({where:{id:admin.id},data:{status:'DISABLED'}})
  try{expect((await get(b,original.id)).status).toBe(403)}
  finally{await db.user.update({where:{id:admin.id},data:{status:'ACTIVE'}})}
  expect(await db.auditLog.count({where:{entityId:id}})).toBe(1)
  expect((await db.cohortCurriculumVersion.findUniqueOrThrow({where:{id}})).activatedAt).toBeNull()
  expect(await db.unit.count({where:{programId:program}})).toBe(0)
})
