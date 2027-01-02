import {test,expect} from 'bun:test'
test('supervisor compound counts bind the current roster and invalidate on reassignment before delivery',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
  import {mock} from 'bun:test'
  import assert from 'node:assert/strict'
  let actor={id:'sup-a',role:'SUPERVISOR',status:'ACTIVE',email:'qa@example.test'},calls=0
  let read=[],rosterValid=true,change=false,lectureCount=5,lectureChange=false
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/campus-access',()=>({accessUser:async()=>actor,libraryAllowedForUser:async()=>true}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user.id,actor.id);assert.ok(services.length>0)
    return {context:{role:actor.role,name:'QA Supervisor',programs:[],cards:[],staffFacts:{},grantStatus:'verified'},
      binding:{actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[],certificates:[],
        supervisorRosterDigest:'qa-digest',supervisorPrograms:[{id:'a',title:'برنامج الإدارة'},{id:'b',title:'برنامج القيادة'}]},
      minimalBinding:true}}}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{
    bind?.({actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[],supervisorRosterDigest:'qa-digest',supervisorPrograms:[{id:'a',title:'برنامج الإدارة'},{id:'b',title:'برنامج القيادة'}]})
    return {context:{role:actor.role,name:'QA Supervisor',programs:[],cards:[],staffFacts:{}},
      reply:{desk:q.desk,intent:'unknown',answer:'STALE SUPERVISOR CARD',actions:[]}}
  }}))
  mock.module('@/lib/campus-supervisor-facts',()=>({
    readCampusSupervisorFields:async(fields,scope)=>{
      read.push(fields);assert.equal(scope.actorId,actor.id);if(scope.kind==='programme')assert.equal(scope.programId,'b')
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,f==='unpaidInvoices'?17:f==='upcomingLectures'?lectureCount:24]))}
    },
    readCampusSupervisorFacts:async()=>{throw Error('must not read all queues')},campusSupervisorRosterMatches:async()=>rosterValid
  }))
  mock.module('@/lib/campus-support-facts',()=>({readCampusSupportFacts:async(scope)=>{
    assert.equal(scope.kind,'account')
    const zero={new:0,inProgress:0,contacted:0,closed:0,other:0,writtenReplies:0}
    return {status:'ok',facts:{requests:{...zero,new:9},complaints:zero}}
  }}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد')){
      const input=JSON.parse(opts.history[0].text),q=input.question
      const sup=(text,field)=>({index:1,text,polarity:'positive',owner:'self',service:'supervisor.students',field,confidence:0.95})
      const support=text=>({index:1,text,polarity:'positive',owner:'self',service:'support.status',qualifier:{kind:'aggregate',category:'requests'},confidence:0.95})
      const clarify=text=>({index:1,text,polarity:'unknown',owner:'unknown',confidence:0.95})
      const table={
        'كم فاتورة غير مسددة، وكم طالب حالي؟':[sup('كم فاتورة غير مسددة','unpaidInvoices'),sup('كم طالب حالي','currentStudents')],
        'كم طالب حالي في برنامج القيادة؟':[{...sup(q,'currentStudents'),scope:'programme'}],
        'كم طالب حالي في برنامجي؟':[clarify(q)],
        'كم طالب حالي، وشو حالة طلبات الدعم تبعتي؟':[sup('كم طالب حالي','currentStudents'),support('شو حالة طلبات الدعم تبعتي')],
        'كم محاضرة قادمة، وشو حالة طلبات الدعم تبعتي؟':[sup('كم محاضرة قادمة','upcomingLectures'),support('شو حالة طلبات الدعم تبعتي')],
        'كم طالب غير نشط، وكم فاتورة غير مسددة؟':[clarify('كم طالب غير نشط'),sup('كم فاتورة غير مسددة','unpaidInvoices')],
        'كم واجب غير معلق؟':[clarify(q)],
      }
      if(!table[q])throw Error('no understanding decision for: '+q)
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:table[q]})
    }
    calls++;if(change)rosterValid=false;if(lectureChange)lectureCount=3;const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {campusSupervisorCountFields}=await import('./src/lib/campus-supervisor-fields')
  assert.deepEqual(campusSupervisorCountFields('كم فاتورة مستحقة اليوم؟'),[])
  assert.deepEqual(campusSupervisorCountFields('كم طلب تمديد تم اعتماده؟'),[])
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async(question,programId)=>{const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'advisor',question,programId})}));assert.equal(response.status,200);return response.json()}
  const both=await ask('كم فاتورة غير مسددة، وكم طالب حالي؟')
  assert.deepEqual(both.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(both.parts[0].answer,/17 فاتورة غير مسددة/)
  assert.match(both.parts[1].answer,/24 طالب بتسجيل جارٍ/)
  assert.doesNotMatch(both.parts[0].answer,/طالب بتسجيل|24/)
  assert.deepEqual(read.sort(),[['currentStudents'],['unpaidInvoices']]);assert.equal(calls,1)
  const specific=await ask('كم طالب حالي في برنامج القيادة؟');assert.match(specific.answer,/24 طالب بتسجيل جارٍ/);assert.equal(calls,2)
  const prior=read.length;const ambiguous=await ask('كم طالب حالي في برنامجي؟');assert.equal(ambiguous.outcome,'clarify');assert.equal(read.length,prior);assert.equal(calls,2)
  change=true;const stale=await ask('كم فاتورة غير مسددة، وكم طالب حالي؟');assert.equal(stale.outcome,'unavailable');assert.doesNotMatch(stale.answer,/17|24/);assert.equal(calls,3)
  rosterValid=true
  const mixed=await ask('كم طالب حالي، وشو حالة طلبات الدعم تبعتي؟')
  assert.deepEqual(mixed.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(mixed.parts[0].answer,/24/)
  assert.match(mixed.parts[1].answer,/9/)
  assert.equal(calls,4)
  change=false;rosterValid=true;lectureChange=true
  const lectures=await ask('كم محاضرة قادمة، وشو حالة طلبات الدعم تبعتي؟')
  assert.deepEqual(lectures.parts.map(p=>p.outcome),['unavailable','answer'])
  assert.doesNotMatch(lectures.parts[0].answer,/5|3/)
  assert.match(lectures.parts[1].answer,/9/)
  assert.equal(calls,5)
  lectureChange=false
  const negated=await ask('كم طالب غير نشط، وكم فاتورة غير مسددة؟')
  assert.deepEqual(negated.parts.map(p=>p.outcome),['clarify','answer'])
  assert.match(negated.parts[1].answer,/17/);assert.doesNotMatch(negated.parts[0].answer,/24/)
  assert.equal(calls,6);const beforeNegated=read.length
  assert.equal((await ask('كم واجب غير معلق؟')).outcome,'clarify');assert.equal(read.length,beforeNegated)
  const accountWithSelected=await ask('كم فاتورة غير مسددة، وكم طالب حالي؟','a');assert.deepEqual(accountWithSelected.parts.map(p=>p.outcome),['answer','answer']);assert.match(accountWithSelected.answer,/17 فاتورة/);assert.equal(calls,7)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(p.exitCode)throw Error(p.stderr.toString())
 expect(p.exitCode).toBe(0)
})
