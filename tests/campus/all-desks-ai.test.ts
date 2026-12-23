import { expect, test } from 'bun:test'

// Exercise the real HTTP handler, composer and masking. Isolate mocks from
// the other test files. No accounts, credentials, network or provider fees.
test('all campus offices compose suggestions and free questions from the current authorized record', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const offices = ['reception','admissions-officer','finance-scholarships','academic-supervisor','advisor',
      'lecturer','exams-appeals','research','administration','support']
    const roles = ['GUEST','STUDENT','SUPERVISOR','ADMIN']
    const suggestion = 'شو وضع المقر اليوم؟'
    let role, calls = 0, count = 2410, enabled = true, allowed = true
    mock.module('@/lib/campus-rate-limit', () => ({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub', () => ({
      countCampus:async()=>null,deskProfile:async()=>({ai:enabled,faq:[{q:suggestion,a:'قيمة قالب ثابتة 900'}]})
    }))
    mock.module('@/lib/supervisor-records',()=>({
      supervisorRecords:async(_,q)=>({
        context:{role,name:'اسم تجريبي',programs:[{title:'برنامج افتراضي'}]},
        reply:allowed?{desk:q.desk,intent:'staff',actions:[],answer:'تفصيل خاص من سجل العمل '+count}:null
      })
    }))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async options=>{
      calls++
      assert.doesNotMatch(options.system,/مخطط دلالي/,'no external campus planner at any desk')
      const payload=JSON.stringify([options.system,options.history])
      assert.doesNotMatch(payload,/اسم تجريبي|برنامج افتراضي|معرف_خاص|تفصيل خاص|ضوء البنفسج|قيمة قالب ثابتة|900/)
      assert.ok(!payload.includes(String(count)))
      const tokens=[...new Set(options.history[0].text.match(/\\{\\{F\\d+\\}\\}/g))]
      return 'حصيلة المتابعة الآن '+tokens.join(' و')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(desk,question,source='suggestion'){
      return POST(new Request('https://campus.invalid/api/campus/talk',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({desk,question,programId:'معرف_خاص',source,answer:'جواب من العميل'})
      }))
    }
    for(const actor of roles){
      role=actor
      for(const desk of offices) for(const question of [suggestion,'هل في مشاكل في برنامج افتراضي؟ ضوء البنفسج']){
        count++
        const before=calls
        const response=await ask(desk,question)
        assert.equal(response.status,200)
        const out=await response.json()
        assert.equal(calls,before+1,desk+' '+actor+' must invoke the central AI once')
        assert.equal(out.source,'ai')
        assert.equal(out.answer,'حصيلة المتابعة الآن تفصيل خاص من سجل العمل '+count)
      }
    }
    // الملك's case: the same suggested and typed question must follow the
    // switched account record (131, then 252), never the fixed FAQ value.
    for(const source of ['suggestion','typed']) for(const record of [131,252]){
      count=record
      const out=await (await ask('administration',suggestion,source)).json()
      assert.equal(out.source,'ai')
      assert.equal(out.answer,'حصيلة المتابعة الآن تفصيل خاص من سجل العمل '+record)
      assert.ok(!out.answer.includes('900'))
    }
    const before=calls
    allowed=false
    assert.equal((await ask('reception',suggestion)).status,403)
    allowed=true
    enabled=false
    const disabled=await ask('support',suggestion)
    assert.notEqual((await disabled.json()).source,'ai')
    assert.equal(calls,before)
  `])
  if (result.exitCode) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
