import { expect,test } from 'bun:test'

test('bounded alternative source groups are selected once, scope-owned, never disclosed by fallback',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  // Exercise all three synthetic amount strings inside the nonce itself.
  const crypto=await import('node:crypto')
  mock.module('node:crypto',()=>({...crypto,randomUUID:()=> '99977755-5abc-4def-8abc-abcdefabcdef'}))
  let mode='one',calls=0
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   calls++
   const prompt=opts.history[0].text
   const nonce=opts.system.match(/"nonce":"([0-9a-f]{20})"/)?.[1]
   assert.match(nonce??'',/^999777555[0-9a-f]{11}$/)
   const withoutProtocolFrames=text=>text.split('\n').map(line=>{
    const frame=line.match(/^\[\[\/?C([0-9a-f]{20}):\d+\]\]$/)
    return frame&&frame[1]===nonce?line.replace(nonce,'[protocol nonce]'):line
   }).join('\n')
   const privateValues=/PRIVATE-A|PRIVATE-B|PRIVATE-M|qa-secret|999|777|555/
   assert.doesNotMatch(withoutProtocolFrames(prompt),privateValues)
   for(const value of ['999','777','555','PRIVATE-A','PRIVATE-B','PRIVATE-M','qa-secret',nonce])
    assert.match(withoutProtocolFrames(prompt+'\n'+value),privateValues)
   const tokens=[...prompt.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
   assert.equal(tokens.length,3)
   if(mode==='outage')throw Error('provider unavailable')
   if(mode==='none')return JSON.stringify({nonce,parts:[{index:1,text:'أي نوع من السجل تقصد؟'}]})
   if(mode==='both')return JSON.stringify({nonce,parts:[{index:1,text:'من سجلك '+tokens.join(' و')}]})
   if(mode==='partial')return JSON.stringify({nonce,parts:[{index:1,text:'من سجلك '+tokens[0]}]})
   if(mode==='unknown')return JSON.stringify({nonce,parts:[{index:1,text:'من سجلك {{F99}}'}]})
   return JSON.stringify({nonce,parts:[{index:1,text:'حسب السجل '+tokens[0]+' و'+tokens[1]}]})
  }}))
  const {composeCampusVerifiedClauses}=await import('./src/lib/campus-agent')
  const groupA=[{type:'admin_transactions',source:'official-admin-record',value:'PRIVATE-A 999'},
     {type:'admin_transactions',source:'official-admin-record',value:'PRIVATE-M 555'}]
  const groupB=[{type:'admin_transactions',source:'official-admin-record',value:'PRIVATE-B 777'}]
  const actionA={href:'/dashboard?tab=payments',label:'سجل أ'},actionB={href:'/apply',label:'سجل ب'}
  const clause={index:1,question:'كم طلب عندنا؟',outcome:'answer',facts:[],actions:[],identityPrograms:[],
   alternatives:[{key:'admin.transactions.submittedAdmissionsToday',facts:groupA,actions:[actionA]},{key:'admin.transactions.resubmittedDocumentsToday',facts:groupB,actions:[actionB]}]}
  const ask=()=>composeCampusVerifiedClauses({desk:'administration',question:'كم طلب عندنا؟'},[clause],
    {askerRole:'ADMIN',privateValues:['qa-secret'],deadlineMs:Date.now()+5000})
  const good=await ask();assert.equal(good.source,'ai');assert.equal(calls,1);assert.match(good.answer,/PRIVATE-A 999/);assert.match(good.answer,/PRIVATE-M 555/);assert.doesNotMatch(good.answer,/PRIVATE-B 777/);assert.deepEqual(good.parts[0].actions,[actionA])
  for(const bad of ['none','both','partial','unknown','outage']){
    mode=bad;const before=calls,result=await ask()
    assert.equal(calls,before+1,bad);assert.equal(result.outcome,'clarify',bad)
    assert.doesNotMatch(result.answer,/PRIVATE-|999|555|777/,bad);assert.deepEqual(result.parts[0].actions,[],bad)
  }
  const before=calls,invalid=await composeCampusVerifiedClauses({desk:'administration',question:'كم طلب عندنا؟'},[{...clause,alternatives:[{...clause.alternatives[0],key:'some-private-identifier'},clause.alternatives[1]]}],{askerRole:'ADMIN',privateValues:[],deadlineMs:Date.now()+5000})
  assert.equal(invalid.outcome,'clarify');assert.equal(calls,before);assert.doesNotMatch(invalid.answer,/PRIVATE-/)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})

test('mandatory official fact survives optional ambiguity and optional provider failure without widening',()=>{
 const child=Bun.spawnSync([process.execPath,'-e',String.raw`
  import assert from 'node:assert/strict'
  import {mock} from 'bun:test'
  let mode='choose',calls=0
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
   calls++;const prompt=opts.history[0].text
   assert.doesNotMatch(prompt,/MANDATORY-VALUE|OPTION-A|OPTION-B/)
   const nonce=prompt.match(/\[\[C([A-Za-z0-9]+):/)[1]
   const tokens=[...prompt.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);assert.equal(tokens.length,3)
   if(mode==='fail')throw Error('provider failed')
   const answer=mode==='choose'?'السجل '+tokens[0]+' والتفصيل '+tokens[1]:
     mode==='ask'?'السجل '+tokens[0]+'، أي حالة تقصد؟':mode==='omit'?'السجل '+tokens[0]:'السجل '+tokens[1]
   return JSON.stringify({nonce,parts:[{index:1,text:answer}]})
  }}))
  const {composeCampusVerifiedClauses}=await import('./src/lib/campus-agent')
  const fact=value=>({type:'admin_transactions',source:'official-admin-record',value})
  const m={href:'/dashboard?tab=payments',label:'السجل'},a={href:'/apply',label:'أ'},b={href:'/dashboard?tab=other',label:'ب'}
  const clause={index:1,question:'كم طلب اليوم؟',outcome:'answer',facts:[fact('MANDATORY-VALUE')],actions:[m],identityPrograms:[],
   alternatives:[{key:'admin.transactions.submittedAdmissionsToday',facts:[fact('OPTION-A')],actions:[a]},{key:'admin.transactions.resubmittedDocumentsToday',facts:[fact('OPTION-B')],actions:[b]}]}
  const ask=()=>composeCampusVerifiedClauses({desk:'administration',question:'كم طلب اليوم؟'},[clause],{askerRole:'ADMIN',privateValues:[],deadlineMs:Date.now()+5000})
  const good=await ask();assert.equal(good.source,'ai');assert.match(good.answer,/MANDATORY-VALUE/);assert.match(good.answer,/OPTION-A/);assert.doesNotMatch(good.answer,/OPTION-B/);assert.deepEqual(good.parts[0].actions,[m,a])
  mode='ask';const clarify=await ask();assert.equal(clarify.source,'ai');assert.match(clarify.answer,/MANDATORY-VALUE/);assert.doesNotMatch(clarify.answer,/OPTION-/);assert.match(clarify.answer,/أي حالة تقصد/);assert.deepEqual(clarify.parts[0].actions,[m])
  for(const next of ['omit','missingMandatory','fail']){
   mode=next;const result=await ask();assert.equal(result.source,'records',next);assert.equal(result.outcome,'unavailable');assert.match(result.answer,/MANDATORY-VALUE/);assert.doesNotMatch(result.answer,/OPTION-/);assert.deepEqual(result.parts[0].actions,[m])
  }
  assert.equal(calls,5)
 `],{cwd:process.cwd(),stderr:'pipe'})
 if(child.exitCode)throw Error(child.stderr.toString())
 expect(child.exitCode).toBe(0)
})
