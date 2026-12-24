import { afterAll, expect, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { recoverHumanWaitingEnrollment } from '@/lib/human-waiting-recovery'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url&&(new URL(url).hostname!=='127.0.0.1'||new URL(url).pathname!=='/flexible_ci'))throw Error('Dedicated local flexible_ci required')
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const pg=url?test:test.skip
const tag='qa-competitor-'+crypto.randomUUID()
afterAll(async()=>{await db.$disconnect()})
pg('approved nonterminal or unknown competing claims block recovery; only official terminal states do not',async()=>{
 const userId=tag+'-student',supervisorId=tag+'-supervisor',adminId=tag+'-admin',programId=tag+'-program',admissionId=tag+'-original',otherId=tag+'-other',enrollmentId=tag+'-enrollment'
 const user=(id:string,role:string)=>({id,role,name:'QA',email:id+'@aact.test',password:'test-only',status:'ACTIVE'})
 await db.user.createMany({data:[user(userId,'STUDENT'),user(supervisorId,'SUPERVISOR'),user(adminId,'ADMIN')]})
 await db.program.create({data:{id:programId,slug:programId,titleAr:'QA',description:'QA',category:'DIPLOMA',active:true,price:320,semestersCount:2,maxStudyDays:90}})
 await db.programLearningPlan.create({data:{programId,supervisorId,teachingMode:'HUMAN_LED',contentPolicy:'PRELOADED',startPolicy:'MINIMUM',minimumStudents:1,status:'APPROVED',approvedAt:new Date(),deferredEnrollmentEnabled:true}})
 const common={userId,programId,program:programId,fullName:'QA',email:userId+'@aact.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',approvedAt:new Date(Date.now()-30*86400000)}
 await db.admissionApplication.create({data:{...common,id:admissionId,reference:admissionId,status:'SUPERVISOR_ASSIGNED',studyModeChoice:'HUMAN_LECTURER'}})
 await db.admissionApplication.create({data:{...common,id:otherId,reference:otherId,status:'UNDER_REVIEW',studyModeChoice:null}})
 await db.enrollment.create({data:{id:enrollmentId,userId,programId,status:'ACTIVE',createdAt:new Date(Date.now()-20*86400000)}})
 for(const [purpose,amount] of [['APPLICATION_FEE',30],['TUITION',320]] as const)await db.payment.create({data:{userId,admissionId,purpose,amount,amountCents:amount*100,status:'PAID',description:'QA',invoiceNo:tag+'-'+purpose,receiptNo:tag+'-receipt-'+purpose,paidAt:new Date()}})
 const check=async()=>{const result=await recoverHumanWaitingEnrollment(db,{admissionId,actor:{id:adminId,name:'QA'},reason:'QA verify competing admission authority',dryRun:true});if(!('eligible' in result)||!Array.isArray(result.issues))throw new Error('Expected dry-run evidence');return {eligible:result.eligible,issues:result.issues}}
 for(const status of ['AWAITING_FEE','UNDER_REVIEW','AWAITING_TUITION','SUPERVISOR_ASSIGNED','THESIS','SCHEDULED','RESULT_APPROVED','UNKNOWN_STATUS']){
   await db.admissionApplication.update({where:{id:otherId},data:{status,approvedAt:common.approvedAt,studyModeChoice:null}})
   const result=await check();expect(result.eligible).toBe(false);expect(result.issues).toContain('COMPETING_LEGACY_ADMISSION_EXISTS')
 }
 for(const status of ['REJECTED','ABANDONED','CERTIFIED']){
   await db.admissionApplication.update({where:{id:otherId},data:{status,approvedAt:common.approvedAt,studyModeChoice:'HUMAN_LECTURER'}})
   const result=await check();expect(result.eligible).toBe(true);expect(result.issues).not.toContain('COMPETING_LEGACY_ADMISSION_EXISTS')
 }
 await db.admissionApplication.update({where:{id:otherId},data:{status:'AWAITING_FEE',approvedAt:null,studyModeChoice:null}})
 expect((await check()).eligible).toBe(true)
 await db.admissionApplication.update({where:{id:otherId},data:{studyModeChoice:'HUMAN_LECTURER'}})
 expect((await check()).issues).toContain('COMPETING_LEGACY_ADMISSION_EXISTS')
 expect(await db.enrollment.findUniqueOrThrow({where:{id:enrollmentId}})).toMatchObject({status:'ACTIVE',admissionId:null,academicStartedAt:null})
 expect(await db.auditLog.count({where:{entityId:admissionId,action:'LEARNING_HUMAN_WAITING_RECOVERED'}})).toBe(0)
},30000)
