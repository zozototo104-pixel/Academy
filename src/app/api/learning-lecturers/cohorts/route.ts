import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { notifyLearningStaff } from '@/lib/learning-notices'
import { isLecturesEnabledForProgram } from '@/lib/lectures/config'
import { applyCohortLecturerAssignment, ScopeError } from '@/lib/learning-cohort-lecturer-assignment'
import { getProgramStudentIds } from '@/lib/lectures/manage'

const id=z.string().trim().min(1).max(100)
const viewSchema=z.enum(['upcoming','history'])
const read=z.object({
  programId:id.optional(),cohortId:id.optional(),sessionId:id.optional(),
  view:viewSchema.optional(),after:z.string().min(1).max(1200).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).refine(v=>!(v.programId&&v.cohortId)&&(!v.sessionId||!!v.cohortId)&&(!(v.view||v.after)||!!v.cohortId&&!v.sessionId))
const scheduleCursor=z.object({
  cohortId:id,view:z.enum(['all','upcoming','history']),asOf:z.string().datetime(),startsAt:z.string().datetime(),id,
}).strict()
const change=z.object({programId:id,cohortId:id,lecturerId:id,active:z.boolean(),revision:z.number().int().min(0),reason:z.string().trim().min(1).max(500)}).strict()
const proposalVersion={programId:id,cohortId:id,cohortRevision:z.number().int().positive(),planRevision:z.number().int().positive(),reason:z.string().trim().min(1).max(500)}
const proposalChange=z.discriminatedUnion('action',[
  z.object({...proposalVersion,action:z.literal('propose'),lecturerId:id}).strict(),
  z.object({...proposalVersion,action:z.literal('decide'),proposalId:id,decision:z.enum(['APPROVED','REJECTED','RETURNED'])}).strict(),
])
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
    const {programId,cohortId,sessionId,after}=parsed.data
    const view=parsed.data.view??'all'
    let cursor: z.infer<typeof scheduleCursor>|undefined
    if(after){
      try{cursor=scheduleCursor.parse(JSON.parse(Buffer.from(after,'base64url').toString('utf8')))}
      catch{return json({error:'مؤشر اللقاءات غير صالح'},400)}
      if(cursor.cohortId!==cohortId||cursor.view!==view)return json({error:'مؤشر اللقاءات غير صالح'},400)
    }
    const result=await db.$transaction(async tx=>{
      if(programId){
        const plan=await tx.programLearningPlan.findFirst({where:{programId,...(actor.role==='SUPERVISOR'?{supervisorId:actor.id,supervisor:{role:'SUPERVISOR',status:'ACTIVE'}}:{})},select:{supervisorId:true,revision:true,status:true,program:{select:{active:true}}}})
        if(!plan)throw new ScopeError('الخطة غير موجودة',404)
        const cohorts=await tx.learningCohort.findMany({where:{programId},orderBy:[{createdAt:'desc'},{id:'asc'}],select:{
          id:true,title:true,status:true,revision:true,planRevision:true,
          amendments:{orderBy:[{createdAt:'desc'},{id:'desc'}],take:20,select:{id:true,lecturerId:true,lecturerName:true,baseCohortRevision:true,basePlanRevision:true,proposedByName:true,reason:true,status:true,decidedByName:true,decisionReason:true}},
          lecturerAssignments:{where:actor.role==='ADMIN'?{}:{active:true},select:{lecturerId:true,revision:true,active:true,lecturer:{select:{name:true,status:true,role:true}}},orderBy:{createdAt:'asc'}},
        }})
        const candidates=await tx.user.findMany({where:{role:'SUPERVISOR',status:'ACTIVE',...(actor.role==='ADMIN'?{}:{id:{not:plan.supervisorId}})},select:{id:true,name:true},orderBy:[{name:'asc'},{id:'asc'}]})
        return {cohorts:cohorts.map(({amendments,...row})=>({...row,lecturerProposals:amendments.filter(a=>a.lecturerId),pendingAmendment:amendments.some(a=>a.status==='PENDING')})),candidates,academicSupervisorId:plan.supervisorId,planRevision:plan.revision,approvedPlan:plan.status==='APPROVED'&&plan.program.active}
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
        const asOf=cursor?new Date(cursor.asOf):new Date()
        const upcoming:Prisma.LectureSessionWhereInput={OR:[
          {startsAt:{gte:asOf}},
          {status:{in:['SCHEDULED','LIVE']},endsAt:{gt:asOf}},
        ]}
        const filters:Prisma.LectureSessionWhereInput[]=[]
        if(view!=='all')filters.push(view==='upcoming'?upcoming:{NOT:upcoming})
        if(cursor){
          const startsAt=new Date(cursor.startsAt)
          filters.push({OR:[
            {startsAt:view==='upcoming'?{gt:startsAt}:{lt:startsAt}},
            {startsAt,id:{gt:cursor.id}},
          ]})
        }
        // Preserve the original default for existing callers; the workspace shows
        // the nearest upcoming sessions and recent history in separate lists.
        const limit=view==='all'?100:25
        const rows=await tx.lectureSession.findMany({where:{series,AND:filters},select:{id:true,title:true,startsAt:true,endsAt:true,status:true},
          orderBy:[{startsAt:view==='upcoming'?'asc':'desc'},{id:'asc'}],take:limit+1})
        const sessions=rows.slice(0,limit)
        const last=sessions.at(-1)
        const next=rows.length>limit&&last?Buffer.from(JSON.stringify({cohortId,view,asOf:asOf.toISOString(),startsAt:last.startsAt.toISOString(),id:last.id})).toString('base64url'):null
        return {sessions,next}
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
      return applyCohortLecturerAssignment(tx,actor,input)
    },{isolationLevel:'Serializable'})
    return json({assignment:result})
  } catch(e){return handle(e)}
}

