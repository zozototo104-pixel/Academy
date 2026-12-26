import { expect, test } from 'bun:test'

test('certificate facts enforce all owner links, exact programme scope and current certificate eligibility', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
    let query,calls=0,failed=false,extra=false,legacyLink=false
    const callsToEligibility=[]
    const base={id:'private-id',userId:'student-a',type:'PROGRAM_COMPLETION',
      program:'Official title',issuedAt:new Date('2026-12-05T12:00Z'),serial:'PRIVATE SERIAL',
      admission:{programId:'p1'},enrollment:{programId:'p1'},academicResearcherProfile:null}
    const records=[
      base,
      {...base,id:'held',program:'Pending title'},
      {...base,id:'foreign-program-link',program:'PRIVATE MISMATCH',enrollment:{programId:'p2'}},
      {...base,id:'researcher-held',type:'ACADEMIC_RESEARCHER',program:'Research',academicResearcherProfile:null},
      {...base,id:'researcher-active',type:'ACADEMIC_RESEARCHER',program:'Research',academicResearcherProfile:{
        userId:'student-a',status:'ACTIVE',expiresAt:new Date('2099-01-01'),revokedAt:null,deletedAt:null}},
      {...base,id:'researcher-other',type:'ACADEMIC_RESEARCHER',program:'PRIVATE OTHER RESEARCHER',academicResearcherProfile:{
        userId:'student-b',status:'ACTIVE',expiresAt:new Date('2099-01-01'),revokedAt:null,deletedAt:null}},
      {...base,id:'researcher-expired',type:'ACADEMIC_RESEARCHER',program:'Research',academicResearcherProfile:{
        userId:'student-a',status:'ACTIVE',expiresAt:new Date('2023-01-01'),revokedAt:null,deletedAt:null}},
    ]
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/certificate-eligibility',()=>({evaluateCertificateRecordEligibility:async row=>{
      callsToEligibility.push(row.id)
      return {ok:row.id!=='held',error:'PRIVATE FINANCIAL EXPLANATION'}
    }}))
    mock.module('@/lib/db',()=>({db:{certificate:{findMany:async spec=>{
      calls++;query=spec
      if(failed)throw Error('private diagnostic')
      if(actor.id!=='student-a')return []
      return extra?Array.from({length:11},()=>base):legacyLink?[
        {...base,id:'legacy-link',admission:{programId:null},enrollment:{programId:'p1'}},
        {...base,id:'no-programme',admission:{programId:null},enrollment:null},
      ]:records
    }}}}))
    const {readCampusCertificateFacts}=await import('./src/lib/campus-certificate-facts.ts')
    const result=await readCampusCertificateFacts('p1')
    assert.equal(result.status,'ok')
    assert.equal(result.scope,'program')
    assert.deepEqual(query.where.AND,[
      {OR:[{userId:null},{userId:'student-a'}]},
      {OR:[{admissionId:null},{admission:{is:{userId:'student-a',OR:[{programId:'p1'},{programId:null}]}}}]},
      {OR:[{enrollmentId:null},{enrollment:{is:{userId:'student-a',programId:'p1'}}}]},
      {OR:[{admission:{is:{userId:'student-a',programId:'p1'}}},{enrollment:{is:{userId:'student-a',programId:'p1'}}}]},
    ])
    assert.equal(query.where.valid,true)
    assert.equal(query.where.revokedAt,null)
    assert.equal(query.select.qrToken,undefined)
    assert.equal(query.select.uploadedFileKey,undefined)
    assert.equal(query.select.grade,undefined)
    assert.equal(query.select.holderName,undefined)
    assert.deepEqual(callsToEligibility,['private-id','held'])
    assert.deepEqual(result.certificates.map(x=>x.status),['AVAILABLE','NEEDS_REVIEW','NEEDS_REVIEW','AVAILABLE','NEEDS_REVIEW'])
    assert.equal(result.certificates[0].issuedAt,'2026-12-05T12:00:00.000Z')
    assert.equal(result.certificates[1].issuedAt,null)
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|private-id|student-a/)
    const scope={actorId:'student-a',role:'STUDENT',kind:'programme',programId:'p1',admissionIds:[],enrollmentIds:[],certificateIds:['private-id']}
    const scoped=await readCampusCertificateFacts('p1',scope)
    assert.equal(scoped.status,'ok')
    assert.deepEqual(query.where.id.in,['private-id'])
    assert.equal(scoped.certificates.length,1)
    assert.equal(scoped.certificates[0].status,'AVAILABLE')
    assert.deepEqual(await readCampusCertificateFacts('p1',{...scope,certificateIds:undefined}),{status:'unavailable'})
    legacyLink=true
    const inherited=await readCampusCertificateFacts('p1',{...scope,certificateIds:['legacy-link','no-programme']})
    assert.equal(inherited.certificates.length,1)
    assert.equal(inherited.certificates[0].status,'AVAILABLE')
    legacyLink=false
    extra=true
    const capped=await readCampusCertificateFacts()
    assert.equal(capped.certificates.length,10)
    assert.equal(capped.truncated,true)
    failed=true
    assert.deepEqual(await readCampusCertificateFacts(),{status:'unavailable'})
    failed=false
    actor={...actor,id:'student-b'}
    assert.deepEqual(await readCampusCertificateFacts(),{status:'ok',scope:'account',certificates:[],truncated:false})
    const before=calls
    actor={...actor,status:'DISABLED'}
    assert.deepEqual(await readCampusCertificateFacts(),{status:'not_accessible'})
    assert.deepEqual(await readCampusCertificateFacts('invalid/path'),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
