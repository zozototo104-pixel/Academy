import { expect, test } from 'bun:test'

test('director reasoning survives understanding-stage service choice and never equates an appointment or recommendation with execution', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let owner=true, reads=0, procedureBindings=0
    const context={role:'STUDENT',programs:[{id:'p1',title:'خطة اصطناعية'},{id:'p2',title:'خطة اصطناعية'}],cards:[]}
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true}),countCampus:async()=>{}}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>({
      context,reply:{desk:'reception',intent:'unknown',answer:'ما طابقت سؤالك',actions:[]}})}))
    mock.module('@/lib/auth',()=>{
      const user=()=>({id:owner?'owned':'other',role:'STUDENT',status:'ACTIVE',
        email:(owner?'owned':'other')+'@example.test',emailVerifiedAt:new Date()})
      return {getSessionUserForStatus:async()=>user(),getCurrentUser:async()=>user()}
    })
    mock.module('@/lib/campus-access',()=>({
      accessUser:async()=>({id:owner?'owned':'other',role:'STUDENT',status:'ACTIVE'}),
      libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      if(!services.length){procedureBindings++;return {context:{role:'STUDENT',name:'QA',programs:[],cards:[]},binding:{actorId:user.id,role:'STUDENT',publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}}
      assert.deepEqual(services,['director.case'])
      return {context:{role:'STUDENT',name:'QA',grantStatus:'verified',staffFacts:{},
          programs:context.programs.map(pr=>({...pr,state:'active',study:true,supervisor:null})),cards:[]},
        binding:{actorId:user.id,role:'STUDENT',publicProgramIds:[],
          enrolled:context.programs.map(pr=>({programId:pr.id,enrollmentId:'e-'+pr.id})),
          admissions:context.programs.map(pr=>({programId:pr.id,admissionId:'a-'+pr.id})),certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async({where})=>context.programs.filter(pr=>!where.programId||pr.id===where.programId).map(pr=>({id:'e-'+pr.id,programId:pr.id}))},
      admissionApplication:{findMany:async({where})=>context.programs.filter(pr=>!where.programId||pr.id===where.programId).map(pr=>({id:'a-'+pr.id}))},
    }}))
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
    mock.module('@/lib/campus-bound-director',()=>({
      readBoundDirectorFacts:async(scope,kind,plan)=>{
        assert.equal(scope.actorId,owner?'owned':'other')
        const {directorCaseToTypedFacts,directorStatusToTypedFacts}=await import('./src/lib/campus-agent')
        if(kind==='procedure'){assert.equal(scope.kind,'public');assert.deepEqual(scope.enrollmentIds,[]);assert.deepEqual(scope.admissionIds,[]);return directorCaseToTypedFacts({status:'procedure'},plan)}
        if(kind==='booking'||kind==='recommendation'){
          const record=scope.programId==='p1'&&owner
            ? kind==='booking' ? {state:'BOOKED',startsAt:new Date('2030-05-03T12:00:00Z')}
              : {state:'APPROVED_NOT_EXECUTED'}
            : null
          return directorStatusToTypedFacts({status:'ok',kind,record})
            .map(f=>({...f,outcome:record?'answer':'empty'}))
        }
        reads++
        const cases=owner&&scope.programId==='p1'
          ? [{type:'INSTALLMENT_REJECTED',decidedAt:new Date('2025-05-03T12:00:00Z').toISOString()}] : []
        return directorCaseToTypedFacts({status:'ok',cases},plan)
      }}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async({system,history})=>{
      if(system.includes('عقل فهم واحد')){
        const input=JSON.parse(history[0].text)
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:input.question,polarity:'positive',
          owner:/يعني|معناه|لوحده|لحاله|يعتبر/.test(input.question)?'public':'self',service:'director.case',...(/يعني|معناه|لوحده|لحاله|يعتبر/.test(input.question)?{scope:'public',qualifier:{kind:'procedure'}}:{qualifier:{kind:/موعدي|حجزي/.test(input.question)?'booking':/توصي/.test(input.question)?'recommendation':'case'}}),confidence:0.95}]})
      }
      if(system.includes('مخطط دلالي')) return 'unavailable structured planner'
      const frames=[...history[0].text.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),
        text:'من السجل: '+[...f[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0]).join('؛ ')}))})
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
    const previous='ما قضيتي السابقة في مكتب الدكتور محمد؟'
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
    assert.equal(reads,before);assert.equal(procedureBindings,2)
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
