import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'

const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const target=new URL(url);if(target.hostname!=='127.0.0.1'||target.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='cl-schedule-'+crypto.randomUUID()
const user=(name:string,role:string)=>({id:tag+'-'+name,name,role,status:'ACTIVE',email:tag+'-'+name+'@example.test',password:'fixture-only'})
const admin=user('admin','ADMIN'),supervisor=user('supervisor','SUPERVISOR'),lecturer=user('lecturer','SUPERVISOR'),student=user('student','STUDENT')
const users=[admin,supervisor,lecturer,student],programId=tag+'-program',cohortId=tag+'-cohort',siblingId=tag+'-sibling'
const seriesId=(id:string)=>id+'-series'
const serial=(n:number)=>String(n).padStart(3,'0')
const future=(n:number)=>tag+'-future-'+serial(n),history=(n:number)=>tag+'-history-'+serial(n),live=tag+'-live'
const hour=3600000
const now=Date.now(),asDate=(hours:number)=>new Date(now+hours*hour)
const oldEnabled=process.env.LECTURES_ENABLED,oldPilot=process.env.LECTURES_PILOT_PROGRAM_IDS
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>lecturer}))
const {GET}=await import('../../src/app/api/learning-lecturers/cohorts/route')
const get=(q:Record<string,string>)=>GET(new NextRequest('http://localhost/api/learning-lecturers/cohorts?'+new URLSearchParams({cohortId,...q})))

beforeAll(async()=>{
  if(!url)return
  process.env.LECTURES_ENABLED='true';delete process.env.LECTURES_PILOT_PROGRAM_IDS
  await raw.user.createMany({data:users})
  await raw.program.create({data:{id:programId,slug:programId,titleAr:'جدول المحاضر',description:'isolated lecturer schedule',category:'DIPLOMA'}})
  await raw.programLearningPlan.create({data:{programId,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',startPolicy:'MANUAL',contentPolicy:'PROGRESSIVE',outline:'Test',assessmentPlan:'Existing',status:'APPROVED',approvedAt:asDate(-60)}})
  for(const id of [cohortId,siblingId]){
    await raw.learningCohort.create({data:{id,programId,title:id,planRevision:1,startPolicy:'MANUAL',status:'SCHEDULE_APPROVED',scheduledStartAt:asDate(-48),activatedAt:asDate(-48)}})
    await raw.lectureSeries.create({data:{id:seriesId(id),programId,cohortId:id,supervisorId:supervisor.id,createdById:admin.id,title:id,durationMin:60}})
  }
  await raw.learningCohortLecturerAssignment.create({data:{cohortId,lecturerId:lecturer.id}})
  const enrollment=await raw.enrollment.create({data:{programId,userId:student.id,status:'ACTIVE'}})
  await raw.learningCohortMember.create({data:{cohortId,enrollmentId:enrollment.id}})
  const defaults={provider:'OTHER' as const,seriesId:seriesId(cohortId),meetingUrl:'https://example.test/not-returned',meetingPasscode:'not-returned'}
  await raw.lectureSession.createMany({data:[
    ...Array.from({length:101},(_,n)=>({...defaults,id:future(n),title:'Future '+n,startsAt:asDate(2+Math.floor(n/30)),endsAt:asDate(3+Math.floor(n/30))})),
    ...Array.from({length:31},(_,n)=>({...defaults,id:history(n),title:'History '+n,startsAt:asDate(-2-Math.floor(n/30)),endsAt:asDate(-1-Math.floor(n/30)),status:n===1?'RESCHEDULED' as const:'ENDED' as const})),
    {...defaults,id:live,title:'Now',startsAt:asDate(-0.5),endsAt:asDate(0.5),status:'LIVE'},
    {...defaults,seriesId:seriesId(siblingId),id:tag+'-sibling-session',title:'Sibling',startsAt:asDate(1),endsAt:asDate(2)},
  ]})
  await raw.lectureAttendance.create({data:{sessionId:history(30),userId:student.id,status:'PRESENT'}})
})
afterAll(async()=>{
  if(url){
    await raw.learningCohortLecturerAssignment.deleteMany({where:{cohortId}})
    await raw.lectureSeries.deleteMany({where:{programId}})
    await raw.learningCohort.deleteMany({where:{programId}})
    await raw.programLearningPlan.deleteMany({where:{programId}})
    await raw.enrollment.deleteMany({where:{programId}})
    await raw.program.deleteMany({where:{id:programId}})
    await raw.user.deleteMany({where:{id:{in:users.map(u=>u.id)}}})
  }
  await raw.$disconnect()
  if(oldEnabled===undefined)delete process.env.LECTURES_ENABLED;else process.env.LECTURES_ENABLED=oldEnabled
  if(oldPilot===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=oldPilot
})

type Row={id:string;status:string}
type Page={sessions:Row[];next:string|null}
async function allPages(query:Record<string,string>){
  let next:string|null=null
  const sessions:Row[]=[]
  for(let i=0;i<10;i++){
    const res=await get({...query,...(next?{after:next}:{})})
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body:Page=await res.json()
    expect(JSON.stringify(body)).not.toContain('not-returned')
    sessions.push(...body.sessions)
    next=body.next
    if(!next)return sessions
  }
  throw Error('Continuation did not finish')
}

;(url?test:test.skip)('assigned lecturer can reach every upcoming and historical session with stable tie-breaking',async()=>{
  const nearest:Page=await (await get({view:'upcoming'})).json()
  expect(nearest.sessions.slice(0,2).map(s=>s.id)).toEqual([live,future(0)])
  expect(nearest.sessions).toHaveLength(25)
  expect(nearest.next).toBeString()
  const upcoming=await allPages({view:'upcoming'})
  expect(upcoming.map(s=>s.id)).toEqual([live,...Array.from({length:101},(_,n)=>future(n))])
  const past=await allPages({view:'history'})
  expect(past.map(s=>s.id)).toEqual(Array.from({length:31},(_,n)=>history(n)))
  expect(past.slice(0,2).map(s=>s.status)).toEqual(['ENDED','RESCHEDULED'])
  expect((await allPages({})).map(s=>s.id).sort()).toEqual([...upcoming,...past].map(s=>s.id).sort())
  const roster=await (await get({sessionId:past.at(-1)!.id})).json()
  expect(roster.students).toEqual([{name:student.name,status:'PRESENT'}])
  expect((await get({cohortId:siblingId,view:'upcoming'})).status).toBe(404)
  expect((await get({view:'history',after:nearest.next!})).status).toBe(400)
  expect((await get({view:'upcoming',after:'invalid'})).status).toBe(400)
  await raw.learningCohortLecturerAssignment.update({where:{cohortId_lecturerId:{cohortId,lecturerId:lecturer.id}},data:{active:false}})
  expect((await get({view:'upcoming',after:nearest.next!})).status).toBe(404)
})
