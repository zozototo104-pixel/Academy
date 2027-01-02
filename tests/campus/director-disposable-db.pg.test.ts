import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {AsyncLocalStorage} from 'node:async_hooks'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'

const opt=process.env.AACT_DIRECTOR_PG_PROOF==='1'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(opt){
  if(!url)throw Error('Disposably provisioned flexible_ci is required')
  const target=new URL(url)
  if(target.protocol!=='postgresql:'||target.hostname!=='127.0.0.1'||target.port!=='5432'||target.pathname!=='/flexible_ci')
    throw Error('This Director test accepts only loopback /flexible_ci')
}
const db=new PrismaClient({datasources:{db:{url:opt&&url?url:'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='director-proof-'+crypto.randomUUID()
const pid=tag+'-p'
const identity=(suffix:string,role:string)=>({id:tag+'-'+suffix,role,email:tag+'-'+suffix+'@example.test',status:'ACTIVE',emailVerifiedAt:new Date()})
const a=identity('a','STUDENT'),b=identity('b','STUDENT'),c=identity('c','STUDENT'),d=identity('d','STUDENT')
const author=identity('author','ADMIN'),approver=identity('approver','ADMIN'),other=identity('other','ADMIN')
const archiveOwner=identity('archive','STUDENT'), archiveOther=identity('archive-other','STUDENT')
const supervisor=identity('proposal-supervisor','SUPERVISOR'), secondSupervisor=identity('proposal-other','SUPERVISOR')
const everyone=[a,b,c,d,archiveOwner,archiveOther,author,approver,other,supervisor,secondSupervisor]
const actors=everyone.map(user=>user.id)
const revision=new Date('2026-12-18T11:00:00Z')
const rid=(user:{id:string})=>user.id+'-appeal'
const session=new AsyncLocalStorage<typeof a>()
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({getCurrentUser:async()=>session.getStore()??null,requireUser:async()=>{
  const actor=session.getStore()
  if(!actor)throw Error('TEST_AUTH_REQUIRED')
  return actor
}}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
const booking=await import('../../src/app/api/campus/director/bookings/route')
const interview=await import('../../src/app/api/campus/director/interview/route')
const recommendation=await import('../../src/app/api/campus/director/recommendations/route')
const visits=await import('../../src/app/api/campus/director/reviewer-visits/route')
const keys=['VERCEL_ENV','AACT_CAMPUS_DIRECTOR_QA','AACT_CAMPUS_DIRECTOR_ACADEMIC_QA','AACT_CAMPUS_DIRECTOR_QA_SLOTS','AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID','AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID']
const before=new Map(keys.map(k=>[k,process.env[k]]))
let verified=false

beforeAll(async()=>{
  if(!opt)return
  const [target]=await db.$queryRaw<{name:string}[]>`SELECT current_database() AS name`
  if(target?.name!=='flexible_ci')throw Error('Wrong test database')
  verified=true
  Object.assign(process.env,{VERCEL_ENV:'preview',AACT_CAMPUS_DIRECTOR_QA:'true',
    AACT_CAMPUS_DIRECTOR_QA_REVIEWER_ID:author.id,AACT_CAMPUS_DIRECTOR_QA_APPROVER_ID:approver.id})
  await db.user.createMany({data:everyone.map(user=>({...user,name:'Director test fixture',password:'fixture-never-login'}))})
  await db.program.create({data:{id:pid,slug:pid,titleAr:'برنامج اصطناعي',category:'DIPLOMA',description:'Synthetic Director acceptance'}})
  for(const user of [a,b,c,d]){
    const enrollment=await db.enrollment.create({data:{userId:user.id,programId:pid,status:'ACTIVE'}})
    await db.reopenAppeal.create({data:{id:rid(user),userId:user.id,programId:pid,enrollmentId:enrollment.id,semester:1,
      reason:'Synthetic rejected case',status:'REJECTED',decidedAt:revision,decisionDeadline:revision}})
  }
})
afterAll(async()=>{
  if(verified){
    await db.campusDirectorRecommendation.deleteMany({where:{ownerId:{in:actors}}})
    await db.campusDirectorBooking.deleteMany({where:{ownerId:{in:actors}}})
    await db.notification.deleteMany({where:{userId:{in:actors}}})
    await db.reopenAppeal.deleteMany({where:{userId:{in:actors}}})
    await db.enrollment.deleteMany({where:{programId:pid}})
    await db.program.deleteMany({where:{id:pid}})
    await db.user.deleteMany({where:{id:{in:actors}}})
  }
  for(const [k,v] of before){if(v==null)delete process.env[k];else process.env[k]=v}
  await db.$disconnect()
})

async function call(actor:typeof a,fn:(req:NextRequest)=>Promise<Response>,path:string,body?:object){
  return session.run(actor,async()=>{
    const response=await fn(new NextRequest('http://localhost'+path,body?{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    }:undefined))
    return {status:response.status,body:await response.json()}
  })
}
const proposed=(user:typeof a,startsAt:string)=>({action:'book',caseId:rid(user),caseType:'REOPEN_REJECTED',
  decidedAt:revision.toISOString(),startsAt,summary:'مراجعة القرار الاصطناعي'})
const bPath='/api/campus/director/bookings'
const rPath='/api/campus/director/recommendations'
const needed=opt?test:test.skip

needed('director concurrent bookings serialize the slot and the owner in disposable PostgreSQL',async()=>{
  const first=new Date(Date.now()+10*60_000).toISOString()
  const second=new Date(Date.now()+32*60_000).toISOString()
  const third=new Date(Date.now()+55*60_000).toISOString()
  process.env.AACT_CAMPUS_DIRECTOR_QA_SLOTS=JSON.stringify([first,second,third])
  const sameSlot=await Promise.all([call(a,booking.POST,bPath,proposed(a,first)),call(b,booking.POST,bPath,proposed(b,first))])
  expect(sameSlot.map(x=>x.status).sort()).toEqual([201,409])
  expect(await db.campusDirectorBooking.count({where:{startsAt:new Date(first),ownerId:{in:[a.id,b.id]}}})).toBe(1)
  const sameOwner=await Promise.all([call(c,booking.POST,bPath,proposed(c,second)),call(c,booking.POST,bPath,proposed(c,third))])
  expect(sameOwner.map(x=>x.status).sort()).toEqual([201,409])
  const owned=await db.campusDirectorBooking.findUniqueOrThrow({where:{activeOwnerId:c.id}})
  // Same real booking, explicitly scoped to another owned programme. Only
  // its owner-held active status may cross that boundary, not its time.
  const p2=tag+'-p2'
  await db.program.create({data:{id:p2,slug:p2,titleAr:'برنامج اصطناعي ثانٍ',category:'DIPLOMA',description:'Synthetic scoped booking'}})
  const secondEnrollment=await db.enrollment.create({data:{userId:c.id,programId:p2,status:'ACTIVE'}})
  const {readBoundDirectorFacts}=await import('../../src/lib/campus-bound-director')
  const scope2={kind:'programme' as const,role:'STUDENT',actorId:c.id,programId:p2,enrollmentPairs:[{enrollmentId:secondEnrollment.id,programId:p2}],enrollmentIds:[secondEnrollment.id],admissionIds:[]}
  const capPlan={tools:[{name:'director.case' as const}],excluded:[],strictSource:true}
  const newerId=tag+'-replacement'
  try{
    const different=await session.run(c,()=>readBoundDirectorFacts(scope2,'booking',capPlan))
    expect(different[0].outcome).toBe('answer');expect(different[0].value).toContain('برنامج آخر');expect(different[0].value).not.toContain('بتوقيت غزة')
    const original=await db.reopenAppeal.findUniqueOrThrow({where:{id:rid(c)}})
    await db.reopenAppeal.create({data:{id:newerId,userId:c.id,programId:pid,enrollmentId:original.enrollmentId,semester:original.semester,reason:'Synthetic newer decision',status:'PENDING',decisionDeadline:new Date(Date.now()+60000)}})
    const unlinked=await session.run(c,()=>readBoundDirectorFacts(scope2,'booking',capPlan))
    expect(unlinked[0].outcome).toBe('answer');expect(unlinked[0].value).toContain('لم أتحقق');expect(unlinked[0].value).not.toContain('بتوقيت غزة')
    expect(await db.campusDirectorBooking.count({where:{id:owned.id,activeOwnerId:c.id}})).toBe(1)
  }finally{
    await db.reopenAppeal.deleteMany({where:{id:newerId}})
    await db.enrollment.delete({where:{id:secondEnrollment.id}})
    await db.program.delete({where:{id:p2}})
  }
  const again=await call(c,booking.POST,bPath,proposed(c,owned.startsAt.toISOString()))
  expect(again.status).toBe(200)
  expect(again.body.booking.id).toBe(owned.id)
  expect((await call(c,booking.POST,bPath,{action:'enter',bookingId:owned.id})).body.code).toBe('DIRECTOR_WAITING')
  process.env.AACT_CAMPUS_DIRECTOR_QA_SLOTS=JSON.stringify([new Date(+owned.startsAt+5*60_000).toISOString()])
  const overlap=await call(d,booking.POST,bPath,proposed(d,new Date(+owned.startsAt+5*60_000).toISOString()))
  expect(overlap.body.code).toBe('DIRECTOR_SLOT_TAKEN')
})

needed('director visited case keeps private text and produces exactly one scoped notification and decision',async()=>{
  const now=new Date(),start=new Date(+now-60_000),end=new Date(+now+10*60_000)
  const own=await db.campusDirectorBooking.create({data:{
    ownerId:d.id,caseId:rid(d),caseType:'REOPEN_REJECTED',caseDecidedAt:revision,summary:'Synthetic private summary',
    startsAt:start,endsAt:end,activeStartsAt:start,activeOwnerId:d.id,
  }})
  const preparing=(await call(author,visits.GET,'/api/campus/director/reviewer-visits')).body.visits
    .find((v:{id:string})=>v.id===own.id)
  expect(preparing).toMatchObject({preparing:true,live:false,canRecommend:false})
  expect(preparing.brief.subject).toContain('إعادة فتح')
  expect((await call(other,visits.GET,'/api/campus/director/reviewer-visits')).status).toBe(403)
  expect((await call(author,recommendation.POST,rPath,{
    action:'recommend',id:own.id,rationale:'لا يمكن تسجيل توصية قبل بدء المقابلة',
  })).body.code).toBe('DIRECTOR_BOOKING_CLOSED')
  expect((await call(d,booking.POST,bPath,{action:'enter',bookingId:own.id})).body.code).toBe('DIRECTOR_IN_SESSION')
  expect((await call(author,visits.GET,'/api/campus/director/reviewer-visits')).body.visits.some((v:{id:string})=>v.id===own.id)).toBe(true)
  const iPath='/api/campus/director/interview?booking='+own.id
  const text={body:'رسالة اختبار',messageKey:'fixture-replay-1234'}
  expect((await call(d,interview.POST,iPath,text)).status).toBe(200)
  expect((await call(d,interview.POST,iPath,text)).body.messages).toHaveLength(1)
  expect((await call(author,interview.POST,iPath,{...text,body:'رد المراجع'})).body.messages).toHaveLength(2)
  expect((await call(approver,interview.GET,iPath)).status).toBe(404)
  expect((await call(b,interview.GET,iPath)).status).toBe(404)
  expect((await call(d,booking.POST,bPath,{action:'end',bookingId:own.id})).status).toBe(200)
  expect((await call(d,interview.GET,iPath)).body.code).toBe('DIRECTOR_BOOKING_CLOSED')
  const make={action:'recommend',id:own.id,rationale:'مبررات اصطناعية لا تغيّر القرار الرسمي'}
  const raced=await Promise.all([call(author,recommendation.POST,rPath,make),call(author,recommendation.POST,rPath,make)])
  expect(raced.filter(x=>x.status===201)).toHaveLength(1)
  expect(raced.every(x=>[200,201,409].includes(x.status))).toBe(true)
  const saved=await db.campusDirectorRecommendation.findUniqueOrThrow({where:{bookingId:own.id}})
  expect(await db.notification.count({where:{userId:approver.id,link:'/campus/director/recommendations/'+saved.id}})).toBe(1)
  expect((await call(other,recommendation.POST,rPath,{action:'approve',id:saved.id})).status).toBe(403)
  const ownerView=await call(d,recommendation.GET,rPath+'?id='+saved.id)
  expect(ownerView.body.recommendations[0].rationale).toBeUndefined()
  expect((await call(b,recommendation.GET,rPath+'?id='+saved.id)).status).toBe(404)
  const decided=await Promise.all([
    call(approver,recommendation.POST,rPath,{action:'approve',id:saved.id}),
    call(approver,recommendation.POST,rPath,{action:'reject',id:saved.id,reason:'سبب القرار الاصطناعي'}),
  ])
  expect(decided.map(x=>x.status).sort()).toEqual([200,409])
  expect((await db.reopenAppeal.findUniqueOrThrow({where:{id:rid(d)}})).status).toBe('REJECTED')
})

needed('rejection reason stays private and execution requires a second, verified platform decision',async()=>{
  const fixture=async(owner:typeof a)=>{
    const at=Date.now()
    const booking=await db.campusDirectorBooking.create({data:{
      ownerId:owner.id,caseId:rid(owner),caseType:'REOPEN_REJECTED',caseDecidedAt:revision,summary:'طلب تجريبي',
      startsAt:new Date(at-120000),endsAt:new Date(at-1000),enteredAt:new Date(at-60000),closedAt:new Date(at-2000),state:'ENDED',
    }})
    const made=await call(author,recommendation.POST,rPath,{action:'recommend',id:booking.id,rationale:'توصية اصطناعية لإعادة النظر'})
    expect(made.status).toBe(201)
    return String(made.body.recommendation.id)
  }
  const rejected=await fixture(a)
  const reject={id:rejected,action:'reject',reason:'المستندات المقدمة لا تكفي'}
  expect((await call(approver,recommendation.POST,rPath,{...reject,reason:' '})).status).toBe(400)
  for(let i=0;i<2;i++)expect((await call(approver,recommendation.POST,rPath,reject)).status).toBe(200)
  expect((await call(a,recommendation.GET,rPath+'?id='+rejected)).body.recommendations[0].rejectionReason).toBe(reject.reason)
  expect((await call(b,recommendation.GET,rPath+'?id='+rejected)).status).toBe(404)
  expect(await db.notification.count({where:{userId:a.id,link:'/campus/director?decision='+rejected}})).toBe(1)

  const id=await fixture(b)
  const post=(action:string,ref?:string)=>call(approver,recommendation.POST,rPath,{id,action,ref})
  expect((await post('approve')).body.code).toBe('APPROVED_NOT_EXECUTED')
  expect((await post('verify','REOPEN_REJECTED:'+rid(a))).status).toBe(409)
  const {createReopenAppeal,decideReopenAppeal}=await import('../../src/lib/reopen-appeals')
  const official=await createReopenAppeal(db,{userId:b.id,programId:pid,semester:1,reason:'إعادة نظر رسمية بعد التوصية'})
  if(!official.ok)throw Error(official.code)
  const appealId=official.appeal.id
  try{
    const ref='REOPEN_REJECTED:'+appealId
    expect((await post('verify',ref)).status).toBe(409)
    const decision=await decideReopenAppeal(db,{actor:approver,approve:true,appealId})
    expect(decision.ok).toBe(true)
    expect((await call(approver,recommendation.GET,rPath+'?proof=1&id='+id)).body.evidence.ref).toBe(ref)
    expect((await post('verify',ref+'wrong')).status).toBe(409)
    expect((await call(author,recommendation.POST,rPath,{id,action:'verify',ref})).status).toBe(403)
    await Promise.all([post('verify',ref),post('verify',ref)])
    expect((await post('verify',ref)).body.code).toBe('EXECUTED')
    const listed=await call(approver,recommendation.GET,rPath+'?status=EXECUTED')
    expect(listed.body.recommendations.map((r:{id:string})=>r.id)).toContain(id)
    const saved=await db.campusDirectorRecommendation.findUniqueOrThrow({where:{id}})
    expect(saved.executionRef).toBe(ref)
    expect(saved.executedById).toBe(approver.id)
    expect(await db.notification.count({where:{userId:b.id,link:'/campus/director?decision='+id}})).toBe(2)
    expect((await db.reopenAppeal.findUniqueOrThrow({where:{id:rid(b)}})).status).toBe('REJECTED')
  }finally{
    await db.notificationOutbox.deleteMany({where:{idempotencyKey:{contains:appealId}}})
  }
})

needed('only a complete approved installment plan on the original admission proves execution',async()=>{
  const admission={userId:c.id,email:c.email,fullName:'QA',phone:'000',country:'QA',education:'OTHER',program:'QA',programId:pid}
  const scope={userId:c.id,programId:pid,admissionId:tag+'-app',requestedInitialAmount:30}
  try{
    for(const id of [scope.admissionId,tag+'-another']){
      await db.admissionApplication.create({data:{...admission,id,reference:id}})
    }
    const old=await db.tuitionInstallmentAppeal.create({data:{...scope,status:'REJECTED',decidedAt:revision,adminNote:'QA reason'}})
    const at=Date.now()
    const visit=await db.campusDirectorBooking.create({data:{
      ownerId:c.id,caseType:'INSTALLMENT_REJECTED',caseId:old.id,caseDecidedAt:revision,summary:'تقسيط تجريبي',
      startsAt:new Date(at-360000),endsAt:new Date(at-240000),enteredAt:new Date(at-300000),closedAt:new Date(at-241000),state:'ENDED',
    }})
    const made=await call(author,recommendation.POST,rPath,{action:'recommend',id:visit.id,rationale:'مراجعة قرار التقسيط السابق'})
    expect(made.status).toBe(201)
    const id=made.body.recommendation.id
    const details=await call(approver,recommendation.GET,rPath+'?id='+id)
    expect(details.body.recommendations[0].brief.decision).toBe('QA reason')
    expect((await call(approver,recommendation.POST,rPath,{id,action:'approve'})).status).toBe(200)
    const proof=async()=> (await call(approver,recommendation.GET,rPath+'?proof=1&id='+id)).body.evidence
    const plan={...scope,status:'APPROVED',approvedInitialAmount:30,firstSemesterRequiredAmount:60,finalRequiredAmount:90,
      decidedById:approver.id,createdAt:new Date(),decidedAt:new Date()}
    await db.tuitionInstallmentAppeal.create({data:{...plan,admissionId:tag+'-another'}})
    expect(await proof()).toBeNull()
    const row=await db.tuitionInstallmentAppeal.create({data:{...plan,finalRequiredAmount:null}})
    expect(await proof()).toBeNull()
    await db.tuitionInstallmentAppeal.update({where:{id:row.id},data:{finalRequiredAmount:90}})
    const ref='INSTALLMENT_REJECTED:'+row.id
    expect((await proof()).ref).toBe(ref)
    expect((await call(approver,recommendation.POST,rPath,{id,action:'verify',ref})).body.code).toBe('EXECUTED')
    expect((await db.tuitionInstallmentAppeal.findUniqueOrThrow({where:{id:old.id}})).status).toBe('REJECTED')
  }finally{
    await db.tuitionInstallmentAppeal.deleteMany({where:{userId:c.id,programId:pid}})
    await db.admissionApplication.deleteMany({where:{userId:c.id,programId:pid}})
  }
})


needed('owner recommendation history pages tied rows without disclosing another account',async()=>{
  const startsAt=new Date(+revision-60_000)
  const ownedIds=Array.from({length:53},(_,i)=>tag+'-archive-'+String(i).padStart(3,'0'))
  const foreignId=tag+'-archive-foreign'
  const ids=[...ownedIds,foreignId]
  const who=(id:string)=>id===foreignId?archiveOther.id:archiveOwner.id
  const caseId=(id:string)=>who(id)+'-case'
  await db.campusDirectorBooking.createMany({data:ids.map(id=>({
    id:id+'-booking',ownerId:who(id),caseId:caseId(id),caseType:'REOPEN_REJECTED',
    caseDecidedAt:revision,summary:'أرشيف اصطناعي',state:'ENDED',startsAt,endsAt:revision,
    enteredAt:startsAt,closedAt:revision,
  }))})
  await db.campusDirectorRecommendation.createMany({data:ids.map(id=>({
    id,bookingId:id+'-booking',ownerId:who(id),programId:pid,caseId:caseId(id),caseType:'REOPEN_REJECTED',
    caseDecidedAt:revision,authorId:author.id,approverId:approver.id,rationale:'نص خاص لا يراه صاحب القضية',
    createdAt:revision,
  }))})
  const first=await call(archiveOwner,recommendation.GET,rPath)
  const second=await call(archiveOwner,recommendation.GET,rPath+'?cursor='+first.body.nextCursor)
  const third=await call(archiveOwner,recommendation.GET,rPath+'?cursor='+second.body.nextCursor)
  expect([first,second,third].map(p=>p.status)).toEqual([200,200,200])
  expect([first,second,third].map(p=>p.body.recommendations.length)).toEqual([25,25,3])
  const rows=[first,second,third].flatMap(p=>p.body.recommendations as {id:string;rationale?:string}[])
  expect(rows.map(r=>r.id)).toEqual([...ownedIds].reverse())
  expect(rows.every(r=>r.rationale===undefined)).toBe(true)
  expect(third.body.nextCursor).toBeNull()
  expect((await call(archiveOwner,recommendation.GET,rPath+'?cursor='+foreignId)).body.code).toBe('DIRECTOR_INVALID_CURSOR')
  expect((await call(archiveOwner,recommendation.GET,rPath+'?id='+foreignId)).status).toBe(404)
  const direct=await call(archiveOwner,recommendation.GET,rPath+'?id='+ownedIds[0])
  expect(direct.body.recommendations.map((x:{id:string})=>x.id)).toEqual([ownedIds[0]])
  expect(direct.body.nextCursor).toBeNull()
})


needed('assigned supervisor can book only a rejected shared curriculum proposal, after preview opt-in',async()=>{
  const admissionId=tag+'-proposal-admission'
  const sharedUnit=tag+'-shared',cohortUnit=tag+'-cohort-unit',cohort=tag+'-cohort',version=tag+'-curriculum'
  const shared=tag+'-proposal-shared',privateProposal=tag+'-proposal-private',pending=tag+'-proposal-pending',foreign=tag+'-proposal-foreign'
  const at=new Date(Date.now()-60_000)
  const startsAt=new Date(Date.now()+120*60_000).toISOString()
  process.env.AACT_CAMPUS_DIRECTOR_QA_SLOTS=JSON.stringify([startsAt])
  delete process.env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA
  expect((await call(supervisor,booking.GET,bPath)).status).toBe(403)
  process.env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA='true'
  try{
    expect((await call(supervisor,booking.GET,bPath)).body.cases).toEqual([])
    await db.admissionApplication.create({data:{id:admissionId,userId:a.id,email:a.email,fullName:'QA',phone:'000',
      country:'QA',education:'OTHER',program:'QA',programId:pid,reference:admissionId,supervisorId:supervisor.id}})
    await db.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id}})
    await db.learningCohort.create({data:{id:cohort,programId:pid,title:'QA cohort',planRevision:1,startPolicy:'IMMEDIATE'}})
    await db.cohortCurriculumVersion.create({data:{id:version,cohortId:cohort,planRevision:1,revision:1,manifest:{},createdById:author.id}})
    await db.unit.createMany({data:[
      {id:sharedUnit,programId:pid,title:'وحدة مشتركة اصطناعية',content:'[]',order:1},
      {id:cohortUnit,programId:pid,title:'وحدة دفعة اصطناعية',content:'[]',order:2,cohortCurriculumVersionId:version},
    ]})
    const row={programId:pid,supervisorId:supervisor.id,unitId:sharedUnit,kind:'EDIT',title:'اقتراح اصطناعي',
      details:'مقترح تجريبي خاص بقاعدة الاختبار',createdAt:new Date(+at-30_000),status:'REJECTED',resolvedAt:at,resolvedById:approver.id}
    await db.supervisorUnitProposal.createMany({data:[
      {...row,id:shared},{...row,id:privateProposal,unitId:cohortUnit},
      {...row,id:pending,status:'PENDING',resolvedAt:null,resolvedById:null},
      {...row,id:foreign,supervisorId:secondSupervisor.id},
    ]})
    const listed=await call(supervisor,booking.GET,bPath)
    expect(listed.status).toBe(200)
    expect(listed.body.cases).toEqual([{caseId:shared,type:'UNIT_PROPOSAL_REJECTED',programId:pid,decidedAt:at.toISOString(),
      caseTitle:'اقتراح اصطناعي',programTitle:'برنامج اصطناعي'}])
    const propose=(caseId:string)=>({action:'book',caseId,caseType:'UNIT_PROPOSAL_REJECTED',
      decidedAt:at.toISOString(),startsAt,summary:'مراجعة اقتراح الوحدة المشتركة'})
    expect((await call(supervisor,booking.POST,bPath,propose(privateProposal))).status).toBe(409)
    expect((await call(supervisor,booking.POST,bPath,propose(foreign))).status).toBe(409)
    expect((await call(secondSupervisor,booking.POST,bPath,propose(foreign))).status).toBe(409)
    const booked=await call(supervisor,booking.POST,bPath,propose(shared))
    expect(booked.status).toBe(201)
    const id=String(booked.body.booking.id)
    // Bring forward only the disposable clock fixture, without faking entry or approval.
    const starts=new Date(Date.now()-30_000),ends=new Date(Date.now()+5*60_000)
    await db.campusDirectorBooking.update({where:{id},data:{startsAt:starts,activeStartsAt:starts,endsAt:ends}})
    expect((await call(supervisor,booking.POST,bPath,{action:'enter',bookingId:id})).body.code).toBe('DIRECTOR_IN_SESSION')
    const interviewPath='/api/campus/director/interview?booking='+id
    expect((await call(secondSupervisor,interview.GET,interviewPath)).status).toBe(404)
    expect((await call(supervisor,interview.POST,interviewPath,{body:'مراجعة المقترح الاصطناعي',messageKey:'supervisor-proposal-qa'})).status).toBe(200)
    expect((await call(author,interview.GET,interviewPath)).body.messages).toHaveLength(1)
    expect((await call(supervisor,booking.POST,bPath,{action:'end',bookingId:id})).status).toBe(200)
    const request={id,action:'recommend',rationale:'مراجعة موثقة للمقترح المشترك فقط'}
    expect((await call(author,recommendation.POST,rPath,request)).status).toBe(201)
    await call(author,recommendation.POST,rPath,request)
    const recommendationRow=await db.campusDirectorRecommendation.findUniqueOrThrow({where:{bookingId:id}})
    const resultId=recommendationRow.id
    expect(recommendationRow).toMatchObject({ownerId:supervisor.id,programId:pid,caseType:'UNIT_PROPOSAL_REJECTED',caseId:shared})
    expect(await db.notification.count({where:{userId:approver.id,link:'/campus/director/recommendations/'+resultId}})).toBe(1)
    const details=await call(approver,recommendation.GET,rPath+'?id='+resultId)
    expect(details.body.recommendations[0].brief.subject).toContain('رفض مقترح المنهج المشترك')
    expect((await call(author,recommendation.POST,rPath,{id:resultId,action:'approve'})).status).toBe(403)
    const approve={id:resultId,action:'approve'}
    expect((await call(approver,recommendation.POST,rPath,approve)).body.code).toBe('APPROVED_NOT_EXECUTED')
    await call(approver,recommendation.POST,rPath,approve)
    expect(await db.notification.count({where:{userId:supervisor.id,link:'/campus/director?decision='+resultId}})).toBe(1)
    expect((await call(approver,recommendation.POST,rPath,{id:resultId,action:'verify',ref:shared})).status).toBe(409)
    expect((await call(secondSupervisor,recommendation.GET,rPath+'?id='+resultId)).status).toBe(404)
    const own=await call(supervisor,recommendation.GET,rPath+'?id='+resultId)
    expect(own.body.recommendations[0]).toMatchObject({officialDecision:'ORIGINAL_REJECTION',status:'APPROVED_NOT_EXECUTED'})
    expect(own.body.recommendations[0].rationale).toBeUndefined()
    await db.admissionApplication.update({where:{id:admissionId},data:{supervisorId:null}})
    const removed=await call(supervisor,booking.GET,bPath)
    expect(removed.body.cases).toEqual([])
    const stale=await call(supervisor,recommendation.GET,rPath+'?id='+resultId)
    expect(stale.body.recommendations[0].officialDecision).toBe('CHANGED_OR_UNAVAILABLE')
    expect((await db.supervisorUnitProposal.findUniqueOrThrow({where:{id:shared}})).status).toBe('REJECTED')
  }finally{
    delete process.env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA
    await db.supervisorUnitProposal.deleteMany({where:{id:{in:[shared,privateProposal,pending,foreign]}}})
    await db.unit.deleteMany({where:{id:{in:[sharedUnit,cohortUnit]}}})
    await db.cohortCurriculumVersion.deleteMany({where:{id:version}})
    await db.learningCohort.deleteMany({where:{id:cohort}})
    await db.programLearningPlan.deleteMany({where:{programId:pid}})
    await db.admissionApplication.deleteMany({where:{id:admissionId}})
  }
})


needed('brief shows only exact academic review states and never grades, remarks or execution',async()=>{
  const own=await db.enrollment.findUniqueOrThrow({where:{userId_programId:{userId:a.id,programId:pid}}})
  const unitId=tag+'-brief-unit', exam=tag+'-brief-exam', semester=tag+'-brief-semester', source=tag+'-brief-reopen'
  const exception=tag+'-brief-exception'
  const secret='SYNTHETIC_PRIVATE_GRADE_REMARK'
  try{
    await db.unit.create({data:{id:unitId,programId:pid,semester:1,order:1,title:'وحدة اختبار',content:'[]'}})
    await db.exam.create({data:{id:exam,unitId,title:'اختبار وحدة'}})
    await db.examAttempt.createMany({data:[
      {userId:a.id,examId:exam,status:'GRADED',appealStatus:'REVIEWED',appealResponse:secret,score:71},
      {userId:b.id,examId:exam,status:'GRADED',appealStatus:'PENDING',appealResponse:secret,score:88},
    ]})
    await db.programExam.create({data:{id:semester,programId:pid,semester:1,title:'اختبار فصل'}})
    await db.programExamAttempt.create({data:{userId:a.id,examId:semester,status:'GRADED',appealStatus:'PENDING',appealResponse:secret,score:62}})
    await db.exceptionalReview.create({data:{id:exception,userId:a.id,programId:pid,enrollmentId:own.id,semester:1,
      reason:'سبب اختباري',status:'DECIDED',decisionNote:secret,decidedById:approver.id,createdAt:new Date(Date.now()-3000),decidedAt:new Date()}})
    await db.reopenAppeal.create({data:{id:source,userId:a.id,programId:pid,enrollmentId:own.id,unitId,semester:1,
      reason:'التماس وحدة اصطناعي',status:'REJECTED',decidedAt:revision,decisionDeadline:revision}})
    const {directorBrief}=await import('../../src/lib/campus-director-brief')
    const scope={ownerId:a.id,caseType:'REOPEN_REJECTED',caseDecidedAt:revision}
    const unit=await directorBrief({...scope,caseId:source})
    const term=await directorBrief({...scope,caseId:rid(a)})
    expect(unit?.academicStatuses).toEqual([{source:'UNIT',state:'REVIEWED'}])
    expect(term?.academicStatuses).toEqual([{source:'SEMESTER',state:'PENDING'},{source:'EXCEPTIONAL',state:'DECIDED'}])
    expect(JSON.stringify([unit,term])).not.toContain(secret)
    expect(await directorBrief({...scope,caseId:source,ownerId:b.id})).toBeNull()
    expect((await db.reopenAppeal.findUniqueOrThrow({where:{id:source}})).status).toBe('REJECTED')
  }finally{
    await db.reopenAppeal.deleteMany({where:{id:source}})
    await db.exceptionalReview.deleteMany({where:{id:exception}})
    await db.examAttempt.deleteMany({where:{examId:exam,userId:{in:[a.id,b.id]}}})
    await db.programExamAttempt.deleteMany({where:{examId:semester,userId:a.id}})
    await db.exam.deleteMany({where:{id:exam,unitId}})
    await db.programExam.deleteMany({where:{id:semester,programId:pid}})
    await db.unit.deleteMany({where:{id:unitId,programId:pid}})
  }
})
