import { expect, test } from 'bun:test'

test('thesis facts honor the exact registration, pinned research requirement and confirmed saved stage only', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    const enrollment={id:'private-enrollment',programId:'p1',status:'ACTIVE',program:{titleAr:'Official programme',category:'DIPLOMA',slug:'test'}}
    let rules=true, many=false, duplicate=false, bound=true, failed=false, calls=0, thesisCalls=0, stage='SCHEDULED'
    let admissionQuery,thesisQuery,enrollmentQuery,sessionQuery,sessionCalls=0,candidateId='private-admission'
    let enrollmentAdmission='private-admission',admissionStatus='SCHEDULED'
    let defenseState='SCHEDULED',sessionAdmission='private-admission',hasSession=true
    let defenseOffsetDays=7,publishedOffsetDays=7,passedValue=null,decisions=[]
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/rules-snapshot',()=>({readEnrollmentSnapshot:async()=>rules,graduationResearchRequirement:value=>value}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async({where})=>{
        calls++;enrollmentQuery=where
        if(where.id&&!where.id.in.includes(enrollment.id))return []
        if(failed)throw Error('PRIVATE DIAGNOSTIC')
        return where.userId==='student-a'&&(!where.programId||where.programId==='p1')?[{...enrollment,admissionId:enrollmentAdmission}]:[]
      }},
      admissionApplication:{
        findMany:async({where})=>{
          if(where.status==='CERTIFIED'){
            assert.ok(['student-a','student-b'].includes(where.userId));assert.equal(where.email,'a@example.test')
            return []
          }
          assert.deepEqual(where,{userId:'student-a',programId:'p1',status:{not:'REJECTED'}})
          return many?[{id:'private-admission'},{id:'private-ambiguous'}]:[{id:candidateId}]
        },
        findFirst:async spec=>{admissionQuery=spec;return {id:'private-admission',status:admissionStatus}},
      },
      thesisSubmission:{
        findMany:async spec=>{
          thesisCalls++;thesisQuery=spec
          assert.equal(spec.select.defenseSessions,undefined)
          const row={id:'private-thesis',status:stage}
          return !bound?[]:duplicate?[row,{...row,id:'private-duplicate'}]:[row]
        },
        findFirst:async spec=>{
          sessionCalls++;sessionQuery=spec
          const base=Date.now()
          // Simulate the Prisma relation filter: decision rows are only
          // returned when the session relation matches the admission in
          // the query, so a foreign session's phase/kind is never read.
          const filterId=spec.select.defenseSessions.select.outcomeDecisions.where?.session?.admissionId
          return {status:stage,passed:passedValue,title:'PRIVATE TITLE',committee:'PRIVATE COMMITTEE',grade:9,
            defenseDate:publishedOffsetDays===null?null:new Date(base+publishedOffsetDays*864e5),
            defenseSessions:hasSession?[{state:defenseState,admissionId:sessionAdmission,
              scheduledAt:new Date(base+defenseOffsetDays*864e5),
              outcomeDecisions:sessionAdmission===filterId?decisions.map(row=>({...row,reason:'PRIVATE REASON',
                studentInstructions:'PRIVATE INSTRUCTIONS',defenseScore:9})):[]}]:[]}
        },
      },
    }}))
    const {readCampusThesisFacts,verifyCampusThesisFacts}=await import('./src/lib/campus-thesis-facts.ts')
    const result=await readCampusThesisFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.research.length,1)
    assert.deepEqual({...result.research[0],defense:undefined,decision:undefined},
      {programTitle:'Official programme',state:'RECORDED',stage:'SCHEDULED',defense:undefined,decision:undefined})
    assert.deepEqual(result.research[0].decision,{state:'NONE'})
    assert.equal(result.research[0].defense.state,'SCHEDULED')
    assert.ok(Date.parse(result.research[0].defense.scheduledAt)>Date.now())
    assert.deepEqual(enrollmentQuery.status,{in:['ACTIVE','COMPLETED','CERTIFIED']})
    assert.deepEqual(admissionQuery.where,{userId:'student-a',email:'a@example.test',id:'private-admission',programId:'p1',status:{not:'REJECTED'}})
    assert.deepEqual(thesisQuery,{where:{userId:'student-a',admissionId:'private-admission'},take:2,select:{id:true,status:true}})
    assert.deepEqual(sessionQuery,{where:{userId:'student-a',admissionId:'private-admission',id:'private-thesis'},
      select:{status:true,passed:true,defenseDate:true,defenseSessions:{orderBy:{attempt:'desc'},take:1,
        select:{state:true,scheduledAt:true,admissionId:true,
          outcomeDecisions:{where:{session:{admissionId:'private-admission'}},
            select:{phase:true,kind:true}}}}}})
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-admission|private-enrollment|committee|defenseDate|grade|reason|studentInstructions|defenseScore/)
    const scope={actorId:'student-a',role:'STUDENT',kind:'programme',programId:'p1',admissionIds:['private-admission'],enrollmentIds:['private-enrollment']}
    assert.equal((await readCampusThesisFacts('p1',scope)).research[0].stage,'SCHEDULED')
    assert.deepEqual(enrollmentQuery.id.in,['private-enrollment'])
    candidateId='new-admission'
    const oldBound=thesisCalls
    assert.equal((await readCampusThesisFacts('p1',scope)).research[0].state,'AMBIGUOUS_REGISTRATION')
    assert.equal(thesisCalls,oldBound)
    candidateId='private-admission'
    assert.deepEqual(await readCampusThesisFacts('p1',{...scope,enrollmentIds:[]}),{status:'not_accessible'})
    const old=thesisCalls
    rules=false
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'NOT_REQUIRED')
    rules=null
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'UNVERIFIED_RULES')
    rules=true
    many=true
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'AMBIGUOUS_REGISTRATION')
    assert.equal(thesisCalls,old)
    many=false
    const beforeDuplicateSessionReads=sessionCalls
    duplicate=true
    const ambiguous=await readCampusThesisFacts('p1')
    assert.equal(ambiguous.research[0].state,'AMBIGUOUS_SUBMISSION')
    assert.doesNotMatch(JSON.stringify(ambiguous),/scheduledAt|defense/)
    assert.equal(sessionCalls,beforeDuplicateSessionReads)
    duplicate=false
    bound=false
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'NO_BOUND_SUBMISSION')
    bound=true
    stage='LEGACY'
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'UNKNOWN_STAGE')
    stage='SCHEDULED'
    const defenseOf=async()=> (await readCampusThesisFacts('p1')).research[0].defense
    defenseOffsetDays=-1;publishedOffsetDays=-1
    assert.equal((await defenseOf()).state,'PAST_SCHEDULED')
    defenseOffsetDays=7;publishedOffsetDays=8
    let defense=await defenseOf()
    assert.deepEqual(defense,{state:'UNKNOWN'})
    sessionAdmission=null;publishedOffsetDays=7
    assert.deepEqual(await defenseOf(),{state:'UNKNOWN'})
    sessionAdmission='other-admission'
    defense=await defenseOf()
    assert.deepEqual(defense,{state:'UNKNOWN'})
    assert.doesNotMatch(JSON.stringify(defense),/other-admission|scheduledAt/)
    sessionAdmission='private-admission'
    defenseState='CANCELLED';publishedOffsetDays=null
    defense=await defenseOf();assert.equal(defense.state,'CANCELLED');assert.ok(defense.scheduledAt)
    publishedOffsetDays=7
    assert.deepEqual(await defenseOf(),{state:'UNKNOWN'})
    defenseState='POSTPONED';publishedOffsetDays=null
    assert.equal((await defenseOf()).state,'POSTPONED')
    defenseState='COMPLETED';defenseOffsetDays=-7;publishedOffsetDays=-7
    assert.equal((await defenseOf()).state,'COMPLETED')
    defenseState='RESCHEDULED'
    assert.deepEqual(await defenseOf(),{state:'UNKNOWN'})
    defenseState='SCHEDULED';defenseOffsetDays=7;hasSession=false;publishedOffsetDays=null
    assert.deepEqual(await defenseOf(),{state:'NONE'})
    publishedOffsetDays=7
    assert.deepEqual(await defenseOf(),{state:'UNKNOWN'})
    hasSession=true
    const beforeConflict=thesisCalls
    enrollmentAdmission='other-admission'
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'AMBIGUOUS_REGISTRATION')
    assert.equal(thesisCalls,beforeConflict)
    enrollmentAdmission='private-admission'
    const decisionOf=async()=> (await readCampusThesisFacts('p1')).research[0].decision
    stage='SUBMITTED';defenseState='COMPLETED';defenseOffsetDays=-7;publishedOffsetDays=null
    decisions=[{phase:'DECISION',kind:'CONDITIONAL_PASS'}]
    admissionStatus='SCHEDULED'
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    admissionStatus='THESIS'
    assert.deepEqual(await decisionOf(),{state:'CONDITIONAL_PASS'})
    const snapshot=JSON.stringify((await readCampusThesisFacts('p1')).research)
    assert.equal(await verifyCampusThesisFacts(snapshot,'p1'),'ok')
    decisions=[{phase:'DECISION',kind:'CONDITIONAL_PASS'},{phase:'RESOLUTION',kind:'PASSED'}]
    stage='RESULT_APPROVED';passedValue=true;publishedOffsetDays=-7
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    admissionStatus='RESULT_APPROVED'
    assert.deepEqual(await decisionOf(),{state:'PASSED'})
    const finalSnapshot=JSON.stringify((await readCampusThesisFacts('p1')).research)
    admissionStatus='THESIS'
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    assert.equal(await verifyCampusThesisFacts(finalSnapshot,'p1'),'changed')
    admissionStatus='RESULT_APPROVED'
    assert.equal(await verifyCampusThesisFacts(snapshot,'p1'),'changed')
    passedValue=false
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    decisions=[];passedValue=null
    assert.deepEqual(await decisionOf(),{state:'UNDETERMINED'})
    stage='FINAL_NEEDS_REVISION';publishedOffsetDays=null;admissionStatus='THESIS'
    decisions=[{phase:'DECISION',kind:'REVISION_REQUIRED'}]
    sessionAdmission='other-admission'
    const unbound=await readCampusThesisFacts('p1')
    assert.deepEqual(unbound.research[0].decision,{state:'UNKNOWN'})
    assert.doesNotMatch(JSON.stringify(unbound),/other-admission|PRIVATE|REVISION_REQUIRED/)
    // The latest-session choice stays unfiltered (a foreign latest
    // session is not skipped for an older attempt), but its decision
    // rows were filtered out by the session relation, never read.
    assert.equal(sessionQuery.select.defenseSessions.where,undefined)
    assert.deepEqual(sessionQuery.select.defenseSessions.select.outcomeDecisions.where,
      {session:{admissionId:'private-admission'}})
    sessionAdmission='private-admission'
    // Incomplete managed session: a decision trace beside a session
    // that never completed is attributed to nothing.
    defenseState='SCHEDULED';defenseOffsetDays=7;publishedOffsetDays=7
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    defenseState='CANCELLED';publishedOffsetDays=null
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    // Final trace conflicting with the official submission state, and a
    // final state beside a non-completed latest session, announce no pass.
    defenseState='COMPLETED';defenseOffsetDays=-7;publishedOffsetDays=-7
    stage='RESULT_APPROVED';passedValue=false;admissionStatus='RESULT_APPROVED'
    decisions=[{phase:'DECISION',kind:'PASSED'}]
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    passedValue=true;decisions=[];defenseState='SCHEDULED';publishedOffsetDays=7;defenseOffsetDays=7
    assert.deepEqual(await decisionOf(),{state:'UNKNOWN'})
    passedValue=null;stage='SCHEDULED';admissionStatus='SCHEDULED'
    assert.deepEqual(await decisionOf(),{state:'NONE'})
    decisions=[];stage='SCHEDULED'
    defenseState='SCHEDULED';defenseOffsetDays=7;publishedOffsetDays=7
    admissionStatus='CERTIFIED'
    const certified=(await readCampusThesisFacts('p1')).research[0]
    assert.equal(certified.state,'CERTIFIED')
    assert.equal('defense' in certified,false)
    assert.equal('decision' in certified,false)
    assert.deepEqual(thesisQuery.select,{status:true})
    admissionStatus='SCHEDULED'
    assert.deepEqual(await readCampusThesisFacts('p2'),{status:'not_accessible'})
    failed=true
    assert.deepEqual(await readCampusThesisFacts(),{status:'unavailable'})
    failed=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusThesisFacts(),{status:'ok',scope:'account',research:[],truncated:false})
    const before=calls
    actor={...actor,role:'SUPERVISOR'}
    assert.deepEqual(await readCampusThesisFacts(),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
