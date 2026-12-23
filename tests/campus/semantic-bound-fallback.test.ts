import {expect,test} from 'bun:test'
import {campusSemanticFallbackCandidates,chooseCampusSemanticFallback} from '../../src/lib/campus-semantic-fallback'
test('semantic fallback only offers closed service candidates and never exports raw unknown wording',async()=>{
 const requests=[{index:1,operationText:'شو وضع حساباتي الخاصة'},{index:2,operationText:'شو وضعي مع طالب آخر'},{index:3,operationText:'شو السر @example.invalid'},{index:4,operationText:'قديش رصيدي'}]
 const candidates=campusSemanticFallbackCandidates(requests,'STUDENT',['SECRET'])
 expect(candidates.map(c=>[c.index,c.allowed])).toEqual([[1,['account.context']]])
 const good=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+3000,async opts=>{
   const payload=JSON.stringify(opts)
   expect(payload).not.toContain('حساباتي')
   expect(payload).not.toContain('example.invalid')
   return '{"choices":[{"index":1,"tool":"account.context"}]}'
 })
 expect(good.selections.get(requests[0].operationText)).toBe('account.context')
 const wrong=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":"admin.transactions"}]}')
 expect(wrong.selections.size).toBe(0)
 const refuse=await chooseCampusSemanticFallback(requests,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":null}]}')
 expect(refuse.selections.size).toBe(0)
 const account=requests[0].operationText
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش فاتورتي'}],'ADMIN',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'قديش فاتورتي'}],'SUPERVISOR',[])).toEqual([])
 expect(campusSemanticFallbackCandidates([{index:1,operationText:'بدي الغي لقاءاتي'}],'STUDENT',[])).toEqual([])
 const multiple=[{index:1,operationText:account},{index:2,operationText:'وين لقاءاتي'}]
 const chosen=await chooseCampusSemanticFallback(multiple,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":"account.context"},{"index":2,"tool":"meetings.schedule"}]}')
 expect(chosen.selections.size).toBe(2)
 const repeated=[{index:1,operationText:account},{index:2,operationText:account}]
 const conflict=await chooseCampusSemanticFallback(repeated,'STUDENT',[],Date.now()+3000,async()=> '{"choices":[{"index":1,"tool":"account.context"},{"index":2,"tool":null}]}')
 expect(conflict.selections.size).toBe(0)
})
test('actual talk route uses masked semantic selection then exactly the authorized source for unfamiliar wording',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
 import {mock} from 'bun:test'
 import assert from 'node:assert/strict'
 const actor={id:'owner',role:'STUDENT',status:'ACTIVE',email:'qa@example.invalid',emailVerifiedAt:new Date()}
 const context={role:'STUDENT',name:'PRIVATE NAME',programs:[{id:'a',title:'QA A',state:'active',study:true}],cards:[]}
 const binding={actorId:'owner',role:'STUDENT',enrolled:[{programId:'a',enrollmentId:'ea'}],admissions:[],publicProgramIds:[]}
 let calls=[],reads=0,wrong=false,aiEnabled=true
 mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
 mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
 mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:aiEnabled,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
 mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_req,q,_old,bind)=>{bind(binding);return {context,reply:{desk:q.desk,intent:'unknown',answer:'',actions:[]}}}}))
 mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
 mock.module('@/lib/campus-account-status',()=>({readBoundCampusAccount:async(scope)=>{assert.equal(scope.kind,'account');assert.equal(scope.actorId,'owner');reads++;return [{type:'account_context',source:'official-account-status',value:'QA authorized status B'}]},verifyCampusAccountScope:async()=> 'allowed'}))
 mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   const raw=JSON.stringify(opts);assert.doesNotMatch(raw,/PRIVATE NAME|QA authorized status B|qa@example.invalid|حساباتي/)
   if(opts.system.includes('مخطط طلب جامعي')){calls.push('plan');return wrong?'{"choices":[{"index":1,"tool":"admin.transactions"}]}':'{"choices":[{"index":1,"tool":"account.context"}]}'}
   calls.push('compose')
   const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
   return frames.map(f=>f[1]+'\nحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
 }}))
 const {POST}=await import('./src/app/api/campus/talk/route')
 const ask=async(q)=>{const r=await POST(new Request('https://campus.invalid/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'reception',question:q})}));assert.equal(r.status,200);return r.json()}
 const answer=await ask('شو وضع حساباتي الخاصة؟')
 assert.match(answer.answer,/QA authorized status B/);assert.deepEqual(calls,['plan','compose']);assert.equal(reads,1)
 calls=[];reads=0;wrong=true
 const rejected=await ask('شو وضع حساباتي الخاصة؟')
 assert.equal(rejected.outcome,'clarify');assert.deepEqual(calls,['plan']);assert.equal(reads,0);assert.doesNotMatch(rejected.answer,/QA authorized/)
 calls=[];reads=0;wrong=false;aiEnabled=false
 const disabled=await ask('شو وضع حساباتي الخاصة؟')
 assert.notEqual(disabled.outcome,'answer');assert.deepEqual(calls,[]);assert.equal(reads,0)
 `],{cwd:process.cwd(),stderr:'pipe'})
 expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
