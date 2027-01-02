import {expect,test} from 'bun:test'
test('supervision counts use full assigned metadata, one source, fresh frozen roster, and distinguish unavailable',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'sup',role:'SUPERVISOR',status:'ACTIVE',email:'qa@example.invalid'}
 let pairs=Array.from({length:24},(_,i)=>({userId:'stu-'+i,programId:'p'}))
 let calls=0,change=false,fail=false,expected=24
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>({OR:pairs})}))
 mock.module('@/lib/db',()=>({db:{enrollment:{findMany:async(args:any)=>{
   calls++; assert.equal(args.take,undefined);assert.equal(args.select.user,undefined);assert.equal(args.where.OR.length,expected)
   if(fail)throw Error('offline')
   const rows=args.where.OR.map((p,i)=>({...p,status:i===0?'CERTIFIED':i===1?'EXPIRED':'ACTIVE',renewedUntil:i===2?new Date('2000-01-01'):null}))
   if(change)pairs=pairs.slice(1);return rows
 }},assignmentSubmission:{count:async()=>{throw Error('unrelated source')}}}}))
 const {campusSupervisorRosterDigest}=await import('./src/lib/campus-read-binding.ts')
 const {readCampusSupervisorFields}=await import('./src/lib/campus-supervisor-facts.ts')
 const bound={kind:'account',actorId:'sup',role:'SUPERVISOR',enrollmentIds:[],admissionIds:[],supervisorRosterDigest:campusSupervisorRosterDigest(pairs)}
 let got=await readCampusSupervisorFields(['currentStudents','graduatedEnrollments','expiredEnrollments'],bound)
 assert.deepEqual(got,{status:'ok',counts:{currentStudents:21,graduatedEnrollments:1,expiredEnrollments:2}})
 assert.equal(calls,1)
 pairs=[...pairs,{userId:'stu-foreign-program',programId:'q'}]
 const programme={...bound,kind:'programme',programId:'p',supervisorRosterDigest:campusSupervisorRosterDigest(pairs)}
 assert.deepEqual(await readCampusSupervisorFields(['currentStudents'],programme),{status:'ok',counts:{currentStudents:21}})
 assert.deepEqual(await readCampusSupervisorFields(['currentStudents'],{...programme,programId:'unassigned'}),{status:'not_accessible'})
 assert.deepEqual(await readCampusSupervisorFields(['pendingOfficeRequests'],programme),{status:'not_accessible'})
 pairs=pairs.slice(0,24)
 fail=true;assert.deepEqual(await readCampusSupervisorFields(['currentStudents'],bound),{status:'unavailable'});fail=false
 change=true;assert.deepEqual(await readCampusSupervisorFields(['currentStudents'],bound),{status:'unavailable'})
 change=false;const before=calls;assert.deepEqual(await readCampusSupervisorFields(['currentStudents'],bound),{status:'unavailable'});assert.equal(calls,before)
 assert.deepEqual(await readCampusSupervisorFields(['currentStudents'],{...bound,actorId:'other'}),{status:'not_accessible'})
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:run.exitCode,error:run.stderr.toString()}).toEqual({exit:0,error:''})
})
