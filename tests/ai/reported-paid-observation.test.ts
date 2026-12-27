/// <reference types="bun-types" />
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createHash } from 'node:crypto'

const values = new Map<string,string>()
const originalFetch = globalThis.fetch
const originalEnv = process.env.OPENROUTER_API_KEYS
const originalKey = process.env.OPENROUTER_API_KEY
const db:any={aiUsageLog:{create:async()=>({})},user:{findUnique:async()=>null},keyRateWindow:{upsert:async()=>({}),findUnique:async()=>({count:1})},setting:{findMany:async()=>[],findUnique:async()=>null,upsert:async()=>({})}}
mock.module('@/lib/db',()=>({db}))
mock.module('@/lib/settings',()=>({getSetting:async(key:string)=>values.get(key)||''}))
const textAi = await import('../../src/lib/text-ai')
const store={read:async(keys:string[])=>Object.fromEntries(keys.map(k=>[k,values.get(k)||''])),write:async(k:string,v:string)=>{values.set(k,v)},delete:async(k:string)=>{values.delete(k)},scan:async(prefix:string)=>Object.fromEntries([...values].filter(([k])=>k.startsWith(prefix))),increment:async(k:string,n:number)=>{const next=Number(values.get(k)||0)+n;values.set(k,String(next));return next}}
const provider='OPENROUTER', base='https://openrouter.ai/api/v1', first='fixture/charged:free', second='fixture/sibling:free', keyA='synthetic-openrouter-account-a', keyB='synthetic-openrouter-account-b'
const evidenceKey=(key:string,model:string)=>'AI_REPORTED_PAID:'+createHash('sha256').update(JSON.stringify([provider,base,key,model])).digest('hex')
const candidate=(model:string)=>({provider,model,costTier:'free',costEvidence:'zero_price'})
const request={system:'fixture',history:[{role:'user' as const,text:'synthetic'}],maxOutputTokens:64,purpose:'CHAT' as const,taskLevel:'GENERAL' as const,deadlineMs:0}
const call=()=>textAi.textAiCompleteJson({...request,deadlineMs:Date.now()+5000})
const response=(content:string,usage?:unknown)=>Response.json({choices:[{message:{content}}],...(usage===undefined?{}:{usage})})
const entries=()=>[...values].filter(([k])=>k.startsWith('AI_REPORTED_PAID:'))
const configure=(models=[first,second])=>{values.set('AI_AUTO_MODE_ENABLED','1');values.set('AI_PAID_USAGE_MODE','off');values.set('OPENROUTER_BASE_URL',base);values.set('AI_AUTO_RANKING:CHAT',JSON.stringify(models.map(candidate)));process.env.OPENROUTER_API_KEYS=keyA}
const adapter=(impl:(model:string,key:string)=>Response)=>{const calls:{model:string,key:string}[]=[];globalThis.fetch=mock(async(url:string|URL|Request,init?:RequestInit)=>{const path=String(url);if(path.endsWith('/models'))return Response.json({data:[]});if(path.endsWith('/chat/completions')){const model=JSON.parse(String(init?.body)).model; const key=new Headers(init?.headers).get('authorization')||'';calls.push({model,key});return impl(model,key)}throw Error(`unexpected mock fetch ${path}`)}) as any;return calls}

beforeEach(()=>{values.clear();delete process.env.OPENROUTER_API_KEY;delete process.env.OPENROUTER_API_KEYS;textAi.__resetTextAiStateForTests();textAi.__setTextAiSettingStoreForTests(store);configure()})
afterEach(()=>{globalThis.fetch=originalFetch;textAi.__setTextAiSettingStoreForTests(null)})
afterAll(()=>{if(originalEnv===undefined)delete process.env.OPENROUTER_API_KEYS;else process.env.OPENROUTER_API_KEYS=originalEnv;if(originalKey===undefined)delete process.env.OPENROUTER_API_KEY;else process.env.OPENROUTER_API_KEY=originalKey})

