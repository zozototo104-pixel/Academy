import { expect, test } from 'bun:test'

test('official installment facts separate request and approval and enforce linked ownership', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    let appQuery,enrollmentQuery,appealQuery,calls=0,failed=false,long=false
    const draft={admissionId:'private-app',requestedInitialAmount:35.5,approvedInitialAmount:10,private:'PRIVATE NOTE'}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findMany:async spec=>{
        calls++;appQuery=spec
        if(failed)throw Error('private diagnostic')
        if(spec.where.userId!=='student-a'||spec.where.programId&&spec.where.programId!=='p1')return []
        return [{id:'private-app',programId:'p1',program:'Exact programme'}]
      }},
      enrollment:{findMany:async spec=>{enrollmentQuery=spec;return [{id:'private-enrollment',programId:'p1'}]}},
      tuitionInstallmentAppeal:{findMany:async spec=>{
        appealQuery=spec
        return long?Array.from({length:11},()=>({...draft,status:'PENDING'})):[
          {...draft,status:'PENDING'},{...draft,status:'APPROVED'},
          {...draft,status:'REJECTED'},{...draft,status:'CANCELLED'},
          {...draft,status:'APPROVED',approvedInitialAmount:Infinity},
          {...draft,status:'OLD_UNKNOWN'},
        ]
      }},
    }}))
    const {readCampusInstallmentFacts}=await import('./src/lib/campus-installment-facts.ts')
    const result=await readCampusInstallmentFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.scope,'program')
    assert.deepEqual(appQuery.where,{userId:'student-a',email:'a@example.test',programId:'p1'})
    assert.deepEqual(enrollmentQuery.where,{userId:'student-a',programId:{in:['p1']}})
    assert.deepEqual(appealQuery.where.AND,[
      {OR:[{userId:'student-a'},{userId:null}]},
      {OR:[{admissionId:'private-app',AND:[
        {OR:[{programId:'p1'},{programId:null}]},
        {OR:[{enrollmentId:'private-enrollment'},{enrollmentId:null}]},
      ]}]},
    ])
    assert.deepEqual(appealQuery.select,{admissionId:true,status:true,requestedInitialAmount:true,approvedInitialAmount:true})
    assert.deepEqual(result.requests.map(p=>p.status),['PENDING','APPROVED','REJECTED','CANCELLED','APPROVED','UNKNOWN'])
    assert.deepEqual(result.requests.map(p=>p.approvedFirstCents),[null,1000,null,null,null,null])
    assert.deepEqual(result.requests.map(p=>p.requestedFirstCents),[3550,3550,3550,3550,3550,null])
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE NOTE|private-app|private-enrollment|student-a/)
    long=true
    const capped=await readCampusInstallmentFacts()
    assert.equal(capped.requests.length,10)
    assert.equal(capped.truncated,true)
    assert.deepEqual(await readCampusInstallmentFacts('p2'),{status:'not_accessible'})
    failed=true
    assert.deepEqual(await readCampusInstallmentFacts(),{status:'unavailable'})
    failed=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusInstallmentFacts(),{status:'ok',scope:'account',requests:[],truncated:false})
    const before=calls
    actor={...actor,emailVerifiedAt:null}
    assert.deepEqual(await readCampusInstallmentFacts(),{status:'not_accessible'})
    assert.deepEqual(await readCampusInstallmentFacts('invalid/path'),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
