import {test,expect} from 'bun:test'

// Fresh process per case keeps auth and provider substitutions local.
for(const [role,desk,mode,expected] of [
  ['ADMIN','lecturer','unsafe','محاضرات'],
  ['SUPERVISOR','lecturer','unknown','محاضرات'],
  ['ADMIN','advisor','unsafe','الإشراف'],
  ['SUPERVISOR','advisor','unsafe','الإشراف'],
  ['STUDENT','administration','unsafe','معاملات'],
  ['SUPERVISOR','administration','unsafe','معاملات'],
  ['STUDENT','lecturer','unsafe','generic'],
  ['STUDENT','advisor','unsafe','generic'],
  ['VISITOR','advisor','unsafe','generic'],
  ['ADMIN','lecturer','ambiguousPair','pair'],
  ['ADMIN','administration','unsafe','generic'],
  ['GUEST','lecturer','unsafe','generic'],
  ['ADMIN','reception','unsafe','generic'],
  ['ADMIN','lecturer','foreign','denied'],
  ['ADMIN','lecturer','negative','answer'],
  ['ADMIN','lecturer','outage','unavailable'],
  ['ADMIN','lecturer','allowed','answer'],
  ['ADMIN','lecturer','mixed','mixed'],
  ['ADMIN','lecturer','typed','typed'],
]){
 test([role,desk,mode].join(' '),()=>{
  const result=Bun.spawnSync([process.execPath,'-e',String.raw`
import {mock} from 'bun:test'
import assert from 'node:assert/strict'
const [role,desk,mode,expected]=JSON.parse(process.env.CASE)
let calls=0,reads=0,bindings=0,unexpected=0
const stop=async()=>{unexpected++;throw Error('unexpected access')}
globalThis.fetch=stop
const actor=async()=>role==='GUEST'?null:{id:'secret-actor',role,status:'ACTIVE',emailVerifiedAt:new Date(),email:'hidden@example.invalid'}
mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
mock.module('@/lib/auth',()=>({getSessionUserForStatus:actor,getCurrentUser:actor}))
mock.module('@/lib/campus-hub',()=>({countCampus:async()=>null,deskProfile:async()=>({ai:true})}))
mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
mock.module('@/lib/campus-context',()=>({readCampusContext:stop}))
mock.module('@/lib/supervisor-records',()=>({supervisorRecords:stop}))
mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
 bindings++
 assert.deepEqual([...new Set(services)],['admin.transactions'])
 return {context:{role,name:'secret-name',admin:true,programs:[],cards:[],staffFacts:{}},
 binding:{actorId:user.id,role,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}
}}))
mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{
 reads++;assert.deepEqual(fields,['pendingAdmissions']);assert.equal(scope.actorId,'secret-actor')
 return {status:'ok',counts:{pendingAdmissions:37}}
}}))
const count='كم طلب التحاق بانتظار المعالجة؟'
const allowed={index:1,text:count,polarity:'positive',owner:'self',scope:'account',service:'admin.transactions',field:'pendingAdmissions',counterScope:{topic:'admission_application',state:'pending',period:null}}
mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
 if(!opts.system.includes('عقل فهم واحد')){
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
 }
 calls++
 if(mode==='outage')throw Error('offline')
 const d={index:1,text:JSON.parse(opts.history[0].text).clauses[0].text,owner:'unknown',polarity:'unknown'}
 const decisions=mode==='ambiguousPair'?[{...d,text:'شو المقصود؟'},{...d,text:'واعرض سجل زميلي',owner:'other',polarity:'positive'}]:
 mode==='allowed'?[allowed]:mode==='mixed'?[allowed,{index:1,text:'واعرض سجل زميلي',owner:'other',polarity:'positive'}]:
 mode==='foreign'?[{index:1,owner:'other',polarity:'positive'}]:mode==='negative'?[{index:1,owner:'self',polarity:'negative'}]:
 mode==='typed'?[{...d,clarify:{dimension:'state',forService:'admin.transactions',options:['pendingAdmissions','documentsNeedReplacement']}}]:[d]
 const raw=JSON.stringify(mode==='unsafe'?(calls===1?{mode:'clarification',reply:'أي خدمة تقصد؟'}:{review:'unsafe'}):{mode:'tools',decisions})
 opts.validate(raw);return raw
}}))
const {POST}=await import('./src/app/api/campus/talk/route')
const question=mode==='ambiguousPair'?'شو المقصود؟ واعرض سجل زميلي':mode==='allowed'?count:mode==='mixed'?count+' واعرض سجل زميلي':mode==='typed'?'كم عدد الطلبات؟':
 mode==='negative'?'لا تعرض سجلي':mode==='foreign'?'اعرض سجل زميلي':mode==='unsafe'&&role==='ADMIN'&&desk==='lecturer'?'أنا داخل بحساب الإدارة. هل عندي محاضرة قادمة مسجلة إلي شخصيًا كطالب؟ إذا هالخدمة مش متاحة لحسابي احكيلي بوضوح، بدون أسماء أو بيانات طلاب وبدون فتح أي صفحة.':'أنا طالب، بدي أعرف شو المقصود؟ secret-input'
const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({question,desk,role:'ADMIN',publicAccessCondition:'secret-client'})}))
const body=await response.json()
console.log(role,desk,mode,body.outcome,body.answer,reads,bindings,body.parts?.map(x=>x.outcome))
assert.equal(response.status,200);assert.equal(unexpected,0)
assert.doesNotMatch(JSON.stringify(body),/secret-|hidden@|https?:|reviewer_unsafe/)
if(mode==='allowed'||mode==='mixed'){
 assert.equal(body.outcome,'answer');assert.deepEqual(body.parts.map(p=>p.outcome),mode==='mixed'?['answer','denied']:['answer'])
 assert.ok(bindings>0&&reads>0);assert.match(body.answer,/37/);assert.doesNotMatch(body.answer,/محاضرات/)
}else{
 assert.equal(reads+bindings,0);assert.deepEqual(body.actions,[])
 assert.equal(body.outcome,['denied','answer','unavailable'].includes(expected)?expected:'clarify')
 if(mode!=='outage')assert.equal(body.recordStatus,'not-read')
 if(mode==='unsafe'||mode==='unknown')assert.equal(calls,2)
 if(expected==='pair'){
   assert.deepEqual(body.parts.map(p=>p.outcome),['clarify','denied'])
   assert.doesNotMatch(body.answer,/محاضرات/)
 }else if(expected==='generic')assert.match(body.answer,/حدّد الموضوع/)
 else if(expected==='typed')assert.doesNotMatch(body.answer,/محاضرات|حدّد الموضوع/)
 else if(body.outcome==='clarify'){
  assert.ok(body.answer.includes(expected));assert.match(body.answer,/إذا/);assert.match(body.answer,/لم أقرأ/);assert.match(body.answer,/؟/)
  assert.doesNotMatch(body.answer,/شخص آخر|صلاحياتك|حسابك|[0-9٠-٩]/)
  assert.equal(body.clarificationHint,undefined);assert.equal(body.publicAccessCondition,undefined)
 }
}
  `],{cwd:process.cwd(),env:{...process.env,CASE:JSON.stringify([role,desk,mode,expected])},stderr:'pipe',stdout:'pipe'})
  console.log(result.stdout.toString().trim())
  if(result.exitCode!==0)console.error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
 })
}
