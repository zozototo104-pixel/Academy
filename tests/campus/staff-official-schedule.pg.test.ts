import {afterAll,beforeAll,expect,mock,test} from 'bun:test'
import {PrismaClient} from '@prisma/client'
import {NextRequest} from 'next/server'

const url=process.env.CAMPUS_STAFF_ACCEPTANCE_DB
const parsed=url?new URL(url):null
if(url&&(parsed?.protocol!=='postgresql:'||parsed.hostname!=='127.0.0.1'||parsed.port!=='55493'||parsed.pathname!=='/academy_campus_staff'||parsed.search||parsed.hash||process.env.DATABASE_URL!==url||process.env.DIRECT_URL!==url))throw Error('Disposable campus staff PostgreSQL only')
if(process.env.CAMPUS_STAFF_ACCEPTANCE_REQUIRED==='1'&&!url)throw Error('Dedicated staff acceptance database required')
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/academy_campus_staff'}}})
const pgTest=url?test:test.skip
const tag='staff-qa-'+crypto.randomUUID()
let actorId=''
let afterRead:{model:string;method:string;matches?:(args:unknown[])=>boolean;run:()=>Promise<unknown>}|undefined
const db=new Proxy(raw,{
 get(target,key){
  const member=Reflect.get(target,key,target)
  if(['lectureSession','adminMeetingInvite','admissionApplication'].includes(String(key)))return new Proxy(member,{
   get(model,operation){
    const fn=Reflect.get(model,operation,model)
    if(typeof fn!=='function')return fn
    return async(...args:unknown[])=>{
     const result=await fn.apply(model,args)
     const hook=afterRead
     if(hook&&hook.model===key&&hook.method===operation&&(!hook.matches||hook.matches(args))){afterRead=undefined;await hook.run()}
     return result
    }
   },
  })
  return typeof member==='function'?member.bind(target):member
 },
})
mock.module('@/lib/db',()=>({db}))
const original=await import('@/lib/auth')
const current=async()=>{const user=await raw.user.findUnique({where:{id:actorId}});return user?.status==='ACTIVE'?user:null}
mock.module('@/lib/auth',()=>({...original,getCurrentUser:current,getSessionUserForStatus:async()=>raw.user.findUnique({where:{id:actorId}}),requireUser:async()=>{const user=await current();if(!user)throw Error('UNAUTHORIZED');return user}}))
const students=await import('@/app/api/supervisor/students/route')
const staffLectures=await import('@/app/api/admin/lectures/sessions/list/route')
const studentLectures=await import('@/app/api/my/lectures/route')
const myMeetings=await import('@/app/api/my/meetings/route')
const nextLecture=await import('@/app/api/my/lectures/next/route')
const lectureDetail=await import('@/app/api/my/lectures/[sessionId]/route')
const lectureCalendar=await import('@/app/api/my/lectures/[sessionId]/ics/route')
const request=(path:string)=>new NextRequest('http://127.0.0.1'+path)
const ids=(body:any,key:string)=>Array.isArray(body[key])?body[key].map((r:any)=>r.id):[]
const student=tag+'-student',foreign=tag+'-foreign',old=tag+'-old',replacement=tag+'-new',admin=tag+'-admin',p=tag+'-program',otherP=tag+'-other-program'
const oldA=tag+'-old-a',newA=tag+'-new-a',otherA=tag+'-other-a',series=tag+'-series',lesson=tag+'-lesson',alternate=tag+'-alternate',meeting=tag+'-meeting',invite=tag+'-invite'
let starts:Date,ends:Date,enrollmentId:string
const hour=3600000
const app=(id:string,userId:string,programId:string,supervisorId:string,supervisorAt:Date)=>({id,reference:id,userId,programId,supervisorId,supervisorAt,status:'SUPERVISOR_ASSIGNED',supervisionMode:'HUMAN',fullName:'QA '+userId,email:userId+'@example.invalid',phone:'000',country:'TEST',education:'BACHELOR',program:'برنامج تجريبي'})
beforeAll(async()=>{
 if(!url)return
 expect((await raw.$queryRaw<{name:string}[]>`SELECT current_database() AS name`)[0]?.name).toBe('academy_campus_staff')
 if(await raw.user.count({where:{NOT:{email:{endsWith:'@example.invalid'}}}}))throw Error('Synthetic records only')
 await raw.user.createMany({data:[student,foreign,old,replacement,admin].map(id=>({id,email:id+'@example.invalid',name:'QA '+id,password:'fixture-only',role:id===student||id===foreign?'STUDENT':id===admin?'ADMIN':'SUPERVISOR',status:'ACTIVE',emailVerifiedAt:new Date()}))})
 await raw.program.createMany({data:[p,otherP].map(id=>({id,slug:id,titleAr:'برنامج تجريبي '+id,description:'QA',category:'DIPLOMA',active:true,maxStudyDays:90,semestersCount:1,academicApproved:true,academicReadinessStatus:'APPROVED'}))})
 await raw.admissionApplication.createMany({data:[app(oldA,student,p,old,new Date(Date.now()-2*hour)),app(otherA,student,otherP,old,new Date(Date.now()-hour))]})
 enrollmentId=(await raw.enrollment.create({data:{userId:student,programId:p,admissionId:oldA,status:'ACTIVE',studyMode:'HUMAN_LECTURER'}})).id
 starts=new Date(Date.now()+hour);ends=new Date(+starts+hour)
 await raw.lectureSeries.create({data:{id:series,programId:p,supervisorId:old,createdById:admin,title:'محاضرات تجريبية',durationMin:60}})
 await raw.lectureSession.createMany({data:[
  {id:lesson,seriesId:series,title:'المحاضرة الرئيسية',startsAt:starts,endsAt:ends,meetingUrl:'https://meeting.invalid/no-publish',meetingPasscode:'fixture-secret'},
  {id:alternate,seriesId:series,title:'محاضر بديل',startsAt:new Date(+starts+2*hour),endsAt:new Date(+ends+2*hour),lecturerId:replacement},
 ]})
 await raw.adminMeeting.create({data:{id:meeting,title:'اجتماع تجريبي خاص',startsAt:starts,endsAt:ends,createdById:admin,meetingUrl:'https://meeting.invalid/private',meetingPasscode:'fixture-secret'}})
 await raw.adminMeetingInvite.create({data:{id:invite,meetingId:meeting,inviteeName:'QA participant',tokenHash:tag,expiresAt:new Date(+ends+hour),claimedByUserId:student,claimedAt:new Date()}})
})
afterAll(()=>raw.$disconnect())

