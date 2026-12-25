import {expect,test} from 'bun:test'
test('bound transcript uses exact programme and enrollment, rejects replaced records and never emits an old link',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 let rows=[{id:'en-b',programId:'b'}],reads=0,wrong=false,replace=false,grade=0
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/db',()=>({db:{enrollment:{findMany:async({where})=>{
   assert.equal(where.id,undefined);assert.equal(where.userId,'owner');if(where.programId)assert.equal(where.programId,'b')
   return rows.filter(row=>!where.programId||row.programId===where.programId)
 }}}}))
 mock.module('next/server',()=>({NextRequest:class extends Request{get nextUrl(){return new URL(this.url)}},NextResponse:Response}))
 mock.module('@/lib/transcript-focused-source',()=>({readTranscriptFocusedRecord:async(user,programId,enrollmentId)=>{
   reads++;assert.equal(user.id,'owner');assert.equal(programId,'b');assert.equal(enrollmentId,'en-b')
   if(replace)rows=[{id:'new-b',programId:'b'}]
   return {status:'ok',record:{programId:'b',enrollmentId:wrong?'new-b':'en-b',title:'QA B',status:'COMPLETED',gradeStatus:'historical',finalScore:grade}}
 }}))
 const {readBoundAcademicRecord,verifyBoundAcademicRecordScope,verifyBoundAcademicRecordRead}=await import('./src/lib/campus-academic-record-reader')
 const scope={kind:'programme',actorId:'owner',role:'STUDENT',programId:'b',enrollmentIds:['en-b'],enrollmentPairs:[{enrollmentId:'en-b',programId:'b'}],admissionIds:[]}
 const read=()=>readBoundAcademicRecord(scope,'https://campus.invalid/api/campus/talk')
 let result=await read()
 assert.match(result.facts[0].value,/0٪/);assert.equal(result.actions[0].href,'/dashboard?tab=transcript&programId=b&enrollmentId=en-b')
 assert.equal(await verifyBoundAcademicRecordScope(scope),'allowed')
 const snapshot=JSON.stringify(result.facts)
 assert.equal(await verifyBoundAcademicRecordRead(scope,'https://campus.invalid/api/campus/talk',snapshot),'ok')
 grade=82
 assert.equal(await verifyBoundAcademicRecordScope(scope),'allowed')
 assert.equal(await verifyBoundAcademicRecordRead(scope,'https://campus.invalid/api/campus/talk',snapshot),'changed')
 grade=0
 const beforeGrowth=reads;rows=[{id:'en-b',programId:'b'},{id:'new-b',programId:'b'}]
 assert.equal(await verifyBoundAcademicRecordRead(scope,'https://campus.invalid/api/campus/talk',snapshot),'unavailable')
 assert.equal(reads,beforeGrowth)
 rows=[{id:'en-b',programId:'b'}]
 wrong=true;result=await read();assert.equal(result.facts[0].outcome,'unavailable');assert.deepEqual(result.actions,[])
 wrong=false;replace=true;result=await read();assert.equal(result.facts[0].outcome,'unavailable');assert.deepEqual(result.actions,[])
 assert.equal(await verifyBoundAcademicRecordScope(scope),'unavailable')
 const prior=reads;result=await read();assert.equal(result.facts[0].outcome,'unavailable');assert.equal(reads,prior)
 rows=[{id:'en-b',programId:'c'}];const full={...scope,kind:'account',programId:undefined};assert.equal(await verifyBoundAcademicRecordScope(full),'unavailable');result=await readBoundAcademicRecord(full,'https://campus.invalid');assert.equal(result.facts[0].outcome,'unavailable');assert.deepEqual(result.actions,[]);assert.equal(reads,prior)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
