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
    mock.module('@/app/api/campus/today/route',()=>({GET:async req=>{
      assert.equal(req,current)
      reads++
      if(index===5 || index===8) return new Response(null,{status:503})
      return Response.json({accountId:'internal-id',checkedAt:new Date().toISOString(),tasks:[
        {kind:'payment',programId:'p',programTitle:'مشروع سري',resourceId:'internal-invoice',title:'فاتورة خاصة '+index}
      ]})
    }}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>({
      status:'ok',scope:'account',truncated:false,invoices:[{invoiceNo:'private-bill',programId:'p',
        purpose:'TUITION',paymentStatus:'PAID',proofStatus:null,amountCents:81300,currency:'USD',refundStatus:null}]
    })}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      assert.doesNotMatch(JSON.stringify(opts),/سري|فاتورة خاصة|internal-|private-bill|813|مزور/)
      if(opts.system.includes('مخطط دلالي')) return JSON.stringify({tools:index>=7 ? [{name:'today.tasks'},{name:'finance.invoices'}] : [{name:'today.tasks'}]})
      return index>=7 ? 'حسب سجلك {{F1}} و{{F2}}.' : 'حسب مهامك الحالية {{F1}}.'
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(question,history=[]){
      current=new Request('https://campus.invalid/api/campus/talk',{method:'POST',
        headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',
          accountId:'مزور',tasks:[{title:'مزور'}],question,voice,history,previous:history.at(-1)})})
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
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect(result.exitCode,new TextDecoder().decode(result.stderr)).toBe(0)
})
