/// <reference types="bun-types" />
import {expect,test} from 'bun:test'
import {selectCampusSharedUnderstanding} from '../../src/lib/campus-shared-understanding'

const read = 'كم طلب التحاق لساته معلق؟'
const nav = 'دليني على مكتب الإدارة'
const count = {service:'admin.transactions',field:'pendingAdmissions',counterScope:['admission_application','pending',null]}
const action = {kind:'open_admin_campus'} as const
async function understand(role:string,first:object,second:object,segments=[read,nav],pub=false){
 const q=segments.join(' و')
 const decisions=[first,second].map((d,i)=>({index:1,text:segments[i],owner:pub?'public':'self',polarity:'positive',scope:pub?'public':'account',...d}))
 return selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'reception'}],role,async opts=>{
  const raw=JSON.stringify({mode:'tools',decisions})
  opts.validate?.(raw)
  return raw
 },Date.now()+5000,undefined,{question:q})
}
test('compact dimensions alongside a separate action',async()=>{
 const r=await understand('ADMIN',count,{action})
 expect(r.clauseDecisions.map(d=>d.service||d.action?.kind)).toEqual(['admin.transactions',action.kind])
})
test('empty read slots on a navigation decision',async()=>{
 const r=await understand('ADMIN',{...count,counterScope:{topic:'admission_application',state:'pending',period:null}},{action,service:null,field:null,counterScope:null})
 expect(r.clauseDecisions.map(d=>d.service||d.action?.kind)).toEqual(['admin.transactions',action.kind])
})

test('talk POST uses the bound counter reader and offers only official navigation',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  globalThis.fetch=async()=>{throw Error('external fetch')}
  const actor={id:'fixture',role:'ADMIN',status:'ACTIVE',email:'qa@example.invalid'}
  let reads=0,compose=0,total=0
  mock.module('@/lib/db',()=>({db:{admissionApplication:{findMany:async args=>{
    assert.deepEqual(args.where.status.in,['PENDING','AWAITING_FEE','UNDER_REVIEW'])
    assert.deepEqual(args.select,{status:true,programRef:{select:{slug:true,category:true}}})
    reads++
    return ['SERVICE',...Array(total).fill('DIPLOMA')].map(category=>({status:'PENDING',programRef:{category,slug:'fixture'}}))
  }}}}))
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user.id,actor.id);assert.deepEqual(services,['admin.transactions'])
    return {context:{role:actor.role,name:'QA Admin',admin:actor.role==='ADMIN',programs:[],cards:[],staffFacts:{}},
      binding:{actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}}}))
  const a='أنا بالإدارة، بدي أعرف قديش طلبات الالتحاق المعلقة حاليًا من السجل،'
  const b='دليني على المكتب والخدمة الرسمية لمراجعتها، بدون أسماء أو معلومات شخصية.'
  const kind='open_admin_admissions'
  mock.module('@/lib/text-ai',()=>({textAiCompleteJson:async()=>{throw Error('unexpected JSON')},textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    const base={index:1,polarity:'positive',owner:'self',scope:'account'}
    const raw=JSON.stringify({mode:'tools',decisions:[
      {...base,text:a,service:'admin.transactions',field:'pendingAdmissions',counterScope:['admission_application','pending',null]},
      {...base,text:b,service:null,field:null,counterScope:null,action:{kind}}
    ]})
    opts.validate(raw)
    return raw
   }
   compose++;const payload=JSON.stringify(opts.history);assert.doesNotMatch(payload,/STALE ADMIN|QA Admin|qa@example.invalid|بانتظار المعالجة|سُجّل تقديمه اليوم/)
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.ok(frames.length>=1)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const res=await POST(new Request('http://127.0.0.1/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}));assert.equal(res.status,200);return res.json()}
  for(total of [0,3]){
   const before=reads,composed=compose
   const reply=await ask(a+' و'+b)
   assert.equal(reads-before,3)
   assert.equal(compose-composed,1)
   assert.equal(reply.parts[0].outcome,'answer')
   assert.equal(reply.parts[1].outcome,'confirmation_required')
   assert.deepEqual(reply.actions,[])
   assert.ok(reply.parts[0].answer.includes(String(total)))
   assert.doesNotMatch(JSON.stringify(reply),/qa@example.invalid|QA Admin|fixture/)
   assert.deepEqual(reply.parts[0].actions??[],[])
   assert.deepEqual(reply.parts[1].actions.map(x=>x.href),['/admin?tab=admissions'])
   assert.match(reply.parts[1].answer,/تأكيدك الصريح/)
   assert.doesNotMatch(JSON.stringify(reply),/tab=campus/)
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})

test('supervisor counters use their own vocabulary',async()=>{
 const result=await understand('SUPERVISOR',
  {service:'supervisor.students',field:'currentStudents',counterScope:['student','current',null]},
  {action:{kind:'open_supervisor_desk',section:'students'},field:null},
  ['كم طالب مسجل عندي حاليا؟','افتح مكتب الإشراف'])
 expect(result.clauseDecisions.map(d=>d.field||d.action?.kind)).toEqual(['currentStudents','open_supervisor_desk'])
})
for(const role of ['GUEST','VISITOR','STUDENT'])test(role+' identity and independent navigation',async()=>{
 const pub=role!=='STUDENT'
 const kind=pub?'open_login':'open_transcript'
 const result=await understand(role,{service:'account.context',parameters:{focus:'identity'}},
  {action:{kind},counterScope:null},['بأي صفة أنا هون؟',pub?'دلني على تسجيل الدخول':'دلني على سجلي الأكاديمي'],pub)
 expect(result.clauseDecisions.map(d=>d.service||d.action?.kind)).toEqual(['account.context',kind])
 const forbidden=await understand(role,count,{action})
 expect(forbidden.failureReason).toBe('understanding_invalid')
 expect(forbidden.clauseDecisions).toEqual([])
})
test('missing or conflicting dimensions never become a pending count',async()=>{
 for(const dims of [[null,null,null],['admission_application','pending','today']]){
  const r=await understand('ADMIN',{...count,counterScope:dims},{action})
  expect(r.clauseDecisions.some(d=>d.service==='admin.transactions')).toBe(false)
  expect(r.clauseDecisions[0].blocked).toBe('clarify')
 }
})
test('malformed tuples, secret fields and combined slots remain invalid',async()=>{
 for(const dims of [['admission_application','pending'],[...count.counterScope,'private'],[['admission_application'],'pending',null],['admission_application','pending','yesterday']]){
  expect((await understand('ADMIN',{...count,counterScope:dims},{action})).failureReason).toBe('understanding_invalid')
 }
 for(const extra of [{action:{...action,href:'/admin'}},{action:{...action,token:'private'}},{...count},{field:'pendingAdmissions'},{counterScope:count.counterScope},{parameters:{name:'private'}}]){
  const r=await understand('ADMIN',count,{action,...extra})
  expect(r.failureReason).toBe('understanding_invalid')
  expect(r.clauseDecisions).toEqual([])
 }
})

test('missing action stays unresolved without losing the count or fabricating a link',async()=>{
 const r=await understand('ADMIN',count,{polarity:'unknown',owner:'unknown'},
  ['أنا بالإدارة، بدي أعرف قديش طلبات الالتحاق المعلقة حاليًا من السجل،','دليني على المكتب والخدمة الرسمية لمراجعتها، بدون أسماء أو معلومات شخصية.'])
 expect(r.clauseDecisions[0]?.field).toBe('pendingAdmissions')
 expect(r.clauseDecisions.some(d=>d.action)).toBe(false)
 expect(r.clauseDecisions[1]?.blocked).toBe('clarify')
})
