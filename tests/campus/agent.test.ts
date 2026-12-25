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

test('employee is the platform AI: whole conversation and account records, explicit failure', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request }))
    let permission=null
    mock.module("@/lib/campus-hub",()=>({deskProfile:async()=>permission?{voice:false,ai:true,faq:[]}:undefined,countCampus:async()=>null}))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/campus-access',()=>({voicePermission:async()=>permission}))
    let student = false
    mock.module('@/lib/campus-context', () => ({readCampusContext: async () => student ?
      {name:'PRIVATE_NAME',programs:[{id:'account',title:'Course',supervisor:'PRIVATE_SUPERVISOR'}],
       cards:[{desk:'finance-scholarships',programId:'account',title:'PRIVATE_INVOICE',detail:'987 USD',label:'مراجعة الفاتورة',href:'/dashboard?tab=payments'}]}
      : {name:null,programs:[],cards:[]}}))
    let calls = 0, fail = false
    mock.module('@/lib/text-ai', () => ({textAiComplete: async input => {
      calls++
      assert.equal(input.purpose,"CHAT")
      assert.equal(input.preserveDbSettingsConnectionError,true)
      assert.equal(input.json,true)
      // The employee sees the connected conversation and this account's
      // official platform records; it decides what it needs.
      assert.ok(input.history.length >= 1)
      if (student) assert.ok(JSON.stringify(input).includes('987 USD'))
      if (fail) throw Error('provider down')
      return JSON.stringify({answer:'رد طبيعي من بيانات حسابك',desk:'admissions-officer',actionIds:[0]})
    }}))
    const {POST} = await import('./src/app/api/campus/talk/route')
    const ask = async (question, history) => POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({desk:'admissions-officer',question,history,userId:'PRIVATE_OVERRIDE'})
    }))
    let res = await ask('كيف أختار التخصص المناسب إلي؟',[{role:'user',text:'أنا محتار'},{role:'model',text:'احكيلي أكثر'}])
    assert.equal(res.status,200)
    assert.equal((await res.json()).source,'ai')
    const blocked = await POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({desk:'reception',question:'كيف أسجل؟',voice:true})
    }))
    assert.equal(blocked.status,403)
    permission='member'
    const call=desk=>POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk,question:'كيف أسجل؟',voice:true})}))
    assert.equal((await call('reception')).status,403)
    permission='admin'
    const {directory}=await import('./src/components/campus/campus-data')
    for(const office of directory)assert.equal((await call(office.id)).status,200)
    permission=null
    student = true
    res = await ask('طيب والثانية؟ لا قصدي فاتورتي',[{role:'user',text:'شو المطلوب مني؟'},{role:'model',text:'عندك فاتورة'}])
    const good = await res.json()
    assert.equal(good.source,'ai')
    assert.equal(good.actions[0].href,'/dashboard?tab=payments')
    fail = true
    res = await ask('شو صار فيها؟',[])
    assert.equal(res.status,503)
    assert.ok((await res.json()).error.includes('تعذّر صياغة الذكاء'))
    assert.ok(calls > 3)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
