import { z } from 'zod'
import { db } from './db'
import { notifyLearningStaff } from './learning-notices'
import { clearPublicProgramsCache } from './programs-public-cache'

const scope = { programId: z.string().trim().min(1).max(100), revision: z.number().int().positive(), reason: z.string().trim().min(1).max(500) }
export const proposePolicySchema = z.object({ ...scope, action: z.literal('proposePolicy'),
  teachingMode: z.enum(['SELF_STUDY','HUMAN_LED','HYBRID']),
  contentPolicy: z.enum(['PRELOADED','PROGRESSIVE','LECTURER_MATERIALS','MIXED']),
}).strict()
export const decidePolicySchema = z.object({ ...scope, action: z.literal('decidePolicy'), proposalId: z.string().trim().min(1).max(100),
  decision: z.enum(['APPROVED','RETURNED','REJECTED']),
}).strict()
type Input = z.infer<typeof proposePolicySchema> | z.infer<typeof decidePolicySchema>
export class PolicyAmendmentError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export function hasLearningPlanPolicyUse(
  plan: { deferredEnrollmentEnabled: boolean; progressiveMaterialsEnabled: boolean },
  program?: { admissions: number; enrollments: number } | null,
  planUse?: { cohorts: number; waitingRegistrations: number; materials: number } | null,
) {
  return Boolean(plan.deferredEnrollmentEnabled || plan.progressiveMaterialsEnabled || program?.admissions
    || program?.enrollments || planUse?.cohorts || planUse?.waitingRegistrations || planUse?.materials)
}

