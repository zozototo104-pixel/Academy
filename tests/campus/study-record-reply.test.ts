import { test, expect } from 'bun:test'

test('platform chat uses the authorized program in text, streamed and voice replies without sending the record', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    let remaining=2, providerCalls=0, down=false, providerAvailable=false
    const writes=[]
    mock.module('@/lib/db',()=>({db:{
      chatMessage:{findMany:async()=>[],create:async({data})=>{writes.push(data);return {id:'saved'}}},
      $transaction:async promises=>Promise.all(promises)
    }}))
    mock.module('@/lib/auth',()=>({requireUser:async()=>({id:'private-user',role:'STUDENT'})}))
    mock.module('@/lib/student-ai-access',()=>({requireStudentAiSupervisorAccess:async()=>({})}))
    mock.module('@/lib/rate-limit',()=>({enforceDatabaseApiRateLimit:async()=>null}))
    mock.module('@/lib/ai-usage-accounting',()=>({enforceAiUserDailyCostCap:async()=>{},recordAiUsage:async()=>{}}))
    mock.module('@/lib/supervisor-ai',()=>({updateStudentAcademicMemory:async()=>{}}))
    mock.module('@/lib/human-handoff',()=>({
      createHumanHandoffRequest:async()=>{},hasPendingPlatformChatHandoffDetailsPrompt:()=>false,
      hasRecentHumanHandoffRequest:async()=>false,getHumanHandoffConfirmationReply:()=>'',
      looksLikePlatformChatHandoffDetails:()=>false,wantsPlatformChatHumanSupport:()=>false,
      withHumanHandoffActiveNote:s=>s,
    }))
    mock.module('@/lib/platform-agent',()=>({
      platformAgentComplete:async()=>assert.fail(),platformAgentStream:async()=>assert.fail(),
      buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'',
    }))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async options=>{
      assert.equal(options.confirmedFreeOnly,undefined)
      assert.equal(options.storedFreeRankingOnly,undefined)
      if(!providerAvailable) throw Error('TEXT_AI_ROUTER_NOT_CONFIGURED')
      providerCalls++
      if(down) throw Error('offline')
      assert.doesNotMatch(JSON.stringify(options),/private-user|حاسوب|روبوت|الفيزياء|الفاتورة|بيان سري|المتبقي/)
      if(options.system.includes('مخطط دلالي')) return JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})
      assert.match(options.history[0].text,/محاولة/)
      const tokens=[...options.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]); return 'بالنسبة للمحاولات، هذه تفاصيل كل امتحان. '+tokens.join(' ')
    }}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>({
      role:'STUDENT',name:'بيان سري',
      programs:['حاسوب','روبوت'].map(id=>({id,title:id,state:'active',study:true})),
      cards:[
        {desk:'exams-appeals',programId:'حاسوب',title:'حاسوب',label:'امتحانات البرنامج',
          detail:'الفيزياء المتبقي '+remaining+'، الكيمياء المتبقي ٣',href:'/dashboard/program/one'},
        {desk:'exams-appeals',programId:'روبوت',title:'روبوت',label:'امتحانات البرنامج',
          detail:'المتبقي 5',href:'/dashboard/program/two'},
        {desk:'finance-scholarships',programId:'حاسوب',title:'حاسوب',label:'فاتورة',detail:'الفاتورة 700',href:'/payments'}
      ]
    })}))
    const {POST}=await import('./src/app/api/chat/route')
    const ask=(opts={})=>POST(new Request('https://campus.invalid/api/chat',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
        programId:'حاسوب',message:'كم محاولة بقيت لي؟',...opts
      })
    }))
    assert.equal((await ask()).status,503)
    assert.equal(providerCalls,0)
    providerAvailable=true
    for(const opts of [{},{stream:true},{mode:'VOICE'}]){
      remaining++
      const res=await ask(opts)
      assert.equal(res.status,200)
      const events=(await res.text()).trim().split('\\n').map(s=>JSON.parse(s))
      const answer=events[0].text??events[0].reply
      assert.ok(events.every(event=>event.kind==='STUDY_RECORD'))
      assert.equal(events.at(-1).source,'ai')
      assert.match(answer,/بالنسبة للمحاولات/)
      assert.ok(answer.includes('الفيزياء المتبقي '+remaining))
      assert.ok(answer.includes('الكيمياء المتبقي ٣'))
      assert.doesNotMatch(answer,/روبوت|الفاتورة/)
      assert.equal(writes.at(-1).kind,'STUDY_RECORD')
      assert.equal(writes.at(-1).content,answer)
    }
    assert.equal((await ask({programId:'غير متاح'})).status,403)
    assert.equal(providerCalls,6) // planner + composer per turn
    down=true
    for (const opts of [{stream:true},{mode:'VOICE'}]){
      const outage=await ask(opts)
      assert.equal(outage.status,503)
      assert.match(outage.headers.get('cache-control'),/no-store/)
      const body=await outage.json()
      assert.equal(body.code,'STUDY_RECORD_AI_UNAVAILABLE')
      assert.ok(body.record.includes('الفيزياء المتبقي '+remaining))
      assert.doesNotMatch(body.record,/روبوت|الفاتورة/)
      assert.equal(body.reply,undefined)
    }
    assert.equal(writes.length,6)
  `])
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
