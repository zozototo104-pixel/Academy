import {expect,test} from 'bun:test'

test('administration dialogue preserves requested official daily vs current queues, scope and negation',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let actor={id:'qa-admin',role:'ADMIN',status:'ACTIVE',email:'qa@example.invalid'},reads=[],calls=0
  const counts={submittedApplicationsToday:7,submittedAdmissionsToday:5,submittedServicesToday:2,resubmittedDocumentsToday:3,admissionsReviewReadyAfterFeeToday:4,pendingAdmissions:19,activeSupervisors:12,openPrograms:11,documentsNeedReplacement:8,pendingRefundRequests:10,pendingUnitGradeReviews:14,pendingExtensionRequests:15,activeDirectorBookings:16}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind?.({actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]});return {context:{role:actor.role,name:'QA Admin',admin:actor.role==='ADMIN',programs:[],cards:[],staffFacts:{}},reply:{desk:q.desk,intent:'unknown',answer:'STALE ADMIN',actions:[]}}}}))
  mock.module('@/lib/campus-admin-facts',()=>({readCampusAdminFields:async(fields,scope)=>{assert.equal(actor.role,'ADMIN');assert.equal(scope.kind,'account');assert.equal(scope.actorId,actor.id);reads.push(fields);return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,counts[f]]))}},readCampusAdminFacts:async()=>{throw Error('must never read all queues for one fact')}}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   calls++;const payload=JSON.stringify(opts.history);assert.doesNotMatch(payload,/STALE ADMIN|QA Admin|qa@example.invalid|بانتظار المعالجة|سُجّل تقديمه اليوم/)
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   assert.ok(frames.length>=1)
   return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),text:'بحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')}))})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const res=await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}));assert.equal(res.status,200);return res.json()}
  for(const [question,field] of [['شو في طلبات اليوم','submittedApplicationsToday'],['شو في طلبات التحاق','pendingAdmissions'],['كم طلب وصل اليوم؟','submittedApplicationsToday'],['كم طلب التحاق انقدم اليوم؟','submittedAdmissionsToday'],['قديش طلب خدمة اليوم؟','submittedServicesToday'],['كم طلب التحاق أعاد تقديم المرفقات اليوم؟','resubmittedDocumentsToday'],['كم طلب انرفعله مرفق بديل اليوم','resubmittedDocumentsToday'],['كم طلب التحاق جاهز للمراجعة بعد سداد الرسم اليوم؟','admissionsReviewReadyAfterFeeToday'],['كم طلب خدمة وصلنا اليوم','submittedServicesToday'],['كم مشرف نشط','activeSupervisors'],['كم برنامج مفتوح','openPrograms'],['كم وثيقة تحتاج استبدال','documentsNeedReplacement'],['كم طلب استرداد معلق','pendingRefundRequests'],['كم مراجعة درجة وحدة معلقة','pendingUnitGradeReviews'],['كم طلب تمديد معلق','pendingExtensionRequests'],['كم حجز مدير نشط','activeDirectorBookings'],['شو عدد المشرفين اللي حسابهم شغال','activeSupervisors'],['كم برنامج فاتح باب التسجيل','openPrograms'],['الملفات اللي بدها تبديل كم عددها','documentsNeedReplacement'],['كم طلب استرداد لم يتم البت فيه','pendingRefundRequests'],['كم اعتراض على علامة امتحان الوحدة لسه معلق','pendingUnitGradeReviews'],['كم طلب تمديد عالق','pendingExtensionRequests'],['كم في حجز بمكتب المدير مفتوح','activeDirectorBookings']]){
   const before=reads.length,reply=await ask(question);assert.equal(reply.outcome,'answer',question+' '+JSON.stringify(reply));assert.deepEqual(reads.slice(before),[[field]],question);assert.ok(reply.answer.includes(String(counts[field])),question)
  }
  const before=reads.length
  for(const q of ['انا ما حابب اعرض عدد الطلبات اليوم','ما تعرض عدد الطلبات اليوم','لا تفتح سجل طلبات التحاق','كم طلب التحاق للماجستير اليوم؟','كم طلب التحاق رفض اليوم؟','كم طلب التحاق وصل امبارح؟','كم إجمالي طلبات الالتحاق؟','كم برنامج المؤتمر مفتوح؟','كم طلب يحتاج مرفق بديل اليوم؟','كم طلب رفع مرفق اليوم؟']){
   await ask(q);assert.equal(reads.length,before,q)
  }
  actor={...actor,role:'STUDENT'};await ask('كم طلب وصل اليوم؟');assert.equal(reads.length,before)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode!==0)console.error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
