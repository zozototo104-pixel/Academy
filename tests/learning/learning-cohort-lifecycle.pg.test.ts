import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
import {safeAuditProjection} from '../../src/lib/learning-overview-policy'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const p=new URL(url);if(p.hostname!=='127.0.0.1'||p.pathname!=='/flexible_ci')throw Error('Local disposable flexible_ci database required')}
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='lifecycle-'+crypto.randomUUID(),pid=tag+'-program',cid=tag+'-cohort',aid=tag+'-app'
const admin={id:tag+'a',role:'ADMIN',name:'Admin'}, supervisor={id:tag+'s',role:'SUPERVISOR',name:'Supervisor'},other={id:tag+'o',role:'SUPERVISOR',name:'Other'},student={id:tag+'t',role:'STUDENT',name:'Student'}
const users=[admin,supervisor,other,student],ids=users.map(u=>u.id)
let actor=admin
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const api=await import('../../src/app/api/learning-cohorts/route')
const mine=await import('../../src/app/api/my/learning-cohorts/route')
const scheduled=new Date(Date.now()+86400000)
const edit=(revision:number,action:string,extra:Record<string,unknown>={})=>api.PATCH(new NextRequest('http://localhost/api/learning-cohorts',{method:'PATCH',body:JSON.stringify({cohortId:cid,revision,action,...extra})}))
const propose=(revision:number,change:string)=>edit(revision,'proposeLifecycle',{change,reason:'Instructor schedule changed'})
const decide=(revision:number,id:string,decision:string)=>edit(revision,'decideAmendment',{amendmentId:id,decision,reason:'Administrative review completed'})
const cohort=()=>db.learningCohort.findUniqueOrThrow({where:{id:cid}})
const pending=()=>db.learningCohortAmendment.findUniqueOrThrow({where:{pendingSlot:cid}})
const reservation=()=>db.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:aid}})
const fee=()=>db.payment.findFirstOrThrow({where:{admissionId:aid}})
const own=async()=>{actor=student;return (await (await mine.GET()).json()).cohorts[0]}
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:users.map(u=>({...u,email:u.id+'@example.test',password:'test-only'}))})
  await db.program.create({data:{id:pid,slug:pid,titleAr:'QA',description:'QA',category:'DIPLOMA',active:true,price:0}})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,status:'APPROVED',approvedAt:new Date(),teachingMode:'HUMAN_LED',contentPolicy:'PROGRESSIVE',startPolicy:'MANUAL',deferredEnrollmentEnabled:true}})
  await db.learningCohort.create({data:{id:cid,programId:pid,title:'QA',status:'SCHEDULE_APPROVED',scheduledStartAt:scheduled,planRevision:1,startPolicy:'MANUAL'}})
  await db.admissionApplication.create({data:{id:aid,reference:aid,fullName:'QA',email:student.id+'@example.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:pid,programId:pid,userId:student.id,status:'AWAITING_TUITION'}})
  await db.payment.create({data:{userId:student.id,admissionId:aid,purpose:'APPLICATION_FEE',amount:30,status:'PAID',description:'Existing fee',invoiceNo:aid}})
  await db.learningWaitingRegistration.create({data:{admissionId:aid,userId:student.id,programId:pid,cohortId:cid}})
})
afterAll(async()=>{
  if(url){
    await db.learningWaitingRegistration.deleteMany({where:{admissionId:aid}})
    await db.payment.deleteMany({where:{admissionId:aid}})
    await db.admissionApplication.deleteMany({where:{id:aid}})
    await db.learningCohortAmendment.deleteMany({where:{cohortId:cid}})
    await db.learningCohort.deleteMany({where:{id:cid}})
    await db.programLearningPlan.deleteMany({where:{programId:pid}})
    await db.program.deleteMany({where:{id:pid}})
    await db.auditLog.deleteMany({where:{actorId:{in:ids}}})
    await db.notification.deleteMany({where:{userId:{in:ids}}})
    await db.user.deleteMany({where:{id:{in:ids}}})
  }
  await db.$disconnect()
})
;(url?test:test.skip)('reviewed postponement and cancellation preserve the reservation, fee and actual study dates',async()=>{
  const before=await cohort(), reserved=await reservation(), payment=await fee()
  actor=admin;expect((await propose(1,'POSTPONE')).status).toBe(403)
  actor=other;expect((await propose(1,'POSTPONE')).status).toBe(404)
  actor=student;expect((await propose(1,'POSTPONE')).status).toBe(403)
  actor=supervisor
  expect((await edit(1,'proposeLifecycle',{change:'CANCEL',reason:' '})).status).toBe(400)
  expect((await propose(1,'POSTPONE')).status).toBe(200)
  const first=await pending()
  expect(first).toMatchObject({previousCohortStatus:'SCHEDULE_APPROVED',previousScheduledStartAt:scheduled,lifecycleChange:'POSTPONE',proposedById:supervisor.id})
  expect(await cohort()).toEqual(before)
  expect((await propose(1,'CANCEL')).status).toBe(409)
  expect((await decide(1,first.id,'APPROVED')).status).toBe(403)
  expect(await own()).toMatchObject({status:'SCHEDULE_APPROVED',scheduledStartAt:scheduled.toISOString(),activatedAt:null})
  actor=admin
  expect((await edit(1,'reopen')).status).toBe(400)
  expect((await edit(1,'decideAmendment',{amendmentId:first.id,decision:'APPROVED',reason:' '})).status).toBe(400)
  const race=await Promise.all([decide(1,first.id,'APPROVED'),decide(1,first.id,'APPROVED')])
  expect(race.map(x=>x.status).sort()).toEqual([200,409])
  expect(await cohort()).toMatchObject({revision:2,status:'COLLECTING',scheduledStartAt:null,activatedAt:null})
  expect(await own()).toMatchObject({status:'COLLECTING',scheduledStartAt:null,waiting:true,activatedAt:null})
  expect(await reservation()).toEqual(reserved)
  expect(await fee()).toEqual(payment)
  actor=supervisor
  expect((await propose(2,'POSTPONE')).status).toBe(409) // no schedule to postpone again
  expect((await propose(2,'CANCEL')).status).toBe(200)
  const second=await pending()
  // An intervening canonical schedule change invalidates the original cancellation.
  await db.learningCohort.update({where:{id:cid},data:{status:'RECOMMENDED',scheduledStartAt:scheduled,revision:{increment:1}}})
  actor=admin
  expect((await decide(3,second.id,'APPROVED')).status).toBe(409)
  expect((await decide(3,second.id,'RETURNED')).status).toBe(200)
  actor=supervisor;expect((await propose(3,'CANCEL')).status).toBe(200)
  const third=await pending()
  await db.programLearningPlan.update({where:{programId:pid},data:{supervisorId:other.id}})
  actor=admin
  expect((await decide(3,third.id,'APPROVED')).status).toBe(409)
  expect((await decide(3,third.id,'REJECTED')).status).toBe(200)
  actor=other;expect((await propose(3,'CANCEL')).status).toBe(200)
  const fourth=await pending()
  actor=admin
  expect((await decide(3,fourth.id,'APPROVED')).status).toBe(200)
  expect((await decide(4,fourth.id,'APPROVED')).status).toBe(409)
  expect(await cohort()).toMatchObject({revision:4,status:'CANCELLED',activatedAt:null})
  expect(await reservation()).toEqual({...reserved,cohortId:null})
  expect(await fee()).toEqual(payment)
  expect(await own()).toMatchObject({status:'WAITING',scheduledStartAt:null,activatedAt:null,waiting:true})
  expect(await db.enrollment.count({where:{programId:pid}})).toBe(0)
  const audits=await db.auditLog.findMany({where:{entityId:cid,action:'LEARNING_COHORT_AMENDMENT_APPROVED'}})
  expect(audits).toHaveLength(2)
  const postpone=audits.find(e=>JSON.parse(e.details!).action==='postpone')!
  expect(safeAuditProjection('LEARNING_COHORT_AMENDMENT_APPROVED',postpone.details)).toMatchObject({operation:'تأجيل',reason:'Administrative review completed',previous:expect.arrayContaining(['SCHEDULE_APPROVED',scheduled.toISOString()]),next:expect.arrayContaining(['COLLECTING'])})
  expect(await db.notification.count({where:{userId:{in:[admin.id,other.id]},title:'اعتماد اقتراح إلغاء الدفعة'}})).toBe(2)
  actor=other;expect((await propose(4,'CANCEL')).status).toBe(409)
  // A legitimate activated cohort may never be postponed or cancelled.
  await db.learningCohort.update({where:{id:cid},data:{status:'SCHEDULE_APPROVED',activatedAt:new Date(),scheduledStartAt:new Date(0),revision:{increment:1}}})
  expect((await propose(5,'POSTPONE')).status).toBe(409)
  expect((await propose(5,'CANCEL')).status).toBe(409)
})
