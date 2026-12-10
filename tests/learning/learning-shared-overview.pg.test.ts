import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const u=new URL(url);if(u.hostname!=='127.0.0.1'||u.pathname!=='/flexible_ci')throw Error('disposable loopback flexible_ci database required')}
const pg=url?test:test.skip
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const stem='overview-'+crypto.randomUUID(),pid=stem+'p',other=stem+'q',supervisor=stem+'s',student=stem+'u',a=stem+'a',b=stem+'b',foreign=stem+'f',admission=stem+'app'
let actor={role:'SUPERVISOR',id:supervisor}
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
mock.module('@/lib/db',()=>({db}))
const {GET:directory}=await import('../../src/app/api/learning-shared-message-recipients/route')
const {GET}=await import('../../src/app/api/learning-shared-overview/route')
const get=(q='')=>GET(new NextRequest('http://localhost/api/learning-shared-overview?programId='+pid+'&'+q))
const recipients=(q='')=>directory(new NextRequest('http://localhost/api/learning-shared-message-recipients?programId='+pid+'&'+q))
const secondAdmission=stem+'another-admission'
const time=new Date('2026-12-01T12:00:00.000Z')
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:[{id:supervisor,role:'SUPERVISOR'},{id:student,role:'STUDENT'}].map(u=>({...u,password:'fixture',name:'Fixture',email:u.id+'@aact.test'}))})
  await db.program.createMany({data:[pid,other].map(id=>({id,slug:id,titleAr:id,description:id,category:'DIPLOMA',price:350}))})
  await db.programLearningPlan.createMany({data:[pid,other].map(programId=>({programId,supervisorId:supervisor}))})
  await db.learningCohort.createMany({data:[a,b,foreign].map(id=>({id,title:id,programId:id===foreign?other:pid,planRevision:1,startPolicy:'MINIMUM',minimumStudents:2,maximumStudents:10}))})
  await db.admissionApplication.create({data:{id:admission,reference:admission,fullName:'Fixture',email:student+'@aact.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:pid,programId:pid,userId:student,supervisorId:supervisor,status:'AWAITING_TUITION',approvedAt:time}})
  const original=await db.admissionApplication.findUniqueOrThrow({where:{id:admission},select:{fullName:true,email:true,phone:true,country:true,education:true,program:true,programId:true,userId:true,supervisorId:true,status:true,approvedAt:true}})
  await db.admissionApplication.create({data:{...original,id:secondAdmission,reference:secondAdmission}})
  await db.payment.createMany({data:['APPLICATION_FEE','TUITION'].map(purpose=>({purpose,status:'PAID',amount:purpose==='TUITION'?350:30,userId:student,admissionId:admission,description:'fixture',invoiceNo:admission+purpose}))})
  await db.learningWaitingRegistration.create({data:{admissionId:admission,userId:student,programId:pid,cohortId:a}})
  await db.learningMaterialMilestone.create({data:{programId:pid,title:'Late',semester:1,dueAt:new Date(0)}})
  for(const [id,cohort] of [[a+'s',a],[b+'s',b]]){
    await db.lectureSeries.create({data:{id,programId:pid,cohortId:cohort,createdById:supervisor,supervisorId:supervisor,title:'Session',durationMin:30,sessions:{create:{title:'Session',startsAt:time,endsAt:time,status:cohort===a?'ENDED':'CANCELLED'}}}})
  }
  await db.auditLog.createMany({data:Array.from({length:32},(_,i)=>({id:stem+'log'+String(i).padStart(2,'0'),actorName:'Reviewer',action:'LEARNING_COHORT_UPDATED',entity:'LearningCohort',entityId:a,createdAt:time,details:'{"previousStatus":"COLLECTING","private":"hidden"}'}))})
  await db.auditLog.create({data:{id:stem+'decision',actorName:'Reviewer',action:'LEARNING_TEACHING_APPROVE',entity:'LearningCohort',entityId:a,createdAt:time}})
  await db.auditLog.createMany({data:[b,foreign].map(id=>({id:id+'log',actorName:'Other',action:'LEARNING_COHORT_CREATED',entity:'LearningCohort',entityId:id,createdAt:time}))})
})
afterAll(async()=>{
  if(url){
    await db.auditLog.deleteMany({where:{id:{startsWith:stem}}})
    await db.learningWaitingRegistration.deleteMany({where:{programId:pid}})
    await db.payment.deleteMany({where:{admissionId:admission}})
    await db.admissionApplication.deleteMany({where:{id:{in:[admission,secondAdmission]}}})
    await db.lectureSeries.deleteMany({where:{programId:pid}})
    await db.program.deleteMany({where:{id:{in:[pid,other]}}})
    await db.user.deleteMany({where:{id:{in:[supervisor,student]}}})
  }
  await db.$disconnect()
})
pg('role, assigned plan and program-cohort binding checked before reading report',async()=>{
  actor={role:'STUDENT',id:student};expect((await get()).status).toBe(403)
  actor={role:'SUPERVISOR',id:student};expect((await get()).status).toBe(404)
  actor={role:'ADMIN',id:supervisor};expect((await get('cohortId='+foreign)).status).toBe(404)
  expect((await get('from=2026-02-30')).status).toBe(400)
  actor={role:'SUPERVISOR',id:supervisor}
})
pg('metrics reflect the selected cohort, distinguish calendar/receipt and exclude other cohorts',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const r=await get('cohortId='+a)
  expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toContain('no-store')
  const data=await r.json()
  expect(data.waiting).toEqual({waiting:1,financeEligible:1,launchEligible:1})
  expect(data.sessions).toEqual({ENDED:1});expect(data.material.overdue).toBe(1);expect(data.selected.minimumStudents).toBe(2)
  const otherView=await (await get('cohortId='+b)).json()
  expect(otherView.waiting.waiting).toBe(0);expect(otherView.sessions).toEqual({CANCELLED:1})
  await db.payment.updateMany({where:{admissionId:admission,purpose:'TUITION'},data:{status:'UNPAID'}})
  const changed=await (await get('cohortId='+a)).json()
  expect(changed.waiting).toEqual({waiting:1,financeEligible:0,launchEligible:0});expect(changed.activated).toBe(0)
  expect(JSON.stringify(changed)).not.toContain('@aact.test')
})
pg('shared launch readiness excludes self-study and claimed refunds without changing payments',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const planSelect={status:true,approvedAt:true,deferredEnrollmentEnabled:true,teachingMode:true,contentPolicy:true} as const
  const programSelect={active:true,academicApproved:true,academicReadinessStatus:true} as const
  const cohortSelect={status:true,scheduledStartAt:true,minimumStudents:true} as const
  const plan=await db.programLearningPlan.findUniqueOrThrow({where:{programId:pid},select:planSelect})
  const program=await db.program.findUniqueOrThrow({where:{id:pid},select:programSelect})
  const cohort=await db.learningCohort.findUniqueOrThrow({where:{id:a},select:cohortSelect})
  const tuition=await db.payment.findFirstOrThrow({where:{admissionId:admission,purpose:'TUITION'}})
  const refund=stem+'-read-only-refund'
  try{
    await db.programLearningPlan.update({where:{programId:pid},data:{status:'APPROVED',approvedAt:time,deferredEnrollmentEnabled:true,teachingMode:'HUMAN_LED',contentPolicy:'PRELOADED'}})
    await db.program.update({where:{id:pid},data:{active:true,academicApproved:true,academicReadinessStatus:'APPROVED'}})
    await db.learningCohort.update({where:{id:a},data:{status:'SCHEDULE_APPROVED',scheduledStartAt:time,minimumStudents:1}})
    await db.payment.update({where:{id:tuition.id},data:{status:'PAID'}})
    const overview=async()=>{
      const response=await get('cohortId='+a)
      expect(response.status).toBe(200)
      const {waiting,launchReady}=await response.json()
      return {waiting,launchReady}
    }
    const eligible=await overview()
    await db.admissionApplication.update({where:{id:admission},data:{studyModeChoice:'AI_SELF_STUDY'}})
    const switched=await overview()
    await db.admissionApplication.update({where:{id:admission},data:{studyModeChoice:'HUMAN_LECTURER'}})
    await db.programLearningPlan.update({where:{programId:pid},data:{teachingMode:'SELF_STUDY'}})
    const mismatched=await overview()
    await db.programLearningPlan.update({where:{programId:pid},data:{teachingMode:'HUMAN_LED'}})
    await db.admissionApplication.update({where:{id:admission},data:{studyModeChoice:null}})
    await db.learningCohortRefundRequest.create({data:{id:refund,cohortId:a,programId:pid,userId:student,admissionId:admission,
      requestedById:supervisor,dueCents:35000,reason:'Synthetic read-only fixture',status:'REQUESTED',
      claims:{create:{paymentId:tuition.id,amountCents:35000,currency:'USD'}},
    }})
    const pending=await overview()
    await db.learningCohortRefundRequest.update({where:{id:refund},data:{status:'PAID'}})
    const settled=await overview()
    expect({eligible,switched,mismatched,pending,settled}).toEqual({
      eligible:{waiting:{waiting:1,financeEligible:1,launchEligible:1},launchReady:true},
      switched:{waiting:{waiting:1,financeEligible:1,launchEligible:0},launchReady:false},
      mismatched:{waiting:{waiting:1,financeEligible:1,launchEligible:0},launchReady:false},
      pending:{waiting:{waiting:1,financeEligible:0,launchEligible:0},launchReady:false},
      settled:{waiting:{waiting:1,financeEligible:0,launchEligible:0},launchReady:false},
    })
    const sibling=await get('cohortId='+b).then(r=>r.json())
    expect(sibling.waiting).toEqual({waiting:0,financeEligible:0,launchEligible:0})
    expect(await db.payment.findUniqueOrThrow({where:{id:tuition.id}})).toMatchObject({status:'PAID',amount:tuition.amount})
    expect(await db.enrollment.count({where:{programId:pid,userId:student}})).toBe(0)
  }finally{
    await db.learningCohortRefundRequest.deleteMany({where:{id:refund}})
    await db.payment.update({where:{id:tuition.id},data:{status:tuition.status}})
    await db.admissionApplication.update({where:{id:admission},data:{studyModeChoice:null}})
    await db.learningCohort.update({where:{id:a},data:cohort})
    await db.programLearningPlan.update({where:{programId:pid},data:plan})
    await db.program.update({where:{id:pid},data:program})
  }
})
pg('lecture metrics follow the clock and ignore attendance from cancelled or postponed slots',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const current=new Date(),past=new Date(current.getTime()-60000),future=new Date(current.getTime()+60000)
  const cases=['past','current','future','postponed'].map(kind=>stem+'-clock-'+kind)
  try{
    await db.lectureSession.createMany({data:[
      {id:cases[0],seriesId:a+'s',title:'Elapsed clock',startsAt:past,endsAt:new Date(current.getTime()-1),status:'SCHEDULED'},
      {id:cases[1],seriesId:a+'s',title:'Current clock',startsAt:past,endsAt:future,status:'SCHEDULED'},
      {id:cases[2],seriesId:a+'s',title:'Future clock',startsAt:future,endsAt:new Date(future.getTime()+60000),status:'SCHEDULED'},
      {id:cases[3],seriesId:a+'s',title:'Postponed clock',startsAt:past,endsAt:future,status:'RESCHEDULED'},
    ]})
    const cancelled=await db.lectureSession.findFirstOrThrow({where:{seriesId:b+'s',status:'CANCELLED'}})
    await db.lectureAttendance.createMany({data:[
      {sessionId:cases[0],userId:student,status:'PRESENT'},
      {sessionId:cases[1],userId:student,status:'JOINED'},
      {sessionId:cases[3],userId:student,status:'ABSENT'},
      {sessionId:cancelled.id,userId:student,status:'ABSENT'},
    ]})
    const view=await get('cohortId='+a).then(r=>r.json())
    expect(view.sessions).toEqual({ENDED:2,LIVE:1,SCHEDULED:1,RESCHEDULED:1})
    expect(view.attendance).toEqual({PRESENT:1,JOINED:1})
    expect((await get('cohortId='+b).then(r=>r.json())).attendance).toEqual({})
  }finally{
    await db.lectureAttendance.deleteMany({where:{userId:student}})
    await db.lectureSession.deleteMany({where:{id:{in:cases}}})
  }
})
pg('shared minimum reports active eligible members of the selected organizational cohort',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const uids=[stem+'active-member',stem+'old-member',stem+'released-member']
  const enrollments=uids.map(id=>id+'-enrollment')
  await db.user.createMany({data:uids.map(id=>({id,name:'Synthetic member',email:id+'@aact.test',role:'STUDENT',status:'ACTIVE',password:'fixture'}))})
  try{
    await db.enrollment.createMany({data:uids.map((id,index)=>({id:enrollments[index],userId:id,programId:pid,status:'ACTIVE',
      ...(index===1?{renewedUntil:new Date('2020-01-01T00:00:00.000Z')}:{})}))})
    await db.learningCohortMember.createMany({data:enrollments.map((enrollmentId,index)=>({enrollmentId,cohortId:b,releasedAt:index===2?time:null}))})
    const mine=await get('cohortId='+b).then(r=>r.json())
    expect(mine.enrolled).toEqual({count:2,eligible:1})
    expect(mine.waiting).toEqual({waiting:0,financeEligible:0,launchEligible:0})
    expect((await get('cohortId='+a).then(r=>r.json())).enrolled).toEqual({count:0,eligible:0})
    expect((await get().then(r=>r.json())).enrolled).toEqual({count:2,eligible:1})
    expect(JSON.stringify(mine)).not.toContain('Synthetic member')
    expect(JSON.stringify(mine)).not.toContain('@aact.test')

    // Historic data may still carry a roster link after a refund is recorded.
    // The roster size is unchanged; only the scheduling eligibility differs.
    const refund=await db.learningCohortRefundRequest.create({data:{cohortId:b,programId:pid,userId:uids[0],enrollmentId:enrollments[0],
      requestedById:supervisor,reason:'Synthetic historical refund',dueCents:10000,status:'REQUESTED'}})
    const current=async()=>(await get('cohortId='+b).then(r=>r.json())).enrolled
    const pending=await current()
    await db.learningCohortRefundRequest.update({where:{id:refund.id},data:{status:'REJECTED'}})
    const rejected=await current()
    await db.learningCohortRefundRequest.update({where:{id:refund.id},data:{status:'PAID'}})
    const paid=await current()
    expect({pending,rejected,paid}).toEqual({
      pending:{count:2,eligible:0},rejected:{count:2,eligible:1},paid:{count:2,eligible:0},
    })
    expect((await get('cohortId='+a).then(r=>r.json())).enrolled).toEqual({count:0,eligible:0})
    expect(await db.enrollment.findUniqueOrThrow({where:{id:enrollments[0]}})).toMatchObject({status:'ACTIVE'})
  }finally{
    await db.learningCohortRefundRequest.deleteMany({where:{userId:{in:uids}}})
    await db.enrollment.deleteMany({where:{id:{in:enrollments}}})
    await db.user.deleteMany({where:{id:{in:uids}}})
  }
})
pg('immutable scoped audit pagination works on timestamp ties; date/action filters, no raw secret',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const q='cohortId='+a+'&from=2026-12-01&until=2026-12-01&action=LEARNING_COHORT_UPDATED'
  const first=(await (await get(q)).json()).audit
  expect(first.events.length).toBe(30);expect(JSON.stringify(first)).not.toContain('hidden')
  const last=(await (await get(q+'&beforeTime='+encodeURIComponent(first.next.at)+'&beforeId='+encodeURIComponent(first.next.id))).json()).audit
  expect(last.events.length).toBe(2);expect(last.next).toBeNull()
  expect(new Set([...first.events,...last.events].map(e=>e.id)).size).toBe(32)
  expect((await (await get('cohortId='+a+'&action=LEARNING_COHORT_CREATED')).json()).audit.events.length).toBe(0)
  expect((await (await get('until=2026-11-30')).json()).audit.events.length).toBe(0)
  expect((await (await get('action=LEARNING_COHORT_CREATED')).json()).audit.events.map((e:{id:string})=>e.id)).toEqual([b+'log'])
})

