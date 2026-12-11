import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireSupervisor, type SupervisorActor } from '@/lib/supervisor-scope'
import { cohortManualUnitPackage, type CohortManualUnitPackage } from '@/lib/manual-unit-package'
import { canPublishUnitExamFromQuestions } from '@/lib/unit-exam-policy'
import { captureCohortDraftSourceEvidence, cohortDraftSourceStillCurrent } from '@/lib/cohort-draft-source-evidence'
import { unitMutationConflict } from '@/lib/unit-deletion-protection'

export const runtime='nodejs'
export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store'}
class DraftError extends Error { constructor(message:string,readonly status=409){super(message)} }
const fail=(error:string,status:number)=>NextResponse.json({error},{status,headers})
function handle(e:unknown){
  if(e instanceof DraftError)return fail(e.message,e.status)
  if((e as Error)?.message==='UNAUTHORIZED')return fail('صلاحيات الإشراف أو الإدارة مطلوبة',403)
  if(unitMutationConflict(e)||(e as {code?:string})?.code==='P2002')return fail('تغيرت حالة الدفعة أو المسودة؛ أعد التحميل.',409)
  console.error('cohort unit draft error',e)
  return fail('تعذر تنفيذ إجراء محتوى الدفعة',500)
}
function cohortScope(actor:SupervisorActor):Prisma.LearningCohortWhereInput{
  if(actor.role==='ADMIN')return {status:{not:'CANCELLED'}}
  if(actor.role!=='SUPERVISOR')return {id:{in:[]}}
  return {status:{not:'CANCELLED'},OR:[
    {academicSupervision:{is:{supervisorId:actor.id}}},
    {lecturerAssignments:{some:{lecturerId:actor.id,active:true}}},
    {plan:{supervisorId:actor.id}},
    {plan:{teachingMode:{in:['HUMAN_LED','HYBRID']},lecturers:{some:{lecturerId:actor.id,active:true}}}},
  ]}
}
async function activeActor(tx:Prisma.TransactionClient,actor:SupervisorActor){
  if(!await tx.user.findFirst({where:{id:actor.id,role:actor.role,status:'ACTIVE'},select:{id:true}}))throw new DraftError('الحساب غير مخول',403)
}
const cohortSelect={id:true,programId:true,title:true,planRevision:true,plan:{select:{program:{select:{id:true,titleAr:true,semestersCount:true}}}}} satisfies Prisma.LearningCohortSelect
async function scope(tx:Prisma.TransactionClient,actor:SupervisorActor,cohortId:string){
  await activeActor(tx,actor)
  const cohort=await tx.learningCohort.findFirst({where:{id:cohortId,...cohortScope(actor)},select:cohortSelect})
  if(!cohort)throw new DraftError('الدفعة خارج نطاق تكليفك',403)
  return cohort
}
async function lockedScope(tx:Prisma.TransactionClient,actor:SupervisorActor,cohortId:string){
  await scope(tx,actor,cohortId)
  await tx.$queryRaw`SELECT "id" FROM "LearningCohort" WHERE "id" = ${cohortId} FOR UPDATE`
  return scope(tx,actor,cohortId)
}
// Only books actually released to this cohort are offered to an author.
// An administrator must independently release the book; a draft cannot do so.
function booksScope(cohortId:string,programId:string):Prisma.BookWhereInput {
  return {programId,OR:[
    {program:{learningPlan:{progressiveMaterialsEnabled:false}}},
    {learningMilestones:{some:{programId,status:'CONFIRMED',releasedAt:{not:null},OR:[{releaseCohortId:cohortId},{releaseCohortId:null}]}}},
  ]}
}
const view=(row:{id:string;cohortId:string;planRevision:number;revision:number;status:string;payload:string;reviewNote:string|null;updatedAt:Date})=>{
  const p=cohortManualUnitPackage.parse(JSON.parse(row.payload))
  return {id:row.id,cohortId:row.cohortId,planRevision:row.planRevision,revision:String(row.revision),status:row.status,reviewNote:row.reviewNote,updatedAt:row.updatedAt,
    title:p.title,summary:p.summary,semester:p.semester,sourceBookId:p.sourceBookId??null,objectives:p.objectives,content:p.content,
    studyGuides:[{...p.guide,status:'DRAFT'}],exam:{...p.exam,_count:{attempts:0}}}
}
const audit=(tx:Prisma.TransactionClient,actor:SupervisorActor,id:string,action:string,details:unknown)=>tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'CohortManualUnitDraft',entityId:id,action,details:JSON.stringify(details)}})
const revisionSchema=z.string().regex(/^[1-9][0-9]{0,8}$/)
const reviewSchema=z.object({cohortId:z.string().min(1).max(128),unitId:z.string().uuid(),expectedRevision:revisionSchema,action:z.enum(['review','return']),note:z.string().trim().max(2000).default('')})
const removeSchema=z.object({cohortId:z.string().min(1).max(128),unitId:z.string().uuid(),expectedRevision:revisionSchema,confirmCascade:z.literal(true)})
function canonicalPayload(p:CohortManualUnitPackage,sourceEvidence:Awaited<ReturnType<typeof captureCohortDraftSourceEvidence>>){
  return JSON.stringify({...p,unitId:undefined,expectedRevision:undefined,_sourceEvidence:sourceEvidence??undefined})
}
async function lockDraft(tx:Prisma.TransactionClient,cohortId:string,id:string,expectedRevision:string){
  await tx.$queryRaw`SELECT "id" FROM "CohortManualUnitDraft" WHERE "id" = ${id} AND "cohortId" = ${cohortId} FOR UPDATE`
  const row=await tx.cohortManualUnitDraft.findFirst({where:{id,cohortId}})
  if(!row)throw new DraftError('المسودة غير موجودة في هذه الدفعة',404)
  if(String(row.revision)!==expectedRevision)throw new DraftError('تغير إصدار المسودة؛ أعد التحميل')
  return row
}
export async function GET(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    await activeActor(db,actor)
    const cohortId=req.nextUrl.searchParams.get('cohortId')
    if(!cohortId){
      const cohorts=await db.learningCohort.findMany({where:cohortScope(actor),select:cohortSelect,orderBy:[{programId:'asc'},{title:'asc'}]})
      return NextResponse.json({cohorts:cohorts.map(c=>({id:c.id,programId:c.programId,title:c.title,planRevision:c.planRevision,program:c.plan.program}))},{headers})
    }
    const c=await scope(db,actor,cohortId)
    const canReview=actor.role==='ADMIN'
    const [units,books,curriculumVersions]=await Promise.all([
      db.cohortManualUnitDraft.findMany({where:{cohortId},orderBy:[{createdAt:'asc'},{id:'asc'}]}),
      db.book.findMany({where:booksScope(cohortId,c.programId),select:{id:true,title:true,semester:true},orderBy:{title:'asc'}}),
      // Only an administrator sees version receipts. Never include the manifest or its review evidence.
      canReview?db.cohortCurriculumVersion.findMany({
        where:{cohortId:c.id},orderBy:{revision:'desc'},take:10,
        select:{id:true,revision:true,planRevision:true,createdAt:true,activatedAt:true},
      }):Promise.resolve(undefined),
    ])
    return NextResponse.json({program:c.plan.program,cohortId,planRevision:c.planRevision,units:units.map(view),books,canReview,
      ...(canReview?{curriculumVersions}:{}),
    },{headers})
  }catch(e){return handle(e)}
}
export async function POST(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    const parsed=cohortManualUnitPackage.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail(parsed.error.issues[0]?.message||'بيانات الوحدة غير مكتملة',400)
    const p=parsed.data
    if(!canPublishUnitExamFromQuestions(p.exam.questions))return fail('راجع أسئلة الامتحان قبل الحفظ',400)
    const saved=await db.$transaction(async tx=>{
      const c=await lockedScope(tx,actor,p.cohortId)
      if(c.programId!==p.programId)throw new DraftError('الدفعة لا تنتمي لهذا البرنامج',400)
      if(c.planRevision!==p.planRevision)throw new DraftError('تغير إصدار خطة الدفعة؛ أعد المراجعة')
      if(p.semester>(c.plan.program.semestersCount||2))throw new DraftError('الفصل خارج البرنامج',400)
      if(p.guide.sourceKnowledgeIds.length)throw new DraftError('استخدم مراجع الصفحات اليدوية؛ لا تربط معرفات بنك المعرفة من هذه المسودة',400)
      // A lost CREATE acknowledgement must not bind an old request to a different release.
      if(!p.unitId){
        const existing=await tx.cohortManualUnitDraft.findUnique({where:{id:p.requestId}})
        if(existing){
          if(existing.cohortId!==c.id||existing.createdById!==actor.id)throw new DraftError('معرف طلب مستخدم سابقًا لبيانات مختلفة')
          const raw:unknown=JSON.parse(existing.payload)
          const prior=cohortManualUnitPackage.safeParse(raw)
          if(!prior.success||canonicalPayload(prior.data,null)!==canonicalPayload(p,null)||
            !await cohortDraftSourceStillCurrent(tx,p,raw))throw new DraftError('تغيرت بيانات الطلب أو مصدره؛ أعد فتح المسودة قبل تعديلها')
          return existing
        }
      }
      const sourceEvidence=await captureCohortDraftSourceEvidence(tx,p)
      if(p.sourceBookId&&!sourceEvidence)throw new DraftError('الكتاب غير متاح لهذه الدفعة والفصل',400)
      const payload=canonicalPayload(p,sourceEvidence)
      if(p.unitId){
        const row=await lockDraft(tx,c.id,p.unitId,p.expectedRevision!)
        if(row.planRevision!==c.planRevision)throw new DraftError('هذه المسودة تخص إصدارًا سابقًا من خطة الدفعة')
        const updated=await tx.cohortManualUnitDraft.update({where:{id:row.id},data:{payload,revision:{increment:1},status:'DRAFT',updatedById:actor.id,reviewNote:null,reviewedAt:null,reviewedById:null}})
        await audit(tx,actor,row.id,'COHORT_UNIT_DRAFT_UPDATED',{cohortId:c.id,planRevision:c.planRevision,revision:updated.revision,examReviewed:true,sourceEvidence})
        return updated
      }
      const row=await tx.cohortManualUnitDraft.create({data:{id:p.requestId,cohortId:c.id,planRevision:c.planRevision,payload,createdById:actor.id,updatedById:actor.id}})
      await audit(tx,actor,row.id,'COHORT_UNIT_DRAFT_CREATED',{cohortId:c.id,planRevision:c.planRevision,examReviewed:true,sourceEvidence})
      return row
    },{isolationLevel:'Serializable',timeout:30000})
    return NextResponse.json({ok:true,unit:view(saved),message:'حُفظت حزمة الدفعة للمراجعة. لم تُنشر للطلاب ولم تدخل في متطلبات الدرجات.'},{headers})
  }catch(e){return handle(e)}
}
export async function PATCH(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    if(actor.role!=='ADMIN')return fail('مراجعة المسودة من صلاحية الإدارة',403)
    const parsed=reviewSchema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('بيانات المراجعة غير صالحة',400)
    const p=parsed.data
    if(p.action==='return'&&!p.note)return fail('اكتب سبب الإعادة',400)
    const row=await db.$transaction(async tx=>{
      const c=await lockedScope(tx,actor,p.cohortId)
      const draft=await lockDraft(tx,c.id,p.unitId,p.expectedRevision)
      if(draft.planRevision!==c.planRevision)throw new DraftError('هذه المسودة تخص إصدارًا سابقًا من الخطة')
      if(p.action==='review'){
        const raw:unknown=JSON.parse(draft.payload)
        const saved=cohortManualUnitPackage.safeParse(raw)
        if(!saved.success||!await cohortDraftSourceStillCurrent(tx,{cohortId:c.id,programId:c.programId,semester:saved.data.semester,sourceBookId:saved.data.sourceBookId},raw))
          throw new DraftError('تغير مصدر المسودة أو إتاحته؛ أعدها للتعديل ثم احفظ المصدر الحالي قبل المراجعة.')
      }
      const updated=await tx.cohortManualUnitDraft.update({where:{id:draft.id},data:{status:p.action==='review'?'REVIEWED':'RETURNED',revision:{increment:1},reviewedById:actor.id,reviewedAt:new Date(),reviewNote:p.note||null}})
      await audit(tx,actor,draft.id,'COHORT_UNIT_DRAFT_'+updated.status,{cohortId:c.id,revision:updated.revision,note:p.note})
      return updated
    },{isolationLevel:'Serializable'})
    return NextResponse.json({ok:true,unit:view(row),message:'حُفظت المراجعة الإدارية دون نشر الوحدة.'},{headers})
  }catch(e){return handle(e)}
}
export async function DELETE(req:NextRequest){
  try{
    const actor=await requireSupervisor()
    const parsed=removeSchema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('يلزم تأكيد حذف المسودة كاملة',400)
    const p=parsed.data
    await db.$transaction(async tx=>{
      const c=await lockedScope(tx,actor,p.cohortId)
      const row=await lockDraft(tx,c.id,p.unitId,p.expectedRevision)
      if(row.status==='REVIEWED'&&actor.role!=='ADMIN')throw new DraftError('المسودة مراجعة من الإدارة؛ أعد فتحها أو اطلب إعادتها قبل حذفها')
      await tx.cohortManualUnitDraft.delete({where:{id:row.id}})
      await audit(tx,actor,row.id,'COHORT_UNIT_DRAFT_DELETED',{cohortId:c.id,revision:row.revision})
    },{isolationLevel:'Serializable'})
    return NextResponse.json({ok:true},{headers})
  }catch(e){return handle(e)}
}
