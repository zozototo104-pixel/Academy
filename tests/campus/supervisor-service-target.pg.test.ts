import { afterAll, expect, mock, test } from 'bun:test'
import { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { campusSupervisorRosterDigest } from '@/lib/campus-read-binding'
import { supervisorTargetQuery } from '@/lib/supervisor-service-target'
const url=process.env.FLEXIBLE_LEARNING_TEST_DB
if(url && (new URL(url).hostname!=='127.0.0.1'||new URL(url).pathname!=='/flexible_ci'))throw Error('Dedicated local flexible_ci only')
const pgTest=url?test:test.skip
const raw=new PrismaClient({datasources:{db:{url:url||'postgresql://unused@127.0.0.1:1/flexible_ci'}}})
let actor={id:'',role:'SUPERVISOR',status:'ACTIVE',email:'synthetic@example.test',name:'synthetic'}
mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,requireUser:async()=>actor,getCurrentUser:async()=>actor}))
mock.module('@/lib/db',()=>({db:raw}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
type ProbeField='openStudentRecord'|'openStudentAppeals'|'currentStudents'
let asked='',navigationField:ProbeField='openStudentAppeals'
const providerPrompts:string[]=[]
let understandingCalls=0,compositionCalls=0
let afterCompose:(()=>Promise<unknown>)|undefined
mock.module('@/lib/text-ai',()=>({textAiComplete:async(opts:any)=>{
  providerPrompts.push(JSON.stringify({system:opts.system,history:opts.history}))
  if(opts.system.includes('عقل فهم واحد')){
    understandingCalls++
    return (await import('./dialogue-model-fixtures')).fixtureDialogue({decisions:[{index:1,text:asked,polarity:'positive',owner:'self',service:'supervisor.students',scope:'programme',field:navigationField,confidence:0.98}]})
  }
  compositionCalls++
  if(afterCompose){const fn=afterCompose;afterCompose=undefined;await fn()}
  const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)] as RegExpMatchArray[]
  return frames.map(f=>f[1]+'\nبحسب سجلك '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
}}))
const {readBoundSupervisorServiceTarget,verifySupervisorServiceTarget}=await import('@/lib/campus-supervisor-service-target')
const appeals=await import('@/app/api/supervisor/appeals/route')
const grades=await import('@/app/api/supervisor/grade-review/route')
const students=await import('@/app/api/supervisor/students/route')
const talk=await import('@/app/api/campus/talk/route')
afterAll(()=>raw.$disconnect())
pgTest('official target and appeal list restrict same student to exact programme; transferred assignment denies stale link',async()=>{
 const tag='supervisor-target-'+crypto.randomUUID(),stu=tag+'-stu',otherStu=tag+'-different-stu',sup=tag+'-sup',other=tag+'-other',p1=tag+'-p1',p2=tag+'-p2';const users=[stu,otherStu,sup,other],programs=[p1,p2]
 const a1=tag+'-a1',a2=tag+'-a2',aOther=tag+'-aOther',aNew=tag+'-aNew'
 const r1='AACT-QA-'+crypto.randomUUID().replace(/-/g,'').slice(0,16).toUpperCase(),r2='AACT-QA-'+crypto.randomUUID().replace(/-/g,'').slice(0,16).toUpperCase()
 try{
  await raw.user.createMany({data:users.map(id=>({id,email:id+'@example.test',name:id===stu?'طالب اختبار':id===otherStu?'طالبة ثانية':'مشرف اختبار',password:'synthetic',role:id===stu||id===otherStu?'STUDENT':'SUPERVISOR'}))})
  await raw.program.createMany({data:programs.map((id,i)=>({id,slug:id,titleAr:'برنامج اختبار '+(i+1),description:'synthetic',category:'DIPLOMA',semestersCount:1}))})
  const app=(id:string,programId:string,supervisorId:string,supervisorAt:Date)=>({id,reference:id,fullName:'طالب اختبار',email:stu+'@example.test',phone:'000',country:'PS',education:'BACHELOR',program:programId,programId,userId:stu,supervisorId,supervisorAt,status:'SUPERVISOR_ASSIGNED'})
  await raw.admissionApplication.createMany({data:[{...app(a1,p1,sup,new Date('2026-12-20')),reference:r1},{...app(a2,p2,sup,new Date('2026-12-20')),reference:r2},{...app(aOther,p1,sup,new Date('2026-12-20')),userId:otherStu,email:otherStu+'@example.test',fullName:'طالبة ثانية'}]})
  const attempts=[] as string[]
  for(const programId of programs){
   const unit=await raw.unit.create({data:{programId,title:'وحدة اصطناعية',content:'[]',order:1,status:'APPROVED'}})
   const exam=await raw.exam.create({data:{unitId:unit.id,status:'READY',title:'امتحان اصطناعي'}})
   const attempt=await raw.examAttempt.create({data:{userId:stu,examId:exam.id,status:'GRADED',score:60,passed:true,appealStatus:'PENDING',appealReason:'synthetic pending',appealedAt:new Date(),submittedAt:new Date()}})
   attempts.push(attempt.id)
  }
  actor={...actor,id:sup,email:sup+'@example.test'}
  const pairs=[{userId:stu,programId:p1},{userId:stu,programId:p2},{userId:otherStu,programId:p1}]
  const base={kind:'account' as const,role:'SUPERVISOR',actorId:sup,enrollmentIds:[],admissionIds:[],supervisorRosterDigest:campusSupervisorRosterDigest(pairs)}
  expect((await readBoundSupervisorServiceTarget(base,'افتح التماس طالب اختبار','openStudentAppeals')).status).toBe('clarify')
  const exactRef=await readBoundSupervisorServiceTarget(base,'افتح التماس طالب اختبار '+r1,'openStudentAppeals')
  expect(exactRef.status).toBe('ok')
  if(exactRef.status==='ok')expect(exactRef.href).toContain('admissionId='+a1)
  expect((await readBoundSupervisorServiceTarget(base,'افتح التماس طالبة ثانية '+r1,'openStudentAppeals')).status).toBe('clarify')
  expect((await readBoundSupervisorServiceTarget(base,'افتح '+r1+' و'+r2,'openStudentAppeals')).status).toBe('clarify')
  const scope={...base,kind:'programme' as const,programId:p1}
  const found=await readBoundSupervisorServiceTarget(scope,'افتح التماس طالب اختبار','openStudentAppeals')
  expect(found.status).toBe('ok')
  const target={studentId:stu,programId:p1,admissionId:a1},query=supervisorTargetQuery(target)
  if(found.status==='ok')expect(found.href).toContain(query)
  expect(await verifySupervisorServiceTarget(actor,target)).toBe(true)
  const res=await appeals.GET(new NextRequest('http://localhost/api/supervisor/appeals?'+query))
  expect(res.status).toBe(200);const body=await res.json();expect(body.actorId).toBe(sup);expect(body.appeals.map((a:any)=>a.id)).toEqual([attempts[0]]);expect(body.appeals[0].exam.programId).toBe(p1)
  const grade=await grades.GET(new NextRequest('http://localhost/api/supervisor/grade-review?'+query));expect(grade.status).toBe(200);expect((await grade.json()).attempts.map((a:any)=>a.id)).toEqual([attempts[0]])
  const detail=await grades.GET(new NextRequest('http://localhost/api/supervisor/grade-review?type=UNIT&id='+attempts[0]+'&'+query));expect(detail.status).toBe(200);const detailBody=await detail.json();expect(detailBody.actorId).toBe(sup);expect(detailBody.attempt.student.id).toBe(stu);expect(detailBody.attempt.exam.programId).toBe(p1)
  expect((await grades.GET(new NextRequest('http://localhost/api/supervisor/grade-review?type=UNIT&id='+attempts[1]+'&'+query))).status).toBe(403)
  const ask=async(question:string,field:ProbeField)=>{
   asked=question;navigationField=field
   const res=await talk.POST(new NextRequest('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'academic-supervisor',programId:p1,question})}))
   expect(res.status).toBe(200);return await res.json()
  }
  const link=await ask('افتح التماس طالب اختبار','openStudentAppeals')
  const allActions=(reply:any)=>[...(reply.actions||[]),...(reply.parts||[]).flatMap((p:any)=>p.actions||[])]
  expect(allActions(link).some((a:any)=>a.href==='/campus/counter/supervisor?section=review&'+query)).toBe(true)
  expect(link.answer).toContain('برنامج اختبار 1')
  const record=await ask('افتح بطاقة طالب اختبار','openStudentRecord')
  expect(allActions(record).some((a:any)=>a.href==='/campus/counter/supervisor?section=students&'+query)).toBe(true)
  const general=await ask('كم عدد الطلاب المعيّنين لي في هذا البرنامج؟','currentStudents')
  expect(allActions(general)).toEqual([])
  const unknown=await ask('افتح بطاقة طالب غريب','openStudentRecord')
  expect(allActions(unknown)).toEqual([]);expect(understandingCalls).toBeGreaterThanOrEqual(3);expect(compositionCalls).toBeGreaterThanOrEqual(2)
  const card=await students.GET(new NextRequest('http://localhost/api/supervisor/students?'+query));expect(card.status).toBe(200);expect((await card.json()).students.map((s:any)=>[s.id,s.userId,s.programId])).toEqual([[a1,stu,p1]])
  const wrongQuery=supervisorTargetQuery({...target,programId:p2});expect((await appeals.GET(new NextRequest('http://localhost/api/supervisor/appeals?'+wrongQuery))).status).toBe(403)
  afterCompose=()=>raw.admissionApplication.create({data:app(aNew,p1,other,new Date('2026-12-24'))})
  const changedDuringComposition=await ask('افتح التماس طالب اختبار','openStudentAppeals')
  expect(allActions(changedDuringComposition)).toEqual([])
  expect((await readBoundSupervisorServiceTarget(scope,'افتح التماس طالب اختبار','openStudentAppeals')).status).toBe('unavailable')
  expect(await verifySupervisorServiceTarget(actor,target)).toBe(false)
  expect((await appeals.GET(new NextRequest('http://localhost/api/supervisor/appeals?'+query))).status).toBe(403)
  expect((await grades.GET(new NextRequest('http://localhost/api/supervisor/grade-review?'+query))).status).toBe(403)
  expect((await students.GET(new NextRequest('http://localhost/api/supervisor/students?'+query))).status).toBe(403)
  // The three server-resolved identifiers and official URL must never reach
  // either the understanding or composition model; only the UI receives them.
  expect(providerPrompts.length).toBeGreaterThanOrEqual(5)
  const providerPayload=providerPrompts.join('\n')
  for(const privateValue of [stu,p1,p2,a1,a2,aNew,sup,other,...attempts,'/campus/counter/supervisor?'])expect(providerPayload).not.toContain(privateValue)
  expect(await raw.examAttempt.count({where:{id:{in:attempts},appealStatus:'PENDING'}})).toBe(2)
 } finally{
  await raw.examAttempt.deleteMany({where:{userId:stu}});await raw.unit.deleteMany({where:{programId:{in:programs}}});await raw.admissionApplication.deleteMany({where:{userId:{in:[stu,otherStu]}}});await raw.program.deleteMany({where:{id:{in:programs}}});await raw.user.deleteMany({where:{id:{in:users}}})
 }
},20000)
