import {expect,test} from 'bun:test'
test('bound exam order follows the displayed list, never current order or a replacement enrollment',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 let enrollment='eb',refs=new Map(),version=0,changeDuring=false,failList=false,reads=[],understanding=0,supervisorReads=0
 const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 const context={role:'STUDENT',name:'PRIVATE',programs:[{id:'a',title:'إدارة المشاريع',state:'active',study:true},{id:'b',title:'التدريب والقيادة',state:'active',study:true}],cards:[]}
 mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
 mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
 mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
 mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{supervisorReads++;throw Error('supervisorRecords must not run in AI mode')}}))
 mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
   assert.equal(user.id,'owner');assert.ok(services.length>0)
   return {context,binding:{actorId:'owner',role:'STUDENT',enrolled:[{programId:'a',enrollmentId:'ea'},{programId:'b',enrollmentId:enrollment}],admissions:[],publicProgramIds:[]},minimalBinding:true}}}))
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor,getVerifiedStudentCampusSession:async()=>({actorId:'owner',sessionId:'session-test'})}))
 const make=(id,title,remaining)=>({examId:id,unitId:id,programId:'b',kind:'UNIT',semester:1,title,attempts:{remaining,maximum:5,completed:5-remaining},status:'AVAILABLE',gradeReviewPending:false})
 mock.module('@/lib/campus-context',()=>({readCampusExamFacts:async(p,scope)=>{
   assert.equal(p,'b');assert.deepEqual(scope.enrollmentIds,[enrollment]);reads.push('exams:'+p)
   return {status:'ok',facts:[make('private-e1','QA امتحان واحد',1+version),make('private-e2','QA امتحان اثنين',3)]}
 }}))
 mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async(p,scope)=>{
   assert.equal(p,'a');assert.deepEqual(scope.enrollmentIds,['ea']);reads.push('invoice:a')
   return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'QA a',purpose:'TUITION',paymentStatus:'PAID',proofStatus:null,amountCents:11100,currency:'USD',refundStatus:null}]}
 }}))
 mock.module('@/lib/campus-exam-reference-store',()=>({
   storeCampusExamReference:async(_db,snapshot)=>{const handle='test-handle-'+(refs.size+1);refs.set(handle,snapshot);return handle},
   loadCampusExamReference:async(_db,scope,handle)=>{const s=refs.get(handle);return s&&s.scope.conversationId===scope.conversationId?s:null}
 }))
 mock.module('@/lib/db',()=>({db:{}}))
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
     understanding++
     const input=JSON.parse(opts.history[0].text),q=input.question
     assert.equal(input.askerRole,'STUDENT')
     assert.doesNotMatch(JSON.stringify(opts),/private-e1|private-e2|QA امتحان واحد|QA امتحان اثنين|111\.00|qa@example\.invalid/)
     const d=(text,service)=>({index:1,text,polarity:'positive',owner:'self',service,confidence:0.95,...(service==='exams.attempts'&&text.includes('الأول والثاني')?{ordinals:[1,2]}:service==='exams.attempts'&&text.includes('الثاني')?{ordinal:2}:service==='exams.attempts'&&text.includes('الأول')?{ordinal:1}:{})})
     const exams='شو امتحاناتي في برنامج التدريب والقيادة',invoice='كم فاتورتي في برنامج إدارة المشاريع؟'
     const decisions=q===exams+'، و'+invoice?[d(exams,'exams.list'),d(invoice,'finance.invoices')]
       :q.includes('فاتورتي')?[d(q,'finance.invoices')]
        :[d(q,q.includes('محاولة')?'exams.attempts':'exams.list')]
     return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions})
   }
   if(changeDuring)version++
   assert.doesNotMatch(JSON.stringify(opts),/private-e1|private-e2|QA امتحان واحد|QA امتحان اثنين|111.00/)
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   return frames.map(f=>f[1]+'\n'+(failList&&f[4].includes('exam')?'رد غير صالح 999 ':'حسب السجل ')+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).reverse().join(' و')+'\n'+f[5]).join('\n')
 }}))
 const {POST}=await import('./src/app/api/campus/talk/route')
 const ask=async(question,examReference)=>{const r=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'exams-appeals',programId:'a',conversationId:'chat',question,examReference})}));assert.equal(r.status,200);return r.json()}
 const list=await ask('شو امتحاناتي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع؟')
 assert.deepEqual(list.parts.map(p=>p.outcome),['answer','answer'])
 assert.match(list.parts[0].answer,/QA امتحان اثنين.*QA امتحان واحد/);assert.match(list.parts[1].answer,/111.00/)
 assert.ok(list.examReference);assert.deepEqual(refs.get(list.examReference).references.map(x=>x.key),['private-e2','private-e1'])
 assert.notEqual(refs.get(list.examReference).scope.conversationId,'chat')
 assert.equal(list.displayedExamRefsByClause,undefined)
 const ordinal=await ask('كم محاولة بقيت للامتحان الثاني في برنامج التدريب والقيادة؟',list.examReference)
 assert.match(ordinal.answer,/QA امتحان واحد.*المتبقي 1/);assert.doesNotMatch(ordinal.answer,/QA امتحان اثنين/)
 assert.equal(ordinal.examReference,undefined)
 const both=await ask('كم محاولة بقيت للامتحان الأول والثاني في برنامج التدريب والقيادة؟',list.examReference)
 assert.match(both.answer,/QA امتحان واحد/);assert.match(both.answer,/QA امتحان اثنين/)
 assert.equal(both.examReference,undefined)
 failList=true
 const fallbackMixed=await ask('شو امتحاناتي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع؟',list.examReference)
 assert.deepEqual(fallbackMixed.parts.map(p=>p.outcome),['unavailable','answer'])
 assert.match(fallbackMixed.parts[0].answer,/QA امتحان واحد[\s\S]*QA امتحان اثنين/)
 assert.equal(fallbackMixed.examReference,null)
 assert.equal(fallbackMixed.examReferenceReset,true)
 const fallbackOnly=await ask('شو امتحاناتي في برنامج التدريب والقيادة؟',list.examReference)
 assert.equal(fallbackOnly.source,'records')
 assert.equal(fallbackOnly.examReference,null)
 assert.equal(fallbackOnly.examReferenceReset,true)
 failList=false
 enrollment='eb-new'
 const replaced=await ask('كم محاولة بقيت للامتحان الثاني في برنامج التدريب والقيادة؟',list.examReference)
 assert.equal(replaced.outcome,'clarify');assert.doesNotMatch(replaced.answer,/QA امتحان واحد|QA امتحان اثنين/)
 changeDuring=true
 const drift=await ask('شو امتحاناتي في برنامج التدريب والقيادة، وكم فاتورتي في برنامج إدارة المشاريع؟')
 assert.deepEqual(drift.parts.map(p=>p.outcome),['unavailable','answer']);assert.doesNotMatch(drift.parts[0].answer,/QA امتحان/);assert.match(drift.parts[1].answer,/111.00/)
 assert.deepEqual(drift.parts[0].actions,[]);assert.equal(drift.examReference,undefined);assert.equal(supervisorReads,0);assert.equal(understanding,7)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(run.exitCode)throw Error(run.stderr.toString())
 expect(run.stderr.toString().match(/phrasing_failed/g)).toHaveLength(2)
 expect(run.stderr.toString()).not.toContain('private-e')
 expect(run.exitCode).toBe(0)
})
