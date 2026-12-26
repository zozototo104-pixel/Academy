import {test,expect} from 'bun:test'
test('one campus question counts its first bound today read and rechecks exact internal repeats',()=>{
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'qa-owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
    let rateCalls=0,contextReads=0,failNextLimit=false
    const dueAt=new Date(Date.now()+60*60000).toISOString()
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async(_req,scope,_headers,key)=>{
      assert.equal(scope,'context');assert.equal(key,'today:'+actor.id);rateCalls++
      return failNextLimit?(failNextLimit=false,Response.json({error:'limited'},{status:429})):null
    }}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async ({where})=>where.programId
        ?[{id:'e'+where.programId,programId:where.programId,status:'ACTIVE'}]
        :[{id:'ea',programId:'a',status:'ACTIVE'},{id:'eb',programId:'b',status:'ACTIVE'}]},
      admissionApplication:{findMany:async ({where})=>where.programId
        ?[{id:'a'+where.programId,programId:where.programId,status:'ACCEPTED'}]
        :[{id:'aa',programId:'a',status:'ACCEPTED'},{id:'ab',programId:'b',status:'ACCEPTED'}]},
    }}))
    mock.module('@/lib/campus-context',()=>({readCampusContext:async program=>{
      contextReads++
      return {role:'STUDENT',programs:[{id:'a',title:'A'},{id:'b',title:'B'}],todayTasks:[
        {kind:'assignment',programId:program??'a',resourceId:'task',title:'Fresh '+contextReads,dueAt},
      ]}
    }}))
    mock.module('@/lib/campus-today-meetings',()=>({readStudentTodayMeetings:async()=>[]}))
    mock.module('@/lib/account-meetings',()=>({accountMeetings:async()=>[]}))
    mock.module('@/lib/campus-today-staff',()=>({readStaffToday:async()=>[]}))
    const {campusTodayResponse,createCampusTodayInternalReadAllowance}=await import('./src/lib/campus-today-reader')
    const req=new Request('https://qa.invalid/api/campus/talk')
    const boundA={kind:'programme',actorId:actor.id,role:'STUDENT',programId:'a',enrollmentIds:['ea'],admissionIds:['aa']}
    const boundB={kind:'programme',actorId:actor.id,role:'STUDENT',programId:'b',enrollmentIds:['eb'],admissionIds:['ab']}
    const allowance=createCampusTodayInternalReadAllowance(req)
    const titles=[]
    for(let i=0;i<3;i++){
      const response=await campusTodayResponse(req,boundA,allowance)
      assert.equal(response.status,200);titles.push((await response.json()).tasks[0].title)
    }
    assert.deepEqual(titles,['Fresh 1','Fresh 2','Fresh 3'])
    assert.equal(rateCalls,1);assert.equal(contextReads,3)

    assert.equal((await campusTodayResponse(req,boundA,allowance)).status,200)
    assert.equal(rateCalls,2);assert.equal(contextReads,4)
    assert.equal((await campusTodayResponse(req,boundB,allowance)).status,200)
    assert.equal(rateCalls,3);assert.equal(contextReads,5)
    assert.equal((await campusTodayResponse(req)).status,200)
    assert.equal(rateCalls,4);assert.equal(contextReads,6)
    assert.equal((await campusTodayResponse(req,boundA,{})).status,200)
    assert.equal(rateCalls,5);assert.equal(contextReads,7)
    const anotherRequest=new Request('https://qa.invalid/api/campus/talk')
    const requestBoundAllowance=createCampusTodayInternalReadAllowance(req)
    assert.equal((await campusTodayResponse(req,boundA,requestBoundAllowance)).status,200)
    assert.equal((await campusTodayResponse(anotherRequest,boundA,requestBoundAllowance)).status,200)
    assert.equal(rateCalls,7);assert.equal(contextReads,9)

    actor={...actor,id:'other'}
    assert.equal((await campusTodayResponse(req,boundA,allowance)).status,403)
    assert.equal(rateCalls,7);assert.equal(contextReads,9)
    actor={...actor,id:'qa-owner'}

    const limitedAllowance=createCampusTodayInternalReadAllowance(req)
    failNextLimit=true
    assert.equal((await campusTodayResponse(req,boundA,limitedAllowance)).status,429)
    assert.equal(rateCalls,8);assert.equal(contextReads,9)
    assert.equal((await campusTodayResponse(req,boundA,limitedAllowance)).status,200)
    assert.equal((await campusTodayResponse(req,boundA,limitedAllowance)).status,200)
    assert.equal(rateCalls,9);assert.equal(contextReads,11)

    const concurrentAllowance=createCampusTodayInternalReadAllowance(req)
    const concurrent=await Promise.all([1,2,3].map(()=>campusTodayResponse(req,boundA,concurrentAllowance)))
    assert.deepEqual(concurrent.map(response=>response.status),[200,200,200])
    assert.equal(rateCalls,10);assert.equal(contextReads,14)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode)throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
