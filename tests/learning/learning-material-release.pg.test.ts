import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const databaseUrl = process.env.FLEXIBLE_LEARNING_TEST_DB
if (databaseUrl) {
  const url = new URL(databaseUrl)
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/flexible_ci') throw Error('Dedicated local flexible_ci database required')
}
const pgTest = databaseUrl ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: databaseUrl || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const prefix = 'release-' + crypto.randomUUID()
const pid = prefix + '-program', classic = prefix + '-classic'
const users = ['ADMIN', 'SUPERVISOR', 'STUDENT', 'STUDENT', 'STUDENT'].map((role, i) => ({ role, id: prefix+i, name: 'QA '+i, email: prefix+i+'@example.test', password: 'test-only' }))
const [admin, supervisor, first, second, outsider] = users
let actor = admin
mock.module('@/lib/db', () => ({ db }))
mock.module('@/lib/bootstrap', () => ({ ensureCoreSeed: async () => {} }))
mock.module('@/lib/auth', () => ({ requireUser: async () => actor, getCurrentUser: async () => actor }))
const plans = await import('../../src/app/api/learning-plans/route')
const materials = await import('../../src/app/api/learning-materials/route')
const catalog = await import('../../src/app/api/programs/route')
const file = await import('../../src/app/api/books/[id]/file/route')
const download = await import('../../src/app/api/books/[id]/download/route')
const bookId = pid+'-book', cohortId = pid+'-A'
const request = (path: string) => new NextRequest('https://example.test'+path)
const context = (id: string) => ({ params: Promise.resolve({ id }) })
const deferred = (programId: string, revision: number, enabled: boolean) => plans.PATCH(
  new NextRequest('https://example.test/api/learning-plans', {
    method: 'PATCH', body: JSON.stringify({ programId, revision, action: 'deferred', enabled }),
  }),
)
async function books(programId = pid) {
  const res = await catalog.GET(request('/api/programs?detail='+programId))
  expect(res.status).toBe(200)
  return (await res.json()).program.books.map((b: { id: string }) => b.id)
}
async function checkFile(id: string, expected: number) {
  const redirect = await file.GET(request('/api/books/'+id+'/file'), context(id))
  expect(redirect.status).toBe(307)
  const result = await download.GET(new NextRequest(redirect.headers.get('location')!), context(id))
  expect(result.status).toBe(expected)
  if (expected === 302) expect(result.headers.get('location')).toBe('https://example.test/reading')
  else expect(result.headers.get('location')).toBeNull()
}
beforeAll(async () => {
  if (!databaseUrl) return
  await db.user.createMany({ data: users })
  for (const id of [pid, classic]) {
    await db.program.create({ data: { id, slug:id, titleAr:id, description:'QA', category:'DIPLOMA', active:true } })
    await db.book.create({ data: { id:id+'-book', programId:id, title:'QA text', semester:1, link:'https://example.test/reading' } })
  }
  await db.programLearningPlan.create({ data: { programId:pid, supervisorId:supervisor.id, status:'APPROVED', approvedAt:new Date(), startPolicy:'MANUAL', teachingMode:'HUMAN_LED', contentPolicy:'PROGRESSIVE', deferredEnrollmentEnabled:true, progressiveMaterialsEnabled:true } })
  for (const [index, student] of [first, second].entries()) {
    const cohort = await db.learningCohort.create({data:{id:index===0?cohortId:pid+'-B',title:'QA '+index,programId:pid,planRevision:1,startPolicy:'MANUAL',scheduledStartAt:new Date(),status:'SCHEDULE_APPROVED',activatedAt:new Date()}})
    const enrollment = await db.enrollment.create({data:{userId:student.id,programId:pid,status:'ACTIVE'}})
    await db.learningCohortMember.create({data:{enrollmentId:enrollment.id,cohortId:cohort.id}})
  }
  await db.enrollment.create({data:{userId:first.id,programId:classic,status:'ACTIVE'}})
})
afterAll(async () => {
  if (databaseUrl) {
    await db.auditLog.deleteMany({where:{entityId:{in:[prefix,pid,classic]}}})
    await db.notification.deleteMany({where:{userId:{in:users.map(u=>u.id)}}})
    await db.learningMaterialMilestone.deleteMany({where:{programId:pid}})
    await db.enrollment.deleteMany({where:{programId:{in:[pid,classic]}}})
    await db.book.deleteMany({where:{programId:{in:[pid,classic]}}})
    await db.program.deleteMany({where:{id:{in:[pid,classic]}}})
    await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await db.$disconnect()
})
pgTest('receipt, confirmation and release have independent effects on catalog and both file URLs', async () => {
  await db.learningMaterialMilestone.create({data:{id:prefix,title:'QA material',programId:pid,semester:1,dueAt:new Date()}})
  function patch(action:string, revision:number, extra:Record<string,unknown>={}) {
    return materials.PATCH(new NextRequest('https://example.test/api/learning-materials',{method:'PATCH',body:JSON.stringify({action,materialId:prefix,revision,...extra})}))
  }
  actor=supervisor
  expect((await patch('receive',1,{bookId})).status).toBe(200)
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=admin
  expect((await patch('confirm',2)).status).toBe(200)
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=supervisor
  expect((await patch('release',3,{cohortId})).status).toBe(403)
  actor=admin
  expect((await patch('release',3,{cohortId:'missing'})).status).toBe(400)
  expect((await patch('release',3,{cohortId})).status).toBe(200)
  actor=first
  expect(await books()).toEqual([bookId])
  await checkFile(bookId,302)
  expect(await books(classic)).toEqual([classic+'-book'])
  await checkFile(classic+'-book',302)
  for (const other of [second,outsider]) {
    actor=other
    expect(await books()).toEqual([])
    await checkFile(bookId,other===second?404:403)
  }
  actor=admin
  expect((await patch('withdraw',4)).status).toBe(200)
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=admin
  // There is no current release, but the cohort has already started.
  expect((await deferred(pid,1,false)).status).toBe(200)
  expect(await db.programLearningPlan.findUniqueOrThrow({where:{programId:pid},select:{deferredEnrollmentEnabled:true,progressiveMaterialsEnabled:true}}))
    .toEqual({deferredEnrollmentEnabled:false,progressiveMaterialsEnabled:true})
  actor=first
  expect(await books()).toEqual([])
  await checkFile(bookId,404)
  actor=admin
  expect((await patch('release',5,{cohortId:null})).status).toBe(200)
  actor=second
  expect(await books()).toEqual([bookId])
  await checkFile(bookId,302)
})

pgTest('turning off unused deferred enrollment restores the ordinary catalog and file access', async () => {
  await db.programLearningPlan.create({data:{
    programId:classic, supervisorId:supervisor.id, status:'APPROVED',
    approvedAt:new Date(), startPolicy:'MANUAL', teachingMode:'HUMAN_LED', contentPolicy:'PROGRESSIVE',
  }})
  actor=first
  expect(await books(classic)).toEqual([classic+'-book'])
  actor=admin
  expect((await deferred(classic,1,true)).status).toBe(200)
  actor=first
  expect(await books(classic)).toEqual([])
  await checkFile(classic+'-book',404)
  actor=admin
  expect((await deferred(classic,2,false)).status).toBe(200)
  expect(await db.programLearningPlan.findUniqueOrThrow({where:{programId:classic},select:{deferredEnrollmentEnabled:true,progressiveMaterialsEnabled:true}}))
    .toEqual({deferredEnrollmentEnabled:false,progressiveMaterialsEnabled:false})
  actor=first
  expect(await books(classic)).toEqual([classic+'-book'])
  await checkFile(classic+'-book',302)
})
