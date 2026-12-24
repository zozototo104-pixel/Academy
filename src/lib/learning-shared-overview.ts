import { Prisma } from '@prisma/client'
import { eligibleCohortEnrollmentIds } from './learning-cohort-finance-rules'
import { launchErrors, usesProgressiveTeachingReadiness } from './learning-launch-policy'
import { readTeachingReadiness } from './learning-teaching-readiness'
import { cohortRefundBlockedUsers, eligibleWaitingAdmissions, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims, waitingFinanceReady } from './learning-waiting-registration'
import { inferTotalTuition, TUITION_PAYMENT_SELECT } from './tuition-installments'
import { materialOverdue, materialBookMatches } from './learning-material-policy'
import { countOverviewLectures, lecturesWithApplicableAttendance } from './learning-overview-lecture-counts'
import { decisionActions, overviewActions, overviewPlanScope, overviewQuery, safeAuditProjection, type OverviewAction } from './learning-overview-policy'

type Tx=Prisma.TransactionClient
type Query=ReturnType<typeof overviewQuery>

// Aggregate only. Match the reservation/launch financial rules, limiting each read
// to 250 candidates, not one whole admission/payment graph per application.
async function reservations(tx:Tx,q:Query,price:number,teachingMode:string){
  let after:string|undefined,waiting=0,financeEligible=0,launchEligible=0
  for(;;){
    const page=await tx.learningWaitingRegistration.findMany({
      where:{programId:q.programId,activatedAt:null,releasedAt:null,...(q.cohortId?{cohortId:q.cohortId}:{}),...(after?{admissionId:{gt:after}}:{})},
      orderBy:{admissionId:'asc'},take:250,
      select:{admissionId:true,userId:true,programId:true,admission:{select:{programId:true,userId:true,payments:{select:TUITION_PAYMENT_SELECT}}}},
    })
    if(!page.length)break
    const [appeals,blocked,refundedIds,eligible]=await Promise.all([
      tx.tuitionInstallmentAppeal.findMany({where:{admissionId:{in:page.map(x=>x.admissionId)},status:{in:['PENDING','APPROVED']}},orderBy:[{createdAt:'desc'},{id:'desc'}],distinct:['admissionId'],select:{admissionId:true,status:true,approvedInitialAmount:true}}),
      cohortRefundBlockedUsers(tx,q.programId,page.map(row=>row.userId)),
      paidRefundClaimPaymentIds(tx,page.flatMap(row=>row.admission.payments)),
      eligibleWaitingAdmissions(tx,q.programId,page),
    ])
    const byAdmission=new Map(appeals.map(a=>[a.admissionId,a]))
    waiting+=page.length
    // Payment coverage and readiness to start are deliberately separate.
    // Use the launch reader for the latter, including mode and admission gates.
    launchEligible+=[...eligible.values()].filter(app=>teachingMode!=='SELF_STUDY'||app.studyModeChoice!=='HUMAN_LECTURER').length
    for(const row of page){
      const a=row.admission
      if(a.programId!==q.programId||a.userId!==row.userId||blocked.has(row.userId))continue
      if(waitingFinanceReady(projectWithoutPaidRefundClaims(a.payments,refundedIds),
        inferTotalTuition(a.payments,price),byAdmission.get(row.admissionId)??null))financeEligible++
    }
    if(page.length<250)break
    after=page[page.length-1].admissionId
  }
  return {waiting,financeEligible,launchEligible}
}

// An organizational cohort can consist of already-enrolled learners, with
// no waiting reservations. Reuse the same eligibility check as its schedule.
async function enrolledMembers(tx:Tx,q:Query,now:Date){
  let after:string|undefined,count=0,eligible=0
  for(;;){
    const page=await tx.learningCohortMember.findMany({
      where:{releasedAt:null,cohort:{programId:q.programId,status:{not:'CANCELLED'},...(q.cohortId?{id:q.cohortId}:{})},...(after?{id:{gt:after}}:{})},
      orderBy:{id:'asc'},take:250,
      select:{id:true,enrollment:{select:{id:true,userId:true,programId:true,status:true,certificateNo:true,createdAt:true,academicStartedAt:true,extensionDays:true,renewedUntil:true,
        user:{select:{role:true,status:true}},program:{select:{maxStudyDays:true,category:true}}}}},
    })
    count+=page.length
    eligible+=(await eligibleCohortEnrollmentIds(tx,q.programId,page.map(row=>row.enrollment),now)).size
    if(page.length<250)break
    after=page[page.length-1].id
  }
  return {count,eligible}
}