pg('material audience filter follows immutable history and paginates after excluding unrelated events',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const action='LEARNING_MATERIAL_UPDATED'
  const material=stem+'audit-material',external=stem+'foreign-material'
  await db.learningMaterialMilestone.createMany({data:[
    {id:material,programId:pid,title:'Audit-only fixture',semester:1,dueAt:time,releaseCohortId:b},
    {id:external,programId:other,title:'Different programme',semester:1,dueAt:time},
  ]})
  const date=time.toISOString()
  const row=(id:string,details:unknown,entityId=material)=>({
    id:stem+'mat-'+id,createdAt:time,action,actorName:'QA Reviewer',entity:'LearningMaterialMilestone',entityId,
    details:typeof details==='string'?details:JSON.stringify(details),
  })
  const publication={action:'release',releasedAt:date,releaseCohortId:a}
  try{
    await db.auditLog.createMany({data:[
      ...Array.from({length:32},(_,i)=>row('a-'+String(i).padStart(2,'0'),publication)),
      ...Array.from({length:105},(_,i)=>row('z-'+String(i).padStart(3,'0'),{action:'withdraw',receipt:{previousReleaseCohortId:a},previousReleasedAt:date,releasedAt:null})),
      row('z-malformed','{ "previousReleaseCohortId": '+JSON.stringify(a)),
      row('z-no-date',{action:'withdraw',previousReleaseCohortId:a,previousReleasedAt:'unknown',releasedAt:null}),
      row('z-other-action',{...publication,action:'confirm'}),
      row('z-spoofed-withdraw',{...publication,action:'withdraw',releasedAt:null}),
      row('z-legacy-unknown',{action:'withdraw',releasedAt:null,releaseCohortId:null}),
      row('z-all',{...publication,releaseCohortId:null}),
      row('z-sibling',{...publication,releaseCohortId:b}),
      row('z-foreign',publication,external),
    ]})
    const find=async (cohort:string,next?:{at:string;id:string})=>{
      const q='cohortId='+cohort+'&action='+action+'&from=2026-12-01&until=2026-12-01'
      const res=await get(q+(next?'&beforeTime='+encodeURIComponent(next.at)+'&beforeId='+encodeURIComponent(next.id):''))
      expect(res.status).toBe(200)
      return (await res.json()).audit
    }
    const first=await find(a)
    expect(first.events).toHaveLength(30)
    expect(first.next).toEqual({at:date,id:stem+'mat-a-02'})
    const last=await find(a,first.next)
    expect(last.next).toBeNull()
    expect(last.events.map((e:{id:string})=>e.id)).toEqual(['01','00'].map(i=>stem+'mat-a-'+i))
    expect(new Set([...first.events,...last.events].map(e=>e.id)).size).toBe(32)
    expect((await find(b)).events.map((e:{id:string})=>e.id)).toEqual([stem+'mat-z-sibling'])
    const unscoped=await get('action='+action).then(r=>r.json())
    expect(unscoped.audit.events).toHaveLength(30)
    expect(unscoped.audit.events.map((e:{id:string})=>e.id)).not.toContain(stem+'mat-z-foreign')
  }finally{
    await db.auditLog.deleteMany({where:{id:{startsWith:stem+'mat-'}}})
    await db.learningMaterialMilestone.deleteMany({where:{id:{in:[material,external]}}})
  }
})
pg('decision view filters exact decision events in the same cohort before paginating',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const res=await get('cohortId='+a+'&kind=decisions')
  expect(res.status).toBe(200)
  expect((await res.json()).audit.events.map((e:{id:string})=>e.id)).toEqual([stem+'decision'])
  expect((await get('kind=decisions&action=LEARNING_COHORT_CREATED')).status).toBe(400)
  expect((await get('cohortId='+b+'&kind=decisions').then(r=>r.json())).audit.events).toEqual([])
})
pg('recipient directory returns only authorized names and exact cohort links',async()=>{
  actor={role:'SUPERVISOR',id:supervisor}
  const allowed=await recipients('cohortId='+a)
  expect(allowed.status).toBe(200);expect(allowed.headers.get('cache-control')).toContain('no-store')
  expect(await allowed.json()).toEqual({scope:'SUPERVISION',recipients:[{id:admission,fullName:'Fixture',reference:admission}],next:null})
  expect((await recipients().then(r=>r.json())).recipients).toEqual([{id:secondAdmission,fullName:'Fixture',reference:secondAdmission},{id:admission,fullName:'Fixture',reference:admission}])
  expect((await recipients('cohortId='+b).then(r=>r.json())).recipients).toEqual([])
  expect((await recipients('cohortId='+foreign)).status).toBe(404)
  await db.admissionApplication.update({where:{id:admission},data:{supervisorId:null}})
  try{
    expect((await recipients('cohortId='+a).then(r=>r.json())).recipients).toEqual([])
    actor={role:'ADMIN',id:supervisor}
    expect(await recipients('cohortId='+a).then(r=>r.json())).toEqual({scope:'ADMIN',recipients:[{id:admission,fullName:'Fixture',reference:admission}],next:null})
    actor={role:'STUDENT',id:student}
    expect((await recipients()).status).toBe(403)
    actor={role:'SUPERVISOR',id:student}
    expect((await recipients()).status).toBe(404)
  }finally{await db.admissionApplication.update({where:{id:admission},data:{supervisorId:supervisor}})}
})
