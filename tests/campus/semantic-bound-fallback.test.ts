import {expect,test} from 'bun:test'
import {campusSemanticFallbackCandidates,chooseCampusSemanticFallback,hasUncoveredCampusFields,campusSemanticPlanBalance} from '../../src/lib/campus-semantic-fallback'
test('semantic fallback only offers closed service candidates and never exports raw unknown wording',async()=>{
 const requests=[{index:1,operationText:'شو وضع حساباتي الخاصة'},{index:2,operationText:'شو وضعي مع طالب آخر'},{index:3,operationText:'شو السر @example.invalid'},{index:4,operationText:'قديش رصيدي'}]
 const candidates=campusSemanticFallbackCandidates(requests,'STUDENT',['SECRET'])
 expect(candidates.map(c=>[c.index,c.allowed])).toEqual([[1,['account.context']]])
 const good=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+3000,async opts=>{
   const payload=JSON.stringify(opts)
   expect(payload).not.toContain('حساباتي')
   expect(payload).not.toContain('example.invalid')
   return '{"choices":[{"index":1,"tool":"account.context"}]}'
 })
 expect(good.selections.get(requests[0].operationText)).toBe('account.context')
 const wrong=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":"admin.transactions"}]}')
 expect(wrong.selections.size).toBe(0)
 const refuse=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":null}]}')
 expect(refuse.selections.size).toBe(0)
 const liability={index:1,operationText:'قديش باقي علي من رسوم البرنامج كله؟'}
 expect(campusSemanticFallbackCandidates([liability],'STUDENT',[]).map(c=>c.allowed)).toEqual([['finance.installments']])
 expect(campusSemanticFallbackCandidates([liability],'ADMIN',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش رسوم البرنامج؟'}],'STUDENT',[])).toEqual([])
 const account=requests[0].operationText
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش فاتورتي'}],'ADMIN',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش فاتورتي'}],'SUPERVISOR',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'بدي الغي لقاءاتي'}],'STUDENT',[])).toEqual([])
 const multiple=[{index:1,operationText:account},{index:2,operationText:'وين لقاءاتي'}]
 const chosen=await chooseCampusSemanticFallback(multiple,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":"account.context"},{"index":2,"tool":"meetings.schedule"}]}')
 expect(chosen.selections.size).toBe(2)
 const repeated=[{index:1,operationText:account},{index:2,operationText:account}]
 const conflict=await chooseCampusSemanticFallback(repeated,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":"account.context"},{"index":2,"tool":null}]}')
 expect(conflict.selections.size).toBe(0)
})
test('actual talk route uses masked semantic selection then exactly the authorized source for unfamiliar wording',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 const context={role:'STUDENT',name:'PRIVATE NAME',programs:[{id:'a',title:'QA A',state:'active',study:true}],cards:[]}
 const binding={actorId:'owner',role:'STUDENT',enrolled:[{programId:'a',enrollmentId:'ea'}],admissions:[],publicProgramIds:[]}
 let calls=[],reads=0,wrong=false,aiEnabled=true,defaultProfile=false,profileError=false
 mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
 mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
 mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>{if(profileError)throw Error('db down');return defaultProfile?undefined:{ai:aiEnabled,voice:false,faq:[],instructions:''}},countCampus:async()=>null}))
 mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'',actions:[]}}}}))
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-account-status',()=>({readBoundCampusAccount:async(scope)=>{assert.equal(scope.kind,'account');assert.equal(scope.actorId,'owner');reads++;return [{type:'account_context',source:'official-account-status',value:'QA authorized status B'}]},verifyCampusAccountScope:async()=> 'allowed'}))
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   const raw=JSON.stringify(opts);assert.doesNotMatch(raw,/PRIVATE NAME|QA authorized status B|qa@example.invalid|حساباتي/)
   if(opts.system.includes('مخطط طلب جامعي')){calls.push('plan');return wrong?'{"choices":[{"index":1,"tool":"admin.transactions"}]}':'{"choices":[{"index":1,"tool":"account.context"}]}'}
   calls.push('compose')
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   return frames.map(f=>f[1]+'\nحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
 }}))
 const {POST}=await import('./src/app/api/campus/talk/route')
 const ask=async(q)=>{const r=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question:q})}));assert.equal(r.status,200);return r.json()}
 const answer=await ask('شو وضع حساباتي الخاصة؟')
 assert.match(answer.answer,/QA authorized status B/);assert.deepEqual(calls,['plan','compose']);assert.equal(reads,1)
 calls=[];reads=0;wrong=true
 const rejected=await ask('شو وضع حساباتي الخاصة؟')
 assert.equal(rejected.outcome,'clarify');assert.deepEqual(calls,['plan']);assert.equal(reads,0);assert.doesNotMatch(rejected.answer,/QA authorized/)
 calls=[];reads=0;wrong=false;aiEnabled=false
 const disabled=await ask('شو وضع حساباتي الخاصة؟')
 assert.notEqual(disabled.outcome,'answer');assert.deepEqual(calls,[]);assert.equal(reads,0)
 defaultProfile=true;aiEnabled=true
 const defaulted=await ask('شو وضع حساباتي الخاصة؟')
 assert.match(defaulted.answer,/QA authorized status B/);assert.deepEqual(calls,['plan','compose']);assert.equal(reads,1)
 calls=[];reads=0;profileError=true
 const unavailable=await ask('شو وضع حساباتي الخاصة؟')
 assert.notEqual(unavailable.outcome,'answer');assert.deepEqual(calls,[]);assert.equal(reads,0)
 profileError=false;defaultProfile=true
 const uncovered=await ask('لو تكرمت هل إثبات التحويل تبعي وصل وعلامة')
 assert.equal(uncovered.outcome,'clarify');assert.deepEqual(calls,[]);assert.equal(reads,0);assert.equal(uncovered.parts.length,1)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('one governing question with contextual clauses keeps one public source, unlike independent asks',async()=>{
 const {planCampusOrderedRequest}=await import('../../src/lib/campus-ordered-request')
 const context:Parameters<typeof planCampusOrderedRequest>[1]={role:'GUEST',name:null,programs:[],cards:[]}
 const binding={actorId:null,role:'GUEST',enrolled:[],admissions:[],publicProgramIds:[]}
 const questions=['لو حبيت أنضم للأكاديمية ولسه ما عندي حساب، مين المكتب اللي بفهمني خطوات البداية؟','إذا أنا جديد ولسه ما عندي حساب، وين أتعلم إجراءات الالتحاق؟']
 for(const question of questions){
  const q={desk:'reception' as const,question}
  const probe=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{includeUnresolved:true})
  if(!probe||probe.overflow)throw Error('no plan')
  expect(probe.work).toHaveLength(1)
  const segment=probe.work[0]
  expect(segment.segment.evidence).toEqual(['unresolved','context-unit'])
  const requests=[{index:1,operationText:segment.text.operation,contextUnit:true}]
  expect(campusSemanticFallbackCandidates(requests,'GUEST',[]).map(c=>c.allowed)).toEqual([['admissions.application_help']])
  const proposed=await chooseCampusSemanticFallback(requests,'GUEST',[],Date.now()+10000,async opts=>{
    expect(JSON.stringify(opts.history)).not.toContain('حساب')
    return '{"choices":[{"index":1,"tool":"admissions.application_help"}]}'
  })
  const plan=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{selections:proposed.selections})
  if(!plan||plan.overflow)throw Error('no bound plan')
  expect(plan.clauses).toHaveLength(1)
  expect(plan.clauses[0].state).toBe('resolved')
  const op=plan.clauses[0].operations[0]
  expect(op.tool).toBe('admissions.application_help')
  expect(plan.registry.verified(op.scope)?.kind).toBe('public')
  expect(plan.registry.verified(op.scope)?.actorId).toBeNull()
  plan.registry.dispose();probe.registry.dispose()
 }
 const independent=planCampusOrderedRequest({desk:'reception',question:'شو الموضوع الأول وشو الموضوع الثاني؟'},context,binding,Date.now()+10000,undefined,{includeUnresolved:true})
 if(!independent||independent.overflow)throw Error('no independent plan')
 expect(independent.work).toHaveLength(2)
 independent.registry.dispose()
 const protectedCandidates=campusSemanticFallbackCandidates([{index:1,operationText:'لو كنت طالبًا، وين أقدم طلبًا لشخص آخر؟',contextUnit:true}],'GUEST',[])
 expect(protectedCandidates).toEqual([])
})

