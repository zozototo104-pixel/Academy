import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'

const url=process.env.CAMPUS_RENEWAL_ACCEPTANCE_DB
const parsed=url?new URL(url):null
if(url&&(parsed?.protocol!=='postgresql:'||parsed.hostname!=='127.0.0.1'||parsed.port!=='55491'||parsed.pathname!=='/academy_campus_renewal'||parsed.search||parsed.hash||process.env.DATABASE_URL!==url||process.env.DIRECT_URL!==url))throw Error('Disposable campus renewal PostgreSQL only')
if(process.env.CAMPUS_RENEWAL_ACCEPTANCE_REQUIRED==='1'&&!url)throw Error('Dedicated renewal acceptance database required')
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_renewal'}}})
const pgTest=url?test:test.skip
let failAdminNotices=false,failStudentNotices=false
let afterHistoryRead:{run:()=>Promise<unknown>;matches?:(args:any)=>boolean}|undefined
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_renewal'}}}).$extends({query:{
 notification:{
  async createMany({args,query}:any){if(failAdminNotices&&args.data.some((row:any)=>row.title==='التماس تجديد جديد'))throw Error('injected admin notice failure');return query(args)},
  async create({args,query}:any){if(failStudentNotices&&args.data.title?.includes('تجديد'))throw Error('injected student notice failure');return query(args)},
 },
 programExtensionRequest:{
  async findMany({args,query}:any){const rows=await query(args);const hook=afterHistoryRead;if(hook&&(!hook.matches||hook.matches(args))){afterHistoryRead=undefined;await hook.run()}return rows},
 },
}})
let actorId=''
const tag='renewal-qa-'+crypto.randomUUID()
const student=tag+'-student',other=tag+'-other',admin=tag+'-admin'
const day=86400000
type Scope={programId:string;enrollmentId:string}
let a:Scope,b:Scope,foreign:Scope,notice:Scope,decideScope:Scope,history:Scope
let mailAttempts=0
mock.module('@/lib/db',()=>({db}))
const originalAuth=await import('@/lib/auth')
const current=async()=>{const user=await raw.user.findUnique({where:{id:actorId}});return user?.status==='ACTIVE'?user:null}
mock.module('@/lib/auth',()=>({...originalAuth,getCurrentUser:current,requireUser:async()=>{const user=await current();if(!user)throw Error('UNAUTHORIZED');return user}}))
const originalMailer=await import('@/lib/mailer')
mock.module('@/lib/mailer',()=>({...originalMailer,sendEmail:async()=>{mailAttempts++;return false},sendEmailDetailed:async()=>{mailAttempts++;return 'FAILED'}}))
const request=await import('@/app/api/student/extension-requests/route')
const reminders=await import('@/app/api/student/reminders/route')
const management=await import('@/app/api/admin/extension-requests/route')
const direct=await import('@/app/api/admin/enrollments/extend/route')
async function scope(suffix:string,owner:string,age=60):Promise<Scope>{
 const programId=tag+'-'+suffix
 await raw.program.create({data:{id:programId,slug:programId,titleAr:'برنامج اصطناعي '+suffix,description:'QA',active:true,category:'DIPLOMA',maxStudyDays:90,semestersCount:2,academicApproved:true,academicReadinessStatus:'APPROVED'}})
 for(const semester of [1,2])await raw.unit.create({data:{programId,order:semester,semester,title:'وحدة اصطناعية '+semester,status:'APPROVED',content:'[]'}})
 const e=await raw.enrollment.create({data:{userId:owner,programId,status:'ACTIVE',createdAt:new Date(Date.now()-age*day),finalScore:71}})
 return {programId,enrollmentId:e.id}
}
beforeAll(async()=>{
 if(!url)return
 expect((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name).toBe('academy_campus_renewal')
 if(await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic records only')
 await raw.user.createMany({data:[student,other,admin].map(id=>({id,email:id+'@example.invalid',name:'QA '+id,password:'fixture-only',role:id===admin?'ADMIN':'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()}))})
 a=await scope('a',student);b=await scope('b',student);foreign=await scope('foreign',other);notice=await scope('notice',student);decideScope=await scope('decision',student);history=await scope('history',student)
})
afterAll(async()=>{
 if(url){
  await raw.notification.deleteMany({where:{userId:{in:[student,other,admin]}}})
  await raw.auditLog.deleteMany({where:{actorId:{in:[student,other,admin]}}})
  await raw.programExtensionRequest.deleteMany({where:{OR:[{userId:{in:[student,other,admin]}},{programId:{startsWith:tag}}]}})
  await raw.enrollment.deleteMany({where:{programId:{startsWith:tag}}})
  await raw.unit.deleteMany({where:{programId:{startsWith:tag}}})
  await raw.program.deleteMany({where:{id:{startsWith:tag}}})
  await raw.user.deleteMany({where:{id:{in:[student,other,admin]}}})
 }
 await raw.$disconnect();await db.$disconnect()
})
const post=(path:string,body:object)=>new NextRequest('http://127.0.0.1'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const submit=(s:Scope,semester:number|null,days=7)=>request.POST(post('/api/student/extension-requests',{enrollmentId:s.enrollmentId,semester,requestedDays:days,reason:'سبب تجديد اصطناعي موثق'}))
const decide=(id:string,action='APPROVE',days=7)=>management.POST(post('/api/admin/extension-requests',{requestId:id,action,grantedDays:days,adminNote:'قرار اصطناعي'}))
const list=(status='PENDING')=>management.GET(new NextRequest('http://127.0.0.1/api/admin/extension-requests?status='+status))
const studentHistory=(s:Scope)=>reminders.GET(new NextRequest('http://127.0.0.1/api/student/reminders?enrollmentId='+s.enrollmentId))
const create=(s:Scope,userId:string,programId:string,semester:number|null,status='PENDING',createdAt=new Date())=>raw.programExtensionRequest.create({data:{enrollmentId:s.enrollmentId,userId,programId,semester,status,reason:'Synthetic private marker',requestedDays:7,createdAt}})
pgTest('student retry cannot disclose an inconsistent historical pending request owned by another account',async()=>{
 const corrupt=await create(a,other,a.programId,1)
 actorId=student
 const denied=await submit(a,1)
 expect(denied.status).toBe(409)
 expect(JSON.stringify(await denied.json())).not.toContain('Synthetic private marker')
 expect(await raw.programExtensionRequest.count({where:{enrollmentId:a.enrollmentId}})).toBe(1)
 await raw.programExtensionRequest.delete({where:{id:corrupt.id}})
})
pgTest('student history is bound to canonical owner and programme; own historical records remain accessible',async()=>{
 const legitimate=await create(a,student,a.programId,1,'REJECTED')
 const wrongOwner=await create(foreign,student,foreign.programId,null,'REJECTED')
 const wrongProgram=await create(a,student,b.programId,null,'REJECTED')
 const sibling=await create(b,student,b.programId,null,'APPROVED')
 actorId=student
 const response=await studentHistory(a);expect(response.status).toBe(200)
 const ids=(await response.json()).requests.map((r:any)=>r.id)
 expect(ids).toContain(legitimate.id);expect(ids).not.toContain(wrongProgram.id);expect(ids).not.toContain(sibling.id)
 const unauthorized=await studentHistory(foreign);expect(unauthorized.status).toBe(200);expect((await unauthorized.json()).requests).toEqual([])
 const all=await reminders.GET(new NextRequest('http://127.0.0.1/api/student/reminders'))
 const allIds=(await all.json()).requests.map((r:any)=>r.id)
 expect(allIds).toContain(legitimate.id);expect(allIds).toContain(sibling.id);expect(allIds).not.toContain(wrongOwner.id);expect(allIds).not.toContain(wrongProgram.id)
 await raw.programExtensionRequest.deleteMany({where:{id:{in:[wrongOwner.id,wrongProgram.id]}}})
})
pgTest('administrative decision refuses mismatched owner/program links and cannot extend another registration',async()=>{
 const corrupt=await create(foreign,student,b.programId,null)
 actorId=admin
 const before=await raw.enrollment.findUniqueOrThrow({where:{id:foreign.enrollmentId}})
 expect((await decide(corrupt.id)).status).toBe(409)
 expect((await raw.programExtensionRequest.findUniqueOrThrow({where:{id:corrupt.id}})).status).toBe('PENDING')
 expect(await raw.enrollment.findUniqueOrThrow({where:{id:foreign.enrollmentId}})).toMatchObject({renewedUntil:before.renewedUntil,status:before.status,finalScore:71})
 expect((await decide(corrupt.id,'REJECT')).status).toBe(409)
 await raw.programExtensionRequest.delete({where:{id:corrupt.id}})
})
pgTest('request and administrator platform notice persist atomically, retry does not create a duplicate',async()=>{
 actorId=student
 const seen=()=>raw.programExtensionRequest.count({where:{enrollmentId:notice.enrollmentId,semester:1}})
 const platform=()=>raw.notification.count({where:{userId:admin,title:'التماس تجديد جديد',body:{contains:'برنامج اصطناعي notice'}}})
 failAdminNotices=true
 try{expect((await submit(notice,1)).status).toBe(500)}finally{failAdminNotices=false}
 expect(await seen()).toBe(0);expect(await platform()).toBe(0)
 const sent=await Promise.all([submit(notice,1),submit(notice,1)])
 expect(sent.map(r=>r.status)).toEqual([200,200])
 const ids=await Promise.all(sent.map(async r=>(await r.json()).request.id))
 expect(ids[0]).toBe(ids[1]);expect(await seen()).toBe(1);expect(await platform()).toBe(1)
})
pgTest('admin decision and in-platform notice roll back together; failed external email after commit never repeats approval',async()=>{
 actorId=student
 const created=await submit(decideScope,null);expect(created.status).toBe(200);const id=(await created.json()).request.id
 actorId=admin;const before=await raw.enrollment.findUniqueOrThrow({where:{id:decideScope.enrollmentId}})
 const mailBefore=mailAttempts
 const foreignBefore=await raw.enrollment.findUniqueOrThrow({where:{id:foreign.enrollmentId}})
 failStudentNotices=true
 try{expect((await decide(id)).status).toBe(500)}finally{failStudentNotices=false}
 expect((await raw.programExtensionRequest.findUniqueOrThrow({where:{id}})).status).toBe('PENDING')
 expect((await raw.enrollment.findUniqueOrThrow({where:{id:decideScope.enrollmentId}})).renewedUntil).toBe(before.renewedUntil)
 expect(mailAttempts).toBe(mailBefore)
 const results=await Promise.all([decide(id),decide(id)])
 expect(results.map(r=>r.status).sort()).toEqual([200,409])
 expect((await raw.programExtensionRequest.findUniqueOrThrow({where:{id}})).status).toBe('APPROVED')
 const after=await raw.enrollment.findUniqueOrThrow({where:{id:decideScope.enrollmentId}})
 expect(after.finalScore).toBe(71);expect(after.extensionDays).toBe(0);expect(after.renewedUntil?.getTime()).toBe(before.createdAt.getTime()+97*day)
 expect(after.createdAt).toEqual(before.createdAt)
 expect(after.academicStartedAt).toEqual(before.academicStartedAt)
 expect(await raw.enrollment.findUniqueOrThrow({where:{id:foreign.enrollmentId}})).toEqual(foreignBefore)
 expect(await raw.notification.count({where:{userId:student,title:{contains:'برنامج اصطناعي decision'}}})).toBe(1)
 expect(mailAttempts).toBe(mailBefore+1)
 expect((await decide(id)).status).toBe(409)
})
pgTest('current semester and whole-program requests remain distinct; old decisions and other programmes are untouched',async()=>{
 actorId=other;expect((await submit(a,1)).status).toBe(403);expect((await list()).status).toBe(403)
 actorId=student
 const semester=await submit(a,1);expect(semester.status).toBe(200);const s=(await semester.json()).request
 const otherReq=await submit(b,1);expect(otherReq.status).toBe(200);const o=(await otherReq.json()).request
 const whole=await submit(a,null);expect(whole.status).toBe(200);const w=(await whole.json()).request
 actorId=admin
 expect((await decide(w.id)).status).toBe(200)
 expect(await raw.programExtensionRequest.findUniqueOrThrow({where:{id:s.id}})).toMatchObject({status:'SUPERSEDED',requestedDays:7})
 expect((await raw.programExtensionRequest.findUniqueOrThrow({where:{id:o.id}})).status).toBe('PENDING')
 expect((await decide(s.id)).status).toBe(409)
 actorId=student;const view=await studentHistory(a);expect(view.status).toBe(200)
 const statuses=(await view.json()).requests.map((r:any)=>r.status)
 expect(statuses).toContain('SUPERSEDED');expect(statuses).toContain('APPROVED');expect(statuses).toContain('REJECTED')
})
pgTest('administration current pending records are not hidden by more than 100 older historical records',async()=>{
 for(let i=0;i<101;i++)await create(history,student,history.programId,null,'REJECTED',new Date(Date.now()-day*(120-i)))
 const pending=await create(history,student,history.programId,null)
 actorId=admin
 const current=await list();expect(current.status).toBe(200);expect((await current.json()).requests.some((r:any)=>r.id===pending.id)).toBe(true)
 const all=await list('ALL');expect(all.status).toBe(200);expect((await all.json()).requests.some((r:any)=>r.id===pending.id)).toBe(true)
})
pgTest('student and admin snapshots reject an account revoked during the history query without displaying old data',async()=>{
 actorId=student
 afterHistoryRead={run:()=>raw.user.update({where:{id:student},data:{status:'SUSPENDED'}})}
 const stale=await studentHistory(a);expect(stale.status).toBe(503);expect((await stale.json()).requests).toBeUndefined()
 await raw.user.update({where:{id:student},data:{status:'ACTIVE'}})
 actorId=admin
 afterHistoryRead={run:()=>raw.user.update({where:{id:admin},data:{role:'STUDENT'}})}
 const revoked=await list();expect(revoked.status).toBe(503);expect((await revoked.json()).requests).toBeUndefined()
 await raw.user.update({where:{id:admin},data:{role:'ADMIN'}})
})


pgTest('student current status and administrative pending queue do not return a decision changed during the history query',async()=>{
 const current=await create(history,student,history.programId,1)
 actorId=student
 afterHistoryRead={matches:args=>Boolean(args.select?.id&&args.select?.reason),run:()=>raw.programExtensionRequest.update({where:{id:current.id},data:{status:'REJECTED',decidedAt:new Date(),decidedById:admin}})}
 const stale=await studentHistory(history)
 expect(stale.status).toBe(503);expect((await stale.json()).requests).toBeUndefined()
 const fresh=await studentHistory(history)
 expect((await fresh.json()).requests.find((r:any)=>r.id===current.id)?.status).toBe('REJECTED')
 const pending=await create(history,student,history.programId,2)
 actorId=admin
 afterHistoryRead={matches:args=>Boolean(args.include?.user),run:()=>raw.programExtensionRequest.update({where:{id:pending.id},data:{status:'REJECTED',decidedAt:new Date(),decidedById:admin}})}
 const staleAdmin=await list();expect(staleAdmin.status).toBe(503);expect((await staleAdmin.json()).requests).toBeUndefined()
 const freshAdmin=await list();expect((await freshAdmin.json()).requests.some((r:any)=>r.id===pending.id)).toBe(false)
})
pgTest('intentional synthetic test-account platform notification suppression stays independent of valid renewal decision',async()=>{
 const originalEmail=student+'@example.invalid'
 await raw.user.update({where:{id:student},data:{email:student+'@aact.test'}})
 try{
  actorId=student
  const s=await scope('suppressed',student,20)
  const submitted=await submit(s,null)
  expect(submitted.status).toBe(200);const id=(await submitted.json()).request.id
  actorId=admin;expect((await decide(id)).status).toBe(200)
  expect((await raw.programExtensionRequest.findUniqueOrThrow({where:{id}})).status).toBe('APPROVED')
  expect(await raw.notification.count({where:{userId:student,title:{contains:'برنامج اصطناعي suppressed'}}})).toBe(0)
 }finally{await raw.user.update({where:{id:student},data:{email:originalEmail}})}
})

pgTest('inconsistent historical grants do not suppress the rightful semester renewal or get superseded by another scope',async()=>{
 const s=await scope('inconsistent-grant',student)
 const invalidGrant=await create(s,other,b.programId,1,'APPROVED')
 const future=new Date(Date.now()+7*day)
 await raw.programExtensionRequest.update({where:{id:invalidGrant.id},data:{validUntil:future,grantedDays:7}})
 actorId=student
 const view=await studentHistory(s);expect(view.status).toBe(200)
 const state=(await view.json()).reminders[0]
 expect(state.renewableSemesters).toContain(1)
 expect(Date.parse(state.unitWindows.find((w:any)=>w.semester===1).endAt)).toBeLessThan(Date.now())
 const submitted=await submit(s,1)
 expect(submitted.status).toBe(200)
 const legitimate=(await submitted.json()).request
 const invalidPending=await create(s,other,b.programId,2)
 const whole=await submit(s,null);expect(whole.status).toBe(200)
 actorId=admin
 expect((await decide((await whole.json()).request.id)).status).toBe(200)
 expect(await raw.programExtensionRequest.findUniqueOrThrow({where:{id:legitimate.id}})).toMatchObject({status:'SUPERSEDED',userId:student,programId:s.programId})
 expect(await raw.programExtensionRequest.findUniqueOrThrow({where:{id:invalidPending.id}})).toMatchObject({status:'PENDING',userId:other,programId:b.programId})
 expect(await raw.programExtensionRequest.findUniqueOrThrow({where:{id:invalidGrant.id}})).toMatchObject({status:'APPROVED',validUntil:future})
})

pgTest('direct administrative renewal rolls back on notification persistence failure, then extends exactly once on retry',async()=>{
 const s=await scope('direct',student,20)
 const original=await raw.enrollment.findUniqueOrThrow({where:{id:s.enrollmentId}})
 actorId=admin
 const run=(days:number)=>direct.POST(post('/api/admin/enrollments/extend',{enrollmentId:s.enrollmentId,semester:null,days}))
 failStudentNotices=true
 try{expect((await run(7)).status).toBe(500)}finally{failStudentNotices=false}
 expect((await raw.enrollment.findUniqueOrThrow({where:{id:s.enrollmentId}})).renewedUntil).toBeNull()
 expect(await raw.programExtensionRequest.count({where:{enrollmentId:s.enrollmentId}})).toBe(0)
 expect((await run(7)).status).toBe(200)
 const renewed=await raw.enrollment.findUniqueOrThrow({where:{id:s.enrollmentId}})
 expect(renewed.renewedUntil?.getTime()).toBe(original.createdAt.getTime()+97*day)
 expect(renewed.finalScore).toBe(71)
 expect(await raw.programExtensionRequest.count({where:{enrollmentId:s.enrollmentId,status:'APPROVED'}})).toBe(1)
 expect(await raw.notification.count({where:{userId:student,title:{contains:'برنامج اصطناعي direct'}}})).toBe(1)
 // A separately requested direct 3-day extension is still legitimate,
 // not a duplicate of the original 7-day decision.
 expect((await run(3)).status).toBe(200)
 expect((await raw.enrollment.findUniqueOrThrow({where:{id:s.enrollmentId}})).renewedUntil?.getTime()).toBe(original.createdAt.getTime()+100*day)
 expect(await raw.programExtensionRequest.count({where:{enrollmentId:s.enrollmentId,status:'APPROVED'}})).toBe(2)
})
