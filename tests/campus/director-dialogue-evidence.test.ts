import { expect, test } from 'bun:test'

test('director reasoning survives planner failure and never equates an appointment or recommendation with execution', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let owner=true, reads=0
    const context={role:'STUDENT',programs:[{id:'p1',title:'خطة اصطناعية'},{id:'p2',title:'خطة اصطناعية'}],cards:[]}
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true}),countCampus:async()=>{}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context,reply:{desk:'reception',intent:'unknown',answer:'ما طابقت سؤالك',actions:[]}})}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>({id:owner?'owned':'other'})}))
    mock.module('@/lib/campus-director-read',()=>({
      directorMayOwnCase:()=>true,readDirectorCases:async(user)=>{
        reads++
        return user.id === 'owned' ? [{programId:'p1',type:'INSTALLMENT_REJECTED',decidedAt:new Date('2025-05-03T12:00:00Z').toISOString()}] : []
      }
    }))
    mock.module('@/lib/campus-director-status',()=>({
      readCampusDirectorStatus:async(kind,programId)=>programId!=='p1'||!owner ? {status:'ok',kind,record:null} :
        { status:'ok',kind,record:kind==='booking' ? {state:'BOOKED',startsAt:new Date('2030-05-03T12:00:00Z')} :
          {state:'APPROVED_NOT_EXECUTED'} }
    }))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async({system,history})=>{
      if(system.includes('مخطط دلالي')) return 'unavailable structured planner'
      return 'من السجل: '+[...history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')
    }}))
    const { POST }=await import('./src/app/api/campus/talk/route')
    async function ask(question,programId='p1',desk='reception',previous){
      const r=await POST(new Request('https://campus.invalid/api/campus/talk',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({desk,question,programId,previous})}))
      assert.equal(r.status,200)
      return (await r.json()).answer
    }
    const previous='بدي أراجع الدكتور محمد بخصوص طلب تقسيط مرفوض'
    const own=await ask(previous)
    assert.match(await ask('ما قضيتي السابقة في مكتب الدكتور محمد؟'),/طلب تقسيط مرفوض/)
    assert.doesNotMatch(await ask('ما قضيتي السابقة في مكتب الدكتور محمد؟','p2'),/في سجلك قضية موثقة/)
    assert.match(own,/طلب تقسيط مرفوض/)
    assert.doesNotMatch(await ask(previous,'p2'),/في سجلك قضية موثقة/)
    owner=false
    assert.doesNotMatch(await ask(previous),/في سجلك قضية موثقة/)
    const before=reads
    const explicit=await ask('هل توصية الدكتور محمد أو حجز الموعد يعني تنفيذ القرار؟')
    const follow=await ask('طيب هل الموافقة يعني إنه تنفّذ؟','p1','reception',previous)
    for (const answer of [explicit,follow]) {
      assert.match(answer,/الحجز.*ليس|الموعد.*لا يعني/)
      assert.match(answer,/المعتمد.*لم يُنفّذ|الاعتماد.*لا يعني التنفيذ/)
      assert.match(answer,/دليل.*رسمي|إثبات.*رسمي/)
      assert.doesNotMatch(answer,/في سجلك قضية موثقة|ما طابقت/)
    }
    assert.equal(reads,before)
    owner=true
    assert.match(await ask('شو صار بتوصية الدكتور محمد؟'),/معتمدة.*لم تُنفّذ/)
    assert.match(await ask('موعدي عند الدكتور محمد إمتى؟'),/موعدك.*بتوقيت غزة/)
    assert.match(await ask('طيب شو صار بالتوصية؟','p1','reception',previous),/معتمدة.*لم تُنفّذ/)
    assert.doesNotMatch(await ask('شو صار بتوصية الدكتور محمد؟','p2'),/معتمدة/)
    owner=false
    assert.doesNotMatch(await ask('موعدي عند الدكتور محمد إمتى؟'),/موعدك.*بتوقيت غزة/)

  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
