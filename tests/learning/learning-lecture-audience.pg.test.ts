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
const students=[1,2,3,4,5].map(n=>({id:tag+'-student-'+n,role:'STUDENT',name:'Student '+n}))
const users=[admin,supervisor,stranger,...students],ids=users.map(u=>u.id)
let actor:{id:string;role:string;name:string}=admin
const oldFlag=process.env.LECTURES_ENABLED,oldPilot=process.env.LECTURES_PILOT_PROGRAM_IDS,oldCron=process.env.CRON_SECRET
process.env.CRON_SECRET='isolated-lecture-audience-test'
let delivered:{userId:string;type:string;body:string}[]=[]
const observedNotices=new Set<string>()
async function syncDelivered(){
  const rows=await raw.notification.findMany({where:{userId:{in:ids}},select:{id:true,userId:true,type:true,body:true}})
  for(const row of rows){
    if(!observedNotices.has(row.id)){
      observedNotices.add(row.id)
      delivered.push({userId:row.userId,type:row.type,body:row.body})
    }
  }
}
const emails:string[]=[]
const failedEmailRecipients=new Set<string>()
const emailAttempts:string[]=[]
process.env.LECTURES_ENABLED='true'
delete process.env.LECTURES_PILOT_PROGRAM_IDS
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/auth',()=>({requireUser:async()=>actor}))
mock.module('@/lib/rate-limit',()=>({checkDatabaseRateLimit:async()=>({ok:true})}))
mock.module('@/lib/mailer',()=>({
  sendEmail:async(input:{to:string})=>{emails.push(input.to);return true},
  sendEmailDetailed:async(input:{to:string})=>{
    emailAttempts.push(input.to)
    if(failedEmailRecipients.has(input.to))return 'FAILED'
    emails.push(input.to)
    return 'SENT'
  },
  emailTemplate:(title:string,body:string)=>'<p>'+title+'</p><p>'+body+'</p>',
}))
const list=await import('../../src/app/api/my/lectures/route')
const detail=await import('../../src/app/api/my/lectures/[sessionId]/route')
const join=await import('../../src/app/api/my/lectures/[sessionId]/join/route')
const calendar=await import('../../src/app/api/my/lectures/[sessionId]/ics/route')
const next=await import('../../src/app/api/my/lectures/next/route')
const videos=await import('../../src/app/api/my/lecture-videos/route')
const progress=await import('../../src/app/api/my/lecture-videos/[videoId]/progress/route')
const watch=await import('../../src/app/api/my/lecture-videos/[videoId]/watch/route')
const attendance=await import('../../src/app/api/admin/lectures/sessions/[id]/attendance/route')
const seriesRoute=await import('../../src/app/api/admin/lectures/series/route')
const cancel=await import('../../src/app/api/admin/lectures/sessions/[id]/cancel/route')
const postpone=await import('../../src/app/api/admin/lectures/sessions/[id]/postpone/route')
const cron=await import('../../src/app/api/cron/lecture-reminders/route')
const additional=await import('../../src/app/api/admin/lectures/sessions/route')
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
  for(let i=0;i<3;i++){
    const e=await raw.enrollment.create({data:{userId:students[i].id,programId:pid,status:'ACTIVE'}})
    if(i<2)await raw.learningCohortMember.create({data:{cohortId:cid(i+1),enrollmentId:e.id}})
  }
  await raw.learningCohort.create({data:{id:cid(3),programId:pid,title:'Waiting cohort',planRevision:1,startPolicy:'MANUAL',status:'SCHEDULE_APPROVED',scheduledStartAt:now}})
  await raw.admissionApplication.create({data:{id:tag+'-waiting-app',reference:tag+'-waiting-app',fullName:students[3].name,email:students[3].id+'@example.test',phone:'000',country:'TEST',education:'HIGH_SCHOOL',program:pid,programId:pid,userId:students[3].id,status:'AWAITING_TUITION'}})
  await raw.learningWaitingRegistration.create({data:{admissionId:tag+'-waiting-app',programId:pid,userId:students[3].id,cohortId:cid(3)}})
  for(let n=0;n<=3;n++){
    await raw.lectureSeries.create({data:{id:sid(n),programId:pid,cohortId:n?cid(n):null,supervisorId:n===1?stranger.id:supervisor.id,createdById:admin.id,title:'Series '+n,durationMin:60}})
    await raw.lectureSession.create({data:{id:lid(n),seriesId:sid(n),title:'Lecture '+n,startsAt:n===3?new Date(now.getTime()+600000):old,endsAt:new Date(now.getTime()+3600000),provider:'OTHER',meetingUrl:'https://example.test/meeting/'+n}})
    await raw.lectureVideoResource.create({data:{id:vid(n),programId:pid,cohortId:n?cid(n):null,sessionId:lid(n),title:'Video '+n,source:'EXTERNAL',url:'https://example.test/video/'+n,status:'PUBLISHED'}})
  }
})
afterAll(async()=>{
  if(url){
    await raw.auditLog.deleteMany({where:{actorId:{in:ids}}})
    await raw.lectureVideoResource.deleteMany({where:{programId:pid}})
    await raw.lectureSeries.deleteMany({where:{programId:pid}})
    await raw.learningWaitingRegistration.deleteMany({where:{programId:pid}})
    await raw.admissionApplication.deleteMany({where:{programId:pid}})
    await raw.learningCohortMember.deleteMany({where:{cohort:{programId:pid}}})
    await raw.learningCohort.deleteMany({where:{programId:pid}})
    await raw.programLearningPlan.deleteMany({where:{programId:pid}})
    await raw.enrollment.deleteMany({where:{programId:pid}})
    await raw.program.deleteMany({where:{id:{in:[pid,otherPid]}}})
    await raw.user.deleteMany({where:{id:{in:ids}}})
  }
  await raw.$disconnect()
  if(oldCron===undefined)delete process.env.CRON_SECRET;else process.env.CRON_SECRET=oldCron
  if(oldFlag===undefined)delete process.env.LECTURES_ENABLED;else process.env.LECTURES_ENABLED=oldFlag
  if(oldPilot===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=oldPilot
})
pgTest('AI supervisor schedule follows the same activated cohort audience as student lectures',async()=>{
  const {buildScheduleContextBlock}=await import('../../src/lib/supervisor-ai')
  const first=await buildScheduleContextBlock(students[0].id)
  expect(first).toContain('Lecture 0')
  expect(first).toContain('Lecture 1')
  expect(first).not.toContain('Lecture 2')
  expect(first).not.toContain('Lecture 3')
  expect(first).not.toContain('https://example.test/meeting/')
  const second=await buildScheduleContextBlock(students[1].id)
  expect(second).toContain('Lecture 0')
  expect(second).toContain('Lecture 2')
  expect(second).not.toContain('Lecture 1')
  const classic=await buildScheduleContextBlock(students[2].id)
  expect(classic).toContain('Lecture 0')
  expect(classic).not.toContain('Lecture 1')
  expect(classic).not.toContain('Lecture 2')
  expect(await buildScheduleContextBlock(students[3].id)).toBe('')
  const enrollment=await raw.enrollment.findUniqueOrThrow({where:{userId_programId:{userId:students[0].id,programId:pid}}})
  const membership=await raw.learningCohortMember.findFirstOrThrow({where:{cohortId:cid(1),enrollmentId:enrollment.id}})
  try{
    await raw.learningCohortMember.updateMany({where:{cohortId:cid(1),enrollmentId:enrollment.id},data:{releasedAt:new Date()}})
    const released=await buildScheduleContextBlock(students[0].id)
    expect(released).toContain('Lecture 0')
    expect(released).not.toContain('Lecture 1')
  }finally{
    await raw.learningCohortMember.updateMany({where:{cohortId:cid(1),enrollmentId:enrollment.id},data:{releasedAt:membership.releasedAt}})
  }
})
pgTest('admin cannot create or edit a mislabeled Zoom lecture with unusable credentials',async()=>{
  const edit=await import('../../src/app/api/admin/lectures/sessions/[id]/route')
  actor=admin
  const original=await raw.lectureSession.findUniqueOrThrow({where:{id:lid(1)}})
  const before=await raw.lectureSession.count({where:{seriesId:sid(1)}})
  const starts=new Date(Date.now()+86400000)
  const payload={seriesId:sid(1),startDate:starts.toISOString().slice(0,10),timeOfDay:starts.toISOString().slice(11,16),provider:'OTHER'}
  const patch=(data:Record<string,unknown>)=>edit.PATCH(request('admin/lectures/sessions/'+lid(1),'PATCH',data),{params:Promise.resolve({id:lid(1)})})
  try{
    for(const meetingUrl of ['https://zoom.us/pricing','https://zoom.us/j/12345678901?pwd=encrypted-test-token']){
      const created=await additional.POST(request('admin/lectures/sessions','POST',{...payload,meetingUrl}))
      expect(created.status).toBe(400)
      expect(await raw.lectureSession.count({where:{seriesId:sid(1)}})).toBe(before)
      const changed=await patch({provider:'OTHER',meetingUrl,meetingPasscode:null})
      expect(changed.status).toBe(400)
      expect(await raw.lectureSession.findUniqueOrThrow({where:{id:lid(1)}})).toEqual(original)
    }
    const valid=await patch({provider:'OTHER',meetingUrl:'https://zoom.us/j/12345678901?pwd=encrypted-test-token',meetingPasscode:'test-passcode'})
    expect(valid.status).toBe(200)
    expect((await raw.lectureSession.findUniqueOrThrow({where:{id:lid(1)}})).meetingPasscode).toBe('test-passcode')
    expect((await patch({meetingPasscode:null})).status).toBe(400)
    expect((await raw.lectureSession.findUniqueOrThrow({where:{id:lid(1)}})).meetingPasscode).toBe('test-passcode')
    expect((await patch({provider:'OTHER',meetingUrl:'https://example.test/meeting/1',meetingPasscode:null})).status).toBe(200)
  }finally{
    await raw.lectureSession.update({where:{id:lid(1)},data:{provider:original.provider,meetingUrl:original.meetingUrl,meetingPasscode:original.meetingPasscode}})
    actor=admin
  }
})
pgTest('Zoom student join requires embedded credentials and does not record an unavailable join',async()=>{
  const sdkId=process.env.ZOOM_MEETING_SDK_CLIENT_ID
  const sdkSecret=process.env.ZOOM_MEETING_SDK_CLIENT_SECRET
  const where={sessionId:lid(1),userId:students[0].id}
  const clientRequest=()=>request('my/lectures?view=client','POST')
  actor=students[0]
  try{
    expect((await join.POST(clientRequest(),params(lid(1)))).status).toBe(400)
    expect(await raw.lectureAttendance.count({where})).toBe(0)
    await raw.lectureSession.update({where:{id:lid(1)},data:{provider:'ZOOM',meetingUrl:'https://zoom.us/j/12345678901',meetingPasscode:'test-passcode'}})
    delete process.env.ZOOM_MEETING_SDK_CLIENT_ID
    delete process.env.ZOOM_MEETING_SDK_CLIENT_SECRET
    const missing=await join.POST(request('my/lectures','POST'),params(lid(1)))
    expect(missing.status).toBe(503)
    const missingBody=await missing.json()
    expect(missingBody.code).toBe('ZOOM_EMBED_UNAVAILABLE')
    expect(missingBody.meetingUrl).toBeUndefined()
    expect(await raw.lectureAttendance.count({where})).toBe(0)
    process.env.ZOOM_MEETING_SDK_CLIENT_ID='isolated-test-id'
    process.env.ZOOM_MEETING_SDK_CLIENT_SECRET='isolated-test-secret'
    await raw.lectureSession.update({where:{id:lid(1)},data:{meetingUrl:'https://zoom.us/pricing'}})
    expect((await join.POST(request('my/lectures','POST'),params(lid(1)))).status).toBe(503)
    expect(await raw.lectureAttendance.count({where})).toBe(0)
    await raw.lectureSession.update({where:{id:lid(1)},data:{meetingUrl:'https://notzoom.us/j/12345678901'}})
    expect((await join.POST(request('my/lectures','POST'),params(lid(1)))).status).toBe(503)
    await raw.lectureSession.update({where:{id:lid(1)},data:{meetingUrl:'https://zoom.us/j/12345678901?pwd=encrypted-test-token',meetingPasscode:null}})
    const missingPasscode=await join.POST(request('my/lectures','POST'),params(lid(1)))
    expect(missingPasscode.status).toBe(409)
    const missingPasscodeBody=await missingPasscode.json()
    expect(missingPasscodeBody.code).toBe('ZOOM_PASSCODE_REQUIRED')
    expect(missingPasscodeBody.meetingUrl).toBeUndefined()
    expect(await raw.lectureAttendance.count({where})).toBe(0)
    await raw.lectureSession.update({where:{id:lid(1)},data:{meetingPasscode:'test-passcode'}})
    const joined=await join.POST(request('my/lectures','POST'),params(lid(1)))
    expect(joined.status).toBe(200)
    const body=await joined.json()
    expect(body.zoomSdk.meetingNumber).toBe('12345678901')
    expect(body.zoomSdk.password).toBe('test-passcode')
    expect(body.zoomSdk.signature.split('.')).toHaveLength(3)
    expect(JSON.parse(Buffer.from(body.zoomSdk.signature.split('.')[1],'base64url').toString()).role).toBe(0)
    expect(JSON.stringify(body)).not.toContain('isolated-test-secret')
    expect((await raw.lectureAttendance.findFirst({where}))?.status).toBe('JOINED')
    await raw.lectureAttendance.deleteMany({where})
    await raw.lectureSession.update({where:{id:lid(1)},data:{provider:'OTHER',meetingPasscode:null}})
    const mislabeled=await join.POST(request('my/lectures','POST'),params(lid(1)))
    expect(mislabeled.status).toBe(409)
    expect((await mislabeled.json()).code).toBe('ZOOM_PASSCODE_REQUIRED')
    expect(await raw.lectureAttendance.count({where})).toBe(0)
    await raw.lectureSession.update({where:{id:lid(1)},data:{meetingPasscode:'test-passcode'}})
    delete process.env.ZOOM_MEETING_SDK_CLIENT_SECRET
    const unavailable=await join.POST(request('my/lectures','POST'),params(lid(1)))
    expect(unavailable.status).toBe(503)
    expect((await unavailable.json()).meetingUrl).toBeUndefined()
    expect(await raw.lectureAttendance.count({where})).toBe(0)
    process.env.ZOOM_MEETING_SDK_CLIENT_SECRET='isolated-test-secret'
    const embedded=await join.POST(request('my/lectures','POST'),params(lid(1)))
    expect(embedded.status).toBe(200)
    expect((await embedded.json()).zoomSdk.meetingNumber).toBe('12345678901')
    expect(await raw.lectureAttendance.count({where})).toBe(1)
    const projected=(await (await detail.GET(request('my/lectures'),params(lid(1)))).json()).session
    expect(projected.zoomInAcademy).toBe(true)
    expect(projected.meetingUrl).toBeUndefined()
    expect(projected.meetingPasscode).toBeUndefined()
    const mobile=await join.POST(clientRequest(),params(lid(1)))
    expect(mobile.status).toBe(200)
    expect(mobile.headers.get('cache-control')).toBe('private, no-store')
    const mobileBody=await mobile.json()
    expect(Object.keys(mobileBody)).toEqual(['zoomSdk'])
    expect(mobileBody.zoomSdk.meetingNumber).toBe('12345678901')
    expect(await raw.lectureAttendance.count({where})).toBe(1)
    await raw.lectureAttendance.update({where:{sessionId_userId:where},data:{status:'PRESENT',confirmedAt:new Date(),confirmedById:admin.id}})
    expect((await join.POST(clientRequest(),params(lid(1)))).status).toBe(200)
    expect((await raw.lectureAttendance.findFirst({where}))?.status).toBe('PRESENT')
    actor=students[1]
    expect((await join.POST(clientRequest(),params(lid(1)))).status).toBe(404)
    expect(await raw.lectureAttendance.count({where:{sessionId:lid(1),userId:students[1].id}})).toBe(0)
  }finally{
    await raw.lectureAttendance.deleteMany({where})
    await raw.lectureSession.update({where:{id:lid(1)},data:{provider:'OTHER',meetingUrl:'https://example.test/meeting/1',meetingPasscode:null}})
    if(sdkId===undefined)delete process.env.ZOOM_MEETING_SDK_CLIENT_ID;else process.env.ZOOM_MEETING_SDK_CLIENT_ID=sdkId
    if(sdkSecret===undefined)delete process.env.ZOOM_MEETING_SDK_CLIENT_SECRET;else process.env.ZOOM_MEETING_SDK_CLIENT_SECRET=sdkSecret
    actor=admin
  }
})
pgTest('student lecture attendance is personal, distinguishes an attempt from confirmed presence or absence, and never infers absence',async()=>{
  const sessionId=lid(0), own=students[0], peer=students[1], confirmedAt=new Date()
  const my=async()=>{
    const res=await list.GET(request('my/lectures?programId='+pid)); expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const {sessions}=await res.json()
    const fromList=sessions.find((s:{id:string})=>s.id===sessionId)
    const resDetail=await detail.GET(request('my/lectures'),params(sessionId));expect(resDetail.status).toBe(200)
    expect(resDetail.headers.get('cache-control')).toBe('private, no-store')
    const {session}=await resDetail.json()
    expect(session.myAttendance).toEqual(fromList.myAttendance)
    expect(session.attendances).toBeUndefined()
    expect(fromList.attendances).toBeUndefined()
    return fromList.myAttendance
  }
  try{
    actor=own
    await raw.lectureAttendance.create({data:{sessionId,userId:peer.id,status:'ABSENT',confirmedAt,confirmedById:admin.id}})
    expect(await my()).toBeNull()
    await raw.lectureAttendance.create({data:{sessionId,userId:own.id,status:'JOINED'}})
    expect(await my()).toBe('JOINED')
    const key={sessionId_userId:{sessionId,userId:own.id}}
    await raw.lectureAttendance.update({where:key,data:{status:'PRESENT'}})
    expect(await my()).toBeNull()
    await raw.lectureAttendance.update({where:key,data:{confirmedAt,confirmedById:admin.id}})
    expect(await my()).toBe('PRESENT')
    actor=peer; expect(await my()).toBe('ABSENT')
  }finally{
    await raw.lectureAttendance.deleteMany({where:{sessionId,userId:{in:[own.id,peer.id]}}})
    actor=admin
  }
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
  expect((await progress.PUT(request('progress','PUT',{positionSec:10,watchedPercent:10}),videoParams(vid(1)))).status).toBe(200)
  actor=students[1]
  expect((await(await list.GET(request('my/lectures?programId='+pid))).json()).sessions.map((s:{id:string})=>s.id).sort()).toEqual([lid(0),lid(2)].sort())
  expect((await join.POST(request('my/lectures','POST'),params(lid(1)))).status).toBe(404)
  actor=students[2]
  expect((await(await list.GET(request('my/lectures?programId='+pid))).json()).sessions.map((s:{id:string})=>s.id)).toEqual([lid(0)])
  for(const user of [students[3],students[4]]){
    actor=user
    expect((await list.GET(request('my/lectures?programId='+pid))).status).toBe(404)
    expect((await join.POST(request('my/lectures','POST'),params(lid(3)))).status).toBe(404)
    expect((await calendar.GET(request('my/lectures'),params(lid(1)))).status).toBe(404)
    expect((await watch.POST(request('watch','POST'),videoParams(vid(1)))).status).toBe(404)
    expect((await progress.PUT(request('progress','PUT',{positionSec:10,watchedPercent:10}),videoParams(vid(1)))).status).toBe(404)
  }
  expect(await raw.lectureWatchProgress.count({where:{videoId:vid(1),userId:{in:students.slice(3).map(s=>s.id)}}})).toBe(0)
  actor=stranger
  expect((await attendance.GET(request('attendance'),{params:Promise.resolve({id:lid(2)})})).status).toBe(403)
  const ownRoster=await attendance.GET(request('attendance'),{params:Promise.resolve({id:lid(1)})})
  expect((await ownRoster.json()).enrolledStudents.map((s:{id:string})=>s.id)).toEqual([students[0].id])
  expect(await manage.canManageProgram(stranger,pid)).toBe(false)
  expect(await supervisorScope.supervisorProgramIds(stranger)).toEqual([])
  const start=new Date(Date.now()+3600000)
  const payload={programId:pid,title:'Unauthorised series',timezone:'UTC',durationMin:60,startDate:start.toISOString().slice(0,10),timeOfDay:start.toISOString().slice(11,16)}
  expect((await seriesRoute.POST(request('admin/lectures/series','POST',payload))).status).toBe(403)
  expect((await seriesRoute.POST(request('admin/lectures/series','POST',{...payload,cohortId:cid(2)}))).status).toBe(403)
  expect(await manage.getProgramStudentIds(pid,cid(1))).toEqual([students[0].id])
  expect((await attendance.PATCH(request('attendance','PATCH',{userId:students[1].id,status:'PRESENT'}),{params:Promise.resolve({id:lid(1)})})).status).toBe(400)
  expect((await attendance.PATCH(request('attendance','PATCH',{userId:students[0].id,status:'PRESENT'}),{params:Promise.resolve({id:lid(1)})})).status).toBe(200)
  expect(await scope.canManageCohortAudience(stranger,{programId:pid,cohortId:cid(1)})).toBe(false)
  actor=supervisor
  expect(await scope.canManageCohortAudience(supervisor,{programId:otherPid,cohortId:cid(1)})).toBe(false)
  expect(await scope.resolveVideoAudience(pid,cid(2),lid(1))).toEqual({ok:false})
  expect(await scope.resolveVideoAudience(pid,undefined,lid(1))).toEqual({ok:true,cohortId:cid(1)})
  // Pre-launch reminders must not be consumed with no recipient.
  const cronRequest=()=>new NextRequest('http://localhost/api/cron/lecture-reminders',{headers:{authorization:'Bearer isolated-lecture-audience-test'}})
  await syncDelivered()
  delivered.length=0;emails.length=0
  process.env.LECTURES_PILOT_PROGRAM_IDS=pid
  const unauthorized=await cron.GET(new NextRequest('http://localhost/api/cron/lecture-reminders'))
  expect(unauthorized.status).toBe(401)
  await syncDelivered()
  expect(delivered).toHaveLength(0)
  expect(emails).toHaveLength(0)
  // Force one recipient's platform write and email to fail. Keep the
  // remaining real PostgreSQL writes intact. The dispatcher must retry only
  // the failed recipient, and neither claim nor count this session as sent.
  const failingId=students[0].id
  const failingEmail=failingId+'@example.test'
  const failedKey='lecture-reminder:'+lid(1)+':BEFORE_15M:'+failingId
  const {dispatchOutboxBatch}=await import('../../src/lib/outbox')
  const faultClient={
    notificationOutbox:raw.notificationOutbox,notificationOutboxRecipient:raw.notificationOutboxRecipient,user:raw.user,
    lectureSession:raw.lectureSession,enrollment:raw.enrollment,
    $transaction:(run:(tx:any)=>Promise<any>)=>raw.$transaction(async tx=>{
      const notification=new Proxy(tx.notification,{get(target,prop,receiver){
        if(prop!=='createMany')return Reflect.get(target,prop,receiver)
        return async(args:any)=>{
          if(args.data.some((n:any)=>n.userId===failingId))throw Error('isolated platform delivery failure')
          return target.createMany(args)
        }
      }})
      return run(new Proxy(tx,{get(target,prop,receiver){return prop==='notification'?notification:Reflect.get(target,prop,receiver)}}))
    }),
  }
  // Seed a queued event to exercise rollback of a real outbox transaction.
  const event=await raw.notificationOutbox.create({data:{idempotencyKey:failedKey,kind:'LECTURE_REMINDER_15M',recipientUserId:failingId,title:'محاضرتك تبدأ قريبًا',body:'Lecture 1'}})
  failedEmailRecipients.add(failingEmail)
  const failure=await dispatchOutboxBatch(faultClient,1,[event.id])
  expect(failure.platformSent).toBe(0)
  expect(failure.emailsSent).toBe(0)
  expect(failure.errors).toBeGreaterThan(0)
  expect(await raw.notificationOutbox.findUniqueOrThrow({where:{id:event.id}})).toMatchObject({status:'PENDING',emailStatus:'FAILED',sentAt:null})
  expect((await raw.lectureSession.findUniqueOrThrow({where:{id:lid(1)}})).reminder15mSentAt).toBeNull()
  expect(await raw.notification.count({where:{userId:failingId,type:'LECTURE_REMINDER_15M'}})).toBe(0)
  failedEmailRecipients.delete(failingEmail)
  const firstRun=await cron.GET(cronRequest())
  expect(firstRun.status).toBe(200)
  expect((await firstRun.json()).sent15m).toBe(3)
  await syncDelivered()
  expect(delivered.every(n=>n.type==='LECTURE_REMINDER_15M')).toBe(true)
  expect(emails.slice().sort()).toEqual([students[0],students[0],students[1],students[1],students[2]].map(s=>s.id+'@example.test').sort())
  expect((await raw.lectureSession.findUniqueOrThrow({where:{id:lid(3)}})).reminder15mSentAt).toBeNull()
  expect(delivered.some(n=>n.body.includes('Lecture 3'))).toBe(false)
  expect(delivered.filter(n=>n.body.includes('Lecture 1')).map(n=>n.userId)).toEqual([students[0].id])
  expect(delivered.filter(n=>n.body.includes('Lecture 2')).map(n=>n.userId)).toEqual([students[1].id])
  expect(delivered.filter(n=>n.body.includes('Lecture 0')).map(n=>n.userId).sort()).toEqual(students.slice(0,3).map(s=>s.id).sort())
  const beforeRepeat=delivered.length
  const beforeEmails=emails.length
  const repeat=await cron.GET(cronRequest())
  expect(repeat.status).toBe(200)
  expect(await repeat.json()).toEqual({ok:true,sent24h:0,sent15m:0})
  await syncDelivered()
  expect(delivered.length).toBe(beforeRepeat)
  expect(emails.length).toBe(beforeEmails)
  actor=supervisor
  const earlier=new Date(Date.now()-3600000)
  expect((await additional.POST(request('admin/lectures/sessions','POST',{seriesId:sid(3),startDate:earlier.toISOString().slice(0,10),timeOfDay:earlier.toISOString().slice(11,16)}))).status).toBe(400)
  expect((await postpone.POST(request('postpone','POST',{startsAt:earlier.toISOString()}),{params:Promise.resolve({id:lid(3)})})).status).toBe(400)
  delivered.length=0;emails.length=0
  actor=stranger
  const targetDates=[start,new Date(start.getTime()+60000)]
  const beforePostpone=await raw.lectureSession.count({where:{seriesId:sid(1)}})
  const postponeTo=(startsAt:Date)=>postpone.POST(request('postpone','POST',{startsAt:startsAt.toISOString()}),{params:Promise.resolve({id:lid(1)})})
  const results=await Promise.all(targetDates.map(postponeTo))
  expect(results.map(r=>r.status).sort((a,b)=>a-b)).toEqual([200,409])
  const winner=results[0].status===200?0:1
  const {session:replacementRow}=await results[winner].json()
  const replacement=replacementRow.id
  expect(replacementRow.startsAt).toBe(targetDates[winner].toISOString())
  expect(await raw.lectureSession.count({where:{seriesId:sid(1)}})).toBe(beforePostpone+1)
  expect((await raw.lectureSession.findUniqueOrThrow({where:{id:lid(1)}})).status).toBe('RESCHEDULED')
  expect((await postponeTo(targetDates[1-winner])).status).toBe(409)
  await syncDelivered()
  expect(delivered.map(n=>n.userId)).toEqual([students[0].id])
  expect(emails).toEqual([students[0].id+'@example.test'])
  actor=students[0]
  expect((await calendar.GET(request('my/lectures'),params(lid(1)))).status).toBe(409)
  const newCalendar=await calendar.GET(request('my/lectures'),params(replacement))
  expect(newCalendar.status).toBe(200)
  expect(newCalendar.headers.get('cache-control')).toContain('no-store')
  expect(await newCalendar.text()).toContain('UID:lecture-'+replacement+'@aact.academy')
  actor=stranger
  delivered.length=0;emails.length=0
  const cancelReplacement=()=>cancel.POST(request('cancel','POST'),{params:Promise.resolve({id:replacement})})
  const cancellations=await Promise.all([cancelReplacement(),cancelReplacement()])
  const cancellationStatuses=cancellations.map(r=>r.status).sort((a,b)=>a-b)
  expect(cancellationStatuses[0]).toBe(200)
  // A request that arrives after the first transaction sees an already-cancelled row.
  expect([400,409]).toContain(cancellationStatuses[1])
  const successfulCancellation=cancellations.find(r=>r.status===200)
  expect((await successfulCancellation?.json())?.session).toMatchObject({id:replacement,status:'CANCELLED'})
  expect((await cancelReplacement()).status).toBe(400)
  await syncDelivered()
  expect(delivered.filter(n=>n.type==='LECTURE_CANCELLED').map(n=>n.userId)).toEqual([students[0].id])
  expect(delivered).toHaveLength(1)
  expect(emails).toEqual([students[0].id+'@example.test'])
  actor=students[0]
  expect((await calendar.GET(request('my/lectures'),params(replacement))).status).toBe(409)
  actor=stranger
  expect((await cancel.POST(request('cancel','POST'),{params:Promise.resolve({id:lid(2)})})).status).toBe(403)
  await syncDelivered()
  expect(delivered).toHaveLength(1)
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


pgTest('lecture cron drains more than 25 recipients and only retries the missing channel after confirmation',async()=>{
  const roster=Array.from({length:29},(_,i)=>tag+'-large-'+i)
  const seriesId=tag+'-large-series',sessionId=tag+'-large-session'
  const email=(id:string)=>id+'@example.test'
  const eligible=roster.slice(0,28),late=roster[28]
  const retry=email(eligible[0]),withdrawn=email(eligible[1])
  const old=process.env.LECTURES_PILOT_PROGRAM_IDS
  process.env.LECTURES_PILOT_PROGRAM_IDS=otherPid
  const run=()=>cron.GET(new NextRequest('http://localhost/api/cron/lecture-reminders',{headers:{authorization:'Bearer isolated-lecture-audience-test'}}))
  const eventWhere={idempotencyKey:{startsWith:'lecture-reminder:'+sessionId+':'}}
  const noticeWhere={userId:{in:roster},type:'LECTURE_REMINDER_24H'}
  try{
    await raw.user.createMany({data:roster.map(id=>({id,name:id,email:email(id),password:'test-only',role:'STUDENT'}))})
    await raw.enrollment.createMany({data:eligible.map(userId=>({userId,programId:otherPid,status:'ACTIVE'}))})
    await raw.lectureSeries.create({data:{id:seriesId,programId:otherPid,supervisorId:supervisor.id,createdById:admin.id,title:'Large QA class',durationMin:60}})
    await raw.lectureSession.create({data:{id:sessionId,seriesId,title:'Large QA lecture',startsAt:new Date(Date.now()+10*3600000),endsAt:new Date(Date.now()+11*3600000),provider:'OTHER'}})
    failedEmailRecipients.add(retry);failedEmailRecipients.add(withdrawn)
    const first=await run()
    expect(first.status).toBe(503)
    expect((await first.json()).sent24h).toBe(1)
    const confirmed=(await raw.lectureSession.findUniqueOrThrow({where:{id:sessionId}})).reminder24hSentAt
    expect(confirmed).not.toBeNull()
    expect(await raw.notification.count({where:noticeWhere})).toBe(eligible.length)
    expect(await raw.notificationOutbox.count({where:{...eventWhere,status:'SENT',emailStatus:'FAILED'}})).toBe(2)
    expect(emails.filter(e=>eligible.map(email).includes(e)).sort()).toEqual(eligible.slice(2).map(email).sort())
    await raw.enrollment.deleteMany({where:{userId:eligible[1],programId:otherPid}})
    await raw.enrollment.create({data:{userId:late,programId:otherPid,status:'ACTIVE'}})
    failedEmailRecipients.delete(retry);failedEmailRecipients.delete(withdrawn)
    const concurrent=await Promise.all([run(),run()])
    for(const result of concurrent){expect(result.status).toBe(200);expect((await result.json()).sent24h).toBe(0)}
    expect((await raw.lectureSession.findUniqueOrThrow({where:{id:sessionId}})).reminder24hSentAt).toEqual(confirmed)
    expect(await raw.notification.count({where:noticeWhere})).toBe(eligible.length)
    expect(await raw.notificationOutbox.count({where:eventWhere})).toBe(eligible.length)
    expect(emails.filter(e=>roster.map(email).includes(e)).sort()).toEqual(eligible.filter(id=>id!==eligible[1]).map(email).sort())
    expect(emailAttempts.filter(e=>e===retry)).toHaveLength(2)
    expect(emailAttempts.filter(e=>e===withdrawn)).toHaveLength(1)
    expect(emailAttempts).not.toContain(email(late))
  }finally{
    failedEmailRecipients.delete(retry);failedEmailRecipients.delete(withdrawn)
    if(old===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=old
    await raw.notificationOutbox.deleteMany({where:eventWhere})
    await raw.lectureSeries.deleteMany({where:{id:seriesId}})
    await raw.enrollment.deleteMany({where:{userId:{in:roster},programId:otherPid}})
    await raw.user.deleteMany({where:{id:{in:roster}}})
  }
},90_000)

pgTest('deadline leaves events recoverable; cancelled, superseded or expired reminders never send on recovery',async()=>{
  const {dispatchOutboxBatch}=await import('../../src/lib/outbox')
  const seriesId=tag+'-recovery-series',recipient=students[2].id
  const old=process.env.LECTURES_PILOT_PROGRAM_IDS
  process.env.LECTURES_PILOT_PROGRAM_IDS=pid
  const labels=['cancelled','superseded','expired','unchanged'] as const
  const sessionId=(label:string)=>tag+'-recovery-'+label
  const key=(label:string)=>'lecture-reminder:'+sessionId(label)+':BEFORE_15M:'+recipient
  const filter={idempotencyKey:{in:labels.map(key)}}
  const before=await raw.notification.count({where:{userId:recipient,type:'LECTURE_REMINDER_15M'}})
  const attemptsBefore=emailAttempts.filter(e=>e===recipient+'@example.test').length
  try{
    await raw.lectureSeries.create({data:{id:seriesId,programId:pid,createdById:admin.id,supervisorId:supervisor.id,title:'Recoverable QA reminders',durationMin:60}})
    await raw.lectureSession.createMany({data:labels.map((label,index)=>({id:sessionId(label),seriesId,title:label,startsAt:new Date(Date.now()+60000+index*1000),endsAt:new Date(Date.now()+3600000),provider:'OTHER'}))})
    await raw.notificationOutbox.createMany({data:labels.map(label=>({idempotencyKey:key(label),kind:'LECTURE_REMINDER_15M',recipientUserId:recipient,title:label,body:label}))})
    const rows=await raw.notificationOutbox.findMany({where:filter,select:{id:true}})
    const ids=rows.map(r=>r.id)
    expect(await dispatchOutboxBatch(raw,ids.length,ids,Date.now()-100)).toEqual({platformSent:0,emailsSent:0,emailsFailed:0,errors:0})
    expect(await raw.notificationOutbox.count({where:{...filter,status:'PENDING',emailStatus:'PENDING',emailAttempts:0}})).toBe(4)
    await raw.lectureSession.update({where:{id:sessionId('cancelled')},data:{status:'CANCELLED'}})
    await raw.lectureSession.update({where:{id:sessionId('superseded')},data:{status:'RESCHEDULED'}})
    await raw.lectureSession.update({where:{id:sessionId('expired')},data:{startsAt:new Date(Date.now()-12*60000)}})
    expect(await dispatchOutboxBatch(raw,ids.length,ids)).toEqual({platformSent:1,emailsSent:1,emailsFailed:0,errors:0})
    expect(await raw.notificationOutbox.count({where:{...filter,status:'SKIPPED',emailStatus:'SKIPPED'}})).toBe(3)
    expect(await raw.notificationOutbox.findUniqueOrThrow({where:{idempotencyKey:key('unchanged')}})).toMatchObject({status:'SENT',emailStatus:'SENT'})
    expect(await raw.notification.count({where:{userId:recipient,type:'LECTURE_REMINDER_15M'}})).toBe(before+1)
    expect(emailAttempts.filter(e=>e===recipient+'@example.test')).toHaveLength(attemptsBefore+1)
  }finally{
    if(old===undefined)delete process.env.LECTURES_PILOT_PROGRAM_IDS;else process.env.LECTURES_PILOT_PROGRAM_IDS=old
    await raw.notificationOutbox.deleteMany({where:filter})
    await raw.lectureSeries.deleteMany({where:{id:seriesId}})
  }
})


pgTest('ended cohort lecture with no linked evidence asks staff to review without counting absence',async()=>{
  const {recordLectureEvidenceReview}=await import('../../src/lib/learning-lecture-evidence-alerts')
  const cohort=await raw.learningCohort.findUniqueOrThrow({where:{id:cid(1)}})
  const start=new Date(cohort.activatedAt!.getTime()+60_000)
  const end=new Date(start.getTime()+30_000)
  const now=new Date(end.getTime()+60_000)
  const from=start
  const cases=[1,2,3,4,5,6,7,8,9,10].map(n=>tag+'-evidence-'+n)
  const kind='LEARNING_LECTURE_EVIDENCE_MISSING'
  const observed={type:kind,body:{contains:tag+' evidence'}}
  const prefix='learning-lecture-evidence:'+tag+'-evidence-'
  const scoped=tag+'-evidence-scope', waiting=tag+'-evidence-waiting', unscoped=tag+'-evidence-public'
  try{
    // Other tests edit and delete their lecture series. This fixture owns its three audiences.
    await raw.lectureSeries.createMany({data:[[scoped,cid(1)],[waiting,cid(3)],[unscoped,null]].map(([id,cohortId])=>({
      id:id!,cohortId,programId:pid,supervisorId:stranger.id,createdById:admin.id,title:'Evidence scope',durationMin:30,
    }))})
    await raw.lectureSession.createMany({data:cases.map((id,i)=>({
      id, title:tag+' evidence '+i, seriesId:i===5?waiting:i===8?unscoped:scoped,
      startsAt:i===9?new Date(start.getTime()-120_000):start,
      endsAt:i===6?new Date(now.getTime()+60_000):end,
      status:i===1?'RESCHEDULED':i===2?'CANCELLED':'SCHEDULED',
      deliveryMode:i===3?'RECORDED_ONLY':'EXTERNAL_LINK',
      meetingUrl:'https://example.test/lecture-evidence',
    }))})
    await raw.lectureAttendance.create({data:{sessionId:cases[4],userId:students[0].id,status:'PRESENT',confirmedAt:now}})
    await raw.lectureVideoResource.create({data:{
      id:tag+'-evidence-video',programId:pid,cohortId:cid(1),sessionId:cases[7],
      title:'Existing linked recording',source:'EXTERNAL',url:'https://example.test/existing-video',status:'DRAFT',
    }})
    const save=(id:string,lower=from)=>raw.$transaction(tx=>recordLectureEvidenceReview(tx,id,lower,now))
    for(const id of cases.slice(1))expect(await save(id)).toBe(0)
    expect(await save(cases[0],new Date(end.getTime()+1))).toBe(0)
    const outcomes=await Promise.all([save(cases[0]),save(cases[0])])
    expect(outcomes.filter(Boolean)).toHaveLength(1)
    expect(await save(cases[0])).toBe(0)
    const staff=await raw.notification.findMany({where:{...observed,userId:{in:ids}},select:{userId:true,body:true}})
    expect(staff.map(row=>row.userId).sort()).toEqual([admin.id,supervisor.id].sort())
    expect(staff.every(row=>row.body.includes('لا يحدد إن كانت المحاضرة انعقدت'))).toBe(true)
    expect(await raw.lectureAttendance.count({where:{sessionId:cases[0]}})).toBe(0)
    expect((await raw.lectureSession.findUniqueOrThrow({where:{id:cases[0]}})).status).toBe('SCHEDULED')
    const persisted=await raw.notificationOutbox.findMany({where:{idempotencyKey:{startsWith:prefix}}})
    expect(persisted.length).toBeGreaterThanOrEqual(2)
    expect(persisted.every(row=>row.emailStatus==='SKIPPED'&&row.status==='SENT')).toBe(true)
  }finally{
    await raw.notification.deleteMany({where:observed})
    await raw.notificationOutbox.deleteMany({where:{idempotencyKey:{startsWith:prefix}}})
    await raw.lectureVideoResource.deleteMany({where:{id:tag+'-evidence-video'}})
    await raw.lectureSession.deleteMany({where:{id:{in:cases}}})
    await raw.lectureSeries.deleteMany({where:{id:{in:[scoped,waiting,unscoped]}}})
  }
})


pgTest('lecture reminder scan crosses a full page at a tied session time without notifying disabled programs', async () => {
  const prefix = tag + '-paging-'
  const disabled = prefix + 'disabled', enabled = prefix + 'enabled'
  const due = prefix + 'z-due', notDue = prefix + 'z-not-due'
  const studentId = prefix + 'student', email = studentId + '@example.test'
  const now = Date.now(), at = (ms: number) => new Date(now + ms)
  const pilot = process.env.LECTURES_PILOT_PROGRAM_IDS
  process.env.LECTURES_PILOT_PROGRAM_IDS = otherPid
  try {
    await raw.user.create({ data: { id: studentId, name: 'QA paging student', email, password: 'test-only', role: 'STUDENT' } })
    await raw.enrollment.create({ data: { userId: studentId, programId: otherPid, status: 'ACTIVE' } })
    await raw.lectureSeries.createMany({ data: [
      { id: disabled, programId: pid, createdById: admin.id, supervisorId: supervisor.id, title: 'Disabled QA series', durationMin: 60 },
      { id: enabled, programId: otherPid, createdById: admin.id, supervisorId: supervisor.id, title: 'Enabled QA series', durationMin: 60 },
    ] })
    const tiedStart = at(5 * 60_000)
    await raw.lectureSession.createMany({ data: [
      ...Array.from({ length: 51 }, (_, i) => ({ id: prefix + 'a-' + String(i).padStart(2, '0'), seriesId: disabled,
        title: 'Disabled QA lecture', startsAt: tiedStart, endsAt: at(65 * 60_000), provider: 'OTHER' as const })),
      { id: due, seriesId: enabled, title: 'QA target due', startsAt: tiedStart, endsAt: at(65 * 60_000), provider: 'OTHER' as const },
      { id: notDue, seriesId: enabled, title: 'QA target outside both windows', startsAt: at(35 * 60_000), endsAt: at(95 * 60_000), provider: 'OTHER' as const },
    ] })
    const run = () => cron.GET(new NextRequest('http://localhost/api/cron/lecture-reminders', {
      headers: { authorization: 'Bearer isolated-lecture-audience-test' },
    }))
    const events = { idempotencyKey: { startsWith: 'lecture-reminder:' + prefix } }
    const callsBefore = emailAttempts.filter(value => value === email).length
    expect((await run()).status).toBe(200)
    expect(await raw.notificationOutbox.findMany({ where: events, select: { idempotencyKey: true } })).toEqual([
      { idempotencyKey: 'lecture-reminder:' + due + ':BEFORE_15M:' + studentId },
    ])
    expect((await raw.lectureSession.findUniqueOrThrow({ where: { id: due } })).reminder15mSentAt).not.toBeNull()
    expect((await raw.lectureSession.findUniqueOrThrow({ where: { id: notDue } })).reminder15mSentAt).toBeNull()
    expect((await run()).status).toBe(200)
    expect(emailAttempts.filter(value => value === email)).toHaveLength(callsBefore + 1)
    expect(await raw.notificationOutbox.count({ where: events })).toBe(1)
  } finally {
    if (pilot === undefined) delete process.env.LECTURES_PILOT_PROGRAM_IDS
    else process.env.LECTURES_PILOT_PROGRAM_IDS = pilot
    await raw.notificationOutbox.deleteMany({ where: { idempotencyKey: { startsWith: 'lecture-reminder:' + prefix } } })
    await raw.notification.deleteMany({ where: { userId: studentId } })
    await raw.lectureSeries.deleteMany({ where: { id: { in: [disabled, enabled] } } })
    await raw.enrollment.deleteMany({ where: { userId: studentId } })
    await raw.user.deleteMany({ where: { id: studentId } })
  }
}, 30_000)

pgTest('a cohort lecture linked to one unit leaves the blended program’s sibling self-study available', async () => {
  const key = tag + '-blended-unit-'
  const taught = key + 'taught', selfStudy = key + 'self-study', other = key + 'other-program'
  const title = key + 'lecture'
  const content = [{ heading: 'Self-study', body: 'An existing study unit, independent of the lecture.' }]
  const starts = new Date(Date.now() + 3_600_000)
  const payload = {
    programId: pid, cohortId: cid(1), title, timezone: 'UTC', durationMin: 60,
    startDate: starts.toISOString().slice(0, 10), timeOfDay: starts.toISOString().slice(11, 16),
    provider: 'OTHER',
  }
  const seriesFilter = { programId: pid, title }
  const unit = await import('../../src/app/api/unit/route')
  try {
    actor = admin
    await raw.programLearningPlan.update({ where: { programId: pid }, data: { teachingMode: 'HYBRID' } })
    await raw.unit.createMany({ data: [
      { id: taught, programId: pid, order: 1, title: 'Lecture unit', status: 'APPROVED', content: '[]' },
      { id: selfStudy, programId: pid, order: 2, title: 'Self-study unit', status: 'APPROVED', content: JSON.stringify(content) },
      { id: other, programId: otherPid, order: 1, title: 'Other program unit', status: 'APPROVED', content: '[]' },
    ] })
    const create = (unitId: string) => seriesRoute.POST(request('admin/lectures/series', 'POST', { ...payload, unitId }))
    expect((await create(other)).status).toBe(400)
    expect(await raw.lectureSeries.count({ where: seriesFilter })).toBe(0)
    const created = await create(taught)
    expect(created.status).toBe(201)
    const { series } = await created.json()
    expect(series).toMatchObject({ unitId: taught, cohortId: cid(1) })
    for (const [index, student] of students.slice(0, 2).entries()) {
      actor = student
      const response = await list.GET(request('my/lectures?programId=' + pid))
      expect(response.status).toBe(200)
      const { sessions } = await response.json()
      const linked = sessions.filter((session: { seriesId: string }) => session.seriesId === series.id)
      if (index === 0) {
        expect(linked).toHaveLength(1)
        expect(linked[0].unitId).toBe(taught)
      } else {
        expect(linked).toHaveLength(0)
      }
      expect(sessions.some((session: { unitId: string | null }) => session.unitId === selfStudy)).toBe(false)
      const read = await unit.GET(request('unit?id=' + selfStudy))
      expect(read.status).toBe(200)
      expect((await read.json()).unit).toMatchObject({ id: selfStudy, content })
    }
  } finally {
    actor = admin
    await raw.notification.deleteMany({ where: { userId: { in: ids }, body: { contains: title } } })
    await raw.lectureSeries.deleteMany({ where: seriesFilter })
    await raw.unit.deleteMany({ where: { id: { in: [taught, selfStudy, other] } } })
    await raw.programLearningPlan.update({ where: { programId: pid }, data: { teachingMode: 'HUMAN_LED' } })
  }
})
