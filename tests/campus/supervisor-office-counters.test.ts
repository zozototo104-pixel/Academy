import {expect,test} from 'bun:test'
test('supervisor office counters split union, requested appointments, and waiting queue',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'sup',role:'SUPERVISOR',status:'ACTIVE'}
 const pairs=[{userId:'stu-1',programId:'p'}]
 const now=Date.now(),H=3600e3
 const row=(o:any)=>({host:'sup',state:'open',booking:null,expires:new Date(now-H),appointment:null,...o})
 const rows=[
  row({state:'waiting',expires:new Date(now+H)}),
  row({state:'waiting',expires:new Date(now+H)}),
  row({booking:'requested',appointment:new Date(now+H)}),
  row({booking:'requested',appointment:new Date(now+H)}),
  row({booking:'requested',appointment:new Date(now+H)}),
  row({state:'waiting',expires:new Date(now+H),booking:'requested',appointment:new Date(now+H)}),
  row({state:'waiting',expires:new Date(now-H)}),
  row({booking:'requested',appointment:new Date(now-H)}),
  row({booking:'confirmed',appointment:new Date(now+H)}),
  row({host:'other',state:'waiting',expires:new Date(now+H),booking:'requested',appointment:new Date(now+H)}),
 ]
 let calls:any[]=[]
 const match=(r:any,w:any):boolean=>
  (w.host===undefined||r.host===w.host)&&(w.state===undefined||r.state===w.state)&&
  (w.booking===undefined||r.booking===w.booking)&&(!w.expires?.gt||r.expires>w.expires.gt)&&
  (!w.appointment?.gt||r.appointment>w.appointment.gt)&&(!w.OR||w.OR.some((x:any)=>match(r,x)))
 mock.module('@/lib/auth',()=>({getCurrentUser:async()=>actor}))
 mock.module('@/lib/supervisor-appeal-scope',()=>({supervisorAppealScope:async()=>({OR:pairs})}))
 mock.module('@/lib/db',()=>({db:{campusOfficeLine:{count:async({where}:any)=>{calls.push(where);return rows.filter(r=>match(r,where)).length}}}}))
 const {campusSupervisorRosterDigest}=await import('./src/lib/campus-read-binding.ts')
 const {readCampusSupervisorFields}=await import('./src/lib/campus-supervisor-facts.ts')
 const {campusSupervisorCountFields,campusSupervisorOfficeCounterWording,supervisorCountLabels}=await import('./src/lib/campus-supervisor-fields.ts')
 assert.equal(supervisorCountLabels.waitingOfficeRequests,'طلب منتظر في طابور المكتب')
 const {campusCounterScopeGuard,parseCampusRequestedCounterScope}=await import('./src/lib/campus-counter-scope.ts')
 const bound={kind:'account',actorId:'sup',role:'SUPERVISOR',enrollmentIds:[],admissionIds:[],supervisorRosterDigest:campusSupervisorRosterDigest(pairs)}
 // Union 6 (double row once), requested 4, waiting 3; union is not the sum.
 assert.deepEqual(await readCampusSupervisorFields(['pendingOfficeRequests','pendingAppointmentRequests','waitingOfficeRequests'],bound),
  {status:'ok',counts:{pendingOfficeRequests:6,pendingAppointmentRequests:4,waitingOfficeRequests:3}})
 assert.ok(calls.every(w=>w.host==='sup'))
 // Programme-bound denial for all three host-wide fields, zero office counts.
 for(const field of ['pendingOfficeRequests','pendingAppointmentRequests','waitingOfficeRequests']){
  calls=[]
  assert.deepEqual(await readCampusSupervisorFields([field],{...bound,kind:'programme',programId:'p'}),{status:'not_accessible'})
  assert.equal(calls.length,0)
 }
 // Lexical split; both subjects stay two fields; negation stays empty.
 assert.deepEqual(campusSupervisorCountFields('كم طلبات المكتب المعلقة عندي؟'),['pendingOfficeRequests'])
 assert.deepEqual(campusSupervisorCountFields('كم طلبات موعد بانتظار التأكيد عندي؟'),['pendingAppointmentRequests'])
 assert.deepEqual(campusSupervisorCountFields('كم منتظر في طابور المكتب عندي؟'),['waitingOfficeRequests'])
 assert.equal(campusSupervisorCountFields('كم طلبات موعد بانتظار التأكيد وكم منتظر في طابور المكتب؟').length,2)
 assert.deepEqual(campusSupervisorCountFields('كم طلبات موعد مش معلقة عندي؟'),[])
 // Wording evidence for the semantic path: exact projection or ambiguity,
 // never a guess. No office wording leaves follow-up semantics untouched.
 assert.equal(campusSupervisorOfficeCounterWording('كم طلبات المكتب المعلقة عندي؟'),'pendingOfficeRequests')
 assert.equal(campusSupervisorOfficeCounterWording('كم طلبات موعد بانتظار التأكيد عندي؟'),'pendingAppointmentRequests')
 assert.equal(campusSupervisorOfficeCounterWording('كم منتظر في طابور المكتب عندي؟'),'waitingOfficeRequests')
 assert.equal(campusSupervisorOfficeCounterWording('كم طلبات المكتب عندي؟'),'ambiguous')
 assert.equal(campusSupervisorOfficeCounterWording('كم طلبات موعد وطابور المكتب المعلقة؟'),'ambiguous')
 assert.equal(campusSupervisorOfficeCounterWording('كم طلبات موعد مؤكدة عندي؟'),'ambiguous')
 assert.equal(campusSupervisorOfficeCounterWording('كم عددها؟'),undefined)
 // Guard: requested/waiting against the union clarifies; against its own field passes;
 // unspecified state offers the three distinct projections; general pending passes.
 const req=(state:any)=>parseCampusRequestedCounterScope({topic:'office_request',state,period:'all'},'supervisor.students')
 const clarify=campusCounterScopeGuard('supervisor.students','pendingOfficeRequests',req('requested'))
 assert.equal(clarify.ok,false);assert.equal(clarify.options[0],'pendingAppointmentRequests')
 assert.equal(campusCounterScopeGuard('supervisor.students','pendingAppointmentRequests',req('requested')).ok,true)
 assert.equal(campusCounterScopeGuard('supervisor.students','waitingOfficeRequests',req('waiting')).ok,true)
 assert.equal(campusCounterScopeGuard('supervisor.students','pendingOfficeRequests',req('pending')).ok,true)
 const ambiguous=campusCounterScopeGuard('supervisor.students','pendingOfficeRequests',req(null))
 assert.equal(ambiguous.ok,false);assert.equal(new Set(ambiguous.options).size,3)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:run.exitCode,error:run.stderr.toString()}).toEqual({exit:0,error:''})
})
test('actual talk POST: wording/model contradictions clarify, matching scopes, lexical fallback, union, compound, summary',()=>{
 const run=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'sup',role:'SUPERVISOR',status:'ACTIVE',email:'qa@example.test',name:'QA Supervisor'}
 const pairs=[{userId:'stu-1',programId:'p'}]
 const now=Date.now(),H=3600e3
 const row=(o)=>({host:'sup',state:'open',booking:null,expires:new Date(now-H),appointment:null,...o})
 const rows=[
  row({state:'waiting',expires:new Date(now+H)}),row({state:'waiting',expires:new Date(now+H)}),
  row({booking:'requested',appointment:new Date(now+H)}),row({booking:'requested',appointment:new Date(now+H)}),
  row({booking:'requested',appointment:new Date(now+H)}),
  row({state:'waiting',expires:new Date(now+H),booking:'requested',appointment:new Date(now+H)}),
  row({state:'waiting',expires:new Date(now-H)}),row({booking:'requested',appointment:new Date(now-H)}),
  row({booking:'confirmed',appointment:new Date(now+H)}),
  row({host:'other',state:'waiting',expires:new Date(now+H),booking:'requested',appointment:new Date(now+H)}),
 ]
 let officeCalls=[]
 const match=(r,w)=>(w.host===undefined||r.host===w.host)&&(w.state===undefined||r.state===w.state)&&
  (w.booking===undefined||r.booking===w.booking)&&(!w.expires?.gt||r.expires>w.expires.gt)&&
  (!w.appointment?.gt||r.appointment>w.appointment.gt)&&(!w.OR||w.OR.some(x=>match(r,x)))
 const {campusSupervisorRosterDigest}=await import('./src/lib/campus-read-binding.ts')
 const binding={actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[],certificates:[],
  supervisorRosterDigest:campusSupervisorRosterDigest(pairs),supervisorPrograms:[{id:'p',title:'برنامج القيادة'}]}
 let aiOn=true,profileCalls=0
 mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
 mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
 // Lexical fallback: understanding desk off (no model field), execution desk on.
 mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:aiOn?true:profileCalls++>0,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-access',()=>({accessUser:async()=>actor,libraryAllowedForUser:async()=>true}))
 mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async()=>({
   context:{role:actor.role,name:'QA Supervisor',programs:[],cards:[],staffFacts:{},grantStatus:'verified'},binding,minimalBinding:true})}))
 mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{
   bind?.(binding)
   return {context:{role:actor.role,name:'QA Supervisor',programs:[],cards:[],staffFacts:{}},
     reply:{desk:q.desk,intent:'unknown',answer:'',actions:[]}}}}))
 const model=(name)=>({
  count:async({where})=>{if(name==='campusOfficeLine'){officeCalls.push(where);return rows.filter(r=>match(r,where)).length}return 0},
  findMany:async({where}={})=>{
   if(name==='admissionApplication'&&where?.supervisorId)return pairs
   if(name==='admissionApplication'&&where?.userId?.in)return pairs.map(p=>({...p,supervisorId:'sup'}))
   return []},
  findFirst:async()=>null,findUnique:async()=>null,aggregate:async()=>({_count:0,_sum:{}}),groupBy:async()=>[]})
 mock.module('@/lib/db',()=>({db:new Proxy({},{get:(_t,name)=>model(name)})}))
 const sup=(text,field)=>({index:1,text,polarity:'positive',owner:'self',service:'supervisor.students',...(field?{field}:{}),confidence:0.95})
 const table={
  // Contradictions: general wording narrowed by the model, and explicit
  // appointment wording widened to the union. The fixture derives
  // counterScope from the chosen field, so wording must veto both.
  'كم طلبات المكتب المعلقة عندي؟':[sup('كم طلبات المكتب المعلقة عندي؟','pendingAppointmentRequests')],
  'كم طلبات موعد بانتظار التأكيد عندي؟':[sup('كم طلبات موعد بانتظار التأكيد عندي؟','pendingOfficeRequests')],
  'كم طلبات المكتب عندي؟':[sup('كم طلبات المكتب عندي؟','waitingOfficeRequests')],
  // Matching explicit scopes.
  'كم طلب موعد بانتظار التأكيد عندي؟':[sup('كم طلب موعد بانتظار التأكيد عندي؟','pendingAppointmentRequests')],
  'كم المنتظرين في طابور المكتب عندي؟':[sup('كم المنتظرين في طابور المكتب عندي؟','waitingOfficeRequests')],
  'كم كل طلبات المكتب المعلقة عندي؟':[sup('كم كل طلبات المكتب المعلقة عندي؟','pendingOfficeRequests')],
  'الثاني':[sup('الثاني','pendingAppointmentRequests')],
  'كم طلبات موعد بانتظار التأكيد، وكم منتظر في طابور المكتب؟':[
   sup('كم طلبات موعد بانتظار التأكيد','pendingAppointmentRequests'),
   sup('كم منتظر في طابور المكتب','waitingOfficeRequests')],
 }
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
  if(opts.system.includes('عقل فهم واحد')){
   const input=JSON.parse(opts.history[0].text),q=input.question
   if(!table[q])throw Error('no understanding decision for: '+q)
   return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:table[q]})}
  const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
  return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')}}))
 const {POST}=await import('./src/app/api/campus/talk/route')
 const ask=async(question,extra={})=>{const response=await POST(new Request('http://localhost/api/campus/talk',
  {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'advisor',question,...extra})}))
  assert.equal(response.status,200);return response.json()}
 process.env.AUTH_SECRET='supervisor-office-counters-test-secret'
 const {issueCampusClarificationHint}=await import('./src/lib/campus-clarification-hint.ts')
 const conversationId='123e4567-e89b-42d3-a456-426614174000'
 const priorHint={conversationId,clarificationHint:issueCampusClarificationHint(
  {conversationId,actorId:'sup',role:'SUPERVISOR',desk:'advisor'},
  {dimension:'state',forService:'supervisor.students',
   options:['pendingOfficeRequests','pendingAppointmentRequests','waitingOfficeRequests']})}
 assert.ok(priorHint.clarificationHint)
 // Contradiction 1: general pending wording + appointments-only model
 // choice clarifies with zero office reads; it must not answer 4.
 officeCalls=[];const generalNarrowed=await ask('كم طلبات المكتب المعلقة عندي؟')
 const generalNarrowedCalls=officeCalls.length
 // Contradiction 2: explicit appointments-only wording + union model
 // choice clarifies with zero office reads; it must not answer 6.
 officeCalls=[];const explicitWidened=await ask('كم طلبات موعد بانتظار التأكيد عندي؟')
 assert.deepEqual(
  [generalNarrowed.outcome,generalNarrowedCalls,explicitWidened.outcome,officeCalls.length],
  ['clarify',0,'clarify',0],
  JSON.stringify({generalNarrowed,explicitWidened}))
 // General office wording without a queue subject cannot become queue-only.
 officeCalls=[];const generalQueue=await ask('كم طلبات المكتب عندي؟')
 assert.equal(generalQueue.outcome,'clarify',JSON.stringify(generalQueue))
 assert.equal(officeCalls.length,0)
 // A documented ordinal choice from that same prior hint still works:
 // option two is requested appointments, with requested-only reads.
 officeCalls=[];const ordinalChoice=await ask('الثاني',priorHint)
 assert.equal(ordinalChoice.outcome,'answer',JSON.stringify(ordinalChoice))
 assert.match(ordinalChoice.answer,/4 طلب موعد بانتظار التأكيد/)
 assert.ok(officeCalls.length>0&&officeCalls.every(w=>w.booking==='requested'&&!w.OR))
 // A prior hint does not let a model-derived matchingReport override
 // explicit current-clause wording in either direction, and ambiguous
 // current wording still clarifies. All three make zero office reads.
 officeCalls=[];const priorGeneral=await ask('كم طلبات المكتب المعلقة عندي؟',priorHint)
 const priorGeneralCalls=officeCalls.length
 officeCalls=[];const priorExplicit=await ask('كم طلبات موعد بانتظار التأكيد عندي؟',priorHint)
 const priorExplicitCalls=officeCalls.length
 officeCalls=[];const priorAmbiguous=await ask('كم طلبات المكتب عندي؟',priorHint)
 assert.deepEqual(
  [priorGeneral.outcome,priorGeneralCalls,priorExplicit.outcome,priorExplicitCalls,
   priorAmbiguous.outcome,officeCalls.length],
  ['clarify',0,'clarify',0,'clarify',0],
  JSON.stringify({priorGeneral,priorExplicit,priorAmbiguous}))
 // A true explicit current choice that names the offered projection
 // also still works with the prior hint present.
 officeCalls=[];const explicitChoice=await ask('كم طلب موعد بانتظار التأكيد عندي؟',priorHint)
 assert.equal(explicitChoice.outcome,'answer',JSON.stringify(explicitChoice))
 assert.match(explicitChoice.answer,/4 طلب موعد بانتظار التأكيد/)
 assert.ok(officeCalls.length>0&&officeCalls.every(w=>w.booking==='requested'&&!w.OR))
 // Matching model fields: appointments 4 / queue 3, narrow reads only.
 officeCalls=[];const directAppt=await ask('كم طلب موعد بانتظار التأكيد عندي؟')
 assert.equal(directAppt.outcome,'answer');assert.match(directAppt.answer,/4 طلب موعد بانتظار التأكيد/)
 assert.ok(officeCalls.length>0&&officeCalls.every(w=>w.booking==='requested'&&!w.OR))
 officeCalls=[];const directQueue=await ask('كم المنتظرين في طابور المكتب عندي؟')
 assert.equal(directQueue.outcome,'answer');assert.match(directQueue.answer,/3 طلب منتظر في طابور المكتب/)
 assert.ok(officeCalls.length>0&&officeCalls.every(w=>w.state==='waiting'&&!w.OR))
 // Lexical fallback without any model field: wording alone splits 4 / 3.
 aiOn=false;profileCalls=0;officeCalls=[]
 const lexAppt=await ask('كم طلبات موعد بانتظار التأكيد عندي؟')
 assert.equal(lexAppt.outcome,'answer');assert.match(lexAppt.answer,/4 طلب موعد بانتظار التأكيد/)
 profileCalls=0;officeCalls=[]
 const lexQueue=await ask('كم منتظر في طابور المكتب عندي؟')
 assert.equal(lexQueue.outcome,'answer');assert.match(lexQueue.answer,/3 طلب منتظر في طابور المكتب/)
 aiOn=true
 // Union control 6 (double row once) and compound 4 + 3.
 officeCalls=[];const union=await ask('كم كل طلبات المكتب المعلقة عندي؟')
 assert.equal(union.outcome,'answer');assert.match(union.answer,/6 طلب مكتب معلق/)
 assert.ok(officeCalls.some(w=>Array.isArray(w.OR)))
 const compound=await ask('كم طلبات موعد بانتظار التأكيد، وكم منتظر في طابور المكتب؟')
 assert.deepEqual(compound.parts.map(p=>p.outcome),['answer','answer'])
 assert.match(compound.parts[0].answer,/4 طلب موعد/);assert.match(compound.parts[1].answer,/3 طلب منتظر/)
 // Adjacent non-strict summary keeps its correct union, unchanged.
 const {readCampusSupervisorFacts}=await import('./src/lib/campus-supervisor-facts.ts')
 const {supervisorStudentsToTypedFacts}=await import('./src/lib/campus-agent.ts')
 const summary=await readCampusSupervisorFacts()
 assert.equal(summary.status,'ok');assert.equal(summary.summary.pendingOfficeRequests,6)
 assert.ok(supervisorStudentsToTypedFacts(summary,{tools:[{name:'supervisor.students'}],excluded:[]})
  .some(f=>/6 طلب مكتب/.test(f.value)))
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:run.exitCode,error:run.stderr.toString()}).toEqual({exit:0,error:''})
})
