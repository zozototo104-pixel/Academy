import {expect,test} from 'bun:test'
test('account/cohort initial binding bypasses unrelated dashboard reads and preserves named programme',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import assert from 'node:assert/strict'
 import {mock} from 'bun:test'
 let actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',name:'private',emailVerifiedAt:new Date()}
 let heavy=0
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-context',()=>({readCampusContext:async()=>{heavy++;throw Error('UNRELATED_DASHBOARD_DOWN')}}))
 mock.module('@/lib/db',()=>({db:{
  enrollment:{findMany:async()=>[{id:'ea',programId:'a',status:'CERTIFIED',program:{titleAr:'إدارة المشاريع والقيادة'},studyMode:'AI_SELF_STUDY',createdAt:new Date()}]},
  admissionApplication:{findMany:async q=>q.where.learningWaitingRegistration===null?[]:[{id:'ab',programId:'b',program:'التدريب والقيادة',status:'AWAITING_TUITION',studyModeChoice:'HUMAN_LECTURER',learningWaitingRegistration:{userId:'owner',programId:'b',activatedAt:null,releasedAt:null}}]}
 }}))
 const {supervisorRecords}=await import('./src/lib/supervisor-records')
 const {planCampusOrderedRequest}=await import('./src/lib/campus-ordered-request')
 let binding
 const query={desk:'reception',question:'متى تبدأ دفعتي في برنامج التدريب والقيادة؟',programId:'a'}
 const out=await supervisorRecords(new Request('https://campus.invalid'),query,undefined,b=>binding=b)
 assert.equal(out.minimalBinding,true);assert.equal(heavy,0)
 assert.deepEqual(out.context.programs.map(p=>[p.id,p.state]),[['a','GRADUATED'],['b','waiting']])
 const plan=planCampusOrderedRequest(query,out.context,binding,Date.now()+60000)
 assert.ok(plan&&!plan.overflow)
 assert.equal([...plan.invocations.values()][0].query.programId,'b')
 for(const question of ['شو وضعي؟','شو وضعي، وكم فاتورتي؟']){
   const read=await supervisorRecords(new Request('https://campus.invalid'),{...query,question},undefined,b=>binding=b)
   assert.equal(read.minimalBinding,true);assert.equal(heavy,0)
 }
 actor={...actor,role:'VISITOR'}
 const visitor={desk:'reception',question:'مين أنا؟'}
 const v=await supervisorRecords(new Request('https://campus.invalid'),visitor,undefined,b=>binding=b)
 const vp=planCampusOrderedRequest(visitor,v.context,binding,Date.now()+60000)
 assert.equal(vp.clauses[0].operations.length,1)
 const named={desk:'reception',question:'شو وضع حسابي في البرنامج المحدد؟',programId:'a'}
 const nv=await supervisorRecords(new Request('https://campus.invalid'),named,undefined,b=>binding=b)
 const np=planCampusOrderedRequest(named,nv.context,binding,Date.now()+60000)
 assert.ok(np&&!np.overflow);assert.equal(np.clauses[0].operations.length,0);assert.equal(np.clauses[0].state,'clarify')
 assert.equal(heavy,0)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
