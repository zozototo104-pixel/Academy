import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url = process.env.FLEXIBLE_LEARNING_TEST_DB
if (url && (new URL(url).hostname !== '127.0.0.1' || new URL(url).pathname !== '/flexible_ci'))
  throw new Error('Dedicated local flexible_ci database required')
const pg = url ? test : test.skip
const db = new PrismaClient({ datasources: { db: { url: url || 'postgresql://unused@127.0.0.1:1/flexible_ci' } } })
const p = 'source-' + crypto.randomUUID()
const admin = { id: p + '-admin', name: 'Test administrator', role: 'ADMIN' }
const link = 'https://books.google.com/books?id=synthetic'
let rejectAudit = false
let loseCommitReply = false
const stagedKeys: string[] = [], deletedKeys: string[] = [], completedBookAudits: string[] = []
let afterStage: (() => Promise<void>) | null = null
const routeDb = db.$extends({ query: { auditLog: { async createMany({ args, query }) {
  if (rejectAudit) throw new Error('synthetic unavailable audit')
  return query(args)
} } } })
const routeClient = new Proxy(routeDb, { get(target, key, receiver) {
  if (key !== '$transaction') return Reflect.get(target, key, receiver)
  return async (...args: Parameters<typeof target.$transaction>) => {
    const result = await target.$transaction(...args)
    if (loseCommitReply) throw new Error('synthetic acknowledgement lost after commit')
    return result
  }
} })
mock.module('@/lib/db', () => ({ db: routeClient }))
mock.module('@/lib/auth', () => ({ requireAdmin: async () => admin, requireUser: async () => admin }))
mock.module('@/lib/rate-limit', () => ({ enforceApiRateLimit: () => null }))
mock.module('@/lib/notify', () => ({ audit: async (_actor: unknown, action: string, entity: string, id: string) => {
  if (action === 'UPLOAD_BOOK_FILE_CHUNKED' && entity === 'Book') completedBookAudits.push(id)
}, notify: async () => {}, notifyProgramNeedsQualityApproval: async () => {} }))
mock.module('@/lib/learning-notices', () => ({ notifyLearningStaff: async () => {} }))
mock.module('node:dns/promises', () => ({ lookup: async () => [{ address: '192.0.2.7' }] }))
mock.module('@/lib/document-extract', () => ({ extractDocumentText: async () => { throw new Error('No external source allowed') } }))
mock.module('@/lib/storage', () => ({
  isPrivateIp: () => false, deleteStoredFile: async (key: string) => { deletedKeys.push(key); return true }, storageErrorMessage: String,
  storeFileBuffer: async () => {
    if (afterStage) await afterStage()
    const key = 'books/' + p + '/' + crypto.randomUUID(); stagedKeys.push(key)
    return { key, provider: 'local', url: null }
  },
}))
const books = await import('../../src/app/api/admin/books/route')
const chunk = await import('../../src/app/api/admin/books/upload-chunk/route')
const materials = await import('../../src/app/api/learning-materials/route')
const request = (path: string, body: unknown, method = 'POST') => new NextRequest('http://localhost' + path, { method, body: JSON.stringify(body) })
const act = (materialId: string, action: string, revision: number, extra: Record<string, unknown> = {}) =>
  materials.PATCH(request('/api/learning-materials', { materialId, action, revision, ...extra }, 'PATCH'))
