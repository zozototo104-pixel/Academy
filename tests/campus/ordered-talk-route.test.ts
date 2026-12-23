import {expect,test} from 'bun:test'
test('actual talk route executes bound independent clauses in order, calls platform provider once and excludes refused or denied readers',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
  let calls=0,reads=[],revokeAfterRead=false,revokeDuringPhrasing=false
  const context={name:'PRIVATE NAME',role:'STUDENT',cards:[],programs:[
    {id:'p-a',title:'إدارة المشاريع والقيادة',state:'active',study:true,supervisor:null},
    {id:'p-b',title:'التدريب والقيادة',state:'active',study:true,supervisor:null}],grantStatus:'verified'}
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'},{programId:'p-b',enrollmentId:'e-b'}],admissions:[{programId:'p-a',admissionId:'a-a'},{programId:'p-b',admissionId:'a-b'}]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind?.(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
  mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async(p,scope)=>{
    reads.push('invoice:'+p);if(revokeAfterRead)user={...user,id:'another'};assert.equal(scope.actorId,'owner');assert.deepEqual(scope.admissionIds,[p==='p-a'?'a-a':'a-b'])
    return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'QA-'+p,purpose:'TUITION',paymentStatus:'PAID',proofStatus:null,amountCents:p==='p-a'?11100:22200,currency:'USD',refundStatus:null}]}
  }}))
  mock.module('@/lib/campus-admission-facts',()=>({readCampusAdmissionFacts:async(p,scope)=>{
    reads.push('admission:'+p);assert.equal(scope.actorId,'owner');assert.deepEqual(scope.admissionIds,[p==='p-a'?'a-a':'a-b'])
    return {status:'ok',scope:'program',truncated:false,applications:[{programId:p,programTitle:'QA admission '+p,status:'UNDER_REVIEW',studyMode:null,documents:{state:'NOT_APPLICABLE'}}]}
  }}))
  mock.module('@/lib/tuition-installments',()=>({getAdmissionTuitionPlan:async(id,bound)=>{
    assert.equal(id,'a-a');assert.equal(bound.scope.programId,'p-a');assert.equal(bound.email,'owner@example.test')
    return {admissionId:id,program:'QA plan',paidTuition:125,totalTuition:500,remainingTuition:375}
  }}))
  mock.module('@/lib/campus-installment-facts',()=>({readCampusInstallmentFacts:async()=>{throw Error('should not read refused')}}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    calls++;if(revokeDuringPhrasing)user={...user,id:'another'}; const payload=JSON.stringify(opts)
    for(const privateText of ['PRIVATE NAME','QA-p-a','111.00','QA admission p-b','STALE RAW','a-a','التدريب والقيادة'])assert.ok(!payload.includes(privateText),privateText)
    const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',programId:'p-a',question})}));assert.equal(response.status,200);return response.json()}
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
  const mixed=await ask('كم فاتورتي، وشو شهادتي؟')
  assert.deepEqual(mixed.parts.map(p=>p.outcome),['answer','unavailable'])
  assert.match(mixed.parts[0].answer,/111.00/)
  assert.equal(calls,3)
  revokeDuringPhrasing=true
  const duringPhrasing=await ask('كم فاتورتي، وشو صار بقبولي')
  assert.ok(duringPhrasing.parts.every(p=>p.outcome==='denied'))
  assert.doesNotMatch(duringPhrasing.answer,/111.00|QA admission/)
  assert.equal(calls,4)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
