import type { Prisma } from '@prisma/client'
import { notifyLearningStaff } from './learning-notices'
import { isAactTestEmail } from './prod-safety'

export class ScopeError extends Error { constructor(message: string, readonly status: number) { super(message) } }

export async function applyCohortLecturerAssignment(tx:Prisma.TransactionClient,actor:{id:string;name:string;role:string},input:{programId:string;cohortId:string;lecturerId:string;revision:number;active:boolean;reason:string}){
  if(actor.role!=='ADMIN')throw new ScopeError('تعيين محاضر الدفعة من صلاحية الإدارة',403)
  const cohort=await tx.learningCohort.findFirst({where:{id:input.cohortId,programId:input.programId},select:{id:true,title:true,status:true,plan:{select:{supervisorId:true,program:{select:{titleAr:true}}}}}})
  if(!cohort)throw new ScopeError('الدفعة غير موجودة',404)
  const key={cohortId:cohort.id,lecturerId:input.lecturerId}
  const existing=await tx.learningCohortLecturerAssignment.findUnique({where:{cohortId_lecturerId:key}})
  if((existing?.revision??0)!==input.revision)throw new ScopeError('تغيّر التكليف؛ حدّث الصفحة',409)
  if(input.active){
    if(cohort.status==='CANCELLED')throw new ScopeError('لا يمكن التعيين في دفعة ملغاة',409)
    if(cohort.plan.supervisorId===input.lecturerId)throw new ScopeError('مشرف الخطة يتابع دفعاته دون تكليف كمحاضر',400)
    if(!await tx.user.findFirst({where:{id:input.lecturerId,role:'SUPERVISOR',status:'ACTIVE'},select:{id:true}}))throw new ScopeError('اختر حساب محاضر نشطًا',400)
  } else if(!existing)throw new ScopeError('التكليف غير موجود',404)
  if(existing?.active===input.active)return existing
  const assignment=await tx.learningCohortLecturerAssignment.upsert({where:{cohortId_lecturerId:key},create:{...key,active:true},update:{active:input.active,revision:{increment:1}}})
  await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'LearningCohort',entityId:cohort.id,action:input.active?'LEARNING_COHORT_LECTURER_ASSIGNED':'LEARNING_COHORT_LECTURER_REVOKED',details:JSON.stringify({programId:input.programId,...key,previous:{active:existing?.active??false,revision:input.revision},next:{active:assignment.active,revision:assignment.revision},reason:input.reason})}})
  const title=input.active?'تكليف محاضر لدفعة':'إلغاء تكليف محاضر لدفعة'
  const body='برنامج «'+cohort.plan.program.titleAr+'» — دفعة «'+cohort.title+'».'
  await notifyLearningStaff(tx,cohort.plan.supervisorId,title,body)
  const lecturer=await tx.user.findUniqueOrThrow({where:{id:input.lecturerId},select:{email:true}})
  if(!isAactTestEmail(lecturer.email))await tx.notification.create({data:{userId:input.lecturerId,type:'GENERAL',title,body,link:'supervisor'}})
  return assignment
}
