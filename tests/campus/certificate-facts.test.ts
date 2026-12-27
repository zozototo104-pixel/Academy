import { expect, test } from 'bun:test'

test('certificate facts enforce all owner links, exact programme scope and current certificate eligibility', () => {
  const p = Bun.spawnSync([process.execPath, '-e', String.raw`
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let actor={id:'student-a',role:'STUDENT',status:'ACTIVE',email:'a@example.test',emailVerifiedAt:new Date()}
    let query,calls=0,failed=false,extra=false,legacyLink=false,pendingQuery,enrollmentQuery,admissionQuery,pendingRows=[],enrollmentRows={},admissionRows={}
    const callsToEligibility=[]
    const base={id:'private-id',userId:'student-a',type:'PROGRAM_COMPLETION',
      program:'Official title',issuedAt:new Date('2026-12-05T12:00Z'),serial:'AACT-C-2026-00001',
      admission:{programId:'p1'},enrollment:{programId:'p1'},academicResearcherProfile:null}
    const records=[
      base,
      {...base,id:'held',program:'Pending title',serial:'HELD-SERIAL'},
      {...base,id:'foreign-program-link',program:'PRIVATE MISMATCH',enrollment:{programId:'p2'}},
      {...base,id:'researcher-held',type:'ACADEMIC_RESEARCHER',program:'Research',academicResearcherProfile:null},
      {...base,id:'researcher-active',type:'ACADEMIC_RESEARCHER',program:'Research',serial:'RESEARCHER-SERIAL',academicResearcherProfile:{
        userId:'student-a',status:'ACTIVE',expiresAt:new Date('2099-01-01'),revokedAt:null,deletedAt:null}},
      {...base,id:'researcher-other',type:'ACADEMIC_RESEARCHER',program:'PRIVATE OTHER RESEARCHER',academicResearcherProfile:{
        userId:'student-b',status:'ACTIVE',expiresAt:new Date('2099-01-01'),revokedAt:null,deletedAt:null}},
      {...base,id:'researcher-expired',type:'ACADEMIC_RESEARCHER',program:'Research',academicResearcherProfile:{
        userId:'student-a',status:'ACTIVE',expiresAt:new Date('2023-01-01'),revokedAt:null,deletedAt:null}},
      {...base,id:'professional-accreditation',type:'ACCREDITATION',program:'Professional',serial:'PRO-SERIAL'},
      {...base,id:'unknown-type',type:'SOMETHING_ELSE',program:'Unknown',serial:'UNKNOWN-SERIAL'},
    ]
    mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
    mock.module('@/lib/certificate-eligibility',()=>({evaluateCertificateRecordEligibility:async row=>{
      callsToEligibility.push(row.id)
      return {ok:row.id!=='held',error:'PRIVATE FINANCIAL EXPLANATION'}
    }}))
    mock.module('@/lib/db',()=>({db:{enrollment:{findMany:async spec=>{
      enrollmentQuery=spec
      return spec.where.id.in.map(id=>enrollmentRows[id]).filter(Boolean)}},
    admissionApplication:{findMany:async spec=>{
      admissionQuery=spec
      return spec.where.id.in.map(id=>admissionRows[id]).filter(Boolean)}},
    graduationRequest:{findMany:async spec=>{
      pendingQuery=spec
      if(failed)throw Error('private diagnostic')
      return actor.id==='student-a'?pendingRows:[]
    }},program:{findMany:async spec=>spec.where.id.in.map(id=>({id,titleAr:'Program '+id}))},
    certificate:{findMany:async spec=>{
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
    assert.deepEqual(callsToEligibility,['private-id','held','professional-accreditation','unknown-type'])
    assert.deepEqual(result.certificates.map(x=>x.status),['AVAILABLE','NEEDS_REVIEW','NEEDS_REVIEW','AVAILABLE','NEEDS_REVIEW','AVAILABLE','AVAILABLE'])
    assert.equal(result.certificates[0].issuedAt,'2026-12-05T12:00:00.000Z')
    assert.equal(result.certificates[1].issuedAt,null)
    // The official serial reaches only the verified owner, and only for
    // an issued, currently available programme-completion certificate:
    // held and expired serials never appear, and neither do available
    // ACADEMIC_RESEARCHER, professional-accreditation or unknown-type
    // serials.
    assert.equal(result.certificates[0].serial,'AACT-C-2026-00001')
    assert.deepEqual(result.certificates.map(x=>x.serial),['AACT-C-2026-00001',null,null,null,null,null,null])
    assert.deepEqual(result.pending,[])
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE|HELD-SERIAL|RESEARCHER-SERIAL|PRO-SERIAL|UNKNOWN-SERIAL|private-id|student-a/)
    // Explicit official graduation-request states only. The request's
    // string links carry no foreign keys, so each must match a real
    // owned enrollment in the same programme and an agreeing admission
    // link; conflicts state nothing. APPROVED with no issuance on the
    // request is not proof no certificate was ever issued.
    const req=(id,over={})=>({enrollmentId:'e-'+id,userId:'student-a',programId:'p9',
      admissionId:null,status:'APPROVED',certificateId:null,issuedAt:null,...over})
    const enr=(id,over={})=>({id:'e-'+id,userId:'student-a',programId:'p9',admissionId:null,...over})
    pendingRows=[req('same-program',{programId:'p1'}),req('same-program-pending',{programId:'p1',status:'PENDING'})]
    enrollmentRows={'e-same-program':enr('same-program',{programId:'p1'}),
      'e-same-program-pending':enr('same-program-pending',{programId:'p1'})}
    const withPending=await readCampusCertificateFacts('p1')
    assert.deepEqual(pendingQuery.where,{userId:'student-a',status:{in:['PENDING','APPROVED']},programId:'p1'})
    assert.equal(pendingQuery.take,11)
    // Another certificate in the programme never drops the request.
    assert.deepEqual(withPending.pending,[
      {programTitle:'Program p1',status:'APPROVED_PENDING_ISSUANCE'},
      {programTitle:'Program p1',status:'UNDER_REVIEW'}])
    pendingRows=[
      req('ok',{admissionId:'adm-ok'}),
      req('pending',{programId:'p8',status:'PENDING'}),
      req('other-student-enrollment'),
      req('other-program-enrollment'),
      req('missing-enrollment'),
      req('admission-program-conflict',{admissionId:'adm-conflict'}),
      req('admission-owner-conflict',{admissionId:'adm-other'}),
      req('enrollment-link-ok'),
      req('enrollment-link-foreign'),
      req('null-owner-admission',{admissionId:'adm-null'}),
    ]
    enrollmentRows={
      'e-ok':enr('ok',{admissionId:'adm-ok'}),
      'e-pending':enr('pending',{programId:'p8'}),
      'e-other-student-enrollment':enr('other-student-enrollment',{userId:'student-b'}),
      'e-other-program-enrollment':enr('other-program-enrollment',{programId:'p7'}),
      'e-admission-program-conflict':enr('admission-program-conflict',{admissionId:'adm-conflict'}),
      'e-admission-owner-conflict':enr('admission-owner-conflict',{admissionId:'adm-other'}),
      'e-admission-link-conflict':enr('admission-link-conflict',{admissionId:'adm-different'}),
      'e-approved-issued-at':enr('approved-issued-at'),
      'e-approved-linked-certificate':enr('approved-linked-certificate'),
      'e-pending-issued-at':enr('pending-issued-at'),
      'e-enrollment-link-ok':enr('enrollment-link-ok',{admissionId:'adm-enrollment'}),
      'e-enrollment-link-foreign':enr('enrollment-link-foreign',{admissionId:'adm-foreign-enrollment'}),
      'e-null-owner-admission':enr('null-owner-admission',{admissionId:'adm-null'}),
      'e-null-owner-unlinked':enr('null-owner-unlinked'),
    }
    admissionRows={
      'adm-ok':{id:'adm-ok',userId:'student-a',programId:'p9'},
      'adm-conflict':{id:'adm-conflict',userId:'student-a',programId:'p7'},
      'adm-other':{id:'adm-other',userId:'student-b',programId:'p9'},
      'adm-enrollment':{id:'adm-enrollment',userId:'student-a',programId:'p9'},
      'adm-foreign-enrollment':{id:'adm-foreign-enrollment',userId:'student-b',programId:'p9'},
      'adm-null':{id:'adm-null',userId:null,programId:'p9'},
      'adm-null-unlinked':{id:'adm-null-unlinked',userId:null,programId:'p9'},
    }
    const accountPending=await readCampusCertificateFacts()
    // Foreign admissions state nothing even when the enrollment link
    // matches them exactly; a request without admissionId still has
    // its enrollment link verified; a null-owner admission counts only
    // through that owned enrollment link.
    assert.deepEqual(accountPending.pending,[
      {programTitle:'Program p9',status:'APPROVED_PENDING_ISSUANCE'},
      {programTitle:'Program p8',status:'UNDER_REVIEW'},
      {programTitle:'Program p9',status:'APPROVED_PENDING_ISSUANCE'},
      {programTitle:'Program p9',status:'APPROVED_PENDING_ISSUANCE'},
    ])
    pendingRows=[
      req('admission-link-conflict',{admissionId:'adm-ok'}),
      req('null-owner-unlinked',{admissionId:'adm-null-unlinked'}),
      req('approved-issued-at',{issuedAt:new Date('2026-12-01T00:00Z')}),
      req('approved-linked-certificate',{certificateId:'cert-x'}),
      req('pending-issued-at',{status:'PENDING',issuedAt:new Date('2026-12-01T00:00Z')}),
    ]
    assert.deepEqual((await readCampusCertificateFacts()).pending,[])
    assert.equal(enrollmentQuery.where.userId,'student-a')
    assert.deepEqual(admissionQuery.where.OR,[{userId:'student-a'},{userId:null}])
    // Bound scope: a request whose admission (on the request or only on
    // its enrollment) sits outside boundScope.admissionIds states
    // nothing, even with an owned enrollment inside the scope.
    pendingRows=[
      req('bound-in',{programId:'p1',admissionId:'adm-bound-in'}),
      req('bound-out',{programId:'p1',admissionId:'adm-bound-out'}),
      req('bound-enrollment-out',{programId:'p1'}),
    ]
    enrollmentRows={
      'e-bound-in':enr('bound-in',{programId:'p1',admissionId:'adm-bound-in'}),
      'e-bound-out':enr('bound-out',{programId:'p1',admissionId:'adm-bound-out'}),
      'e-bound-enrollment-out':enr('bound-enrollment-out',{programId:'p1',admissionId:'adm-bound-out-2'}),
    }
    admissionRows={
      'adm-bound-in':{id:'adm-bound-in',userId:'student-a',programId:'p1'},
      'adm-bound-out':{id:'adm-bound-out',userId:'student-a',programId:'p1'},
      'adm-bound-out-2':{id:'adm-bound-out-2',userId:'student-a',programId:'p1'},
    }
    const boundPending=await readCampusCertificateFacts('p1',{actorId:'student-a',role:'STUDENT',
      kind:'programme',programId:'p1',admissionIds:['adm-bound-in'],
      enrollmentIds:['e-bound-in','e-bound-out','e-bound-enrollment-out'],certificateIds:['private-id']})
    assert.deepEqual(boundPending.pending,[{programTitle:'Program p1',status:'APPROVED_PENDING_ISSUANCE'}])
    assert.deepEqual(enrollmentQuery.where,{id:{in:['e-bound-in','e-bound-out','e-bound-enrollment-out']},
      userId:'student-a',programId:'p1'})
    assert.deepEqual(admissionQuery.where.id.in,['adm-bound-in'])
    // LIMIT+1 on requests: the eleventh row only marks truncation, and
    // a non-AVAILABLE serial still never leaks (held record above).
    pendingRows=Array.from({length:11},(_,i)=>req('cap-'+i))
    enrollmentRows=Object.fromEntries(pendingRows.map((r,i)=>[r.enrollmentId,enr('cap-'+i)]))
    admissionRows={}
    const requestCapped=await readCampusCertificateFacts()
    assert.equal(requestCapped.pending.length,10)
    assert.equal(requestCapped.truncated,true)
    assert.doesNotMatch(JSON.stringify(requestCapped),/HELD-SERIAL/)
    pendingRows=[]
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
    assert.deepEqual(await readCampusCertificateFacts(),{status:'ok',scope:'account',certificates:[],pending:[],truncated:false})
    const before=calls
    actor={...actor,status:'DISABLED'}
    assert.deepEqual(await readCampusCertificateFacts(),{status:'not_accessible'})
    assert.deepEqual(await readCampusCertificateFacts('invalid/path'),{status:'not_accessible'})
    assert.equal(calls,before)
  `], {cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
