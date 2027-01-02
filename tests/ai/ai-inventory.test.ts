import { expect, test } from 'bun:test'
import { inventorySettingKey, parseInventory, persistInventory, projectInventory, settleInventory } from '../../src/lib/ai-inventory'
const price = (row: Record<string, unknown>) => row.free === true ? { costTier:'free' as const, costEvidence:'free_flag' } : row.pricing ? {costTier:'paid' as const} : {costTier:'unknown' as const}
const snap = (id:string, at:number) => projectInventory({data:[{id,free:true}]},at,'GROQ',['synthetic-secret'],price)!

test('inventory includes paid, unknown, free and unavailable without raw secret or non-text artifacts',()=>{
  const result=projectInventory({data:[{id:'llama-free',free:true,active:true,description:'do not store'}, {id:'qwen-paid',pricing:{prompt:1,completion:2},enabled:false}, {id:'gemini-unknown'}, {id:'not-free',free:false}, {id:'model-synthetic-secret'}, {id:'sk-fake-private'}, {id:'embed-only',output_modalities:['embedding']}, {id:'model:vision',output_modalities:['text','image']}]},100,'GROQ',['synthetic-secret'],price)!
  expect(result.models.map(x=>[x.model,x.price,x.available])).toEqual([['gemini-unknown','unknown',null],['llama-free','free',true],['model:vision','unknown',null],['not-free','unknown',null],['qwen-paid','paid',false]])
  expect(result.models.find(x=>x.model==='not-free')?.evidence).toBe('not_free')
  expect(JSON.stringify(result)).not.toMatch(/synthetic-secret|sk-fake|do not store/)
  expect(inventorySettingKey('GROQ','https://example.invalid','key-one')).not.toEqual(inventorySettingKey('GROQ','https://example.invalid','key-two'))
  expect(inventorySettingKey('GROQ','https://example.invalid','key-one')).not.toContain('key-one')
})
test('malformed/error response does not constitute an empty inventory',()=>{
  for(const body of [{error:'bad'},{data:[{}]},{data:[{id:''}]},{data:[] ,success:false},{}]) expect(projectInventory(body,100,'GROQ',[],price)).toBeNull()
  expect(projectInventory({data:[]},100,'GROQ',[],price)).toEqual({observedAt:100,models:[]})
})
test('CAS newer snapshot wins even with late completion or competing writer; stale data is never installed',async()=>{
  let raw='';const key='test';let race=true
  const store={read:async()=>({[key]:raw}),compareAndSet:async(_:string,expected:string,next:string)=>{
    if(race){race=false;raw=JSON.stringify(snap('newer-model',200));return false}
    if(raw!==expected)return false;raw=next;return true
  }}
  expect(await persistInventory(store,key,snap('old-model',100))).toBe(true)
  expect(parseInventory(raw,[])?.models[0].model).toBe('newer-model')
  expect(await persistInventory(store,key,snap('tie-model',200))).toBe(true)
  expect(parseInventory(raw,[])?.models[0].model).toBe('newer-model')
  expect(await persistInventory(store,key,snap('updated-model',300))).toBe(true)
  expect(parseInventory(raw,[])?.models[0].model).toBe('updated-model')
})
test('deadline and storage failure reported separately, with no false saved result',async()=>{
  expect(await settleInventory([],Date.now()+1000)).toBe('not_attempted')
  expect(await settleInventory([Promise.resolve(true)],Date.now()+1000)).toBe('saved')
  expect(await settleInventory([Promise.resolve(false)],Date.now()+1000)).toBe('unconfirmed')
  expect(await settleInventory([new Promise(()=>{})],Date.now()+130)).toBe('deferred')
  expect(await persistInventory({read:async()=>{throw Error('DB')},compareAndSet:async()=>true},'x',snap('abc-model',100))).toBeFalse()
})

test('paginated catalog is labelled partial, never asserted as full coverage',()=>{
  const snapshot=projectInventory({models:[{id:'llama-example',free:true}],nextPageToken:'opaque'},100,'GROQ',[],price)!
  expect(snapshot.partial).toBe(true)
  expect(parseInventory(JSON.stringify(snapshot),[])?.partial).toBe(true)
})

test('an invalid newer timestamped record cannot be claimed as a saved inventory',async()=>{
  const raw=JSON.stringify({observedAt:999,models:['malformed']})
  let writes=0
  expect(await persistInventory({read:async()=>({x:raw}),compareAndSet:async()=>{writes++;return true}},'x',snap('valid-model',100))).toBeFalse()
  expect(writes).toBe(0)
})

test('only unsafe model IDs do not erase last valid snapshot',()=>{
  expect(projectInventory({data:[{id:'bad id'},{id:'sk-example'}]},100,'GROQ',[],price)).toBeNull()
  expect(projectInventory({data:[{id:'valid-model'},{id:'bad id'}]},100,'GROQ',[],price)?.partial).toBeTrue()
})
