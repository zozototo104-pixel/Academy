import {test,expect} from 'bun:test'
const lectureRechecks=['lecture-empty','lecture-today','lecture-A'].flatMap(key=>
 ['denied','changed','unavailable'].map(result=>key+':'+result))
for(const scenario of [...lectureRechecks,'calendar','lecture-A','lecture-B','lecture-empty','lecture-unspecified','lecture-today','advisor-A','advisor-empty','advisor-today','lecture-stale','lecture-today-fallback','advisor-today-fallback','lecture-today-midnight','advisor-today-midnight','advisor-unspecified']){
 test('calendar '+scenario,()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
import {mock,setSystemTime} from 'bun:test'
import assert from 'node:assert/strict'
const [key,recheck]=process.env.CASE.split(':')
const midnight=key.endsWith('midnight')
setSystemTime(new Date(midnight?'2026-01-14T22:00:00Z':'2026-01-14T21:50:00Z'))
assert.equal(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Gaza',day:'2-digit'}).format(new Date()),midnight?'15':'14')
const role='STUDENT',reads=[],bindings=[],events=[]
const before='2026-01-14T21:55:00Z',after='2026-01-14T22:05:00Z'
const time=new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Gaza'})
const stamp=x=>time.format(new Date(x))
assert.equal(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Gaza',day:'2-digit'}).format(new Date(after)),'15')
const programs=['B','A'].map(id=>({id,title:'برنامج تصميم '+id,state:'active',study:true,lectures:true,supervisor:null}))

let unexpected=0,checks=0
const stop=()=>{unexpected++;throw Error('unexpected access')}
globalThis.fetch=stop
mock.module('@/lib/db',()=>({db:new Proxy({},{get:stop})}))
const actor=async()=>role==='GUEST'?null:{id:'secret-actor',role,status:'ACTIVE',emailVerifiedAt:new Date(),email:'hidden@example.invalid'}
mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
mock.module('@/lib/auth',()=>({getSessionUserForStatus:actor,getCurrentUser:actor}))
mock.module('@/lib/campus-hub',()=>({countCampus:async()=>null,deskProfile:async()=>({ai:true})}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
mock.module('@/lib/campus-context',()=>({readCampusContext:stop}))
mock.module('@/lib/supervisor-records',()=>({supervisorRecords:stop}))
mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
 bindings.push(services)

 return {context:{role,name:'fixture',programs,cards:[],staffFacts:{}},binding:{actorId:user.id,role,publicProgramIds:[],
 enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e-'+p.id})),admissions:[],certificates:[]},minimalBinding:true}
}}))
const advisor=key.startsWith('advisor')
const selected=key.endsWith('unspecified')?undefined:key.endsWith('-B')?'B':'A'
const empty=key.endsWith('empty'),today=key.includes('today')
const times=id=>id==='B'?['2026-01-14T21:51:00Z']:empty?[]:today?[after]:[before,after]
const sessions=id=>times(id).map((startsAt,i)=>({title:'لقاء '+id+i,programTitle:'برنامج تصميم '+id,lecturerName:'تجريبي',startsAt,endsAt:new Date(Date.parse(startsAt)+120000).toISOString(),status:'SCHEDULED'}))
const appointments=id=>times(id).map(startsAt=>({programTitle:'برنامج تصميم '+id,startsAt,state:'confirmed'}))
function check(id,scope,kind){
 reads.push([id,scope?.programId,kind])
 if(!selected||id!==selected||scope?.kind!=='programme'||scope.programId!==id||scope.actorId!=='secret-actor'||kind!==(advisor?'advisor':'lecture'))stop()
}
mock.module('@/lib/campus-lecture-facts',()=>({
 readCampusLectureFacts:async(id,scope)=>{check(id,scope,'lecture');return {status:'ok',scope:'program',sessions:sessions(id),truncated:false}},
 verifyCampusLectureFacts:async(snapshot,id,scope)=>{check(id,scope,'lecture');checks++;if(recheck)return recheck;return key.endsWith('stale')||snapshot!==JSON.stringify(sessions(id))?'changed':'ok'}
}))
mock.module('@/lib/campus-meeting-facts',()=>({
 readCampusMeetingFacts:async(id,kind,scope)=>{check(id,scope,kind);return {status:'ok',advisor:{appointments:appointments(id),truncated:false}}},
 verifyCampusMeetingFacts:async(snapshot,id,kind,scope)=>{check(id,scope,kind);checks++;return snapshot===JSON.stringify({personal:null,advisor:appointments(id)})?'ok':'changed'}
}))
const question=(advisor?'متى موعدي مع المشرف':'متى محاضرتي')+(today?' اليوم فقط؟':advisor?' القادم؟':' القادمة؟')
const decisions=[{index:1,text:question,owner:'self',scope:'programme',polarity:'positive',service:advisor?'meetings.schedule':'lectures.schedule',...(advisor?{qualifier:{kind:'advisor'}}:{})}]
mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
 if(!opts.system.includes('عقل فهم واحد')){
   if(key.endsWith('fallback'))throw Error('synthetic composition offline')
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
 }

 events.push('understand')
 const raw=JSON.stringify({mode:'tools',decisions})
 try{opts.validate(raw)}catch(e){events.push(e.message);throw e}
 return raw
}}))

