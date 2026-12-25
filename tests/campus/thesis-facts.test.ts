import { expect, test } from 'bun:test'

test('thesis facts honor the exact registration, pinned research requirement and confirmed saved stage only', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    const enrollment={id:'private-enrollment',programId:'p1',program:{titleAr:'Official programme',category:'DIPLOMA',slug:'test'}}
    let rules=true, many=false, duplicate=false, bound=true, failed=false, calls=0, thesisCalls=0, stage='SCHEDULED'
    let admissionQuery,thesisQuery,enrollmentQuery,candidateId='private-admission'
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/rules-snapshot',()=>({readEnrollmentSnapshot:async()=>rules,graduationResearchRequirement:value=>value}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async({where})=>{
        calls++;enrollmentQuery=where
        if(where.id&&!where.id.in.includes(enrollment.id))return []
        if(failed)throw Error('PRIVATE DIAGNOSTIC')
        return where.userId==='student-a'&&(!where.programId||where.programId==='p1')?[enrollment]:[]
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
        findFirst:async spec=>{admissionQuery=spec;return {id:'private-admission'}},
      },
      thesisSubmission:{findMany:async spec=>{
        thesisCalls++;thesisQuery=spec
        const row={status:stage,title:'PRIVATE TITLE',defenseDate:new Date(),committee:'PRIVATE COMMITTEE',grade:9}
        return !bound?[]:duplicate?[row,row]:[row]
      }},
    }}))
    const {readCampusThesisFacts}=await import('./src/lib/campus-thesis-facts.ts')
    const result=await readCampusThesisFacts('p1')
    assert.equal(result.status,'ok')
    assert.deepEqual(result.research,[{programTitle:'Official programme',state:'RECORDED',stage:'SCHEDULED'}])
    assert.deepEqual(enrollmentQuery.status,{in:['ACTIVE','COMPLETED','CERTIFIED']})
    assert.deepEqual(admissionQuery.where,{userId:'student-a',email:'a@example.test',id:'private-admission',programId:'p1',status:{not:'REJECTED'}})
    assert.deepEqual(thesisQuery,{where:{userId:'student-a',admissionId:'private-admission'},select:{status:true},take:2})
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-admission|private-enrollment|committee|defenseDate|grade/)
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
    duplicate=true
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'AMBIGUOUS_SUBMISSION')
    duplicate=false
    bound=false
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'NO_BOUND_SUBMISSION')
    bound=true
    stage='LEGACY'
    assert.equal((await readCampusThesisFacts('p1')).research[0].state,'UNKNOWN_STAGE')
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
