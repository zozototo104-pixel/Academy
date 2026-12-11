import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const parsed=new URL(url);if(parsed.hostname!=='127.0.0.1'||parsed.pathname!=='/flexible_ci')throw Error('FLEXIBLE_LEARNING_TEST_DB must point to dedicated local flexible_ci database')}
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='flex-'+crypto.randomUUID()
const programId=tag+'-program',otherProgram=tag+'-other'
const admin={id:tag+'-admin',name:'Admin',role:'ADMIN'},supervisor={id:tag+'-supervisor',name:'Supervisor',role:'SUPERVISOR'},outsider={id:tag+'-outsider',name:'Other supervisor',role:'SUPERVISOR'}
const students=['one','two','three','pending','expired','other','disabled'].map(s=>({id:tag+'-'+s,name:s,role:'STUDENT',status:s==='disabled'?'DISABLED':'ACTIVE'}))
let actor:{id:string;name:string;role:string}=admin
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const plans=await import('../../src/app/api/learning-plans/route')
const cohorts=await import('../../src/app/api/learning-cohorts/route')
const {GET:overview}=await import('../../src/app/api/learning-shared-overview/route')
const studentCohorts=await import('../../src/app/api/my/learning-cohorts/route')
const materials=await import('../../src/app/api/learning-materials/route')
const lecturers=await import('../../src/app/api/learning-lecturers/route')
const userIds=[admin.id,supervisor.id,outsider.id,...students.map(s=>s.id)]
const eid=(s:string)=>tag+'-enrollment-'+s
const request=(path:string,method='GET',body?:unknown)=>new NextRequest('http://localhost/api/'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})})
beforeAll(async()=>{
  if(!url)return
  await raw.user.createMany({data:[admin,supervisor,outsider,...students].map(u=>({...u,email:u.id+'@example.test',password:'disposable-test-only'}))})
  await raw.program.createMany({data:[programId,otherProgram].map(id=>({id,slug:id,titleAr:'اختبار محلي',description:'اختبار الدفعات المحلية',category:'DIPLOMA',active:true}))})
  await raw.enrollment.createMany({data:students.map(s=>({id:eid(s.name),userId:s.id,programId:s.name==='other'?otherProgram:programId,status:s.name==='pending'?'PENDING_PAYMENT':'ACTIVE',...(s.name==='expired'?{createdAt:new Date(Date.now()-400*86400000)}:{})}))})
})
afterAll(async()=>{
  if(url){
    await raw.auditLog.deleteMany({where:{actorId:{in:userIds}}})
    await raw.learningMaterialMilestone.deleteMany({where:{programId}})
    await raw.book.deleteMany({where:{programId:{in:[programId,otherProgram]}}})
    await raw.learningCohortAmendment.deleteMany({where:{cohort:{programId}}})
    await raw.learningCohortMember.deleteMany({where:{cohort:{programId}}})
    await raw.learningCohort.deleteMany({where:{programId}})
    await raw.programLearningPlan.deleteMany({where:{programId}})
    await raw.enrollment.deleteMany({where:{userId:{in:userIds}}})
    await raw.program.deleteMany({where:{id:{in:[programId,otherProgram]}}})
    await raw.user.deleteMany({where:{id:{in:userIds}}})
  }
  await raw.$disconnect()
})

