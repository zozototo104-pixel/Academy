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
const {GET}=await import('../../src/app/api/learning-shared-overview/route')
const get=(q='')=>GET(new NextRequest('http://localhost/api/learning-shared-overview?programId='+pid+'&'+q))
const time=new Date('2026-12-01T12:00:00.000Z')
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:[{id:supervisor,role:'SUPERVISOR'},{id:student,role:'STUDENT'}].map(u=>({...u,password:'fixture',name:'Fixture',email:u.id+'@aact.test'}))})
  await db.program.createMany({data:[pid,other].map(id=>({id,slug:id,titleAr:id,description:id,category:'DIPLOMA',price:350}))})
  await db.programLearningPlan.createMany({data:[pid,other].map(programId=>({programId,supervisorId:supervisor}))})
  await db.learningCohort.createMany({data:[a,b,foreign].map(id=>({id,title:id,programId:id===foreign?other:pid,planRevision:1,startPolicy:'MINIMUM',minimumStudents:2,maximumStudents:10}))})
  await db.admissionApplication.create({data:{id:admission,reference:admission,fullName:'Fixture',email:student+'@aact.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:pid,programId:pid,userId:student,status:'AWAITING_TUITION',approvedAt:time}})
  await db.payment.createMany({data:['APPLICATION_FEE','TUITION'].map(purpose=>({purpose,status:'PAID',amount:purpose==='TUITION'?350:30,userId:student,admissionId:admission,description:'fixture',invoiceNo:admission+purpose}))})
  await db.learningWaitingRegistration.create({data:{admissionId:admission,userId:student,programId:pid,cohortId:a}})
  await db.learningMaterialMilestone.create({data:{programId:pid,title:'Late',semester:1,dueAt:new Date(0)}})
  for(const [id,cohort] of [[a+'s',a],[b+'s',b]]){
    await db.lectureSeries.create({data:{id,programId:pid,cohortId:cohort,createdById:supervisor,supervisorId:supervisor,title:'Session',durationMin:30,sessions:{create:{title:'Session',startsAt:time,endsAt:time,status:cohort===a?'ENDED':'CANCELLED'}}}})
  }
  await db.auditLog.createMany({data:Array.from({length:32},(_,i)=>({id:stem+'log'+String(i).padStart(2,'0'),actorName:'Reviewer',action:'LEARNING_COHORT_UPDATED',entity:'LearningCohort',entityId:a,createdAt:time,details:'{"previousStatus":"COLLECTING","private":"hidden"}'}))})
  await db.auditLog.createMany({data:[b,foreign].map(id=>({id:id+'log',actorName:'Other',action:'LEARNING_COHORT_CREATED',entity:'LearningCohort',entityId:id,createdAt:time}))})
})
afterAll(async()=>{
  if(url){
    await db.auditLog.deleteMany({where:{id:{startsWith:stem}}})
    await db.learningWaitingRegistration.deleteMany({where:{programId:pid}})
    await db.payment.deleteMany({where:{admissionId:admission}})
    await db.admissionApplication.deleteMany({where:{id:admission}})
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
