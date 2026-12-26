import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { edition } from '@/lib/book-edition'
import { PDFDocument } from 'pdf-lib'
const url = process.env.CAMPUS_READING_ACCEPTANCE_DB
if (process.env.CAMPUS_READING_ACCEPTANCE_REQUIRED === '1' && !url) throw Error('Required dedicated QA DB missing')
if (url) {
  const u = new URL(url)
  if (u.protocol !== 'postgresql:' || u.hostname !== '127.0.0.1' || u.port !== '55489' || u.pathname !== '/academy_campus_reading' || u.search || u.hash || url !== process.env.DATABASE_URL || url !== process.env.DIRECT_URL) throw Error('Dedicated local reading DB required')
}
const pgTest = url ? test : test.skip
const raw = new PrismaClient({datasources: {db:{url:url || 'postgresql://unused@127.0.0.1:1/academy_campus_reading'}}})
const prefix='read-'+crypto.randomUUID(), pid=prefix+'-progressive', classic=prefix+'-classic'
const ids={book:pid+'-book',classic:classic+'-book',unit:pid+'-unit',privateUnit:classic+'-unit',milestone:pid+'-M',A:pid+'-A',B:pid+'-B'}
const [supervisor, first, second, outsider]=['SUPERVISOR','STUDENT','STUDENT','STUDENT'].map((role,i)=>({id:prefix+i,email:prefix+i+'@example.invalid',password:'synthetic-only',name:'QA '+i,role}))
let actorId:string|null=first.id
let duringStorage:(()=>Promise<unknown>)|undefined, afterBookList:(()=>Promise<unknown>)|undefined
let storageCalls=0
// Valid one-page PDF built from entirely synthetic bytes; marker is a PDF comment.
const fakePDF=(()=> {
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\nendstream']
  let doc='%PDF-1.4\n%SYNTHETIC-PRIVATE-PDF-BYTES\n'
  const offsets=objects.map((object,i)=>{const offset=doc.length;doc+=(i+1)+' 0 obj\n'+object+'\nendobj\n';return offset})
  const xref=doc.length
  return doc+'xref\n0 5\n0000000000 65535 f \n'+offsets.map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
})()
const db=raw.$extends({query:{book:{async findMany({args,query}){const rows=await query(args);if(afterBookList){const run=afterBookList;afterBookList=undefined;await run()}return rows}}}})
async function currentActor(){if(!actorId)return null;const user=await raw.user.findUnique({where:{id:actorId}});return user?.status==='ACTIVE'?user:null}
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({getCurrentUser:currentActor,requireUser:async()=>{const u=await currentActor();if(!u)throw Error('UNAUTHORIZED');return u}}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
const storage=await import('@/lib/storage')
mock.module('@/lib/storage',()=>({...storage,getFileStreamFromStorageOrBase64:async()=>{storageCalls++;if(duringStorage){const run=duringStorage;duringStorage=undefined;await run()}const data=new TextEncoder().encode(fakePDF);return {stream:new ReadableStream<Uint8Array>({start(c){c.enqueue(data);c.close()}}),mimeType:'application/pdf',size:data.byteLength}}}))
const {GET:download}=await import('@/app/api/books/[id]/download/route')
const {GET:file}=await import('@/app/api/books/[id]/file/route')
const {GET:unit}=await import('@/app/api/unit/route')
const {POST:library}=await import('@/app/api/campus/library/route')
const {materialKey}=await import('@/lib/campus-materials')
const req=(path:string)=>new NextRequest('https://example.invalid'+path)
const ctx=(id:string)=>({params:Promise.resolve({id})})
const direct=(id:string,range?:string)=>download(new NextRequest('https://example.invalid/api/books/'+id+'/download',{headers:range?{range}:{}}),ctx(id))
const readUnit=(id:string)=>unit(req('/api/unit?id='+id))
const publicReading=(id:string,action='read')=>library(new NextRequest('https://example.invalid/api/campus/library',{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({kind:'book',id,action})}))
const publication=materialKey('book',ids.classic)
async function setFlag(value:string){await raw.setting.upsert({where:{key:publication},create:{key:publication,value},update:{value}})}
const activeFlag=async()=> 'download:'+edition(await raw.book.findUniqueOrThrow({where:{id:ids.classic}}))
const enrollment=(userId:string,programId=pid)=>({userId_programId:{userId,programId}})
const restoreRelease=()=>raw.learningMaterialMilestone.update({where:{id:ids.milestone},data:{releasedAt:new Date()}})
async function noBytes(r:Response){expect(r.status).toBe(503);expect(r.headers.get('location')).toBeNull();expect(await r.text()).not.toContain('SYNTHETIC-PRIVATE-PDF-BYTES')}
beforeAll(async()=>{
  if(!url)return
  const [database]=await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  expect(database?.name).toBe("academy_campus_reading")
  if(await raw.user.count({where:{NOT:{email:{endsWith:"@example.invalid"}}}}))throw Error("Synthetic accounts only")
  await raw.user.createMany({data:[supervisor,first,second,outsider]})
  for(const id of [pid,classic])await raw.program.create({data:{id,slug:id,titleAr:id,description:'QA synthetic',category:'DIPLOMA',active:true}})
  await raw.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,status:'APPROVED',approvedAt:new Date(),startPolicy:'MANUAL',teachingMode:'HUMAN_LED',contentPolicy:'PROGRESSIVE',deferredEnrollmentEnabled:true,progressiveMaterialsEnabled:true}})
  for(const [i,u] of [first,second].entries()){
    const cohortId=i?ids.B:ids.A
    await raw.learningCohort.create({data:{id:cohortId,title:cohortId,programId:pid,planRevision:1,startPolicy:'MANUAL',scheduledStartAt:new Date(),status:'SCHEDULE_APPROVED',activatedAt:new Date()}})
    const row=await raw.enrollment.create({data:{userId:u.id,programId:pid,status:'ACTIVE'}})
    await raw.learningCohortMember.create({data:{cohortId,enrollmentId:row.id}})
  }
  await raw.enrollment.create({data:{userId:first.id,programId:classic,status:'EXPIRED'}})
  for(const [programId,id] of [[pid,ids.book],[classic,ids.classic]])await raw.book.create({data:{id,programId,title:'Synthetic book',fileName:'qa.pdf',storageKey:'synthetic/'+id,mimeType:'application/pdf',semester:1}})
  await raw.learningMaterialMilestone.create({data:{id:ids.milestone,programId:pid,bookId:ids.book,title:'Synthetic material',semester:1,dueAt:new Date(),status:'CONFIRMED',releasedAt:new Date(),releaseCohortId:ids.A}})
  for(const [programId,id,sourceBookId] of [[pid,ids.unit,ids.book],[classic,ids.privateUnit,ids.classic]])await raw.unit.create({data:{id,programId,sourceBookId,status:'APPROVED',order:1,semester:1,title:'QA unit',summary:'Synthetic unit summary',content:JSON.stringify([{heading:'Unit',body:'SYNTHETIC-PRIVATE-UNIT'}])}})
  await setFlag(await activeFlag())
})
beforeEach(async()=>{
  if(!url)return
  actorId=first.id;duringStorage=undefined;afterBookList=undefined;storageCalls=0
  await raw.user.update({where:{id:first.id},data:{status:'ACTIVE'}})
  await raw.enrollment.update({where:enrollment(first.id),data:{status:'ACTIVE'}})
  await restoreRelease()
  const member=await raw.enrollment.findUniqueOrThrow({where:enrollment(first.id)})
  await raw.learningCohortMember.deleteMany({where:{cohortId:ids.B,enrollmentId:member.id}})
  await raw.learningCohortMember.update({where:{cohortId_enrollmentId:{cohortId:ids.A,enrollmentId:member.id}},data:{releasedAt:null}})
  await raw.book.update({where:{id:ids.book},data:{storageKey:'synthetic/'+ids.book}})
  await setFlag(await activeFlag())
})
afterAll(async()=>{
  if(url){
    await raw.setting.deleteMany({where:{key:publication}})
    await raw.learningMaterialMilestone.deleteMany({where:{programId:pid}})
    await raw.enrollment.deleteMany({where:{programId:{in:[pid,classic]}}})
    await raw.program.deleteMany({where:{id:{in:[pid,classic]}}})
    await raw.user.deleteMany({where:{id:{in:[supervisor.id,first.id,second.id,outsider.id]}}})
  }
  await raw.$disconnect()
})
pgTest('released cohort receives the actual file bytes; other cohort, account and guest cannot',async()=>{
  const link=await file(req('/api/books/'+ids.book+'/file'),ctx(ids.book))
  expect(link.status).toBe(307)
  const result=await download(new NextRequest(link.headers.get('location')!),ctx(ids.book))
  expect(result.status).toBe(200);const bytes=await result.arrayBuffer();expect(new TextDecoder().decode(bytes)).toBe(fakePDF);expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
  expect((await readUnit(ids.unit)).status).toBe(200)
  for(const [actor,status] of [[second.id,404],[outsider.id,403],[null,401]] as const){
    actorId=actor;const before=storageCalls
    const r=await direct(ids.book);expect(r.status).toBe(status);expect(await r.text()).not.toContain('SYNTHETIC-PRIVATE-PDF-BYTES');expect(storageCalls).toBe(before)
  }
})
pgTest('expired classic enrolment retains its established reading access',async()=>{
  const r=await direct(ids.classic);expect(r.status).toBe(200);expect(await r.text()).toBe(fakePDF)
  expect((await readUnit(ids.privateUnit)).status).toBe(200)
})
pgTest('withdrawal after storage opened does not send bytes',async()=>{
  duringStorage=()=>raw.learningMaterialMilestone.update({where:{id:ids.milestone},data:{releasedAt:null}})
  await noBytes(await direct(ids.book))
  expect((await direct(ids.book)).status).toBe(404)
})
pgTest('registration returns to waiting during storage open; deny stale bytes',async()=>{
  duringStorage=()=>raw.enrollment.update({where:enrollment(first.id),data:{status:'WAITING_HUMAN_COHORT'}})
  await noBytes(await direct(ids.book))
  expect((await direct(ids.book)).status).toBe(403)
})
pgTest('replacement changes edition during storage open; deny outdated bytes',async()=>{
  duringStorage=()=>raw.book.update({where:{id:ids.book},data:{storageKey:'synthetic/replacement'}})
  await noBytes(await direct(ids.book))
})
pgTest('unit response does not disclose stale private unit after source withdrawal',async()=>{
  afterBookList=()=>raw.learningMaterialMilestone.update({where:{id:ids.milestone},data:{releasedAt:null}})
  const r=await readUnit(ids.unit)
  expect(r.status).toBe(503);expect(await r.text()).not.toContain('SYNTHETIC-PRIVATE-UNIT')
  expect((await readUnit(ids.unit)).status).toBe(403)
})
pgTest('unit response does not disclose stale unit after registration returns to waiting',async()=>{
  afterBookList=()=>raw.enrollment.update({where:enrollment(first.id),data:{status:'WAITING_HUMAN_COHORT'}})
  const r=await readUnit(ids.unit)
  expect(r.status).toBe(503);expect(await r.text()).not.toContain('SYNTHETIC-PRIVATE-UNIT')
})
pgTest('only explicit public publication grants guest read/download',async()=>{
  actorId=null
  expect((await publicReading(ids.book)).status).toBe(403)
  const r=await publicReading(ids.classic,'download');expect(r.status).toBe(200);expect(await r.text()).toBe(fakePDF)
  await setFlag('');expect((await publicReading(ids.classic)).status).toBe(403)
})
pgTest('public library withdrawal during storage open denies stale bytes and link',async()=>{
  actorId=null;duringStorage=()=>setFlag('')
  await noBytes(await publicReading(ids.classic,'download'))
  expect((await publicReading(ids.classic)).status).toBe(403)
})