test('a separate whole-program liability preserves its own ledger beside an invoice',async()=>{
 const {planCampusOrderedRequest}=await import('../../src/lib/campus-ordered-request')
 const context:Parameters<typeof planCampusOrderedRequest>[1]={role:'STUDENT',name:null,programs:[{id:'p',title:'QA P',state:'waiting',study:false,supervisor:null}],cards:[]}
 const binding={actorId:'owner',role:'STUDENT',enrolled:[],admissions:[{programId:'p',admissionId:'a'}],publicProgramIds:[]}
 const q={desk:'finance-scholarships' as const,question:'قديش قيمة الفاتورة اللي لسه ما اعتمدوها وقديش باقي علي من رسوم البرنامج كله؟'}
 const probe=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{includeUnresolved:true})
 if(!probe||probe.overflow)throw Error('no plan')
 expect(probe.work.map(w=>w.segment.state)).toEqual(['resolved','clarify'])
 const requests=[{index:2,operationText:probe.work[1].text.operation}]
 const selection=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+10000,async()=> '{"choices":[{"index":2,"tool":"finance.installments"}]}')
 const plan=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{selections:selection.selections})
 if(!plan||plan.overflow)throw Error('no bound plan')
 expect(plan.clauses.map(c=>c.operations.map(op=>op.tool))).toEqual([['finance.invoices'],['finance.installments']])
 for(const clause of plan.clauses)for(const op of clause.operations)expect(plan.registry.verified(op.scope)?.actorId).toBe('owner')
 const {campusProgramReferences}=await import('../../src/lib/campus-program-targets')
 expect(campusProgramReferences('رسوم البرنامج بالكامل؟',context.programs)).toEqual([])
 expect(campusProgramReferences('رسوم البرنامج المجهول بالكامل؟',context.programs)).toEqual([{kind:'unresolved'}])
 const multiContext={...context,programs:[...context.programs,{...context.programs[0],id:'other',title:'QA B'}]}
 const multiBinding={...binding,admissions:[...binding.admissions,{programId:'other',admissionId:'b'}]}
 const multi=planCampusOrderedRequest(q,multiContext,multiBinding,Date.now()+10000,undefined,{selections:selection.selections})
 if(!multi||multi.overflow)throw Error('no mixed plan')
 expect(multi.immediate.get(2)).toBe('clarify')
 multi.registry.dispose();probe.registry.dispose();plan.registry.dispose()
})

