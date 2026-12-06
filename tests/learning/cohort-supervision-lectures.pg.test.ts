import { afterAll,beforeAll,expect,mock,test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const u=new URL(url);if(u.hostname!=='127.0.0.1'||u.pathname!=='/flexible_ci')throw Error('Requires disposable localhost flexible_ci')}
const db=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const pg=url?test:test.skip
const tag='csl-'+crypto.randomUUID(),pid=tag+'-p',otherPid=tag+'-q',c=tag+'-c',sibling=tag+'-b'
const user=(name:string,role='SUPERVISOR')=>({id:tag+name,name,role})
const supervisor=user('assigned'),owner=user('owner'),lecturer=user('lecturer')
const learners=['present','absent','joined','unconfirmed','noRow','released','expired','sibling'].map(n=>user(n,'STUDENT'))
const users=[supervisor,owner,lecturer,...learners]
const id=(n:string)=>tag+'-'+n
const sessions={future:id('future'),history:id('history'),cancelled:id('cancelled'),sibling:id('other-session'),global:id('global-session'),wrongProgram:id('mismatch-session')}
const past=new Date(Date.now()-86400000),older=new Date(Date.now()-172800000),future=new Date(Date.now()+86400000)
let actor=supervisor
const oldEnabled=process.env.LECTURES_ENABLED,oldPilot=process.env.LECTURES_PILOT_PROGRAM_IDS
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
mock.module('@/lib/db',()=>({db}))
const route=await import('../../src/app/api/learning-cohorts/supervision/route')
const read=(cohortId=c,cursor?:string)=>route.GET(new NextRequest('http://localhost/?'+new URLSearchParams({cohortId,view:'lectures',...(cursor?{cursor}:{})})))

