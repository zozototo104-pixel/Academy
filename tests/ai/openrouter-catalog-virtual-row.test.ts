/// <reference types="bun-types" />
import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

const values = new Map<string,string>()
mock.module('@/lib/db', () => ({ db: { setting: { findMany: async () => [] } } }))
mock.module('@/lib/settings', () => ({ getSetting: async (key: string) => values.get(key) || '' }))
const textAi = await import('../../src/lib/text-ai')
const key = 'synthetic-openrouter-key'
const base = 'https://openrouter.ai/api/v1'
const CHAT = 'AI_AUTO_RANKING:CHAT'
const VISION = 'AI_AUTO_RANKING:VISION'
const free = 'fixture/concrete-free'
const zero = { prompt: '0', completion: '0', request: '0' }
const originalFetch = globalThis.fetch
const originalKey = process.env.OPENROUTER_API_KEY
let catalog: Record<string,unknown>
let fetches: string[]
let writes: string[]
const store = {
  async read(keys: string[]) { return Object.fromEntries(keys.map(k => [k, values.get(k) || ''])) },
  async write(k: string,v: string) { values.set(k,v) },
  async compareAndSet(k: string, before: string, next: string) {
    writes.push(k)
    if ((values.get(k) || '') !== before) return false
    values.set(k,next); return true
  },
}
const candidate = { provider: 'OPENROUTER', model: free, score: 0.3, costTier: 'unknown', costEvidence: 'unverified', excludedReason: 'COST_UNKNOWN' }
const setCatalog = (rows: unknown[]) => { catalog = { data: rows, total_count: rows.length, links: { next: null } } }
const refresh = () => textAi.refreshDiscoveryForProvider('OPENROUTER', false, false, true, true)
const row = { id: free, pricing: zero }
const alias = { id: '~fixture/family-latest', alias_target: { slug: free }, pricing: zero }
const preset = { id: '@preset/fixture', pricing: zero }

beforeEach(() => {
  values.clear();fetches=[];writes=[];setCatalog([row]);
  process.env.OPENROUTER_API_KEY=key
  values.set('OPENROUTER_BASE_URL',base)
  values.set('AI_AUTO_MODE_ENABLED','1')
  values.set('AI_PAID_USAGE_MODE','off')
  const at = new Date(Date.now()-1000).toISOString()
  values.set(CHAT,JSON.stringify({computedAt:at,purpose:'CHAT',candidates:[candidate]}))
  values.set(VISION,JSON.stringify({computedAt:at,purpose:'VISION',candidates:[candidate]}))
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(store)
  globalThis.fetch=mock(async (url: unknown, init?: RequestInit) => {
    fetches.push(String(url))
    if(String(url)!==`${base}/models` || (init?.method && init.method!=='GET')) throw new Error('UNEXPECTED_FETCH')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`)
    return Response.json(catalog)
  }) as any
})
afterEach(() => {
  if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY=originalKey
  globalThis.fetch=originalFetch
  textAi.__resetTextAiStateForTests()
  textAi.__setTextAiSettingStoreForTests(null)
})

for (const virtualRow of [alias,preset]) {
  test(`documented virtual row ${virtualRow.id} is excluded without poisoning concrete pricing`, async () => {
    const visionBefore=values.get(VISION)
    setCatalog([row,virtualRow])
    const result=await refresh()
    expect(result.discoveryOk).toBe(true)
    const ranked=JSON.parse(values.get(CHAT)!).candidates
    expect(ranked).toHaveLength(1)
    expect(ranked[0]).toMatchObject({model:free,costTier:'free',costEvidence:'zero_price'})
    expect(values.get(VISION)).toBe(visionBefore)
    expect(writes.filter(k=>k===CHAT)).toHaveLength(1)
    expect(fetches).toEqual([`${base}/models`])
    expect([...values.keys()].some(k=>k.startsWith('AI_AUTO_READINESS:'))).toBe(false)
  })
}

for (const unsafe of [
  {id:'sk-hidden-secret',pricing:zero}, {id:'~fixture/family-latest',pricing:zero},
  {id:'@preset/sk-hidden-secret',pricing:zero}, {id:'@preset/fixture/unexpected',pricing:zero},
  {id:'@other/fixture',pricing:zero}, {id:'~fixture/family-latest',alias_target:{slug:'sk-hidden-secret'},pricing:zero},
]) {
  test(`untrusted or malformed virtual sibling remains fail-closed: ${unsafe.id}`,async()=>{
    const before=values.get(CHAT);setCatalog([row,unsafe]);await refresh()
    expect(values.get(CHAT)).toBe(before);expect(writes.filter(k=>k===CHAT)).toHaveLength(0)
    expect(fetches).toEqual([`${base}/models`])
  })
}
test('duplicates and partial envelopes still refuse price evidence even with recognized virtual rows', async()=>{
  const before=values.get(CHAT);setCatalog([row,alias,{...alias,id:alias.id.toUpperCase()}]);await refresh()
  expect(values.get(CHAT)).toBe(before)
  setCatalog([row,preset]);catalog.links={next:'https://openrouter.ai/api/v1/models?offset=2'};await refresh()
  expect(values.get(CHAT)).toBe(before)
  expect(writes.filter(k=>k===CHAT)).toHaveLength(0)
})
test('virtual rows cannot prove pricing of an unpriced concrete model', async()=>{
  const before=values.get(CHAT);setCatalog([{id:free},alias,preset]);await refresh();
  expect(values.get(CHAT)).toBe(before);expect(writes.filter(k=>k===CHAT)).toHaveLength(0)
})
