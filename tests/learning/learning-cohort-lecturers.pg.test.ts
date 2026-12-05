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
const {GET,PATCH}=await import('../../src/app/api/learning-lecturers/cohorts/route')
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
    await raw.learningCohortLecturerAssignment.deleteMany({where:{lecturerId:lecturer.id}})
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
  expect((await patch({active:false,revision:0})).status).toBe(409)
  expect((await patch({active:false,revision:1,reason:'End of assignment'})).status).toBe(200)
  actor=lecturer
  expect((await (await get()).json()).own).toEqual([])
  expect((await get({cohortId:cid(1),sessionId:lid(1)})).status).toBe(404)
  const audit=await raw.auditLog.findMany({where:{entityId:cid(1)},orderBy:{createdAt:'asc'}})
  expect(audit.map(row=>row.action)).toEqual(['LEARNING_COHORT_LECTURER_ASSIGNED','LEARNING_COHORT_LECTURER_REVOKED'])
  expect(JSON.parse(audit[1].details!).reason).toBe('End of assignment')
  expect(await raw.lectureAttendance.count({where:{sessionId:lid(1)}})).toBe(2)
})
