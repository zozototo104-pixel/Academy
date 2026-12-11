import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

// This suite never connects to the application or preview database.
const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url) {
  const u = new URL(url)
  if (u.hostname !== '127.0.0.1' || u.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
}
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const p = 'draft-source-' + crypto.randomUUID(), plain = p + '-plain'
const cohort = p + '-co', other = p + '-other', plainC = p + '-plain-co'
const admin = { id: p + '-admin', role: 'ADMIN', name: 'Test administrator' }
const teacher = { id: p + '-author', role: 'SUPERVISOR', name: 'Test author' }
let actor = teacher
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor }))
const route = await import('../../src/app/api/supervisor/cohort-unit-drafts/route')

const input = (sourceBookId: string | null, cohortId = cohort, programId = p) => ({
  programId, cohortId, planRevision: 1, requestId: crypto.randomUUID(), title: 'Synthetic lesson', summary: 'Summary',
  semester: 1, sourceBookId, objectives: ['Explain'], content: [{ heading: 'A', body: 'Explain A.' }],
  guide: { title: 'Guide', overview: 'Overview', objectives: ['Explain'], keyTerms: ['A'],
    sections: [{ title: 'A', summary: 'B', outcomes: ['Explain A'] }], activities: ['Practice'], discussionQuestions: ['Why?'], sourceKnowledgeIds: [] },
  exam: { title: 'Quiz', passScore: 60, questions: [1, 2, 3].map(i => ({
    type: 'MCQ', text: 'Question ' + i, options: ['A', 'B'], correctAnswer: '0', points: 10,
  })) }, reviewedExam: true, acknowledgeCohort: true,
})
const req = (method: string, data: unknown) => new NextRequest('http://localhost/api/supervisor/cohort-unit-drafts', {
  method, body: JSON.stringify(data), headers: { 'content-type': 'application/json' },
})
const save = (data: unknown) => { actor = teacher; return route.POST(req('POST', data)) }
const review = (id: string, revision = 1, action: 'review' | 'return' = 'review', cohortId = cohort) => {
  actor = admin
  return route.PATCH(req('PATCH', { cohortId, unitId: id, expectedRevision: String(revision), action, note: action === 'return' ? 'Check the source' : '' }))
}
const draft = (id: string) => db.cohortManualUnitDraft.findUniqueOrThrow({ where: { id } })
const trail = (id: string) => db.auditLog.findMany({ where: { entity: 'CohortManualUnitDraft', entityId: id }, orderBy: { createdAt: 'asc' } })
const book = (programId = p, semester: number | null = null) => db.book.create({ data: {
  programId, semester, title: 'Test book', storageKey: 'qa-key-' + crypto.randomUUID(),
} })
const release = (id: string, audience: string | null = cohort, semester = 1) => db.learningMaterialMilestone.create({ data: {
  programId: p, title: 'Test delivery', semester, dueAt: new Date(), bookId: id, status: 'CONFIRMED', releasedAt: new Date(), releaseCohortId: audience,
} })
beforeAll(async () => {
  if (!url) return
  await db.user.createMany({ data: [teacher, admin].map(a => ({ ...a, password: 'test-only', email: a.id + '@example.test' })) })
  await db.program.createMany({ data: [p, plain].map(id => ({ id, slug: id, titleAr: id, description: 'QA', category: 'DIPLOMA', semestersCount: 2 })) })
  for (const id of [p, plain]) await db.programLearningPlan.create({ data: {
    programId: id, supervisorId: teacher.id, progressiveMaterialsEnabled: id === p, teachingMode: 'HUMAN_LED', status: 'APPROVED', approvedAt: new Date(),
  } })
  for (const id of [cohort, other, plainC]) await db.learningCohort.create({ data: {
    id, title: id, programId: id === plainC ? plain : p, planRevision: 1, startPolicy: 'MANUAL',
  } })
})
afterAll(async () => {
  if (url) {
    await db.auditLog.deleteMany({ where: { actorId: { in: [admin.id, teacher.id] } } })
    await db.cohortCurriculumVersion.deleteMany({where:{cohortId:{in:[cohort,other,plainC]}}})
    await db.cohortManualUnitDraft.deleteMany({ where: { cohortId: { in: [cohort, other, plainC] } } })
    await db.learningMaterialMilestone.deleteMany({ where: { programId: p } })
    await db.program.deleteMany({ where: { id: { in: [p, plain] } } })
    await db.user.deleteMany({ where: { id: { in: [admin.id, teacher.id] } } })
  }
  await db.$disconnect()
})

