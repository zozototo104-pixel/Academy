import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { canManageMaterial, materialBookMatches, materialOverdue } from '@/lib/learning-material-policy'
import { learningMaterialScope, canReceiveAsLecturer } from '@/lib/learning-lecturer-policy'

const id=z.string().trim().min(1).max(100)
const date=z.string().datetime({offset:true}).transform(v=>new Date(v))
const createSchema=z.object({programId:id,title:z.string().trim().min(1).max(180),semester:z.number().int().min(1).max(12),dueAt:date}).strict()
const version={materialId:id,revision:z.number().int().positive()}
const patchSchema=z.discriminatedUnion('action',[
  z.object({...version,action:z.literal('receive'),bookId:id}).strict(),
  z.object({...version,action:z.literal('assignIntake'),cohortId:id,lecturerId:id,assignmentRevision:z.number().int().positive(),bookId:id,reason:z.string().trim().min(1).max(500)}).strict(),
  z.object({...version,action:z.literal('clearIntake'),reason:z.string().trim().min(1).max(500)}).strict(),
  z.object({...version,action:z.literal('confirm')}).strict(),
  z.object({...version,action:z.literal('release'),cohortId:id.nullable()}).strict(),
  z.object({...version,action:z.literal('withdraw')}).strict(),
  z.object({...version,action:z.literal('reopen')}).strict(),
  z.object({...version,action:z.literal('reschedule'),dueAt:date}).strict(),
])
const bookSelect={id:true,title:true,programId:true,semester:true,linkReadStatus:true} as const
// Filter in SQL; never return book text, URLs, storage keys or legacy base64.
const sourceWhere:Prisma.BookWhereInput={OR:[{link:{not:''}},{storageKey:{not:''}},{fileUrl:{not:''}},{data:{not:''}}]}
const planInclude={program:{select:{titleAr:true,semestersCount:true}}} as const
class MaterialError extends Error {
  constructor(message:string,readonly status:number){super(message)}
}
function fail(error:string,status:number){return NextResponse.json({error},{status,headers:{'Cache-Control':'private, no-store'}})}
function handle(error:unknown){
  if(error instanceof MaterialError)return fail(error.message,error.status)
  if(error instanceof Error&&error.message==='UNAUTHORIZED')return fail('غير مصرح',401)
  if(error&&typeof error==='object'&&'code' in error&&['P2002','P2034'].includes(String(error.code)))return fail('تعارض مع تعديل آخر؛ حدّث الصفحة',409)
  console.error('learning materials',error);return fail('تعذر تنفيذ العملية',500)
}

// The program lecturer scope deliberately remains unchanged. Only the separate
// assigned view can expose an individual handoff to a cohort-only lecturer.
const ownScope=(lecturerId:string):Prisma.LearningMaterialIntakeWhereInput=>({
  lecturerId,active:true,assignment:{active:true,lecturer:{role:'SUPERVISOR',status:'ACTIVE'},cohort:{status:{not:'CANCELLED'},plan:{program:{active:true}}}},
})
const ownScopeAssignment=(programId:string):Prisma.LearningCohortLecturerAssignmentWhereInput=>({
  active:true,lecturer:{role:'SUPERVISOR',status:'ACTIVE'},cohort:{programId,status:{not:'CANCELLED'},plan:{program:{active:true}}},
})
const assignedInclude={
  assignment:{select:{revision:true,cohort:{select:{programId:true,title:true}}}},
  material:{select:{id:true,programId:true,title:true,revision:true,semester:true,status:true,dueAt:true}},
  sourceBook:{select:{id:true,title:true,programId:true,semester:true}},
} as const
function currentHandoff(i:Prisma.LearningMaterialIntakeGetPayload<{include:typeof assignedInclude}>) {
  return i.assignmentRevision===i.assignment.revision && i.material.programId===i.assignment.cohort.programId &&
    !!i.sourceBook && materialBookMatches(i.sourceBook,i.material.programId,i.material.semester)
}

