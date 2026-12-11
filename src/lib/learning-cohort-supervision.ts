import type { Prisma } from '@prisma/client'

// For an exact-cohort read only. Never use this to authorize a whole program.
export function cohortSupervisorReadScope(actorId:string):Prisma.LearningCohortWhereInput {
  return {status:{not:'CANCELLED'},academicSupervision:{supervisorId:actorId,supervisor:{role:'SUPERVISOR',status:'ACTIVE'}}}
}
export class SupervisionError extends Error {constructor(message:string,readonly status:number){super(message)}}
type Change={programId:string;cohortId:string;supervisorId:string|null;revision:number;reason:string}
type Actor={id:string;name:string;role:string}

// Caller uses Serializable; slot survives revocation so an old assignment cannot be replayed.
export async function changeCohortSupervision(tx:Prisma.TransactionClient,actor:Actor,input:Change) {
  if(actor.role!=='ADMIN')throw new SupervisionError('التكليف من صلاحية الإدارة',403)
  const cohort=await tx.learningCohort.findFirst({where:{id:input.cohortId,programId:input.programId},select:{
    status:true,plan:{select:{supervisorId:true}},academicSupervision:{select:{supervisorId:true,revision:true,supervisor:{select:{name:true}}}},
  }})
  if(!cohort)throw new SupervisionError('الدفعة غير متاحة',404)
  const prior=cohort.academicSupervision
  if((prior?.revision??0)!==input.revision)throw new SupervisionError('تغيّر التكليف؛ حدّث القائمة',409)
  let nextName:string|null=null
  if(input.supervisorId){
    if(cohort.status==='CANCELLED')throw new SupervisionError('لا تعيين لدفعة ملغاة',409)
    if(input.supervisorId===cohort.plan.supervisorId)throw new SupervisionError('مشرف الخطة يتابع دفعاته أصلًا',400)
    const next=await tx.user.findFirst({where:{id:input.supervisorId,role:'SUPERVISOR',status:'ACTIVE'},select:{name:true}})
    if(!next)throw new SupervisionError('اختر مشرفًا نشطًا',400)
    nextName=next.name
  }
  if((prior?.supervisorId??null)===input.supervisorId)return {revision:input.revision}
  if(prior){
    const claimed=await tx.learningCohortSupervision.updateMany({
      where:{cohortId:input.cohortId,revision:input.revision},data:{supervisorId:input.supervisorId,revision:{increment:1}},
    })
    if(!claimed.count)throw new SupervisionError('تغيّر التكليف؛ حدّث القائمة',409)
  }else await tx.learningCohortSupervision.create({data:{cohortId:input.cohortId,supervisorId:input.supervisorId}})
  const revision=input.revision+1
  await tx.auditLog.create({data:{
    actorId:actor.id,actorName:actor.name,entity:'LearningCohort',entityId:input.cohortId,action:'LEARNING_COHORT_SUPERVISION_CHANGED',
    details:JSON.stringify({programId:input.programId,previousId:prior?.supervisorId??null,nextId:input.supervisorId,previousName:prior?.supervisor?.name??null,nextName,
      previousRevision:input.revision,nextRevision:revision,reason:input.reason}),
  }})
  return {revision}
}