type AuditRow={id:string;actorName:string;action:OverviewAction;entity:string;createdAt:Date;details:string|null}
function materialAvailabilityTouchedCohort(raw:string|null,cohort:string){
  try{
    const event=JSON.parse(raw??'{}')
    if(!event||typeof event!=='object'||Array.isArray(event))return false
    const recordedDate=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    if(event.action==='release')return event.releaseCohortId===cohort&&recordedDate(event.releasedAt)
    if(event.action==='withdraw')return event.previousReleaseCohortId===cohort&&recordedDate(event.previousReleasedAt)&&event.releasedAt===null
    return false
  }catch{
    // Audit details predate a typed schema. Never infer a scope from malformed history.
    return false
  }
}

async function auditPage(tx:Tx,q:Query){
  const program=q.programId,cohort=q.cohortId
  const scanMaterialHistory=!!cohort&&q.kind!=='decisions'&&(!q.action||q.action==='LEARNING_MATERIAL_UPDATED')
  const limit=scanMaterialHistory?100:31
  const rows:AuditRow[]=[]
  let before=q.before
  while(rows.length<31){
    const candidates=await tx.$queryRaw<AuditRow[]>(Prisma.sql`
      SELECT a.id, a."actorName", a.action, a.entity, a."createdAt", a.details FROM "AuditLog" a
      WHERE a.action IN (${Prisma.join(q.action?[q.action]:q.kind==='decisions'?decisionActions:Object.keys(overviewActions))}) AND (
        (a.entity = 'LearningCohort' AND EXISTS (SELECT 1 FROM "LearningCohort" c WHERE c.id=a."entityId" AND c."programId"=${program} ${cohort?Prisma.sql`AND c.id=${cohort}`:Prisma.empty}))
        OR (a.entity = 'LectureSession' AND EXISTS (SELECT 1 FROM "LectureSession" l JOIN "LectureSeries" s ON s.id=l."seriesId" WHERE l.id=a."entityId" AND s."programId"=${program} ${cohort?Prisma.sql`AND s."cohortId"=${cohort}`:Prisma.empty}))
        ${cohort?Prisma.empty:Prisma.sql`OR (a.entity IN ('Program','ProgramLearningPlan') AND a."entityId"=${program})`}
        ${!cohort||scanMaterialHistory?Prisma.sql`OR (a.entity='LearningMaterialMilestone' AND EXISTS (SELECT 1 FROM "LearningMaterialMilestone" m WHERE m.id=a."entityId" AND m."programId"=${program})
          ${cohort?Prisma.sql`AND a.action='LEARNING_MATERIAL_UPDATED' AND strpos(a.details,to_json(${cohort}::text)::text)>0`:Prisma.empty})`:Prisma.empty}
      )
      ${q.from?Prisma.sql`AND a."createdAt">=(${q.from}::timestamptz AT TIME ZONE 'UTC')`:Prisma.empty}
      ${q.until?Prisma.sql`AND a."createdAt"<(${q.until}::timestamptz AT TIME ZONE 'UTC')`:Prisma.empty}
      ${before?Prisma.sql`AND (a."createdAt",a.id)<((${before.at}::timestamptz AT TIME ZONE 'UTC'),${before.id})`:Prisma.empty}
      ORDER BY a."createdAt" DESC,a.id DESC LIMIT ${limit}
    `)
    for(const row of candidates){
      // The text predicate is only a cheap prefilter. Use the recorded root-level
      // audience, not the current release state, to scope historical events.
      if(cohort&&row.entity==='LearningMaterialMilestone'&&!materialAvailabilityTouchedCohort(row.details,cohort))continue
      rows.push(row)
      if(rows.length===31)break
    }
    if(candidates.length<limit)break
    const last=candidates[candidates.length-1]
    before={at:last.createdAt,id:last.id}
  }
  const last=rows[29]
  return {events:rows.slice(0,30).map(({id,actorName,action,createdAt,details})=>({id,actorName,action,createdAt:createdAt.toISOString(),label:overviewActions[action],...safeAuditProjection(action,details)})),
    next:rows.length>30?{at:last.createdAt.toISOString(),id:last.id}:null}
}