if(key==='calendar'){
 const {answerCampusQuestion}=await import('./src/lib/campus-talk')
 const cards=[['B','2026-01-14T21:51:00Z'],['A',after],['A',before]].map(([programId,startsAt],i)=>({programId,startsAt,sessionId:'s'+i,title:'fixture-'+i,desk:'lecturer',detail:stamp(startsAt)}))
 const ask=(programId,personalMeetings=[])=>answerCampusQuestion({desk:'lecturer',question:'متى أقرب لقاء عندي؟',programId},{role,programs,cards,name:'fixture',personalMeetings})
 const result=ask('A')
 console.log(key,result.answer,result.schedule?.map(x=>x.sessionId))
 assert.deepEqual(result.schedule.map(x=>x.sessionId),['s2','s1'])
 assert.ok(result.answer.includes(stamp(before)))
 assert.deepEqual(ask('B').schedule.map(x=>x.sessionId),['s0'])
 assert.equal(ask(undefined).schedule?.length??0,0)
 assert.equal(ask('A',[{kind:'دعوة شخصية',detail:'personal',startsAt:'2026-01-14T21:52:00Z',label:'fixture',href:'/fixture'}]).schedule[0].kind,'دعوة شخصية')
 assert.equal(unexpected,0)
}else{
 const {POST}=await import('./src/app/api/campus/talk/route')
 const res=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:advisor?'advisor':'lecturer',question,programId:selected})}))
 const body=await res.json()
 console.log(JSON.stringify({key,now:new Date().toISOString(),question,reads,checks,unexpected,events,body}))
 assert.equal(res.status,200);assert.equal(unexpected,0)
 assert.ok(events.length)
 assert.doesNotMatch(JSON.stringify(body),selected==='B'?/تصميم A/:/تصميم B/)
 const links=[...body.actions,...(body.parts??[]).flatMap(p=>p.actions??[])].map(a=>a.href)
 for(const href of links)assert.ok(selected&&href==='/dashboard/program/'+selected+'?tab=lectures')
 if(recheck){
  assert.ok(checks>0,'lecture snapshot was not rechecked')
  assert.deepEqual(body.parts.map(part=>part.outcome),[recheck==='denied'?'denied':'unavailable'])
  assert.deepEqual(links,[])
  assert.doesNotMatch(body.answer,/لا تظهر محاضرة قادمة|لقاء A/)
 }else if(!selected){assert.equal(body.outcome,'clarify');assert.equal(reads.length,0)}
 else {
 assert.ok(reads.length>0)
 if(empty||(today&&!midnight)||key.endsWith('stale')){
  assert.ok(!body.answer.includes(stamp(after))&&!body.answer.includes(stamp(before)), "unexpected date in scoped reply: "+body.answer)
  assert.ok(['empty','clarify','unavailable'].includes(body.outcome)||/لا يظهر موعد|لا تظهر محاضرة/.test(body.answer))
 }else{
  assert.equal(body.outcome,'answer');assert.ok(checks>0)
  assert.ok(body.answer.includes(stamp(times(selected)[0])))
  if(!midnight&&body.answer.includes(stamp(after)))assert.ok(body.answer.indexOf(stamp(before))<body.answer.indexOf(stamp(after)))
 }
 }
}
`],{cwd:process.cwd(),env:{PATH:process.env.PATH,NODE_ENV:'test',CASE:scenario},stdout:'pipe',stderr:'pipe'})
 console.log(run.stdout.toString().trim())
 if(run.exitCode)console.error(run.stderr.toString())
 expect(run.exitCode).toBe(0)
 })
}
