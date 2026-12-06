import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireUser } from '@/lib/auth'
import { db } from '@/lib/db'
import { changeCohortSupervision, cohortSupervisorReadScope, SupervisionError } from '@/lib/learning-cohort-supervision'

const id=z.string().trim().min(1).max(100)
const read=z.union([z.object({}).strict(),z.object({programId:id}).strict(),
  z.object({cohortId:id,roster:z.enum(['members','waiting']),after:id.optional()}).strict()])
const change=z.object({programId:id,cohortId:id,supervisorId:id.nullable(),revision:z.number().int().nonnegative(),reason:z.string().trim().min(1).max(500)}).strict()
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})
function handle(e:unknown){
  if(e instanceof SupervisionError)return json({error:e.message},e.status)
  if(e instanceof Error&&e.message==='UNAUTHORIZED')return json({error:'غير مصرح'},401)
  if(e&&typeof e==='object'&&'code' in e&&['P2002','P2034'].includes(String(e.code)))return json({error:'تغيّر التكليف؛ حدّث القائمة'},409)
  console.error('learning cohort supervision failed',e instanceof Error?e.name:'unknown')
  return json({error:'تعذرت قراءة الدفعة أو حفظ التكليف'},500)
}
export async function GET(req:NextRequest){
  try {
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return json({error:'غير مصرح'},403)
    const parsed=read.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if(!parsed.success)return json({error:'حدد نطاق متابعة صالحًا'},400)
    const q=parsed.data
    const data=await db.$transaction(async tx=>{
      if('programId' in q){
        if(actor.role!=='ADMIN')throw new SupervisionError('إدارة التكليفات من صلاحية الإدارة',403)
        return {cohorts:await tx.learningCohort.findMany({where:{programId:q.programId},orderBy:[{title:'asc'},{id:'asc'}],
          select:{id:true,title:true,status:true,academicSupervision:{select:{supervisorId:true,revision:true,supervisor:{select:{name:true}}}}}})}
      }
      if(actor.role!=='SUPERVISOR')throw new SupervisionError('هذه المساحة للمشرف المكلّف بالدفعة',403)
      const scope=cohortSupervisorReadScope(actor.id)
      if(!('cohortId' in q))return {cohorts:await tx.learningCohort.findMany({where:scope,select:{id:true,title:true,plan:{select:{program:{select:{titleAr:true}}}}},orderBy:[{title:'asc'},{id:'asc'}]})}
      const cohort=await tx.learningCohort.findFirst({where:{id:q.cohortId,...scope},select:{programId:true}})
      if(!cohort)throw new SupervisionError('الدفعة غير متاحة',404)
      const take=40
      if(q.roster==='members'){
        const rows=await tx.learningCohortMember.findMany({where:{cohortId:q.cohortId,releasedAt:null,enrollment:{programId:cohort.programId},...(q.after?{enrollmentId:{gt:q.after}}:{})},
          select:{enrollmentId:true,enrollment:{select:{user:{select:{name:true}}}}},orderBy:{enrollmentId:'asc'},take:take+1})
        return {rows:rows.slice(0,take).map(x=>({id:x.enrollmentId,name:x.enrollment.user.name})),next:rows.length>take?rows[take-1].enrollmentId:null}
      }
      const rows=await tx.learningWaitingRegistration.findMany({where:{cohortId:q.cohortId,programId:cohort.programId,activatedAt:null,admission:{programId:cohort.programId},
        ...(q.after?{admissionId:{gt:q.after}}:{})},select:{admissionId:true,userId:true,admission:{select:{userId:true}},user:{select:{name:true}}},orderBy:{admissionId:'asc'},take:take+1})
      return {rows:rows.slice(0,take).filter(x=>x.userId===x.admission.userId).map(x=>({id:x.admissionId,name:x.user.name})),next:rows.length>take?rows[take-1].admissionId:null}
    },{isolationLevel:'RepeatableRead'})
    return json(data)
  }catch(e){return handle(e)}
}
export async function PATCH(req:NextRequest){
  try {
    const actor=await requireUser()
    if(actor.role!=='ADMIN')return json({error:'التكليف من صلاحية الإدارة'},403)
    const p=change.safeParse(await req.json().catch(()=>null))
    if(!p.success)return json({error:'حدد الدفعة والمشرف وإصدار التكليف وسبب التعديل'},400)
    return json(await db.$transaction(tx=>changeCohortSupervision(tx,actor,p.data),{isolationLevel:'Serializable'}))
  }catch(e){return handle(e)}
}