pgTest('Range after withdrawal does not yield partial or full private PDF bytes',async()=>{
  duringStorage=()=>raw.learningMaterialMilestone.update({where:{id:ids.milestone},data:{releasedAt:null}})
  await noBytes(await direct(ids.book,'bytes=0-63'))
  const retry=await direct(ids.book,'bytes=64-127');expect(retry.status).toBe(404);expect(await retry.text()).not.toContain('SYNTHETIC-PRIVATE-PDF-BYTES')
})
pgTest('Range after waiting registration is denied before any PDF bytes leave',async()=>{
  duringStorage=()=>raw.enrollment.update({where:enrollment(first.id),data:{status:'WAITING_HUMAN_COHORT'}})
  await noBytes(await direct(ids.book,'bytes=0-63'))
})
pgTest('cohort transfer while file opens does not serve old cohort release',async()=>{
  const current=await raw.enrollment.findUniqueOrThrow({where:enrollment(first.id)})
  duringStorage=()=>raw.$transaction([
    raw.learningCohortMember.update({where:{cohortId_enrollmentId:{cohortId:ids.A,enrollmentId:current.id}},data:{releasedAt:new Date()}}),
    raw.learningCohortMember.create({data:{cohortId:ids.B,enrollmentId:current.id}}),
  ])
  await noBytes(await direct(ids.book,'bytes=0-63'))
  expect((await direct(ids.book)).status).toBe(404)
  await raw.learningMaterialMilestone.update({where:{id:ids.milestone},data:{releaseCohortId:ids.B}})
  try{const r=await direct(ids.book);expect(r.status).toBe(200);expect(await r.text()).toBe(fakePDF)}
  finally{await raw.learningMaterialMilestone.update({where:{id:ids.milestone},data:{releaseCohortId:ids.A}})}
})

pgTest('account suspended during storage open cannot receive the private PDF',async()=>{
  duringStorage=()=>raw.user.update({where:{id:first.id},data:{status:'SUSPENDED'}})
  await noBytes(await direct(ids.book))
  expect((await direct(ids.book)).status).toBe(401)
})
pgTest('read-only and members-only publication modes preserve their established rights',async()=>{
  actorId=null
  const fingerprint=edition(await raw.book.findUniqueOrThrow({where:{id:ids.classic}}))
  await setFlag('read:'+fingerprint)
  const r=await publicReading(ids.classic);expect(r.status).toBe(200);expect(await r.text()).toBe(fakePDF)
  expect((await publicReading(ids.classic,'download')).status).toBe(403)
  await setFlag('members:'+fingerprint)
  const before=storageCalls;expect((await publicReading(ids.classic)).status).toBe(403);expect(storageCalls).toBe(before)
})
