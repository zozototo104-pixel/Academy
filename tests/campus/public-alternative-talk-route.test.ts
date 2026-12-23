import {expect,test} from 'bun:test'

test('public eligibility candidates read only two same-scope sources before one model call and restore chosen group',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let calls=0,catalogReads=0,mode='catalog',catalogUnavailable=false
  const context={role:'GUEST',name:null,programs:[],cards:[]}
  const binding={role:'GUEST',actorId:null,enrolled:[],admissions:[],publicProgramIds:[]}
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>null,getCurrentUser:async()=>null}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'STALE PRIVATE',actions:[]}}}}))
  mock.module('@/lib/campus-catalog-facts',()=>({readCampusCatalogFacts:async options=>{
    catalogReads++;assert.equal(options.includeAdmissionRequirements,true)
    return catalogUnavailable?{status:'unavailable'}:{status:'ok',truncated:false,programs:[{title:'QA public programme',category:'DIPLOMA',publishedPriceUsd:913,publishedAdmissionRequirements:{minEducation:'BACHELOR'}}]}
  }}))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   calls++;assert.equal(catalogReads,calls);const prompt=opts.history[0].text
   assert.doesNotMatch(prompt,/STALE PRIVATE|QA public programme|913|شو شروط التسجيل|اختر البرنامج لفتح طلبه هنا/)
   assert.match(prompt,/مرشح اختياري من المجموعة admissions.application_help/)
   assert.match(prompt,/مرشح اختياري من المجموعة programs.catalog/)
   const nonce=prompt.match(/\[\[C([A-Za-z0-9]+):/)[1]
   const tokens=[...prompt.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);assert.equal(tokens.length,2)
   if(mode==='failure')throw Error('provider failure')
   return JSON.stringify({nonce,parts:[{index:1,text:mode==='clarify'?'تقصد شروط البرنامج ولا خطوات تقديم الطلب؟':mode==='both'?'حسب السجل '+tokens.join(' و'):'حسب الدليل '+tokens[mode==='catalog'?1:0]}]})
  }}))
  const {POST}=await import('./src/app/api/campus/talk/route')
  const ask=async(question='شو شروط التسجيل للبرامج؟')=>{const r=await POST(new Request('https://qa.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question})}));assert.equal(r.status,200);return r.json()}
  const catalogue=await ask();assert.equal(catalogue.source,'ai',JSON.stringify(catalogue));assert.match(catalogue.answer,/QA public programme/);assert.doesNotMatch(catalogue.answer,/اختر البرنامج لفتح طلبه هنا/);assert.deepEqual(catalogue.parts[0].actions,[])
  mode='procedure';const procedure=await ask();assert.equal(procedure.source,'ai');assert.match(procedure.answer,/اختر البرنامج لفتح طلبه هنا/);assert.doesNotMatch(procedure.answer,/QA public programme/);assert.deepEqual(procedure.parts[0].actions,[])
  for(const next of ['both','clarify','failure']){mode=next;const response=await ask();assert.equal(response.outcome,'clarify');assert.doesNotMatch(response.answer,/QA public programme|اختر البرنامج لفتح طلبه هنا/);assert.deepEqual(response.parts[0].actions,[])}
  assert.equal(catalogReads,5);assert.equal(calls,5)
  catalogUnavailable=true;const fail=await ask();assert.equal(fail.outcome,'clarify');assert.equal(catalogReads,6);assert.equal(calls,5);assert.deepEqual(fail.parts[0].actions??[],[])
  for(const q of ['وين بسجل لبطولة كرة قدم؟','مسابقة الشطرنج وين بسجل؟','وين بسجل عن مسابقة؟','بدي وثائق برنامج المؤتمر','ما بدي اعرض شروط التسجيل للبرامج؟']){const before=catalogReads,used=calls,x=await ask(q);assert.equal(catalogReads,before,q);assert.equal(calls,used,q);assert.ok(!x.parts?.flatMap(p=>p.actions||[]).length)}
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
