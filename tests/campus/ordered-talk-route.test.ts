import {expect,test} from 'bun:test'
test('actual talk route executes bound independent clauses in order, calls platform provider once and excludes refused or denied readers',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
  let calls=0,reads=[],revokeAfterRead=false,revokeDuringPhrasing=false,amountA=11100
  const context={name:'PRIVATE NAME',role:'STUDENT',cards:[],programs:[
    {id:'p-a',title:'إدارة المشاريع والقيادة',state:'active',study:true,supervisor:null},
    {id:'p-b',title:'التدريب والقيادة',state:'active',study:true,supervisor:null}],grantStatus:'verified'}
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'},{programId:'p-b',enrollmentId:'e-b'}],admissions:[{programId:'p-a',admissionId:'a-a'},{programId:'p-b',admissionId:'a-b'}],certificates:[{programId:'p-a',certificateId:'cert-a'},{programId:'p-b',certificateId:'cert-b'}]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind?.(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
  mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async(p,scope)=>{
    reads.push('invoice:'+p);if(revokeAfterRead)user={...user,id:'another'};assert.equal(scope.actorId,'owner');assert.deepEqual(scope.admissionIds,[p==='p-a'?'a-a':'a-b'])
    return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'QA-'+p,purpose:'TUITION',paymentStatus:'PAID',proofStatus:null,amountCents:p==='p-a'?amountA:22200,currency:'USD',refundStatus:null}]}
  }}))
  mock.module('@/lib/campus-admission-facts',()=>({readCampusAdmissionFacts:async(p,scope)=>{
    reads.push('admission:'+p);assert.equal(scope.actorId,'owner');assert.deepEqual(scope.admissionIds,[p==='p-a'?'a-a':'a-b'])
    return {status:'ok',scope:'program',truncated:false,applications:[{programId:p,programTitle:'QA admission '+p,status:'UNDER_REVIEW',studyMode:null,documents:{state:'NOT_APPLICABLE'}}]}
  }}))
  mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:async(id,bound)=>{
    assert.equal(id,'a-a');assert.equal(bound.scope.programId,'p-a');assert.equal(bound.email,'owner@example.test')
    return {admissionId:id,program:'QA plan',paidTuition:125,totalTuition:500,remainingTuition:375}
  }}))
  mock.module('@/lib/campus-study-facts',()=>({readCampusStudyFacts:async(p,units,scope)=>{
    assert.equal(p,'p-a');assert.deepEqual(scope.enrollmentIds,['e-a']);reads.push('study:'+p)
    return {status:'ok',scope:'program',truncated:false,programs:[{programTitle:'QA study A',studyState:'CURRENT',progress:{completed:3,total:8,percent:37.5}}]}
  }}))
  mock.module('@/lib/campus-certificate-facts',()=>({readCampusCertificateFacts:async(p,scope)=>{
    assert.equal(p,'p-b');assert.deepEqual(scope.certificateIds,['cert-b']);reads.push('certificate:'+p)
    return {status:'ok',scope:'program',truncated:false,certificates:[{programTitle:'QA certificate B',type:'PROGRAM_COMPLETION',status:'AVAILABLE',issuedAt:null}]}
  }}))
  mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>{throw Error('should not read refused')}}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    calls++;if(revokeDuringPhrasing)user={...user,id:'another'}; const payload=JSON.stringify(opts)
    for(const privateText of ['PRIVATE NAME','QA-p-a','111.00','QA admission p-b','STALE RAW','a-a','التدريب والقيادة'])assert.ok(!payload.includes(privateText),privateText)
    const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async (question,previous,followUpContext)=>{const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',programId:'p-a',question,previous,followUpContext})}));assert.equal(response.status,200);return response.json()}
  const first=await ask('كم فاتورتي في برنامج إدارة المشاريع والقيادة، وشو صار بقبولي في برنامج التدريب والقيادة، بلا أقساط')
  assert.deepEqual(first.parts.map(p=>[p.index,p.outcome]),[[1,'answer'],[2,'answer']])
  assert.match(first.parts[0].answer,/111.00/);assert.doesNotMatch(first.parts[0].answer,/222.00|QA admission/)
  assert.match(first.parts[1].answer,/QA admission p-b/)
  assert.deepEqual(reads.sort(),['admission:p-b','invoice:p-a'])
  assert.equal(calls,1);assert.equal(first.actions.length,0);assert.deepEqual(first.parts[0].actions,[]);assert.deepEqual(first.parts[1].actions,[])
  reads=[]
  const scopedPlan=await ask('كم المتبقي من خطة الرسوم، وشو صار بقبولي في برنامج التدريب والقيادة')
  assert.deepEqual(scopedPlan.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(scopedPlan.parts[0].answer,/375/)
  assert.deepEqual(scopedPlan.parts[0].actions,[{label:'فتح خطة الرسوم المحددة داخل المقر',href:'/dashboard?tab=payments&plan=a-a'}])
  assert.equal(scopedPlan.parts[1].actions.length,0)
  assert.equal(calls,2)
  reads=[];user={...user,id:'another'}
  const revoked=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.deepEqual(revoked.parts.map(p=>p.outcome),['denied','denied'])
  assert.equal(calls,2);assert.equal(reads.length,0)
  user={...user,id:'owner'};revokeAfterRead=true
  const duringRead=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.ok(duringRead.parts.every(p=>p.outcome==='denied'));assert.equal(calls,2)
  assert.doesNotMatch(duringRead.answer,/111.00|QA admission/)
  user={...user,id:'owner'};revokeAfterRead=false
  const mixed=await ask('كم فاتورتي، وشو امتحاناتي؟')
  assert.deepEqual(mixed.parts.map(p=>p.outcome),['answer','unavailable'])
  assert.match(mixed.parts[0].answer,/111.00/)
  assert.equal(calls,3)
  revokeDuringPhrasing=true
  const duringPhrasing=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.ok(duringPhrasing.parts.every(p=>p.outcome==='denied'))
  assert.doesNotMatch(duringPhrasing.answer,/111.00|QA admission/)
  assert.equal(calls,4)
  revokeDuringPhrasing=false
  user={...user,id:'owner'};reads=[]
  const study=await ask('شو تقدمي في برنامج إدارة المشاريع والقيادة، وشو شهادتي في برنامج التدريب والقيادة؟')
  assert.deepEqual(study.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(study.parts[0].answer,/QA study A/)
  assert.match(study.parts[1].answer,/QA certificate B/)
  assert.deepEqual(reads.sort(),['certificate:p-b','study:p-a'])
  assert.equal(calls,5)
  reads=[]
  const refusal=await ask('من دون فاتورة أو قسط، مش طالب الكشف المالي.')
  assert.equal(refusal.outcome,'answer');assert.equal(refusal.contextAmbiguous,true);assert.deepEqual(refusal.actions,[])
  assert.equal(reads.length,0);assert.equal(calls,5)
  const styled=await ask('ممكن مبلغ فاتورتي الحالية، بشكل مختصر لو تكرمت؟')
  assert.deepEqual(styled.parts.map(p=>p.outcome),['answer'])
  assert.match(styled.parts[0].answer,/111.00/);assert.deepEqual(reads,['invoice:p-a']);assert.equal(calls,6)
  reads=[]
  const mixedNegation=await ask('بلا فاتورة أو قسط، بس بدي حالة قبولي')
  assert.deepEqual(mixedNegation.parts.map(p=>p.outcome),['answer'])
  assert.deepEqual(reads,['admission:p-a']);assert.equal(calls,7)
  reads=[]
  const plain=await ask('ممكن مبلغ فاتورتي الحالية؟')
  assert.deepEqual(plain.parts.map(p=>[p.outcome,p.answer,p.actions]),styled.parts.map(p=>[p.outcome,p.answer,p.actions]))
  assert.deepEqual(reads,['invoice:p-a']);assert.equal(calls,8)
  reads=[];amountA=34500
  const fresh=await ask('طيب قديش؟','ممكن مبلغ فاتورتي الحالية، بشكل مختصر لو تكرمت؟')
  assert.match(fresh.parts[0].answer,/345.00/);assert.deepEqual(reads,['invoice:p-a']);assert.equal(calls,9)
  reads=[]
  const otherProgram=await ask('طيب قديش؟','كم فاتورتي في برنامج التدريب والقيادة؟')
  assert.match(otherProgram.parts[0].answer,/222.00/);assert.deepEqual(reads,['invoice:p-b']);assert.equal(calls,10)
  reads=[]
  const ambiguousFollow=await ask('طيب قديش؟','كم فاتورتي، وشو صار بقبولي؟')
  assert.equal(ambiguousFollow.outcome,'clarify');assert.equal(reads.length,0);assert.equal(calls,10)
  const switched=await ask('طيب قديش؟','كم فاتورتي؟','ambiguous')
  assert.equal(switched.outcome,'clarify');assert.equal(calls,10)
  const {planCampusOrderedRequest}=await import('./src/lib/campus-ordered-request.ts')
  for(const q of ['شو امتحاناتي؟','شو امتحاناتي، بشكل مختصر لو تكرمت؟']){
    assert.equal(planCampusOrderedRequest({desk:'exams-appeals',question:q,programId:'p-a'},context,binding,Date.now()+5000),undefined)
  }
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})

test('a public visitor asking about their supervisor or lecture gets safe service navigation, not a private read',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import {mock} from 'bun:test'
  import assert from 'node:assert/strict'
  let reads=0,model=0
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_prior,bind)=>{
    const context={name:null,role:'GUEST',programs:[],cards:[]}
    bind?.({actorId:null,role:'GUEST',publicProgramIds:[],enrolled:[],admissions:[]})
    const {answerCampusQuestion}=await import('./src/lib/campus-talk')
    return {context,reply:answerCampusQuestion(q,context)}
  }}))
  mock.module('@/lib/campus-supervision-facts',()=>({readCampusSupervisionFacts:async()=>{reads++;throw Error('private read')}}))
  mock.module('@/lib/campus-lecture-facts',()=>({readCampusLectureFacts:async()=>{reads++;throw Error('private read')}}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>{model++;throw Error('not needed for access condition')}}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  for(const [question,desk,condition] of [
    ['من مشرفي؟','advisor',/يظهر اسم المشرف بعد القبول والتعيين/],
    ['متى محاضرتي؟','lecturer',/تظهر محاضرات الدفعة بعد تفعيل الدراسة/],
  ]){
    const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}))
    assert.equal(response.status,200)
    const body=await response.json()
    assert.equal(body.desk,desk);assert.equal(body.outcome,'denied');assert.equal(body.contextAmbiguous,true)
    assert.match(body.publicAccessCondition,condition)
    assert.deepEqual(body.actions,[{label:'البرامج والتقديم',href:'/apply'}])
    assert.equal(body.parts,undefined)
  }
  assert.equal(reads,0);assert.equal(model,0)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
