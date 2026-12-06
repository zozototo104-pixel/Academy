import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const parsed=new URL(url);if(parsed.hostname!=='127.0.0.1'||parsed.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='cl-'+crypto.randomUUID()
const user=(name:string,role='SUPERVISOR')=>({id:tag+'-'+name,name,role,email:tag+'-'+name+'@example.test',password:'fixture-only'})
const admin=user('admin','ADMIN'),supervisor=user('supervisor'),lecturer=user('lecturer'),outside=user('outside'),a=user('Alice','STUDENT'),b=user('Bob','STUDENT')
const users=[admin,supervisor,lecturer,outside,a,b],ids=users.map(u=>u.id)
const pid=tag+'-program',other=tag+'-other'
const cid=(n:number)=>tag+'-cohort-'+n
const sid=(n:number)=>tag+'-series-'+n
const lid=(n:number)=>tag+'-session-'+n
let actor=admin
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
const attendance=await import('../../src/app/api/admin/lectures/sessions/[id]/attendance/route')
const {GET,PATCH,POST}=await import('../../src/app/api/learning-lecturers/cohorts/route')
const patch=(input:Record<string,unknown>)=>PATCH(new NextRequest('http://localhost/api/learning-lecturers/cohorts',{method:'PATCH',body:JSON.stringify({programId:pid,cohortId:cid(1),lecturerId:lecturer.id,active:true,revision:0,reason:'Formal allocation',...input})}))
const get=(q:Record<string,string>={})=>GET(new NextRequest('http://localhost/api/learning-lecturers/cohorts?'+new URLSearchParams(q)))
const oldEnabled=process.env.LECTURES_ENABLED,oldPilot=process.env.LECTURES_PILOT_PROGRAM_IDS
beforeAll(async()=>{
  if(!url)return
  process.env.LECTURES_ENABLED='true';delete process.env.LECTURES_PILOT_PROGRAM_IDS
  await raw.user.createMany({data:users})
  await raw.program.createMany({data:[pid,other].map(id=>({id,slug:id,titleAr:id,description:'isolated cohort lecturer test',category:'DIPLOMA'}))})
  await raw.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',startPolicy:'MANUAL',contentPolicy:'PROGRESSIVE',outline:'Test',assessmentPlan:'Existing',status:'APPROVED',approvedAt:new Date()}})
  const active=new Date(Date.now()-3600000)
  for(let n=1;n<=2;n++){
    await raw.learningCohort.create({data:{id:cid(n),programId:pid,title:'Cohort '+n,planRevision:1,startPolicy:'MANUAL',status:'SCHEDULE_APPROVED',scheduledStartAt:active,activatedAt:active}})
    const enrollment=await raw.enrollment.create({data:{programId:pid,userId:n===1?a.id:b.id,status:'ACTIVE'}})
    await raw.learningCohortMember.create({data:{cohortId:cid(n),enrollmentId:enrollment.id}})
  }
  for(let n=0;n<=2;n++){
    await raw.lectureSeries.create({data:{id:sid(n),programId:pid,cohortId:n?cid(n):null,supervisorId:supervisor.id,createdById:admin.id,title:'Series '+n,durationMin:60}})
    await raw.lectureSession.create({data:{id:lid(n),seriesId:sid(n),title:'Lecture '+n,startsAt:active,endsAt:new Date(),provider:'OTHER',meetingUrl:'https://example.test/never-expose',meetingPasscode:'never-expose'}})
  }
  await raw.lectureAttendance.createMany({data:[{sessionId:lid(1),userId:a.id,status:'PRESENT'},{sessionId:lid(1),userId:b.id,status:'ABSENT'}]})
})
afterAll(async()=>{
  if(url){
    await raw.auditLog.deleteMany({where:{actorId:{in:ids}}})
    await raw.notification.deleteMany({where:{userId:{in:ids}}})
    await raw.learningCohortAmendment.deleteMany({where:{cohort:{programId:pid}}})
    await raw.learningCohortLecturerAssignment.deleteMany({where:{cohort:{programId:pid}}})
    await raw.lectureSeries.deleteMany({where:{programId:pid}})
    await raw.learningCohort.deleteMany({where:{programId:pid}})
    await raw.programLearningPlan.deleteMany({where:{programId:pid}})
    await raw.enrollment.deleteMany({where:{programId:pid}})
    await raw.program.deleteMany({where:{id:{in:[pid,other]}}})
    await raw.user.deleteMany({where:{id:{in:ids}}})
  }
  await raw.$disconnect()
  if(oldEnabled===undefined)delete process.env.LECTURES_ENABLED;else process.env.LECTURES_ENABLED=oldEnabled
  if(oldPilot===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=oldPilot
})

;(url?test:test.skip)('cohort lecturer can only read their assigned cohort schedule and roster until revoked',async()=>{
  actor=lecturer
  expect((await get({cohortId:cid(1)})).status).toBe(404)
  expect((await patch({})).status).toBe(403)
  actor=admin
  expect((await patch({reason:'  '})).status).toBe(400)
  expect((await patch({programId:other})).status).toBe(404)
  expect((await patch({lecturerId:a.id})).status).toBe(400)
  const race=await Promise.all([patch({}),patch({})])
  expect(race.map(r=>r.status).sort()).toEqual([200,409])
  expect(await raw.learningLecturerAssignment.count({where:{lecturerId:lecturer.id}})).toBe(0)
  actor=supervisor
  expect((await get({programId:pid})).status).toBe(200)
  actor=lecturer
  expect((await get({programId:pid})).status).toBe(404)
  expect((await (await get()).json()).own.map((r:{id:string})=>r.id)).toEqual([cid(1)])
  const lectures=await get({cohortId:cid(1)})
  expect(lectures.headers.get('cache-control')).toContain('no-store')
  expect((await lectures.json()).sessions.map((s:{title:string})=>s.title)).toEqual(['Lecture 1'])
  expect((await get({cohortId:cid(2)})).status).toBe(404)
  expect((await get({cohortId:cid(1),sessionId:lid(0)})).status).toBe(404)
  expect((await get({cohortId:cid(1),sessionId:lid(2)})).status).toBe(404)
  const roster=await (await get({cohortId:cid(1),sessionId:lid(1)})).json()
  expect(roster).toEqual({session:{id:lid(1),title:'Lecture 1'},students:[{name:'Alice',status:'PRESENT'}]})
  expect((await attendance.PATCH(new NextRequest('http://localhost/api/attendance',{method:'PATCH',body:JSON.stringify({userId:a.id,status:'ABSENT'})}),{params:Promise.resolve({id:lid(1)})})).status).toBe(403)
  process.env.LECTURES_PILOT_PROGRAM_IDS=other
  expect((await get({cohortId:cid(1),sessionId:lid(1)})).status).toBe(404)
  delete process.env.LECTURES_PILOT_PROGRAM_IDS
  actor=outside
  expect((await get({cohortId:cid(1),sessionId:lid(1)})).status).toBe(404)
  actor=b
  expect((await get({cohortId:cid(1),sessionId:lid(1)})).status).toBe(403)
  actor=admin
  expect((await patch({lecturerId:outside.id})).status).toBe(200)
  const rosterForBoth = () => get({cohortId:cid(1),sessionId:lid(1)})
  for (const assigned of [lecturer, outside]) {
    actor = assigned
    expect((await rosterForBoth()).status).toBe(200)
  }
  actor = admin
  expect((await patch({active:false,revision:0})).status).toBe(409)
  expect((await patch({active:false,revision:1,reason:'End of assignment'})).status).toBe(200)
  actor=lecturer
  expect((await (await get()).json()).own).toEqual([])
  expect((await get({cohortId:cid(1),sessionId:lid(1)})).status).toBe(404)
  actor = outside
  expect((await rosterForBoth()).status).toBe(200)
  actor = admin
  expect((await patch({lecturerId:outside.id,active:false,revision:1})).status).toBe(200)
  actor = outside
  expect((await rosterForBoth()).status).toBe(404)
  const audit=await raw.auditLog.findMany({where:{entityId:cid(1)},orderBy:{createdAt:'asc'}})
  expect(audit.map(row=>row.action)).toEqual(['LEARNING_COHORT_LECTURER_ASSIGNED','LEARNING_COHORT_LECTURER_ASSIGNED','LEARNING_COHORT_LECTURER_REVOKED','LEARNING_COHORT_LECTURER_REVOKED'])
  expect(JSON.parse(audit[2].details!).reason).toBe('End of assignment')
  expect(await raw.lectureAttendance.count({where:{sessionId:lid(1)}})).toBe(2)
})

const proposals=(changes:Record<string,unknown>)=>POST(new NextRequest('http://localhost/api/learning-lecturers/cohorts',{method:'POST',body:JSON.stringify({cohortId:cid(2),programId:pid,cohortRevision:1,planRevision:1,reason:'Formal proposal',...changes})}))
const propose=()=>proposals({action:'propose',lecturerId:lecturer.id})
const decide=(proposalId:string,decision:'APPROVED'|'REJECTED'|'RETURNED')=>proposals({action:'decide',proposalId,decision,reason:'Formal decision'})
const cohortRoute=await import('../../src/app/api/learning-cohorts/route')
;(url?test:test.skip)('lecturer recommendation is scoped, visible, explicitly decided and cannot mutate title or program privileges',async()=>{
  actor=outside
  expect((await propose()).status).toBe(404)
  actor=admin
  expect((await propose()).status).toBe(403)
  actor=supervisor
  expect((await proposals({action:'propose',lecturerId:lecturer.id,programId:other})).status).toBe(404)
  expect((await proposals({action:'propose',lecturerId:a.id})).status).toBe(400)
  expect((await proposals({action:'propose',lecturerId:supervisor.id})).status).toBe(400)
  const res=await propose();expect(res.status).toBe(201);const {proposalId}=await res.json()
  expect((await propose()).status).toBe(409)
  expect(await raw.learningCohortLecturerAssignment.count({where:{cohortId:cid(2)}})).toBe(0)
  const view=await (await get({programId:pid})).json()
  const pending=view.cohorts.find((c:{id:string})=>c.id===cid(2))
  expect(pending.lecturerProposals[0]).toMatchObject({id:proposalId,lecturerName:lecturer.name,status:'PENDING',reason:'Formal proposal'})
  expect(view.candidates.some((c:{id:string})=>c.id===lecturer.id)).toBe(true)
  expect((await decide(proposalId,'APPROVED')).status).toBe(403)
  actor=admin
  const generic=await cohortRoute.PATCH(new NextRequest('http://localhost/api/learning-cohorts',{method:'PATCH',body:JSON.stringify({action:'decideAmendment',cohortId:cid(2),amendmentId:proposalId,revision:1,decision:'APPROVED',reason:'Wrong form'})}))
  expect(generic.status).toBe(404)
  expect((await proposals({action:'decide',decision:'APPROVED',proposalId,cohortId:cid(1)})).status).toBe(404)
  expect((await decide(proposalId,'RETURNED')).status).toBe(200)
  expect(await raw.learningCohortLecturerAssignment.count({where:{cohortId:cid(2)}})).toBe(0)
  expect(await raw.learningCohortAmendment.findUnique({where:{id:proposalId}})).toMatchObject({status:'RETURNED',decisionReason:'Formal decision',decidedById:admin.id,pendingSlot:null})
  actor=supervisor
  const second=await (await propose()).json()
  actor=admin
  const race=await Promise.all([decide(second.proposalId,'APPROVED'),decide(second.proposalId,'APPROVED')])
  expect(race.map(r=>r.status).sort()).toEqual([200,409])
  expect(await raw.learningCohortLecturerAssignment.findMany({where:{cohortId:cid(2)}})).toMatchObject([{lecturerId:lecturer.id,active:true,revision:1}])
  expect(await raw.learningLecturerAssignment.count({where:{lecturerId:lecturer.id}})).toBe(0)
  expect(await raw.learningCohort.findUnique({where:{id:cid(2)}})).toMatchObject({title:'Cohort 2',revision:1})
  expect(await raw.auditLog.count({where:{entityId:cid(2),action:'LEARNING_COHORT_LECTURER_PROPOSAL_APPROVED'}})).toBe(1)
})

;(url?test:test.skip)('approval rechecks lecturer, assignment revision, proposer and reviewed plan/cohort; closing stale suggestions is safe',async()=>{
  await raw.learningCohort.create({data:{id:cid(3),programId:pid,title:'Independent stale proposal cohort',planRevision:1,startPolicy:'MANUAL'}})
  const localPropose=()=>proposals({action:'propose',lecturerId:lecturer.id,cohortId:cid(3)})
  const localDecide=(proposalId:string,decision:'APPROVED'|'REJECTED')=>proposals({action:'decide',proposalId,decision,cohortId:cid(3)})
  actor=supervisor
  const res=await localPropose();expect(res.status).toBe(201);const {proposalId}=await res.json()
  actor=admin
  await raw.user.update({where:{id:lecturer.id},data:{status:'INACTIVE'}})
  expect((await localDecide(proposalId,'APPROVED')).status).toBe(400)
  await raw.user.update({where:{id:lecturer.id},data:{status:'ACTIVE'}})
  await raw.programLearningPlan.update({where:{programId:pid},data:{supervisorId:outside.id}})
  expect((await localDecide(proposalId,'APPROVED')).status).toBe(409)
  await raw.programLearningPlan.update({where:{programId:pid},data:{supervisorId:supervisor.id,revision:2}})
  expect((await localDecide(proposalId,'APPROVED')).status).toBe(409)
  await raw.programLearningPlan.update({where:{programId:pid},data:{revision:1}})
  await raw.learningCohort.update({where:{id:cid(3)},data:{revision:2}})
  expect((await proposals({action:'decide',decision:'APPROVED',proposalId,cohortRevision:2,cohortId:cid(3)})).status).toBe(409)
  await raw.learningCohort.update({where:{id:cid(3)},data:{revision:1}})
  expect((await patch({cohortId:cid(3),active:true,revision:0})).status).toBe(200)
  expect((await patch({cohortId:cid(3),active:false,revision:1})).status).toBe(200)
  expect((await localDecide(proposalId,'APPROVED')).status).toBe(409)
  expect(await raw.learningCohortAmendment.findUnique({where:{id:proposalId}})).toMatchObject({status:'PENDING',decidedAt:null})
  expect((await localDecide(proposalId,'REJECTED')).status).toBe(200)
  expect(await raw.learningCohortLecturerAssignment.findFirst({where:{cohortId:cid(3),lecturerId:lecturer.id}})).toMatchObject({active:false,revision:2})
})