export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return fail('غير مصرح',403)
    if(req.nextUrl.searchParams.get('view')==='assigned'){
      if(actor.role!=='SUPERVISOR')return fail('غير مصرح',403)
      const materials=await db.$transaction(async tx=>{
        const rows=await tx.learningMaterialIntake.findMany({where:{...ownScope(actor.id),sourceBook:sourceWhere,material:{status:'EXPECTED'}},include:assignedInclude,orderBy:[{material:{dueAt:'asc'}},{materialId:'asc'}]})
        return rows.filter(currentHandoff).map(i=>({id:i.material.id,title:i.material.title,semester:i.material.semester,dueAt:i.material.dueAt,revision:i.material.revision,cohortTitle:i.assignment.cohort.title,book:{id:i.sourceBook!.id,title:i.sourceBook!.title}}))
      },{isolationLevel:'RepeatableRead'})
      return NextResponse.json({materials},{headers:{'Cache-Control':'private, no-store'}})
    }
    const parsed=id.safeParse(req.nextUrl.searchParams.get('programId'))
    if(!parsed.success)return fail('معرف البرنامج مطلوب',400)
    const programId=parsed.data
    const result=await db.$transaction(async tx=>{
      const plan=await tx.programLearningPlan.findFirst({where:{programId,...learningMaterialScope(actor)},include:planInclude})
      if(!plan)throw new MaterialError('الخطة غير موجودة',404)
      const [rows,books,lectures,cohorts,intakeCandidates]=await Promise.all([
        tx.learningMaterialMilestone.findMany({where:{programId},include:{book:{select:bookSelect},...(actor.role==='ADMIN'?{intake:{select:{active:true,sourceBookId:true,cohortId:true,lecturerId:true,assignmentRevision:true}}}:{})},orderBy:[{semester:'asc'},{dueAt:'asc'}]}),
        tx.book.findMany({where:{programId,...sourceWhere},select:bookSelect,orderBy:{title:'asc'}}),
        tx.lectureSession.findMany({where:{series:{programId,active:true,...(actor.role==='SUPERVISOR'?{supervisorId:actor.id}:{})},startsAt:{gte:new Date()},status:'SCHEDULED'},select:{id:true,title:true,startsAt:true,endsAt:true,provider:true,status:true},orderBy:{startsAt:'asc'},take:20}),
        tx.learningCohort.findMany({where:{programId,status:{not:'CANCELLED'}},select:{id:true,title:true},orderBy:{title:'asc'}}),
        actor.role==='ADMIN'?tx.learningCohortLecturerAssignment.findMany({where:{active:true,lecturer:{role:'SUPERVISOR',status:'ACTIVE'},cohort:{programId,status:{not:'CANCELLED'},plan:{program:{active:true}}}},select:{cohortId:true,lecturerId:true,revision:true,cohort:{select:{title:true}},lecturer:{select:{name:true}}},orderBy:[{cohortId:'asc'},{lecturerId:'asc'}]}):[],
      ])
      const sources=new Set(books.map(b=>b.id))
      const materials=rows.map(({book,...row})=>{
        const matches=Boolean(book&&materialBookMatches(book,programId,row.semester))
        const sourcePresent=Boolean(book&&matches&&sources.has(book.id))
        return {...row,book:matches?book:null,sourcePresent,overdue:materialOverdue(row.status,sourcePresent,row.dueAt)}
      })
      return {materials,books,lectures,cohorts,...(actor.role==='ADMIN'?{intakeCandidates}:{}),releaseEnabled:plan.progressiveMaterialsEnabled && plan.status==='APPROVED',semestersCount:plan.program.semestersCount,canPlan:actor.role==='ADMIN'||plan.supervisorId===actor.id}
    },{isolationLevel:'RepeatableRead'})
    return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}})
  }catch(error){return handle(error)}
}
export async function POST(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return fail('غير مصرح',403)
    const parsed=createSchema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('بيانات المادة غير صالحة',400)
    const input=parsed.data
    const material=await db.$transaction(async tx=>{
      const plan=await tx.programLearningPlan.findFirst({where:{programId:input.programId,...(actor.role==='SUPERVISOR'?{supervisorId:actor.id}:{})},include:planInclude})
      if(!plan)throw new MaterialError('الخطة غير موجودة',404)
      if(plan.program.semestersCount&&input.semester>plan.program.semestersCount)throw new MaterialError('الفصل خارج عدد فصول البرنامج',400)
      const row=await tx.learningMaterialMilestone.create({data:input})
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_MATERIAL_CREATED',entity:'LearningMaterialMilestone',entityId:row.id,details:JSON.stringify(input)}})
      return row
    },{isolationLevel:'Serializable'})
    return NextResponse.json({material},{status:201})
  }catch(error){return handle(error)}
}
export async function PATCH(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return fail('غير مصرح',403)
    const parsed=patchSchema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('بيانات المادة غير صالحة',400)
    const input=parsed.data
    const material=await db.$transaction(async tx=>{
      // Only the receipt path may accept a single, current appointment if the
      // actor is otherwise outside the program scope. Never grant program access.
      const own=input.action==='receive'&&actor.role==='SUPERVISOR'?await tx.learningMaterialIntake.findFirst({where:{materialId:input.materialId,...ownScope(actor.id)},include:assignedInclude}):null
      const permittedIntake=!!own&&currentHandoff(own)&&own.sourceBookId===(input.action==='receive'?input.bookId:null)
      const row=await tx.learningMaterialMilestone.findFirst({where:{id:input.materialId,...(!permittedIntake?{plan:learningMaterialScope(actor)}:{})},include:{plan:{include:planInclude},intake:true}})
      if(!row)throw new MaterialError('المادة غير موجودة',404)
      if(row.revision!==input.revision)throw new MaterialError('تغيرت المادة؛ حدّث الصفحة',409)
      if(input.action==='assignIntake'||input.action==='clearIntake'){
        if(actor.role!=='ADMIN')throw new MaterialError('تحديد تكليف التسليم من صلاحية الإدارة',403)
        if(row.status!=='EXPECTED')throw new MaterialError('يمكن تعديل تكليف مادة تنتظر التسليم فقط',409)
        const before=row.intake?.active?{cohortId:row.intake.cohortId,lecturerId:row.intake.lecturerId,sourceBookId:row.intake.sourceBookId,assignmentRevision:row.intake.assignmentRevision}:null
        let next:typeof before=null
        if(input.action==='assignIntake'){
          const active=await tx.learningCohortLecturerAssignment.findFirst({where:{cohortId:input.cohortId,lecturerId:input.lecturerId,...ownScopeAssignment(row.programId)},select:{revision:true}})
          if(!active||active.revision!==input.assignmentRevision)throw new MaterialError('تكليف المحاضر غير متاح أو تغير',409)
          const book=await tx.book.findFirst({where:{id:input.bookId,programId:row.programId,...sourceWhere},select:bookSelect})
          if(!book||!materialBookMatches(book,row.programId,row.semester))throw new MaterialError('اختر مصدرًا مسجلًا لهذا البرنامج والفصل',400)
          next={cohortId:input.cohortId,lecturerId:input.lecturerId,sourceBookId:book.id,assignmentRevision:active.revision}
          await tx.learningMaterialIntake.upsert({where:{materialId:row.id},create:{materialId:row.id,...next},update:{...next,active:true}})
        }else{
          if(!before)throw new MaterialError('لا يوجد تكليف تسليم نشط',409)
          await tx.learningMaterialIntake.update({where:{materialId:row.id},data:{active:false}})
        }
        const changed=await tx.learningMaterialMilestone.updateMany({where:{id:row.id,revision:input.revision,status:'EXPECTED'},data:{revision:{increment:1}}})
        if(changed.count!==1)throw new MaterialError('تغيرت المادة؛ حدّث الصفحة',409)
        await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_MATERIAL_UPDATED',entity:'LearningMaterialMilestone',entityId:row.id,details:JSON.stringify({action:input.action,previousRevision:input.revision,nextRevision:input.revision+1,before,next,reason:input.reason})}})
        return {id:row.id,revision:input.revision+1,status:row.status}
      }
      if(input.action==='receive'&&row.intake?.active&&actor.role!=='ADMIN'&&row.plan.supervisorId!==actor.id&&!permittedIntake)throw new MaterialError('تسليم هذه المادة محدد بتكليف ومصدر معينين',403)
      if(!canManageMaterial(actor,row.plan.supervisorId,row.status,input.action)&&!canReceiveAsLecturer(actor,actor.id!==row.plan.supervisorId,row.status,input.action))throw new MaterialError('الإجراء غير مسموح',403)
      let data: Prisma.LearningMaterialMilestoneUncheckedUpdateManyInput = {}
      if(input.action==='receive'||input.action==='confirm'||input.action==='release'){
        const bookId=input.action==='receive'?input.bookId:row.bookId
        const book=bookId?await tx.book.findFirst({where:{id:bookId,programId:row.programId,...sourceWhere},select:bookSelect}):null
        if(!book||!materialBookMatches(book,row.programId,row.semester))throw new MaterialError('اربط المادة بكتاب من البرنامج والفصل الصحيح وله مصدر مسجل',400)
        if(input.action==='release'){
          if(row.releasedAt || !row.plan.progressiveMaterialsEnabled || row.plan.status!=='APPROVED')throw new MaterialError('الإتاحة تتطلب مادة غير منشورة وخطة تدريجية معتمدة',409)
          if(input.cohortId && !await tx.learningCohort.findFirst({where:{id:input.cohortId,programId:row.programId,status:{not:'CANCELLED'}},select:{id:true}}))throw new MaterialError('الدفعة خارج نطاق الإتاحة',400)
          data={releasedAt:new Date(),releaseCohortId:input.cohortId}
        }else data={bookId:book.id,status:input.action==='receive'?'RECEIVED':'CONFIRMED'}
      }else if(input.action==='reopen'){data={status:'EXPECTED',bookId:null,releasedAt:null,releaseCohortId:null};if(row.intake?.active)await tx.learningMaterialIntake.update({where:{materialId:row.id},data:{active:false}})}
      else if(input.action==='withdraw'){
        if(!row.releasedAt)throw new MaterialError('المادة غير متاحة للطلاب',409)
        data={releasedAt:null,releaseCohortId:null}
      }
      else data={dueAt:input.dueAt}
      const updated=await tx.learningMaterialMilestone.updateMany({where:{id:row.id,revision:input.revision,status:row.status},data:{...data,revision:{increment:1}}})
      if(updated.count!==1)throw new MaterialError('تغيرت المادة؛ حدّث الصفحة',409)
      const availabilityBefore=input.action==='release'||input.action==='withdraw'
        ? {previousReleasedAt:row.releasedAt,previousReleaseCohortId:row.releaseCohortId}
        : {}
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_MATERIAL_UPDATED',entity:'LearningMaterialMilestone',entityId:row.id,
        details:JSON.stringify({action:input.action,previousStatus:row.status,previousRevision:row.revision,nextRevision:row.revision+1,...availabilityBefore,...data})}})
      const title=input.action==='release'?'إتاحة المادة للطلاب':input.action==='withdraw'?'سحب إتاحة المادة':input.action==='receive'?'مادة مستلمة للمراجعة':input.action==='confirm'?'تم تأكيد استلام المادة':input.action==='reopen'?'إعادة طلب المادة':'تغيير موعد تسليم المادة'
      await notifyLearningStaff(tx,row.plan.supervisorId,title,'برنامج «'+row.plan.program.titleAr+'» — مادة «'+row.title+'». راجع جدول التسليم.')
      if(permittedIntake)return {id:row.id,revision:input.revision+1,status:'RECEIVED'}
      return tx.learningMaterialMilestone.findUniqueOrThrow({where:{id:row.id}})
    },{isolationLevel:'Serializable'})
    return NextResponse.json({material},{headers:{'Cache-Control':'private, no-store'}})
  }catch(error){return handle(error)}
}
