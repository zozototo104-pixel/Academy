import {expect,test} from 'bun:test'

// شاهد مركّب عبر POST الحقيقي: قراران بنفس index (كما يطلب العقد للنموذج)
// أحدهما سليم والآخر بمفتاح خارج العقد. الصحيح يُقرأ ويُجاب، والمعطوب استيضاح
// بصفر قراءة/فعل. وضوابط: نفس النص، تداخل النصوص، والمعطوب وحده.
test('a compound POST keeps the clean part and never reads for the malformed part',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  const user={id:'owner',role:'STUDENT',status:'ACTIVE',email:'owner@example.test',emailVerifiedAt:new Date()}
  globalThis.fetch=async()=>{throw Error('unexpected network')}
  const context={name:'PRIVATE NAME',role:'STUDENT',cards:[],programs:[
    {id:'p-a',title:'إدارة المشاريع والقيادة',state:'active',study:true,supervisor:null}],grantStatus:'verified'}
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'}],admissions:[],certificates:[]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind?.(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE RAW',actions:[]}}}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(session,services)=>{assert.ok(session?.id);assert.ok(services.length>0);return {context,binding,minimalBinding:true}}}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}))
  mock.module('@/lib/campus-access',()=>({accessUser:async()=>user,libraryAllowedForUser:async()=>true}))
  const reads=[]
  mock.module('@/lib/campus-assignment-facts',()=>({
    readCampusAssignmentFacts:async(p,scope)=>{
      assert.equal(p,'p-a'); assert.deepEqual(scope.enrollmentIds,['e-a'])
      reads.push('assignments.list')
      return {status:'ok',assignments:[{title:'تطبيق تجريبي',programTitle:'إدارة المشاريع والقيادة',semester:1,submissionStatus:'SUBMITTED'}],truncated:false}
    },verifyCampusAssignmentFacts:async()=> 'ok',
  }))
  mock.module('@/lib/campus-lecture-facts',()=>({
    readCampusLectureFacts:async(p,scope)=>{
      reads.push('lectures.schedule')
      return {status:'ok',sessions:[{title:'جلسة تجريبية',programTitle:'إدارة المشاريع والقيادة',lecturerName:'محاضر',startsAt:'2030-02-01T12:00:00Z',endsAt:'2030-02-01T13:00:00Z',status:'SCHEDULED'}],truncated:false}
    },verifyCampusLectureFacts:async()=> 'ok',
  }))
  let decisions=[]
  let injectAt=-1
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد')){
      const raw=(await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({selectedProgrammePresent:true,decisions})
      if(injectAt<0) return raw
      const parsed=JSON.parse(raw)
      parsed.decisions[injectAt]={...parsed.decisions[injectAt],student:'S-1'}
      return JSON.stringify(parsed)
    }
    const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async question=>{
    reads.length=0
    const r=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({desk:'reception',programId:'p-a',question})}))
    return {status:r.status,body:await r.json(),reads:reads.slice()}
  }
  const q='كم واجب عليّ؟ شو موعد محاضرتي؟'
  const clean={index:1,text:'كم واجب عليّ',service:'assignments.list',owner:'self',polarity:'positive',confidence:0.98}
  const malformed={index:1,text:'شو موعد محاضرتي',service:'lectures.schedule',owner:'self',polarity:'positive',confidence:0.98}
  const failures=[]

  // ١) الصحيح أولًا ثم المعطوب: قراءة واحدة للواجبات، وصفر للمحاضرات
  decisions=[clean,malformed]; injectAt=1
  let out=await ask(q)
  try{
    assert.equal(out.status,200)
    assert.deepEqual(out.reads,['assignments.list'])
    const parts=out.body.parts||[]
    assert.equal(parts.length,2)
    assert.equal(parts[0].outcome,'answer')
    assert.ok(String(parts[0].answer).includes('تطبيق تجريبي'))
    assert.equal(parts[1].outcome,'clarify')
  }catch(e){failures.push(['clean-first',e.message,out])}

  // ٢) عكس الترتيب: نفس التوقعات
  decisions=[malformed,clean]; injectAt=0
  out=await ask(q)
  try{
    assert.equal(out.status,200)
    assert.deepEqual(out.reads,['assignments.list'])
    const parts=out.body.parts||[]
    assert.equal(parts.length,2)
    // الأجزاء تُعرض بموضعها في السؤال لا بترتيب إصدار النموذج
    assert.equal(parts[0].outcome,'answer')
    assert.ok(String(parts[0].answer).includes('تطبيق تجريبي'))
    assert.equal(parts[1].outcome,'clarify')
  }catch(e){failures.push(['malformed-first',e.message,out])}

  // ٣) ضابط: القراران نظيفان ⇒ قراءتان
  decisions=[clean,malformed]; injectAt=-1
  out=await ask(q)
  try{
    assert.equal(out.status,200)
    assert.deepEqual(out.reads.slice().sort(),['assignments.list','lectures.schedule'])
  }catch(e){failures.push(['both-clean',e.message,out])}

  // ٤) ضابط: نفس نص البند السليم ⇒ رفض كلي وصفر قراءة
  decisions=[clean,{...malformed,text:'كم واجب عليّ'}]; injectAt=1
  out=await ask(q)
  try{
    assert.deepEqual(out.reads,[])
    assert.equal(out.body.reason,'understanding_invalid')
  }catch(e){failures.push(['same-text',e.message,out])}

  // ٥) ضابط: المعطوب وحده ⇒ صفر قراءة
  decisions=[malformed]; injectAt=0
  out=await ask(q)
  try{
    assert.deepEqual(out.reads,[])
    assert.equal(out.body.reason,'understanding_invalid')
  }catch(e){failures.push(['only-malformed',e.message,out])}

  assert.deepEqual(failures,[],JSON.stringify(failures))
 `],{stdout:'pipe',stderr:'pipe'})
 expect(child.exitCode,child.stderr.toString()).toBe(0)
})
