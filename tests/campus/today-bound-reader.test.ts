import {test,expect} from 'bun:test'
test('official agenda binds the current account and exact programme and fails closed on registration replacement',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'qa-owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
    let replaced=false,replaceDuringRead=false,readCount=0,invites=0,registrationStatus='ACTIVE',changeStatusDuringRead=false
    const dueAt=new Date(Date.now()+60*60000).toISOString()
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async ({where})=>{
        assert.equal(where.userId,actor.id)
        return where.programId==='a'?[{id:replaced?'replacement':'ea',status:registrationStatus}]:[{id:'ea'},{id:'eb'}]
      }},
      admissionApplication:{findMany:async ({where})=>{
        assert.equal(where.userId,actor.id);assert.equal(where.email,'owner@example.test')
        return where.programId==='a'?[{id:'aa'}]:[{id:'aa'},{id:'ab'}]
      }},
    }}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async (program,exams,assignments,question,plan,today)=>{
      assert.equal(program,'a');assert.equal(today.userId,actor.id);readCount++
      if(replaceDuringRead)replaced=true
      if(changeStatusDuringRead)registrationStatus='EXPIRED'
      return {role:'STUDENT',programs:[{id:'a',title:'A'},{id:'b',title:'B'}],todayTasks:[
        {kind:'assignment',programId:'a',resourceId:'task-a',title:'Own task A',dueAt},
        {kind:'assignment',programId:'b',resourceId:'task-b',title:'Sibling B',dueAt},
      ]}
    }}))
    mock.module('@/lib/campus-today-meetings',()=>({readStudentTodayMeetings:async(_user,_at,program)=>{assert.equal(program,'a');return []}}))
    mock.module('@/lib/account-meetings',()=>({accountMeetings:async()=>{invites++;return []}}))
    mock.module('@/lib/campus-today-staff',()=>({readStaffToday:async()=>[]}))
    const {campusTodayResponse}=await import('./src/lib/campus-today-reader')
    const {agendaFacts}=await import('./src/lib/campus-today-dialogue')
    const bound={kind:'programme',actorId:actor.id,role:'STUDENT',programId:'a',enrollmentIds:['ea'],admissionIds:['aa']}
    const req=new Request('https://qa.invalid/api/campus/today')
    const facts=await agendaFacts(()=>campusTodayResponse(req,bound),'a',actor.id)
    assert.equal(facts.length,1);assert.match(facts[0].value,/Own task A/)
    assert.doesNotMatch(JSON.stringify(facts),/Sibling B|task-a|qa-owner/)
    assert.equal(invites,0);assert.equal(readCount,1)
    replaceDuringRead=true
    const stale=await campusTodayResponse(req,bound);assert.equal(stale.status,503)
    assert.equal((await stale.json()).code,'TODAY_SCOPE_CHANGED')
    assert.equal(readCount,2)
    const staleBefore=await campusTodayResponse(req,bound)
    assert.equal(staleBefore.status,503);assert.equal(readCount,2)
    replaced=false;replaceDuringRead=false;changeStatusDuringRead=true
    assert.equal((await campusTodayResponse(req,bound)).status,503);assert.equal(readCount,3)
    actor={...actor,id:'other'}
    assert.equal((await campusTodayResponse(req,bound)).status,403);assert.equal(readCount,3)
    await assert.rejects(agendaFacts(async()=>Response.json({accountId:'other',checkedAt:new Date().toISOString(),tasks:[]}),'a','qa-owner'))
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
