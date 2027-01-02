import { expect, test } from 'bun:test'

test('campus staff context separates dashboard, current presence, daily intake and open requests',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'admin',role:'ADMIN',status:'ACTIVE',name:'QA'}
    let fail=false,reads=0
    const empty={findMany:async()=>[]},zero={count:async()=>0}
    const db={
      program:empty,admissionApplication:empty,lectureSession:empty,thesisSubmission:zero,
      payment:{count:async()=>919,groupBy:async()=>[]},examAttempt:zero,programExamAttempt:zero,reopenAppeal:zero,
      campusPresence:{count:async({where})=>where.place?1:4},
      humanHandoffRequest:{count:async({where})=>{
        assert.equal(where.source,'CAMPUS')
        if(!where.createdAt){assert.deepEqual(where.status,{not:'CLOSED'});return 3}
        reads++
        assert.equal(where.status,undefined)
        const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Gaza',dateStyle:'short',timeStyle:'short'})
        assert.equal(day.format(where.createdAt.gte).slice(-5),'00:00')
        assert.equal(day.format(where.createdAt.gte).split(' ')[0],day.format(where.createdAt.lte).split(' ')[0])
        if(fail)throw Error('offline')
        return 7
      }}
    }
    mock.module('@/lib/db',()=>({db}))
    mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
    const {readCampusContext}=await import('./src/lib/campus-context')
    const ask=q=>readCampusContext(undefined,false,false,q)
    assert.match((await ask('')).staffSummary,/919/)
    assert.doesNotMatch((await ask('سؤال غامض')).staffSummary,/919|الحاضرون/)
    assert.equal(reads,0)
    const view=await ask('شو وضع المقر اليوم')
    assert.match(view.staffSummary,/ثانية 4/)
    assert.match(view.staffSummary,/عددها 7/)
    assert.match(view.staffSummary,/المفتوحة 3/)
    assert.doesNotMatch(view.staffSummary,/919/)
    assert.match((await ask('كم زائر دخل المقر اليوم')).staffSummary,/لا يتوفر إجمالي/)
    fail=true
    assert.match((await ask('حركة المقر اليوم')).staffSummary,/تعذّر/)
    assert.equal(reads,3)
    actor=null
    const guest=await ask('شو وضع المقر اليوم')
    assert.equal(guest.staffFacts,undefined)
    assert.equal(reads,3)
  `],{env:{...process.env,DATABASE_URL:'',DIRECT_URL:''}})
  expect(result.stderr.toString()).not.toContain('AssertionError')
  expect(result.exitCode).toBe(0)
})