export async function readSharedOverview(tx:Tx,actor:{id:string;role:string},q:Query,now=new Date()){
  const scope=overviewPlanScope(actor,q.programId)
  if(!scope)return null
  const plan=await tx.programLearningPlan.findFirst({where:scope,select:{status:true,revision:true,deferredEnrollmentEnabled:true,teachingMode:true,contentPolicy:true,supervisor:{select:{role:true,status:true}},program:{select:{price:true,active:true,academicApproved:true,academicReadinessStatus:true}}}})
  if(!plan)return null
  const cohorts=await tx.learningCohort.findMany({where:{programId:q.programId},select:{id:true,title:true,status:true,planRevision:true,activatedAt:true,minimumStudents:true,maximumStudents:true,startPolicy:true,plannedStartAt:true,scheduledStartAt:true},orderBy:[{title:'asc'},{id:'asc'}]})
  const selected=q.cohortId?cohorts.find(c=>c.id===q.cohortId):null
  if(q.cohortId&&!selected)return null
  const series={programId:q.programId,...(q.cohortId?{cohortId:q.cohortId}:{})}
  const [waiting,enrolled,activated,sessions,attendanceRows,materials,sources,examRows,assignmentRows,audit]=await Promise.all([
    reservations(tx,q,plan.program.price??0,plan.teachingMode),
    enrolledMembers(tx,q,now),
    tx.learningWaitingRegistration.count({where:{programId:q.programId,activatedAt:{not:null},...(q.cohortId?{cohortId:q.cohortId}:{})}}),
    countOverviewLectures(tx,series,now),
    tx.lectureAttendance.groupBy({by:['status'],where:{session:{series,...lecturesWithApplicableAttendance}},_count:{_all:true}}),
    tx.learningMaterialMilestone.findMany({where:{programId:q.programId},select:{bookId:true,status:true,dueAt:true,semester:true,releasedAt:true,releaseCohortId:true}}),
    tx.book.findMany({where:{programId:q.programId,learningMilestones:{some:{programId:q.programId}},OR:[{link:{not:''}},{storageKey:{not:''}},{fileUrl:{not:''}},{data:{not:''}}]},select:{id:true,programId:true,semester:true}}),
    tx.programExam.groupBy({by:['status'],where:{programId:q.programId},_count:{_all:true}}),
    tx.programAssignment.groupBy({by:['status'],where:{programId:q.programId},_count:{_all:true}}),
    auditPage(tx,q)
  ])
  const books=new Map(sources.map(b=>[b.id,b]))
  const material={required:materials.length,received:0,confirmed:0,released:0,overdue:0}
  for(const m of materials){
    const book=m.bookId&&books.get(m.bookId),provided=!!book&&materialBookMatches(book,q.programId,m.semester)
    if(provided&&m.status==='RECEIVED')material.received++
    if(provided&&m.status==='CONFIRMED'){
      material.confirmed++
      if(m.releasedAt&&(!q.cohortId||!m.releaseCohortId||m.releaseCohortId===q.cohortId))material.released++
    }
    if(materialOverdue(m.status,provided,m.dueAt,now))material.overdue++
  }
  const counts=(rows:{status:string;_count:{_all:number}}[]):Record<string,number>=>Object.fromEntries(rows.map(r=>[r.status,r._count._all]))
  const approved=plan.program.academicApproved&&plan.program.academicReadinessStatus==='APPROVED'
  let launchReady:boolean|null=null
  if(selected&&!selected.activatedAt&&selected.status!=='CANCELLED'&&plan.deferredEnrollmentEnabled){
    const readiness=usesProgressiveTeachingReadiness(plan)?await readTeachingReadiness(tx,selected.id,now):null
    launchReady=!launchErrors(selected,{...plan,academicApproved:approved,programActive:plan.program.active,supervisorActive:plan.supervisor.role==='SUPERVISOR'&&plan.supervisor.status==='ACTIVE',firstTeachingApproved:readiness?.approved===true},waiting.launchEligible,waiting.waiting,enrolled.count,now).length
  }
  const scheduleApprovalsPending=(selected?[selected]:cohorts).filter(c=>c.status==='RECOMMENDED'&&!c.activatedAt).length
  return {asOf:now.toISOString(),launchReady,scheduleApprovalsPending,cohorts:cohorts.map(({id,title})=>({id,title})),selected:selected?{...selected,activatedAt:selected.activatedAt?.toISOString()??null}:null,
    plan:{status:plan.status,revision:plan.revision,curriculumApproved:approved},
    waiting,enrolled,activated,sessions,attendance:counts(attendanceRows),material,
    exams:counts(examRows),assignments:counts(assignmentRows),audit}
}