pgTest('legacy supervisor list and preview honor current assignment after same-program admission replacement; other program remains',async()=>{
 actorId=old
 const before=await students.GET(request('/api/supervisor/students'))
 expect(before.status).toBe(200);expect(ids(await before.json(),'students')).toContain(oldA)
 await raw.admissionApplication.create({data:app(newA,student,p,replacement,new Date())})
 const former=await students.GET(request('/api/supervisor/students'))
 expect(former.status).toBe(200)
 const list=ids(await former.json(),'students')
 expect(list).not.toContain(oldA);expect(list).toContain(otherA)
 const stale=await students.GET(request('/api/supervisor/students?admissionId='+oldA))
 expect([403,404]).toContain(stale.status)
 actorId=replacement
 const current=await students.GET(request('/api/supervisor/students'))
 expect(current.status).toBe(200);expect(ids(await current.json(),'students')).toContain(newA)
 actorId=admin;expect((await students.GET(request('/api/supervisor/students?admissionId='+oldA))).status).toBe(200)
})
pgTest('staff lecture listing enforces actual per-session lecturer and rejects transfer committed during the read',async()=>{
 actorId=old
 const first=await staffLectures.GET(request('/api/admin/lectures/sessions/list?programId='+p+'&status=SCHEDULED'))
 expect(first.status).toBe(200);expect(ids(await first.json(),'sessions')).toEqual([lesson])
 actorId=replacement
 expect(ids(await (await staffLectures.GET(request('/api/admin/lectures/sessions/list?programId='+p))).json(),'sessions')).toEqual([alternate])
 actorId=old
 afterRead={model:'lectureSession',method:'findMany',run:()=>raw.lectureSession.update({where:{id:lesson},data:{lecturerId:replacement}})}
 const stale=await staffLectures.GET(request('/api/admin/lectures/sessions/list?programId='+p))
 expect(stale.status).toBe(503);expect(ids(await stale.json(),'sessions')).not.toContain(lesson)
 expect(ids(await (await staffLectures.GET(request('/api/admin/lectures/sessions/list?programId='+p))).json(),'sessions')).toEqual([])
 actorId=replacement
 expect(ids(await (await staffLectures.GET(request('/api/admin/lectures/sessions/list?programId='+p))).json(),'sessions')).toEqual([lesson,alternate])
})
pgTest('official student lecture calendar is current after reschedule, cancellation and registration revocation with no credential exposure',async()=>{
 actorId=student
 const first=await studentLectures.GET(request('/api/my/lectures?programId='+p))
 expect(first.status).toBe(200);const body=await first.json();expect(ids(body,'sessions')).toContain(lesson)
 expect(JSON.stringify(body)).not.toContain('fixture-secret');expect(JSON.stringify(body)).not.toContain('meeting.invalid')
 const moved=new Date(+starts+30*60_000)
 await raw.lectureSession.update({where:{id:lesson},data:{startsAt:moved,endsAt:new Date(+moved+hour)}})
 const updated=await studentLectures.GET(request('/api/my/lectures?programId='+p))
 expect((await updated.json()).sessions.find((s:any)=>s.id===lesson)).toMatchObject({startsAt:moved.toISOString()})
 await raw.lectureSession.update({where:{id:lesson},data:{status:'CANCELLED'}})
 const cancelled=await studentLectures.GET(request('/api/my/lectures?programId='+p))
 expect((await cancelled.json()).sessions.find((s:any)=>s.id===lesson)).toMatchObject({status:'CANCELLED'})
 actorId=foreign
 expect((await studentLectures.GET(request('/api/my/lectures?programId='+p))).status).toBe(404)
 actorId=student
 afterRead={model:'lectureSession',method:'findMany',run:()=>raw.enrollment.update({where:{id:enrollmentId},data:{status:'EXPIRED'}})}
 const stale=await studentLectures.GET(request('/api/my/lectures?programId='+p))
 expect(stale.status).toBe(503);expect(ids(await stale.json(),'sessions')).toEqual([])
 const expired=await studentLectures.GET(request('/api/my/lectures?programId='+p))
 expect(expired.status).toBe(200);expect(ids(await expired.json(),'sessions')).toEqual([])
})
pgTest('official personal meeting follows current invitation: account isolation, changed schedule and revoke during read',async()=>{
 actorId=student
 const first=await myMeetings.GET()
 expect(first.status).toBe(200);const body=await first.json()
 expect(body.meetings.map((row:any)=>row.inviteId)).toEqual([invite])
 expect(JSON.stringify(body)).not.toContain('fixture-secret');expect(JSON.stringify(body)).not.toContain('meeting.invalid')
 actorId=foreign;expect((await (await myMeetings.GET()).json()).meetings).toEqual([])
 actorId=student
 const moved=new Date(+starts+20*60_000)
 await raw.adminMeeting.update({where:{id:meeting},data:{startsAt:moved,endsAt:new Date(+moved+hour)}})
 expect((await (await myMeetings.GET()).json()).meetings[0].meeting.startsAt).toBe(moved.toISOString())
 afterRead={model:'adminMeetingInvite',method:'findMany',run:()=>raw.adminMeetingInvite.update({where:{id:invite},data:{revokedAt:new Date()}})}
 const stale=await myMeetings.GET()
 expect(stale.status).toBe(503);expect((await stale.json()).meetings).toBeUndefined()
 expect((await (await myMeetings.GET()).json()).meetings).toEqual([])
})

