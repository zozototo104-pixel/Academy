import { expect, test } from 'bun:test'

test('campus supervision shows only its current assigned human and counts student-visible supervisor messages', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    let mode='HYBRID',supervisorStatus='ACTIVE',calls=0,failed=false,long=false,researchCount=1,scopeCount=1,revoked=false,revokeOnCount=false,changeDuringMessages=false
    let ownership,thread,thesis,notes,countQuery
    const app={id:'private-app',program:'Own programme',programId:'p1',status:'THESIS',programRef:{category:'DIPLOMA',slug:'test'}}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{count:async spec=>{countQuery=spec.where;if(revokeOnCount)revoked=true;return scopeCount},findMany:async spec=>{
        calls++;ownership=spec
        if(failed)throw Error('private diagnostic')
        if(spec.where.id&&(!spec.where.id.in.includes(app.id)||revoked))return []
        if(spec.where.userId!=='student-a'||typeof spec.where.programId==='string'&&spec.where.programId!=='p1')return []
        const row={...app,supervisionMode:mode,supervisor:{id:'private-supervisor',name:'Current supervisor',role:'SUPERVISOR',status:supervisorStatus}}
        return long?Array.from({length:7},()=>row):[row]
      }},
      supervisorChannelMessage:{count:async spec=>{thread=spec;if(changeDuringMessages)supervisorStatus='SUSPENDED';return 2}},
      thesisSubmission:{findMany:async spec=>{thesis=spec;return Array.from({length:researchCount},()=>({id:'private-thesis'}))}},
      thesisSupervisionEntry:{count:async spec=>{notes=spec;return 1}},
    }}))
    const {readCampusSupervisionFacts}=await import('./src/lib/campus-supervision-facts.ts')
    const result=await readCampusSupervisionFacts('p1')
    assert.deepEqual(result.supervision,[{programTitle:'Own programme',scopeState:'verified',mode:'HYBRID',
      supervisor:{state:'verified',name:'Current supervisor',messages:2},visibleResearchMessages:1}])
    assert.equal(ownership.where.email,'a@example.test')
    assert.deepEqual(thread,{where:{admissionId:'private-app',studentId:'student-a',scope:'SUPERVISION',
      senderRole:'SUPERVISOR',senderId:'private-supervisor',supervisorId:'private-supervisor'}})
    assert.deepEqual(thesis,{where:{admissionId:'private-app',userId:'student-a'},select:{id:true},take:2})
    assert.deepEqual(notes,{where:{thesisId:'private-thesis',visibleToStudent:true,kind:'MESSAGE',authorRole:'SUPERVISOR'}})
    assert.doesNotMatch(JSON.stringify(result),/private-\w+|student-a|unread/)
    const scope={actorId:'student-a',role:'STUDENT',kind:'programme',programId:'p1',admissionIds:['private-app'],enrollmentIds:['e']}
    assert.equal((await readCampusSupervisionFacts('p1',scope)).supervision[0].scopeState,'verified')
    assert.deepEqual(ownership.where.id.in,['private-app'])
    // New competing admission creates real ambiguity; the fresh count
    // intentionally does not hide it just because it wasn't captured.
    scopeCount=2;thread=null
    assert.equal((await readCampusSupervisionFacts('p1',scope)).supervision[0].scopeState,'ambiguous')
    assert.equal(countQuery.id,undefined);assert.equal(thread,null)
    scopeCount=1
    // A broad count of one cannot prove the frozen record is still current.
    // Capture A first, then simulate disappearance before its exact re-read.
    revokeOnCount=true;thread=null
    const gone=await readCampusSupervisionFacts('p1',scope)
    assert.equal(gone.supervision[0].scopeState,'ambiguous');assert.equal(thread,null)
    revokeOnCount=false;revoked=false
    changeDuringMessages=true;thread=null
    const changed=await readCampusSupervisionFacts('p1',scope)
    assert.equal(changed.supervision[0].scopeState,'ambiguous')
    assert.equal(changed.supervision[0].supervisor.state,'unverified')
    assert.equal(changed.supervision[0].visibleResearchMessages,null)
    changeDuringMessages=false;supervisorStatus='ACTIVE'
    assert.deepEqual(await readCampusSupervisionFacts('p1',{...scope,admissionIds:['other']}),{status:'not_accessible'})
    mode='AI'
    thread=null
    assert.deepEqual((await readCampusSupervisionFacts('p1')).supervision[0].supervisor,{state:'unverified'})
    assert.equal(thread,null)
    mode='HUMAN'
    supervisorStatus='SUSPENDED'
    assert.deepEqual((await readCampusSupervisionFacts('p1')).supervision[0].supervisor,{state:'unverified'})
    researchCount=2
    assert.equal((await readCampusSupervisionFacts('p1')).supervision[0].visibleResearchMessages,null)
    scopeCount=2
    thread=null
    assert.equal((await readCampusSupervisionFacts('p1')).supervision[0].scopeState,'ambiguous')
    assert.equal(thread,null)
    scopeCount=1
    long=true
    assert.equal((await readCampusSupervisionFacts()).truncated,true)
    assert.deepEqual(await readCampusSupervisionFacts('p2'),{status:'not_accessible'})
    failed=true
    assert.deepEqual(await readCampusSupervisionFacts(),{status:'unavailable'})
    failed=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusSupervisionFacts(),{status:'ok',scope:'account',supervision:[],truncated:false})
    const before=calls
    actor={...actor,role:'ADMIN'}
    assert.deepEqual(await readCampusSupervisionFacts(),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
