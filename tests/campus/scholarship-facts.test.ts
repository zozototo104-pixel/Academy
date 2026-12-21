import { expect, test } from 'bun:test'

test('scholarship evidence separates waitlist notices from approved waivers and proves original ownership', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'A@EXAMPLE.TEST',emailVerifiedAt:new Date()}
    let appQuery,paymentQuery,waitQuery,calls=0,failed=false,enabled=true,long=false
    const app={id:'private-app',programId:'p1',program:'Own programme'}
    const waiver={admissionId:app.id,purpose:'TUITION',waiverStatus:'REQUESTED',enrollment:{programId:'p1'},secret:'PRIVATE CODE'}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/scholarship-waitlist',()=>({scholarshipOrganizationEnabled:()=>enabled}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findMany:async spec=>{
        calls++;appQuery=spec
        if(failed)throw Error('PRIVATE DIAGNOSTIC')
        return spec.where.userId==='student-a'&&(!spec.where.programId||spec.where.programId==='p1')?[app]:[]
      }},
      payment:{findMany:async spec=>{
        paymentQuery=spec
        return long?Array.from({length:11},()=>waiver):[
          waiver,{...waiver,waiverStatus:'APPROVED'},{...waiver,waiverStatus:'APPROVED',enrollment:{programId:'other'}},
        ]
      }},
      scholarshipWaitlistEntry:{findMany:async spec=>{
        waitQuery=spec
        return [{admissionId:app.id,status:'NOTIFIED',definition:{title:'Organized study grant'}}]
      }},
    }}))
    const {readCampusScholarshipFacts}=await import('./src/lib/campus-scholarship-facts.ts')
    const result=await readCampusScholarshipFacts('p1')
    assert.equal(result.status,'ok')
    assert.deepEqual(appQuery.where,{userId:'student-a',email:'a@example.test',programId:'p1'})
    assert.deepEqual(paymentQuery.where.admissionId,{in:['private-app']})
    assert.deepEqual(paymentQuery.where.AND.find(x=>x.NOT).NOT,{refundClaim:{is:{refundRequest:{is:{status:'PAID'}}}}})
    assert.deepEqual(paymentQuery.select,{admissionId:true,purpose:true,waiverStatus:true,enrollment:{select:{programId:true}}})
    assert.equal(waitQuery.where.userId,'student-a')
    assert.deepEqual(waitQuery.where.OR,[{admissionId:'private-app',programId:'p1',definition:{is:{programs:{some:{programId:'p1'}}}}}])
    assert.equal(waitQuery.where.definition.is.active,true)
    assert.deepEqual(waitQuery.where.definition.is.accreditationTypes,{isEmpty:true})
    assert.deepEqual(result.waivers.map(x=>x.status),['REQUESTED','APPROVED'])
    assert.deepEqual(result.waitlist,{state:'verified',entries:[{programTitle:'Own programme',title:'Organized study grant',status:'NOTIFIED'}]})
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE CODE|private-app|student-a|RESERVED/)
    enabled=false
    assert.deepEqual((await readCampusScholarshipFacts('p1')).waitlist,{state:'disabled'})
    long=true
    assert.equal((await readCampusScholarshipFacts('p1')).truncated,true)
    assert.deepEqual(await readCampusScholarshipFacts('p2'),{status:'not_accessible'})
    failed=true
    assert.deepEqual(await readCampusScholarshipFacts(),{status:'unavailable'})
    failed=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusScholarshipFacts(),{status:'ok',scope:'account',waivers:[],waitlist:{state:'disabled'},truncated:false})
    const before=calls
    actor={...actor,status:'DISABLED'}
    assert.deepEqual(await readCampusScholarshipFacts(),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
