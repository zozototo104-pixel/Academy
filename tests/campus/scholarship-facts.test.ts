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

test('coverage uses the owned admission, approved invoice credit and official tuition balance', () => {
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let selected='a', full=true, failPlan=false, plans=0
    const app=(id, programId, scholarshipFull)=>({id,programId,program:'title-'+programId,scholarshipFull})
    const actor={id:'student',role:'STUDENT',status:'ACTIVE',email:'QA@example.test',emailVerifiedAt:new Date()}
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/scholarship-waitlist',()=>({scholarshipOrganizationEnabled:()=>false}))
    mock.module('@/lib/tuition-installments',()=>({getStudentTuitionPlan:async(user,program)=>{
      assert.equal(user,actor.id);assert.equal(program,'p1');plans++
      if(failPlan)throw Error('private plan')
      return {admissionId:selected,remainingTuition:full?0:71}
    }}))
    mock.module('@/lib/db',()=>({db:{
      admissionApplication:{findMany:async spec=>{
        assert.equal(spec.select.scholarshipFull,true)
        return spec.where.programId==='p1'?[app('a','p1',full)]:
          spec.where.programId==='p2'?[app('b','p2',true)]:[app('a','p1',full),app('b','p2',true)]
      }},
      payment:{findMany:async spec=>{
        assert.equal(spec.select.waivedAmountCents,true)
        const invoice={admissionId:'a',purpose:'TUITION',waiverStatus:'APPROVED',originalAmountCents:10000,waivedAmountCents:full?10000:2900,amountCents:full?0:7100,currency:'USD',status:full?'WAIVED':'UNPAID',enrollment:{programId:'p1'}}
        return [invoice,{...invoice,admissionId:'b'}, {...invoice,waiverStatus:'VERIFIED'}, {...invoice,originalAmountCents:1}, {...invoice,enrollment:{programId:'p2'}}]
      }}
    }}))
    const {readCampusScholarshipFacts}=await import('./src/lib/campus-scholarship-facts')
    const all=await readCampusScholarshipFacts(undefined,true)
    assert.deepEqual(all.coverage,{state:'selection_required'});assert.equal(plans,0)
    const approved=await readCampusScholarshipFacts('p1',true)
    assert.deepEqual(approved.coverage,{state:'verified',programTitle:'title-p1',fullProgramGrant:true,remainingTuition:0,invoiceCredits:[{purpose:'TUITION',originalCents:10000,waivedCents:10000,invoiceChargeCents:0,currency:'USD',paymentStatus:'WAIVED'}]})
    full=false
    const partial=await readCampusScholarshipFacts('p1',true)
    assert.equal(partial.coverage.fullProgramGrant,false);assert.equal(partial.coverage.remainingTuition,71)
    assert.equal(partial.coverage.invoiceCredits.length,1);assert.equal(partial.coverage.invoiceCredits[0].waivedCents,2900)
    selected='b'
    assert.deepEqual((await readCampusScholarshipFacts('p1',true)).coverage,{state:'unavailable'})
    selected='a';failPlan=true
    const failed=await readCampusScholarshipFacts('p1',true)
    assert.equal(failed.status,'ok');assert.deepEqual(failed.coverage,{state:'unavailable'})
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