describe('OpenRouter reported positive charge',()=>{
 test('successful response is returned, charged route is then paid on cold worker and never dispatched while paid OFF',async()=>{
   const calls=adapter(model=>response('{"ok":true}',model===first?{cost:0.002}:{}))
   expect(JSON.parse(await call())).toEqual({ok:true})
   expect(calls.map(x=>x.model)).toEqual([first])
   expect(entries()).toHaveLength(1)
   expect(JSON.parse(values.get(evidenceKey(keyA,first))!)).toMatchObject({source:'openrouter_usage_cost',costCredits:0.002})
   textAi.__resetTextAiStateForTests()
   const policy=await textAi.textAiAutoMonitoringPolicy([candidate(first),candidate(second)] as any)
   expect(policy.inspect(candidate(first) as any,'CHAT').costTier).toBe('paid')
   expect(policy.inspect(candidate(second) as any,'CHAT').costTier).toBe('free')
   expect(JSON.parse(await call())).toEqual({ok:true})
   expect(calls.map(x=>x.model)).toEqual([first,second])
   expect([...values.keys()].some(x=>x.startsWith('AI_PAID_SPEND:'))).toBe(false)
 })
 test('charge is recorded before output validation and no duplicate JSON repair goes to billed key',async()=>{
   const calls=adapter(model=>model===first?response('invalid output',{cost:0.001}):response('{"ok":true}'))
   expect(JSON.parse(await call())).toEqual({ok:true})
   expect(calls.map(x=>x.model)).toEqual([first,second])
   expect(JSON.parse(values.get(evidenceKey(keyA,first))!).costCredits).toBe(0.001)
 })
 test('charge on one key does not classify a sibling key as paid; rotation starts with its own evidence',async()=>{
   const calls=adapter((model,key)=>response('{"ok":true}',key===`Bearer ${keyA}`&&model===first?{cost:0.001}:{cost:0}))
   await call()
   process.env.OPENROUTER_API_KEYS=`${keyA},${keyB}`
   await call()
   expect(calls).toEqual([{model:first,key:`Bearer ${keyA}`},{model:first,key:`Bearer ${keyB}`}])
   expect(entries()).toHaveLength(1)
   process.env.OPENROUTER_API_KEYS=keyB
   textAi.__resetTextAiStateForTests()
   const p=await textAi.textAiAutoMonitoringPolicy([candidate(first)] as any)
   expect(p.inspect(candidate(first) as any,'CHAT').costTier).toBe('free')
 })
 test('zero/missing/negative/string cost never manufactures evidence, and a reconfigured endpoint is not trusted',async()=>{
   configure([first])
   const reports=[{cost:0},undefined,{cost:-2},{cost:'0.02'}]
   const calls=adapter(()=>response('{"ok":true}',reports.shift()))
   for(let i=0;i<4;i++) await call()
   expect(calls).toHaveLength(4)
   expect(entries()).toHaveLength(0)
   values.set('OPENROUTER_BASE_URL','https://fixture.invalid/api/v1')
   adapter(()=>response('{"ok":true}',{cost:1}))
   await call()
   expect(entries()).toHaveLength(0)
 })
 test('a later authorized paid call uses the existing reservation, and zero does not downgrade observed paid',async()=>{
   configure([first])
   const calls=adapter(()=>response('{"ok":true}',{cost:calls.length===1?0.005:0}))
   await call()
   const record=values.get(evidenceKey(keyA,first))
   values.set('AI_PAID_USAGE_MODE','last_resort')
   values.set('AI_PAID_DAILY_LIMIT_USD','10')
   values.set('AI_PAID_MONTHLY_LIMIT_USD','10')
   await call()
   expect(calls).toHaveLength(2)
   expect(values.get(evidenceKey(keyA,first))).toBe(record)
   const paidSpend=[...values].filter(([k])=>k.startsWith('AI_PAID_SPEND:')).map(([,v])=>Number(v))
   expect(paidSpend).toHaveLength(2)
   expect(paidSpend[0]).toBe(paidSpend[1])
   expect(paidSpend[0]).toBeGreaterThan(0)
   const p=await textAi.textAiAutoMonitoringPolicy([candidate(first)] as any)
   expect(p.inspect(candidate(first) as any,'CHAT').costTier).toBe('paid')
 })
 test('positive cost on empty output is recorded even when no valid response reaches the caller',async()=>{
   configure([first])
   const calls=adapter(()=>response('',{cost:0.003}))
   await expect(call()).rejects.toThrow()
   expect(calls).toHaveLength(1)
   expect(JSON.parse(values.get(evidenceKey(keyA,first))!).costCredits).toBe(0.003)
 })
})

test('a cold worker cannot replay a known charged route while its paid registry is unreadable', async()=>{
 configure([first]); const calls=adapter(()=>response('{"ok":true}',{cost:0.002}))
 await call(); expect(calls).toHaveLength(1)
 expect(entries()).toHaveLength(1)
 textAi.__resetTextAiStateForTests()
 textAi.__setTextAiSettingStoreForTests({...store,read:async keys=>{
   if(keys.some(k=>k.startsWith('AI_REPORTED_PAID:')))throw new Error('synthetic paid registry unavailable')
   return store.read(keys)
 }})
 await expect(call()).rejects.toThrow()
 expect(calls).toHaveLength(1)
 expect(entries()).toHaveLength(1)
})
