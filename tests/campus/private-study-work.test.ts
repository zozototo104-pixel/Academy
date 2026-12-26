import { expect, test } from 'bun:test'

// Keep the mock out of the shared suite. Exercise concurrent saves against
// the same revision, not just the shape of the request.
test('private study work is edition and owner bound, retryable and conflict safe',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let row
    const table={
      findUnique:async()=>row,
      createMany:async({data})=>{
        if(row)return {count:0}
        row={...data[0],revision:1}
        return {count:1}
      },
      updateMany:async({where,data})=>{
        if(where.revision!==row.revision)return {count:0}
        row={...row,value:data.value,revision:row.revision+1}
        return {count:1}
      }
    }
    mock.module('@/lib/db',()=>({db:{privateStudyWork:table}}))
    const {workScope,saveWork,readWork}=await import('./src/lib/private-study-work')
    const key=workScope('a','assignment','1','first')
    const original=await readWork('a',key)
    const write=(body,target=key)=>saveWork('a',target,body,v=>v.length<=100)
    const first={...original,value:'draft'}
    assert.equal((await write(first,workScope('b','assignment','1','first'))).status,409)
    assert.equal((await write(first,workScope('a','assignment','1','submitted'))).status,409)
    assert.equal((await write({...first,value:'x'.repeat(101)})).status,400)
    assert.equal(row,undefined)
    assert.deepEqual((await Promise.all([write(first),write(first)])).map(r=>r.status),[200,200])
    assert.equal(row.revision,1)
    const one={...row,value:'a'},two={...row,value:'b'}
    assert.deepEqual((await Promise.all([write(one),write(two)])).map(r=>r.status),[200,409])
    assert.equal(row.revision,2)
    assert.equal(row.value,'a')
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
