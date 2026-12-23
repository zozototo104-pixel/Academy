import {expect,test} from 'bun:test'
test('training uses the actual hall plan and the exact registration, never a replacement or another programme',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import assert from 'node:assert/strict'
 import {mock} from 'bun:test'
 let actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 let reads=0,current='eb',status='ACTIVE',drift=false,multiple=false
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/db',()=>({db:{enrollment:{findMany:async q=>{
   assert.deepEqual(q.where,{userId:'owner',programId:'b'})
   const row={id:current,programId:'b',status,program:{category:'DIPLOMA'},createdAt:new Date()}
   return multiple?[row,{...row,id:'eb2'}]:[row]
 }}}}))
 mock.module('@/lib/campus-context',()=>({readCampusContext:async(p,exams,assignments,q,plan,_today,_exam,bind)=>{
   reads++;assert.equal(p,'b');assert.equal(exams,true);assert.equal(assignments,true);assert.equal(plan,true)
   bind({actorId:'owner',role:'STUDENT',enrolled:[{enrollmentId:current,programId:'b'}],admissions:[],publicProgramIds:[]})
   if(drift)current='new'
   return {role:'STUDENT',programs:[{id:'a',title:'A',state:'active',study:true},{id:'b',title:'B',state:'active',study:true}],cards:[
     {programId:'a',label:'واجبات البرنامج',detail:'NOT A',href:'/dashboard/program/a?section=assignments'},
     {programId:'b',label:'واجبات البرنامج',detail:'B TASK',href:'/dashboard/program/b?section=assignments'},
     {programId:'b',label:'تقدّمي في الوحدات',detail:'B progress',reading:[{title:'B unit',href:'/unit/qa'}],href:'/dashboard/program/b?section=units'},
     {programId:'b',label:'امتحانات البرنامج',title:'B exam',detail:'Available',href:'/dashboard/program/b?section=exams'},
   ]}
 }}))
 const {readCampusStudyPlanResult}=await import('./src/lib/campus-study-plan')
 const scope={kind:'programme',actorId:'owner',role:'STUDENT',programId:'b',enrollmentPairs:[{enrollmentId:'eb',programId:'b'}],enrollmentIds:['eb'],admissionIds:[]}
 let read=await readCampusStudyPlanResult('b',scope)
 assert.equal(read.status,'ok');assert.match(JSON.stringify(read.plan),/B TASK/);assert.doesNotMatch(JSON.stringify(read),/NOT A/)
 status='EXPIRED';reads=0;assert.equal((await readCampusStudyPlanResult('b',scope)).status,'empty');assert.equal(reads,0);status='ACTIVE'
 multiple=true;assert.equal((await readCampusStudyPlanResult('b',{...scope,enrollmentIds:['eb','eb2'],enrollmentPairs:[...scope.enrollmentPairs,{enrollmentId:'eb2',programId:'b'}]})).status,'clarify');multiple=false
 assert.equal((await readCampusStudyPlanResult('a',scope)).status,'denied')
 drift=true;assert.equal((await readCampusStudyPlanResult('b',scope)).status,'unavailable');drift=false;current='eb'
 actor={...actor,id:'other'};reads=0;assert.equal((await readCampusStudyPlanResult('b',scope)).status,'denied');assert.equal(reads,0)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
