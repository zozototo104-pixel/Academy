/// <reference types="bun-types" />
import {expect,test} from 'bun:test'
import {selectCampusSharedUnderstanding} from '../../src/lib/campus-shared-understanding'
import {campusAdminCounterScopes} from '../../src/lib/campus-counter-scope'

const question='على مستوى الأكاديمية، قديش عدد خطط التعلّم المقدّمة حاليًا بانتظار المراجعة؟ بدي عدد الخطط المقدمة نفسها، بلا أسماء الطلاب أو تفاصيل البرامج.'
const field='submittedLearningPlans'
const desks=['academic-supervisor','administration','reception']
async function select(q:string,overrides:object={},role='ADMIN',desk=desks[0]){
 let calls=0
 const decision={index:1,text:q,owner:'self',polarity:'positive',scope:'account',service:'admin.transactions',
  field,counterScope:campusAdminCounterScopes[field],...overrides}
 const r=await selectCampusSharedUnderstanding([{index:1,operationText:q,desk}],role,async opts=>{
  calls++
  const raw=JSON.stringify({mode:'tools',decisions:[decision]})
  opts.validate?.(raw)
  return raw
 },Date.now()+5000,undefined,{question:q})
 return {calls,field:r.fields.get(1),reads:r.selections.size}
}
test('a privacy restriction does not request details at a specialist desk',async()=>{
 for(const desk of desks){
  expect(await select(question.split('، بلا')[0],{},'ADMIN',desk)).toEqual({calls:1,field,reads:1})
  expect(await select(question,{},'ADMIN',desk)).toEqual({calls:1,field,reads:1})
 }
})
test('excluded record nouns cannot create a second count topic',async()=>{
 for(const q of ['كم عدد خطط التعلم المقدمة حاليا بدون أسماء الطلاب؟','اعرض عدد الفواتير غير المسددة هسا، بلا أسماء الطلاب أو معرفات المشرفين.']){
  const expected=q.includes('الفواتير')?'unpaidInvoices':field
  expect(await select(q,{field:expected,counterScope:campusAdminCounterScopes[expected]})).toEqual({calls:1,field:expected,reads:1})
 }
})
test('positive detail, ambiguity and mismatched or unauthorized proposals remain closed',async()=>{
 for(const q of [question.replace('بلا','مع'),question.replace('بلا','اعرض'),question.replace('بلا','مع تفاصيل الملفات، بلا'),
  'اعرض عدد خطط التعلم المقدمة وأسماء الطلاب بلا أرقام الفواتير',
  'اعرض أسماء الطلاب بدون أرقام الفواتير','كم عدد خطط التعلم المقدمة والطلاب النشطين؟'])
  expect((await select(q)).reads,q).toBe(0)
 for(const overrides of [{owner:'other'},{polarity:'negative'},{polarity:'unknown',owner:'unknown',field:undefined,service:undefined,counterScope:undefined},
  {scope:'programme'},{field:'activeStudents',counterScope:campusAdminCounterScopes.activeStudents},
  {service:'training.plan',scope:'programme',field:undefined,counterScope:undefined}]){
  expect((await select(question,overrides)).reads).toBe(0)
 }
 for(const role of ['STUDENT','SUPERVISOR','GUEST'])expect((await select(question,{},role)).reads).toBe(0)
})
test('talk POST reads only submitted plans and separates an independent count',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  globalThis.fetch=async()=>{throw Error('external fetch')}
  const actor={id:'fixture',role:'ADMIN',status:'ACTIVE',email:'qa@example.invalid'}
  const reads=[]
  const plans=[{status:'DRAFT'},{status:'APPROVED'}]
  mock.module('@/lib/db',()=>({db:{
   programLearningPlan:{count:async args=>{
    assert.deepEqual(args,{where:{status:'SUBMITTED'}})
    reads.push('plans')
    return plans.filter(row=>row.status===args.where.status).length
   }},
   user:{count:async args=>{
    assert.deepEqual(args,{where:{role:'SUPERVISOR',status:'ACTIVE'}})
    reads.push('supervisors')
    return 3
   }}
  }}))
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user.id,actor.id)
    return {context:{role:actor.role,name:'QA Admin',admin:actor.role==='ADMIN',programs:[],cards:[],staffFacts:{}},
      binding:{actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}}}))
  const {readCampusAdminFields}=await import('./src/lib/campus-admin-facts')
  for(actor.role of ['STUDENT','SUPERVISOR']){
   assert.equal((await readCampusAdminFields(['submittedLearningPlans'])).status,'not_accessible')
  }
  assert.deepEqual(reads,[])
  actor.role='ADMIN'
  let pair
  const primary=['${question}','submittedLearningPlans',['learning_plan','submitted',null]]
  const secondary=['كم حساب مشرف نشط؟','activeSupervisors',['supervisor_account','active',null]]
  mock.module('@/lib/text-ai',()=>({textAiCompleteJson:async()=>{throw Error('unexpected JSON')},textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    const base={index:1,polarity:'positive',owner:'self',scope:'account'}
    const raw=JSON.stringify({mode:'tools',decisions:pair.map(([text,field,counterScope])=>({...base,text,service:'admin.transactions',field,counterScope}))})
    opts.validate(raw)
    return raw
   }
   const payload=JSON.stringify(opts.history);assert.doesNotMatch(payload,/QA Admin|qa@example.invalid|DRAFT|APPROVED/)
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.ok(frames.length>=1)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async (question,desk)=>{const res=await POST(new Request('http://127.0.0.1/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk,question})}));assert.equal(res.status,200);return res.json()}
  for(const desk of ['academic-supervisor','reception','administration']){
   for(pair of [[primary],[primary,secondary]]){
    reads.length=0
    const reply=await ask(pair.map(x=>x[0]).join(' و'),desk)
    console.error({desk,reads,outcome:reply.outcome})
    assert.deepEqual(reads.slice().sort(),[...Array(3).fill('plans'),...Array(pair.length===2?3:0).fill('supervisors')])
    assert.match(reply.answer,new RegExp(plans.filter(p=>p.status==='SUBMITTED').length+' خطة تعلم'))
    if(pair.length===2)assert.match(reply.answer,/3 حساب مشرف/)
    assert.doesNotMatch(JSON.stringify(reply),/fixture|QA Admin|qa@example.invalid|DRAFT|APPROVED/)
    assert.deepEqual(reply.actions,[])
   }
   plans.push({status:'SUBMITTED'})
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
