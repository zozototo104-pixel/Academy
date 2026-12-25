import {expect,test} from 'bun:test'
import {campusSemanticFallbackCandidates,selectCampusSemanticFallback,hasUncoveredCampusFields,campusSemanticPlanBalance} from '../../src/lib/campus-semantic-fallback'
test('semantic fallback only offers closed service candidates and never exports raw unknown wording',async()=>{
 const requests=[{index:1,operationText:'شو وضع حساباتي الخاصة'},{index:2,operationText:'شو وضعي مع طالب آخر'},{index:3,operationText:'شو السر @example.invalid'},{index:4,operationText:'قديش رصيدي'}]
 const candidates=campusSemanticFallbackCandidates(requests,'STUDENT',['SECRET'])
 expect(candidates.map(c=>[c.index,c.allowed])).toEqual([[1,['account.context']]])
 const good=selectCampusSemanticFallback(requests,'STUDENT',[])
 expect(good.get(requests[0].operationText)).toBe('account.context')
 expect([...good.keys()]).toEqual([requests[0].operationText])
 for(const denied of ['شو وضعي مع طالب آخر','شو السر @example.invalid','قديش رصيدي','شو حساب الطالب','أنا بدي شو وضع حساب الطالب','أنا شو وضع الطقس اليوم؟','أنا شو وضع السوق؟','أنا شو وضع هادا؟','شو وضعي بالسوق؟','شو وضعي فيه؟']){
   expect(selectCampusSemanticFallback([{index:1,operationText:denied}],'STUDENT',[]).size).toBe(0)
 }
 expect(selectCampusSemanticFallback([{index:1,operationText:'شو وضعي الحالي في الأكاديمية؟',desk:'reception'}],'GUEST',[]).size).toBe(0)
 const liability={index:1,operationText:'قديش باقي علي من رسوم البرنامج كله؟'}
 expect(campusSemanticFallbackCandidates([liability],'STUDENT',[]).map(c=>c.allowed)).toEqual([['finance.installments']])
 expect(campusSemanticFallbackCandidates([liability],'ADMIN',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش رسوم البرنامج؟'}],'STUDENT',[])).toEqual([])
 const account=requests[0].operationText
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش فاتورتي'}],'ADMIN',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش فاتورتي'}],'SUPERVISOR',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'بدي الغي لقاءاتي'}],'STUDENT',[])).toEqual([])
 const multiple=[{index:1,operationText:account},{index:2,operationText:'وين لقاءاتي'}]
 const chosen=selectCampusSemanticFallback(multiple,'STUDENT',[])
 expect(chosen.size).toBe(2)
 const repeated=[{index:1,operationText:account},{index:2,operationText:account}]
 expect(selectCampusSemanticFallback(repeated,'STUDENT',[]).size).toBe(1)
})
test('actual talk route reads exactly the authorized source before a single masked composition',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 const context={role:'STUDENT',name:'PRIVATE NAME',programs:[{id:'a',title:'QA A',state:'active',study:true}],cards:[]}
 const binding={actorId:'owner',role:'STUDENT',enrolled:[{programId:'a',enrollmentId:'ea'}],admissions:[],publicProgramIds:[]}
 let calls=[],reads=0,understanding=0,wrong=false,aiEnabled=true,defaultProfile=false,profileError=false
 mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
 mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
 mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>{if(profileError)throw Error('db down');return defaultProfile?undefined:{ai:aiEnabled,voice:false,faq:[],instructions:''}},countCampus:async()=>null}))
 mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'',actions:[]}}}}))
 mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{assert.equal(user.id,'owner');assert.deepEqual(services,['account.context']);return {context,binding,minimalBinding:true}}}))
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-account-status',()=>({readBoundCampusAccount:async(scope)=>{assert.equal(scope.kind,'account');assert.equal(scope.actorId,'owner');reads++;return [{type:'account_context',source:'official-account-status',value:'QA authorized status B'}]},verifyCampusAccountScope:async()=> 'allowed'}))
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
     understanding++;assert.equal(reads,0,'understanding before reader')
     const input=JSON.parse(opts.history[0].text),question=input.question
     assert.equal(input.askerRole,'STUDENT')
     if(question==='شو وضع حساباتي الخاصة؟')return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'positive',owner:'self',service:'account.context',confidence:0.95}]})
     return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown',confidence:0.95}]})
   }
   const raw=JSON.stringify(opts);assert.doesNotMatch(raw,/PRIVATE NAME|QA authorized status B|qa@example.invalid/)
   assert.ok(!opts.system.includes('مخطط طلب جامعي'));assert.equal(reads,1)
   if(wrong){calls.push('compose');return '{"choices":[{"index":1,"tool":"admin.transactions"}]}'}
   calls.push('compose')
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   return frames.map(f=>f[1]+'\nحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
 }}))
 const {POST}=await import('./src/app/api/campus/talk/route')
 const ask=async(q)=>{const r=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question:q})}));assert.equal(r.status,200);return r.json()}
 const answer=await ask('شو وضع حساباتي الخاصة؟')
 assert.match(answer.answer,/QA authorized status B/);assert.deepEqual(calls,['compose']);assert.equal(reads,1)
 calls=[];reads=0;wrong=true
 const rejected=await ask('شو وضع حساباتي الخاصة؟')
 assert.equal(rejected.outcome,'unavailable');assert.deepEqual(calls,['compose']);assert.equal(reads,1);assert.match(rejected.answer,/QA authorized/);assert.equal(rejected.source,'records')
 calls=[];reads=0;wrong=false;aiEnabled=false
 const disabled=await ask('شو وضع حساباتي الخاصة؟')
 assert.notEqual(disabled.outcome,'answer');assert.deepEqual(calls,[]);assert.equal(reads,0)
 defaultProfile=true;aiEnabled=true
 const defaulted=await ask('شو وضع حساباتي الخاصة؟')
 assert.match(defaulted.answer,/QA authorized status B/);assert.deepEqual(calls,['compose']);assert.equal(reads,1)
 calls=[];reads=0;profileError=true
 const unavailable=await ask('شو وضع حساباتي الخاصة؟')
 assert.notEqual(unavailable.outcome,'answer');assert.deepEqual(calls,[]);assert.equal(reads,0)
 profileError=false;defaultProfile=true
 const uncovered=await ask('لو تكرمت هل إثبات التحويل تبعي وصل وعلامة')
 assert.equal(uncovered.outcome,'clarify');assert.deepEqual(calls,[]);assert.equal(reads,0);assert.equal(uncovered.parts,undefined)
 for(const q of ['أنا شو وضع الطقس اليوم؟','أنا شو وضع السوق؟','أنا شو وضع هادا؟','شو وضعي بالسوق؟']){
   const unrelated=await ask(q);assert.equal(unrelated.outcome,'clarify');assert.deepEqual(calls,[]);assert.equal(reads,0)
 }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(p.exitCode!==0)console.error(p.stderr.toString())
 expect(p.exitCode).toBe(0)
 expect(p.stderr.toString()).toMatch(/reason: "token_rejected"/)
 expect(p.stderr.toString()).not.toMatch(/PRIVATE NAME|QA authorized status B|qa@example.invalid/)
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
  const proposed=selectCampusSemanticFallback(requests,'GUEST',[])
  const plan=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{selections:proposed})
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
 const selection=selectCampusSemanticFallback(requests,'STUDENT',[])
 const plan=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{selections:selection})
 if(!plan||plan.overflow)throw Error('no bound plan')
 expect(plan.clauses.map(c=>c.operations.map(op=>op.tool))).toEqual([['finance.invoices'],['finance.installments']])
 for(const clause of plan.clauses)for(const op of clause.operations)expect(plan.registry.verified(op.scope)?.actorId).toBe('owner')
 const {campusProgramReferences}=await import('../../src/lib/campus-program-targets')
 expect(campusProgramReferences('رسوم البرنامج بالكامل؟',context.programs)).toEqual([])
 expect(campusProgramReferences('رسوم البرنامج المجهول بالكامل؟',context.programs)).toEqual([{kind:'unresolved'}])
 const multiContext={...context,programs:[...context.programs,{...context.programs[0],id:'other',title:'QA B'}]}
 const multiBinding={...binding,admissions:[...binding.admissions,{programId:'other',admissionId:'b'}]}
 const multi=planCampusOrderedRequest(q,multiContext,multiBinding,Date.now()+10000,undefined,{selections:selection})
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
 const chosen=selectCampusSemanticFallback([complete],'STUDENT',[])
 expect(chosen.get(complete.operationText)).toBe('finance.installments')
 expect(campusSemanticFallbackCandidates([request],'ADMIN',[])).toEqual([])
 const ownAccount={index:3,operationText:'شو وضع حساباتي الخاصة'}
 expect(selectCampusSemanticFallback([ownAccount],'STUDENT',[]).get(ownAccount.operationText)).toBe('account.context')
 for(const q of ['هل أنا طالب بدأ الدراسة؟','شو وضعي الحالي في الأكاديمية؟'])
   expect(selectCampusSemanticFallback([{index:1,operationText:q,desk:'reception'}],'STUDENT',[]).get(q)).toBe('account.context')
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
  const proposed=selectCampusSemanticFallback(requests,'STUDENT',[])
  const next=planCampusOrderedRequest(q,context,binding,Date.now()+10000,undefined,{selections:proposed})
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
 for(const operationText of cases){
  const request=[{index:1,operationText}]
  expect(hasUncoveredCampusFields(request,'STUDENT',[])).toBeTrue()
  expect(campusSemanticFallbackCandidates(request,'STUDENT',[])).toEqual([])
  const result=selectCampusSemanticFallback(request,'STUDENT',[])
  expect(result.size).toBe(0)
 }
})

