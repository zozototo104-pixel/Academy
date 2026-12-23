import { test, expect } from 'bun:test'
import { directory } from '../../src/components/campus/campus-data'
import { answerCampusQuestion, parseCampusQuestion } from '../../src/lib/campus-talk'

const context = {
  name: 'طالب', programs: [{ id: 'a', title: 'المحاسبة', supervisor: 'س' }, { id: 'b', title: 'الأدب', supervisor: 'ص' }],
  cards: [
    { desk: 'finance-scholarships', programId: 'a', title: 'فاتورة سابقة', detail: '100 USD', label: 'مراجعة الفاتورة', href: '/dashboard?tab=payments' },
    { desk: 'admissions-officer', programId: 'b', title: 'الأدب', detail: '200 دولار', label: 'فتح طلب الالتحاق', href: '/apply?program=b' },
  ],
}

test('every office shortcut has an answer, including reception and administration', () => {
  for (const office of directory) for (const topic of office.topics) {
    const q = parseCampusQuestion({ desk: office.id, question: topic.question, programId: 'a' })!
    const result = answerCampusQuestion(q, context)!
    expect(result.intent).toBeTruthy()
    expect(result.answer).not.toContain('لم أتمكن')
  }
})

test('tuition never reuses invoice amounts, and conflicting selections require clarification', () => {
  const ask = (question: string) => answerCampusQuestion({ desk: 'reception', question, programId: 'a' }, context)!
  expect(ask('كم رسوم برنامج جديد؟').answer).not.toContain('100')
  expect(ask('كم سعر الأدب؟').answer).toContain('200')
  expect(ask('كم علي؟').answer).toContain('100')
  expect(ask('من مشرف الأدب؟').answer).toContain('اختر البرنامج')
  expect(ask('وين المالية؟').desk).toBe('finance-scholarships')
  expect(ask('نسيت الباسورد').desk).toBe('support')
})

