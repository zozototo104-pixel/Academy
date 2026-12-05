import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { isAactTestEmail } from '@/lib/prod-safety'
import { getProgramStudentIds } from '@/lib/lectures/manage'

const id=z.string().trim().min(1).max(100)
const read=z.object({programId:id.optional(),cohortId:id.optional(),sessionId:id.optional()}).refine(v=>!(v.programId&&v.cohortId)&&(!v.sessionId||!!v.cohortId))
const change=z.object({programId:id,cohortId:id,lecturerId:id,active:z.boolean(),revision:z.number().int().min(0),reason:z.string().trim().min(1).max(500)}).strict()
class ScopeError extends Error{constructor(message:string,readonly status:number){super(message)}}
function json(body:unknown,status=200){return NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})}
function handle(e:unknown){
  if(e instanceof ScopeError)return json({error:e.message},e.status)
  if(e instanceof Error&&e.message==='UNAUTHORIZED')return json({error:'غير مصرح'},401)
  if(e&&typeof e==='object'&&'code' in e&&['P2002','P2034'].includes(String(e.code)))return json({error:'تعارض مع تعديل آخر؛ حدّث الصفحة'},409)
  console.error('cohort lecturer assignments',e)
  return json({error:'تعذر تحميل أو تعديل التكليف'},500)
}

export async function GET(req:NextRequest) {
  try {
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return json({error:'غير مصرح'},403)
    const parsed=read.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if(!parsed.success)return json({error:'حدد نطاقًا صالحًا'},400)
    const {programId,cohortId,sessionId}=parsed.data
    const result=await db.$transaction(async tx=>{
      if(programId){
        const plan=await tx.programLearningPlan.findFirst({where:{programId,...(actor.role==='SUPERVISOR'?{supervisorId:actor.id,supervisor:{role:'SUPERVISOR',status:'ACTIVE'}}:{})},select:{supervisorId:true}})
        if(!plan)throw new ScopeError('الخطة غير موجودة',404)
        const cohorts=await tx.learningCohort.findMany({where:{programId},orderBy:[{createdAt:'desc'},{id:'asc'}],select:{
          id:true,title:true,status:true,
          lecturerAssignments:{where:actor.role==='ADMIN'?{}:{active:true},select:{lecturerId:true,revision:true,active:true,lecturer:{select:{name:true,status:true,role:true}}},orderBy:{createdAt:'asc'}},
        }})
        const candidates=actor.role==='ADMIN'?await tx.user.findMany({where:{role:'SUPERVISOR',status:'ACTIVE',id:{not:plan.supervisorId}},select:{id:true,name:true},orderBy:{name:'asc'}}):[]
        return {cohorts,candidates}
      }
      if(actor.role!=='SUPERVISOR')throw new ScopeError('هذه المساحة للمحاضرين المكلفين',403)
      const scope={lecturerId:actor.id,active:true,lecturer:{role:'SUPERVISOR',status:'ACTIVE'},cohort:{status:{not:'CANCELLED' as const}}}
      if(!cohortId){
        const rows=await tx.learningCohortLecturerAssignment.findMany({where:scope,select:{cohort:{select:{id:true,title:true,plan:{select:{program:{select:{titleAr:true}}}}}}},orderBy:{createdAt:'desc'}})
        return {own:rows.map(r=>({id:r.cohort.id,title:r.cohort.title,program:r.cohort.plan.program.titleAr}))}
      }
      const assignment=await tx.learningCohortLecturerAssignment.findFirst({where:{...scope,cohortId},select:{cohort:{select:{programId:true}}}})
      if(!assignment||!isLecturesEnabledForProgram(assignment.cohort.programId))throw new ScopeError('اللقاء أو التكليف غير متاح',404)
      const series={cohortId,programId:assignment.cohort.programId}
      if(!sessionId){
        const sessions=await tx.lectureSession.findMany({where:{series},select:{id:true,title:true,startsAt:true,endsAt:true,status:true},orderBy:[{startsAt:'desc'},{id:'asc'}],take:100})
        return {sessions}
      }
      const session=await tx.lectureSession.findFirst({where:{id:sessionId,series},select:{id:true,title:true}})
      if(!session)throw new ScopeError('اللقاء أو التكليف غير متاح',404)
      const ids=await getProgramStudentIds(series.programId,cohortId,tx)
      const students=await tx.user.findMany({where:{id:{in:ids}},select:{id:true,name:true},orderBy:[{name:'asc'},{id:'asc'}]})
      const attendances=await tx.lectureAttendance.findMany({where:{sessionId,userId:{in:ids}},select:{userId:true,status:true}})
      const recorded=new Map(attendances.map(a=>[a.userId,a.status]))
      return {session,students:students.map(s=>({name:s.name,status:recorded.get(s.id)??'UNRECORDED'}))}
    },{isolationLevel:'RepeatableRead'})
    return json(result)
  } catch(e){return handle(e)}
}

export async function PATCH(req:NextRequest) {
  try {
    const actor=await requireUser()
    if(actor.role!=='ADMIN')return json({error:'تعيين محاضر الدفعة من صلاحية الإدارة'},403)
    const parsed=change.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return json({error:'بيانات التعيين أو سبب التعديل غير صالح'},400)
    const input=parsed.data
    const result=await db.$transaction(async tx=>{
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
    },{isolationLevel:'Serializable'})
    return json({assignment:result})
  } catch(e){return handle(e)}
}
