import {test,expect} from 'bun:test'

test('agenda at the talk endpoint follows each session read, masks values and fails closed',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    let index=0, reads=0, todayScopes=[], current, voice=false, metrics=[], understanding=0, supervisorReads=0
    const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.invalid',emailVerifiedAt:new Date()}
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-access',()=>({voicePermission:async()=>'member'}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async(desk,event,timing)=>metrics.push(timing)}))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{supervisorReads++;throw Error('supervisorRecords must not run in AI mode')}}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'owner');assert.ok(services.length>0)
      return {context:{role:'STUDENT',name:'اسم سري',programs:[
        {id:'p',title:'برنامج أول',state:'active',study:true}],cards:[]},
        binding:{actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p',enrollmentId:'e-p'}],admissions:[]},minimalBinding:true}}}))
    mock.module('@/lib/campus-context',()=>({readCampusExamFacts:async ()=>
      index===14 ? {status:'ok',facts:[{examId:'internal-exam',programId:'p',unitId:null,kind:'SEMESTER',
        semester:1,title:'اختبار مصرح',attempts:{completed:0,maximum:2,remaining:2},gradeReviewPending:false,status:'AVAILABLE'}]} :
        {status:'unavailable'}
    }))
    mock.module('@/lib/campus-today-reader',()=>({campusTodayResponse:async(req,scope)=>{
      assert.equal(scope.actorId,'owner')
      todayScopes.push(scope.kind+':'+(scope.programId??''))
      assert.equal(req,current)
      reads++
      if(index===5 || index===8 || index===13 || index===14) return new Response(null,{status:503})
      const now=new Date()
      if(index>=9) {
        const invite={kind:'meeting',scope:'general',resourceId:'internal-meeting',title:'دعوة شخصية',
          dueAt:new Date(+now+300000).toISOString()}
        const payment=(programId,title)=>({kind:'payment',programId,programTitle:'مشروع سري',resourceId:'internal-'+programId,title})
        return Response.json({accountId:'owner',checkedAt:now.toISOString(),tasks:[9,11,12].includes(index) ? [invite] : [invite,payment('p','رسوم البرنامج'),payment('p2','رسوم من برنامج ثانٍ')]})
      }
      return Response.json({accountId:'owner',checkedAt:now.toISOString(),tasks:[
        {kind:'payment',programId:'p',programTitle:'مشروع سري',resourceId:'internal-invoice',title:'فاتورة خاصة '+index}
      ]})
    }}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>({
      status:'ok',scope:'account',truncated:false,invoices:[{invoiceNo:'private-bill',programId:'p',
        purpose:'TUITION',paymentStatus:'PAID',proofStatus:null,amountCents:81300,currency:'USD',refundStatus:null}]
    })}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      // Privacy covers the prose sent to the provider (system+history),
      // not numeric call metadata: deadlineMs/nonce can contain «813»
      // by chance and must not masquerade as a leaked private value.
      // Understanding receives the asker's own full question/previous
      // only; record values stay masked in composition.
      const frameNonce=opts.history[0].text.match(/\\[\\[C([a-f0-9]{20}):/i)?.[1]
      const prose=JSON.stringify({system:opts.system,history:opts.history})
      assert.doesNotMatch(frameNonce?prose.replaceAll(frameNonce,'TEST_FRAME_NONCE'):prose,/سري|فاتورة خاصة|internal-|private-bill|813|مزور|دعوة شخصية|برنامج ثانٍ/)
      if(opts.system.includes('عقل فهم واحد')){
        understanding++
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,polarity='positive')=>({index:1,text,polarity,owner:'self',...(service?{service}:{}),...(service==='today.tasks'?{scope:/برنامج|هالبرنامج|مساري المختار/.test(text)||/برنامج/.test(input.previous??'')?'programme':'account'}:{}),confidence:0.95})
        let decisions
        if(q==='شو وضع المقر اليوم؟') decisions=[{index:1,text:q,polarity:'unknown',owner:'unknown',confidence:0.95}]
        else if(q==='شو علي اليوم بدون الفواتير؟') decisions=[d('شو علي اليوم','today.tasks','negative'),d('بدون الفواتير','finance.invoices','negative')]
        else if(q==='طيب شو بقي؟'&&input.previous==='كم دفعت؟') decisions=[d(q,'finance.invoices')]
        else if(q==='شو كل مهامي بحسابي بالكامل؟') decisions=[{...d(q,'today.tasks'),scope:'account'}]
        else if(q==='طيب وين وصلت؟') decisions=[{index:1,text:q,polarity:'positive',owner:'self',service:'today.tasks',
          scope:input.previous==='شو علي اليوم؟'?'programme':'account',confidence:0.95}]
        else if(q.includes('امتحاناتي')) decisions=[d('شو علي اليوم','today.tasks'),d('شو امتحاناتي','exams.list')]
        else if(q.includes('كم دفعت')) decisions=[d(q.split('،')[0].replace(/ وكم دفعت.*$/,''),'today.tasks'),d(q.includes('في هالبرنامج')?'كم دفعت في هالبرنامج':'كم دفعت','finance.invoices')]
        else decisions=[d(q,'today.tasks')]
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({selectedProgrammePresent:input.selectedProgrammePresent,previous:input.previous,decisions})
      }
      const frames=[...opts.history[0].text.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'حسب سجلك الحالي '+[...f[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join(' و')+'.'}))})
      const slots=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(match=>match[0])
      return 'حسب سجلك الحالي '+slots.join(' و')+'.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(question,history=[],programId){
      current=new Request('https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',
          accountId:'مزور',tasks:[{title:'مزور'}],question,voice,programId,history,previous:history.at(-1)})})
      const response=await POST(current)
      assert.equal(response.status,200)
      return response.json()
    }
    for(;index<5;index++){
      voice=index%2===1
      const body=await ask('شو علي اليوم؟')
      assert.equal(body.source,'ai')
      assert.ok(body.answer.includes('فاتورة خاصة '+index))
      assert.doesNotMatch(body.answer,/غير متعلق|internal-|private-bill|813|مزور/)
    }
    const failed=await ask('شو علي اليوم؟')
    assert.equal(failed.source,'records')
    assert.equal(failed.outcome,'unavailable') // ordered path: agenda failure is the part outcome, metrics carry no private detail
    assert.equal(metrics.at(-1).agendaReadFailed,true,'single agenda 503 increments safe retrieval counter')
    assert.equal(metrics.at(-1).retrievalFailed,true)
    assert.doesNotMatch(failed.answer,/لا تظهر تذكيرات|فاتورة خاصة/)
    await ask('شو وضع المقر اليوم؟')
    assert.equal(reads,16) // 5 answers x (initial+2 guard re-reads) + 1 failed initial
    index=6
    const history=['سؤال قديم','امتحاناتي','كم ضايل','ملفي','التسجيل','حسابي','الرسوم','التقسيط','كتبي','شو علي اليوم؟']
    const fresh=await ask('طيب شو بقي؟',history)
    assert.equal(fresh.source,'ai')
    assert.ok(fresh.answer.includes('فاتورة خاصة 6'))
    assert.equal(reads,19)
    await ask('طيب شو بقي؟',[...history,'كم دفعت؟'])
    await ask('شو علي اليوم بدون الفواتير؟',history)
    assert.equal(reads,19)
    index=7
    const compound=await ask('شو علي اليوم وكم دفعت؟')
    assert.ok(compound.answer.includes('فاتورة خاصة 7'))
    assert.equal(reads,22)
    assert.match(compound.answer,/813.00 USD/)
    index=8
    const partial=await ask('شو علي اليوم وكم دفعت؟')
    assert.match(partial.answer,/813.00 USD/)
    assert.equal(partial.parts[0].outcome,'unavailable')
    assert.equal(metrics.at(-1).agendaReadFailed,true,'partial agenda 503 increments safe retrieval counter')
    assert.equal(metrics.at(-1).retrievalFailed,true)
    assert.match(partial.answer,/تعذّرت قراءة (مهام|المصدر الرسمي)/)
    assert.doesNotMatch(partial.answer,/فاتورة خاصة 7|لا تظهر تذكيرات/)
    assert.doesNotMatch(JSON.stringify(metrics),/سري|internal-|فاتورة خاصة/)
    index=9
    const ambient=await ask('شو علي اليوم؟',[],'p')
    assert.match(ambient.answer,/دعوة شخصية/)
    assert.equal(todayScopes.at(-1),'account:','general today is not narrowed by UI programme')
    assert.doesNotMatch(ambient.answer,/لا تظهر تذكيرات/)
    index=10
    const scoped=await ask('شو علي اليوم في هالبرنامج؟',[],'p')
    assert.match(scoped.answer,/رسوم البرنامج/)
    assert.doesNotMatch(scoped.answer,/دعوة شخصية|برنامج ثانٍ/)
    const novelScope=await ask('شو علي اليوم ضمن مساري المختار؟',[],'p')
    assert.match(novelScope.answer,/رسوم البرنامج/)
    assert.doesNotMatch(novelScope.answer,/دعوة شخصية|برنامج ثانٍ/)
    assert.equal(todayScopes.at(-1),'programme:p','semantic programme scope reaches actual today reader')
    const sameScope=await ask('طيب شو بقي؟',['شو علي اليوم في هالبرنامج؟'],'p')
    assert.match(sameScope.answer,/رسوم البرنامج/)
    assert.doesNotMatch(sameScope.answer,/دعوة شخصية|برنامج ثانٍ/)
    // A reference follow-up may change intent scope while keeping the
    // same service/position. The inherited operation must not be
    // proven by service alone: rebuild to the newly proposed scope.
    const accountToProgramme=await ask('طيب وين وصلت؟',['شو علي اليوم؟'],'p')
    assert.equal(todayScopes.at(-1),'programme:p','account antecedent rebuilds to proposed programme scope')
    assert.doesNotMatch(accountToProgramme.answer,/دعوة شخصية|برنامج ثانٍ/)
    const beforeWidening=reads
    const rejectedWidening=await ask('طيب وين وصلت؟',['شو علي اليوم في هالبرنامج؟'],'p')
    assert.equal(rejectedWidening.outcome,'clarify');assert.equal(reads,beforeWidening);assert.doesNotMatch(rejectedWidening.answer,/دعوة شخصية|برنامج ثانٍ/)
    const programmeToAccount=await ask('شو كل مهامي بحسابي بالكامل؟',['شو علي اليوم في هالبرنامج؟'],'p')
    assert.equal(todayScopes.at(-1),'account:','explicit account-wide wording permits broadening')
    assert.match(programmeToAccount.answer,/دعوة شخصية/)
    const noScope=await ask('شو علي اليوم في هالبرنامج؟')
    // Single enrolled programme is the only bound scope, so the
    // scoped wording resolves to it without leaking other tasks.
    assert.match(noScope.answer,/رسوم البرنامج/)
    assert.doesNotMatch(noScope.answer,/دعوة شخصية|برنامج ثانٍ/)
    index=11
    const programFinance=await ask('شو علي اليوم، وكم دفعت في هالبرنامج؟',[],'p')
    assert.match(programFinance.answer,/دعوة شخصية/)
    assert.match(programFinance.answer,/813.00 USD/)
    index=12
    const examUnavailable=await ask('شو علي اليوم، وشو امتحاناتي؟',[],'p')
    assert.equal(examUnavailable.source,'ai')
    assert.match(examUnavailable.answer,/دعوة شخصية/)
    assert.match(examUnavailable.answer,/تعذّرت قراءة (الامتحانات|سجل الامتحانات)/)
    assert.doesNotMatch(examUnavailable.answer,/لا امتحانات|لا يوجد امتحان/)
    index=13
    const bothUnavailable=await ask('شو علي اليوم، وشو امتحاناتي؟',[],'p')
    assert.match(bothUnavailable.answer,/تعذّرت قراءة (مهام اليوم|المصدر الرسمي)/)
    assert.match(bothUnavailable.answer,/تعذّرت قراءة (الامتحانات|سجل الامتحانات)/)
    assert.doesNotMatch(bothUnavailable.answer,/جواب غير متعلق|دعوة شخصية|لا امتحانات|لا تظهر تذكيرات|لا يوجد امتحان/)
    index=14
    const agendaUnavailable=await ask('شو علي اليوم، وشو امتحاناتي؟',[],'p')
    assert.match(agendaUnavailable.answer,/تعذّرت قراءة (مهام اليوم|المصدر الرسمي)/)
    assert.match(agendaUnavailable.answer,/اختبار مصرح/)
    assert.doesNotMatch(agendaUnavailable.answer,/تعذّرت قراءة (الامتحانات|سجل الامتحانات)|internal-exam/);assert.equal(supervisorReads,0);assert.ok(understanding>=15)
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect(result.exitCode,new TextDecoder().decode(result.stderr)).toBe(0)
})