test('complete singleton selects only one known service without an unnecessary model vote',async()=>{
 const request={index:1,operationText:'كم باقي علي من رسوم البرنامج بالكامل'}
 // The closed projection of the first phrasing may be incomplete; the
 // second is a fully recognized operator, liability, field and scope.
 const complete={index:2,operationText:'قديش باقي علي من رسوم البرنامج كله'}
 const choices=campusSemanticFallbackCandidates([complete],'STUDENT',[])
 expect(choices[0]?.language.parts[0]?.incomplete).toBeFalse()
 let modelCalls=0
 const chosen=await chooseCampusSemanticFallback([complete],'STUDENT',[],Date.now()+10000,async()=>{modelCalls++;return '{"choices":[]}'},{resolveCompleteSingleton:true})
 expect(modelCalls).toBe(0)
 expect(chosen.selections.get(complete.operationText)).toBe('finance.installments')
 expect(campusSemanticFallbackCandidates([request],'ADMIN',[])).toEqual([])
 const uncertain={index:3,operationText:'شو وضع حساباتي الخاصة'}
 await chooseCampusSemanticFallback([uncertain],'STUDENT',[],Date.now()+10000,async()=>{modelCalls++;return '{"choices":[{"index":3,"tool":null}]}'},{resolveCompleteSingleton:true})
 expect(modelCalls).toBe(1)
})
test('context attaches to a governing question without swallowing a second authorized source',async()=>{
 const {planCampusOrderedRequest}=await import('../../src/lib/campus-ordered-request')
 const context:Parameters<typeof planCampusOrderedRequest>[1]={role:'STUDENT',name:null,programs:[{id:'p',title:'QA P',state:'waiting',study:false,supervisor:null}],cards:[]}
 const binding={actorId:'owner',role:'STUDENT',enrolled:[],admissions:[{programId:'p',admissionId:'a'}],publicProgramIds:[]}
 const questions:{question:string;tools:import('../../src/lib/campus-agent').CampusToolName[]}[]=[
  {question:'إثبات التحويل اللي رفعته، هل لازم أدفع مرة ثانية ولا أستنى؟',tools:['finance.invoices']},
  {question:'أنا لسه منتظر، هل انحسبت مدة الدراسة علي وأنا ما بلشت، ومتى رح تفتح الدفعة؟',tools:['account.context','admissions.cohort_launch']},
 ]
 for(const {question,tools} of questions){
  const q={desk:'reception' as const,programId:'p',question}
  const probe=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{includeUnresolved:true})
  if(!probe||probe.overflow)throw Error('no context plan')
  const requests=probe.work.filter(w=>w.segment.state==='clarify'&&w.segment.evidence[0]==='unresolved')
    .map(w=>({index:w.segment.index+1,operationText:w.text.operation,contextUnit:w.segment.evidence.includes('context-unit')}))
  expect(requests).toHaveLength(1)
  expect(campusSemanticFallbackCandidates(requests,'STUDENT',[])[0]?.allowed).toEqual([tools[0]])
  expect(campusSemanticFallbackCandidates(requests,'GUEST',[])).toEqual([])
  const proposed=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+10000,async opts=>{
   const input=JSON.parse(opts.history[0].text)
   return JSON.stringify({choices:input.choices.map((c:{index:number;allowed:string[]})=>({index:c.index,tool:c.allowed[0]}))})
  })
  const next=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{selections:proposed.selections})
  if(!next||next.overflow)throw Error('no bound context plan')
  expect(next.clauses.flatMap(c=>c.operations.map(op=>op.tool))).toEqual(tools)
  expect(next.registry.verified(next.clauses[0].operations[0].scope)?.programId).toBe('p')
  probe.registry.dispose();next.registry.dispose()
 }
})

