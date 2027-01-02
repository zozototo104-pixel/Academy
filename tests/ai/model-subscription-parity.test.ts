/// <reference types="bun-types" />
import { afterEach, beforeEach, expect, mock, setSystemTime, test } from 'bun:test'
import { readyFixture } from './auto-ready-fixture'
const values=new Map<string,string>()
const originalFetch=globalThis.fetch
const originalKeys=process.env.GROQ_API_KEY
mock.module('@/lib/db',()=>({db:{
  aiUsageLog:{create:async()=>({})},
  aiAutoFailoverEvent:{create:async()=>({})},
  user:{findUnique:async()=>null},
  keyRateWindow:{upsert:async()=>({}),findUnique:async()=>({count:1})},
  setting:{findMany:async()=>[],findUnique:async()=>null,upsert:async()=>({})},
}}))
mock.module('@/lib/settings',()=>({getSetting:async(k:string)=>values.get(k)||''}))
const ai=await import('../../src/lib/text-ai')
const store={
  async read(keys:string[]){return Object.fromEntries(keys.map(k=>[k,values.get(k)||'']))},
  async write(k:string,v:string){values.set(k,v)},
  async compareAndSet(k:string,old:string,v:string){if((values.get(k)||'')!==old)return false;values.set(k,v);return true},
  async delete(k:string){values.delete(k)},
  async scan(prefix:string){return Object.fromEntries([...values].filter(([k])=>k.startsWith(prefix)))},
  async increment(k:string,n:number){const v=Number(values.get(k)||0)+n;values.set(k,String(v));return v},
}
const a='llama-3.3-70b-versatile',b='openai/gpt-oss-120b'
const one='gsk-synthetic-one',two='gsk-synthetic-two',rotated='gsk-synthetic-rotated'
const request={system:'synthetic question',history:[{role:'user' as const,text:'answer'}],purpose:'CHAT' as const,maxOutputTokens:30,
  preferredModels:[{provider:'GROQ' as const,model:a}],
  restrictToModels:[{provider:'GROQ' as const,model:a},{provider:'GROQ' as const,model:b}]}
let calls:{key:string,model:string}[]=[]
let failKey=one
let status=402
let failure='model requires a subscription'
function reset(){ai.__resetTextAiStateForTests();ai.__setTextAiSettingStoreForTests(store)}
function selection(mode:'0'|'1',keys:string[]){
  process.env.GROQ_API_KEY=keys.join(',')
  values.set('AI_AUTO_MODE_ENABLED',mode)
  values.set('AI_AUTO_RANKING:CHAT',JSON.stringify([a,b].map(model=>({provider:'GROQ',model,costTier:'free',costEvidence:'zero_price',score:1}))))
  for(const model of [a,b])values.set('AI_AUTO_READINESS:GROQ:'+model,readyFixture(...keys))
  reset()
}
beforeEach(()=>{
  values.clear();calls=[];failKey=one;status=402;failure='model requires a subscription'
  values.set('AI_TEXT_PROVIDER','GROQ')
  values.set('AI_ROUTER_POLICY_SOURCE','admin')
  values.set('AI_ROUTER_POLICY','fallback_only')
  values.set('GROQ_TEXT_MODEL',a)
  values.set('AI_PROVIDER_TIERS','GROQ:FREE')
  values.set('AI_PAID_USAGE_MODE','off')
  selection('0',[one])
  globalThis.fetch=mock(async(input:string|URL|Request,init?:RequestInit)=>{
    const url=input instanceof Request?input.url:String(input)
    if(url.endsWith('/models')) return new Response(JSON.stringify({data:[a,b].map(id=>({id,context_length:131072,free:true}))}))
    if(!url.endsWith('/chat/completions'))throw Error('UNEXPECTED_TEST_TRANSPORT')
    const key=(new Headers(init?.headers).get('authorization')||'').replace(/^Bearer /,'')
    const model=JSON.parse(String(init?.body)).model
    calls.push({key,model})
    if(model===a && key===failKey)return new Response(JSON.stringify({error:{message:failure}}),{status})
    return new Response(JSON.stringify({choices:[{message:{content:'synthetic response'}}]}))
  }) as unknown as typeof fetch
})
afterEach(()=>{setSystemTime();globalThis.fetch=originalFetch;ai.__setTextAiSettingStoreForTests(null);if(originalKeys===undefined)delete process.env.GROQ_API_KEY;else process.env.GROQ_API_KEY=originalKeys})

test('manual persists single-model restriction across tasks and reset, without key freeze; TTL and key rotation respected',async()=>{
  const now=Date.now();setSystemTime(new Date(now))
  expect(await ai.textAiComplete(request)).toBe('synthetic response')
  expect(calls.map(c=>c.model)).toEqual([a,b])
  expect((await store.scan('AI_NO_BALANCE:GROQ:'))).toEqual({})
  reset()
  await ai.textAiComplete(request)
  expect(calls.map(c=>c.model)).toEqual([a,b,b])
  const cooldown=JSON.parse(values.get('AI_COOLDOWN:GROQ:1:'+a)||'{}')
  expect(cooldown.status).toBe(402);expect(Date.parse(cooldown.until)).toBeGreaterThan(now)
  expect(values.has('AI_COOLDOWN:GROQ:1')).toBe(false)
  setSystemTime(new Date(Date.parse(cooldown.until)+1000));reset()
  await ai.textAiComplete(request)
  expect(calls.map(c=>c.model)).toEqual([a,b,b,a,b])
  selection('0',[rotated])
  await ai.textAiComplete(request)
  expect(calls.at(-1)).toEqual({key:rotated,model:a})
})
test('manual tries another key for the same restricted model, then remembers only rejected key/model',async()=>{
  selection('0',[one,two]);await ai.textAiComplete(request)
  expect(calls).toEqual([{model:a,key:one},{model:a,key:two}])
  reset();await ai.textAiComplete(request)
  expect(calls).toEqual([{model:a,key:one},{model:a,key:two},{model:a,key:two}])
  expect(await store.scan('AI_NO_BALANCE:GROQ:')).toEqual({})
})
for(const [first,second] of [['0','1'],['1','0']] as const) test('scoped subscription block survives mode switch '+first+'→'+second,async()=>{
  selection(first,[one]);await ai.textAiComplete(request)
  expect(calls.map(c=>c.model)).toEqual([a,b])
  selection(second,[one]);await ai.textAiComplete(request)
  expect(calls.map(c=>c.model)).toEqual([a,b,b])
  expect(await store.scan('AI_NO_BALANCE:GROQ:')).toEqual({})
})

test('explicit account credit exhaustion keeps its existing key-wide behavior in manual mode',async()=>{
  selection('0',[one,two]);failure='No credits remaining for this account. Add credits to continue.'
  await ai.textAiComplete(request)
  expect(calls).toEqual([{model:a,key:one},{model:a,key:two}])
  expect(values.has('AI_NO_BALANCE:GROQ:1')).toBe(true)
  expect(values.has('AI_COOLDOWN:GROQ:1:'+a)).toBe(false)
})
for(const mode of ['0','1'] as const) test('model-specific subscription text wins over a generic top-up suggestion '+mode,async()=>{
  selection(mode,[one]);failure='This model requires a subscription. Insufficient credits, please top up.'
  await ai.textAiComplete(request)
  expect(calls.map(c=>c.model)).toEqual([a,b])
  expect(values.has('AI_COOLDOWN:GROQ:1:'+a)).toBe(true)
  expect(await store.scan('AI_NO_BALANCE:GROQ:')).toEqual({})
})
