import { expect, test } from 'bun:test'
import { campusRequestPlan, isUnscopedCampusRemainder } from '../../src/lib/campus-request-plan'
import { campusCohortLaunchFact } from '../../src/lib/campus-cohort-launch'
import type { CampusContext } from '../../src/lib/campus-context'

const waiting = (id: string, date?: string | null) => ({
  id, title: 'QA ' + id, state: 'waiting' as const, supervisor: null,
  cohortLaunch: date === null ? {status:'none' as const} : date ? {status:'approved' as const, startsAt:date} : undefined, studyMode: 'HUMAN_LECTURER', applicantOnly: true,
})
const ctx = (...programs: CampusContext['programs']) => ({ role: 'STUDENT', programs })
const start = '2027-01-15T12:00:00.000Z'

test('cohort launch is a distinct official read across new phrasings, not a lecture or application', () => {
  for (const q of ['كم وقت لاطلاق الدفعة؟','امتى دفعتي رح تنطلق؟','قديش ضايل لتبلش دفعتنا؟',
    'شو تاريخ بدء الفوج؟','هل في موعد لإطلاق الدفعة؟','متى بتفتح دفعتي؟']) {
    expect(campusRequestPlan(q)).toEqual({complete:true, clauses:[{topic:'admissions',operation:'cohort-launch'}]})
  }
  expect(campusRequestPlan('كم قيمة فاتورتي ومتى بتنطلق دفعتي؟').clauses.map(c=>c.operation))
    .toEqual(['invoice','cohort-launch'])
  expect(campusRequestPlan('متى محاضرتي؟').clauses.map(c=>c.operation)).toEqual(['schedule'])
  expect(campusRequestPlan('كم متبقي؟','موعد انطلاق دفعتي؟').clauses)
    .toEqual([{topic:'admissions',operation:'cohort-launch',relation:'previous-topic'}])
  for (const q of ['كم متبقي؟','طيب قديش؟','كم باقي؟','قديش ضايل؟'])
    expect(isUnscopedCampusRemainder(q)).toBeTrue()
  for (const q of ['كم متبقي من الرسوم؟','كم محاولة بقيت؟','متى بتفتح دفعتي؟'])
    expect(isUnscopedCampusRemainder(q)).toBeFalse()
})

test('own cohort date cannot be borrowed from a catalogue, another program or ambiguous scope', () => {
  const a = waiting('a', null), b = waiting('b', start)
  expect(campusCohortLaunchFact(ctx(a,b),'a').value).toContain('لا يظهر موعد إطلاق معتمد')
  const expected = new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeZone:'Asia/Gaza'}).format(new Date(start))
  expect(campusCohortLaunchFact(ctx(a,b),'b').value).toContain(expected)
  expect(campusCohortLaunchFact(ctx(a,b)).value).toContain('اختيار برنامج')
  expect(campusCohortLaunchFact(ctx(a,b),'outside').value).not.toContain(expected)
  expect(campusCohortLaunchFact(ctx(waiting('a')),'a').value).toContain('تعذّر التحقق')
  expect(campusCohortLaunchFact(ctx({...a,cohortLaunch:{status:'ambiguous'}}),'a').value).toContain('أكثر من طلب')
  expect(campusCohortLaunchFact(ctx({...b,state:'active'}),'b').value).not.toContain(expected)
  expect(campusCohortLaunchFact({role:'GUEST',programs:[b]},'b').value).not.toContain(expected)
})