pg('approved release: server evidence, exact retry and positive review; no publication', async () => {
  const b = await book(), m = await release(b.id, null), pkg = input(b.id)
  const saved = await save({ ...pkg, _sourceEvidence: { version: 0 } })
  expect(saved.status).toBe(200)
  expect((await saved.json()).unit._sourceEvidence).toBeUndefined()
  const evidence = JSON.parse((await draft(pkg.requestId)).payload)._sourceEvidence
  expect(evidence).toMatchObject({ cohortId: cohort, programId: p, bookId: b.id, semester: 1, release: { id: m.id, revision: 1, audience: null } })
  expect(evidence.sourceHash).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.stringify(evidence)).not.toContain(b.storageKey!)
  await release(b.id) // A new, more specific release must not displace a still-valid witness on retry/review.
  expect((await save(pkg)).status).toBe(200)
  expect(await trail(pkg.requestId)).toHaveLength(1)
  expect((await review(pkg.requestId)).status).toBe(200)
  expect((await draft(pkg.requestId)).status).toBe('REVIEWED')
  expect(await trail(pkg.requestId)).toHaveLength(2)
  expect(await db.unit.count({ where: { programId: p } })).toBe(0)
})
pg('no cross-semester, cross-cohort, unreleased or other-program source at save', async () => {
  const b = await book()
  await release(b.id, other)
  await release(b.id, cohort, 2)
  const pkg = input(b.id)
  expect((await save(pkg)).status).toBe(400)
  expect((await save(input((await book(plain)).id))).status).toBe(400)
  const wrongSemester = await book(p, 2)
  await release(wrongSemester.id)
  expect((await save(input(wrongSemester.id))).status).toBe(400)
  expect(await db.cohortManualUnitDraft.count({ where: { id: pkg.requestId } })).toBe(0)
  expect(await trail(pkg.requestId)).toHaveLength(0)
})
pg('withdrawal and re-release never bless a prior revision; return and explicit resave preserve the audit trail', async () => {
  const b = await book(), m = await release(b.id), pkg = input(b.id)
  expect((await save(pkg)).status).toBe(200)
  const before = await draft(pkg.requestId)
  await db.learningMaterialMilestone.update({ where: { id: m.id }, data: { releasedAt: null, releaseCohortId: null, revision: { increment: 1 } } })
  expect((await review(pkg.requestId)).status).toBe(409)
  expect(await draft(pkg.requestId)).toEqual(before)
  expect((await review(pkg.requestId, 1, 'return')).status).toBe(200)
  expect((await draft(pkg.requestId)).reviewNote).toBe('Check the source')
  await db.learningMaterialMilestone.update({ where: { id: m.id }, data: { releasedAt: new Date(), releaseCohortId: cohort, revision: { increment: 1 } } })
  expect((await review(pkg.requestId, 2)).status).toBe(409)
  expect((await save(pkg)).status).toBe(409)
  expect(await trail(pkg.requestId)).toHaveLength(2)
  expect((await save({ ...pkg, unitId: pkg.requestId, expectedRevision: '2' })).status).toBe(200)
  expect((await review(pkg.requestId, 3)).status).toBe(200)
  const logs = await trail(pkg.requestId)
  expect(logs.map(l => l.action)).toEqual(['COHORT_UNIT_DRAFT_CREATED','COHORT_UNIT_DRAFT_RETURNED','COHORT_UNIT_DRAFT_UPDATED','COHORT_UNIT_DRAFT_REVIEWED'])
  expect(JSON.parse(logs[0].details!).sourceEvidence.release.revision).toBe(1)
  expect(JSON.parse(logs[2].details!).sourceEvidence.release.revision).toBe(3)
})
pg('an alternate release for the same book cannot silently replace the bound milestone', async () => {
  const b = await book(), m = await release(b.id), pkg = input(b.id)
  expect((await save(pkg)).status).toBe(200)
  await release(b.id)
  await db.learningMaterialMilestone.update({ where: { id: m.id }, data: { releaseCohortId: other } })
  expect((await review(pkg.requestId)).status).toBe(409)
  expect((await draft(pkg.requestId)).revision).toBe(1)
})
pg('non-progressive book must retain its source; optional bookless and old unsourced packages work', async () => {
  const b = await book(plain), pkg = input(b.id, plainC, plain)
  expect((await save(pkg)).status).toBe(200)
  expect((await review(pkg.requestId, 1, 'review', plainC)).status).toBe(200)
  await db.book.update({ where: { id: b.id }, data: { storageKey: 'different-test-source' } })
  const last = await draft(pkg.requestId)
  expect((await review(pkg.requestId, 2, 'review', plainC)).status).toBe(409)
  expect(await draft(pkg.requestId)).toEqual(last)
  const manual = input(null)
  expect((await save(manual)).status).toBe(200)
  expect(JSON.parse((await draft(manual.requestId)).payload)._sourceEvidence).toBeUndefined()
  expect((await review(manual.requestId)).status).toBe(200)
})
pg('legacy sourced draft requires a deliberate save, not a backdated positive review', async () => {
  const b = await book(), pkg = input(b.id)
  await release(b.id)
  await db.cohortManualUnitDraft.create({ data: { id: pkg.requestId, cohortId: cohort, planRevision: 1, createdById: teacher.id, updatedById: teacher.id, payload: JSON.stringify(pkg) } })
  expect((await review(pkg.requestId)).status).toBe(409)
  expect(await trail(pkg.requestId)).toHaveLength(0)
  expect((await save({ ...pkg, unitId: pkg.requestId, expectedRevision: '1' })).status).toBe(200)
  expect((await review(pkg.requestId, 2)).status).toBe(200)
})
pg('review blocked behind an in-flight withdrawal cannot commit stale evidence', async () => {
  const b = await book(), m = await release(b.id), pkg = input(b.id)
  expect((await save(pkg)).status).toBe(200)
  let readied!: (pid: number) => void, proceed!: () => void
  const ready = new Promise<number>(r => { readied = r }), gate = new Promise<void>(r => { proceed = r })
  const writer = db.$transaction(async tx => {
    const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
    await tx.learningMaterialMilestone.update({ where: { id: m.id }, data: { releasedAt: null, revision: { increment: 1 } } })
    readied(row.pid)
    await gate
  }, { timeout: 15000 })
  const pid = await ready, result = review(pkg.requestId)
  let blocked = false
  try {
    for (let i = 0; i < 120 && !blocked; i++) {
      const [r] = await db.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
      ) AS waiting`
      blocked = r.waiting
      if (!blocked) await new Promise(r => setTimeout(r, 25))
    }
  } finally { proceed(); await writer }
  expect((await result).status).toBe(409)
  expect(blocked).toBe(true)
  expect((await draft(pkg.requestId)).revision).toBe(1)
  expect(await trail(pkg.requestId)).toHaveLength(1)
}, 20000)

pg('saved curriculum history is metadata-only, limited and scoped to active administrators and the selected cohort', async () => {
  const stamp=new Date('2026-01-01T12:00:00.000Z')
  const make=(cohortId:string,revision:number,planRevision=1)=>({id:crypto.randomUUID(),cohortId,revision,planRevision,createdById:admin.id,
    manifest:[{title:'INTERNAL_TEST_MANIFEST'}],createdAt:stamp,activatedAt:revision===4?stamp:null})
  await db.cohortCurriculumVersion.createMany({data:[...Array.from({length:12},(_,i)=>make(cohort,i+1,1)),make(other,1,2)]})
  const history=async(id:string)=>route.GET(new NextRequest('http://localhost/api/supervisor/cohort-unit-drafts?cohortId='+id))
  actor=admin
  const first=await history(cohort)
  expect(first.status).toBe(200)
  expect(first.headers.get('cache-control')).toBe('private, no-store')
  const list=(await first.json()).curriculumVersions
  expect(list).toHaveLength(10)
  expect(list.map((x:{revision:number})=>x.revision)).toEqual([12,11,10,9,8,7,6,5,4,3])
  expect(list.find((x:{revision:number})=>x.revision===4)).toMatchObject({planRevision:1,createdAt:stamp.toISOString(),activatedAt:stamp.toISOString()})
  expect(JSON.stringify(list)).not.toContain('INTERNAL_TEST_MANIFEST')
  expect(JSON.stringify(list)).not.toContain('createdById')
  expect((await (await history(other)).json()).curriculumVersions).toMatchObject([{revision:1,planRevision:2}])
  actor=teacher
  const teaching=await history(cohort)
  expect(teaching.status).toBe(200)
  expect(await teaching.json()).not.toHaveProperty('curriculumVersions')
  actor=admin
  await db.user.update({where:{id:admin.id},data:{status:'DISABLED'}})
  try{expect((await history(cohort)).status).toBe(403)}
  finally{await db.user.update({where:{id:admin.id},data:{status:'ACTIVE'}})}
  const firstAgain=await history(cohort)
  expect((await firstAgain.json()).curriculumVersions).toEqual(list)
  expect(await db.cohortCurriculumVersion.count({where:{cohortId:cohort}})).toBe(12)
})