beforeAll(async () => {
  if (!url) return
  await db.user.create({ data: { ...admin, email: p+'@example.test', password: 'test' } })
  await db.program.create({ data: { id: p, slug: p, titleAr: p, description: 'test', category: 'DIPLOMA' } })
  await db.programLearningPlan.create({ data: { programId: p, supervisorId: admin.id, status: 'APPROVED', approvedAt:new Date(), progressiveMaterialsEnabled: true } })
  await db.learningCohort.create({ data: { id: p+'-A', programId: p, title: 'QA A', planRevision: 1, startPolicy: 'MANUAL' } })
})
afterAll(async () => {
  if (url) {
    await db.auditLog.deleteMany({ where: { actorId: admin.id } })
    await db.program.deleteMany({ where: { id: p } })
    await db.user.deleteMany({ where: { id: admin.id } })
  }
  await db.$disconnect()
})
for (const mode of ['file','chunk','link','unchanged'] as const) pg('book replacement '+mode+' respects the confirmed revision and audience', async () => {
  const id = p+'-'+mode, materialId = id+'-m'
  await db.book.create({ data: { id, programId:p, semester:1, title:'test', storageKey:'books/'+id+'/old', link } })
  const previousRelease = new Date('2025-01-01T00:00:00Z')
  await db.learningMaterialMilestone.createMany({ data: [
    { id:materialId, programId:p, title:'published', semester:1, dueAt:new Date(), bookId:id,
      status:'CONFIRMED', revision:7, releaseCohortId:p+'-A', releasedAt:previousRelease },
    { id:materialId+'-unpublished', programId:p, title:'confirmed only', semester:1, dueAt:new Date(), bookId:id,status:'CONFIRMED',revision:3 },
    { id:materialId+'-expected', programId:p, title:'awaiting different book', semester:1, dueAt:new Date(), status:'EXPECTED', revision:1 },
  ] })
  const bytes = Buffer.from('%PDF-1.4\nsynthetic source\n%%EOF')
  let res: Response
  if (mode === 'chunk') {
    const uploadId = id+'-upload'
    for (const [index, data] of [bytes.subarray(0,10), bytes.subarray(10)].entries())
      expect((await chunk.POST(request('/api/admin/books/upload-chunk', { bookId:id, uploadId, index, total:2, size:bytes.length, chunk:data.toString('base64'), fileName:'qa.pdf', mimeType:'application/pdf' }))).status).toBe(200)
    res = await chunk.POST(request('/api/admin/books/upload-chunk',{bookId:id,uploadId,action:'complete'}))
  } else {
    const form = new FormData()
    form.set('bookId',id)
    if (mode === 'file') form.set('file',new File([new Uint8Array(bytes)],'qa.pdf',{type:'application/pdf'}))
    else form.set('link',mode==='link'?link+'-new':link)
    res = await books.PATCH(new NextRequest('http://localhost/api/admin/books',{method:'PATCH',body:form}))
  }
  expect(res.status).toBe(200)
  const find = (key: string) => db.learningMaterialMilestone.findUniqueOrThrow({where:{id:key}})
  const actual = await find(materialId)
  expect((await find(materialId+'-expected')).revision).toBe(1)
  const history = await db.auditLog.findMany({where:{entityId:materialId,action:'LEARNING_MATERIAL_UPDATED'}})
  const book = await db.book.findUniqueOrThrow({where:{id}})
  if (mode === 'unchanged') {
    expect(actual).toMatchObject({status:'CONFIRMED',revision:7,releaseCohortId:p+'-A',releasedAt:previousRelease})
    expect(history).toHaveLength(0)
    return
  }
  if (mode === 'link') expect(book.link).toBe(link+'-new')
  else expect(book.storageKey).not.toBe('books/'+id+'/old')
  expect(actual).toMatchObject({status:'RECEIVED',revision:8,releasedAt:null,releaseCohortId:null})
  expect(await find(materialId+'-unpublished')).toMatchObject({status:'RECEIVED',revision:4})
  expect(history).toHaveLength(1)
  expect(JSON.parse(history[0].details!)).toMatchObject({action:'bookSourceReplaced',before:{status:'CONFIRMED',revision:7,releaseCohortId:p+'-A',releasedAt:previousRelease.toISOString()}})
  expect((await act(materialId,'confirm',7)).status).toBe(409)
  expect((await act(materialId,'release',8,{cohortId:p+'-A'})).status).toBe(403)
  expect((await act(materialId,'confirm',8)).status).toBe(200)
  expect((await find(materialId)).releasedAt).toBeNull()
  expect((await act(materialId,'release',9)).status).toBe(400)
  expect((await act(materialId,'release',9,{cohortId:p+'-A'})).status).toBe(200)
  expect(await find(materialId)).toMatchObject({status:'CONFIRMED',revision:10,releaseCohortId:p+'-A'})
})


