import { expect, test } from 'bun:test'

test('study progress keeps the pinned academic denominator; unit titles require current release and semester gates', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
    let query, detailsRead=0, calls=0, error=false, invalid=false, ended=false, hidden=false, extra=false, advanced=false,revoke=false,boundWhere,pinnedId
    const gateCalls=[]
    const visible={id:'u1',title:'Available unit',semester:1,cohortCurriculumVersionId:null,sourceBookId:'released'}
    const next={...visible,id:'u4',title:'Second semester title',semester:2,cohortCurriculumVersionId:'cohort'}
    const enrolled={id:'private-enrollment',programId:'p1',status:'ACTIVE',createdAt:new Date('2026-12-10T12:00Z'),
      cohortCurriculumVersionId:'cohort',completedUnits:'["u1","u2","u2","other"]'}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/cohort-curriculum-scope',()=>({
      getAcademicCohortScopeForEnrollment:async()=>({versionId:'cohort'}),
      getCurrentCohortContentScope:async(_db,_user,_program,_now,expected)=>{pinnedId=expected;return {versionId:hidden?null:'cohort'}},
    }))
    mock.module('@/lib/progression',()=>({progressionGate:async(client,enrollment,semester)=>{
      gateCalls.push([enrollment,semester])
      return {open:advanced,reasons:['PRIVATE EARLIER RESULT']}
    }}))
    mock.module('@/lib/db',()=>({db:{
      enrollment:{findMany:async({where,select})=>{
        calls++;if(where.id){boundWhere=where;if(!where.id.in.includes(enrolled.id)||revoke&&Object.keys(select).length===1)return []}
        if(error)throw Error('PRIVATE DIAGNOSTIC')
        if(where.userId!=='student-a'||where.programId&&where.programId!=='p1')return []
        return [{...enrolled,status:ended?'CERTIFIED':'ACTIVE',completedUnits:invalid?'{}':enrolled.completedUnits}]
      }},
      program:{findUniqueOrThrow:async({select})=>select.units?{
        titleAr:'Official programme',category:'DIPLOMA',maxStudyDays:10000,
        units:[
          visible,{...visible,id:'u2',cohortCurriculumVersionId:'cohort'},
          {...visible,id:'u3',cohortCurriculumVersionId:'cohort'},next,
          {...visible,id:'other',cohortCurriculumVersionId:'other'},
        ],
      }: {learningPlan:{progressiveMaterialsEnabled:true},books:[{id:'released'}]}},
      unit:{
        groupBy:async({where})=>where.OR?[{semester:1},{semester:2}]:[{semester:1}],
        findMany:async spec=>{
          detailsRead++;query=spec
          return extra?Array.from({length:16},()=>visible):[
            visible,next,{...visible,id:'u2',title:'PRIVATE UNRELEASED',sourceBookId:'hidden'},
            {...visible,id:'u5',title:'PRIVATE OTHER COHORT',cohortCurriculumVersionId:'other'},
          ].filter(unit=>spec.where.semester.in.includes(unit.semester)&&
            spec.where.sourceBookId.in.includes(unit.sourceBookId)&&
            (!unit.cohortCurriculumVersionId||spec.where.OR?.some(a=>a.cohortCurriculumVersionId===unit.cohortCurriculumVersionId)))
        },
      },
    }}))
    const {readCampusStudyFacts}=await import('./src/lib/campus-study-facts.ts')
    const progress=await readCampusStudyFacts('p1')
    assert.equal(progress.status,'ok')
    assert.equal(progress.scope,'program')
    assert.equal(detailsRead,0)
    assert.deepEqual(progress.programs[0].progress,{completed:2,total:4,percent:50})
    assert.equal(progress.programs[0].visibleUnits,undefined)
    const titles=await readCampusStudyFacts('p1',true)
    assert.deepEqual(titles.programs[0].visibleUnits,{rows:[{title:'Available unit',semester:1,complete:true}],truncated:false})
    assert.equal(query.where.status,'APPROVED')
    assert.deepEqual(query.where.OR,[{cohortCurriculumVersionId:null},{cohortCurriculumVersionId:'cohort'}])
    assert.deepEqual(query.where.sourceBookId,{in:['released']})
    assert.equal(query.select.content,undefined)
    assert.deepEqual(query.where.semester,{in:[1]})
    assert.equal(query.take,16)
    assert.deepEqual(gateCalls,[[{id:'private-enrollment',userId:'student-a',programId:'p1'},2]])
    assert.doesNotMatch(JSON.stringify(titles),/PRIVATE|private-enrollment|student-a|Second semester title/)
    const scope={actorId:'student-a',role:'STUDENT',kind:'programme',programId:'p1',admissionIds:[],enrollmentIds:['private-enrollment']}
    assert.equal((await readCampusStudyFacts('p1',true,scope)).status,'ok')
    assert.equal(pinnedId,'private-enrollment')
    assert.deepEqual(boundWhere.id.in,['private-enrollment'])
    revoke=true
    assert.deepEqual(await readCampusStudyFacts('p1',true,scope),{status:'not_accessible'})
    revoke=false
    assert.deepEqual(await readCampusStudyFacts('p1',true,{...scope,enrollmentIds:['elsewhere']}),{status:'not_accessible'})
    advanced=true
    assert.equal((await readCampusStudyFacts('p1',true)).programs[0].visibleUnits.rows[1].title,'Second semester title')
    hidden=true
    const withdrawn=await readCampusStudyFacts('p1',true)
    assert.equal(withdrawn.programs[0].visibleUnits.rows.length,1)
    assert.deepEqual(withdrawn.programs[0].progress,progress.programs[0].progress)
    ended=true
    assert.equal((await readCampusStudyFacts('p1')).programs[0].studyState,'GRADUATED')
    extra=true
    assert.equal((await readCampusStudyFacts('p1',true)).programs[0].visibleUnits.truncated,true)
    assert.deepEqual(await readCampusStudyFacts('p2',true),{status:'not_accessible'})
    invalid=true
    assert.deepEqual(await readCampusStudyFacts(),{status:'unavailable'})
    invalid=false
    error=true
    assert.deepEqual(await readCampusStudyFacts(),{status:'unavailable'})
    error=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusStudyFacts(),{status:'ok',scope:'account',programs:[],truncated:false})
    const before=calls
    actor={...actor,role:'SUPERVISOR'}
    assert.deepEqual(await readCampusStudyFacts(),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
