/// <reference types="bun-types" />
import {expect,test} from 'bun:test'
import {selectCampusSharedUnderstanding} from '../../src/lib/campus-shared-understanding'

import {campusAdminCounterScopes} from '../../src/lib/campus-counter-scope'

const read='قديش عدد طلبات المقر المفتوحة حاليًا على مستوى الأكاديمية؟'
const nav='فرجيني صفحة طلبات المقر في إدارة المقر عشان أراجعها بنفسي، بلا أسماء.'
const action={kind:'open_admin_campus',section:'requests'}
async function understand(role:string,first:object,second:object,segments=[read,nav],q=segments.join(" و")){
 const decisions=[first,second].map((d,i)=>({index:1,text:segments[i],owner:'self',polarity:'positive',scope:'account',...d}))
 return selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'reception'}],role,async opts=>{
  const raw=JSON.stringify({mode:'tools',decisions})
  opts.validate?.(raw)
  return raw
 },Date.now()+5000,undefined,{question:q})
}

const samples = [
 [read,'openCampusTickets','openPrograms'],
 ['كم برنامج مفتوح التسجيل؟','openPrograms','openCampusTickets'],
 ['كم فاتورة غير مسددة؟','unpaidInvoices','submittedLearningPlans'],
 ['قديش عدد خطط التعلم المقدمة؟','submittedLearningPlans','unpaidInvoices'],
] as const
for(const [question,right,wrong] of samples){
 test('independent topic evidence for '+right,async()=>{
  for(const field of [right,wrong]){
   const r=await understand('ADMIN',{service:'admin.transactions',field,counterScope:campusAdminCounterScopes[field]},{action},[question,nav])
   const [counter,link]=r.clauseDecisions
   expect(link.action?.section).toBe('requests')
   if(field===right)expect(counter.field).toBe(right)
   else {
    expect(counter.blocked).toBe('clarify')
    expect(r.selections.size).toBe(0)
   }
  }
 })
}
test('ambiguous counters cannot be reduced to one',async()=>{
 const r=await understand('ADMIN',{service:'admin.transactions',field:'openPrograms',counterScope:campusAdminCounterScopes.openPrograms},{action},['كم عدد البرامج المفتوحة وطلبات المقر المفتوحة؟',nav])
 expect(r.clauseDecisions[0].blocked).toBe('clarify')
})
test('a valid but unrelated destination cannot satisfy a specific section',async()=>{
 for(const proposal of [{kind:action.kind},{...action,section:'now'},{kind:'open_admin_admissions'}]){
  const r=await understand('ADMIN',{service:'admin.transactions',field:'openCampusTickets',counterScope:campusAdminCounterScopes.openCampusTickets},{action:proposal})
  expect(r.clauseDecisions[0].field).toBe('openCampusTickets')
  expect(r.clauseDecisions[1].blocked).toBe('clarify')
 }
})
test('a shortened literal span cannot hide the subject or the section',async()=>{
 const r=await understand('ADMIN',{service:'admin.transactions',field:'openPrograms',counterScope:campusAdminCounterScopes.openPrograms},
  {action:{kind:action.kind}},['على مستوى الأكاديمية','فرجيني صفحة'],read+' و'+nav)
 expect(r.clauseDecisions.map(d=>d.blocked)).toEqual(['clarify','clarify'])
})
test('a broad queue is not evidence for a named counter',async()=>{
 const r=await understand('ADMIN',{service:'admin.transactions',field:'managementQueue',counterScope:{topic:null,state:null,period:null}},{action})
 expect(r.clauseDecisions[0].blocked).toBe('clarify')
})
test('independent quantities stay local to their respective spans',async()=>{
 const fields=['openPrograms','openCampusTickets'] as const
 const [a,b]=fields.map(field=>({service:'admin.transactions',field,counterScope:campusAdminCounterScopes[field]}))
 const r=await understand('ADMIN',a,b,[samples[1][0],read])
 expect(r.clauseDecisions.map(d=>d.field)).toEqual([...fields])
})
test('POST checks reader identity independently of the value and isolates confirmation',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  globalThis.fetch=async()=>{throw Error('external fetch')}
  const actor={id:'fixture',role:'ADMIN',status:'ACTIVE',email:'qa@example.invalid'}
  let wrong=false,programs=1
  const reads=[],bindings=[]
  mock.module('@/lib/db',()=>({db:{
   program:{count:async ({where})=>{assert.equal(where.registrationStatus,'OPEN');reads.push('program');return programs}},
   humanHandoffRequest:{count:async ({where})=>{assert.deepEqual(where,{source:'CAMPUS',status:{not:'CLOSED'}});reads.push('campus');return 1}}
  }}))
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user.id,actor.id);bindings.push(services)
    return {context:{role:actor.role,name:'QA Admin',admin:actor.role==='ADMIN',programs:[],cards:[],staffFacts:{}},
      binding:{actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}}}))
  const a='${read}'
  const b='${nav}'
  const kind='open_admin_campus'
  mock.module('@/lib/text-ai',()=>({textAiCompleteJson:async()=>{throw Error('unexpected JSON')},textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    const base={index:1,polarity:'positive',owner:'self',scope:'account'}
    const raw=JSON.stringify({mode:'tools',decisions:[
      {...base,text:a,service:'admin.transactions',field:wrong?'openPrograms':'openCampusTickets',counterScope:[wrong?'program':'campus_ticket','open',null]},
      {...base,text:b,service:null,field:null,counterScope:null,action:{kind,section:'requests'}}
    ]})
    opts.validate(raw)
    return raw
   }
   const payload=JSON.stringify(opts.history);assert.doesNotMatch(payload,/STALE ADMIN|QA Admin|qa@example.invalid|بانتظار المعالجة|سُجّل تقديمه اليوم/)
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.ok(frames.length>=1)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const res=await POST(new Request('http://127.0.0.1/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'administration',question})}));assert.equal(res.status,200);return res.json()}
  const results=[]
  for(wrong of [true,false])for(programs of [1,8]){
   reads.length=bindings.length=0
   const reply=await ask(a+' و'+b)
   console.error({wrong,programs,reads:[...reads],parts:reply.parts?.map(p=>[p.outcome,p.actions?.map(x=>x.href)])})
   results.push({wrong,reads:[...reads],bindings:[...bindings],reply})
  }
  for(const {wrong,reads,bindings,reply} of results){
   assert.deepEqual(reads,wrong?[]:['campus','campus','campus'])
   assert.ok(bindings.length>0)
   for(const services of bindings)assert.deepEqual(services,wrong?[]:['admin.transactions'])
   const [counter,link]=reply.parts
   if(wrong)assert.equal(counter.outcome,'clarify')
   else assert.match(counter.answer,/1 تذكرة مقر غير مغلقة/)
   assert.deepEqual(reply.actions,[])
   assert.equal(link.outcome,'confirmation_required')
   assert.deepEqual(link.actions.map(x=>x.href),['/admin?tab=campus&section=requests'])
   assert.doesNotMatch(JSON.stringify(reply),/qa@example.invalid|QA Admin|fixture/)
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})

test('daily admission verbs identify the subject independently of the proposed field',async()=>{
 const daily='قديش طلب التحق هاليوم؟'
 for(const field of ['submittedAdmissionsToday','submittedApplicationsToday','submittedServicesToday'] as const){
  const r=await understand('ADMIN',{service:'admin.transactions',field,counterScope:campusAdminCounterScopes[field]},{action},[daily,nav])
  if(field==='submittedAdmissionsToday')expect(r.clauseDecisions[0].field).toBe(field)
  else expect(r.clauseDecisions[0].blocked).toBe('clarify')
 }
})
test('terminal punctuation on a sibling cannot merge distinct counter subjects',async()=>{
 const fields=['unpaidInvoices','submittedLearningPlans'] as const
 const [a,b]=fields.map(field=>({service:'admin.transactions',field,counterScope:campusAdminCounterScopes[field]}))
 for(const mark of ['؟','?','!','؛']){
  const parts=['كم فاتورة غير مسددة','كم خطة تعلم مقدمة'+mark]
  const r=await understand('ADMIN',a,b,parts)
  expect(r.clauseDecisions.map(d=>d.field)).toEqual([...fields])
  const swapped=await understand('ADMIN',b,a,parts)
  expect(swapped.clauseDecisions.map(d=>d.blocked)).toEqual(['clarify','clarify'])
 }
})
