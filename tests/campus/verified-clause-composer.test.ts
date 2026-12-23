import { expect,test } from 'bun:test'

test('verified clauses use the existing composer once, keep source outcomes and never send raw questions, facts or URLs',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    let calls=0,mode='valid'
    mock.module('@/lib/text-ai',()=>({textAiComplete:async(opts)=>{
      calls++
      const payload=JSON.stringify(opts)
      for(const secret of ['تعذر التحقق من قرار المراجعة','SECRETNAME','PRIVATE-RECORD-88','6123','/dashboard?tab=payments','hidden-id'])assert.ok(!payload.includes(secret),secret)
      const input=opts.history[0].text
      const frames=[...input.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      assert.deepEqual(frames.map(f=>Number(f[3])),[1,3])
      const slot=frame=>[...frame[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join(' و')
      if(mode==='foreign')return frames.map((f,i)=>f[1]+'\\nالجواب '+slot(frames[1-i])+'\\n'+f[5]).join('\\n')
      return frames.map((f,i)=>f[1]+'\\n'+(mode==='invalid-local'&&i===1?'العدد ۹۹۹ '+slot(f):'بحسب السجل '+slot(f))+'\\n'+f[5]).join('\\n')
    }}))
    const {composeCampusVerifiedClauses}=await import('./src/lib/campus-agent')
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
    assert.ok(!invalid.answer.includes('PRIVATE-RECORD-88'))
    assert.equal(calls,3)
    const noRead=await composeCampusVerifiedClauses(query,[plan[1],plan[3]],options)
    assert.equal(noRead.source,'records')
    assert.equal(calls,3)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
