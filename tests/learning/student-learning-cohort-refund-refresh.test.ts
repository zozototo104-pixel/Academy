import {expect,test} from 'bun:test'

test('an open study-mode confirmation cannot submit after the current row reports a refund blocker',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false,blocked=false,reads=0,writes=0
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useCallback:f=>f,useEffect:f=>{if(!mounted)effects.push(f)}}))
    mock.module('@/lib/store',()=>({api:async(_,o)=>{if(o?.method==='POST'){writes++;return {activated:true}}reads++;return {cohorts:[{enrollmentId:'waiting:a',admissionId:'a',programId:'p',programTitle:'QA',title:'انتظار',status:'WAITING',waiting:true,scheduledStartAt:null,financiallyEligible:!blocked,refundBlocked:blocked,canSwitchToAiSelfStudy:!blocked}]}}}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {StudentLearningCohorts,StudentLearningCohortRow}=await import('./src/components/aact/StudentLearningCohorts')
    const render=()=>{at=0;const result=StudentLearningCohorts({});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=node=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const find=(tree,predicate)=>nodes(tree).find(n=>predicate(n.props??{},n))
    render();await flush()
    let tree=render()
    const row=find(tree,(_,node)=>node.type===StudentLearningCohortRow)
    row.props.onRequestSwitch()
    tree=render()
    const confirm=t=>find(t,p=>p.children==='تأكيد التحويل المجاني')
    assert.equal(confirm(tree).props.disabled,false)
    blocked=true
    await find(tree,p=>p.children==='تحديث').props.onClick()
    tree=render()
    assert.equal(confirm(tree).props.disabled,true)
    await confirm(tree).props.onClick()
    assert.equal(reads,2)
    assert.equal(writes,0)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
