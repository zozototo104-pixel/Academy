import {expect,test} from 'bun:test'
test('review source reads requested family and exact semester under the frozen owned enrollment, with no unrelated queries',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'stu',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 let rows=[{id:'en-b',programId:'b'}],change=false,requests=0
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/db',()=>({db:{
   enrollment:{findMany:async({where})=>{assert.deepEqual(where,{id:{in:['en-b']},userId:'stu',programId:'b'});return rows}},
   paymentProof:{findMany:async({where,select})=>{
      assert.deepEqual(where.status,{in:['REJECTED']});assert.equal(select.note,undefined)
      return [{status:'REJECTED',payment:{admission:{programId:'b'},enrollment:{programId:'b'}}},{status:'REJECTED',payment:{admission:{programId:'a'},enrollment:{programId:'b'}}}]
   }},
   programExtensionRequest:{count:async({where})=>{assert.equal(where.status,'REJECTED');assert.equal(where.semester,2);return 18},findMany:async({where,select})=>{requests++;assert.deepEqual(where,{userId:'stu',OR:[{enrollmentId:'en-b',programId:'b'}],semester:where.semester});assert.ok(where.semester===2||where.semester===null);assert.equal(select.reason,undefined);if(change)rows=[];return [{semester:where.semester,status:'APPROVED',requestedDays:7,grantedDays:0,validUntil:null}]}},
   programExamAttempt:{count:async({where})=>{assert.deepEqual(where.exam,{programId:{in:['b']},semester:3});return where.appealStatus==='PENDING'?2:1}}
 }}))
 const {campusStudentReviewTarget}=await import('./src/lib/campus-review-target')
 const {readCampusStudentReviewTarget}=await import('./src/lib/campus-review-facts')
 const scope={kind:'programme',actorId:'stu',role:'STUDENT',programId:'b',enrollmentIds:['en-b'],admissionIds:[]}
 const target=campusStudentReviewTarget('شو صار بطلب التمديد للفصل الثاني؟')
 assert.deepEqual(target,{family:'extension',semester:2})
 const first=await readCampusStudentReviewTarget(target,scope)
 assert.equal(first.status,'ok');assert.match(first.facts[0],/الممنوح 0 يوم/);assert.equal(requests,1)
 const whole=campusStudentReviewTarget('شو صار بطلب تمديد البرنامج كاملاً؟');assert.deepEqual(whole,{family:'extension',semester:null});assert.match((await readCampusStudentReviewTarget(whole,scope)).facts[0],/للبرنامج/);assert.equal(campusStudentReviewTarget('طلب تمديد الفصل الرابع'),undefined)
 const rejected=campusStudentReviewTarget('كم طلب تمديد مرفوض للفصل الثاني؟')
 assert.deepEqual(rejected,{family:'extension',semester:2,count:true,collection:true,state:'REJECTED'})
 assert.match((await readCampusStudentReviewTarget(rejected,scope)).facts[0],/18/)
 const proofs=campusStudentReviewTarget('كم إثبات دفع مرفوض؟')
 assert.deepEqual(proofs,{family:'proof',count:true,collection:true,state:'REJECTED'})
 assert.match((await readCampusStudentReviewTarget(proofs,{...scope,kind:'account',programId:undefined})).facts[0],/1 مرفوضة/)

 assert.deepEqual(campusStudentReviewTarget('وين وصل اعتراض نتيجة الامتحان الشامل؟'),{family:'final-grade',semester:3})
 assert.match((await readCampusStudentReviewTarget({family:'final-grade',semester:3,collection:true},scope)).facts[0],/2 بانتظار القرار، 1 تمت مراجعتها/)
 assert.equal(campusStudentReviewTarget('مراجعة نتيجة الوحدة الثانية'),undefined)
 assert.equal(campusStudentReviewTarget('مراجعة نتيجة الفصل الأول والثاني'),undefined)
 change=true;assert.deepEqual(await readCampusStudentReviewTarget(target,scope),{status:'unavailable'})
 assert.deepEqual(await readCampusStudentReviewTarget(target,scope),{status:'not_accessible'})
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:run.exitCode,error:run.stderr.toString()}).toEqual({exit:0,error:''})
})
