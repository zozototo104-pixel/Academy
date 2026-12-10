import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { safeAuditProjection } from '../../src/lib/learning-overview-policy'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const u=new URL(url);if(u.hostname!=='127.0.0.1'||u.pathname!=='/flexible_ci')throw Error('Requires disposable localhost flexible_ci')}
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const pg=url?test:test.skip
const tag='cs-'+crypto.randomUUID(),pid=tag+'p',c=tag+'c',sibling=tag+'b'
const user=(name:string,role='SUPERVISOR')=>({id:tag+name,name,role})
const admin=user('admin','ADMIN'),owner=user('owner'),a=user('first'),b=user('second'),t=user('lecturer'),m=user('member','STUDENT'),w=user('waiting','STUDENT'),other=user('sibling','STUDENT')
const users=[admin,owner,a,b,t,m,w,other],en=tag+'en',en2=tag+'en2',ad=tag+'ad'
let actor=admin
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
mock.module('@/lib/db',()=>({db}))
const r=await import('../../src/app/api/learning-cohorts/supervision/route')
const finance=await import('../../src/app/api/learning-cohorts/finance/route')
const legacy=await import('../../src/app/api/learning-cohorts/route')
const req=(query:string,body?:unknown)=>new NextRequest('http://localhost/api/test'+query,body===undefined?{}:{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const assign=(supervisorId:string|null,revision:number,reason='QA decision',extras:Record<string,unknown>={})=>r.PATCH(req('',{programId:pid,cohortId:c,supervisorId,revision,reason,...extras}))
const roster=(id=c,kind='members')=>r.GET(req('?cohortId='+id+'&roster='+kind))
const summary=(id=c,record=en,key='enrollmentId')=>finance.GET(req('?cohortId='+id+'&'+key+'='+record))
beforeAll(async()=>{
  if(!url)return
  await db.user.createMany({data:users.map(v=>({...v,email:v.id+'@aact.test',password:'fixture-only'}))})
  await db.program.create({data:{id:pid,slug:pid,titleAr:'Fixture',description:'Fixture',category:'DIPLOMA'}})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId:owner.id,startPolicy:'MANUAL'}})
  await db.learningCohort.createMany({data:[c,sibling].map(id=>({id,programId:pid,title:id,planRevision:1,startPolicy:'MANUAL'}))})
  await db.learningCohortLecturerAssignment.create({data:{cohortId:c,lecturerId:t.id}})
  await db.enrollment.createMany({data:[{id:en,programId:pid,userId:m.id},{id:en2,programId:pid,userId:other.id}]})
  await db.learningCohortMember.createMany({data:[{cohortId:c,enrollmentId:en},{cohortId:sibling,enrollmentId:en2}]})
  await db.admissionApplication.create({data:{id:ad,reference:ad,programId:pid,program:pid,fullName:w.name,userId:w.id,email:w.id+'@aact.test',country:'TEST',phone:'000',education:'HIGH_SCHOOL'}})
  await db.learningWaitingRegistration.create({data:{programId:pid,userId:w.id,admissionId:ad,cohortId:c}})
})
afterAll(async()=>{
  if(url){
    await db.learningCohortSupervision.deleteMany({where:{cohortId:c}})
    await db.learningWaitingRegistration.deleteMany({where:{admissionId:ad}})
    await db.admissionApplication.deleteMany({where:{id:ad}})
    await db.learningCohortMember.deleteMany({where:{cohortId:{in:[c,sibling]}}})
    await db.enrollment.deleteMany({where:{programId:pid}})
    await db.learningCohortLecturerAssignment.deleteMany({where:{cohortId:c}})
    await db.learningCohort.deleteMany({where:{programId:pid}})
    await db.programLearningPlan.deleteMany({where:{programId:pid}})
    await db.program.deleteMany({where:{id:pid}})
    await db.auditLog.deleteMany({where:{actorId:admin.id}})
    await db.user.deleteMany({where:{id:{in:users.map(x=>x.id)}}})
  }
  await db.$disconnect()
})
pg('limited finance summary keeps verified enrollment installments and original admission after a cohort move',async()=>{
  actor=owner
  const admissionId=tag+'original',differentId=tag+'later',paidFee=tag+'fee',first=tag+'initial',second=tag+'remaining',unrelated=tag+'unrelated'
  const {createdAt}=await db.enrollment.findUniqueOrThrow({where:{id:en},select:{createdAt:true}})
  const makeAdmission=(id:string)=>({id,reference:id,programId:pid,program:pid,fullName:m.name,userId:m.id,email:m.id+'@aact.test',country:'TEST',phone:'000',education:'HIGH_SCHOOL'})
  await db.program.update({where:{id:pid},data:{price:100}})
  await db.learningCohort.update({where:{id:c},data:{activatedAt:createdAt,status:'SCHEDULE_APPROVED',scheduledStartAt:createdAt}})
  try {
    await db.admissionApplication.createMany({data:[makeAdmission(admissionId),makeAdmission(differentId)]})
    await db.learningWaitingRegistration.create({data:{admissionId,userId:m.id,programId:pid,cohortId:c,activatedAt:createdAt,reservedAt:new Date(createdAt.getTime()-1)}})
    const invoice=(id:string,purpose:string,amount:number,links:{admissionId?:string;enrollmentId?:string},status='PAID')=>({id,invoiceNo:id,description:'fixture-only',userId:m.id,purpose,amount,amountCents:amount*100,status,...links})
    await db.payment.createMany({data:[
      invoice(paidFee,'APPLICATION_FEE',30,{admissionId,enrollmentId:en}),
      invoice(first,'TUITION_INSTALLMENT',60,{admissionId,enrollmentId:en}),
      invoice(second,'TUITION_INSTALLMENT',40,{enrollmentId:en}),
      invoice(unrelated,'TUITION_INSTALLMENT',999,{admissionId:differentId},'UNPAID'),
    ]})
    await db.tuitionInstallmentAppeal.create({data:{id:tag+'appeal',admissionId,status:'REJECTED',requestedInitialAmount:50}})
    const expected={summary:{eligibility:'ELIGIBLE',applicationFee:'SETTLED',tuition:'SETTLED',grant:'NO_RECORD',installment:'REJECTED'}}
    const original=await summary()
    expect(original.status).toBe(200)
    expect(original.headers.get('Cache-Control')).toContain('no-store')
    expect(await original.json()).toEqual(expected)
    await db.payment.update({where:{id:second},data:{status:'UNPAID'}})
    // The first invoice appears in both relations. Double-counting it would
    // make the student appear covered even though the final installment is unpaid.
    expect(await (await summary()).json()).toEqual({summary:{...expected.summary,eligibility:'NOT_ELIGIBLE',tuition:'PARTIAL'}})
    await db.payment.update({where:{id:second},data:{status:'PAID'}})
    // An unrelated application invoice is harmless until it is attached to
    // this same enrollment, when there are two contradictory admission origins.
    await db.payment.update({where:{id:unrelated},data:{enrollmentId:en}})
    const conflicting=await summary()
    expect(conflicting.status).toBe(409)
    expect(await conflicting.json()).toEqual({error:'تعذّر تأكيد مرجع الرسوم لهذا التسجيل'})
    expect(await db.payment.findUnique({where:{id:unrelated},select:{admissionId:true,enrollmentId:true,status:true}}))
      .toEqual({admissionId:differentId,enrollmentId:en,status:'UNPAID'})
    await db.payment.update({where:{id:unrelated},data:{enrollmentId:null}})
    await db.$transaction([
      db.learningCohortMember.updateMany({where:{cohortId:c,enrollmentId:en},data:{releasedAt:new Date()}}),
      db.learningCohortMember.create({data:{cohortId:sibling,enrollmentId:en}}),
    ])
    expect((await summary()).status).toBe(404)
    const moved=await summary(sibling)
    expect(moved.status).toBe(200)
    expect(await moved.json()).toEqual(expected)
    expect(await db.payment.count({where:{id:{in:[paidFee,first,second,unrelated]}}})).toBe(4)
  } finally {
    await db.tuitionInstallmentAppeal.deleteMany({where:{id:tag+'appeal'}})
    await db.payment.deleteMany({where:{id:{in:[paidFee,first,second,unrelated]}}})
    await db.learningWaitingRegistration.deleteMany({where:{admissionId}})
    await db.admissionApplication.deleteMany({where:{id:{in:[admissionId,differentId]}}})
    await db.learningCohortMember.deleteMany({where:{cohortId:sibling,enrollmentId:en}})
    await db.learningCohortMember.updateMany({where:{cohortId:c,enrollmentId:en},data:{releasedAt:null}})
    await db.learningCohort.update({where:{id:c},data:{activatedAt:null,status:'COLLECTING',scheduledStartAt:null}})
    await db.program.update({where:{id:pid},data:{price:0}})
  }
})

