import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const parsed=new URL(url);if(parsed.hostname!=='127.0.0.1'||parsed.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='defer-'+crypto.randomUUID()
const admin={id:tag+'-admin',name:'Admin',role:'ADMIN'},supervisor={id:tag+'-supervisor',name:'Supervisor',role:'SUPERVISOR'}
const students=[1,2,3,4,5].map(n=>({id:tag+'-student-'+n,name:'Student '+n,role:'STUDENT'}))
const pid=tag+'-program',legacyPid=tag+'-legacy'
const uid=[admin.id,supervisor.id,...students.map(s=>s.id)]
const ids=students.map((s,i)=>tag+'-app-'+i)
let actor:{id:string;role:string;name:string}=admin
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor,getCurrentUser:async()=>actor}))
const {reserveDeferredAdmission}=await import('../../src/lib/learning-waiting-registration')
const plans=await import('../../src/app/api/learning-plans/route')
const cohorts=await import('../../src/app/api/learning-cohorts/route')
const finance=await import('../../src/app/api/learning-cohorts/finance/route')
const financeView=(cohortId:string,key:'admissionId'|'enrollmentId',id:string)=>finance.GET(request('learning-cohorts/finance?'+new URLSearchParams({cohortId,[key]:id})))
// The app-connection attestation is covered by the separate guarded route test.
mock.module('@/lib/cohort-curriculum-qa',()=>({
  curriculumPublicationQaIdentity:()=> 'isolated-postgres-fixture',
  isMatchingCurriculumQaDatabase:async()=>true,
}))
const launch=await import('../../src/app/api/learning-cohorts/launch/route')
const {publishPreparedCohortCurriculum}=await import('../../src/lib/cohort-curriculum-publication')
const materialsForReview=await import('../../src/app/api/learning-materials/route')
const {captureCohortDraftSourceEvidence}=await import('../../src/lib/cohort-draft-source-evidence')
const {visibleStudyBooks}=await import('../../src/lib/learning-material-policy')
const {getAcademicCohortScope}=await import('../../src/lib/cohort-curriculum-scope')
const studentCohorts=await import('../../src/app/api/my/learning-cohorts/route')
const readiness=await import('../../src/app/api/learning-cohorts/teaching-readiness/route')
const lectureOptions=await import('../../src/app/api/learning-cohorts/lecture-options/route')
const seriesRoute=await import('../../src/app/api/admin/lectures/series/route')
const previousSdkId=process.env.ZOOM_MEETING_SDK_CLIENT_ID,previousSdkSecret=process.env.ZOOM_MEETING_SDK_CLIENT_SECRET
const oldFlag=process.env.LECTURES_ENABLED,oldPilot=process.env.LECTURES_PILOT_PROGRAM_IDS
process.env.LECTURES_ENABLED='true';delete process.env.LECTURES_PILOT_PROGRAM_IDS
const request=(path:string,method='GET',body?:unknown)=>new NextRequest('http://localhost/api/'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})})
async function createApplicant(i:number, acknowledged:boolean) {
  const user=students[i],programId=i===3?legacyPid:pid
  await raw.admissionApplication.create({data:{id:ids[i],reference:ids[i],fullName:user.name,email:user.id+'@example.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:programId,programId,deferredStudyProgramId:acknowledged?programId:null,userId:user.id,status:'AWAITING_TUITION',approvedAt:new Date(Date.now()-86400000),thesisDeadline:new Date(Date.now()+30*86400000)}})
  await raw.payment.createMany({data:[{purpose:'APPLICATION_FEE',amount:30,status:'PAID'},{purpose:'TUITION',amount:350,status:i===2?'UNPAID':'PAID'}].map(p=>({...p,userId:user.id,admissionId:ids[i],description:p.purpose,invoiceNo:ids[i]+'-'+p.purpose}))})
}
beforeAll(async()=>{
  if(!url)return
  process.env.ZOOM_MEETING_SDK_CLIENT_ID='isolated-lecture-test'
  process.env.ZOOM_MEETING_SDK_CLIENT_SECRET='isolated-lecture-test-secret'
  await raw.user.createMany({data:[admin,supervisor,...students].map(u=>({...u,email:u.id+'@example.test',password:'disposable-test'}))})
  await raw.program.createMany({data:[pid,legacyPid].map(id=>({id,slug:id,titleAr:id,description:'Disposable test program',category:'DIPLOMA',price:350,semestersCount:2,academicApproved:true,academicReadinessStatus:'APPROVED'}))})
  await raw.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',contentPolicy:'PROGRESSIVE',progressiveMaterialsEnabled:true,startPolicy:'MINIMUM',minimumStudents:2,maximumStudents:2,outline:'Lectures',assessmentPlan:'Existing rules',status:'APPROVED',approvedAt:new Date()}})
  await createApplicant(3,false)
  await createApplicant(4,false)
})
afterAll(async()=>{
  if(url){
    const enrollments=await raw.enrollment.findMany({where:{userId:{in:uid}},select:{id:true}})
    const es=enrollments.map(e=>e.id)
    await raw.enrollmentSemesterState.deleteMany({where:{enrollmentId:{in:es}}})
    await raw.enrollmentRulesSnapshot.deleteMany({where:{enrollmentId:{in:es}}})
    await raw.learningWaitingRegistration.deleteMany({where:{userId:{in:uid}}})
    await raw.learningCohortMember.deleteMany({where:{cohort:{programId:pid}}})
    await raw.lectureSeries.deleteMany({where:{programId:pid}})
    await raw.enrollment.updateMany({where:{programId:pid,userId:{in:uid}},data:{cohortCurriculumVersionId:null}})
    await raw.unit.deleteMany({where:{programId:pid,cohortCurriculumVersionId:{not:null}}})
    await raw.cohortCurriculumVersion.deleteMany({where:{cohort:{programId:pid}}})
    await raw.learningMaterialMilestone.deleteMany({where:{programId:pid}})
    await raw.learningCohort.deleteMany({where:{programId:pid}})
    await raw.programLearningPlan.deleteMany({where:{programId:{in:[pid,legacyPid]}}})
    await raw.payment.deleteMany({where:{admissionId:{in:ids}}})
    await raw.enrollment.deleteMany({where:{userId:{in:uid}}})
    await raw.admissionApplication.deleteMany({where:{id:{in:ids}}})
    await raw.auditLog.deleteMany({where:{actorId:{in:uid}}})
    await raw.notification.deleteMany({where:{userId:{in:uid}}})
    await raw.program.deleteMany({where:{id:{in:[pid,legacyPid]}}})
    await raw.user.deleteMany({where:{id:{in:uid}}})
  }
  await raw.$disconnect()
  if(previousSdkId===undefined)delete process.env.ZOOM_MEETING_SDK_CLIENT_ID;else process.env.ZOOM_MEETING_SDK_CLIENT_ID=previousSdkId
  if(previousSdkSecret===undefined)delete process.env.ZOOM_MEETING_SDK_CLIENT_SECRET;else process.env.ZOOM_MEETING_SDK_CLIENT_SECRET=previousSdkSecret
  if(oldFlag===undefined)delete process.env.LECTURES_ENABLED;else process.env.LECTURES_ENABLED=oldFlag
  if(oldPilot===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=oldPilot
})

pgTest('deferred admissions remain unstarted until an eligible approved cohort is launched atomically',async()=>{
  const reserve=(i:number)=>reserveDeferredAdmission(raw,ids[i],students[i].id,i===3?legacyPid:pid)
  // A paid, unchosen admission in a pre-launch HUMAN/MINIMUM program
  // stays on financial hold without an invented choice or waiting membership.
  const assertUnchosenHold=async()=>{
    expect(await reserve(4)).toBe(true)
    expect(await raw.learningWaitingRegistration.count({where:{admissionId:ids[4]}})).toBe(0)
    expect(await raw.enrollment.count({where:{userId:students[4].id,programId:pid}})).toBe(0)
    expect(await raw.admissionApplication.findUniqueOrThrow({where:{id:ids[4]},select:{studyModeChoice:true,deferredStudyProgramId:true,status:true}})).toMatchObject({studyModeChoice:null,deferredStudyProgramId:null,status:'AWAITING_TUITION'})
    expect(await raw.auditLog.count({where:{entityId:ids[4],action:'LEARNING_STUDY_MODE_CLARIFICATION_REQUIRED'}})).toBe(1)
  }
  await assertUnchosenHold()
  expect(await reserve(3)).toBe(false)
  const toggle=(revision:number,enabled:boolean)=>plans.PATCH(request('learning-plans','PATCH',{programId:pid,revision,action:'deferred',enabled}))
  expect((await toggle(1,true)).status).toBe(200)
  await assertUnchosenHold()
  for(const i of [0,1,2]) await createApplicant(i,true)
  const first=await Promise.all([reserve(0),reserve(0)])
  expect(first).toEqual([true,true])
  expect(await reserve(1)).toBe(true)
  await expect(reserve(2)).rejects.toThrow('DEFERRED_ADMISSION_NOT_FINANCIALLY_ELIGIBLE')
  expect(await raw.learningWaitingRegistration.count({where:{programId:pid}})).toBe(2)
  expect(await raw.enrollment.count({where:{programId:pid}})).toBe(0)
  expect((await toggle(2,false)).status).toBe(409)
  actor=students[0]
  const own=await (await studentCohorts.GET()).json()
  expect(own.cohorts).toHaveLength(1)
  expect(own.cohorts[0]).toMatchObject({waiting:true, financiallyEligible:true, activatedAt:null, scheduledStartAt:null})
  expect(own.cohorts[0].status).toBe('WAITING')
  actor=admin
  const created=await cohorts.POST(request('learning-cohorts','POST',{programId:pid,title:'Deferred'}))
  expect(created.status).toBe(201)
  const c=(await created.json()).cohort
  const change=(revision:number,action:string,extra:Record<string,unknown>={})=>cohorts.PATCH(request('learning-cohorts','PATCH',{cohortId:c.id,revision,action,...extra}))
  const thresholdTitle='Threshold '+tag
  const thresholdResponse=await cohorts.POST(request('learning-cohorts','POST',{programId:pid,title:thresholdTitle}))
  expect(thresholdResponse.status).toBe(201)
  const thresholdCohort=(await thresholdResponse.json()).cohort
  const thresholdChange=(revision:number,action:string,extra:Record<string,unknown>={})=>cohorts.PATCH(request('learning-cohorts','PATCH',{cohortId:thresholdCohort.id,revision,action,...extra}))
  const thresholdWhere={title:'اكتمل الحد الأدنى للدفعة',body:{contains:thresholdTitle}}
  const thresholdRecipients=async()=>(await raw.notification.findMany({where:{...thresholdWhere,userId:{in:uid}},select:{userId:true}})).map(n=>n.userId).sort()
  const setThresholdFixtureTuition=(status:'PAID'|'UNPAID')=>raw.payment.updateMany({where:{admissionId:ids[0],purpose:'TUITION'},data:{status}})
  try {
    expect((await thresholdChange(1,'addWaiting',{admissionId:ids[0]})).status).toBe(200)
    expect(await thresholdRecipients()).toEqual([])
    await setThresholdFixtureTuition('UNPAID')
    expect((await thresholdChange(2,'addWaiting',{admissionId:ids[1]})).status).toBe(200)
    expect(await raw.learningWaitingRegistration.count({where:{cohortId:thresholdCohort.id,activatedAt:null}})).toBe(2)
    expect(await thresholdRecipients()).toEqual([])
    actor=supervisor
    const blocked=await thresholdChange(3,'recommend',{scheduledStartAt:new Date(Date.now()+86400000).toISOString()})
    expect(blocked.status).toBe(409)
    expect((await blocked.json()).issues).toContain('minimumStudents')
    actor=admin
    expect((await thresholdChange(3,'removeWaiting',{admissionId:ids[1]})).status).toBe(200)
    await setThresholdFixtureTuition('PAID')
    expect((await thresholdChange(4,'addWaiting',{admissionId:ids[1]})).status).toBe(200)
    const staff=[admin.id,supervisor.id].sort()
    expect(await thresholdRecipients()).toEqual(staff)
    expect((await thresholdChange(5,'addWaiting',{admissionId:ids[1]})).status).toBe(409)
    expect(await thresholdRecipients()).toEqual(staff)
  } finally {
    actor=admin
    await setThresholdFixtureTuition('PAID')
    await raw.notification.deleteMany({where:thresholdWhere})
    await raw.learningWaitingRegistration.updateMany({where:{cohortId:thresholdCohort.id,activatedAt:null},data:{cohortId:null}})
    await raw.learningCohort.delete({where:{id:thresholdCohort.id}})
  }
  expect((await change(1,'addWaiting',{admissionId:ids[0]})).status).toBe(200)
  actor=supervisor
  const financial=await financeView(c.id,'admissionId',ids[0])
  expect(financial.status).toBe(200)
  expect(financial.headers.get('cache-control')).toContain('no-store')
  expect(await financial.json()).toEqual({summary:{eligibility:'ELIGIBLE',applicationFee:'SETTLED',tuition:'SETTLED',grant:'NO_RECORD',installment:'NO_RECORD'}})
  expect((await financeView(c.id,'admissionId',ids[1])).status).toBe(404)
  expect((await financeView(c.id,'admissionId',ids[3])).status).toBe(404)
  actor={...supervisor,id:tag+'-unassigned'}
  expect((await financeView(c.id,'admissionId',ids[0])).status).toBe(404)
  actor={...supervisor,role:'LECTURER'}
  expect((await financeView(c.id,'admissionId',ids[0])).status).toBe(403)
  actor=students[0]
  expect((await financeView(c.id,'admissionId',ids[0])).status).toBe(403)
  actor=admin
  const date=new Date(Date.now()+86400000)
  actor=supervisor
  const waitingEligibility = async () => {
    const response = await cohorts.GET(request('learning-cohorts?programId='+pid))
    expect(response.status).toBe(200)
    const roster = (await response.json()).cohorts.find((row:{id:string})=>row.id===c.id)
    return roster.waiting.find((row:{admissionId:string})=>row.admissionId===ids[0]).eligible
  }
  expect(await waitingEligibility()).toBe(true)
  await raw.payment.updateMany({where:{admissionId:ids[0],purpose:'TUITION'},data:{status:'UNPAID'}})
  expect(await waitingEligibility()).toBe(false)
  await raw.payment.updateMany({where:{admissionId:ids[0],purpose:'TUITION'},data:{status:'PAID'}})
  expect(await waitingEligibility()).toBe(true)
  const tooFew=await change(2,'recommend',{scheduledStartAt:date.toISOString()})
  expect(tooFew.status).toBe(409)
  expect((await tooFew.json()).issues).toContain('minimumStudents')
  expect(await raw.learningCohort.findUniqueOrThrow({where:{id:c.id},select:{revision:true,status:true,scheduledStartAt:true}}))
    .toEqual({revision:2,status:'COLLECTING',scheduledStartAt:null})
  actor=admin
  expect((await change(2,'addWaiting',{admissionId:ids[1]})).status).toBe(200)
  // A third financially eligible waiting student cannot overfill a cohort capped at two.
  await raw.payment.updateMany({where:{admissionId:ids[2],purpose:'TUITION'},data:{status:'PAID'}})
  expect(await reserve(2)).toBe(true)
  const full=await change(3,'addWaiting',{admissionId:ids[2]})
  expect(full.status).toBe(409)
  expect(await raw.learningWaitingRegistration.count({where:{cohortId:c.id,activatedAt:null}})).toBe(2)
  expect((await raw.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:ids[2]},select:{cohortId:true,activatedAt:true}}))).toEqual({cohortId:null,activatedAt:null})
  expect((await raw.learningCohort.findUniqueOrThrow({where:{id:c.id},select:{revision:true}})).revision).toBe(3)
  actor=supervisor
  expect((await change(3,'recommend',{scheduledStartAt:date.toISOString()})).status).toBe(200)
  actor=admin
  expect((await change(4,'approve')).status).toBe(200)
  // Approved future cohorts can prepare the existing lecture series without
  // creating academic enrollments or exposing video options prematurely.
  const options=(kind:string)=>lectureOptions.GET(request('learning-cohorts/lecture-options?programId='+pid+'&kind='+kind))
  actor=supervisor
  expect((await (await options('series')).json()).cohorts.map((r:{id:string})=>r.id)).toEqual([c.id])
  expect((await (await options('video')).json()).cohorts).toEqual([])
  const when=new Date(date.getTime()+3600000)
  const body={programId:pid,cohortId:c.id,title:'First live class',timezone:'UTC',durationMin:60,provider:'ZOOM',deliveryMode:'EXTERNAL_LINK',meetingUrl:'https://zoom.us/j/12345678901',startDate:when.toISOString().slice(0,10),timeOfDay:when.toISOString().slice(11,16)}
  const createSeries=(data:Record<string,unknown>)=>seriesRoute.POST(request('admin/lectures/series','POST',data))
  const earlier=new Date(date.getTime()-3600000)
  expect((await createSeries({...body,startDate:earlier.toISOString().slice(0,10),timeOfDay:earlier.toISOString().slice(11,16)})).status).toBe(400)
  const invalidSeries=await createSeries({...body,meetingUrl:'https://zoom.us/pricing'})
  expect(invalidSeries.status).toBe(400)
  expect((await invalidSeries.json()).code).toBe('ZOOM_LINK_INVALID')
  const createdSeries=await createSeries(body)
  expect(createdSeries.status).toBe(201)
  const seriesId=(await createdSeries.json()).series.id
  const session=await raw.lectureSession.findFirstOrThrow({where:{seriesId}})
  // Simulate a legacy invalid record without bypassing validation in the public API.
  await raw.lectureSession.update({where:{id:session.id},data:{meetingUrl:'https://zoom.us/pricing'}})
  const getReadiness=()=>readiness.GET(request('learning-cohorts/teaching-readiness?cohortId='+c.id))
  const decide=(action:string,revision:number,extra:Record<string,unknown>={})=>readiness.PATCH(request('learning-cohorts/teaching-readiness','PATCH',{cohortId:c.id,cohortRevision:5,revision,action,...extra}))
  const bad=await (await getReadiness()).json()
  expect(bad.issues).toContain('lectureLink')
  expect(bad.firstLecture.meetingUrl).toBeUndefined()
  const recommend=(revision:number)=>decide('recommend',revision,{sessionId:session.id,note:'Verified instructor and progressive teaching schedule'})
  expect((await recommend(0)).status).toBe(409)
  await raw.lectureSession.update({where:{id:session.id},data:{meetingUrl:'https://zoom.us/j/12345678901'}})
  const openingUnit=await raw.unit.create({data:{programId:pid,title:'Opening lecture',order:1,semester:2,content:'[]'}})
  await raw.lectureSeries.update({where:{id:seriesId},data:{unitId:openingUnit.id}})
  expect((await (await getReadiness()).json()).issues).toContain('firstLectureSemester')
  expect((await recommend(0)).status).toBe(409)
  await raw.unit.update({where:{id:openingUnit.id},data:{semester:1}})
  actor=students[0]
  expect((await getReadiness()).status).toBe(403)
  actor={...supervisor,id:'unassigned-supervisor'}
  expect((await getReadiness()).status).toBe(404)
  actor=admin
  expect((await recommend(0)).status).toBe(403)
  actor=supervisor
  expect((await recommend(0)).status).toBe(200)
  expect((await decide('approve',1)).status).toBe(403)
  actor=admin
  expect((await decide('approve',1)).status).toBe(200)
  expect((await (await getReadiness()).json()).status).toBe('APPROVED')
  await raw.lectureSession.update({where:{id:session.id},data:{meetingUrl:'https://zoom.us/j/12345678902'}})
  expect((await (await getReadiness()).json()).status).toBe('STALE')
  expect((await decide('approve',2)).status).toBe(409)
  actor=supervisor
  expect((await recommend(2)).status).toBe(200)
  actor=admin
  expect((await decide('approve',3)).status).toBe(200)
  expect(await raw.enrollment.count({where:{programId:pid}})).toBe(0)
  const runLaunch=(revision:number,curriculumVersionId?:string)=>launch.POST(request('learning-cohorts/launch','POST',{cohortId:c.id,revision,curriculumVersionId}))
  expect((await runLaunch(5)).status).toBe(409)
  // Move the approved fixture's date into the past without relying on wall-clock sleeps.
  await raw.learningCohort.update({where:{id:c.id},data:{scheduledStartAt:new Date(Date.now()-1000)}})
  const tuition=await raw.payment.findFirstOrThrow({where:{admissionId:ids[1],purpose:'TUITION'}})
  await raw.payment.update({where:{id:tuition.id},data:{status:'UNPAID'}})
  actor=students[1]
  const pending=await (await studentCohorts.GET()).json()
  expect(pending.cohorts).toHaveLength(1)
  expect(pending.cohorts[0]).toMatchObject({waiting:true,financiallyEligible:false,status:'SCHEDULE_APPROVED',activatedAt:null})
  expect(pending.cohorts[0].scheduledStartAt).toBeTruthy()
  expect(pending.cohorts[0]).not.toHaveProperty('payments')
  expect(pending.cohorts[0]).not.toHaveProperty('admission')
  actor=admin
  expect((await (await financeView(c.id,'admissionId',ids[1])).json()).summary.eligibility).toBe('NOT_ELIGIBLE')
  expect((await runLaunch(5)).status).toBe(409)
  expect(await raw.enrollment.count({where:{programId:pid}})).toBe(0)
  await raw.payment.update({where:{id:tuition.id},data:{status:'PAID'}})
  // Incomplete books/curriculum must not block an explicitly progressive plan
  // with a current independently approved first meeting.
  await raw.program.update({where:{id:pid},data:{academicApproved:false,academicReadinessStatus:'NEEDS_PREPARATION'}})
  const beforeLaunch=async()=>({
    enrollments:await raw.enrollment.count({where:{programId:pid}}),
    members:await raw.learningCohortMember.count({where:{cohortId:c.id}}),
    snapshots:await raw.enrollmentRulesSnapshot.count({where:{programId:pid}}),
    semesters:await raw.enrollmentSemesterState.count({where:{enrollmentId:{in:(await raw.enrollment.findMany({where:{programId:pid},select:{id:true}})).map(e=>e.id)}}}),
    waiting:await raw.learningWaitingRegistration.findMany({where:{cohortId:c.id},orderBy:{admissionId:'asc'},select:{admissionId:true,activatedAt:true}}),
    admissions:await raw.admissionApplication.findMany({where:{id:{in:ids.slice(0,2)}},orderBy:{id:'asc'},select:{id:true,status:true,thesisDeadline:true}}),
    notices:await raw.notification.count({where:{userId:{in:uid}}}),
    cohort:await raw.learningCohort.findUnique({where:{id:c.id},select:{activatedAt:true,revision:true,scheduledStartAt:true}}),
  })
  const unchanged=async()=>{
    const before=await beforeLaunch()
    const rejected=await runLaunch(5)
    expect(rejected.status).toBe(409)
    expect((await rejected.json()).issues).toContain('teachingReadiness')
    expect(await beforeLaunch()).toEqual(before)
  }
  delete process.env.ZOOM_MEETING_SDK_CLIENT_SECRET
  try {
    expect((await (await getReadiness()).json()).issues).toContain('lectureZoomUnavailable')
    await unchanged()
  } finally {
    process.env.ZOOM_MEETING_SDK_CLIENT_SECRET='isolated-lecture-test-secret'
  }
  // A later change to the unit must invalidate an already approved opening session.
  await raw.unit.update({where:{id:openingUnit.id},data:{semester:2}})
  await unchanged()
  await raw.unit.update({where:{id:openingUnit.id},data:{semester:1}})
  await raw.lectureSession.update({where:{id:session.id},data:{meetingUrl:'https://zoom.us/j/12345678903'}})
  await unchanged()
  await raw.lectureSession.update({where:{id:session.id},data:{status:'CANCELLED'}})
  await unchanged()
  await raw.lectureSession.update({where:{id:session.id},data:{status:'SCHEDULED'}})
  actor=supervisor
  expect((await recommend(4)).status).toBe(200)
  actor=admin
  expect((await decide('approve',5)).status).toBe(200)
  const approved=await (await getReadiness()).json()
  expect(approved.status).toBe('APPROVED')
  expect(approved.officialCurriculumApproved).toBe(false)
  actor=supervisor
  expect((await runLaunch(5)).status).toBe(403)
  actor=admin
  await raw.admissionApplication.update({where:{id:ids[1]},data:{supervisorId:supervisor.id}})
  const {planRevision}=await raw.learningCohort.findUniqueOrThrow({where:{id:c.id},select:{planRevision:true}})
  const older=await raw.cohortCurriculumVersion.create({data:{
    id:crypto.randomUUID(),cohortId:c.id,planRevision:planRevision-1,revision:1,createdById:admin.id,
    manifest:[],activatedAt:new Date(),
  }})
  const draftId=crypto.randomUUID(), versionId=crypto.randomUUID()
  const unrelated=await raw.learningMaterialMilestone.create({data:{programId:pid,title:'Unrelated future reading',semester:2,dueAt:new Date(Date.now()+86400000)}})
  expect(unrelated.status).toBe('EXPECTED')
  const source=await raw.book.create({data:{programId:pid, title:'Isolated fixture source',semester:1,data:'c3ludGhldGlj',fileName:'fixture.txt'}})
  const milestone=await raw.learningMaterialMilestone.create({data:{programId:pid,title:'Isolated source release',semester:1,dueAt:new Date(),bookId:source.id,status:'CONFIRMED'}})
  const release=await materialsForReview.PATCH(request('learning-materials','PATCH',{action:'release',materialId:milestone.id,revision:milestone.revision,cohortId:c.id}))
  expect(release.status).toBe(200)
  const released=await raw.learningMaterialMilestone.findUniqueOrThrow({where:{id:milestone.id}})
  expect(released.releasedAt).toBeInstanceOf(Date)
  const sourceScope={cohortId:c.id,programId:pid,semester:1,sourceBookId:source.id}
  const witness=await raw.$transaction(tx=>captureCohortDraftSourceEvidence(tx,sourceScope,milestone.id),{isolationLevel:'Serializable'})
  expect(witness?.release?.id).toBe(milestone.id)
  const content={
    ...sourceScope,_sourceEvidence:witness,planRevision,requestId:draftId,acknowledgeCohort:true,reviewedExam:true,
    title:'Cohort-only unit',summary:'Synthetic for launch',objectives:['Explain'],
    content:[{heading:'One',body:'Synthetic text'}],
    guide:{title:'Guide',overview:'Overview',objectives:['Explain'],keyTerms:['Scope'],
      sections:[{title:'One',summary:'Summary',outcomes:['Describe']}],activities:['Practice'],discussionQuestions:['Explain?']},
    exam:{title:'Assessment',passScore:60,questions:[1,2,3].map(i=>({
      type:'MCQ',text:'Synthetic question '+i,options:['A','B'],correctAnswer:'0',points:10,
    }))},
  }
  await raw.cohortCurriculumVersion.create({data:{
    id:versionId,cohortId:c.id,planRevision,revision:2,createdById:admin.id,manifest:[{id:draftId,revision:1,payload:content}],
  }})
  await raw.$transaction(tx=>publishPreparedCohortCurriculum(tx,admin.id,{cohortId:c.id,versionId,planRevision,versionRevision:2}),
    {isolationLevel:'Serializable'})
  const withdraw=async(revision:number)=>materialsForReview.PATCH(request('learning-materials','PATCH',{action:'withdraw',materialId:milestone.id,revision}))
  expect((await withdraw(released.revision)).status).toBe(200)
  expect((await raw.learningMaterialMilestone.findUniqueOrThrow({where:{id:milestone.id}})).releasedAt).toBeNull()
  const launchAudit=()=>raw.auditLog.count({where:{entityId:c.id,action:'LEARNING_COHORT_ACTIVATED'}})
  const beforeEditionLaunch=await beforeLaunch()
  expect(beforeEditionLaunch.enrollments).toBe(0)
  expect((await runLaunch(5)).status).toBe(409)
  expect((await runLaunch(5,older.id)).status).toBe(409)
  const sourceBlocked=await runLaunch(5,versionId)
  expect(sourceBlocked.status).toBe(409)
  expect((await sourceBlocked.json()).error).toContain('سُحبت إتاحته')
  expect(await beforeLaunch()).toEqual(beforeEditionLaunch)
  expect(await launchAudit()).toBe(0)
  const restored=await materialsForReview.PATCH(request('learning-materials','PATCH',{action:'release',materialId:milestone.id,revision:released.revision+1,cohortId:c.id}))
  expect(restored.status).toBe(200)
  // Re-release is not permission to use different bytes than the reviewed source.
  await raw.book.update({where:{id:source.id},data:{textContent:'An unreviewed source revision'}})
  const beforeChangedSourceLaunch=await beforeLaunch()
  expect((await runLaunch(5,versionId)).status).toBe(409)
  expect(await beforeLaunch()).toEqual(beforeChangedSourceLaunch)
  expect(await launchAudit()).toBe(0)
  await raw.book.update({where:{id:source.id},data:{textContent:source.textContent}})
  expect((await raw.learningMaterialMilestone.findUniqueOrThrow({where:{id:unrelated.id}})).status).toBe('EXPECTED')
  const started=await runLaunch(5,versionId)
  expect(started.status).toBe(200)
  const info=await started.json()
  expect(info.count).toBe(2)
  expect(await raw.program.findUniqueOrThrow({where:{id:pid},select:{academicApproved:true,academicReadinessStatus:true}})).toEqual({academicApproved:false,academicReadinessStatus:'NEEDS_PREPARATION'})
  expect(await raw.enrollment.count({where:{programId:legacyPid}})).toBe(0)
  expect((await runLaunch(5,versionId)).status).toBe(200)
  expect((await runLaunch(5,older.id)).status).toBe(409)
  const enrollments=await raw.enrollment.findMany({where:{programId:pid}})
  expect(enrollments).toHaveLength(2)
  expect(enrollments.map(e=>e.cohortCurriculumVersionId)).toEqual([versionId,versionId])
  const core=await raw.unit.findFirstOrThrow({where:{programId:pid,cohortCurriculumVersionId:versionId,sourceBookId:source.id}})
  const academic=await getAcademicCohortScope(raw,students[0].id,pid)
  expect(academic.versionId).toBe(versionId)
  expect(await raw.unit.findFirst({where:{id:core.id,...academic.unit}})).not.toBeNull()
  const visibleSource=()=>raw.book.findFirst({where:{id:source.id,AND:[visibleStudyBooks(students[0].id)]}})
  expect(await visibleSource()).not.toBeNull()
  expect(await launchAudit()).toBe(1)
  // A later withdrawal must still prevent access without replacing existing pins.
  expect((await withdraw(released.revision+2)).status).toBe(200)
  expect(await visibleSource()).toBeNull()
  expect((await getAcademicCohortScope(raw,students[0].id,pid)).versionId).toBe(versionId)
  expect((await runLaunch(5,versionId)).status).toBe(200)
  expect(await launchAudit()).toBe(1)
  expect(enrollments.every(e=>e.status==='ACTIVE'&&e.createdAt.toISOString()===info.activatedAt)).toBe(true)
  // Admission workflow labels must not override the active enrollment used by the cohort roster.
  const admissionStatuses=await raw.admissionApplication.findMany({where:{id:{in:ids.slice(0,2)}},select:{id:true,status:true},orderBy:{id:'asc'}})
  expect(admissionStatuses).toEqual([{id:ids[0],status:'SUPERVISOR_ASSIGNED'},{id:ids[1],status:'THESIS'}])
  const rosterResponse=await cohorts.GET(request('learning-cohorts?programId='+pid))
  expect(rosterResponse.status).toBe(200)
  const roster=(await rosterResponse.json()).cohorts.find((row:{id:string})=>row.id===c.id)
  expect(roster.eligibleCount).toBe(2)
  expect(roster.members.map((member:{enrollmentId:string;eligible:boolean})=>({enrollmentId:member.enrollmentId,eligible:member.eligible})))
    .toEqual(expect.arrayContaining(enrollments.map(e=>({enrollmentId:e.id,eligible:true}))))
  expect(await raw.enrollmentRulesSnapshot.count({where:{programId:pid}})).toBe(2)
  expect(await raw.enrollmentSemesterState.count({where:{enrollmentId:{in:enrollments.map(e=>e.id)}}})).toBe(4)
  expect(await raw.learningWaitingRegistration.count({where:{programId:pid,activatedAt:{not:null}}})).toBe(2)
  expect((await change(6,'cancel')).status).toBe(409)
  actor=students[0]
  const studentView=await (await studentCohorts.GET()).json()
  expect(studentView.cohorts).toHaveLength(1)
  expect(studentView.cohorts[0]).toMatchObject({status:'STARTED',activatedAt:info.activatedAt})
  expect(studentView.cohorts[0].scheduledStartAt).not.toBe(info.activatedAt)
  actor=supervisor
  const enrolled= enrollments.find(e=>e.userId===students[0].id)!
  expect((await financeView(c.id,'admissionId',ids[0])).status).toBe(404)
  expect((await (await financeView(c.id,'enrollmentId',enrolled.id)).json()).summary.eligibility).toBe('ELIGIBLE')
  await raw.learningCohortMember.updateMany({where:{cohortId:c.id,enrollmentId:enrolled.id},data:{releasedAt:new Date()}})
  expect((await financeView(c.id,'enrollmentId',enrolled.id)).status).toBe(404)
  actor=admin
  const {finalizeAdmissionAfterSettlement}=await import('../../src/lib/settle-payment')
  // Launching OTHER students' cohort must not silently invent AI for a
  // paid unchosen admission. The settlement resumes only when this fixture
  // records a genuine, explicit AI choice; the service creates the enrollment.
  await finalizeAdmissionAfterSettlement(raw,ids[4],{source:'PAYMENT',resume:true})
  expect(await raw.learningWaitingRegistration.count({where:{admissionId:ids[4]}})).toBe(0)
  expect(await raw.enrollment.count({where:{userId:students[4].id,programId:pid}})).toBe(0)
  expect((await raw.admissionApplication.findUniqueOrThrow({where:{id:ids[4]}})).studyModeChoice).toBeNull()
  await raw.admissionApplication.update({where:{id:ids[4]},data:{studyModeChoice:'AI_SELF_STUDY'}})
  await finalizeAdmissionAfterSettlement(raw,ids[4],{source:'PAYMENT',resume:true})
  expect(await raw.learningWaitingRegistration.count({where:{admissionId:ids[4]}})).toBe(0)
  expect(await raw.enrollment.findUniqueOrThrow({where:{userId_programId:{userId:students[4].id,programId:pid}}}))
    .toMatchObject({status:'ACTIVE',legacyBookAccess:true,cohortCurriculumVersionId:null})

},30000)

pgTest('actual settlement finalization reserves scholarship and approved installment admissions without activating study',async()=>{
  const {finalizeAdmissionAfterSettlement}=await import('../../src/lib/settle-payment')
  const financeStudents=['scholarship','installment'].map(kind=>({id:tag+'-'+kind,name:'QA '+kind,role:'STUDENT'}))
  const financeIds=financeStudents.map(s=>s.id+'-app')
  uid.push(...financeStudents.map(s=>s.id))
  ids.push(...financeIds)
  await raw.user.createMany({data:financeStudents.map(s=>({...s,email:s.id+'@example.test',password:'disposable-test'}))})
  for(const [i,s] of financeStudents.entries()){
    await raw.admissionApplication.create({data:{id:financeIds[i],reference:financeIds[i],fullName:s.name,email:s.id+'@example.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:pid,programId:pid,deferredStudyProgramId:pid,userId:s.id,status:'AWAITING_TUITION',approvedAt:new Date()}})
    await raw.payment.create({data:{purpose:'APPLICATION_FEE',amount:30,status:'PAID',description:'QA fee',userId:s.id,admissionId:financeIds[i],invoiceNo:financeIds[i]+'-fee'}})
  }
  await raw.payment.create({data:{purpose:'TUITION',amount:0,originalAmount:350,waivedAmount:350,waiverType:'FULL_SCHOLARSHIP',waiverStatus:'APPROVED',status:'WAIVED',description:'QA approved scholarship',userId:financeStudents[0].id,admissionId:financeIds[0],invoiceNo:financeIds[0]+'-tuition',receiptNo:financeIds[0]+'-receipt'}})
  await raw.payment.create({data:{purpose:'TUITION',amount:250,originalAmount:350,status:'UNPAID',description:'QA remaining tuition',userId:financeStudents[1].id,admissionId:financeIds[1],invoiceNo:financeIds[1]+'-tuition'}})
  const initial=await raw.payment.create({data:{purpose:'TUITION_INSTALLMENT',amount:99,status:'PAID',description:'QA initial payment',userId:financeStudents[1].id,admissionId:financeIds[1],invoiceNo:financeIds[1]+'-initial'}})
  const appeal=await raw.tuitionInstallmentAppeal.create({data:{admissionId:financeIds[1],userId:financeStudents[1].id,programId:pid,status:'PENDING',requestedInitialAmount:100}})
  const waitingCount=(i:number)=>raw.learningWaitingRegistration.count({where:{admissionId:financeIds[i]}})
  const assertWaiting=async(i:number)=>{
    const waiting=await raw.learningWaitingRegistration.findUniqueOrThrow({where:{admissionId:financeIds[i]}})
    expect(waiting.userId).toBe(financeStudents[i].id)
    expect(waiting.programId).toBe(pid)
    expect(waiting.cohortId).toBeNull()
    expect(waiting.activatedAt).toBeNull()
    expect(await waitingCount(i)).toBe(1)
    expect((await raw.admissionApplication.findUniqueOrThrow({where:{id:financeIds[i]}})).status).toBe('AWAITING_TUITION')
    expect(await raw.enrollment.count({where:{userId:financeStudents[i].id,programId:pid}})).toBe(0)
    expect(await raw.auditLog.count({where:{entityId:financeIds[i],action:'LEARNING_WAITING_REGISTERED'}})).toBe(1)
    actor=financeStudents[i]
    const own=await (await studentCohorts.GET()).json()
    expect(own.cohorts).toHaveLength(1)
    expect(own.cohorts[0]).toMatchObject({status:'WAITING', financiallyEligible:true, activatedAt:null})
    actor=admin
  }
  try{
    await finalizeAdmissionAfterSettlement(raw,financeIds[0],{source:'WAIVER'})
    await finalizeAdmissionAfterSettlement(raw,financeIds[0],{source:'WAIVER'})
    await assertWaiting(0)
    await finalizeAdmissionAfterSettlement(raw,financeIds[1],{source:'PAYMENT',resume:true})
    expect(await waitingCount(1)).toBe(0)
    await raw.tuitionInstallmentAppeal.update({where:{id:appeal.id},data:{status:'APPROVED',approvedInitialAmount:100}})
    await finalizeAdmissionAfterSettlement(raw,financeIds[1],{source:'PAYMENT',resume:true})
    expect(await waitingCount(1)).toBe(0)
    expect(await raw.enrollment.count({where:{userId:financeStudents[1].id,programId:pid}})).toBe(0)
    await raw.payment.update({where:{id:initial.id},data:{amount:100}})
    await finalizeAdmissionAfterSettlement(raw,financeIds[1],{source:'PAYMENT',resume:true})
    await finalizeAdmissionAfterSettlement(raw,financeIds[1],{source:'PAYMENT',resume:true})
    await assertWaiting(1)
    const group=await raw.learningCohort.create({data:{programId:pid,title:'Finance QA',planRevision:1,startPolicy:'MINIMUM',minimumStudents:2}})
    await raw.learningWaitingRegistration.updateMany({where:{admissionId:{in:financeIds}},data:{cohortId:group.id}})
    actor=supervisor
    expect((await (await financeView(group.id,'admissionId',financeIds[0])).json()).summary).toEqual({eligibility:'ELIGIBLE',applicationFee:'SETTLED',tuition:'WAIVED',grant:'FULL',installment:'NO_RECORD'})
    expect((await (await financeView(group.id,'admissionId',financeIds[1])).json()).summary).toEqual({eligibility:'ELIGIBLE',applicationFee:'SETTLED',tuition:'PARTIAL',grant:'NO_RECORD',installment:'APPROVED'})
    await raw.learningWaitingRegistration.update({where:{admissionId:financeIds[0]},data:{cohortId:null}})
    expect((await financeView(group.id,'admissionId',financeIds[0])).status).toBe(404)

  }finally{
    actor=admin
    await raw.tuitionInstallmentAppeal.deleteMany({where:{id:appeal.id}})
  }
})

pgTest('rejected and staged applications keep signed deferred terms without freezing unused registration',async()=>{
  actor=admin
  await raw.programLearningPlan.create({data:{
    programId:legacyPid,supervisorId:supervisor.id,status:'APPROVED',approvedAt:new Date(),
    teachingMode:'HUMAN_LED',contentPolicy:'PROGRESSIVE',startPolicy:'MANUAL',deferredEnrollmentEnabled:true,
  }})
  const subjects=['REJECTED','STAGED'].map(status=>({status,userId:tag+'-resume-'+status,id:tag+'-app-resume-'+status}))
  uid.push(...subjects.map(row=>row.userId))
  ids.push(...subjects.map(row=>row.id))
  for(const row of subjects){
    const email=row.userId+'@example.test'
    await raw.user.create({data:{id:row.userId,role:'STUDENT',status:'ACTIVE',name:'QA Resume',email,password:'disposable-test'}})
    await raw.admissionApplication.create({data:{id:row.id,reference:row.id,userId:row.userId,
      program:legacyPid,programId:legacyPid,deferredStudyProgramId:legacyPid,fullName:'QA Resume',email,
      status:row.status,approvedAt:new Date(),education:'HIGH_SCHOOL',phone:'000',country:'TEST',
    }})
  }
  const toggle=(revision:number,enabled:boolean)=>plans.PATCH(request('learning-plans','PATCH',{programId:legacyPid,revision,action:'deferred',enabled}))
  expect((await toggle(1,false)).status).toBe(409)
  await raw.admissionApplication.update({where:{id:subjects[1].id},data:{status:'REJECTED'}})
  expect((await toggle(1,false)).status).toBe(200)

  const target=subjects[0]
  const adminRoute=await import('../../src/app/api/admin/admissions/route')
  const reopen=await adminRoute.PATCH(request('admin/admissions','PATCH',{id:target.id,status:'UNDER_REVIEW'}))
  expect(reopen.status).toBe(409)
  expect((await reopen.json()).code).toBe('DEFERRED_ADMISSION_PLAN_DISABLED')
  expect((await raw.admissionApplication.findUniqueOrThrow({where:{id:target.id}})).status).toBe('REJECTED')

  // Model an old request that was reopened before this guard, then settled.
  await raw.admissionApplication.update({where:{id:target.id},data:{status:'AWAITING_TUITION'}})
  await raw.payment.createMany({data:[
    {purpose:'APPLICATION_FEE',amount:30},{purpose:'TUITION',amount:350},
  ].map(p=>({...p,admissionId:target.id,userId:target.userId,status:'PAID',description:p.purpose,invoiceNo:target.id+'-'+p.purpose}))})
  const {finalizeAdmissionAfterSettlement}=await import('../../src/lib/settle-payment')
  await expect(finalizeAdmissionAfterSettlement(raw,target.id,{source:'PAYMENT',resume:true})).rejects.toThrow('DEFERRED_ADMISSION_PLAN_DISABLED')
  expect(await raw.enrollment.count({where:{userId:target.userId}})).toBe(0)
  expect(await raw.learningWaitingRegistration.count({where:{admissionId:target.id}})).toBe(0)
  expect((await raw.admissionApplication.findUniqueOrThrow({where:{id:target.id}})).status).toBe('AWAITING_TUITION')
  expect(await raw.payment.count({where:{admissionId:target.id,status:'PAID'}})).toBe(2)

  expect((await toggle(2,true)).status).toBe(200)
  await finalizeAdmissionAfterSettlement(raw,target.id,{source:'PAYMENT',resume:true})
  expect(await raw.enrollment.count({where:{userId:target.userId}})).toBe(0)
  expect(await raw.learningWaitingRegistration.count({where:{admissionId:target.id,activatedAt:null}})).toBe(1)
})