test('route: ambiguous amount is a successful clarification without provider call; exact cohort source survives noisy planner', () => {
  const result=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let current={role:'STUDENT',name:'طالب QA',programs:[
      {id:'p1',title:'انتظار QA شخصي',supervisor:null,state:'waiting',studyMode:'HUMAN_LECTURER',applicantOnly:true,cohortLaunch:{status:'none'}},
      {id:'p2',title:'آخر QA شخصي',supervisor:null,state:'waiting',studyMode:'HUMAN_LECTURER',applicantOnly:true,cohortLaunch:{status:'approved',startsAt:'2027-02-28T12:00:00.000Z'}}
    ],cards:[]}
    let calls=0, sent=[]
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(req,q)=>({context:current,reply:{
      desk:q.desk,intent:'status',answer:'طلب الالتحاق في البرنامج الآخر، حالة القبول قيد المراجعة',actions:[]
    }})}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>{throw Error('No public catalogue for a personal launch')},buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(opts.system.includes('مخطط دلالي'))
        return JSON.stringify({tools:[{name:'programs.catalog'},{name:'admissions.status'}],excluded:[]})
      return 'الجواب من سجلك: '+[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(desk,question,programId,previous,extra={}){
      const res=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({desk,question,programId,previous,...extra})}))
      assert.equal(res.status,200);return res.json()
    }
    const studentContext = current
    const desks=['reception','admissions-officer','finance-scholarships','academic-supervisor',
      'advisor','lecturer','exams-appeals','research','administration','support']
    // Every speaking desk uses the same ambiguity contract, irrespective
    // of role or program. This is not a full semantic-answer matrix.
    for(const role of ['GUEST','VISITOR','UNVERIFIED','DISABLED','ADMIN','SUPERVISOR','STUDENT']){
      current=role==='STUDENT'?studentContext:{role,name:null,programs:[],cards:[]}
      for(const desk of desks){
        const clarify=await ask(desk,'قديش ضايل؟',role==='STUDENT'?'p1':undefined)
        assert.equal(clarify.outcome,'clarify');assert.equal(clarify.source,'records')
        assert.equal(calls,0);assert.deepEqual(clarify.actions,[])
      }
    }
    current=studentContext
    const compoundFollow=await ask('admissions-officer','كم متبقي؟','p1','كم قيمة فاتورتي ومتى بتنطلق دفعتي؟')
    assert.equal(compoundFollow.outcome,'clarify');assert.equal(calls,0)
    // A browser-supplied ambiguity hint may only remove the prior
    // topic; stale or contradictory history cannot restore it.
    for (const question of ['كم متبقي؟','شو صار فيها؟']) {
      const unresolved=await ask('admissions-officer',question,'p1','كم قيمة فاتورتي؟',{
        followUpContext:'ambiguous', history:['كم قيمة فاتورتي؟']
      })
      assert.equal(unresolved.outcome,'clarify');assert.equal(calls,0);assert.deepEqual(unresolved.actions,[])
    }
    current={...studentContext,programs:[{...studentContext.programs[0],cohortLaunch:undefined}]}
    const unavailable=await ask('admissions-officer','كم وقت لاطلاق الدفعة؟','p1')
    assert.equal(unavailable.outcome,'unavailable');assert.equal(calls,0)
    assert.match(unavailable.answer,/تعذّر التحقق/)
    current=studentContext
    const multiRequests= {...current, programs:[{...current.programs[0],cohortLaunch:{status:'ambiguous'}}]}
    current=multiRequests
    const ambiguous=await ask('admissions-officer','متى يبدأ الفوج؟','p1')
    // "يبدأ" is a new phrasal form; it must not silently select one request.
    assert.equal(ambiguous.outcome,'clarify');assert.equal(calls,0)
    current=studentContext
    const choose=await ask('admissions-officer','امتى بتنطلق دفعتي؟')
    assert.equal(choose.outcome,'clarify');assert.equal(calls,0)
    const base=await ask('admissions-officer','كم وقت لاطلاق الدفعة','p1')
    assert.equal(base.source,'ai');assert.match(base.answer,/لا يظهر موعد إطلاق معتمد/)
    assert.doesNotMatch(base.answer,/هويتك|طلب الالتحاق|البرنامج الآخر|آخر QA شخصي/)
    const other=await ask('lecturer','قديش ضايل لتبلش دفعتنا؟','p2')
    assert.equal(other.source,'ai');assert.match(other.answer,/موعد إطلاق دفعتك المعتمد/)
    assert.doesNotMatch(other.answer,/لا يظهر موعد إطلاق معتمد|هويتك|طلب الالتحاق/)
    assert.doesNotMatch(sent.join(' '),/طالب QA|انتظار QA شخصي|آخر QA شخصي|2027-02-28/)
  `], {cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
