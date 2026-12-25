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
    let role, calls = 0, understanding = 0, supervisorReads = 0, count = 2410, enabled = true, allowed = true
    const actor=()=>role==='GUEST'?null:{id:'owner',role,status:'ACTIVE',email:'owner@example.invalid',emailVerifiedAt:new Date()}
    mock.module('@/lib/campus-rate-limit', () => ({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub', () => ({
      countCampus:async()=>null,deskProfile:async()=>({ai:enabled,voice:false,instructions:'',faq:[{q:suggestion,a:'قيمة قالب ثابتة 900'}]})
    }))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor(),getCurrentUser:async()=>actor()}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      if(!allowed)throw Error('programme not in session')
      assert.deepEqual([...new Set(services)],['account.context'])
      return {context:{role,name:'اسم تجريبي',programs:[{id:'p1',title:'برنامج آخر',state:'active',study:true}],cards:[]},
        binding:{actorId:user?.id??null,role,publicProgramIds:[],enrolled:role==='STUDENT'?[{programId:'p1',enrollmentId:'e1'}]:[],admissions:[]},minimalBinding:true}}}))
    mock.module('@/lib/campus-account-status',()=>({
      campusAccountInquiry:()=>false,
      readBoundCampusAccount:async(scope)=>{assert.equal(scope.role,role);return [{type:'account_context',source:'official-account-status',value:'تفصيل خاص من سجل العمل '+count,outcome:'answer'}]},
      verifyCampusAccountScope:async()=>'allowed',
    }))
    mock.module('@/lib/supervisor-records',()=>({
      supervisorRecords:async(_,q)=>{supervisorReads++;return {
        context:{role,name:'اسم تجريبي',programs:[{title:'برنامج افتراضي'}]},
        reply:allowed?{desk:q.desk,intent:'staff',actions:[],answer:'تفصيل خاص من سجل العمل '+count}:null
      }}
    }))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async options=>{
      assert.doesNotMatch(options.system,/مخطط دلالي/,'no external campus planner at any desk')
      // Understanding and composition receive the asker's own full
      // question verbatim; name, client ids, record detail, FAQ
      // template and count stay out of both stages.
      const payload=JSON.stringify([options.system,options.history]).replace(/nonce[^,}]+/g,'nonce').replace(/\\[\\[\\/?C[A-Za-z0-9]+:\\d+\\]\\]/g,'')
      assert.doesNotMatch(payload,/اسم تجريبي|معرف_خاص|تفصيل خاص|قيمة قالب ثابتة|900/)
      assert.ok(!payload.includes(String(count)))
      if(options.system.includes('عقل فهم واحد')){
        understanding++
        const input=JSON.parse(options.history[0].text)
        assert.equal(input.askerRole,role)
        return JSON.stringify({mode:'tools',decisions:[{index:1,text:input.question,polarity:'positive',owner:role==='GUEST'?'public':'self',service:'account.context',scope:role==='GUEST'?'public':'account',parameters:{focus:'identity'},confidence:0.95}]})
      }
      calls++
      const frames=[...options.history[0].text.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'حصيلة المتابعة الآن '+[...f[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join(' و')}))})
      const tokens=[...new Set(options.history[0].text.match(/\\{\\{F\\d+\\}\\}/g))]
      return 'حصيلة المتابعة الآن '+tokens.join(' و')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    async function ask(desk,question,source='suggestion'){
      return POST(new Request('https://campus.invalid/api/campus/talk',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({desk,question,programId:'p1',userId:'معرف_خاص',source,answer:'جواب من العميل'})
      }))
    }
    for(const actor of roles){
      role=actor
      for(const desk of offices) for(const question of [suggestion,'هل في مشاكل ضوء البنفسج؟']){
        count++
        const before=calls,beforeUnderstanding=understanding
        const response=await ask(desk,question)
        assert.equal(response.status,200)
        const out=await response.json()
        assert.equal(understanding,beforeUnderstanding+1,desk+' '+actor+' must understand once')
        assert.equal(calls,before+1,desk+' '+actor+' must compose once')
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
    const before=calls,beforeUnderstanding=understanding,beforeSupervisor=supervisorReads
    allowed=false
    const denied=await (await ask('reception',suggestion)).json()
    assert.equal(denied.outcome,'unavailable')
    assert.equal(calls,before,'no composition when binding fails')
    allowed=true
    enabled=false
    const disabled=await ask('support',suggestion)
    assert.notEqual((await disabled.json()).source,'ai')
    assert.equal(calls,before)
    assert.equal(understanding,beforeUnderstanding+1,'only the denied AI turn understood; disabled desk uses legacy')
    assert.equal(supervisorReads,beforeSupervisor+1,'legacy path only when ai=false')
  `])
  if (result.exitCode) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
