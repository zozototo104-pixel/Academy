import {expect,test} from 'bun:test'

test('specific campus support requests read only the signed-in owner and never send a raw ticket ID to the model',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const own='c'+'a'.repeat(24),other='c'+'b'.repeat(24)
    let actor={id:'account-a',role:'STUDENT',status:'ACTIVE',emailVerifiedAt:new Date()},calls=0,reads=0,aggregate=0,examReads=0
    let rows=[{id:own,status:'IN_PROGRESS',createdAt:new Date('2026-12-20T12:00:00Z'),campusReply:{ticketId:own}},
      {id:'c'+'d'.repeat(24),status:'CLOSED',createdAt:new Date('2026-12-21T12:00:00Z'),campusReply:null}]
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>actor}))
    mock.module('@/lib/email-verification',()=>({shouldRequireEmailVerification:user=>!user.emailVerifiedAt}))
    mock.module('@/lib/db',()=>({db:{humanHandoffRequest:{findMany:async arg=>{
      reads++;assert.equal(arg.where.requesterId,actor.id);assert.equal(arg.where.source,'CAMPUS')
      assert.deepEqual(arg.select,{id:true,status:true,createdAt:true,campusReply:{select:{ticketId:true}}})
      const allowed=actor.id==='account-a'?rows:[]
      return (arg.where.id?allowed.filter(row=>arg.where.id.in.includes(row.id)):allowed).slice(0,arg.take)
    }}}}))
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/campus-context',()=>({readCampusExamFacts:async()=>{examReads++;throw Error('unrelated exam read')}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({context:{role:'STUDENT',name:'QA',programs:[],cards:[]},reply:{desk:'support',intent:'support',answer:'متابعة الطلب من السجل.',actions:[{label:'متابعة طلباتي',href:'/campus#review'}]}})}))
    mock.module('@/lib/campus-support-facts',()=>({readCampusSupportFacts:async()=>{aggregate++;return {status:'unavailable'}}}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++;assert.doesNotMatch(JSON.stringify(opts),new RegExp(own+'|'+other+'|account-a'))
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);return 'من السجل '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,previous)=>{const res=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'support',question,programId:'p',previous})}));assert.equal(res.status,200);return res.json()}
    const exact=await ask('شو صار بتذكرة الدعم '+own+'؟')
    assert.equal(exact.source,'ai');assert.match(exact.answer,/قيد المعالجة/);assert.match(exact.answer,/رد مكتوب/);assert.equal(reads,1);assert.equal(aggregate,0)
    assert.match(exact.answer,new RegExp(own))
    const follow=await ask('شو صار فيها؟','شو صار بتذكرة الدعم '+own+'؟')
    assert.equal(follow.source,'ai');assert.match(follow.answer,/قيد المعالجة/);assert.equal(aggregate,0)
    const missing=await ask('شو صار بتذكرة الدعم '+other+'؟')
    assert.equal(missing.outcome,'empty');assert.doesNotMatch(missing.answer,/قيد المعالجة|مغلق/)
    const unclear=await ask('شو صار بتذكرتي؟')
    assert.equal(unclear.outcome,'clarify');assert.match(unclear.answer,/رقم طلب الدعم/);assert.equal(aggregate,0)
    actor={...actor,id:'account-b'}
    const {readCampusSupportTicketFacts}=await import('./src/lib/campus-support-ticket-facts.ts')
    const beforeRevoked=reads
    assert.deepEqual(await readCampusSupportTicketFacts({kind:'specific',references:[own]},{kind:'account',actorId:'account-a',role:'STUDENT',admissionIds:[],enrollmentIds:[]}),{status:'not_accessible'})
    assert.equal(reads,beforeRevoked)
    const foreign=await ask('شو صار بتذكرة الدعم '+own+'؟')
    assert.equal(foreign.outcome,'empty');assert.doesNotMatch(foreign.answer,/قيد المعالجة/)
    const {asksExamRecord}=await import('./src/lib/campus-intents')
    assert.equal(asksExamRecord('كم محاولة تسجيل دخول فاشلة؟'),false)
    assert.equal(asksExamRecord('كم محاولة تسجيل دخول فاشلة؟ وكم محاولة امتحان بقيت؟'),true)
    await ask('كم محاولة تسجيل دخول فاشلة؟')
    assert.equal(examReads,0,'login attempts are not exam attempts')
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})