beforeAll(async()=>{
  if(!url)return
  process.env.LECTURES_ENABLED='true';process.env.LECTURES_PILOT_PROGRAM_IDS=pid
  await db.user.createMany({data:users.map(u=>({...u,email:u.id+'@aact.test',password:'fixture-only'}))})
  await db.program.createMany({data:[pid,otherPid].map(p=>({id:p,slug:p,titleAr:'Test',description:'Test program',category:'DIPLOMA',maxStudyDays:90}))})
  await db.programLearningPlan.create({data:{programId:pid,supervisorId:owner.id,startPolicy:'MANUAL'}})
  await db.learningCohort.createMany({data:[c,sibling].map(group=>({id:group,programId:pid,title:group,planRevision:1,startPolicy:'MANUAL',status:'SCHEDULE_APPROVED',scheduledStartAt:older,activatedAt:past}))})
  await db.learningCohortSupervision.create({data:{cohortId:c,supervisorId:supervisor.id}})
  await db.learningCohortLecturerAssignment.create({data:{cohortId:c,lecturerId:lecturer.id}})
  await db.enrollment.createMany({data:learners.map((u,i)=>({id:id('en'+i),programId:pid,userId:u.id,...(u.name==='expired'?{createdAt:new Date(Date.now()-200*86400000)}:{})}))})
  await db.learningCohortMember.createMany({data:learners.map((u,i)=>({cohortId:u.name==='sibling'?sibling:c,enrollmentId:id('en'+i),...(u.name==='released'?{releasedAt:past}:{})}))})
  await db.lectureSeries.createMany({data:[
    {id:id('series'),programId:pid,cohortId:c},
    {id:id('series-sibling'),programId:pid,cohortId:sibling},
    {id:id('series-global'),programId:pid,cohortId:null},
    {id:id('series-wrong-program'),programId:otherPid,cohortId:c},
  ].map(s=>({...s,supervisorId:owner.id,createdById:owner.id,title:'Fixtures',durationMin:60}))})
  await db.lectureSession.createMany({data:[
    {id:sessions.future,seriesId:id('series'),startsAt:future,endsAt:future},
    {id:sessions.history,seriesId:id('series'),startsAt:older,endsAt:past},
    {id:sessions.cancelled,seriesId:id('series'),startsAt:past,endsAt:past,status:'CANCELLED' as const},
    {id:sessions.sibling,seriesId:id('series-sibling'),startsAt:future,endsAt:future},
    {id:sessions.global,seriesId:id('series-global'),startsAt:future,endsAt:future},
    {id:sessions.wrongProgram,seriesId:id('series-wrong-program'),startsAt:future,endsAt:future},
    ...Array.from({length:27},(_,i)=>({id:id('tie-'+String(i).padStart(2,'0')),seriesId:id('series'),startsAt:older,endsAt:past})),
  ].map(s=>({...s,title:s.id,description:'excluded private details',meetingUrl:'https://example.test/conference',meetingPasscode:'excluded-passcode'}))})
  await db.lectureAttendance.createMany({data:learners.flatMap((u,i)=>i===4?[]:[{
    sessionId:sessions.history,userId:u.id,status:i===2?'JOINED' as const:i===1?'ABSENT' as const:'PRESENT' as const,confirmedAt:i===2||i===3?null:past,
  }])})
})
afterAll(async()=>{
  if(url){
    await db.lectureSeries.deleteMany({where:{programId:{in:[pid,otherPid]}}})
    await db.learningCohortLecturerAssignment.deleteMany({where:{cohortId:c}})
    await db.learningCohortSupervision.deleteMany({where:{cohortId:c}})
    await db.learningCohortMember.deleteMany({where:{cohortId:{in:[c,sibling]}}})
    await db.enrollment.deleteMany({where:{programId:pid}})
    await db.learningCohort.deleteMany({where:{programId:pid}})
    await db.programLearningPlan.deleteMany({where:{programId:pid}})
    await db.program.deleteMany({where:{id:{in:[pid,otherPid]}}})
    await db.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await db.$disconnect()
  if(oldEnabled===undefined)delete process.env.LECTURES_ENABLED;else process.env.LECTURES_ENABLED=oldEnabled
  if(oldPilot===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=oldPilot
})

pg('assigned cohort lecture dates and confirmed aggregate are isolated and cursor pages never include siblings',async()=>{
  const response=await read()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const first=await response.json(),second=await (await read(c,first.next)).json()
  expect(first.rows).toHaveLength(25);expect(second.rows).toHaveLength(5);expect(second.next).toBeNull()
  const rows=[...first.rows,...second.rows],ids=rows.map(r=>r.id)
  expect(new Set(ids).size).toBe(rows.length)
  expect(ids).not.toContain(sessions.sibling);expect(ids).not.toContain(sessions.global);expect(ids).not.toContain(sessions.wrongProgram)
  expect(rows.find(r=>r.id===sessions.history)).toEqual({id:sessions.history,title:sessions.history,startsAt:older.toISOString(),endsAt:past.toISOString(),status:'ENDED',
    attendance:{eligible:5,present:1,absent:1,joined:1}})
  expect(rows.find(r=>r.id===sessions.future)).toMatchObject({status:'SCHEDULED',attendance:null})
  expect(rows.find(r=>r.id===sessions.cancelled)).toMatchObject({status:'CANCELLED',attendance:null})
  expect(JSON.stringify(rows)).not.toMatch(/meeting|passcode|example\.test|private details/)
  expect((await read(sibling)).status).toBe(404)
  expect((await read(sibling,first.next)).status).toBe(400)
  expect((await read(c,'invalid')).status).toBe(400)
  actor=lecturer;expect((await read()).status).toBe(404)
  actor=owner;expect((await read()).status).toBe(404) // this view is for the separate assignment, legacy routes unchanged
  actor=learners[0];expect((await read()).status).toBe(403)
  actor=supervisor
  await db.learningCohort.update({where:{id:c},data:{activatedAt:null}})
  expect((await (await read()).json()).rows.find((r:{id:string})=>r.id===sessions.history).attendance).toBeNull()
  process.env.LECTURES_PILOT_PROGRAM_IDS=otherPid;expect((await read()).status).toBe(404)
  process.env.LECTURES_PILOT_PROGRAM_IDS=pid
  await db.learningCohortSupervision.update({where:{cohortId:c},data:{supervisorId:null}})
  expect((await read()).status).toBe(404)
},30000)