test('focused remaining tuition does not suppress a requested installment field',()=>{
 expect(campusSemanticPlanBalance('قديش باقي علي من رسوم البرنامج كله')).toBeTrue()
 expect(campusSemanticPlanBalance('قديش باقي علي من رسوم البرنامج والقسط')).toBeFalse()
 expect(campusSemanticPlanBalance('قديش باقي علي من قسطي')).toBeFalse()
 expect(campusSemanticPlanBalance('قديش باقي علي من رسوم البرنامج وكم القسط')).toBeFalse()
})

test('public procedure imperatives and questions bind the same official service, not a canned answer',async()=>{
 const examples=['كيف ممكن اقدم طلب','كيف بدي اقدم طلب','بدي اقدم طلب التحاق','انا بدي اقدم طلب التحاق','بدي افتح طلب التسجيل','حابب اقدم طلب قبول','كيف بقدر اسجل عندكم']
 for(const question of examples){
  const request={index:1,operationText:question,desk:'reception'}
  expect(selectCampusSemanticFallback([request],'GUEST',[]).get(question)).toBe('admissions.application_help')
 }
 for(const question of ['بدي الغي طلب التحاق','بدي اقدم طلب لزميلي','بدي ارفع وثيقة الطالب الآخر','بدي اقدم طلب التحاق وادفع الرسوم','بدي اقدم طلب التحاق بدون وثائق'])
   expect(selectCampusSemanticFallback([{index:1,operationText:question,desk:'reception'}],'GUEST',[]).size).toBe(0)
})