export async function applyPolicyAmendment(actor: {id:string;name:string;role:string}, input: Input) {
  const propose = input.action === 'proposePolicy'
  if (propose ? actor.role !== 'SUPERVISOR' : actor.role !== 'ADMIN') throw new PolicyAmendmentError('الإجراء غير مسموح لهذا الدور',403)
  const result = await db.$transaction(async tx => {
    // Serialize proposals and plan changes. Lock the program before checking student rights;
    // new related rows cannot publish a different entitlement during this transaction.
    await tx.$queryRaw`SELECT id FROM "Program" WHERE id=${input.programId} FOR UPDATE`
    await tx.$queryRaw`SELECT "programId" FROM "ProgramLearningPlan" WHERE "programId"=${input.programId} FOR UPDATE`
    const plan=await tx.programLearningPlan.findUnique({where:{programId:input.programId},include:{supervisor:{select:{role:true,status:true}}}})
    if (!plan || (propose && plan.supervisorId !== actor.id)) throw new PolicyAmendmentError('الخطة غير موجودة',404)
    if (plan.revision !== input.revision) throw new PolicyAmendmentError('تغير إصدار الخطة؛ أعد تحميلها',409)
    const current = {teachingMode:plan.teachingMode,contentPolicy:plan.contentPolicy}
    const supervisorActive=plan.supervisor.role==='SUPERVISOR'&&plan.supervisor.status==='ACTIVE'
    let auditAction: string, title: string, nextRevision=plan.revision
    let proposal
    if (input.action==='proposePolicy') {
      if(!supervisorActive) throw new PolicyAmendmentError('تكليف المشرف غير نشط',403)
      if(plan.status==='SUBMITTED') throw new PolicyAmendmentError('الإصدار المقدم قيد المراجعة',409)
      if(input.teachingMode===plan.teachingMode&&input.contentPolicy===plan.contentPolicy) throw new PolicyAmendmentError('لم تختلف الإعدادات المقترحة عن الخطة',400)
      if(await tx.learningPlanPolicyAmendment.findUnique({where:{pendingSlot:plan.programId},select:{id:true}})) throw new PolicyAmendmentError('يوجد اقتراح قيد المراجعة',409)
      proposal=await tx.learningPlanPolicyAmendment.create({data:{
        programId:plan.programId,pendingSlot:plan.programId,baseRevision:plan.revision,
        previousTeachingMode:plan.teachingMode,previousContentPolicy:plan.contentPolicy,
        teachingMode:input.teachingMode,contentPolicy:input.contentPolicy,proposedById:actor.id,proposedByName:actor.name,reason:input.reason,
      }})
      auditAction='LEARNING_PLAN_POLICY_PROPOSED';title='اقتراح نمط التدريس وسياسة المواد بانتظار القرار'
    } else {
      const pending=await tx.learningPlanPolicyAmendment.findFirst({where:{id:input.proposalId,programId:input.programId}})
      if(!pending) throw new PolicyAmendmentError('الاقتراح غير موجود',404)
      if(pending.status!=='PENDING') throw new PolicyAmendmentError('سبق البتّ في الاقتراح',409)
      if(input.decision==='APPROVED') {
        if(!supervisorActive || pending.proposedById!==plan.supervisorId || plan.status==='SUBMITTED'
          || pending.baseRevision!==plan.revision || pending.previousTeachingMode!==plan.teachingMode || pending.previousContentPolicy!==plan.contentPolicy)
          throw new PolicyAmendmentError('تعذّر اعتماد اقتراح قديم أو غير مستحق؛ أعده للمراجعة',409)
        // Existing cohorts do not snapshot teaching/content mode. Never reinterpret their rules,
        // student registrations or previously scoped materials by changing the live plan underneath them.
        const footprint=await tx.program.findUniqueOrThrow({where:{id:plan.programId},select:{_count:{select:{admissions:true,enrollments:true}},
          learningPlan:{select:{_count:{select:{cohorts:true,waitingRegistrations:true,materials:true}}}}}})
        const used=footprint.learningPlan?._count
        if(hasLearningPlanPolicyUse(plan,footprint._count,used))
          throw new PolicyAmendmentError('للخطة ارتباطات دراسية أو مواد أو تسجيل مؤجل؛ لا يمكن تغيير سياسة قائمة بأثر رجعي',409)
        const changed=await tx.programLearningPlan.updateMany({where:{programId:plan.programId,revision:pending.baseRevision,supervisorId:pending.proposedById,status:plan.status},
          data:{teachingMode:pending.teachingMode,contentPolicy:pending.contentPolicy,revision:{increment:1},...(plan.status==='APPROVED'?{approvedAt:new Date()}:{})}})
        if(changed.count!==1) throw new PolicyAmendmentError('تغيرت الخطة أثناء المراجعة',409)
        nextRevision++
      }
      const claimed=await tx.learningPlanPolicyAmendment.updateMany({where:{id:pending.id,pendingSlot:plan.programId,status:'PENDING'},data:{
        pendingSlot:null,status:input.decision,decidedById:actor.id,decidedByName:actor.name,decidedAt:new Date(),decisionReason:input.reason,
      }})
      if(claimed.count!==1)throw new PolicyAmendmentError('سبق البتّ في الاقتراح',409)
      proposal=await tx.learningPlanPolicyAmendment.findUniqueOrThrow({where:{id:pending.id}})
      auditAction='LEARNING_PLAN_POLICY_'+input.decision
      title=input.decision==='APPROVED'?'اعتُمد اقتراح سياسة التدريس':input.decision==='RETURNED'?'أعيد اقتراح سياسة التدريس للتعديل':'رُفض اقتراح سياسة التدريس'
    }
    await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'ProgramLearningPlan',entityId:plan.programId,action:auditAction,
      details:JSON.stringify({proposalId:proposal.id,baseRevision:proposal.baseRevision,previousRevision:plan.revision,nextRevision,before:current,
        proposed:{teachingMode:proposal.teachingMode,contentPolicy:proposal.contentPolicy},reason:input.reason,status:proposal.status})}})
    await notifyLearningStaff(tx,plan.supervisorId,title,'راجع الاقتراح والقرار في مساحة الخطة والدفعات.')
    return proposal
  },{isolationLevel:'Serializable'}).catch((error:unknown)=>{
    const e=error as {code?:string;meta?:{code?:string}}|null
    // A row lock conflict from raw SQL is P2010, whereas a Prisma write conflict is P2034.
    if(e?.code==='P2034'||e?.code==='P2002'||(e?.code==='P2010'&&['40001','40P01'].includes(e.meta?.code??'')))
      throw new PolicyAmendmentError('تغيّر الاقتراح أو الخطة بالتزامن؛ أعد تحميلها',409)
    throw error
  })
  if(input.action==='decidePolicy'&&input.decision==='APPROVED')clearPublicProgramsCache()
  return result
}
