import {test,expect} from 'bun:test'
test('admin counts select the requested official fields and never imply another lifecycle state',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
  import {mock} from 'bun:test'
  import assert from 'node:assert/strict'
  let actor={id:'admin-a',role:'ADMIN',status:'ACTIVE',email:'qa@example.test'},calls=0
  let read=[]
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{
    bind?.({actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]})
    return {context:{role:actor.role,name:'QA Admin',admin:true,programs:[],cards:[],staffFacts:{}},
      reply:{desk:q.desk,intent:'unknown',answer:'STALE ADMIN CARD',actions:[]}}
  }}))
  mock.module('@/lib/campus-admin-facts',()=>({
    readCampusAdminFields:async(fields,scope)=>{
      read.push(fields);assert.equal(scope.kind,'account');assert.equal(scope.actorId,actor.id)
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,f==='unpaidInvoices'?17:24]))}
    },
    readCampusAdminFacts:async()=>{throw Error('must not read all queues')}
  }))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    calls++;const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {campusAdminCountFields}=await import('./src/lib/campus-admin-fields')
  assert.deepEqual(campusAdminCountFields('كم فاتورة مستحقة اليوم؟'),[])
  assert.deepEqual(campusAdminCountFields('كم طلب تمديد تم اعتماده؟'),[])
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'administration',question})}));assert.equal(response.status,200);return response.json()}
  const both=await ask('كم فاتورة غير مسددة، وكم طالب نشط؟')
  assert.deepEqual(both.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(both.parts[0].answer,/17 فاتورة غير مسددة/)
  assert.match(both.parts[1].answer,/24 طالب نشط/)
  assert.doesNotMatch(both.parts[0].answer,/طالب نشط|24/)
  assert.deepEqual(read.sort(),[['activeStudents'],['unpaidInvoices']]);assert.equal(calls,1)
  const before=read.length;const unknown=await ask('كم فاتورة مستحقة اليوم؟');assert.equal(unknown.outcome,'clarify');assert.equal(read.length,before);assert.equal(calls,1)
  const overview=await ask('ملخص عام عن المنصة');assert.equal(overview.outcome,'clarify');assert.equal(read.length,before);assert.equal(calls,1)
  const negative=await ask('كم طالب غير نشط، وكم فاتورة غير مسددة؟')
  assert.deepEqual(negative.parts.map(p=>p.outcome),['clarify','answer'])
  assert.match(negative.parts[1].answer,/17/);assert.doesNotMatch(negative.parts[0].answer,/24/)
  assert.deepEqual(read.at(-1),['unpaidInvoices']);assert.equal(calls,2)
  const countBefore=read.length;assert.equal((await ask('كم طلب تمديد غير معلق؟')).outcome,'clarify');assert.equal(read.length,countBefore)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(p.exitCode)throw Error(p.stderr.toString())
 expect(p.exitCode).toBe(0)
})
