import { expect,test } from 'bun:test'

test('understanding precedes the scoped official read and composition receives its facts, with no tool requirement or parallel fallback',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    // Force a protocol nonce containing the synthetic private amount.
    // The check below must ignore only its structural markers, not 843
    // occurring in question text, source facts or another payload field.
    const crypto=await import('node:crypto')
    mock.module('node:crypto',()=>({...crypto,randomUUID:()=> '843defab-cdef-4abc-8abc-abcdefabcdef'}))
    const programs=[
      {id:'p1',title:'QA private match',state:'waiting',studyMode:'HUMAN_LECTURER'},
      {id:'p2',title:'QA private match',state:'active',studyMode:'AI_SELF_STUDY'}
    ]
    const context={role:'STUDENT',name:'SYNTHETIC PRIVATE PERSON',programs,grantStatus:'verified',cards:[{programId:'p1',label:'مراجعة المنحة',href:'/apply?program=p1',title:'عرض منح عام منشور',detail:'متاح للتقديم'}]}
    let events=[],calls=0,understanding=0,fail=false,readFail=false,enabled=true
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:enabled,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,prev)=>{
      const {answerCampusQuestion}=await import('./src/lib/campus-talk')
      return {context,reply:answerCampusQuestion(q,context,prev)}
    }}))
    mock.module('@/lib/auth',()=>{const user={id:'student-qa',role:'STUDENT',status:'ACTIVE',
      email:'student@example.test',emailVerifiedAt:new Date()}
      return {getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}})
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>({id:'student-qa',role:'STUDENT',status:'ACTIVE'}),
      libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.ok(services.length>0)
      return {context,binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:['p1'],
        enrolled:[{programId:'p2',enrollmentId:'e2'}],
        admissions:[{programId:'p1',admissionId:'a1'},{programId:'p2',admissionId:'a2'}],certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-scholarship-facts',()=>{const readCampusScholarshipFacts=async(program,coverage)=>{
      assert.equal(coverage,true);events.push('read:'+program)
      if(readFail)return {status:'unavailable'}
      const full=program==='p1'
      return {status:'ok',scope:'program',truncated:false,waivers:[],waitlist:{state:'disabled'},
        coverage:{state:'verified',programTitle:'QA private match',fullProgramGrant:full,
          remainingTuition:full?0:843,invoiceCredits:[]}}}
      return {readCampusScholarshipFacts,verifyCampusScholarshipFacts:async(snapshot,program,coverage)=>{
        const r=await readCampusScholarshipFacts(program,coverage)
        return r.status==='ok'&&JSON.stringify({waivers:r.waivers,coverage:r.coverage??null,waitlist:r.waitlist})===snapshot?'ok':'unavailable'}}})
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>{throw Error('wrong reader')}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        understanding++;events.push('understand')
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,owner='self')=>({index:1,text,polarity:'positive',owner,service,confidence:0.95})
        const decisions=q.startsWith('أي منح متوفرة')
          ? [d('أي منح متوفرة عندكم','scholarships.offers','public'),d('منحتي بتغطي الفصل القادم','scholarships.status')]
          : [d(q,'scholarships.status')]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions})
      }
      calls++;events.push('platform')
      assert.ok(events.some(e=>e.startsWith('read:')),'official read must precede AI')
      assert.ok(!opts.system.includes('مخطط دلالي'),'no planner')
      assert.equal(opts.tools,undefined)
      const nonce=opts.system.match(/"nonce":"([0-9a-f]{20})"/)?.[1]
      assert.match(nonce??'',/^843[0-9a-f]{17}$/)
      const withoutProtocolFrames=text=>text.split('\n').map(line=>{
        const frame=line.match(/^\[\[\/?C([0-9a-f]{20}):\d+\]\]$/)
        return frame&&frame[1]===nonce?line.replace(nonce,'[protocol nonce]'):line
      }).join('\n')
      const payloadForLeakCheck=(system,history)=>JSON.stringify({
        system:system.replace('"nonce":"'+nonce+'"','"nonce":"[protocol nonce]"'),
        history:history.map(item=>({...item,text:withoutProtocolFrames(item.text)})),
      })
      const privateValues=/SYNTHETIC PRIVATE PERSON|QA private match|843/
      const payload=payloadForLeakCheck(opts.system,opts.history)
      assert.doesNotMatch(payload,privateValues)
      // An actual value outside the protocol frames must still fail.
      for(const value of ['843','QA private match','SYNTHETIC PRIVATE PERSON',nonce]){
        assert.match(payloadForLeakCheck(opts.system+'\n'+value,opts.history),privateValues)
        assert.match(payloadForLeakCheck(opts.system,[{...opts.history[0],text:opts.history[0].text+'\n'+value}]),privateValues)
      }
      assert.match(opts.history[0].text,/سؤال صاحب الحساب كاملًا:/)
      if(fail)throw Error('platform router exhausted')
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),
        text:'من سجلك '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')}))})
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
      return 'من سجلك '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(question,programId,previous){
      events=[];calls=0;understanding=0
      const res=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',question,programId,previous})}))
      assert.equal(res.status,200)
      return res.json()
    }
    const first='منحتي بتغطي الفصل الجاي؟'
    const a=await ask(first,'p1')
    assert.deepEqual(events,['understand','read:p1','read:p1','platform','read:p1']);assert.equal(calls,1);assert.equal(understanding,1)
    assert.equal(a.source,'ai');assert.match(a.answer,/منحة دراسية كاملة معتمدة/);assert.match(a.answer,/لاحقة.*نفس الطلب/);assert.doesNotMatch(a.answer,/843/)
    const b=await ask('هل تستمر منحتي للفصل القادم؟','p2')
    assert.deepEqual(events,['understand','read:p2','read:p2','platform','read:p2']);assert.equal(b.source,'ai')
    assert.match(b.answer,/لا توجد.*منحة دراسية كاملة/);assert.match(b.answer,/843.00/);assert.match(b.answer,/ليس مبلغ فصل/)
    const next=await ask('وكم ضايل عليّ منها؟','p2',first)
    assert.deepEqual(events,['understand','read:p2','read:p2','platform','read:p2']);assert.equal(next.source,'ai');assert.match(next.answer,/843.00/)
    const publicAndPersonal=await ask('أي منح متوفرة عندكم ومنحتي بتغطي الفصل القادم؟','p1')
    assert.deepEqual(events,['understand','read:p1','read:p1','platform','read:p1']);assert.equal(publicAndPersonal.source,'ai')
    assert.match(publicAndPersonal.answer,/عرض منح عام منشور/)
    assert.match(publicAndPersonal.answer,/منحة دراسية كاملة معتمدة/)
    assert.doesNotMatch(publicAndPersonal.answer,/843/)
    readFail=true
    const mixed=await ask('أي منح متوفرة عندكم ومنحتي بتغطي الفصل القادم؟','p1')
    assert.equal(calls,1);assert.equal(mixed.source,'ai')
    assert.deepEqual(mixed.parts.map(part=>part.outcome),['answer','unavailable'])
    assert.match(mixed.parts[0].answer,/عرض منح عام منشور/)
    assert.match(mixed.parts[1].answer,/تعذّرت قراءة المنح/)
    assert.doesNotMatch(mixed.parts[0].answer,/تعذّرت قراءة المنح/)
    readFail=false
    fail=true
    const failed=await ask(first,'p1')
    assert.equal(calls,1);assert.equal(failed.outcome,'unavailable');assert.equal(failed.source,'records')
    assert.match(failed.answer,/تعذّرت صياغة جواب الذكاء/)
    assert.match(failed.answer,/المعلومات التالية من السجل الرسمي، وليست جوابًا مصاغًا بالذكاء/)
    assert.doesNotMatch(failed.answer,/SYNTHETIC PRIVATE PERSON/)
    enabled=false
    const disabled=await ask(first,'p1')
    assert.equal(calls,0);assert.equal(disabled.outcome,'unavailable')
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode) throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
  expect(p.stderr.toString()).toContain('provider_error')
  expect(p.stderr.toString()).not.toMatch(/SYNTHETIC PRIVATE PERSON|QA private match|843/)
})

