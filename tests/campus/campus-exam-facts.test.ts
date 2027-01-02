import { expect, test } from 'bun:test'

test('campus exam facts distinguish quota, availability and unverified reads without changing the legacy payload', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    const unit = (key, used, attempts=[]) => ({ id:'e-'+key,title:key,unitId:key,unit:{semester:1,title:'Synthetic '+key},attempts,_count:{attempts:used} })
    const rowA = [unit('open',1),unit('old',2),unit('passed',1,[{status:'GRADED',passed:true}]),unit('hidden',0)]
    const rowB = [unit('open',2)]
    let failSettings=false,failWindow=false,failTuition=false,bRegistered=true,reads=0
    const db={
      exam:{findMany:async ({where,select})=>{
        reads++
        const actor=select.attempts.where.userId
        assert.equal(where.unit.programId,'P')
        assert.equal(select.questions,undefined)
        assert.equal(Object.hasOwn(select,'answers'),false)
        assert.equal(Object.hasOwn(select.attempts.select,'answers'),false)
        return (actor==='A'?rowA:rowB).filter(x=>where.unit.id.in.includes(x.unitId))
      }},
      programExam:{findMany:async ({where,select}) => {reads++;assert.equal(select.questions,undefined);assert.equal(Object.hasOwn(select.attempts.select,'answers'),false);return where.programId==='P'?[{id:'F',title:'Synthetic final',semester:2,attempts:[],_count:{attempts:0}}]:[]}},
      setting:{findMany:async()=>{if(failSettings)throw Error("setting read failed");return [{key:'EXAM_MAX_ATTEMPTS',value:'3'}]}},
    }
    const windowContextFor=async (_db,userId,programId)=> programId==='P'&&(userId==='A'||userId==='B'&&bRegistered) ? {enrollment:{id:'r-'+userId},program:{id:programId}} : null
    const countedExamAttempts=(id)=>({userId:id})
    const canModifyEnrollmentStudy=()=>true
    const submissionWindowCheck=async (_db,v)=> {
      if(failWindow&&v.requireVerifiedRead)throw Error('synthetic academic read failure')
      if(v.unitId==='old')return {ok:false,code:'UNIT_WINDOW_ENDED',message:'closed'}
      return {ok:true}
    }
    const enforceSemesterTuitionGate=async()=>failTuition?{ok:false,code:'TUITION_ORIGIN_UNVERIFIED',error:'unverified'}:{ok:true}
    const calculateSemesterReadiness=async()=>({readyMarked:false})
    mock.module('@/lib/db', () => ({ db }))
    mock.module('./src/lib/semester-lifecycle', () => ({ windowContextFor, submissionWindowCheck }))
    mock.module('./src/lib/enrollment-status', () => ({ canModifyEnrollmentStudy }))
    mock.module('./src/lib/semester-readiness', () => ({ calculateSemesterReadiness }))
    mock.module('./src/lib/tuition-installments', () => ({ enforceSemesterTuitionGate }))
    const { studentExamSummary, studentExamReadBundle } = await import('./src/lib/student-exam-summary')
    const cards=await studentExamSummary('A','P',['open','old','passed'])
    const a=await studentExamReadBundle('A','P',['open','old','passed'])
    const b=await studentExamReadBundle('B','P',['open'])
    assert.deepEqual(cards,a.cards)
    assert.equal(a.facts.some(f=>f.unitId==='hidden'),false)
    assert.deepEqual(a.facts.map(({status,blockedBy,attempts,actionHint})=>[status,blockedBy,attempts.remaining,actionHint]),[
     ['AVAILABLE',undefined,2,'start'],['BLOCKED','UNIT_WINDOW_ENDED',1,'appeal'],['PASSED',undefined,2,undefined],['BLOCKED','READINESS',3,undefined]])
    assert.equal(b.facts[0].attempts.remaining,1)
    bRegistered=false
    const before=reads,denied=await studentExamReadBundle('B','P',['open'])
    assert.equal(denied.accessible,false);assert.deepEqual(denied.facts,[]);assert.equal(reads,before)
    assert.equal(JSON.stringify(a.facts).includes('answer'),false)
    bRegistered=true
    assert.equal(Object.hasOwn(cards[0],'facts'),false)
    assert.equal((await studentExamReadBundle('A','X',['open'])).accessible,false)
    failSettings=true
    assert.ok((await studentExamSummary('A','P',['open'])).length>0)
    await assert.rejects(studentExamReadBundle('A','P',['open']),/setting read failed/)
    failSettings=false
    failWindow=true
    await assert.rejects(studentExamReadBundle('A','P',['open']),/academic read failure/)
    failWindow=false
    failTuition=true
    assert.ok((await studentExamSummary('A','P',['open'])).length>0)
    await assert.rejects(studentExamReadBundle('A','P',['open']),/TUITION_UNAVAILABLE/)
  `], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: '', DIRECT_URL: '' } })
  expect({ code: run.exitCode, stderr: run.stderr.toString() }).toEqual({ code: 0, stderr: '' })
})
