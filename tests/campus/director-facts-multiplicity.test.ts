import {expect,test} from 'bun:test'

// Director facts must represent every file honestly: several cases across
// programmes are counted and named, the 25-case cap is disclosed, a booking
// on another file is never phrased as no booking, and the latest
// recommendation carries its scoped totals instead of standing for all files.
test('bound director facts show multiplicity, truncation and other-file booking',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import assert from 'node:assert/strict'
 import {mock} from 'bun:test'
 const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 const decidedAt=new Date('2026-12-01T08:00:00Z')
 let cases=[]
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-director-eligibility',()=>({directorPreviewEnabled:()=>true,
   directorCases:(_installments,_appeals,admissions,enrollments)=>cases.filter(c=>[...admissions,...enrollments].some(r=>r.programId===c.programId))}))
 mock.module('@/lib/campus-director-recommendations',()=>({directorRecommendationConfig:()=>({})}))
 mock.module('@/lib/campus-supervisor-facts',()=>({campusSupervisorRosterMatches:async()=>true}))
 mock.module('@/lib/supervisor-scope',()=>({canAccessProgram:async()=>true}))
 mock.module('@/lib/db',()=>({db:{
  enrollment:{findMany:async q=>[{id:'e-a',programId:'a'},{id:'e-b',programId:'b'}].filter(r=>!q.where.programId||(typeof q.where.programId==='object'?q.where.programId.in.includes(r.programId):r.programId===q.where.programId))},
  admissionApplication:{findFirst:async q=>q.where.id==='a-a'?{programId:'a'}:null,findMany:async q=>[{id:'a-a',programId:'a'},{id:'a-b',programId:'b'}].filter(r=>!q.where.programId||(typeof q.where.programId==='object'?q.where.programId.in.includes(r.programId):r.programId===q.where.programId))},
  tuitionInstallmentAppeal:{findMany:async()=>[],findFirst:async q=>q.orderBy?{id:'case-a',status:'REJECTED',programId:'a',decidedAt}:{programId:'a',admissionId:'a-a'}},
  reopenAppeal:{findMany:async()=>[]},
  program:{findMany:async q=>q.where.id.in.map(id=>({id,titleAr:'برنامج '+id}))},
  campusDirectorBooking:{findFirst:async()=>({id:'booking-a',caseId:'case-a',caseType:'INSTALLMENT_REJECTED',caseDecidedAt:decidedAt,state:'BOOKED',startsAt:new Date('2030-02-03T08:00:00Z')})},
  campusDirectorRecommendation:{findMany:async q=>[
    {id:'r3',programId:'b'},{id:'r2',programId:'b'},{id:'r1',programId:'b'},
  ].filter(r=>!q.where.programId||r.programId===q.where.programId),findFirst:async q=>{assert.equal(q.where.id,'r3');return {status:'PENDING',programId:'b',executedAt:null,executionRef:null}}},
 }}))
 const {readBoundDirectorFacts}=await import('./src/lib/campus-bound-director')
 const plan={tools:[{name:'director.case'}],excluded:[],strictSource:true}
 const account={kind:'account',actorId:'owner',role:'STUDENT',
   enrollmentPairs:[{enrollmentId:'e-a',programId:'a'},{enrollmentId:'e-b',programId:'b'}],
   enrollmentIds:['e-a','e-b'],admissionIds:['a-a','a-b']}
 const programmeB={kind:'programme',actorId:'owner',role:'STUDENT',programId:'b',
   enrollmentPairs:[{enrollmentId:'e-b',programId:'b'}],enrollmentIds:['e-b'],admissionIds:['a-b']}

 // Several cases in two programmes: counted, named, none picked automatically.
 cases=[
  {caseId:'case-a',type:'INSTALLMENT_REJECTED',programId:'a',decidedAt:decidedAt.toISOString()},
  {caseId:'case-b',type:'REOPEN_REJECTED',programId:'b',semester:2,decidedAt:decidedAt.toISOString()},
 ]
 const multi=await readBoundDirectorFacts(account,'case',plan)
 assert.match(multi[0].value,/2 قضية موثقة ظاهرة في 2 برامج مختلفة/)
 assert.match(multi[0].value,/لم أختر ملفًا بعينه تلقائيًا/)
 assert.ok(multi.some(f=>f.value.includes('برنامج a')))
 assert.ok(multi.some(f=>f.value.includes('برنامج b')))

 // The 25-case display cap is disclosed instead of implying completeness.
 cases=Array.from({length:25},(_,i)=>({caseId:'c'+i,type:'INSTALLMENT_REJECTED',programId:'b',decidedAt:decidedAt.toISOString()}))
 const capped=await readBoundDirectorFacts(programmeB,'case',plan)
 assert.match(capped[0].value,/25 قضية موثقة ظاهرة/)
 assert.match(capped[0].value,/حد العرض \(25 قضية\) فقد توجد قضايا أخرى/)

 // A booking for programme a, asked from programme b, is an existing
 // booking on another file — answered, never an empty denial.
 cases=[{caseId:'case-a',type:'INSTALLMENT_REJECTED',programId:'a',decidedAt:decidedAt.toISOString()}]
 const other=await readBoundDirectorFacts(programmeB,'booking',plan)
 assert.equal(other[0].outcome,'answer')
 assert.match(other[0].value,/حجز نشط/)
 assert.match(other[0].value,/لا يعني عدم وجود حجز/)

 // Latest recommendation carries programme and scoped file count.
 const reco=await readBoundDirectorFacts(programmeB,'recommendation',plan)
 assert.match(reco[0].value,/برنامج b/)
 assert.match(reco[0].value,/الأحدث من 3 ملف توصية/)
 assert.doesNotMatch(JSON.stringify(reco),/proof/)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
