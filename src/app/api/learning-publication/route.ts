import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { getServiceFlow } from '@/lib/service-flows'
import { isGenericAllSpecializationsProgram } from '@/lib/program-tracks'
import { clearPublicProgramsCache } from '@/lib/programs-public-cache'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { earlyPublicationErrors } from '@/lib/learning-publication-policy'

const bodySchema=z.object({programId:z.string().trim().min(1).max(100),revision:z.number().int().positive()}).strict()
class PublicationError extends Error {
  constructor(message:string,readonly status:number,readonly issues?:string[]){super(message)}
}
export async function POST(req:NextRequest){
  try{
    const actor=await requireUser()
    if(actor.role!=='ADMIN')return NextResponse.json({error:'النشر من صلاحية الإدارة'},{status:403})
    const parsed=bodySchema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return NextResponse.json({error:'بيانات النشر غير صالحة'},{status:400})
    const input=parsed.data
    const result=await db.$transaction(async tx=>{
      // Serialize publication with other plan edits; no historical enrollment
      // or existing admission may be converted to a new financial workflow.
      const plan=await tx.programLearningPlan.findUnique({where:{programId:input.programId},include:{program:{include:{_count:{select:{admissions:true,enrollments:true}}}},supervisor:{select:{role:true,status:true}}}})
      if(!plan)throw new PublicationError('الخطة غير موجودة',404)
      if(plan.revision!==input.revision)throw new PublicationError('تغيرت الخطة؛ حدّث الصفحة',409)
      const program=plan.program
      if(getServiceFlow(program.slug)?.isStudyProgram===false||isGenericAllSpecializationsProgram(program))throw new PublicationError('النشر التدريجي خاص بالبرامج الدراسية المحددة',400)
      const errors=earlyPublicationErrors(actor,plan,program,plan.supervisor.role==='SUPERVISOR'&&plan.supervisor.status==='ACTIVE',program._count.enrollments,program._count.admissions)
      if(errors.length)throw new PublicationError('لم تكتمل شروط نشر البرنامج للتسجيل فقط',409,errors)
      if(plan.deferredEnrollmentEnabled&&program.active&&program.registrationStatus==='OPEN')return {alreadyPublished:true,revision:plan.revision}
      const claimed=await tx.programLearningPlan.updateMany({where:{programId:program.id,revision:input.revision,status:'APPROVED'},data:{deferredEnrollmentEnabled:true,progressiveMaterialsEnabled:true,revision:{increment:1}}})
      if(claimed.count!==1)throw new PublicationError('تغيرت الخطة؛ حدّث الصفحة',409)
      await tx.program.update({where:{id:program.id},data:{active:true,registrationStatus:'OPEN'}})
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,action:'LEARNING_REGISTRATION_PUBLISHED',entity:'Program',entityId:program.id,details:JSON.stringify({previousActive:program.active,previousRegistrationStatus:program.registrationStatus,previousAcademicApproved:program.academicApproved,planRevision:input.revision+1})}})
      await notifyLearningStaff(tx,plan.supervisorId,'فتح التسجيل قبل اكتمال المحتوى','برنامج «'+program.titleAr+'» — فُتح للتقديم والتسجيل المؤجل، دون اعتماد المنهج أو إطلاق الدراسة.')
      return {alreadyPublished:false,revision:input.revision+1}
    },{isolationLevel:'Serializable'})
    clearPublicProgramsCache()
    return NextResponse.json(result)
  }catch(e){
    if(e instanceof PublicationError)return NextResponse.json({error:e.message,issues:e.issues},{status:e.status})
    if(e instanceof Error&&e.message==='UNAUTHORIZED')return NextResponse.json({error:'غير مصرح'},{status:401})
    if(e&&typeof e==='object'&&'code' in e&&['P2002','P2034'].includes(String(e.code)))return NextResponse.json({error:'تعارض مع تعديل آخر؛ حدّث الصفحة'},{status:409})
    console.error('learning early publication',e)
    return NextResponse.json({error:'تعذر فتح التسجيل'},{status:500})
  }
}