test('a complete singleton cannot drop an extra explicit ledger, grade, library, or numeric field',async()=>{
 const cases=[
  'هل إثبات التحويل تبعي وصل وعلامة',
  'كم باقي علي من رسوم البرنامج كله وعلامة',
  'هل إثبات التحويل تبعي وصل ومكتبة',
  'كم باقي علي من رسوم البرنامج كله 17',
  'لو تكرمت هل إثبات التحويل تبعي وصل وعلامة',
  'معلش كم باقي علي من رسوم البرنامج كله وعلامة',
  'لو تكرمت هل إثبات التحويل تبعي وصل ومكتبة',
 ]
 let calls=0
 for(const operationText of cases){
  const request=[{index:1,operationText}]
  expect(hasUncoveredCampusFields(request,'STUDENT',[])).toBeTrue()
  expect(campusSemanticFallbackCandidates(request,'STUDENT',[])).toEqual([])
  const result=await chooseCampusSemanticFallback(request,'STUDENT',[],Date.now()+10000,async()=>{calls++;return '{"choices":[]}'},{resolveCompleteSingleton:true})
  expect(result.selections.size).toBe(0)
 }
 expect(calls).toBe(0)
})

test('focused remaining tuition does not suppress a requested installment field',()=>{
 expect(campusSemanticPlanBalance('قديش باقي علي من رسوم البرنامج كله')).toBeTrue()
 expect(campusSemanticPlanBalance('قديش باقي علي من رسوم البرنامج والقسط')).toBeFalse()
 expect(campusSemanticPlanBalance('قديش باقي علي من قسطي')).toBeFalse()
 expect(campusSemanticPlanBalance('قديش باقي علي من رسوم البرنامج وكم القسط')).toBeFalse()
})