pgTest('student calendar names the actual assigned lecturer, including an explicit replacement, not the series supervisor',async()=>{
 await raw.enrollment.update({where:{id:enrollmentId},data:{status:'ACTIVE'}})
 actorId=student
 const response=await studentLectures.GET(request('/api/my/lectures?programId='+p))
 expect(response.status).toBe(200)
 const result=await response.json()
 expect(result.sessions.find((row:any)=>row.id===alternate).supervisorName).toBe('QA '+replacement)
})

pgTest('ordinary supervisor list fails closed if another legitimate current assignment transfers after card rows are selected',async()=>{
 actorId=old
 const before=await students.GET(request('/api/supervisor/students'))
 expect(before.status).toBe(200);expect(ids(await before.json(),'students')).toContain(otherA)
 afterRead={model:'admissionApplication',method:'findMany',matches:args=>Boolean((args[0] as any)?.include),run:()=>raw.admissionApplication.update({where:{id:otherA},data:{supervisorId:replacement,supervisorAt:new Date()}})}
 const stale=await students.GET(request('/api/supervisor/students'))
 expect(stale.status).toBe(503);expect(ids(await stale.json(),'students')).not.toContain(otherA)
 const after=await students.GET(request('/api/supervisor/students'))
 expect(after.status).toBe(200);expect(ids(await after.json(),'students')).not.toContain(otherA)
})


