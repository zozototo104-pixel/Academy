import { expect, test } from 'bun:test'

// Exercise the real component's callbacks/state with a minimal synthetic
// hook harness. CI additionally runs its actual React browser fixture.
test('pre-cohort refund UI exposes initial access failure and clears existing rows when access is lost', () => {
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useCallback:f=>f,useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useEffect:f=>{if(!mounted)effects.push(f)}}))
    let mode='deny',methods=[]
    const example={admissionId:'synthetic',reference:'QA',studentName:'Synthetic student',status:'AWAITING_TUITION',refundableCents:0,currency:'USD',hasPaidRefund:false,refundBlocked:false,canRequestRefund:true}
    mock.module('@/lib/store',()=>({api:async(_,options)=>{methods.push(options?.method??'GET');if(mode==='deny')throw Object.assign(new Error('انتهت الصلاحية'),{status:403});return {waitingCandidates:[example],refundRequests:[]}}}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {PreCohortRefundsPanel}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const result=PreCohortRefundsPanel({programId:'qa'});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=(node)=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const find=(tree,f)=>nodes(tree).find(n=>f(n.props??{}))
    const text=(node)=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):String(node??'')
    render();await flush()
    let tree=render()
    assert.equal(text(find(tree,p=>p.role==='alert')),'انتهت الصلاحية')
    mode='allow'
    await find(tree,p=>p.children==='تحديث').props.onClick();await flush()
    tree=render();assert.match(text(tree),/Synthetic student/)
    mode='deny'
    await find(tree,p=>p.children==='تحديث').props.onClick();await flush()
    tree=render();assert.doesNotMatch(text(tree),/Synthetic student/)
    assert.equal(text(find(tree,p=>p.role==='alert')),'انتهت الصلاحية')
    assert.deepEqual(methods,['GET','GET','GET'])
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('pre-cohort refund request reconciles a conflict or unknown outcome with one read and no automatic mutation retry',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useCallback:f=>f,useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useEffect:f=>{if(!mounted)effects.push(f)}}))
    let mode='conflict',requests=[],invalidations=0,reconciliations=[]
    const example={admissionId:'synthetic',reference:'QA',studentName:'Synthetic student',status:'AWAITING_TUITION',refundableCents:0,currency:'USD',hasPaidRefund:false,refundBlocked:false,canRequestRefund:true}
    mock.module('@/lib/store',()=>({api:async(_,o)=>{requests.push(o??{});if(o?.method==='POST'){if(mode==='invalid')throw Object.assign(new Error('رفض مؤكد'),{status:400});if(mode==='conflict')throw Object.assign(new Error('تعارض مؤقت'),{status:409});if(mode==='unknown')throw new Error('Failed to fetch');if(mode==='saved')return {refund:{dueCents:0,currency:'USD'}}}if(mode==='saved')throw new Error('تعذر القراءة');return {waitingCandidates:[example],refundRequests:[]}}}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {PreCohortRefundsPanel}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const result=PreCohortRefundsPanel({programId:'qa',onFinancialChange:()=>invalidations++,onFinancialReconciled:async()=>reconciliations.push(requests.length)});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=(node)=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const find=(tree,f)=>nodes(tree).find(n=>f(n.props??{}))
    const text=(node)=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):String(node??'')
    render();await flush()
    let tree=render()
    find(tree,p=>p.required&&p.children).props.onChange({target:{value:'synthetic'}})
    tree=render();find(tree,p=>p.placeholder==='سبب طلب الاسترداد قبل الدفعة').props.onChange({target:{value:'سبب تجريبي'}})
    tree=render()
    await find(tree,p=>p.onSubmit).props.onSubmit({preventDefault(){}})
    tree=render()
    assert.equal(requests.length,3);assert.equal(invalidations,1);assert.deepEqual(reconciliations,[3])
    assert.equal(requests[1].retry,false)
    assert.equal(text(find(tree,p=>p.role==='alert')),'تعارض مؤقت')
    assert.equal(find(tree,p=>p.placeholder==='سبب طلب الاسترداد قبل الدفعة').props.value,'سبب تجريبي')
    mode='invalid'
    await find(tree,p=>p.onSubmit).props.onSubmit({preventDefault(){}})
    tree=render();assert.equal(requests.length,4);assert.equal(invalidations,1);assert.deepEqual(reconciliations,[3])
    assert.equal(text(find(tree,p=>p.role==='alert')),'رفض مؤكد')
    mode='unknown'
    await find(tree,p=>p.onSubmit).props.onSubmit({preventDefault(){}})
    tree=render()
    assert.equal(requests.length,6);assert.equal(requests[4].retry,false);assert.equal(invalidations,2);assert.deepEqual(reconciliations,[3,6])
    assert.match(text(find(tree,p=>p.role==='alert')),/تعذر تأكيد/)
    assert.equal(find(tree,p=>p.role==='status'),undefined)
    mode='saved'
    await find(tree,p=>p.onSubmit).props.onSubmit({preventDefault(){}})
    tree=render()
    assert.equal(requests.length,8);assert.equal(invalidations,3);assert.deepEqual(reconciliations,[3,6,8])
    assert.match(text(find(tree,p=>p.role==='status')),/تم تسجيل طلب/)
    assert.match(text(find(tree,p=>p.role==='alert')),/تعذر تحديث السجل/)
    assert.equal(find(tree,p=>p.children==='تسجيل طلب استرداد').props.disabled,true)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('counterpart invalidation is an informational stale state, not a second operation failure',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')};let slots=[],at=0,effects=[],mounted=false,controls
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useCallback:f=>f,useEffect:f=>{if(!mounted)effects.push(f)}}))
    let requests=0;const row={admissionId:'synthetic',reference:'QA',studentName:'طالب QA',status:'AWAITING_TUITION',refundableCents:0,currency:'USD',hasPaidRefund:false,refundBlocked:false,canRequestRefund:true}
    mock.module('@/lib/store',()=>({api:async()=>{requests++;return {waitingCandidates:[row],refundRequests:[]}}}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {PreCohortRefundsPanel}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const result=PreCohortRefundsPanel({programId:'qa',registerControls:c=>controls=c});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n&&typeof n==='object'?[n,...nodes(n.props?.children)]:[]
    const text=n=>Array.isArray(n)?n.map(text).join(''):n&&typeof n==='object'?text(n.props?.children):String(n??'')
    render();await flush();let tree=render();assert.equal(requests,1)
    controls.invalidate();tree=render()
    assert.equal(nodes(tree).filter(n=>n.props?.role==='alert').length,0)
    assert.match(text(tree),/سجل الاستردادات يحتاج إلى تحديث قبل أي إجراء/)
    assert.equal(nodes(tree).find(n=>n.props?.children==='تسجيل طلب استرداد').props.disabled,true)
    assert.equal(requests,1)
    await controls.refresh();tree=render();assert.doesNotMatch(text(tree),/سجل الاستردادات يحتاج إلى تحديث/)
    assert.equal(requests,2)
    controls.revoke();tree=render();assert.equal(tree,null)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
