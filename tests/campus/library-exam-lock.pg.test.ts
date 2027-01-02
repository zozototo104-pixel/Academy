import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { PDFDocument } from 'pdf-lib'

const url=process.env.CAMPUS_LIBRARY_ACCEPTANCE_DB
const parsed=url?new URL(url):null
if(url && (parsed?.protocol!=='postgresql:'||parsed.hostname!=='127.0.0.1'||parsed.port!=='55495'||parsed.pathname!=='/academy_campus_library'||parsed.search||parsed.hash||process.env.DATABASE_URL!==url||process.env.DIRECT_URL!==url)) throw Error('Disposable campus library PostgreSQL only')
const required=process.env.CAMPUS_LIBRARY_ACCEPTANCE_REQUIRED==='1'
if(required&&!url)throw Error('Dedicated acceptance database required')
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_library'}}})
const pgTest=url?test:test.skip
const tag='library-qa-'+crypto.randomUUID()
type Actor=Awaited<ReturnType<typeof db.user.create>>
let actor:Actor|null=null
const originalAuth=await import('@/lib/auth')
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({...originalAuth,getCurrentUser:async()=>actor,requireUser:async()=>{if(!actor)throw Error('UNAUTHORIZED');return actor}}))
const {materialKey,textEdition}=await import('@/lib/campus-materials')
const {hasActiveCampusExamLock,readCampusLibraryFacts}=await import('@/lib/campus-library-facts')
const {GET:readUnit,PUT:saveUnitMark}=await import('@/app/api/unit/route')
const {GET:readBook,PUT:saveBookMark}=await import('@/app/api/books/[id]/download/route')
const {POST:completeUnit}=await import('@/app/api/progress/route')
let verified:Actor, unverified:Actor, foreign:Actor
type Scope={programId:string;unitId:string;bookId:string;enrollmentId:string;examId:string;finalExamId:string}
let active:Scope, waiting:Scope, graduated:Scope, expired:Scope, second:Scope, nonVerified:Scope
async function makeUser(suffix:string,verifiedEmail=true){
 return db.user.create({data:{id:tag+suffix,email:tag+suffix+'@example.invalid',name:'QA '+suffix,password:'fixture-only',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:verifiedEmail?new Date():null}})
}
async function setup(suffix:string,owner:Actor,status='ACTIVE',end?:Date):Promise<Scope>{
  const programId=tag+suffix,unitId=programId+'-unit',bookId=programId+'-book'
  const serial=status==='CERTIFIED'?programId+'-serial':null
  await db.program.create({data:{id:programId,slug:programId,titleAr:'برنامج المكتبة الاصطناعي '+suffix,description:'QA',category:'DIPLOMA',price:0,semestersCount:1,maxStudyDays:180,active:true}})
  const enrollment=await db.enrollment.create({data:{userId:owner.id,programId,status,certificateNo:serial,renewedUntil:end,studyMode:'AI_SELF_STUDY'}})
  const pdf=await PDFDocument.create();pdf.addPage([100,100]);pdf.addPage([100,100])
  const bytes=await pdf.save()
  await db.book.create({data:{id:bookId,programId,title:'مصدر مكتبة تجريبي '+suffix,fileName:'synthetic.pdf',mimeType:'application/pdf',data:Buffer.from(bytes).toString('base64'),size:bytes.length,source:'ADMIN',semester:1}})
  const unitText={title:'وحدة التخطيط الاصطناعية '+suffix,summary:'QA only',content:JSON.stringify([{heading:'درس أول',body:'نص اصطناعي للتحقق من القراءة دون نقل أي مادة حقيقية.'},{heading:'درس ثان',body:'نص آخر للاختبار.'}]),objectives:'[]'}
  await db.unit.create({data:{id:unitId,programId,sourceBookId:bookId,order:1,semester:1,status:'APPROVED',...unitText}})
  await db.setting.create({data:{key:materialKey('unit',unitId),value:'read:'+textEdition(unitText)}})
  const exam=await db.exam.create({data:{unitId,title:'QA unit exam',status:'READY'}})
  const final=await db.programExam.create({data:{programId,title:'QA final exam',status:'READY',semester:1,durationMin:120}})
  return {programId,unitId,bookId,enrollmentId:enrollment.id,examId:exam.id,finalExamId:final.id}
}
beforeAll(async()=>{
  if(!url)return
  const [r]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  expect(r?.name).toBe('academy_campus_library')
  if(await db.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic accounts only')
  verified=await makeUser('-verified');unverified=await makeUser('-unverified',false);foreign=await makeUser('-foreign')
  active=await setup('-active',verified)
  second=await setup('-second',verified)
  waiting=await setup('-waiting',verified,'WAITING_HUMAN_COHORT')
  graduated=await setup('-graduated',verified,'CERTIFIED')
  expired=await setup('-expired',verified,'ACTIVE',new Date(Date.now()-86400000))
  nonVerified=await setup('-nonverified',unverified)
})
afterAll(async()=>{await db.$disconnect()})
const asUser=(user:Actor)=>{actor=user}
const unitRequest=(scope:Scope,bookmark=false)=>new NextRequest('http://127.0.0.1/api/unit?id='+scope.unitId+(bookmark?'&bookmark=1':''))
const bookRequest=(scope:Scope)=>new NextRequest('http://127.0.0.1/api/books/'+scope.bookId+'/download')
const bookContext=(scope:Scope)=>({params:Promise.resolve({id:scope.bookId})})
const completion=(scope:Scope,programId=scope.programId)=>completeUnit(new NextRequest('http://127.0.0.1/api/progress',{method:'POST',body:JSON.stringify({programId,unitId:scope.unitId})}))
pgTest('active timed unit attempt locks library assistance even after email verification is absent; official expiry releases without mutating STARTED',async()=>{
 asUser(unverified)
 const attempt=await db.examAttempt.create({data:{userId:unverified.id,examId:nonVerified.examId,status:'STARTED',createdAt:new Date()}})
 expect(await hasActiveCampusExamLock(unverified)).toBe(true)
 expect((await readCampusLibraryFacts({kind:'unit',programId:nonVerified.programId,query:'التخطيط',mode:'explain'})).status).toBe('exam_locked')
 asUser(foreign);expect(await hasActiveCampusExamLock(foreign)).toBe(false)
 await db.examAttempt.update({where:{id:attempt.id},data:{createdAt:new Date(Date.now()-63*60000)}})
 asUser(unverified)
 expect(await hasActiveCampusExamLock(unverified)).toBe(false)
 const read=await readCampusLibraryFacts({kind:'unit',programId:nonVerified.programId,query:'التخطيط',mode:'explain'})
 expect(read.status).toBe('ok')
 expect(await db.examAttempt.findUniqueOrThrow({where:{id:attempt.id}})).toMatchObject({status:'STARTED',score:null})
})
pgTest('program exam lock follows official startedAt and submission grace, including an unverified account and parallel programs',async()=>{
 asUser(unverified)
 const attempt=await db.programExamAttempt.create({data:{userId:unverified.id,examId:nonVerified.finalExamId,status:'STARTED',startedAt:new Date(Date.now()-121*60000),createdAt:new Date(Date.now()-200*60000)}})
 expect(await hasActiveCampusExamLock(unverified)).toBe(true)
 asUser(verified);expect(await hasActiveCampusExamLock(verified)).toBe(false)
 await db.programExamAttempt.update({where:{id:attempt.id},data:{startedAt:new Date(Date.now()-123*60000)}})
 asUser(unverified);expect(await hasActiveCampusExamLock(unverified)).toBe(false)
 expect(await db.programExamAttempt.findUniqueOrThrow({where:{id:attempt.id}})).toMatchObject({status:'STARTED',score:null})
})
pgTest('official files and units are account/program-scoped, archives read-only, and two completion requests save one exact unit',async()=>{
 asUser(verified)
 for(const scope of [active,second,graduated,expired]){
  const unit=await readUnit(unitRequest(scope,true));expect(unit.status).toBe(200)
  const data=await unit.json()
  expect(data.program.id).toBe(scope.programId)
  expect(data.books.map((row:{id:string})=>row.id)).toEqual([scope.bookId])
  const book=await readBook(bookRequest(scope),bookContext(scope));expect(book.status).toBe(200)
  expect(Buffer.from(await book.arrayBuffer()).subarray(0,5).toString()).toBe('%PDF-')
  if(scope===graduated||scope===expired) {
   expect((await completion(scope)).status).toBe(403)
   const save=await saveUnitMark(new NextRequest('http://127.0.0.1/api/unit?id='+scope.unitId,{method:'PUT',headers:{'sec-fetch-site':'same-origin'},body:JSON.stringify({...data.bookmark,value:'1'})}))
   expect(save.status).toBe(403)
   expect((await db.enrollment.findUniqueOrThrow({where:{id:scope.enrollmentId}})).completedUnits).toBe('[]')
  }
 }
 expect((await readUnit(unitRequest(waiting))).status).toBe(403)
 expect((await readBook(bookRequest(waiting),bookContext(waiting))).status).toBe(403)
 expect((await completion(waiting)).status).toBe(403)
 expect((await completion(active,second.programId)).status).toBe(400)
 const [a,b]=await Promise.all([completion(active),completion(active)])
 expect([a.status,b.status]).toEqual([200,200])
 const saved=await db.enrollment.findUniqueOrThrow({where:{id:active.enrollmentId}})
 expect(JSON.parse(saved.completedUnits)).toEqual([active.unitId])
 const untouched=await db.enrollment.findUniqueOrThrow({where:{id:second.enrollmentId}})
 expect(untouched.completedUnits).toBe('[]')
 const bookPosition=await readBook(new NextRequest('http://127.0.0.1/api/books/'+active.bookId+'/download?reader=position'),bookContext(active))
 expect(bookPosition.status).toBe(200)
 const position=await bookPosition.json()
 const payload={...position,value:JSON.stringify({page:2,star:false,note:""})}
 // The same revision retry is an exact idempotent reading-position save.
 const request=()=>saveBookMark(new NextRequest('http://127.0.0.1/api/books/'+active.bookId+'/download',{method:'PUT',headers:{'sec-fetch-site':'same-origin'},body:JSON.stringify(payload)}),bookContext(active))
 const [x,y]=await Promise.all([request(),request()])
 expect([x.status,y.status]).toEqual([200,200])
 expect(await db.privateStudyWork.findMany({where:{userId:verified.id,scope:position.scope}})).toMatchObject([{revision:1,value:payload.value}])
 asUser(foreign)
 expect((await readUnit(unitRequest(active))).status).toBe(403)
 expect((await readBook(bookRequest(active),bookContext(active))).status).toBe(403)
 expect((await request()).status).toBe(403)
 expect((await completion(active)).status).toBe(403)
})

pgTest('public library requires an explicit current-edition publication; selected program and private official access never get mixed',async()=>{
 const {GET:listLibrary,POST:openLibrary}=await import('@/app/api/campus/library/route')
 const {edition}=await import('@/lib/campus-access')
 const library=(kind:string,id:string)=>openLibrary(new NextRequest('http://127.0.0.1/api/campus/library',{method:'POST',headers:{'sec-fetch-site':'same-origin','content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({kind,id,action:'read'})}))
 asUser(foreign)
 expect((await library('book',active.bookId)).status).toBe(403)
 expect((await readBook(bookRequest(active),bookContext(active))).status).toBe(403)
 const book=await db.book.findUniqueOrThrow({where:{id:active.bookId}})
 await db.setting.create({data:{key:materialKey('book',active.bookId),value:'read:'+edition(book)}})
 const visible=await listLibrary(new NextRequest('http://127.0.0.1/api/campus/library?'+new URLSearchParams({kind:'book',program:active.programId})))
 expect(visible.status).toBe(200)
 expect((await visible.json()).items.map((row:{id:string})=>row.id)).toEqual([active.bookId])
 const different=await listLibrary(new NextRequest('http://127.0.0.1/api/campus/library?'+new URLSearchParams({kind:'book',program:second.programId})))
 expect((await different.json()).items).toEqual([])
 // Public publication is a different entitlement, not academic registration.
 const publicPdf=await library('book',active.bookId)
 expect(publicPdf.status).toBe(200)
 expect(Buffer.from(await publicPdf.arrayBuffer()).subarray(0,5).toString()).toBe('%PDF-')
 expect((await readBook(bookRequest(active),bookContext(active))).status).toBe(403)
 const key=materialKey('unit',active.unitId)
 const unit=await db.unit.findUniqueOrThrow({where:{id:active.unitId},select:{title:true,summary:true,content:true,objectives:true}})
 await db.setting.update({where:{key},data:{value:'members:'+textEdition(unit)}})
 expect((await library('unit',active.unitId)).status).toBe(403)
 const restricted=await readCampusLibraryFacts({programId:active.programId,kind:'unit',mode:'explain',query:'التخطيط'})
 expect(restricted.status).toBe('ok')
 if(restricted.status==='ok'){
  expect(restricted.items).toHaveLength(1)
  expect(restricted.items[0]).toMatchObject({readable:false})
  expect(restricted.items[0].excerpts).toBeUndefined()
 }
 await db.setting.update({where:{key},data:{value:'read:'+textEdition(unit)}})
 const readable=await library('unit',active.unitId)
 expect(readable.status).toBe(200)
 expect(await readable.text()).toContain('نص اصطناعي')
 await db.unit.update({where:{id:active.unitId},data:{summary:'QA edition changed'}})
 expect((await library('unit',active.unitId)).status).toBe(403)
 const changed=await readCampusLibraryFacts({programId:active.programId,kind:'unit',mode:'explain',query:'التخطيط'})
 expect(changed.status).toBe('ok')
 if(changed.status==='ok') expect(changed.items[0]?.excerpts).toBeUndefined()
})