test('actual visitor talk route carries the bound procedure through official reading and its form, even if composition fails',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  const context={role:'GUEST',name:null,programs:[],cards:[]}
  const binding={role:'GUEST',actorId:null,enrolled:[],admissions:[],publicProgramIds:[]}
  let calls=0,understanding=0,fail=false
  const positives=['كيف ممكن اقدم طلب','كيف بدي اقدم طلب','انا بدي اقدم طلب التحاق','بدي اقدم طلب التحاق','بدي افتح طلب التسجيل','كيف بقدر اسجل عندكم']
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{assert.equal(user,null);assert.deepEqual(services,['admissions.application_help']);return {context,binding,minimalBinding:true}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>null,getCurrentUser:async()=>null}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد')){
      understanding++
      const input=JSON.parse(opts.history[0].text),question=input.question
      assert.equal(input.askerRole,'GUEST')
      if(positives.includes(question))return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'positive',owner:'public',service:'admissions.application_help',confidence:0.95}]})
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown',confidence:0.95}]})
    }
    calls++;if(fail)return 'wrong output'
    const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    assert.equal(frames.length,1);assert.match(frames[0][4],/خطوات الالتحاق الرسمية/);assert.doesNotMatch(frames[0][4],/admission_help/);assert.doesNotMatch(JSON.stringify(opts),/STALE RAW/);assert.match(JSON.stringify(opts),/اختر البرنامج لفتح طلبه هنا/)
    return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'تقدر تبدأ من هنا '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async(question,desk='reception')=>{const r=await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk,question})}));assert.equal(r.status,200);return r.json()}
  for(const [question,desk] of [['كيف ممكن اقدم طلب','reception'],['كيف بدي اقدم طلب','reception'],['انا بدي اقدم طلب التحاق','admissions-officer'],['بدي اقدم طلب التحاق','reception'],['بدي افتح طلب التسجيل','admissions-officer'],['كيف بقدر اسجل عندكم','admissions-officer']]){
   const before=calls,answer=await ask(question,desk)
   assert.equal(answer.source,'ai',JSON.stringify(answer));assert.equal(calls,before+1)
   assert.match(answer.answer,/اختر البرنامج/);assert.ok(answer.parts.flatMap(p=>p.actions||[]).some(a=>a.href==='/apply'));assert.doesNotMatch(answer.answer,/STALE RAW/)
  }
  for(const q of ['بدي الغي طلب التحاق','بدي اقدم طلب لزميلي','شو حالة طلب طالب اخر','شو وضع السوق اليوم','بدي ما اقدم طلب التحاق','حابب ما افتح نموذج التسجيل','اريد عدم تقديم طلب','بدي ما اعرض طلباتي','انا بدي ما اقدم طلب','لو سمحت انا بدي ما افتح نموذج التسجيل','انا اريد ان لا تقدم الطلب','ما حابب اسجل','اريد الا اسجل','لن اقدم طلب','عدم تقديم طلب','قررت ما اقدم طلب','مرحبا انا ما حابب اسجل','يا زلمة بدي ما اقدم طلب','ما تفتح طلب التسجيل','لا تعرض بيانات الطلب','مش تسجل طلب التحاق']){
   const before=calls, result=await ask(q)
   assert.equal(calls,before);assert.notEqual(result.source,'ai');assert.equal((result.parts||[]).flatMap(p=>p.actions||[]).length,0)
  }
  fail=true;const fallback=await ask('بدي اقدم طلب التحاق')
  assert.equal(fallback.source,'records');assert.equal(fallback.outcome,'unavailable');assert.ok(fallback.parts[0].recordFallback)
  assert.match(fallback.answer,/اختر البرنامج/);assert.ok(fallback.parts[0].actions.some(a=>a.href==='/apply'))
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