test('unresolved card wording gets bounded source candidates, not a keyword answer or all facts in the visible reply',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let reads=0,calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++;assert.equal(reads,1);assert.doesNotMatch(opts.system,/مخطط دلالي/)
      const payload=opts.history[0].text
      assert.doesNotMatch(payload,/111.00|222.00|PRIVATE RECORD/)
      const selected=payload.match(/حقيقة شخصية scholarship_status من مصدر رسمي: (\{\{F\d+\}\})/)
      assert.ok(selected);return 'الجواب من السجل: '+selected[1]
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const result=await composeCampusReply({desk:'finance-scholarships',question:'شو قصة الموضوع عندكم؟'},
      {desk:'finance-scholarships',intent:'unknown',answer:'',actions:[]},undefined,
      {serverFirst:true,askerRole:'STUDENT',toolExecutor:async plan=>{
        reads++
        assert.ok(plan.tools.some(t=>t.name==='scholarships.status'))
        assert.ok(plan.tools.some(t=>t.name==='finance.invoices'))
        assert.ok(plan.tools.every(t=>!t.name.startsWith('exams.')&&!t.name.startsWith('admin.')))
        return [
          {type:'invoice_status',source:'official-finance-record',value:'PRIVATE RECORD 111.00 USD'},
          {type:'scholarship_status',source:'official-scholarship-record',value:'منحة مسجلة 222.00 USD'}
        ]
      }})
    assert.equal(calls,1);assert.equal(result.source,'ai');assert.match(result.answer,/222.00/);assert.doesNotMatch(result.answer,/111.00|PRIVATE RECORD/)
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})

