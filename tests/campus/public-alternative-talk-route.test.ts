import {expect,test} from 'bun:test'

test('public eligibility understanding selects one closed source before any read, and conflict or negation reads nothing',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  // Clock metadata can contain the same digits as a protected fee.
  // It is not part of the prompt delivered to the model.
  Date.now=()=>1798225907913
  let compose=0,understanding=0,catalogReads=0,mode='catalog',catalogUnavailable=false,supervisorReads=0
  const context={role:'GUEST',name:null,programs:[],cards:[]}
  const binding={role:'GUEST',actorId:null,enrolled:[],admissions:[],publicProgramIds:[]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>null,getCurrentUser:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{supervisorReads++;throw Error('supervisorRecords must not run in AI mode')}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user,null);assert.equal(services.length,1)
    assert.ok(['programs.catalog','admissions.application_help'].includes(services[0]),JSON.stringify(services))
    return {context,binding,minimalBinding:true}}}))
  mock.module('@/lib/campus-catalog-facts',()=>({readCampusCatalogFacts:async options=>{
    catalogReads++;assert.equal(options.includeAdmissionRequirements,true)
    return catalogUnavailable?{status:'unavailable'}:{status:'ok',truncated:false,programs:[{title:'QA public programme',category:'DIPLOMA',publishedPriceUsd:913,publishedAdmissionRequirements:{minEducation:'BACHELOR'}}]}
  }}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   if(opts.system.includes('عقل فهم واحد')){
    understanding++
    const input=JSON.parse(opts.history[0].text),question=input.question
    assert.equal(input.askerRole,'GUEST')
    assert.doesNotMatch(JSON.stringify({system:opts.system,history:opts.history}),/STALE PRIVATE|QA public programme|\b913\b/)
    if(question!=='شو شروط التسجيل للبرامج؟'){
      const negative=question.startsWith('ما بدي')
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,
        polarity:negative?'negative':'unknown',owner:negative?'public':'unknown',
        ...(negative?{service:'programs.catalog'}:{}),confidence:0.95}]})
    }
    if(mode==='failure')throw Error('provider failure')
    if(mode==='both'||mode==='clarify')
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'unknown',owner:'unknown',confidence:0.95}]})
    return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:[{index:1,text:question,polarity:'positive',owner:'public',
      service:mode==='procedure'?'admissions.application_help':'programs.catalog',confidence:0.95}]})
   }
   compose++;const prompt=opts.history[0].text
   assert.doesNotMatch(prompt,/STALE PRIVATE|QA public programme|\b913\b/)
   assert.doesNotMatch(prompt,/مرشح اختياري/,'AI mode reads the one selected source, never candidate groups')
   const nonce=prompt.match(/\[\[C([A-Za-z0-9]+):/)[1]
   const tokens=[...prompt.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);assert.equal(tokens.length,1)
   return JSON.stringify({nonce,parts:[{index:1,text:'حسب المصدر الرسمي '+tokens[0]}]})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async(question='شو شروط التسجيل للبرامج؟')=>{const r=await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}));assert.equal(r.status,200);return r.json()}
  const catalogue=await ask();assert.equal(catalogue.source,'ai',JSON.stringify(catalogue));assert.match(catalogue.answer,/QA public programme/);assert.doesNotMatch(catalogue.answer,/اختر البرنامج لفتح طلبه هنا/);assert.deepEqual(catalogue.parts[0].actions,[])
  assert.deepEqual([understanding,catalogReads,compose,supervisorReads],[1,1,1,0])
  mode='procedure';const procedure=await ask();assert.equal(procedure.source,'ai',JSON.stringify(procedure));assert.match(procedure.answer,/اختر البرنامج لفتح طلبه هنا/);assert.doesNotMatch(procedure.answer,/QA public programme/)
  assert.deepEqual([understanding,catalogReads,compose],[2,1,2],'unchosen catalogue source is never read')
  for(const next of ['both','clarify']){
    mode=next;const response=await ask()
    assert.equal(response.outcome,'clarify',next+' '+JSON.stringify(response))
    assert.match(response.answer,/حدّد/,next+' conflict wording is a clarification')
    assert.doesNotMatch(response.answer,/QA public programme|اختر البرنامج لفتح طلبه هنا/)
    assert.deepEqual(response.actions,[])
  }
  assert.deepEqual([understanding,catalogReads,compose],[6,1,2],'each unresolved turn gets one reconsideration; no read or composition')
  mode='failure';const failed=await ask();assert.equal(failed.outcome,'unavailable');assert.match(failed.answer,/لم أقرأ أي سجل/)
  assert.deepEqual([understanding,catalogReads,compose],[7,1,2],'understanding failure reads and composes nothing')
  mode='catalog';catalogUnavailable=true;const fail=await ask();assert.equal(fail.outcome,'unavailable',JSON.stringify(fail))
  assert.deepEqual([understanding,catalogReads,compose],[8,2,2],'source outage composes nothing')
  assert.deepEqual(fail.parts[0].actions??[],[])
  catalogUnavailable=false
  for(const q of ['وين بسجل لبطولة كرة قدم؟','مسابقة الشطرنج وين بسجل؟','وين بسجل عن مسابقة؟','بدي وثائق برنامج المؤتمر','ما بدي اعرض شروط التسجيل للبرامج؟']){
    const before=[catalogReads,compose,understanding],x=await ask(q)
    assert.equal(catalogReads,before[0],q);assert.equal(compose,before[1],q);assert.equal(understanding,before[2]+(q.startsWith('ما بدي')?1:2),q)
    assert.ok(!x.parts?.flatMap(p=>p.actions||[]).length);assert.deepEqual(x.actions??[],[])
  }
  assert.equal(supervisorReads,0)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
