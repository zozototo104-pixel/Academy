import {expect,test} from 'bun:test'
test('a staff count binds context without reading unrelated dashboard queues',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 let actor={id:'admin',name:'QA staff',role:'ADMIN',status:'ACTIVE',email:'qa@example.invalid'}
 const roster=[{userId:'student-private',programId:'p'}]
 let calls=0
 const db={program:{findMany:async args=>{calls++;return args.where.id?[{id:'p',titleAr:'برنامج القيادة'}]:[]}}}
 mock.module('@/lib/db',()=>({db}))
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
 mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>({OR:roster})}))
 const {readCampusContext}=await import('./src/lib/campus-context')
 let binding
 const ask=question=>readCampusContext(undefined,false,false,question,false,undefined,undefined,b=>{binding=b})
 let context=await ask('كم فاتورة غير مسددة؟')
 assert.equal(context.role,'ADMIN');assert.deepEqual(context.staffFacts,{});assert.equal(binding.actorId,'admin');assert.equal(calls,1)
 actor={...actor,id:'supervisor',role:'SUPERVISOR'}
 context=await ask('كم طالب حالي في برنامج القيادة؟')
 assert.equal(context.role,'SUPERVISOR');assert.deepEqual(context.staffFacts,{});assert.equal(calls,3)
 assert.deepEqual(binding.supervisorPrograms,[{id:'p',title:'برنامج القيادة'}]);assert.ok(binding.supervisorRosterDigest)
 assert.doesNotMatch(JSON.stringify(context),/student-private|supervisorRosterDigest|supervisorPrograms/)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:run.exitCode,error:run.stderr.toString()}).toEqual({exit:0,error:''})
})