pgTest('shared planning and cohort scheduling on PostgreSQL: scope, races, counts and legacy isolation',async()=>{
  const beforeProgram=await raw.program.findUniqueOrThrow({where:{id:programId}})
  const beforeEnrollments=await raw.enrollment.findMany({where:{programId},orderBy:{id:'asc'}})
  const settings={supervisorId:supervisor.id,teachingMode:'HUMAN_LED',contentPolicy:'PROGRESSIVE',startPolicy:'MINIMUM',minimumStudents:2,maximumStudents:2,plannedStartAt:null}
  const createPlan=await plans.POST(request('learning-plans','POST',{programId,settings}))
  expect(createPlan.status).toBe(201)
  actor=outsider
  expect((await (await plans.GET(request('learning-plans'))).json()).plans).toEqual([])
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId,revision:1,action:'outline',outline:{outline:'Lectures',assessmentPlan:'Exams'}}))).status).toBe(404)
  actor=supervisor
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId,revision:1,action:'outline',outline:{outline:'Lectures and hours',assessmentPlan:'Existing assessment rules'}}))).status).toBe(200)
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId,revision:2,action:'submit'}))).status).toBe(200)
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId,revision:3,action:'approve'}))).status).toBe(403)
  actor=admin
  expect((await plans.PATCH(request('learning-plans','PATCH',{programId,revision:3,action:'approve'}))).status).toBe(200)
  const create=async(title:string)=>{
    const res=await cohorts.POST(request('learning-cohorts','POST',{programId,title}))
    expect(res.status).toBe(201)
    return (await res.json()).cohort as {id:string;revision:number}
  }
  // Reuse existing Book records without changing their source or reading state.
  const book=await raw.book.create({data:{programId,title:'Lecture reading',semester:1,link:'https://example.test/reading'}})
  const foreignBook=await raw.book.create({data:{programId:otherProgram,title:'Foreign book',semester:1,link:'https://example.test/other'}})
  const wrongSemester=await raw.book.create({data:{programId,title:'Wrong semester',semester:2,link:'https://example.test/wrong'}})
  const emptyBook=await raw.book.create({data:{programId,title:'No source',semester:1}})
  actor=supervisor
  const response=await materials.POST(request('learning-materials','POST',{programId,title:'First reading',semester:1,dueAt:new Date(Date.now()+86400000).toISOString()}))
  expect(response.status).toBe(201)
  const materialId=(await response.json()).material.id
  const changeMaterial=(revision:number,action:string,extra:Record<string,unknown>={})=>materials.PATCH(request('learning-materials','PATCH',{materialId,revision,action,...extra}))
  for(const id of [foreignBook.id,wrongSemester.id,emptyBook.id])expect((await changeMaterial(1,'receive',{bookId:id})).status).toBe(400)
  expect((await changeMaterial(1,'receive',{bookId:book.id})).status).toBe(200)
  expect((await changeMaterial(1,'receive',{bookId:book.id})).status).toBe(409)
  expect((await changeMaterial(2,'confirm')).status).toBe(403)
  actor=outsider
  expect((await materials.GET(request('learning-materials?programId='+programId))).status).toBe(404)
  expect((await changeMaterial(2,'confirm')).status).toBe(404)
  actor=admin
  expect((await changeMaterial(2,'confirm')).status).toBe(200)
  const data=await (await materials.GET(request('learning-materials?programId='+programId))).json()
  expect(data.materials[0].sourcePresent).toBe(true)
  expect(data.materials[0].book.link).toBeUndefined()
  expect(await raw.book.findUniqueOrThrow({where:{id:book.id}})).toEqual(book)
  await raw.book.delete({where:{id:book.id}})
  const missing=await (await materials.GET(request('learning-materials?programId='+programId))).json()
  expect(missing.materials[0].sourcePresent).toBe(false)
  expect((await changeMaterial(3,'reopen')).status).toBe(200)
  // Explicit assignment grants only receipt coordination; no legacy or student scope.
  const assign=(active:boolean)=>lecturers.PATCH(request('learning-lecturers','PATCH',{programId,lecturerId:outsider.id,active}))
  actor=supervisor
  expect((await assign(true)).status).toBe(403)
  actor=admin
  expect((await assign(true)).status).toBe(200)
  expect((await assign(true)).status).toBe(200)
  expect(await raw.auditLog.count({where:{entityId:programId,action:'LEARNING_LECTURER_ASSIGNED'}})).toBe(1)
  const secondLecturer={id:tag+'-lecturer-two',role:'SUPERVISOR',name:'Second lecturer'}
  userIds.push(secondLecturer.id)
  await raw.user.create({data:{...secondLecturer,email:secondLecturer.id+'@example.test',password:'disposable-test-only'}})
  const assignSecond=(active:boolean)=>lecturers.PATCH(request('learning-lecturers','PATCH',{programId,lecturerId:secondLecturer.id,active}))
  expect((await assignSecond(true)).status).toBe(200)
  const both=await (await lecturers.GET(request('learning-lecturers?programId='+programId))).json()
  expect(both.assignments.map((a:{lecturerId:string})=>a.lecturerId).sort()).toEqual([outsider.id,secondLecturer.id].sort())
  actor=secondLecturer
  expect((await (await lecturers.GET(request('learning-lecturers'))).json()).own.map((r:{programId:string})=>r.programId)).toEqual([programId])
  expect((await materials.GET(request('learning-materials?programId='+programId))).status).toBe(200)
  expect((await (await plans.GET(request('learning-plans'))).json()).plans).toEqual([])
  expect((await cohorts.GET(request('learning-cohorts?programId='+programId))).status).toBe(404)
  actor=outsider
  expect((await (await lecturers.GET(request('learning-lecturers'))).json()).own.map((r:{programId:string})=>r.programId)).toEqual([programId])
  const assignedMaterials=await (await materials.GET(request('learning-materials?programId='+programId))).json()
  expect(assignedMaterials.canPlan).toBe(false)
  expect((await materials.GET(request('learning-materials?programId='+otherProgram))).status).toBe(404)
  expect((await (await plans.GET(request('learning-plans'))).json()).plans).toEqual([])
  expect((await cohorts.GET(request('learning-cohorts?programId='+programId))).status).toBe(404)
  expect((await materials.POST(request('learning-materials','POST',{programId,title:'Forbidden',semester:1,dueAt:new Date(Date.now()+86400000).toISOString()}))).status).toBe(404)
  expect((await changeMaterial(4,'reschedule',{dueAt:new Date(Date.now()+86400000).toISOString()})).status).toBe(403)
  const newBook=await raw.book.create({data:{programId,title:'Replacement reading',semester:1,link:'https://example.test/replacement'}})
  expect((await changeMaterial(4,'receive',{bookId:newBook.id})).status).toBe(200)
  expect((await changeMaterial(5,'confirm')).status).toBe(403)
  actor=admin
  expect((await assign(false)).status).toBe(200)
  actor=outsider
  expect((await (await lecturers.GET(request('learning-lecturers'))).json()).own).toEqual([])
  expect((await materials.GET(request('learning-materials?programId='+programId))).status).toBe(404)
  expect((await changeMaterial(5,'confirm')).status).toBe(404)
  actor=secondLecturer
  expect((await (await lecturers.GET(request('learning-lecturers'))).json()).own.map((r:{programId:string})=>r.programId)).toEqual([programId])
  expect((await materials.GET(request('learning-materials?programId='+programId))).status).toBe(200)
  expect((await changeMaterial(5,'confirm')).status).toBe(403)
  actor=admin
  expect((await assignSecond(false)).status).toBe(200)
  actor=secondLecturer
  expect((await materials.GET(request('learning-materials?programId='+programId))).status).toBe(404)
  actor=admin
  expect((await changeMaterial(5,'confirm')).status).toBe(200)
  const a=await create('First'),b=await create('Second')
  const get=async()=>await (await cohorts.GET(request('learning-cohorts?programId='+programId+'&candidates=1'))).json()
  const change=(cohortId:string,revision:number,action:string,extra:Record<string,unknown>={})=>cohorts.PATCH(request('learning-cohorts','PATCH',{cohortId,revision,action,...extra}))
  const candidates=(await get()).candidates as {enrollmentId:string}[]
  expect(candidates.map(c=>c.enrollmentId).sort()).toEqual([eid('one'),eid('two'),eid('three')].sort())
  expect((await change(a.id,1,'add',{enrollmentId:eid('other')})).status).toBe(400)
  expect((await change(a.id,1,'add',{enrollmentId:eid('pending')})).status).toBe(400)
  expect((await change(a.id,1,'add',{enrollmentId:eid('expired')})).status).toBe(400)
  const races=await Promise.all([change(a.id,1,'add',{enrollmentId:eid('one')}),change(b.id,1,'add',{enrollmentId:eid('one')})])
  expect(races.map(r=>r.status).sort()).toEqual([200,409])
  const winner=races[0].status===200?a:b
  const loser=winner.id===a.id?b:a
  expect(await raw.learningCohortMember.count({where:{enrollmentId:eid('one'),releasedAt:null}})).toBe(1)
  const date=new Date(Date.now()+86400000).toISOString()
  actor=supervisor
  expect((await change(winner.id,2,'recommend',{scheduledStartAt:date})).status).toBe(409)
  expect((await change(winner.id,2,'add',{enrollmentId:eid('two')})).status).toBe(403)
  actor=outsider
  expect((await cohorts.GET(request('learning-cohorts?programId='+programId))).status).toBe(404)
  expect((await change(winner.id,2,'recommend',{scheduledStartAt:date})).status).toBe(404)
  actor=admin
  expect((await change(winner.id,2,'add',{enrollmentId:eid('two')})).status).toBe(200)
  expect(await raw.notification.count({where:{userId:{in:[admin.id,supervisor.id]},title:'اكتمل الحد الأدنى للدفعة'}})).toBe(2)
  expect((await change(winner.id,3,'add',{enrollmentId:eid('three')})).status).toBe(409)
  expect((await change(winner.id,2,'remove',{enrollmentId:eid('two')})).status).toBe(409)
  actor=supervisor
  const scoped=await get()
  expect(scoped.candidates).toBeUndefined()
  expect(scoped.cohorts.find((c:{id:string})=>c.id===winner.id).eligibleCount).toBe(2)
  expect((await change(winner.id,3,'recommend',{scheduledStartAt:date})).status).toBe(200)
  expect((await change(winner.id,4,'approve')).status).toBe(403)
  actor=students[0]
  const ownBefore=await (await studentCohorts.GET()).json()
  expect(ownBefore.cohorts).toHaveLength(1)
  expect(ownBefore.cohorts[0].status).toBe('RECOMMENDED')
  expect(ownBefore.cohorts[0].scheduledStartAt).toBeNull()
  expect(ownBefore.cohorts[0].members).toBeUndefined()
  actor=students[2]
  expect((await (await studentCohorts.GET()).json()).cohorts).toEqual([])
  actor=admin
  await raw.enrollment.update({where:{id:eid('two')},data:{status:'EXPIRED'}})
  expect((await change(winner.id,4,'approve')).status).toBe(409)
  // Restore the fixture exactly, including timestamp, to check isolation.
  const original=beforeEnrollments.find(e=>e.id===eid('two'))!
  await raw.enrollment.update({where:{id:eid('two')},data:{status:original.status,updatedAt:original.updatedAt}})
  expect((await change(winner.id,4,'approve')).status).toBe(200)
  expect((await raw.learningCohort.findUniqueOrThrow({where:{id:winner.id}})).status).toBe('SCHEDULE_APPROVED')
  const decisionView=(id:string)=>overview(request('learning-shared-overview?programId='+programId+'&cohortId='+id+'&kind=decisions'))
  const adminDecisions=await decisionView(winner.id)
  expect(adminDecisions.status).toBe(200)
  const readScheduleDecisions=async (res:Response)=>{
    const {audit:{events}}=await res.json()
    return events.filter((event:{action:string})=>event.action.startsWith('LEARNING_COHORT_START_'))
  }
  const dates=await readScheduleDecisions(adminDecisions)
  expect(dates).toHaveLength(2) // rejected, unauthorized and stale decisions are not audited as success
  expect(dates.find((event:{action:string})=>event.action==='LEARNING_COHORT_START_RECOMMENDED')).toMatchObject({
    label:'التوصية بموعد بدء الدفعة',actorName:supervisor.name,
    previous:['الإصدار: 3','COLLECTING'],next:['الإصدار: 4','RECOMMENDED',date],
  })
  expect(dates.find((event:{action:string})=>event.action==='LEARNING_COHORT_START_APPROVED')).toMatchObject({
    label:'اعتماد موعد بدء الدفعة',actorName:admin.name,
    previous:['الإصدار: 4','RECOMMENDED',date],next:['الإصدار: 5','SCHEDULE_APPROVED',date],
  })
  expect(await readScheduleDecisions(await decisionView(loser.id))).toEqual([])
  actor=supervisor
  expect(await readScheduleDecisions(await decisionView(winner.id))).toEqual(dates)

  actor=students[0]
  expect((await (await studentCohorts.GET()).json()).cohorts[0].scheduledStartAt).toBe(date)
  actor=admin
  expect((await studentCohorts.GET()).status).toBe(403)
  expect(await raw.program.findUniqueOrThrow({where:{id:programId}})).toEqual(beforeProgram)
  expect(await raw.enrollment.findMany({where:{programId},orderBy:{id:'asc'}})).toEqual(beforeEnrollments)
  expect((await change(winner.id,5,'cancel')).status).toBe(400)
  expect((await change(winner.id,5,'cancel',{reason:'Administrative cancellation'})).status).toBe(200)
  expect(await raw.learningCohortMember.count({where:{cohortId:winner.id,releasedAt:null}})).toBe(0)
  actor=students[0]
  expect((await (await studentCohorts.GET()).json()).cohorts).toEqual([])
  actor=admin
  expect((await change(loser.id,1,'add',{enrollmentId:eid('one')})).status).toBe(200)
  expect(await raw.auditLog.count({where:{actorId:{in:userIds},entity:'LearningCohort'}})).toBeGreaterThan(4)
  // A proposal never edits the approved cohort. All decisions are scoped and versioned.
  const edit = await create('Original name')
  const proposed = {title:'Updated name',minimumStudents:2,maximumStudents:4,reason:'A larger cohort was requested.'}
  actor=outsider
  expect((await change(edit.id,1,'proposeAmendment',proposed)).status).toBe(404)
  actor=supervisor
  expect((await change(edit.id,1,'proposeAmendment',{...proposed,reason:' '})).status).toBe(400)
  expect((await change(edit.id,1,'proposeAmendment',{...proposed,maximumStudents:1})).status).toBe(409)
  const proposals=await Promise.all([change(edit.id,1,'proposeAmendment',proposed),change(edit.id,1,'proposeAmendment',proposed)])
  expect(proposals.map(r=>r.status).sort()).toEqual([200,409])
  const pending=()=>raw.learningCohortAmendment.findFirstOrThrow({where:{cohortId:edit.id,status:'PENDING'}})
  const first=await pending()
  expect((await raw.learningCohort.findUniqueOrThrow({where:{id:edit.id}})).title).toBe('Original name')
  const decision=(revision:number,amendmentId:string,value:string)=>change(edit.id,revision,'decideAmendment',{amendmentId,decision:value,reason:'Review completed'})
  expect((await decision(1,first.id,'APPROVED')).status).toBe(403)
  actor=admin
  expect((await change(winner.id,6,'decideAmendment',{amendmentId:first.id,decision:'APPROVED',reason:'Cross cohort'})).status).toBe(404)
  expect((await decision(1,first.id,'RETURNED')).status).toBe(200)
  expect((await decision(1,first.id,'APPROVED')).status).toBe(409)
  actor=supervisor
  expect((await change(edit.id,1,'proposeAmendment',proposed)).status).toBe(200)
  const second=await pending()
  // A competing cohort edit invalidates the proposal; an admin may close it but not apply it.
  await raw.learningCohort.update({where:{id:edit.id},data:{revision:{increment:1}}})
  actor=admin
  expect((await decision(2,second.id,'APPROVED')).status).toBe(409)
  expect((await decision(2,second.id,'REJECTED')).status).toBe(200)
  actor=supervisor
  expect((await change(edit.id,2,'proposeAmendment',proposed)).status).toBe(200)
  const third=await pending()
  actor=admin
  const reviews=await Promise.all([decision(2,third.id,'APPROVED'),decision(2,third.id,'APPROVED')])
  expect(reviews.map(r=>r.status).sort()).toEqual([200,409])
  expect(await raw.learningCohort.findUniqueOrThrow({where:{id:edit.id}})).toMatchObject({revision:3,title:'Updated name',minimumStudents:2,maximumStudents:4})
  expect(await raw.auditLog.count({where:{entityId:edit.id,action:'LEARNING_COHORT_AMENDMENT_APPROVED'}})).toBe(1)
  expect(await raw.notification.count({where:{userId:{in:[admin.id,supervisor.id]},title:'اعتماد تعديل الدفعة'}})).toBe(2)
  const view=await (await cohorts.GET(request('learning-cohorts?programId='+programId))).json()
  expect(view.cohorts.find((c:{id:string})=>c.id===edit.id).amendments.map((r:{status:string})=>r.status).sort()).toEqual(['APPROVED','REJECTED','RETURNED'])
  expect(await raw.enrollment.findMany({where:{programId},orderBy:{id:'asc'}})).toEqual(beforeEnrollments)

  // Changed plan version / reassigned supervisor cannot silently reuse a reviewed snapshot.
  actor=supervisor
  expect((await change(edit.id,3,'proposeAmendment',{...proposed,title:'Plan changed'})).status).toBe(200)
  const last=await pending()
  await raw.programLearningPlan.update({where:{programId},data:{revision:{increment:1},supervisorId:outsider.id}})
  expect((await cohorts.GET(request('learning-cohorts?programId='+programId))).status).toBe(404)
  actor=admin
  expect((await decision(3,last.id,'APPROVED')).status).toBe(409)
  expect((await decision(3,last.id,'RETURNED')).status).toBe(200)
  expect((await raw.learningCohort.findUniqueOrThrow({where:{id:edit.id}})).title).toBe('Updated name')

})
