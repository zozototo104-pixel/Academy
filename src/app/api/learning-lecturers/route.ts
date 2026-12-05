import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notifyLearningStaff } from '@/lib/learning-notices'

const id=z.string().trim().min(1).max(100)
const change=z.object({programId:id,lecturerId:id,active:z.boolean()}).strict()
function fail(error:string,status:number){return NextResponse.json({error},{status})}
class AssignmentError extends Error{constructor(message:string,readonly status:number){super(message)}}
function handle(e:unknown){
  if(e instanceof AssignmentError)return fail(e.message,e.status)
  if(e instanceof Error&&e.message==='UNAUTHORIZED')return fail('غير مصرح',401)
  if(e&&typeof e==='object'&&'code' in e&&['P2002','P2034'].includes(String(e.code)))return fail('تعارض مع تعديل آخر؛ حدّث الصفحة',409)
  console.error('learning lecturer assignments',e)
  return fail('تعذر تنفيذ العملية',500)
}
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return fail('غير مصرح',403)
    const programId=req.nextUrl.searchParams.get('programId')
    if(!programId){
      if(actor.role!=='SUPERVISOR')return fail('معرف البرنامج مطلوب',400)
      const own=await db.learningLecturerAssignment.findMany({where:{lecturerId:actor.id,active:true,plan:{supervisorId:{not:actor.id}}},select:{programId:true,plan:{select:{program:{select:{titleAr:true}}}}}})
      return NextResponse.json({own:own.map(a=>({programId:a.programId,title:a.plan.program.titleAr}))},{headers:{'Cache-Control':'private, no-store'}})
    }
    const parsed=id.safeParse(programId)
    if(!parsed.success)return fail('معرف البرنامج غير صالح',400)
    const data=await db.$transaction(async tx=>{
      const plan=await tx.programLearningPlan.findFirst({where:{programId,...(actor.role==='SUPERVISOR'?{supervisorId:actor.id}:{})},select:{programId:true,supervisorId:true}})
      if(!plan)throw new AssignmentError('الخطة غير موجودة',404)
      const assignments=await tx.learningLecturerAssignment.findMany({where:{programId,active:true},select:{lecturerId:true,lecturer:{select:{name:true,role:true,status:true}}},orderBy:{createdAt:'asc'}})
      const candidates=actor.role==='ADMIN'?await tx.user.findMany({where:{role:'SUPERVISOR',status:'ACTIVE',id:{not:plan.supervisorId}},select:{id:true,name:true},orderBy:{name:'asc'}}):[]
      return {assignments,candidates}
    },{isolationLevel:'RepeatableRead'})
    return NextResponse.json(data,{headers:{'Cache-Control':'private, no-store'}})
  }catch(e){return handle(e)}
}
export async function PATCH(req:NextRequest){
  try{
    const actor=await requireUser()
    if(actor.role!=='ADMIN')return fail('تعيين المحاضر من صلاحية الإدارة',403)
    const parsed=change.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('بيانات التعيين غير صالحة',400)
    const input=parsed.data
    const assignment=await db.$transaction(async tx=>{
      const plan=await tx.programLearningPlan.findUnique({where:{programId:input.programId},include:{program:{select:{titleAr:true}}}})
      if(!plan)throw new AssignmentError('الخطة غير موجودة',404)
      const existing=await tx.learningLecturerAssignment.findUnique({where:{programId_lecturerId:{programId:input.programId,lecturerId:input.lecturerId}}})
      if(input.active){
        if(plan.supervisorId===input.lecturerId)throw new AssignmentError('مشرف الخطة لديه الصلاحيات أصلًا',400)
        const user=await tx.user.findFirst({where:{id:input.lecturerId,role:'SUPERVISOR',status:'ACTIVE'},select:{id:true}})
        if(!user)throw new AssignmentError('اختر حساب مشرف نشطًا للمحاضر',400)
      }else if(!existing)throw new AssignmentError('التعيين غير موجود',404)
      if(existing?.active===input.active)return existing
      const row=await tx.learningLecturerAssignment.upsert({where:{programId_lecturerId:{programId:input.programId,lecturerId:input.lecturerId}},create:input,update:{active:input.active}})
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:input.active?'LEARNING_LECTURER_ASSIGNED':'LEARNING_LECTURER_REVOKED',entity:'ProgramLearningPlan',entityId:input.programId,details:JSON.stringify(input)}})
      await notifyLearningStaff(tx,plan.supervisorId,input.active?'تعيين محاضر للبرنامج':'إلغاء تعيين محاضر','برنامج «'+plan.program.titleAr+'» — تم تحديث مسؤوليات تسليم المواد.')
      return row
    },{isolationLevel:'Serializable'})
    return NextResponse.json({assignment})
  }catch(e){return handle(e)}
}