pgTest('next lecture does not expose a stale appointment after an official cancellation committed during its lookup',async()=>{
 actorId=student
 await raw.lectureSession.update({where:{id:lesson},data:{status:'SCHEDULED'}})
 const first=await nextLecture.GET()
 expect(first.status).toBe(200);expect((await first.json()).session.id).toBe(lesson)
 afterRead={model:'lectureSession',method:'findFirst',run:()=>raw.lectureSession.update({where:{id:lesson},data:{status:'CANCELLED'}})}
 const stale=await nextLecture.GET()
 expect(stale.status).toBe(503)
 const fresh=await nextLecture.GET();expect(fresh.status).toBe(200);expect((await fresh.json()).session.id).toBe(alternate)
})
pgTest('lecture detail and exported calendar reject a concurrent reschedule or cancellation rather than emitting the old date',async()=>{
 actorId=student
 await raw.lectureSession.update({where:{id:lesson},data:{status:'SCHEDULED'}})
 const args={params:Promise.resolve({sessionId:lesson})}
 const before=await lectureDetail.GET(request('/api/my/lectures/'+lesson),args)
 expect(before.status).toBe(200);expect((await before.json()).session.supervisorName).toBe('QA '+replacement)
 const later=new Date(+starts+45*60_000)
 afterRead={model:'lectureSession',method:'findUnique',run:()=>raw.lectureSession.update({where:{id:lesson},data:{startsAt:later,endsAt:new Date(+later+hour)}})}
 const stale=await lectureDetail.GET(request('/api/my/lectures/'+lesson),args)
 expect(stale.status).toBe(503)
 const fresh=await lectureDetail.GET(request('/api/my/lectures/'+lesson),args)
 expect((await fresh.json()).session.startsAt).toBe(later.toISOString())
 const file=await lectureCalendar.GET(request('/api/my/lectures/'+lesson+'/ics'),args)
 expect(file.status).toBe(200);expect(await file.text()).toContain('BEGIN:VCALENDAR')
 afterRead={model:'lectureSession',method:'findUnique',run:()=>raw.lectureSession.update({where:{id:lesson},data:{status:'CANCELLED'}})}
 const staleFile=await lectureCalendar.GET(request('/api/my/lectures/'+lesson+'/ics'),args)
 expect(staleFile.status).toBe(503);expect(staleFile.headers.get('content-type')).not.toContain('text/calendar')
 const cancelled=await lectureCalendar.GET(request('/api/my/lectures/'+lesson+'/ics'),args)
 expect(cancelled.status).toBe(409)
})