test('a known source remains required when another clause needs clarification, and omission fails closed without retry',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0,omit=true
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      const required=opts.history[0].text.match(/حقيقة شخصية invoice_status من مصدر رسمي: (\{\{F\d+\}\})/)
      assert.ok(required)
      assert.doesNotMatch(opts.history[0].text,/حقيقة(?: شخصية)? installment_status/)
      assert.match(opts.system,/استخدم كل رمز مطلوب/)
      return omit?'من سجلك معلومة عامة بلا رمز':'من سجلك '+required[1]
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const question='كم قيمة فاتورتي؟ وشو قصة الإجراء الثاني؟'
    const run=()=>composeCampusReply({desk:'finance-scholarships',question},
      {desk:'finance-scholarships',intent:'unknown',answer:'',actions:[]},undefined,
      {serverFirst:true,askerRole:'STUDENT',toolExecutor:async plan=>{
        assert.deepEqual(plan.tools.map(t=>t.name),['finance.invoices'])
        return [{type:'invoice_status',source:'official-finance-record',value:'قيمة أولى مؤكدة'}]
      }})
    const bad=await run()
    assert.equal(calls,1);assert.equal(bad.source,'records')
    assert.doesNotMatch(bad.answer,/قيمة اختيارية أخرى/)
    omit=false;calls=0
    const good=await run()
    assert.equal(calls,1);assert.equal(good.source,'ai')
    assert.match(good.answer,/قيمة أولى مؤكدة/);assert.doesNotMatch(good.answer,/قيمة اختيارية أخرى/)
    assert.deepEqual(good.parts?.map(p=>p.outcome),['answer','clarify'])
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
  expect(p.stderr.toString()).toContain('token_rejected')
})

test('known operations in a compound question do not grant sibling reads for an unidentified clause',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    let calls=0
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
      return 'من السجل '+tokens.join('؛ ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    for (const [question,tool,kind] of [
      ['شو عروض المنح؟ وشو قصة الموضوع الثاني؟','scholarships.offers','scholarship_offer'],
      ['بدي أعرف إعفائي؟ وشو قصة الموضوع الثاني؟','scholarships.status','scholarship_status'],
      ['كم قيمة فاتورتي؟ وشو قصة الإجراء الثاني؟','finance.invoices','invoice_status'],
      ['شو قسطي؟ وشو قصة الإجراء الثاني؟','finance.installments','installment_status'],
      ['شو تقدمي؟ وشو قصة الموضوع الثاني؟','program.progress','program_progress'],
      ['شو وحداتي؟ وشو قصة الموضوع الثاني؟','program.units','program_units'],
    ]) {
      calls=0
      const desk=tool.startsWith('program.')?'academic-supervisor':'finance-scholarships'
      const result=await composeCampusReply({desk,question},{desk,intent:'unknown',answer:'',actions:[]},undefined,{
        serverFirst:true,askerRole:'STUDENT',toolExecutor:async plan=>{
          assert.deepEqual(plan.tools.map(t=>t.name),[tool],question)
          return [{type:kind,source:'official-record',value:'بيان مسجل من المصدر'}]
        }})
      assert.equal(calls,1,question);assert.equal(result.source,'ai',question)
      assert.match(result.answer,/بيان مسجل من المصدر/)
      assert.deepEqual(result.parts?.map(p=>p.outcome),['answer','clarify'],question)
    }
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