test('guest and student use platform AI with public context, isolated actions and fail-closed fallback', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request }))
    let permission=null
    mock.module("@/lib/campus-hub",()=>({deskProfile:async()=>permission?{voice:false,ai:false,faq:[]}:{instructions:'PRIVATE_DESK_STYLE',faq:[{q:'كيف أختار التخصص المناسب إلي؟',a:'إرشاد معتمد'}]},countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/campus-access',()=>({voicePermission:async()=>permission}))
    let student = false
    mock.module('@/lib/campus-context', () => ({readCampusContext: async () => student ?
      {name:'PRIVATE_NAME',role:'STUDENT',programs:[{id:'account',title:'Course',supervisor:'PRIVATE_SUPERVISOR'}],
       cards:[{desk:'finance-scholarships',programId:'account',title:'PRIVATE_INVOICE',detail:'987 USD',label:'مراجعة الفاتورة',href:'/dashboard?tab=payments'}]}
      : {name:null,role:'GUEST',programs:[],cards:[]}}))
    // The typed reader is the authoritative finance boundary; a mocked
    // context card alone must not evade its owner/role guard.
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async()=>student
      ? {status:'ok',scope:'account',truncated:false,invoices:[{invoiceNo:'PRIVATE_INVOICE',
        programId:'account',purpose:'TUITION',paymentStatus:'UNPAID',
        proofStatus:null,amountCents:98700,currency:'USD',refundStatus:null}]}
      : {status:'not_accessible'}}))
    mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>student
      ? {status:'ok',scope:'account',truncated:false,requests:[]}
      : {status:'not_accessible'}}))
    let calls = 0, response = 'يمكنك متابعة الخطوات عبر مكتب القبول.'
    mock.module('@/lib/open-source-llm', () => ({localChatComplete: async opts => {
      assert.equal(opts.loopbackOnly,true)
      return ''
    }}))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async topic => {
        assert.ok(!/PRIVATE|المناسب إلي|معنى فاتورتي|شو الخطوة/.test(topic))
        return 'OFFICIAL'
      },
      buildPlatformAgentSystem: (role, data) => role + ' ' + data,
    }))
    mock.module('@/lib/text-ai', () => ({textAiComplete: async input => {
      calls++
      if(input.system.includes('مخطط دلالي')) return JSON.stringify({tools:[{name:'account.context'}],excluded:[]})
      assert.equal(input.confirmedFreeOnly,undefined)
      assert.equal(input.storedFreeRankingOnly,undefined)
      assert.equal(input.purpose,"CHAT")
      assert.equal(input.taskLevel,"GENERAL")
      assert.equal(input.preserveDbSettingsConnectionError,true)
      for (const key of ["skipAutoSelection","preferredModels","preferredProviders","restrictToModels"]) assert.equal(input[key],undefined)
      assert.match(input.history[0].text,/أختار التخصص|فاتورتي|كيف أسجل|قيمة حساسة محجوبة/)
      assert.doesNotMatch(JSON.stringify(input),/PRIVATE_DESK_STYLE|PRIVATE_NAME|PRIVATE_SUPERVISOR|PRIVATE_INVOICE|إرشاد معتمد/)
      assert.ok(input.system.includes('ADMISSIONS OFFICIAL'))
      assert.ok(input.system.includes('الرد الظاهر الوحيد'))
      assert.ok(!/PRIVATE|شو الخطوة|987 USD/.test(JSON.stringify(input)))
      if (!response) throw Object.assign(Error('database unavailable'),{code:'P1001'})
      const tokens=[...input.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      return response.startsWith('يمكنك') ? response+(tokens.length?' '+tokens.join(' '):'') : response
    }}))
    const {POST} = await import('./src/app/api/campus/talk/route')
    const ask = async question => (await POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({desk:'admissions-officer',question,userId:'PRIVATE_OVERRIDE',previous:'شو الخطوة التالية؟'})
    }))).json()
    const visitor=await ask('كيف أختار التخصص المناسب إلي؟')
    assert.equal(visitor.source,'ai')
    assert.ok(!visitor.answer.includes('شرح إضافي') && !visitor.answer.includes('من إدارة المكتب') && visitor.answer.includes(response))
    assert.ok(!visitor.answer.includes('إرشاد معتمد'))
    const blocked = await POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({desk:'reception',question:'كيف أسجل؟',voice:true,active:true})
    }))
    assert.equal(blocked.status,403)
    const call=desk=>POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk,question:'كيف أسجل؟',voice:true})}))
    permission='member'
    assert.equal((await call('reception')).status,403)
    permission='admin'
    const {directory}=await import('./src/components/campus/campus-data')
    for(const office of directory)assert.equal((await call(office.id)).status,200)
    permission=null
    student = true
    const q = 'شو معنى فاتورتي وكيف أسددها؟'
    const good = await ask(q)
    assert.equal(good.source,'ai')
    assert.ok(good.answer.includes('987.00 USD') && good.answer.includes(response) && !good.answer.includes('شرح إضافي'))
    assert.equal(good.actions[0].href,'/dashboard?tab=payments')
    for (response of ['ادفع 555 دولار','https://example.invalid','تم اعتماد منحتك','']) {
      const safe = await ask(q)
      assert.equal(safe.source,'records')
      assert.match(safe.answer,/تعذّر/)
      assert.ok(!safe.answer.includes('987.00 USD'))
      assert.deepEqual(safe.actions, good.actions)
    }
    response='يمكنك متابعة الخطوات عبر مكتب القبول.'
    const protectedTurn=await ask('رقم هويتي 12345678')
    assert.equal(protectedTurn.outcome,'clarify');assert.equal(protectedTurn.source,'records')
    assert.doesNotMatch(protectedTurn.answer,/12345678/)
    assert.equal(calls,6) // server-first pilot: one platform call per turn, even on failure
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
