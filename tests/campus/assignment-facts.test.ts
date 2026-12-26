import { expect, test } from 'bun:test'

test('campus assignments share portal visibility and deadlines, with status-only private submission queries', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
    const date=new Date('2026-12-05T12:00Z')
    const end=new Date('2099-12-07T12:00Z')
    const program={titleAr:'Official programme',category:'DIPLOMA',maxStudyDays:null,semestersCount:1,learningPlan:null}
    const base={program,programId:'p1',semester:1,title:'Official assignment',description:'Prompt must not be returned',dueAt:date,status:'PUBLISHED',unitId:null}
    const own={status:'NEEDS_REVISION',answerText:'PRIVATE ANSWER',feedback:'PRIVATE FEEDBACK',fileStorageKey:'PRIVATE OBJECT'}
    const rows=[
      {...base,id:'a',submissions:[own]},
      {...base,id:'other-cohort',title:'PRIVATE COHORT PROMPT',cohortCurriculumVersionId:'other',submissions:[]},
      {...base,id:'history',title:'PRIVATE HISTORY PROMPT',cohortCurriculumVersionId:'other',submissions:[{...own,status:'GRADED'}]},
      {...base,id:'new',submissions:[]},
      {...base,id:'legacy-status',submissions:[{status:'UNKNOWN_OLD_STATE'}]},
    ]
    let query, calls=0, failed=false, extra=false, boundWhere, revoke=false
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('./src/lib/cohort-curriculum-scope.ts',()=>({
      getAcademicCohortScopeForEnrollment:async()=>({unit:{}}),
      getCurrentCohortContentScope:async()=>({versionId:'mine'}),
    }))
    mock.module('./src/lib/cohort-study-resource-visibility.ts',()=>({readableProgressiveAssignments:async()=>new Set()}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{
        findFirst:async({where})=>where.userId==='student-a'&&where.programId==='p1'&&(!where.id||where.id.in.includes('enrollment'))?{id:'enrollment'}:null,
        findMany:async({where,select})=>{calls++;if(where.id){boundWhere=where;if(!where.id.in.includes('enrollment')||revoke&&Object.keys(select).length===1)return []}return where.userId==='student-a'?[{id:'enrollment',programId:'p1',createdAt:new Date('2026-12-01T12:00Z'),extensionDays:0}]:[]},
      },
      semesterResultApproval:{findMany:async()=>[]},
      programExtensionRequest:{findMany:async()=>[{enrollmentId:'enrollment',semester:1,validUntil:end}]},
      unit:{findMany:async()=>[]},
      programAssignment:{findMany:async spec=>{
        if(failed)throw Error('private diagnostic')
        query=spec
        return extra?Array.from({length:21},()=>rows[0]):rows
      }},
    }}))
    const {readCampusAssignmentFacts}=await import('./src/lib/campus-assignment-facts.ts')
    const result=await readCampusAssignmentFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.scope,'program')
    assert.deepEqual(query.include.submissions,{where:{userId:'student-a'},take:1,select:{status:true}})
    assert.deepEqual(query.where,{programId:{in:['p1']},status:'PUBLISHED'})
    assert.deepEqual(result.assignments.map(a=>a.submissionStatus),['NEEDS_REVISION','GRADED','NO_SUBMISSION','UNKNOWN'])
    assert.equal(result.assignments[0].dueAt,end.toISOString())
    assert.equal(result.assignments[1].title,null)
    assert.equal(result.assignments[1].dueAt,null)
    assert.equal(result.assignments[1].opensAt,null)
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|Prompt must not be returned|enrollment/)
    const scope={actorId:'student-a',role:'STUDENT',kind:'programme',programId:'p1',admissionIds:[],enrollmentIds:['enrollment']}
    assert.equal((await readCampusAssignmentFacts('p1',scope)).status,'ok')
    assert.deepEqual(boundWhere.id.in,['enrollment'])
    revoke=true
    assert.deepEqual(await readCampusAssignmentFacts('p1',scope),{status:'unavailable'})
    revoke=false
    assert.deepEqual(await readCampusAssignmentFacts('p1',{...scope,enrollmentIds:['other']}),{status:'not_accessible'})
    assert.deepEqual(await readCampusAssignmentFacts('p2'),{status:'not_accessible'})
    extra=true
    const truncated=await readCampusAssignmentFacts()
    assert.equal(truncated.assignments.length,20)
    assert.equal(truncated.truncated,true)
    extra=false
    failed=true
    assert.deepEqual(await readCampusAssignmentFacts(),{status:'unavailable'})
    failed=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusAssignmentFacts(),{status:'ok',scope:'account',assignments:[],truncated:false})
    const before=calls
    actor={...actor,emailVerifiedAt:null}
    assert.deepEqual(await readCampusAssignmentFacts(),{status:'not_accessible'})
    actor={...actor,emailVerifiedAt:new Date(),role:'SUPERVISOR'}
    assert.deepEqual(await readCampusAssignmentFacts(),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
