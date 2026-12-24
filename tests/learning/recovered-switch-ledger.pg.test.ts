import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url&&(new URL(url).hostname!=='127.0.0.1'||new URL(url).pathname!=='/flexible_ci'))throw Error('Dedicated local flexible_ci required')
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const run=url?test:test.skip
const tag='switch-ledger-'+crypto.randomUUID()
let actor:{id:string;role:string;name:string;email:string}
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor,getCurrentUser:async()=>actor}))
mock.module('@/lib/notify',()=>({notify:async()=>{},audit:async()=>{}}))
const {POST}=await import('@/app/api/my/study-mode-switch/route')
const {readCohortMemberFinance}=await import('@/lib/learning-cohort-finance-rules')
afterAll(async()=>{await db.$disconnect()})
async function fixture(label:string,foreign:boolean) {
  const k=tag+'-'+label,uid=k+'-u',pid=k+'-p',aid=k+'-a',eid=k+'-e',createdAt=new Date(Date.now()-20*86400000)
  actor={id:uid,role:'STUDENT',name:'QA Switch',email:uid+'@aact.test'}
  await db.user.create({data:{...actor,status:'ACTIVE',emailVerifiedAt:new Date(),password:'test-only'}})
  await db.program.create({data:{id:pid,slug:pid,titleAr:'QA Switch',description:'QA',category:'DIPLOMA',active:true,price:320,semestersCount:1,maxStudyDays:90}})
  const supervisorId=k+'-sup'
  await db.user.create({data:{id:supervisorId,role:'SUPERVISOR',name:'QA supervisor',email:supervisorId+'@aact.test',status:'ACTIVE',password:'test-only'}})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId,status:'APPROVED',approvedAt:createdAt,teachingMode:'HUMAN_LED',contentPolicy:'PRELOADED',startPolicy:'MINIMUM',minimumStudents:1,deferredEnrollmentEnabled:true}})
  await db.admissionApplication.create({data:{id:aid,reference:aid,program:pid,programId:pid,userId:uid,fullName:actor.name,email:actor.email,phone:'000',country:'TEST',education:'HIGH_SCHOOL',status:'AWAITING_TUITION',approvedAt:createdAt,studyModeChoice:'HUMAN_LECTURER',initialStudyModeChoice:'HUMAN_LECTURER'}})
  await db.enrollment.create({data:{id:eid,userId:uid,programId:pid,admissionId:aid,status:'WAITING_HUMAN_COHORT',studyMode:'HUMAN_LECTURER',createdAt}})
  await db.learningWaitingRegistration.create({data:{admissionId:aid,userId:uid,programId:pid}})
  await db.auditLog.create({data:{actorName:'QA',action:'LEARNING_HUMAN_WAITING_RECOVERED',entity:'AdmissionApplication',entityId:aid,details:JSON.stringify({admissionId:aid,enrollmentId:eid,userId:uid,programId:pid,enrollmentCreatedAt:createdAt.toISOString(),admissionEnrollmentLink:'Enrollment.admissionId',previousEnrollmentStatus:'ACTIVE',previousThesisDeadline:null,originalApprovedAt:createdAt.toISOString(),thesisDurationMs:null,waitingRegistrationCreated:true,linkIdentity:{admissionId:aid,enrollmentId:eid,userId:uid,programId:pid}})}})
  const invoices=[{id:k+'-fee',admissionId:aid,enrollmentId:null,purpose:'APPLICATION_FEE',amount:30,status:'PAID'},{id:k+'-ref',admissionId:aid,enrollmentId:null,purpose:'TUITION',amount:320,status:'UNPAID'}]
  for(const i of invoices)await db.payment.create({data:{...i,userId:uid,invoiceNo:i.id,description:'QA',amountCents:i.amount*100,...(i.status==='PAID'?{receiptNo:i.id+'-receipt',paidAt:new Date()}: {})}})
  if(foreign)await db.admissionApplication.create({data:{id:k+'-other',reference:k+'-other',program:pid,programId:pid,userId:uid,fullName:actor.name,email:actor.email,phone:'000',country:'TEST',education:'HIGH_SCHOOL',status:'REJECTED'}})
  const linked=await db.payment.create({data:{id:k+'-linked',userId:uid,admissionId:foreign?k+'-other':null,enrollmentId:eid,purpose:'TUITION_INSTALLMENT',status:'PAID',amount:320,amountCents:32000,invoiceNo:k+'-linked',receiptNo:k+'-receipt',paidAt:new Date(),description:'QA enrollment-linked only'}})
  return {aid,eid,pid,uid,linked,createdAt,request:()=>POST(new NextRequest('http://localhost/api/my/study-mode-switch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({admissionId:aid,targetMode:'AI_SELF_STUDY',reason:'QA اختبار التحويل',confirmed:true})}))}
}
run('recovered switch counts linked-only receipt and atomically activates same row without resetting registration',async()=>{
  const f=await fixture('ok',false);const res=await f.request();const body=await res.json();if(res.status!==200)throw Error(JSON.stringify(body));expect(body).toMatchObject({activated:true,activationPending:false,enrollmentId:f.eid,feeCents:0})
  const e=await db.enrollment.findUniqueOrThrow({where:{id:f.eid}});expect(e.status).toBe('ACTIVE');expect(e.studyMode).toBe('AI_SELF_STUDY');expect(e.createdAt).toEqual(f.createdAt);expect(e.academicStartedAt).not.toBeNull()
  expect(await db.enrollment.count({where:{userId:f.uid,programId:f.pid}})).toBe(1)
  expect(await db.enrollmentRulesSnapshot.count({where:{enrollmentId:f.eid}})).toBe(1)
  expect(await db.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:f.aid}})).toMatchObject({cohortId:null,activatedAt:null});
  const finance=await db.$transaction(tx=>readCohortMemberFinance(tx,{userId:f.uid,programId:f.pid,enrollmentId:f.eid}))
  expect(finance.availablePayments).toContainEqual(expect.objectContaining({id:f.linked.id,receiptNo:f.linked.receiptNo,amountCents:32000}))
  expect(await db.payment.findUniqueOrThrow({where:{id:f.linked.id}})).toMatchObject({admissionId:null,enrollmentId:f.eid,receiptNo:f.linked.receiptNo,status:'PAID'})
},30000)
run('recovered switch with foreign admission on enrollment-only receipt rejects entire switch with choice intact',async()=>{
  const f=await fixture('foreign',true);const res=await f.request();expect(res.status).toBe(409);expect(await res.json()).toMatchObject({code:'PAYMENT_IDENTITY_CONFLICT'})
  expect(await db.admissionApplication.findUniqueOrThrow({where:{id:f.aid}})).toMatchObject({studyModeChoice:'HUMAN_LECTURER',studyModeSwitchedAt:null})
  expect(await db.enrollment.findUniqueOrThrow({where:{id:f.eid}})).toMatchObject({status:'WAITING_HUMAN_COHORT',academicStartedAt:null})
  expect(await db.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:f.aid}})).toMatchObject({releasedAt:null,activatedAt:null})
  expect(await db.auditLog.count({where:{entityId:f.aid,action:'STUDY_MODE_SWITCHED_TO_AI'}})).toBe(0)
},30000)