// These simulate normal competing admin work or a persistence failure, on the
// same isolated PostgreSQL database. No live storage, real deliveries or users.
for (const mode of ['auditFailure', 'concurrentSource', 'linkedUnit', 'traditional'] as const)
  pg('source update preserves prior state on '+mode, async () => {
    const id = p+'-'+mode, materialId = id+'-m', original = 'books/'+id+'/original'
    await db.book.create({data:{id,programId:p,title:'test',semester:1,storageKey:original}})
    if (mode!=='traditional') await db.learningMaterialMilestone.create({data:{
      id:materialId,programId:p,bookId:id,title:'test',semester:1,dueAt:new Date(),
      status:'CONFIRMED',revision:3,releasedAt:new Date(),releaseCohortId:p+'-A',
    }})
    if (mode==='linkedUnit') await db.unit.create({data:{programId:p,order:1,title:'test',content:'[]',sourceBookId:id}})
    if (mode==='concurrentSource') afterStage=async () => {
      // Simulate a separate accepted source write before this transaction starts.
      await db.book.update({where:{id},data:{storageKey:original+'-updated'}})
    }
    const form=new FormData()
    form.set('bookId',id)
    form.set('file',new File(['%PDF-1.4\nfixture\n%%EOF'],'test.pdf',{type:'application/pdf'}))
    try {
      rejectAudit=mode==='auditFailure'
      const res=await books.PATCH(new NextRequest('http://localhost/api/admin/books',{method:'PATCH',body:form}))
      if (mode==='traditional') {
        expect(res.status).toBe(200)
        expect((await db.book.findUniqueOrThrow({where:{id}})).storageKey).not.toBe(original)
        expect(await db.learningMaterialMilestone.count({where:{bookId:id}})).toBe(0)
      } else {
        expect(res.status).toBe(mode==='auditFailure'?500:409)
        expect((await db.book.findUniqueOrThrow({where:{id}})).storageKey).toBe(mode==='concurrentSource'?original+'-updated':original)
        expect(await db.learningMaterialMilestone.findUniqueOrThrow({where:{id:materialId}})).toMatchObject({
          status:'CONFIRMED',revision:3,releaseCohortId:p+'-A',
        })
        expect(await db.auditLog.count({where:{entityId:materialId}})).toBe(0)
      }
    } finally { afterStage=null; rejectAudit=false }
  })

