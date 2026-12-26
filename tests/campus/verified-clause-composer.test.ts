import { expect,test } from 'bun:test'

test('verified clauses use the existing composer once, keep source outcomes, send the clause verbatim and never send fact values or URLs',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    let calls=0,mode='valid'
    mock.module('@/lib/text-ai',()=>({textAiComplete:async(opts)=>{
      calls++
      const payload=JSON.stringify(opts)
      for(const secret of ['تعذر التحقق من قرار المراجعة','PRIVATE-RECORD-88','6123','/dashboard?tab=payments','hidden-id'])assert.ok(!payload.includes(secret),secret)
      assert.ok(payload.includes('كم فاتورتي في SECRETNAME؟'))
      const input=opts.history[0].text
      const frames=[...input.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      const slot=frame=>[...frame[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join(' و')
      assert.ok(opts.json)
      assert.ok(!opts.system.includes('أعد فقط المواضع المطلوبة'))
      if(mode==='foreign')return JSON.stringify({nonce:frames[0][2],parts:frames.map((f,i)=>({index:Number(f[3]),text:'الجواب '+slot(frames[1-i])}))})
      if(mode==='invalid-local')return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:Number(f[3])===3?'العدد ۹۹۹ '+slot(f):'بحسب السجل '+slot(f)}))})
      if(mode==='missing')return JSON.stringify({nonce:frames[0][2],parts:[{index:1,text:'بحسب السجل '+slot(frames[0])}]})
      return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+slot(f)}))})
    }}))
    const {composeCampusVerifiedClauses,libraryToTypedFacts}=await import('./src/lib/campus-agent')
    const action={href:'/dashboard?tab=payments&programId=hidden-id',label:'السجل'}
    const plan=[
      {index:1,question:'كم فاتورتي في SECRETNAME؟',outcome:'answer',facts:[{type:'invoice',source:'official',value:'PRIVATE-RECORD-88: 6123'}],actions:[action],identityPrograms:[{state:'active'}]},
      {index:2,question:'شو الموعد؟',outcome:'clarify',facts:[],actions:[action],identityPrograms:[]},
      {index:3,question:'شو شهادتي؟',outcome:'answer',facts:[{type:'certificate_status',source:'official',value:'الشهادة جاهزة في سجل الاختبار'},{type:'review_status',source:'official',outcome:'unavailable',value:'تعذر التحقق من قرار المراجعة'}],actions:[],identityPrograms:[{state:'GRADUATED'}]},
      {index:4,question:'شو نتيجة الامتحان؟',outcome:'denied',facts:[{type:'exam',source:'official',outcome:'denied',value:'ليس ضمن الصلاحيات'}],actions:[action],identityPrograms:[]},
    ]
    const query={desk:'finance-scholarships',question:'غير مسموح إرساله'}
    const options={askerRole:'STUDENT',privateValues:['SECRETNAME'],deadlineMs:Date.now()+10000}
    const good=await composeCampusVerifiedClauses(query,plan,options)
    assert.equal(calls,1)
    assert.deepEqual(good.parts.map(p=>[p.index,p.outcome]),[[1,'answer'],[2,'clarify'],[3,'answer'],[4,'denied']])
    assert.ok(good.parts[0].answer.includes('6123'))
    assert.deepEqual(good.parts[0].actions,[action])
    assert.equal(good.parts[1].actions,undefined)
    assert.equal(good.parts[3].actions,undefined)
    assert.ok(good.parts[2].answer.includes('تعذر التحقق من قرار المراجعة'))
    mode='invalid-local'
    const partial=await composeCampusVerifiedClauses(query,plan,options)
    assert.equal(partial.parts[0].outcome,'answer')
    assert.equal(partial.parts[2].outcome,'unavailable')
    assert.ok(partial.parts[2].answer.includes('تعذر التحقق من قرار المراجعة'))
    assert.ok(!partial.answer.includes('۹۹۹'))
    mode='foreign'
    const invalid=await composeCampusVerifiedClauses(query,plan,options)
    assert.deepEqual(invalid.parts.map(p=>p.outcome),['unavailable','clarify','unavailable','denied'])
    assert.ok(invalid.parts[0].answer.includes('المعلومات التالية من السجل الرسمي'))
    assert.ok(invalid.parts[0].answer.includes('PRIVATE-RECORD-88'))
    assert.ok(!invalid.parts[0].answer.includes('الشهادة جاهزة'))
    assert.ok(!invalid.parts[2].answer.includes('PRIVATE-RECORD-88'))
    assert.equal(invalid.source,'records')
    assert.equal(calls,3)
    mode='missing'
    const repaired=await composeCampusVerifiedClauses(query,plan,options)
    assert.equal(repaired.source,'ai')
    assert.deepEqual(repaired.parts.map(p=>p.outcome),['answer','clarify','unavailable','denied'])
    assert.equal(calls,4)
    const noRead=await composeCampusVerifiedClauses(query,[plan[1],plan[3]],options)
    assert.equal(noRead.source,'records')
    assert.equal(calls,4)
    const libraryPlan={tools:[{name:'library.explain'}],excluded:[],strictSource:true}
    for(const readable of [true,false]){
      const facts=libraryToTypedFacts({status:'ok',mode:'explain',libraryEntitled:readable,truncated:false,
        items:[{kind:'unit',title:'TITLE-ONLY-DO-NOT-COMPOSE',programTitle:'test',semester:1,readable,downloadable:false,excerpts:[]}]},libraryPlan)
      const outcome=readable?'empty':'denied'
      assert.equal(facts[0].outcome,outcome)
      const libraryReply=await composeCampusVerifiedClauses({desk:'library',question:'اشرح موضوعاً'},[
        {index:1,question:'اشرح موضوعاً',outcome,facts,actions:[],identityPrograms:[]},
      ],options)
      assert.equal(libraryReply.source,'records')
      assert.equal(libraryReply.parts[0].outcome,outcome)
      assert.ok(!libraryReply.answer.includes('TITLE-ONLY-DO-NOT-COMPOSE'))
      assert.equal(calls,4,'title-only or denied source never invokes the composer')
    }
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('same-field list entries remain complete and a provider outage exposes only rechecked official records, with one clarification',()=>{
 const result=Bun.spawnSync([process.execPath,'-e',String.raw`
 import assert from 'node:assert/strict'
 import {mock} from 'bun:test'
 let calls=0,fail=false
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   calls++
   if(fail)throw Error('synthetic provider unavailable')
   const data=opts.history[0].text
   assert.doesNotMatch(data,/SYNTHETIC RECORD A|SYNTHETIC RECORD B|PRIVATE INPUT/)
   const nonce=data.match(/\[\[C([A-Za-z0-9]+):/)[1]
   const tokens=[...data.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
   assert.equal(tokens.length,1)
   return JSON.stringify({nonce,parts:[{index:1,text:'حسب السجل '+tokens[0]}]})
 }}))
 const {composeCampusVerifiedClauses}=await import('./src/lib/campus-agent')
 const query={desk:'finance-scholarships',question:'PRIVATE INPUT'}
 const options={askerRole:'STUDENT',privateValues:[],deadlineMs:Date.now()+10000}
 const record={index:1,question:'شو فواتيري؟',outcome:'answer',facts:[
   {type:'invoice',source:'official',value:'SYNTHETIC RECORD A'},
   {type:'invoice',source:'official',value:'SYNTHETIC RECORD B'}],actions:[],identityPrograms:[]}
 const clarify=index=>({index,question:'غير محدد',outcome:'clarify',facts:[],actions:[],identityPrograms:[]})
 const good=await composeCampusVerifiedClauses(query,[record,clarify(2),clarify(3)],options)
 assert.equal(good.source,'ai');assert.equal(good.parts.length,2)
 assert.match(good.parts[0].answer,/SYNTHETIC RECORD A\nSYNTHETIC RECORD B/)
 assert.equal(good.parts[1].outcome,'clarify')
 fail=true
 const fallback=await composeCampusVerifiedClauses(query,[record,clarify(2),clarify(3)],options)
 assert.equal(calls,2)
 assert.equal(fallback.source,'records');assert.equal(fallback.parts[0].outcome,'unavailable')
 assert.match(fallback.parts[0].answer,/المعلومات التالية من السجل الرسمي/)
 assert.match(fallback.parts[0].answer,/SYNTHETIC RECORD A\nSYNTHETIC RECORD B/)
 assert.equal(fallback.parts.length,2)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(result.exitCode)throw Error(result.stderr.toString())
 expect(result.exitCode).toBe(0)
})

test('verified composition rejects broad unrelated prose and returns checked official records without a second call',()=>{
 const result=Bun.spawnSync([process.execPath,'-e',String.raw`
 import assert from 'node:assert/strict'
 import {mock} from 'bun:test'
 let calls=0
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   calls++
   assert.doesNotMatch(opts.system,/اشرح التحقق من الإعفاء/)
   const data=opts.history[0].text
   const nonce=data.match(/\[\[C([A-Za-z0-9]+):/)[1]
   const token=data.match(/\{\{F\d+\}\}/)[0]
   const text=calls===1?'كلام تعريفي عام لا يتعلق بالسؤال. '.repeat(18)+token:'حسب السجل '+token
   return JSON.stringify({nonce,parts:[{index:1,text}]})
 }}))
 const {composeCampusVerifiedClauses}=await import('./src/lib/campus-agent')
 const query={desk:'finance-scholarships',question:'ما الرصيد؟'}
 const record={index:1,question:'ما الرصيد؟',outcome:'answer',facts:[{type:'plan_remaining',source:'official',value:'رصيد اصطناعي من المصدر'}],actions:[],identityPrograms:[]}
 const result=await composeCampusVerifiedClauses(query,[record],{askerRole:'STUDENT',privateValues:[],deadlineMs:Date.now()+10000})
 assert.equal(calls,1)
 assert.equal(result.source,'records')
 assert.equal(result.parts[0].outcome,'unavailable')
 assert.match(result.answer,/رصيد اصطناعي/)
 assert.doesNotMatch(result.answer,/كلام تعريفي/)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(result.exitCode)throw Error(result.stderr.toString())
 expect(result.exitCode).toBe(0)
})
