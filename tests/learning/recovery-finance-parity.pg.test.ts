import { afterAll, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { recoverHumanWaitingEnrollment } from '@/lib/human-waiting-recovery'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url&&(new URL(url).hostname!=='127.0.0.1'||new URL(url).pathname!=='/flexible_ci'))throw Error('Dedicated local flexible_ci required')
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const pg=url?test:test.skip,tag='recovery-finance-'+crypto.randomUUID()
afterAll(async()=>await db.$disconnect())
async function fixture(kind:'explicit'|'foreign'|'unbound'){
 const k=tag+'-'+kind, userId=k+'-user',programId=k+'-program',admissionId=k+'-admission',enrollmentId=k+'-enr',actor={id:k+'-admin',name:'QA'}, supervisorId=k+'-sup',approvedAt=new Date(Date.now()-25*86400000)
 await db.user.createMany({data:[{id:userId,role:'STUDENT'},{id:actor.id,role:'ADMIN'},{id:supervisorId,role:'SUPERVISOR'}].map(u=>({...u,email:u.id+'@aact.test',name:'QA',password:'test-only',status:'ACTIVE'}))})
 await db.program.create({data:{id:programId,slug:programId,titleAr:'QA recovery',description:'QA',category:'DIPLOMA',price:320,active:true}})
 await db.programLearningPlan.create({data:{programId,supervisorId,teachingMode:'HUMAN_LED',contentPolicy:'PRELOADED',startPolicy:'MINIMUM',minimumStudents:1,deferredEnrollmentEnabled:true,status:'APPROVED',approvedAt}})
 const app={programId,program:programId,userId,fullName:'QA',email:userId+'@aact.test',country:'TEST',phone:'000',education:'HIGH_SCHOOL',approvedAt}
 await db.admissionApplication.create({data:{...app,id:admissionId,reference:admissionId,status:'SUPERVISOR_ASSIGNED',studyModeChoice:'HUMAN_LECTURER'}})
 if(kind==='foreign')await db.admissionApplication.create({data:{...app,id:k+'-other',reference:k+'-other',status:'REJECTED'}})
 await db.enrollment.create({data:{id:enrollmentId,userId,programId,status:'ACTIVE',studyMode:'HUMAN_LECTURER',admissionId:kind==='explicit'?admissionId:null,createdAt:approvedAt}})
 await db.payment.create({data:{id:k+'-fee',userId,admissionId,purpose:'APPLICATION_FEE',description:'QA',invoiceNo:k+'-fee',receiptNo:k+'-fee-rec',amount:30,amountCents:3000,status:'PAID',paidAt:approvedAt}})
 await db.payment.create({data:{id:k+'-tuition',userId,admissionId,purpose:'TUITION',description:'QA',invoiceNo:k+'-tuition',amount:320,amountCents:32000,status:kind==='foreign'?'PAID':'UNPAID',...(kind==='foreign'?{receiptNo:k+'-tuition-rec',paidAt:approvedAt}:{})}})
 const linked=await db.payment.create({data:{id:k+'-linked',userId,enrollmentId,admissionId:kind==='foreign'?k+'-other':null,purpose:'TUITION_INSTALLMENT',description:'QA linked receipt',invoiceNo:k+'-linked',receiptNo:k+'-receipt',amount:320,amountCents:32000,status:'PAID',paidAt:approvedAt}})
 const run=(dryRun:boolean)=>recoverHumanWaitingEnrollment(db,{actor,admissionId,reason:'QA تحقق من أصل الدفعات',dryRun})
 return {admissionId,enrollmentId,linked,run}
}
pg('explicit FK recovery counts enrollment-only paid receipt without rewriting either payment',async()=>{
 const f=await fixture('explicit');const r=await f.run(false);expect(r.alreadyRecovered).toBe(false)
 expect(await db.enrollment.findUniqueOrThrow({where:{id:f.enrollmentId}})).toMatchObject({status:'WAITING_HUMAN_COHORT',admissionId:f.admissionId})
 expect(await db.payment.findUniqueOrThrow({where:{id:f.linked.id}})).toMatchObject({status:'PAID',admissionId:null,enrollmentId:f.enrollmentId,receiptNo:f.linked.receiptNo})
 const replay=await f.run(false);expect(replay.alreadyRecovered).toBe(true)
},30000)
pg('unbound enrollment-only credit is not counted before FK proof; foreign admission payment blocks linking',async()=>{
 for(const kind of ['unbound','foreign'] as const){
  const f=await fixture(kind);const r=await f.run(true);if(!('eligible'in r)||!Array.isArray(r.issues))throw Error('dry-run proof missing')
  expect(r.eligible).toBe(false);expect(r.issues).toContain(kind==='foreign'?'TUITION_ORIGIN_CONFLICT':'FINANCIAL_ELIGIBILITY_NOT_MET')
  await expect(f.run(false)).rejects.toThrow();expect(await db.enrollment.findUniqueOrThrow({where:{id:f.enrollmentId}})).toMatchObject({status:'ACTIVE',admissionId:null})
  expect(await db.auditLog.count({where:{entityId:f.admissionId,action:'LEARNING_HUMAN_WAITING_RECOVERED'}})).toBe(0)
 }
},30000)