// The approved assignment and the terminal proposal state commit (or roll back) together.
export async function POST(req:NextRequest) {
  try {
    const actor=await requireUser()
    const parsed=proposalChange.safeParse(await req.json().catch(()=>null))
    if(!parsed.success)return json({error:'بيانات الاقتراح أو سبب القرار غير صالح'},400)
    const input=parsed.data
    if(actor.role!==(input.action==='propose'?'SUPERVISOR':'ADMIN'))return json({error:'الإجراء غير مسموح'},403)
    const result=await db.$transaction(async tx=>{
      const cohort=await tx.learningCohort.findFirst({where:{id:input.cohortId,programId:input.programId,...(input.action==='propose'?{plan:{supervisorId:actor.id,supervisor:{role:'SUPERVISOR',status:'ACTIVE'}}}:{})},
        include:{plan:{include:{program:{select:{active:true,titleAr:true}},supervisor:{select:{role:true,status:true}}}}}})
      if(!cohort)throw new ScopeError('الدفعة غير موجودة',404)
      const plan=cohort.plan
      const pending=input.action==='decide'?await tx.learningCohortAmendment.findFirst({where:{id:input.proposalId,cohortId:cohort.id,lecturerId:{not:null}}}):null
      if(input.action==='decide'&&!pending)throw new ScopeError('اقتراح المحاضر غير موجود',404)
      if(pending&&pending.status!=='PENDING')throw new ScopeError('سبق البتّ في الاقتراح',409)
      const apply=input.action==='decide'&&input.decision==='APPROVED'
      let proposalId:string
      const lecturerId=input.action==='propose'?input.lecturerId:pending!.lecturerId!
      if(input.action==='propose'||apply){
        if(cohort.status==='CANCELLED'||plan.status!=='APPROVED'||!plan.program.active||plan.supervisor.role!=='SUPERVISOR'||plan.supervisor.status!=='ACTIVE'||cohort.planRevision!==plan.revision||input.cohortRevision!==cohort.revision||input.planRevision!==plan.revision||
          (pending&&(pending.baseCohortRevision!==cohort.revision||pending.basePlanRevision!==plan.revision||pending.proposedById!==plan.supervisorId)))throw new ScopeError('تغيرت الدفعة أو الخطة أو تكليف المشرف؛ حدّث الصفحة',409)
      }
      if(input.action==='propose'){
        if(lecturerId===plan.supervisorId)throw new ScopeError('مشرف الخطة ليس محاضرًا إضافيًا',400)
        const lecturer=await tx.user.findFirst({where:{id:lecturerId,role:'SUPERVISOR',status:'ACTIVE'},select:{name:true}})
        if(!lecturer)throw new ScopeError('اختر حساب محاضر نشطًا',400)
        const prior=await tx.learningCohortLecturerAssignment.findUnique({where:{cohortId_lecturerId:{cohortId:cohort.id,lecturerId}},select:{active:true,revision:true}})
        if(prior?.active)throw new ScopeError('المحاضر مكلّف بالفعل',409)
        if(await tx.learningCohortAmendment.findUnique({where:{pendingSlot:cohort.id},select:{id:true}}))throw new ScopeError('يوجد اقتراح لهذه الدفعة بانتظار قرار الإدارة',409)
        const created=await tx.learningCohortAmendment.create({data:{cohortId:cohort.id,pendingSlot:cohort.id,baseCohortRevision:cohort.revision,basePlanRevision:plan.revision,
          previousTitle:cohort.title,previousMinimum:cohort.minimumStudents,previousMaximum:cohort.maximumStudents,title:cohort.title,minimumStudents:cohort.minimumStudents,maximumStudents:cohort.maximumStudents,
          lecturerId,lecturerName:lecturer.name,baseAssignmentRevision:prior?.revision??0,proposedById:actor.id,proposedByName:actor.name,reason:input.reason}})
        proposalId=created.id
      }else{
        proposalId=input.proposalId
        const claimed=await tx.learningCohortAmendment.updateMany({where:{id:proposalId,cohortId:cohort.id,status:'PENDING',lecturerId},data:{status:input.decision,pendingSlot:null,decidedAt:new Date(),decidedById:actor.id,decidedByName:actor.name,decisionReason:input.reason}})
        if(!claimed.count)throw new ScopeError('سبق البتّ في الاقتراح',409)
        if(apply)await applyCohortLecturerAssignment(tx,actor,{cohortId:cohort.id,programId:cohort.programId,lecturerId,active:true,revision:pending!.baseAssignmentRevision!,reason:input.reason})
      }
      const status=input.action==='decide'?input.decision:'PROPOSED'
      await tx.auditLog.create({data:{actorId:actor.id,actorName:actor.name,entity:'LearningCohort',entityId:cohort.id,action:'LEARNING_COHORT_LECTURER_PROPOSAL_'+status,
        details:JSON.stringify({programId:cohort.programId,proposalId,lecturerId,basePlanRevision:pending?.basePlanRevision??plan.revision,baseCohortRevision:pending?.baseCohortRevision??cohort.revision,previous:input.action==='propose'?null:'PENDING',next:input.action==='propose'?'PENDING':status,reason:input.reason})}})
      // Assignment application already emits the outcome to staff and the lecturer.
      if(!apply)await notifyLearningStaff(tx,plan.supervisorId,{PROPOSED:'اقتراح محاضر جديد للدفعة',RETURNED:'إعادة اقتراح المحاضر للتعديل',REJECTED:'رفض اقتراح محاضر الدفعة',APPROVED:'اعتماد تكليف محاضر الدفعة'}[status],'برنامج «'+plan.program.titleAr+'» / دفعة «'+cohort.title+'».')
      return {proposalId}
    },{isolationLevel:'Serializable'})
    return json(result, input.action==='propose'?201:200)
  }catch(e){return handle(e)}
}
