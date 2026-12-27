/// <reference types="bun-types" />
import { afterEach, expect, mock, setSystemTime, test } from 'bun:test'
const originalFetch = globalThis.fetch
const values = new Map<string, string>()
mock.module('@/lib/db', () => ({ db: {} }))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => values.get(key) || '' }))
const router = await import('../../src/lib/text-ai')
const store = {
  async read(keys: string[]) { return Object.fromEntries(keys.map(key => [key, values.get(key) || ''])) },
  async write(key: string, value: string) { values.set(key,value) },
  async compareAndSet(key: string, old: string, value: string) {
    if ((values.get(key) || '') !== old) return false
    values.set(key,value); return true
  },
}
afterEach(() => {
  setSystemTime()
  globalThis.fetch = originalFetch
  router.__resetTextAiStateForTests()
  router.__setTextAiSettingStoreForTests(null)
  values.clear()
})

const rows = (...ids: string[]) => JSON.stringify({ data: ids.map(id => ({ id, free: true })) })
const cases: [string,number,string][] = [
  ['bad-json',200,'{"data":'], ['wrong-envelope',200,'{"unexpected":[]}'],
  ['no-valid-rows',200,'{"data":[{},{"id":"bad id"}]}'], ['mixed-invalid',200,'{"data":[{"id":"new-chat","free":true},{}]}'],
  ['error-envelope',200,'{"error":"unavailable","data":[]}'], ['http-failure',503,'{"data":[]}'],
  ['bad-json-201',201,'garbled']
]
for (const provider of ['OPENROUTER','TOGETHER','DEEPINFRA']) {
  for (const [label,status,payload] of cases) test(provider+' '+label+' preserves prior execution and inventory',async()=>{
    const key = provider+'_API_KEYS', before = process.env[key]
    process.env[key]='synthetic-fixture-key'
    let responseBody=rows('stable-chat','missing-chat'),responseStatus=200
    let now=Date.UTC(2026,11,1)
    const calls:string[]=[]
    globalThis.fetch=mock(async (input: string | Request | URL, init?: RequestInit)=>{
      const url=input instanceof Request?input.url:String(input)
      if(!url.endsWith('/models') || (init?.method || 'GET')!=='GET') throw Error('FORBIDDEN_NON_CATALOG_TEST_REQUEST')
      calls.push(url)
      return new Response(responseBody,{status:responseStatus,headers:{'content-type':'application/json'}})
    }) as unknown as typeof fetch
    router.__setTextAiSettingStoreForTests(store)
    const refresh=async(body:string,status=200)=>{
      setSystemTime(new Date(now+=1000));responseBody=body;responseStatus=status
      const result=await router.refreshDiscoveryForProvider(provider,false,false,true)
      const cached=router.__testDiscoveryEntryForTests(provider)
      const inventory=await router.textAiInventorySnapshot(provider)
      return {result,cached,inventory}
    }
    try {
      await refresh(rows('stable-chat','missing-chat'))
      const seed=await refresh(rows('stable-chat'))
      expect(seed.result.discoveryOk).toBe(true)
      expect(seed.result.models).toEqual(['stable-chat'])
      expect(seed.cached?.missedCounts).toEqual({'missing-chat':1})
      for(let i=0;i<2;i++){
        const failed=await refresh(payload,status)
        expect(failed.result.discoveryOk).toBe(false)
        expect(failed.result.models).toEqual(seed.result.models)
        expect(failed.cached?.missedCounts).toEqual(seed.cached?.missedCounts)
        expect(failed.cached?.retired).toEqual(seed.cached?.retired)
        expect(failed.inventory).toEqual(seed.inventory)
      }
      expect(calls).toHaveLength(4)
    } finally { if(before===undefined)delete process.env[key];else process.env[key]=before }
  })
}
for(const provider of ['OPENROUTER','TOGETHER','DEEPINFRA']) test(provider+' explicit empty array is a successful complete catalog',async()=>{
  const key=provider+'_API_KEYS',before=process.env[key]
  process.env[key]='synthetic-fixture-key'
  router.__setTextAiSettingStoreForTests(store)
  let body=rows('stable-chat'),now=Date.UTC(2026,11,2)
  globalThis.fetch=mock(async(input: string | URL | Request)=>{
    if(!String(input).endsWith('/models'))throw Error('FORBIDDEN_NON_CATALOG_TEST_REQUEST')
    return new Response(body,{headers:{'content-type':'application/json'}})
  }) as unknown as typeof fetch
  try {
    setSystemTime(new Date(now));const first=await router.refreshDiscoveryForProvider(provider,false,false,true)
    expect(first.models).toEqual(['stable-chat'])
    body='{"data":[]}';setSystemTime(new Date(now+=1000))
    const empty=await router.refreshDiscoveryForProvider(provider,false,false,true)
    expect(empty.models).toEqual([]);expect(empty.discoveryOk).toBe(true)
    expect((await router.textAiInventorySnapshot(provider))?.models).toEqual([])
    body='[]';setSystemTime(new Date(now+=1000))
    const second=await router.refreshDiscoveryForProvider(provider,false,false,true)
    expect(second.retired).toEqual(['stable-chat'])
  } finally { if(before===undefined)delete process.env[key];else process.env[key]=before }
})

test('legitimate vendor IDs unsupported by the local routing filter do not hide valid siblings',async()=>{
  const key='OPENROUTER_API_KEYS',before=process.env[key]
  process.env[key]='synthetic-fixture-key'
  router.__setTextAiSettingStoreForTests(store)
  let body=rows('old-chat'),now=Date.UTC(2026,11,3)
  globalThis.fetch=mock(async(input: string | URL | Request)=>{
    if(!String(input).endsWith('/models'))throw Error('FORBIDDEN_NON_CATALOG_TEST_REQUEST')
    return new Response(body,{headers:{'content-type':'application/json'}})
  }) as unknown as typeof fetch
  try {
    setSystemTime(new Date(now))
    expect((await router.refreshDiscoveryForProvider('OPENROUTER',false,false,true)).models).toEqual(['old-chat'])
    body=rows('fresh-chat','@cf/meta/llama-3.1-8b-instruct','x')
    setSystemTime(new Date(now+=1000))
    const mixed=await router.refreshDiscoveryForProvider('OPENROUTER',false,false,true)
    expect(mixed.discoveryOk).toBe(true)
    expect(mixed.models).toEqual(['fresh-chat'])
    const inventory=await router.textAiInventorySnapshot('OPENROUTER')
    expect(inventory?.partial).toBe(true)
    expect(inventory?.models.map(x=>x.model)).toEqual(['fresh-chat'])
    body=rows('@cf/meta/llama-3.1-8b-instruct','x')
    setSystemTime(new Date(now+=1000))
    const unsupported=await router.refreshDiscoveryForProvider('OPENROUTER',false,false,true)
    expect(unsupported.discoveryOk).toBe(false)
    expect(unsupported.models).toEqual(['fresh-chat'])
    expect(await router.textAiInventorySnapshot('OPENROUTER')).toEqual(inventory)
  } finally { if(before===undefined)delete process.env[key];else process.env[key]=before }
})