for (const mode of ['file','chunk'] as const) for (const outcome of ['rollback','lostReply'] as const)
  pg('staged '+mode+' object: '+outcome, async () => {
    const id=p+'-'+mode+'-'+outcome, prior='books/'+id+'/prior', materialId=id+'-material'
    await db.book.create({data:{id,programId:p,title:'test',semester:1,storageKey:prior}})
    await db.learningMaterialMilestone.create({data:{id:materialId,programId:p,bookId:id,title:'test',
      semester:1,dueAt:new Date(),status:'CONFIRMED',revision:7,releasedAt:new Date(),releaseCohortId:p+'-A'}})
    const bytes=Buffer.from('%PDF-1.4\nfixture\n%%EOF')
    const uploadId=id+'-u'
    if (mode==='chunk') expect((await chunk.POST(request('/api/admin/books/upload-chunk',{bookId:id,uploadId,total:1,
      index:0,size:bytes.length,chunk:bytes.toString('base64'),fileName:'test.pdf',mimeType:'application/pdf'}))).status).toBe(200)
    const form=new FormData(); form.set('bookId',id)
    form.set('file',new File([new Uint8Array(bytes)],'test.pdf',{type:'application/pdf'}))
    const stagedBefore=stagedKeys.length, deletedBefore=deletedKeys.length
    try {
      rejectAudit=outcome==='rollback'; loseCommitReply=outcome==='lostReply'
      const res=mode==='chunk' ? await chunk.POST(request('/api/admin/books/upload-chunk',{bookId:id,uploadId,action:'complete'}))
        : await books.PATCH(new NextRequest('http://localhost/api/admin/books',{method:'PATCH',body:form}))
      expect(res.status).toBe(500)
    } finally { rejectAudit=false; loseCommitReply=false }
    const staged=stagedKeys.slice(stagedBefore)
    expect(staged).toHaveLength(1)
    expect(staged[0]).not.toBe(prior)
    expect(deletedKeys.slice(deletedBefore)).toEqual(outcome==='rollback'?staged:[])
    expect((await db.book.findUniqueOrThrow({where:{id}})).storageKey).toBe(outcome==='rollback'?prior:staged[0])
    expect(await db.learningMaterialMilestone.findUniqueOrThrow({where:{id:materialId}})).toMatchObject(
      outcome==='rollback'?{status:'CONFIRMED',revision:7,releaseCohortId:p+'-A'}:{status:'RECEIVED',revision:8,releasedAt:null,releaseCohortId:null})
    expect(await db.auditLog.count({where:{entityId:materialId}})).toBe(outcome==='rollback'?0:1)
  })

for (const timing of ['already-linked', 'linked-during-staging'] as const)
  pg(`chunked completion rejects a book linked to a unit (${timing})`, async () => {
    const id=p+'-guard-'+timing, materialId=id+'-m', prior='books/'+id+'/prior', uploadId=id+'-upload'
    const releasedAt=new Date('2026-01-01T00:00:00Z')
    await db.book.create({data:{id,programId:p,title:'Existing source',semester:1,storageKey:prior,link}})
    await db.learningMaterialMilestone.create({data:{id:materialId,programId:p,bookId:id,title:'Published material',
      semester:1,dueAt:new Date(),status:'CONFIRMED',revision:7,releasedAt,releaseCohortId:p+'-A'}})
    const addUnit=async () => {
      await db.unit.create({data:{programId:p,order:1,title:'Existing unit',content:'[]',sourceBookId:id}})
    }
    const bytes=Buffer.from('%PDF-1.4\nfixture\n%%EOF')
    const route='/api/admin/books/upload-chunk'
    expect((await chunk.POST(request(route,{bookId:id,uploadId,index:0,total:1,size:bytes.length,
      chunk:bytes.toString('base64'),fileName:'replacement.pdf',mimeType:'application/pdf'}))).status).toBe(200)
    const stagedBefore=stagedKeys.length, deletedBefore=deletedKeys.length
    if (timing==='already-linked') await addUnit()
    else afterStage=addUnit
    try {
      const response=await chunk.POST(request(route,{bookId:id,uploadId,action:'complete'}))
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({error:'الكتاب مربوط بوحدات'})
    } finally { afterStage=null }
    expect(await db.book.findUniqueOrThrow({where:{id}})).toMatchObject({storageKey:prior,link})
    expect(await db.learningMaterialMilestone.findUniqueOrThrow({where:{id:materialId}})).toMatchObject({
      bookId:id,status:'CONFIRMED',revision:7,releaseCohortId:p+'-A',releasedAt,
    })
    expect(await db.unit.count({where:{sourceBookId:id}})).toBe(1)
    expect(await db.auditLog.count({where:{entityId:{in:[id,materialId]}}})).toBe(0)
    expect(completedBookAudits).not.toContain(id)
    const staged=stagedKeys.slice(stagedBefore)
    expect(staged).toHaveLength(timing==='already-linked'?0:1)
    expect(staged).not.toContain(prior)
    expect(deletedKeys.slice(deletedBefore)).toEqual(staged)
  })
