import {afterAll,expect,mock,test} from 'bun:test'
import {NextRequest} from 'next/server'
const user={id:'student',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date(),email:'synthetic@example.invalid'}
const programs=['b','a'].map(id=>({id,title:id==='a'?'تصميم الأزياء':'علوم الحاسوب',state:'active',study:true,supervisor:null}))
let checks=0,reads=0,limit=0
const blocked:string[]=[]
const stop=(key:string)=>()=>{blocked.push(key);throw Error(key)}
const old=globalThis.fetch
globalThis.fetch=Object.assign(stop('network'),{preconnect:stop('preconnect')})
afterAll(()=>{globalThis.fetch=old;mock.restore()})
function enrollment({where}){
 if(where.userId!==user.id||where.programId!=='a'||String(where.id.in)!=='ea')return stop('wrong enrollment')()
 return ++checks<=limit?[{id:'ea',programId:'a'}]:[]
}
mock.module('@/lib/db',()=>({db:{
 enrollment:{findMany:enrollment,findFirst:q=>enrollment(q)[0]??null},
 reopenAppeal:{findMany:({where})=>{
  if(where.userId!==user.id||where.semester!==1||JSON.stringify(where.OR)!==JSON.stringify([{enrollmentId:'ea',programId:'a'}]))return stop('wrong appeal')()
  reads++
  return []
 }}
}}))
mock.module('@/lib/student-assignments',()=>({studentAssignments:async(actor,id,opts)=>{
 if(actor.id!==user.id||id!=='a'||String(opts.enrollmentIds)!=='ea')return stop('wrong assignment')()
 reads++
 return []
}}))
mock.module('next/server',()=>({NextResponse:Response,NextRequest,after:stop('after')}))
mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
mock.module('@/lib/campus-hub',()=>({countCampus:async()=>null,deskProfile:async()=>({ai:true})}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
mock.module('@/lib/campus-context',()=>({readCampusContext:stop('full context'),readCampusExamFacts:async(id,scope)=>{
 if(id!=='a'||scope.actorId!==user.id||String(scope.enrollmentIds)!=='ea')return stop('wrong exam')()
 reads++
 return ++checks<=limit?inactive?{status:'empty'}:{status:'ok',facts:[]}:{status:'not_accessible'}
}}))
mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({
 context:{role:user.role,name:'fixture',programs,cards:[]},
 binding:{actorId:user.id,role:user.role,publicProgramIds:[],enrolled:programs.map(p=>({programId:p.id,enrollmentId:'e'+p.id})),admissions:[]},minimalBinding:true
})}))
let review=true,exam=false,inactive=false
mock.module('@/lib/text-ai',()=>({textAiCompleteJson:stop('unexpected json'),textAiComplete:async opts=>{
 if(!opts.system.includes('عقل فهم واحد'))return stop('unexpected compose')()
 const text=JSON.parse(opts.history[0].text).question
 const raw=JSON.stringify({mode:'tools',decisions:[{index:1,text,polarity:'positive',owner:'self',scope:'programme',
 ...(exam?{service:'exams.attempts'}:review?{service:'reviews.status',parameters:{family:'reopen',purpose:'status',target:'unique',semester:1,programmeRef:'named'}}:{service:'assignments.list'})}]})
 opts.validate?.(raw)
 return raw
}}))
const {POST}=await import('@/app/api/campus/talk/route')
for(const kind of ['appeal','assignment','exam','inactive'])for(const phase of ['stable','before composition','before delivery']){
 test(kind+' empty / '+phase,async()=>{
  review=kind==='appeal';inactive=kind==='inactive';exam=kind==='exam'||inactive
  checks=reads=blocked.length=0
  // A review read checks enrollment both before and after loading appeals.
  // Remove access on the next reader invocation at the chosen boundary.
  limit=(review?2:1)*(phase==='stable'?Infinity:phase==='before delivery'?2:1)
  const question=exam?'ما نتيجة محاولتي في برنامج تصميم الأزياء؟':review?'شو حالة التماس إعادة الفتح بالفصل الأول في برنامج تصميم الأزياء؟':'شو واجباتي في برنامج تصميم الأزياء؟'
  const res=await POST(new NextRequest('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'exams-appeals',question,programId:'b',voice:false})}))
  const reply=await res.json()
  expect(blocked).toEqual([])
  expect(res.status).toBe(200)
  expect(reads).toBeGreaterThan(0)
  expect(reply.outcome).toBe(phase==='stable'?'empty':'denied')
  expect(reply.actions).toEqual([])
  expect(reply.parts.flatMap(p=>p.actions??[])).toEqual([])
  expect(reply.answer).not.toContain('علوم الحاسوب')
 })
}
