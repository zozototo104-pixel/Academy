import {NextRequest,NextResponse} from 'next/server'
import {z} from 'zod'
import {db} from '@/lib/db'
import {requireUser} from '@/lib/auth'
import {readTeachingReadiness,publicTeachingReadiness} from '@/lib/learning-teaching-readiness'
import {notifyLearningStaff} from '@/lib/learning-notices'
const schema=z.discriminatedUnion('action',[
  z.object({action:z.literal('recommend'),cohortId:z.string().min(1).max(100),cohortRevision:z.number().int().positive(),revision:z.number().int().nonnegative(),sessionId:z.string().min(1).max(100),note:z.string().trim().min(10).max(1000)}).strict(),
  z.object({action:z.literal('approve'),cohortId:z.string().min(1).max(100),cohortRevision:z.number().int().positive(),revision:z.number().int().positive()}).strict(),
  z.object({action:z.literal('revoke'),cohortId:z.string().min(1).max(100),cohortRevision:z.number().int().positive(),revision:z.number().int().positive()}).strict(),
])
class ReadinessError extends Error{constructor(message:string,readonly status:number,readonly issues?:string[]){super(message)}}
function fail(message:string,status:number,issues?:string[]){return NextResponse.json({error:message,...(issues?{issues}:{})},{status})}
function handle(e:unknown){if(e instanceof ReadinessError)return fail(e.message,e.status,e.issues);if(e instanceof Error&&e.message==='UNAUTHORIZED')return fail('غير مصرح',401);if(e&&typeof e==='object'&&'code' in e&&['P2002','P2034'].includes(String(e.code)))return fail('تعارض في التعديل؛ حدّث الصفحة',409);console.error('cohort teaching readiness',e);return fail('تعذر حفظ جاهزية التدريس',500)}
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return fail('غير مصرح',403)
    const cohortId=req.nextUrl.searchParams.get('cohortId')?.trim()
    if(!cohortId||cohortId.length>100)return fail('معرف الدفعة مطلوب',400)
    const result=await db.$transaction(async tx=>{
      const scoped=await tx.learningCohort.findFirst({where:{id:cohortId,...(actor.role==='SUPERVISOR'?{plan:{supervisorId:actor.id}}:{})},select:{id:true}})
      if(!scoped)throw new ReadinessError('الدفعة غير موجودة',404)
      const r=await readTeachingReadiness(tx,cohortId)
      if(!r)throw new ReadinessError('الدفعة غير موجودة',404)
      return publicTeachingReadiness(r)
    },{isolationLevel:'RepeatableRead'})
    return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}})
  }catch(e){return handle(e)}
}
export async function PATCH(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return fail('غير مصرح',403)
    const parsed=schema.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return fail('بيانات الجاهزية غير صالحة',400)
    const input=parsed.data
    const result=await db.$transaction(async tx=>{
      const scoped=await tx.learningCohort.findFirst({where:{id:input.cohortId,...(actor.role==='SUPERVISOR'?{plan:{supervisorId:actor.id}}:{})},select:{id:true}})
      if(!scoped)throw new ReadinessError('الدفعة غير موجودة',404)
      const r=await readTeachingReadiness(tx,input.cohortId)
      if(!r)throw new ReadinessError('الدفعة غير موجودة',404)
      if(r.cohort.activatedAt||r.cohort.revision!==input.cohortRevision||(r.saved?.revision??0)!==input.revision)throw new ReadinessError('تغيرت الدفعة أو الجاهزية؛ حدّث الصفحة',409)
      if(input.action==='recommend'){
        if(actor.role!=='SUPERVISOR'||actor.id!==r.cohort.plan.supervisorId)throw new ReadinessError('التوصية من المشرف المعين',403)
        if(r.issues.length||!r.fingerprint||!r.session||r.session.id!==input.sessionId)throw new ReadinessError('أعد التحقق من اللقاء الأول والخطة',409,r.issues)
        const data={cohortRevision:r.cohort.revision,planRevision:r.cohort.plan.revision,sessionId:r.session.id,fingerprint:r.fingerprint,note:input.note,recommendedById:actor.id,recommendedAt:new Date(),approvedAt:null,approvedById:null}
        if(r.saved){
          const changed=await tx.learningCohortTeachingReadiness.updateMany({where:{cohortId:input.cohortId,revision:input.revision},data:{...data,revision:{increment:1}}})
          if(changed.count!==1)throw new ReadinessError('تغيرت الجاهزية',409)
        }else await tx.learningCohortTeachingReadiness.create({data:{cohortId:input.cohortId,...data}})
      }else{
        if(actor.role!=='ADMIN')throw new ReadinessError('الاعتماد أو الإلغاء من صلاحية الإدارة',403)
        if(!r.saved)throw new ReadinessError('لا توجد توصية',409)
        if(input.action==='approve'&&!r.current)throw new ReadinessError('تغيرت شروط اللقاء؛ يلزم توصية جديدة من المشرف',409,r.issues)
        if(input.action==='approve'&&r.approved)return publicTeachingReadiness(r)
        const changed=await tx.learningCohortTeachingReadiness.updateMany({where:{cohortId:input.cohortId,revision:input.revision},data:{approvedById:input.action==='approve'?actor.id:null,approvedAt:input.action==='approve'?new Date():null,revision:{increment:1}}})
        if(changed.count!==1)throw new ReadinessError('تغيرت الجاهزية',409)
      }
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'LearningCohort',entityId:input.cohortId,action:'LEARNING_TEACHING_'+input.action.toUpperCase(),details:JSON.stringify({cohortRevision:r.cohort.revision,planRevision:r.cohort.plan.revision,sessionId:r.session?.id??r.saved?.sessionId,revision:input.revision+1})}})
      await notifyLearningStaff(tx,r.cohort.plan.supervisorId,input.action==='recommend'?'توصية جاهزية التدريس':input.action==='approve'?'اعتماد جاهزية التدريس':'إلغاء اعتماد جاهزية التدريس','دفعة «'+r.cohort.title+'» — راجع جاهزية اللقاء الأول. هذا الإجراء مستقل عن اعتماد المنهج والتسجيل الفعلي.')
      return publicTeachingReadiness((await readTeachingReadiness(tx,input.cohortId))!)
    },{isolationLevel:'Serializable'})
    return NextResponse.json(result)
  }catch(e){return handle(e)}
}
