import {test,expect} from 'bun:test'

test('agenda at the talk endpoint follows each session read, masks values and fails closed',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    let index=0, reads=0, current, voice=false, metrics=[]
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-access',()=>({voicePermission:async()=>'member'}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:true,faq:[]}),
      countCampus:async(desk,event,timing)=>metrics.push(timing)}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context:{role:'STUDENT',name:'اسم سري',programs:[],cards:[]},
      reply:{desk:'reception',intent:'unknown',actions:[],answer:'جواب غير متعلق'}
    })}))
    mock.module('@/lib/campus-context',()=>({readCampusExamFacts:async ()=>
      index===14 ? {status:'ok',facts:[{examId:'internal-exam',programId:'p',unitId:null,kind:'SEMESTER',
        semester:1,title:'اختبار مصرح',attempts:{completed:0,maximum:2,remaining:2},gradeReviewPending:false,status:'AVAILABLE'}]} :
        {status:'unavailable'}
    }))
    mock.module('@/app/api/campus/today/route',()=>({GET:async req=>{
      assert.equal(req,current)
      reads++
      if(index===5 || index===8 || index===13 || index===14) return new Response(null,{status:503})
      const now=new Date()
      if(index>=9) {
        const invite={kind:'meeting',scope:'general',resourceId:'internal-meeting',title:'دعوة شخصية',
          dueAt:new Date(+now+300000).toISOString()}
        const payment=(programId,title)=>({kind:'payment',programId,programTitle:'مشروع سري',resourceId:'internal-'+programId,title})
        return Response.json({accountId:'internal-id',checkedAt:now.toISOString(),tasks:[9,11,12].includes(index) ? [invite] : [invite,payment('p','رسوم البرنامج'),payment('p2','رسوم من برنامج ثانٍ')]})
      }
      return Response.json({accountId:'internal-id',checkedAt:now.toISOString(),tasks:[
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
      // not numeric call metadata: deadlineMs can contain «813» by
      // chance and must not masquerade as a leaked private value.
      assert.doesNotMatch(JSON.stringify({system:opts.system,history:opts.history}),/سري|فاتورة خاصة|internal-|private-bill|813|مزور|دعوة شخصية|برنامج ثانٍ/)
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:index>=12
        ? [{name:'today.tasks'},{name:'exams.list'}]
        : [7,8,11].includes(index) ? [{name:'today.tasks'},{name:'finance.invoices'}] : [{name:'today.tasks'}]})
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
    assert.equal(metrics.at(-1).failure,'retrieval_failed')
    assert.doesNotMatch(failed.answer,/لا تظهر تذكيرات|فاتورة خاصة/)
    await ask('شو وضع المقر اليوم؟')
    assert.equal(reads,6)
    index=6
    const history=['سؤال قديم','امتحاناتي','كم ضايل','ملفي','التسجيل','حسابي','الرسوم','التقسيط','كتبي','شو علي اليوم؟']
    const fresh=await ask('طيب شو بقي؟',history)
    assert.equal(fresh.source,'ai')
    assert.ok(fresh.answer.includes('فاتورة خاصة 6'))
    assert.equal(reads,7)
    await ask('طيب شو بقي؟',[...history,'كم دفعت؟'])
    await ask('شو علي اليوم بدون الفواتير؟',history)
    assert.equal(reads,7)
    index=7
    const compound=await ask('شو علي اليوم وكم دفعت؟')
    assert.ok(compound.answer.includes('فاتورة خاصة 7'))
    assert.equal(reads,8)
    assert.match(compound.answer,/813.00 USD/)
    index=8
    const partial=await ask('شو علي اليوم وكم دفعت؟')
    assert.match(partial.answer,/813.00 USD/)
    assert.equal(metrics.at(-1).agendaReadFailed,true)
    assert.match(partial.answer,/تعذّرت قراءة مهام/)
    assert.doesNotMatch(partial.answer,/فاتورة خاصة 7|لا تظهر تذكيرات/)
    assert.doesNotMatch(JSON.stringify(metrics),/سري|internal-|فاتورة خاصة/)
    index=9
    const ambient=await ask('شو علي اليوم؟',[],'p')
    assert.match(ambient.answer,/دعوة شخصية/)
    assert.doesNotMatch(ambient.answer,/لا تظهر تذكيرات/)
    index=10
    const scoped=await ask('شو علي اليوم في هالبرنامج؟',[],'p')
    assert.match(scoped.answer,/رسوم البرنامج/)
    assert.doesNotMatch(scoped.answer,/دعوة شخصية|برنامج ثانٍ/)
    const sameScope=await ask('طيب شو بقي؟',['شو علي اليوم في هالبرنامج؟'],'p')
    assert.match(sameScope.answer,/رسوم البرنامج/)
    assert.doesNotMatch(sameScope.answer,/دعوة شخصية|برنامج ثانٍ/)
    const noScope=await ask('شو علي اليوم في هالبرنامج؟')
    assert.match(noScope.answer,/حدّد البرنامج/)
    assert.doesNotMatch(noScope.answer,/دعوة شخصية|برنامج ثانٍ/)
    index=11
    const programFinance=await ask('شو علي اليوم، وكم دفعت في هالبرنامج؟',[],'p')
    assert.match(programFinance.answer,/دعوة شخصية/)
    assert.match(programFinance.answer,/813.00 USD/)
    index=12
    const examUnavailable=await ask('شو علي اليوم، وشو امتحاناتي؟',[],'p')
    assert.equal(examUnavailable.source,'ai')
    assert.match(examUnavailable.answer,/دعوة شخصية/)
    assert.match(examUnavailable.answer,/تعذّرت قراءة الامتحانات/)
    assert.doesNotMatch(examUnavailable.answer,/لا امتحانات|لا يوجد امتحان/)
    index=13
    const bothUnavailable=await ask('شو علي اليوم، وشو امتحاناتي؟',[],'p')
    assert.match(bothUnavailable.answer,/تعذّرت قراءة مهام اليوم/)
    assert.match(bothUnavailable.answer,/تعذّرت قراءة الامتحانات/)
    assert.doesNotMatch(bothUnavailable.answer,/جواب غير متعلق|دعوة شخصية|لا امتحانات|لا تظهر تذكيرات|لا يوجد امتحان/)
    index=14
    const agendaUnavailable=await ask('شو علي اليوم، وشو امتحاناتي؟',[],'p')
    assert.match(agendaUnavailable.answer,/تعذّرت قراءة مهام اليوم/)
    assert.match(agendaUnavailable.answer,/اختبار مصرح/)
    assert.doesNotMatch(agendaUnavailable.answer,/تعذّرت قراءة الامتحانات|internal-exam/)
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect(result.exitCode,new TextDecoder().decode(result.stderr)).toBe(0)
})
