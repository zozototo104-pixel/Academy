import {expect,test} from 'bun:test'
test('director bound source reads exact owner/programme and official workflow, checking current role and evidence',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import assert from 'node:assert/strict'
 import {mock} from 'bun:test'
 let actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 let config=true,caseCurrent=true,changeDuring=false,proved=false,reads=[],rosterValid=true,programAllowed=true,changeAssignment=false
 process.env.AACT_CAMPUS_DIRECTOR_ACADEMIC_QA='true'
 const decidedAt=new Date('2026-12-01T08:00:00Z')
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-director-eligibility',()=>({directorPreviewEnabled:()=>config,directorCases:(payments,appeals,admissions,enrollments)=>payments.filter(p=>p.status==='REJECTED').map(p=>({caseId:p.id,type:'INSTALLMENT_REJECTED',programId:p.programId,decidedAt:p.decidedAt.toISOString()}))}))
 mock.module('@/lib/campus-director-recommendations',()=>({directorRecommendationConfig:()=>config?{}:null}))
 mock.module('@/lib/campus-supervisor-facts',()=>({campusSupervisorRosterMatches:async()=>rosterValid}))
 mock.module('@/lib/supervisor-scope',()=>({canAccessProgram:async()=>programAllowed}))
 mock.module('@/lib/db',()=>({db:{
  enrollment:{findMany:async q=>{assert.equal(q.where.userId,'owner');assert.ok(q.where.programId==='b'||q.where.programId.in?.[0]==='b');return [{id:'e-b',programId:'b'}]}},
  admissionApplication:{findMany:async q=>{assert.equal(q.where.userId,'owner');assert.ok(q.where.programId==='b'||q.where.programId.in?.[0]==='b');return [{id:'a-b',programId:'b'}]}},
  tuitionInstallmentAppeal:{findMany:async q=>{assert.deepEqual(q.where.admissionId.in,['a-b']);assert.equal(q.where.userId,'owner');reads.push('case');return caseCurrent?[{id:'case-b',programId:'b',status:'REJECTED',decidedAt,admissionId:'a-b'}]:[]},findFirst:async()=>null},
  reopenAppeal:{findMany:async q=>{assert.deepEqual(q.where.enrollmentId.in,['e-b']);return []}},
  program:{findMany:async q=>q.where.id.in.map(id=>({id,titleAr:'برنامج '+id}))},
  campusDirectorBooking:{findFirst:async q=>{
    reads.push(q.select.startsAt?'bookingTime':'booking');assert.equal(q.where.ownerId,'owner');assert.equal(q.where.activeOwnerId,'owner');assert.equal(q.select.summary,undefined)
    return {id:'booking-b',caseId:'case-b',caseType:'INSTALLMENT_REJECTED',caseDecidedAt:decidedAt,state:'BOOKED',startsAt:new Date('2030-02-03T08:00:00Z')}
  }},
  campusDirectorRecommendation:{findMany:async q=>{
    reads.push('recommendation');assert.equal(q.where.ownerId,'owner');assert.equal(q.where.programId,'b');assert.equal(q.select.rationale,undefined)
    if(changeDuring)actor={...actor,id:'other'}
    if(changeAssignment)rosterValid=false
    assert.equal(q.select.executionRef,undefined);return [{id:'r-b',programId:'b'}]
  },findFirst:async q=>{reads.push('recommendationProof');assert.deepEqual(q.where,{id:'r-b',ownerId:'owner',programId:'b'});return {status:'EXECUTED',programId:'b',executedAt:proved?new Date():null,executionRef:proved?'SECRET-PROOF':null}}}
 }}))
 const {readBoundDirectorFacts}=await import('./src/lib/campus-bound-director')
 const scope={kind:'programme',actorId:'owner',role:'STUDENT',programId:'b',enrollmentPairs:[{enrollmentId:'e-b',programId:'b'}],enrollmentIds:['e-b'],admissionIds:['a-b']}
 const plan={tools:[{name:'director.case'}],excluded:[],strictSource:true}
 const ask=kind=>readBoundDirectorFacts(scope,kind,plan)
 const cases=await ask('case');assert.match(cases[0].value,/طلب تقسيط مرفوض/);assert.deepEqual(reads,['case']);reads=[]
 const booking=await ask('booking');assert.match(booking[0].value,/موعدك/);assert.deepEqual(reads,['booking','case','bookingTime']);reads=[]
 caseCurrent=false;const unlinked=await ask('booking');assert.equal(unlinked[0].outcome,'answer');assert.match(unlinked[0].value,/حجز نشط/);assert.doesNotMatch(unlinked[0].value,/2030/);caseCurrent=true
 reads=[];assert.match((await ask('recommendation'))[0].value,/غياب الإثبات/);assert.deepEqual(reads,['recommendation','recommendationProof'])
 proved=true;const verified=await ask('recommendation');assert.match(verified[0].value,/منفّذة بإثبات رسمي/);assert.doesNotMatch(JSON.stringify(verified),/SECRET-PROOF/)
 config=false;reads=[];assert.equal((await ask('recommendation'))[0].outcome,'denied');assert.deepEqual(reads,[]);config=true
 changeDuring=true;assert.equal((await ask('recommendation'))[0].outcome,'denied');changeDuring=false
 actor={...actor,id:'owner'};assert.equal((await readBoundDirectorFacts({...scope,actorId:'else'},'case',plan))[0].outcome,'denied')
 actor={...actor,role:'SUPERVISOR'}
 const supervisor={...scope,role:'SUPERVISOR',supervisorRosterDigest:'assigned',enrollmentIds:[],enrollmentPairs:undefined,admissionIds:[]}
 const sr=await readBoundDirectorFacts(supervisor,'recommendation',plan)
 assert.match(sr[0].value,/منفّذة بإثبات رسمي/)
 programAllowed=false;reads=[];assert.equal((await readBoundDirectorFacts(supervisor,'recommendation',plan))[0].outcome,'denied');assert.deepEqual(reads,[]);programAllowed=true
 changeAssignment=true;assert.equal((await readBoundDirectorFacts(supervisor,'recommendation',plan))[0].outcome,'unavailable');changeAssignment=false;rosterValid=true
 actor={...actor,role:'VISITOR'};reads=[];assert.equal((await readBoundDirectorFacts({...scope,kind:'public',role:'VISITOR'},'booking',plan))[0].outcome,'denied');assert.deepEqual(reads,[])
 const procedure=await readBoundDirectorFacts({kind:'public',actorId:null,role:'GUEST',admissionIds:[],enrollmentIds:[]},'procedure',plan)
 assert.match(procedure[0].value,/الاعتماد لا يعني التنفيذ/)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