pg('assign, replace and revoke an independent cohort supervisor with revisioned audit; no legacy scope or role inheritance',async()=>{
  actor=admin
  expect((await assign(m.id,0)).status).toBe(400)
  expect((await assign(owner.id,0)).status).toBe(400)
  expect((await assign(a.id,0,' ')).status).toBe(400)
  expect((await assign(a.id,0,'ok',{programId:tag+'wrong'})).status).toBe(404)
  actor=owner
  expect((await assign(a.id,0)).status).toBe(403)
  expect((await summary()).status).toBe(200) // existing supervisor, unmodified
  actor=admin
  const race=await Promise.all([assign(a.id,0),assign(a.id,0)])
  expect(race.map(x=>x.status).sort()).toEqual([200,409])
  const manage=await (await r.GET(req('?programId='+pid))).json()
  expect(manage.cohorts).toHaveLength(2)
  expect(manage.cohorts.find((v:{id:string})=>v.id===c).academicSupervision).toMatchObject({supervisorId:a.id,revision:1})
  actor=t // lecturer only
  expect((await roster()).status).toBe(404);expect((await summary()).status).toBe(404)
  actor=m
  expect((await roster()).status).toBe(403)
  actor=a
  const list=await (await r.GET(req(''))).json()
  expect(list.cohorts.map((v:{id:string})=>v.id)).toEqual([c])
  expect((await r.GET(req('?programId='+pid))).status).toBe(403)
  expect((await legacy.GET(req('?programId='+pid))).status).toBe(404)
  expect((await roster(sibling)).status).toBe(404)
  const page=await roster()
  expect(page.headers.get('Cache-Control')).toContain('no-store')
  expect(await page.json()).toEqual({rows:[{id:en,name:m.name}],next:null})
  expect(await (await roster(c,'waiting')).json()).toEqual({rows:[{id:ad,name:w.name}],next:null})
  expect((await summary()).status).toBe(200);expect((await summary(c,ad,'admissionId')).status).toBe(200)
  expect((await summary(c,en2)).status).toBe(404);expect((await summary(sibling,en2)).status).toBe(404)
  await db.learningCohortMember.updateMany({where:{enrollmentId:en},data:{releasedAt:new Date()}})
  await db.learningWaitingRegistration.update({where:{admissionId:ad},data:{cohortId:null}})
  expect((await summary()).status).toBe(404);expect((await summary(c,ad,'admissionId')).status).toBe(404)
  expect((await (await roster()).json()).rows).toEqual([]);expect((await (await roster(c,'waiting')).json()).rows).toEqual([])
  await db.user.update({where:{id:a.id},data:{role:'STUDENT'}})
  expect((await roster()).status).toBe(404) // stale actor object does not grant access
  actor=admin
  expect((await assign(b.id,1)).status).toBe(200)
  expect((await assign(null,1)).status).toBe(409)
  actor=b;expect((await roster()).status).toBe(200)
  await db.user.update({where:{id:b.id},data:{status:'DISABLED'}});expect((await roster()).status).toBe(404)
  await db.user.update({where:{id:b.id},data:{status:'ACTIVE'}})
  await db.learningCohort.update({where:{id:c},data:{status:'CANCELLED'}});expect((await roster()).status).toBe(404)
  actor=admin;expect((await assign(t.id,2)).status).toBe(409);expect((await assign(null,2)).status).toBe(200)
  expect((await assign(null,3)).status).toBe(200) // no-op, no duplicate history
  expect((await db.auditLog.count({where:{entityId:c,action:'LEARNING_COHORT_SUPERVISION_CHANGED'}}))).toBe(3)
  const raw=await db.auditLog.findMany({where:{entityId:c,action:'LEARNING_COHORT_SUPERVISION_CHANGED'},orderBy:{createdAt:'asc'}})
  expect(raw.map(e=>JSON.parse(e.details!).nextId)).toEqual([a.id,b.id,null])
  expect(safeAuditProjection('LEARNING_COHORT_SUPERVISION_CHANGED',raw[1].details)).toMatchObject({previous:['الإصدار: 1','المشرف: first'],next:['الإصدار: 2','المشرف: second'],reason:'QA decision'})
  await db.learningCohort.update({where:{id:c},data:{status:'COLLECTING'}})
  actor=b;expect((await roster()).status).toBe(404)
  expect(await db.programLearningPlan.findUniqueOrThrow({where:{programId:pid},select:{supervisorId:true,revision:true}})).toEqual({supervisorId:owner.id,revision:1})
  expect(await db.learningCohort.findUniqueOrThrow({where:{id:c},select:{revision:true,activatedAt:true}})).toEqual({revision:1,activatedAt:null})
},30000)