run('recovered switch rejects a mismatched existing future OPEN window atomically',async()=>{
  const f=await fixture('wrong-window',false)
  const badStart=new Date(Date.now()+3*86400000),badEnd=new Date(Date.now()+30*86400000)
  await db.enrollmentSemesterState.create({data:{enrollmentId:f.eid,semester:1,status:'OPEN',openedAt:badStart,submissionDeadline:badEnd}})
  const res=await f.request();expect(res.status).not.toBe(200)
  expect(await db.enrollment.findUniqueOrThrow({where:{id:f.eid}})).toMatchObject({status:'WAITING_HUMAN_COHORT',academicStartedAt:null})
  expect(await db.admissionApplication.findUniqueOrThrow({where:{id:f.aid}})).toMatchObject({studyModeChoice:'HUMAN_LECTURER',studyModeSwitchedAt:null})
  expect(await db.enrollmentRulesSnapshot.count({where:{enrollmentId:f.eid}})).toBe(0)
  expect(await db.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:f.aid}})).toMatchObject({releasedAt:null})
},30000)

run('recovered switch uses exactly the audited original thesis duration, not current defaults',async()=>{
  const f=await fixture('duration',false),duration=180*86400000,previousDeadline=new Date(f.createdAt.getTime()+duration)
  const audit=await db.auditLog.findFirstOrThrow({where:{entityId:f.aid,action:'LEARNING_HUMAN_WAITING_RECOVERED'}})
  await db.auditLog.update({where:{id:audit.id},data:{details:JSON.stringify({...JSON.parse(audit.details!),previousThesisDeadline:previousDeadline.toISOString(),thesisDurationMs:duration})}})
  const res=await f.request();expect(res.status).toBe(200)
  const e=await db.enrollment.findUniqueOrThrow({where:{id:f.eid}}),a=await db.admissionApplication.findUniqueOrThrow({where:{id:f.aid}})
  expect(a.thesisDeadline?.getTime()).toBe(e.academicStartedAt!.getTime()+duration)
  expect(e.createdAt).toEqual(f.createdAt)
},30000)
run('missing/mismatched thesis proof and academic evidence block recovered switch before CAS',async()=>{
  for(const variant of ['missing','mismatch','certificate']) {
    const f=await fixture(variant,false),audit=await db.auditLog.findFirstOrThrow({where:{entityId:f.aid,action:'LEARNING_HUMAN_WAITING_RECOVERED'}})
    if(variant==='missing') {const details=JSON.parse(audit.details!);delete details.previousThesisDeadline;await db.auditLog.update({where:{id:audit.id},data:{details:JSON.stringify(details)}})}
    if(variant==='mismatch') await db.auditLog.update({where:{id:audit.id},data:{details:JSON.stringify({...JSON.parse(audit.details!),previousThesisDeadline:new Date(f.createdAt.getTime()+180*86400000).toISOString(),thesisDurationMs:1})}})
    if(variant==='certificate') await db.certificate.create({data:{serial:f.aid+'-qa-cert',qrToken:f.aid+'-qa-qr',type:'PROGRAM_COMPLETION',holderName:'QA',program:f.pid,admissionId:f.aid}})
    const res=await f.request();expect(res.status).toBe(409);expect(await res.json()).toMatchObject({code:'WAITING_EVIDENCE_INCOMPLETE'})
    expect(await db.enrollment.findUniqueOrThrow({where:{id:f.eid}})).toMatchObject({status:'WAITING_HUMAN_COHORT',academicStartedAt:null})
    expect(await db.admissionApplication.findUniqueOrThrow({where:{id:f.aid}})).toMatchObject({studyModeChoice:'HUMAN_LECTURER',studyModeSwitchedAt:null})
    expect(await db.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:f.aid}})).toMatchObject({releasedAt:null})
    expect(await db.enrollmentRulesSnapshot.count({where:{enrollmentId:f.eid}})).toBe(0)
  }
},30000)
