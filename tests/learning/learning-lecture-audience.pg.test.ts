import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url){const parsed=new URL(url);if(parsed.hostname!=='127.0.0.1'||parsed.pathname!=='/flexible_ci')throw Error('Dedicated local flexible_ci database required')}
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
const tag='lecture-'+crypto.randomUUID()
const pid=tag+'-p',otherPid=tag+'-other'
const admin={id:tag+'-admin',role:'ADMIN',name:'Admin'}
const supervisor={id:tag+'-supervisor',role:'SUPERVISOR',name:'Supervisor'}
const stranger={id:tag+'-stranger',role:'SUPERVISOR',name:'Stranger'}
const students=[1,2,3].map(n=>({id:tag+'-student-'+n,role:'STUDENT',name:'Student '+n}))
const users=[admin,supervisor,stranger,...students],ids=users.map(u=>u.id)
let actor:{id:string;role:string;name:string}=admin
const oldFlag=process.env.LECTURES_ENABLED,oldPilot=process.env.LECTURES_PILOT_PROGRAM_IDS
process.env.LECTURES_ENABLED='true'
delete process.env.LECTURES_PILOT_PROGRAM_IDS
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
mock.module('@/lib/rate-limit',()=>({checkDatabaseRateLimit:async()=>({ok:true})}))
mock.module('@/lib/notify',()=>({audit:async()=>{},notify:async()=>true}))
mock.module('@/lib/mailer',()=>({sendEmail:async()=>true}))
const list=await import('../../src/app/api/my/lectures/route')
const detail=await import('../../src/app/api/my/lectures/[sessionId]/route')
const join=await import('../../src/app/api/my/lectures/[sessionId]/join/route')
const calendar=await import('../../src/app/api/my/lectures/[sessionId]/ics/route')
const next=await import('../../src/app/api/my/lectures/next/route')
const videos=await import('../../src/app/api/my/lecture-videos/route')
const progress=await import('../../src/app/api/my/lecture-videos/[videoId]/progress/route')
const watch=await import('../../src/app/api/my/lecture-videos/[videoId]/watch/route')
const attendance=await import('../../src/app/api/admin/lectures/sessions/[id]/attendance/route')
const scope=await import('../../src/lib/lectures/cohort-audience')
const manage=await import('../../src/lib/lectures/manage')
const supervisorScope=await import('../../src/lib/supervisor-scope')
const request=(path:string,method='GET',body?:unknown)=>new NextRequest('http://localhost/api/'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})})
const cid=(n:number)=>tag+'-cohort-'+n
const sid=(n:number)=>tag+'-series-'+n
const lid=(n:number)=>tag+'-session-'+n
const vid=(n:number)=>tag+'-video-'+n
const params=(sessionId:string)=>({params:Promise.resolve({sessionId})})
const videoParams=(videoId:string)=>({params:Promise.resolve({videoId})})
beforeAll(async()=>{
  if(!url)return
  await raw.user.createMany({data:users.map(u=>({...u,email:u.id+'@example.test',password:'test-only'}))})
  await raw.program.createMany({data:[pid,otherPid].map(id=>({id,slug:id,titleAr:id,description:'isolated lecture test',category:'DIPLOMA'}))})
  await raw.programLearningPlan.create({data:{programId:pid,supervisorId:supervisor.id,teachingMode:'HUMAN_LED',startPolicy:'MANUAL',contentPolicy:'PROGRESSIVE',outline:'Lectures',assessmentPlan:'Existing assessment',status:'APPROVED',approvedAt:new Date()}})
  const now=new Date()
  const old=new Date(now.getTime()-60000)
  for(let n=1;n<=2;n++){
    await raw.learningCohort.create({data:{id:cid(n),programId:pid,title:'Cohort '+n,planRevision:1,startPolicy:'MANUAL',status:'SCHEDULE_APPROVED',scheduledStartAt:old,activatedAt:old}})
  }
  for(let i=0;i<students.length;i++){
    const e=await raw.enrollment.create({data:{userId:students[i].id,programId:pid,status:'ACTIVE'}})
    if(i<2)await raw.learningCohortMember.create({data:{cohortId:cid(i+1),enrollmentId:e.id}})
  }
  for(let n=0;n<=2;n++){
    await raw.lectureSeries.create({data:{id:sid(n),programId:pid,cohortId:n?cid(n):null,supervisorId:supervisor.id,createdById:admin.id,title:'Series '+n,durationMin:60}})
    await raw.lectureSession.create({data:{id:lid(n),seriesId:sid(n),title:'Lecture '+n,startsAt:old,endsAt:new Date(now.getTime()+3600000),provider:'OTHER',meetingUrl:'https://example.test/meeting/'+n}})
    await raw.lectureVideoResource.create({data:{id:vid(n),programId:pid,cohortId:n?cid(n):null,sessionId:lid(n),title:'Video '+n,source:'EXTERNAL',url:'https://example.test/video/'+n,status:'PUBLISHED'}})
  }
})
afterAll(async()=>{
  if(url){
    await raw.lectureVideoResource.deleteMany({where:{programId:pid}})
    await raw.lectureSeries.deleteMany({where:{programId:pid}})
    await raw.learningCohortMember.deleteMany({where:{cohort:{programId:pid}}})
    await raw.learningCohort.deleteMany({where:{programId:pid}})
    await raw.programLearningPlan.deleteMany({where:{programId:pid}})
    await raw.enrollment.deleteMany({where:{programId:pid}})
    await raw.program.deleteMany({where:{id:{in:[pid,otherPid]}}})
    await raw.user.deleteMany({where:{id:{in:ids}}})
  }
  await raw.$disconnect()
  if(oldFlag===undefined)delete process.env.LECTURES_ENABLED;else process.env.LECTURES_ENABLED=oldFlag
  if(oldPilot===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=oldPilot
})
pgTest('cohort audience prevents cross-cohort access to meetings, recordings, attendance and recipients',async()=>{
  actor=students[0]
  const listed=await(await list.GET(request('my/lectures?programId='+pid))).json()
  expect(listed.sessions.map((s:{id:string})=>s.id).sort()).toEqual([lid(0),lid(1)].sort())
  expect((await detail.GET(request('my/lectures'),params(lid(2)))).status).toBe(404)
  expect((await join.POST(request('my/lectures','POST'),params(lid(2)))).status).toBe(404)
  expect((await calendar.GET(request('my/lectures'),params(lid(2)))).status).toBe(404)
  const ownJoin=await join.POST(request('my/lectures','POST'),params(lid(1)))
  expect(ownJoin.status).toBe(200)
  expect((await ownJoin.json()).meetingUrl).toBe('https://example.test/meeting/1')
  const upcoming=(await(await next.GET()).json()).session
  expect([lid(0),lid(1)]).toContain(upcoming.id)
  const recorded=await(await videos.GET(request('my/lecture-videos?programId='+pid))).json()
  expect(recorded.videos.map((v:{id:string})=>v.id).sort()).toEqual([vid(0),vid(1)].sort())
  expect((await watch.POST(request('watch','POST'),videoParams(vid(2)))).status).toBe(404)
  expect((await progress.PUT(request('progress','PUT',{positionSec:10,watchedPercent:10}),videoParams(vid(2)))).status).toBe(404)
  expect((await watch.POST(request('watch','POST'),videoParams(vid(1)))).status).toBe(200)
  actor=students[2]
  expect((await(await list.GET(request('my/lectures?programId='+pid))).json()).sessions.map((s:{id:string})=>s.id)).toEqual([lid(0)])
  actor=supervisor
  expect(await manage.getProgramStudentIds(pid,cid(1))).toEqual([students[0].id])
  expect((await attendance.PATCH(request('attendance','PATCH',{userId:students[1].id,status:'PRESENT'}),{params:Promise.resolve({id:lid(1)})})).status).toBe(400)
  expect((await attendance.PATCH(request('attendance','PATCH',{userId:students[0].id,status:'PRESENT'}),{params:Promise.resolve({id:lid(1)})})).status).toBe(200)
  expect(await scope.canManageCohortAudience(stranger,{programId:pid,cohortId:cid(1)})).toBe(false)
  expect(await scope.canManageCohortAudience(supervisor,{programId:otherPid,cohortId:cid(1)})).toBe(false)
  expect(await scope.resolveVideoAudience(pid,cid(2),lid(1))).toEqual({ok:false})
  expect(await scope.resolveVideoAudience(pid,undefined,lid(1))).toEqual({ok:true,cohortId:cid(1)})
  // A deleted session must not make its recording visible to other cohorts.
  await raw.lectureSession.delete({where:{id:lid(1)}})
  expect((await raw.lectureVideoResource.findUniqueOrThrow({where:{id:vid(1)}})).cohortId).toBe(cid(1))
  actor=students[1]
  expect((await watch.POST(request('watch','POST'),videoParams(vid(1)))).status).toBe(404)
  actor=students[0]
  expect((await watch.POST(request('watch','POST'),videoParams(vid(1)))).status).toBe(200)
  await raw.lectureSeries.delete({where:{id:sid(0)}})
  expect(await manage.canManageProgram(supervisor,pid)).toBe(false)
  expect(await supervisorScope.supervisorProgramIds(supervisor)).toEqual([])
})
