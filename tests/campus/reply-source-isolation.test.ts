import { expect, test } from 'bun:test'

test('each requested official source keeps its own outcome in a compound reply', () => {
  const run = Bun.spawnSync([process.execPath, '-e', String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let supportState='throws', financeState='ok', officeEnabled=true, role='STUDENT'
    const forwarded=[]
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({role:'STUDENT',cards:[]})}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:officeEnabled}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({
      supervisorRecords:async()=>({context:{role,programs:[{id:'p1',title:'QA برنامج'}],grantStatus:'verified',cards:[{programId:'p1',title:'QA_PUBLIC_GRANT',detail:'مقاعد متاحة',label:'مراجعة المنحة',href:'/apply?program=p1'}]},
        reply:{desk:'support',intent:'unknown',answer:'ما طابقت سؤالك',actions:[]}})
    }))
    mock.module('@/lib/campus-support-facts',()=>({readCampusSupportFacts:async()=>{
      if(supportState==='throws') throw Error('PRIVATE_SUPPORT_ERROR')
      if(supportState==='not_accessible') return {status:'not_accessible'}
      return {status:'ok',facts:{
        requests:{new:1,inProgress:2,contacted:0,closed:0,other:0,writtenReplies:1},
        complaints:{new:0,inProgress:0,contacted:0,closed:0,other:0,writtenReplies:0}
      }}
    }}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async programId=>{
      assert.equal(programId,'p1')
      if(financeState==='throws') throw Error('PRIVATE_FINANCE_ERROR')
      return {status:'ok',scope:'program',truncated:false,invoices:[{
        invoiceNo:'QA-PRIVATE-INVOICE',purpose:'TUITION',programId,paymentStatus:'PAID',
        proofStatus:null,amountCents:4200,currency:'USD',refundStatus:null}]}
    }}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      forwarded.push(JSON.stringify(opts))
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'support.status'},{name:'finance.invoices'}],excluded:[]})
      return 'حسب السجل: '+[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    let visibleActions=[]
    const ask=async(question='شو حالة طلبات الدعم؟ وشو وضع فاتورتي؟')=>{
      const response=await POST(new Request('https://campus.invalid/api/campus/talk',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
          desk:'support',programId:'p1',question
        })
      }))
      assert.equal(response.status,200)
      const data=await response.json()
      visibleActions=data.actions
      return data.answer
    }
    const supportLoss=await ask()
    assert.match(supportLoss,/QA-PRIVATE-INVOICE.*مدفوعة/)
    assert.match(supportLoss,/تعذّرت قراءة.*طلبات الدعم/)
    assert.doesNotMatch(supportLoss,/ما طابقت|لا تظهر لك طلبات|PRIVATE_SUPPORT_ERROR/)
    supportState='ok'
    financeState='throws'
    const financeLoss=await ask()
    assert.match(financeLoss,/طلبات الدعم.*المجموع 3/)
    assert.match(financeLoss,/تعذّرت قراءة.*فواتيرك/)
    assert.doesNotMatch(financeLoss,/لا تظهر لك فواتير|PRIVATE_FINANCE_ERROR/)
    supportState='not_accessible'
    financeState='ok'
    const denied=await ask()
    assert.match(denied,/QA-PRIVATE-INVOICE.*مدفوعة/)
    assert.match(denied,/غير متاحة/)
    assert.doesNotMatch(denied,/تعذّرت قراءة.*الدعم/)
    const helpAndBill=await ask('نسيت كلمة المرور وكم قيمة فاتورتي؟')
    assert.match(helpAndBill,/استعادة كلمة المرور.*QA-PRIVATE-INVOICE/)
    assert.doesNotMatch(helpAndBill,/خطة الرسوم|حالة طلبات الدعم/)
    assert.deepEqual(visibleActions.map(a=>a.href),['/forgot-password'])
    const grantsAndApply=await ask('شو المنح المتاحة وكيف أسجل؟')
    assert.match(grantsAndApply,/QA_PUBLIC_GRANT.*اختر البرنامج/)
    assert.doesNotMatch(grantsAndApply,/غير متاحة من جلستك|تعذّرت قراءة/)
    assert.deepEqual(visibleActions.map(a=>a.href),['/apply'])
    assert.doesNotMatch(forwarded.join(' '),/QA-PRIVATE-INVOICE|PRIVATE_SUPPORT_ERROR|PRIVATE_FINANCE_ERROR/)
    officeEnabled=false
    role='GUEST'
    const providerCalls=forwarded.length
    const noAI=await ask('نسيت كلمة المرور، كيف أسجل؟')
    assert.match(noAI,/متوقف في إعدادات الإدارة/)
    assert.deepEqual(visibleActions.map(a=>a.href),['/forgot-password','/apply'])
    await ask('ما بدي استعادة كلمة المرور')
    assert.deepEqual(visibleActions,[])
    await ask('كيف أسجل الدخول؟')
    assert.deepEqual(visibleActions,[])
    for (const blockedRole of ['ADMIN','SUPERVISOR','DISABLED']) {
      role=blockedRole
      await ask('كيف أسجل؟')
      assert.deepEqual(visibleActions,[])
    }
    assert.equal(forwarded.length,providerCalls)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
