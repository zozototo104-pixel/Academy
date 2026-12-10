import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const p=new URL(url);if(p.hostname!=='127.0.0.1'||p.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='book-handoff-'+crypto.randomUUID(),pid=tag+'-p',other=tag+'-other',cohort=tag+'-cohort'
const users=['ADMIN','SUPERVISOR','SUPERVISOR','SUPERVISOR','STUDENT'].map((role,i)=>({id:tag+'-'+i,email:tag+'-'+i+'@example.test',name:'QA '+i,password:'test-only',role}))
const [admin,supervisor,lecturer,stranger,student]=users
let actor=supervisor
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const route=await import('../../src/app/api/supervisor/book-submissions/route')
const base='http://localhost/api/supervisor/book-submissions'
const get=(query='')=>route.GET(new NextRequest(base+query))
const post=(body:unknown)=>route.POST(new NextRequest(base,{method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json'}}))
const size=384*1024
const file=Buffer.from('Human-authored study resource.\n'.repeat(200000),'utf8')
const start=(submissionId:string,programId=pid,bytes=file)=>({action:'start',submissionId,programId,title:'Private manual resource',semester:1,fileName:'notes.txt',mimeType:'application/octet-stream',size:bytes.length})
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:users})
  await db.program.createMany({data:[pid,other].map(id=>({id,slug:id,titleAr:id,description:'Synthetic book delivery',category:'DIPLOMA',semestersCount:2}))})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',status:'APPROVED',approvedAt:new Date()}})
  await db.learningCohort.create({data:{id:cohort,title:'Cohort',programId:pid,planRevision:1,startPolicy:'MANUAL'}})
  await db.learningCohortLecturerAssignment.create({data:{cohortId:cohort,lecturerId:lecturer.id}})
})
afterAll(async()=>{
  if(url){
    await db.supervisorBookSubmission.deleteMany({where:{programId:{in:[pid,other]}}})
    await db.auditLog.deleteMany({where:{actorId:{in:users.map(u=>u.id)}}})
    await db.notification.deleteMany({where:{userId:{in:users.map(u=>u.id)}}})
    await db.learningCohortLecturerAssignment.deleteMany({where:{cohortId:cohort}})
    await db.learningCohort.deleteMany({where:{id:cohort}})
    await db.program.deleteMany({where:{id:{in:[pid,other]}}})
    await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await db.$disconnect()
})
pgTest('book handoff is private, scope checked, byte exact, idempotent and never creates curriculum',async()=>{
  const id=crypto.randomUUID()
  actor=stranger
  expect((await post(start(id))).status).toBe(403)
  actor=student
  expect((await get()).status).toBe(403)
  actor=lecturer
  expect((await post(start(id,other))).status).toBe(403)
  expect((await (await get()).json()).programs.map((p:any)=>p.id)).toEqual([pid])
  expect((await post(start(id))).status).toBe(200)
  expect((await post({action:'complete',submissionId:id})).status).toBe(409)
  expect((await post({action:'chunk',submissionId:id,index:0,chunk:Buffer.from('short').toString('base64')})).status).toBe(400)
  actor=supervisor
  expect((await post({action:'abort',submissionId:id})).status).toBe(404)
  actor=lecturer
  const chunks=Array.from({length:Math.ceil(file.length/size)},(_,index)=>({action:'chunk',submissionId:id,index,chunk:file.subarray(index*size,(index+1)*size).toString('base64')}))
  expect((await post(chunks[0])).status).toBe(200)
  expect(await (await post(start(id))).json()).toMatchObject({submissionId:id,status:'UPLOADING'})
  expect(await db.supervisorBookSubmissionChunk.count({where:{submissionId:id}})).toBe(1)
  for(const chunk of chunks.slice(1))expect((await post(chunk)).status).toBe(200)
  expect((await post(chunks[0])).status).toBe(200)
  const changed=Buffer.from(file.subarray(0,size));changed[0]^=1
  expect((await post({...chunks[0],chunk:changed.toString('base64')})).status).toBe(409)
  expect((await post({action:'complete',submissionId:id})).status).toBe(200)
  expect((await post({action:'complete',submissionId:id})).status).toBe(200)
  expect((await (await post(start(id))).json()).status).toBe('SUBMITTED')
  expect(await db.auditLog.count({where:{entityId:id,action:'BOOK_SUBMISSION_DELIVERED'}})).toBe(1)
  expect(await db.notification.count({where:{userId:admin.id}})).toBe(1)
  expect(await db.book.count({where:{programId:pid}})).toBe(0)
  expect(await db.bookKnowledgeItem.count({where:{programId:pid}})).toBe(0)
  expect((await get('?download='+id)).status).toBe(403)
  expect((await post({action:'review',submissionId:id,status:'RECEIVED',adminNote:''})).status).toBe(403)
  expect((await (await get()).json()).submissions[0]).toMatchObject({id,status:'SUBMITTED'})
  actor=supervisor
  expect((await (await get()).json()).submissions).toEqual([])
  actor=admin
  expect(file.length).toBeGreaterThan(5*1024*1024)
  expect((await get('?download='+id)).status).toBe(409)
  expect((await get('?download='+id+'&index=999')).status).toBe(400)
  const downloaded:Buffer[]=[]
  for(const {index} of chunks){
    const part=await get('?download='+id+'&index='+index)
    expect(part.status).toBe(200)
    expect(part.headers.get('content-disposition')).toContain('attachment')
    expect(part.headers.get('cache-control')).toContain('no-store')
    downloaded.push(Buffer.from(await part.arrayBuffer()))
  }
  expect(Buffer.concat(downloaded).equals(file)).toBe(true)
  expect((await post({action:'review',submissionId:id,status:'RETURNED',adminNote:''})).status).toBe(400)
  expect((await post({action:'review',submissionId:id,status:'RECEIVED',adminNote:'Received for review'})).status).toBe(200)
  expect((await post({action:'review',submissionId:id,status:'RECEIVED',adminNote:'Received for review'})).status).toBe(200)
  expect(await db.auditLog.count({where:{entityId:id,action:'BOOK_SUBMISSION_RECEIVED'}})).toBe(1)
  expect(await db.notification.count({where:{userId:lecturer.id}})).toBe(1)
  expect(await db.book.count({where:{programId:pid}})).toBe(0)
  actor=lecturer
  expect((await (await get()).json()).submissions[0]).toMatchObject({id,status:'RECEIVED',adminNote:'Received for review'})
  const next=crypto.randomUUID()
  expect((await post(start(next))).status).toBe(200)
  await db.learningCohortLecturerAssignment.update({where:{cohortId_lecturerId:{cohortId:cohort,lecturerId:lecturer.id}},data:{active:false}})
  expect((await post({...chunks[0],submissionId:next})).status).toBe(403)
  const afterRevocation=await (await get()).json()
  expect(afterRevocation.programs).toEqual([])
  expect(afterRevocation.pendingUploads.map((row:{id:string})=>row.id)).toEqual([next])
  expect((await post({action:'abort',submissionId:next})).status).toBe(200)
  expect((await (await get()).json()).pendingUploads).toEqual([])
})
pgTest('owner can recover upload slots after page reload without exposing unfinished files',async()=>{
  const bytes=Buffer.from('Small test book')
  const pending=Array.from({length:3},()=>crypto.randomUUID())
  const replacement=crypto.randomUUID()
  actor=supervisor
  try{
    for(const id of pending)expect((await post(start(id,pid,bytes))).status).toBe(200)
    expect((await post({action:'chunk',submissionId:pending[0],index:0,chunk:bytes.toString('base64')})).status).toBe(200)
    expect((await post(start(replacement,pid,bytes))).status).toBe(429)
    const list=await get()
    expect(list.headers.get('cache-control')).toContain('no-store')
    const body=await list.json()
    expect(body.pendingUploads.map((row:{id:string})=>row.id).sort()).toEqual([...pending].sort())
    expect(body.pendingUploads.every((row:object)=>Object.keys(row).sort().join(',')==='fileName,id,size,title')).toBe(true)
    expect(body.submissions).toEqual([])
    for(const person of [lecturer,stranger,admin]){
      actor=person
      const foreign=await (await get()).json()
      expect(foreign.pendingUploads).toEqual([])
      expect(foreign.submissions.some((row:{id:string})=>pending.includes(row.id))).toBe(false)
      expect((await post({action:'abort',submissionId:pending[0]})).status).toBe(person===admin?403:404)
    }
    expect((await get('?download='+pending[0]+'&index=0')).status).toBe(404)
    actor=supervisor
    expect((await post({action:'abort',submissionId:pending[0]})).status).toBe(200)
    expect(await db.supervisorBookSubmissionChunk.count({where:{submissionId:pending[0]}})).toBe(0)
    expect((await post(start(replacement,pid,bytes))).status).toBe(200)
    const refreshed=await (await get()).json()
    expect(refreshed.pendingUploads.map((row:{id:string})=>row.id).sort()).toEqual([...pending.slice(1),replacement].sort())
  }finally{
    actor=supervisor
    for(const id of [...pending,replacement])await post({action:'abort',submissionId:id})
  }
})
pgTest('old unreviewed book handoffs remain visible ahead of the 200-row history limit',async()=>{
  const oldest=crypto.randomUUID(),newer=crypto.randomUUID()
  const historical=Array.from({length:201},()=>crypto.randomUUID())
  const allIds=[oldest,newer,...historical]
  const fixture={supervisorId:supervisor.id,programId:pid,title:'Synthetic review queue',fileName:'notes.txt',mimeType:'text/plain',size:1,storageProvider:'db-chunks'}
  try{
    await db.supervisorBookSubmission.createMany({data:[
      {...fixture,id:oldest,status:'SUBMITTED',createdAt:new Date('2000-01-01T00:00:00Z')},
      {...fixture,id:newer,status:'SUBMITTED',createdAt:new Date('2001-01-01T00:00:00Z')},
      ...historical.map((id,index)=>({...fixture,id,status:'RECEIVED',createdAt:new Date(Date.UTC(2020,0,1,0,0,index)),resolvedById:admin.id,resolvedAt:new Date('2021-01-01T00:00:00Z')})),
    ]})
    for(const person of [admin,supervisor]){
      actor=person
      const response=await get()
      expect(response.status).toBe(200)
      const {submissions}=await response.json()
      expect(submissions).toHaveLength(200)
      expect(submissions.slice(0,2).map((row:{id:string})=>row.id)).toEqual([oldest,newer])
      expect(submissions.some((row:{id:string})=>row.id===historical[200])).toBe(true)
      expect(new Set(submissions.map((row:{id:string})=>row.id)).size).toBe(200)
    }
    actor=stranger
    expect((await (await get()).json()).submissions.some((row:{id:string})=>allIds.includes(row.id))).toBe(false)
  }finally{
    actor=supervisor
    await db.supervisorBookSubmission.deleteMany({where:{id:{in:allIds}}})
  }
})
pgTest('a lost completion response can recover the original private receipt without a duplicate handoff',async()=>{
  const id=crypto.randomUUID(),bytes=Buffer.from('Receipt recovery test book')
  actor=supervisor
  const adminNotices=()=>db.notification.count({where:{userId:admin.id}})
  const beforeNotices=await adminNotices()
  try{
    expect((await post(start(id,pid,bytes))).status).toBe(200)
    const pending=await get('?receipt='+id)
    expect(pending.status).toBe(200)
    expect(await pending.json()).toEqual({receipt:{id,title:'Private manual resource',status:'UPLOADING'}})
    expect((await post({action:'chunk',submissionId:id,index:0,chunk:bytes.toString('base64')})).status).toBe(200)
    // Commit the request but deliberately do not consume its success body.
    expect((await post({action:'complete',submissionId:id})).status).toBe(200)
    const recovered=await get('?receipt='+id)
    expect(recovered.status).toBe(200)
    expect(recovered.headers.get('cache-control')).toContain('no-store')
    expect(await recovered.json()).toEqual({receipt:{id,title:'Private manual resource',status:'SUBMITTED'}})
    for(const person of [lecturer,stranger,student,admin]){
      actor=person
      expect((await get('?receipt='+id)).status).toBe(person===admin||person===student?403:404)
    }
    actor=supervisor
    expect((await get('?receipt=invalid')).status).toBe(400)
    expect((await get('?receipt='+crypto.randomUUID())).status).toBe(404)
    expect((await post({action:'complete',submissionId:id})).status).toBe(200)
    expect(await db.supervisorBookSubmission.count({where:{id}})).toBe(1)
    expect(await db.auditLog.count({where:{entityId:id,action:'BOOK_SUBMISSION_DELIVERED'}})).toBe(1)
    expect(await adminNotices()).toBe(beforeNotices+1)
    expect(await db.book.count({where:{programId:pid}})).toBe(0)
    expect(await db.bookKnowledgeItem.count({where:{programId:pid}})).toBe(0)
    actor=admin
    expect((await post({action:'review',submissionId:id,status:'RECEIVED',adminNote:'Receipt recovery verified'})).status).toBe(200)
    actor=supervisor
    expect(await (await get('?receipt='+id)).json()).toEqual({receipt:{id,title:'Private manual resource',status:'RECEIVED'}})
  }finally{
    actor=supervisor
    await db.supervisorBookSubmission.deleteMany({where:{id}})
  }
})
pgTest('invalid file signature and incomplete upload never notify or become delivered',async()=>{
  actor=supervisor
  const id=crypto.randomUUID(),bytes=Buffer.from('not a pdf')
  const adminNotices=()=>db.notification.count({where:{userId:admin.id}})
  const beforeNotices=await adminNotices()
  expect((await post({...start(id,pid,bytes),fileName:'false.pdf',mimeType:'application/pdf'})).status).toBe(200)
  expect((await post({action:'chunk',submissionId:id,index:0,chunk:bytes.toString('base64')})).status).toBe(200)
  expect((await post({action:'complete',submissionId:id})).status).toBe(400)
  expect((await db.supervisorBookSubmission.findUnique({where:{id}}))?.status).toBe('UPLOADING')
  expect(await db.auditLog.count({where:{entityId:id,action:'BOOK_SUBMISSION_DELIVERED'}})).toBe(0)
  expect(await db.supervisorBookSubmissionChunk.count({where:{submissionId:id}})).toBe(1)
  expect((await post({action:'abort',submissionId:id})).status).toBe(200)
  expect(await db.supervisorBookSubmission.count({where:{id}})).toBe(0)
  expect(await db.supervisorBookSubmissionChunk.count({where:{submissionId:id}})).toBe(0)
  expect(await adminNotices()).toBe(beforeNotices)
})
