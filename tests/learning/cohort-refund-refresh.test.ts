import { expect, test } from 'bun:test'

// Parent component callbacks use the real mutation and refresh control flow.
// The mounted browser fixture separately proves the React behavior.
test('in-cohort refund mutation reads back conflict and unknown outcomes without repeating writes',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useCallback:f=>f,useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useEffect:f=>{if(!mounted)effects.push(f)}}))
    let mode='conflict',requests=[],revision=1
    const cohort=()=>({id:'synthetic',title:'Synthetic cohort',revision,planRevision:1,status:'COLLECTING',startPolicy:'MANUAL',minimumStudents:null,maximumStudents:null,plannedStartAt:null,scheduledStartAt:null,stalePlan:false,eligibleCount:0,members:[],waiting:[],activatedAt:null})
    mock.module('@/lib/store',()=>({api:async(_,o)=>{
      requests.push(o??{})
      if(o?.method==='PATCH'){
        if(mode==='conflict'){revision=2;throw Object.assign(new Error('تعارض مؤقت'),{status:409})}
        if(mode==='unknown'){throw new Error('Failed to fetch')}
        if(mode==='saved'){return {cohort:{id:'synthetic'},refund:{id:'qa',dueCents:0,currency:'USD',status:'REQUESTED'}}}
        if(mode==='malformed'){return {}}
        if(mode==='validation')throw Object.assign(new Error('تغير المبلغ والعملة'),{status:400})
      }
      if(mode==='saved')throw new Error('تعذرت القراءة')
      if(mode==='deny')throw Object.assign(new Error('انتهت الصلاحية'),{status:403})
      return {cohorts:[cohort()]}
    }}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {LearningCohortsWorkspace,CohortEditor}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const result=LearningCohortsWorkspace({programId:'qa',admin:true,planApproved:true});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=(node)=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const find=(tree,f)=>nodes(tree).find(n=>f(n.props??{},n))
    const text=(node)=>Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):String(node??'')
    const editor=tree=>find(tree,(_,n)=>n.type===CohortEditor)
    const send=tree=>editor(tree).props.save({cohortId:'synthetic',revision:editor(tree).props.cohort.revision,action:'refund',admissionId:'a',reason:'QA'})
    render();await flush()
    let tree=render()
    assert.equal(editor(tree).props.cohort.revision,1)
    assert.equal(await send(tree),false)
    tree=render()
    assert.equal(requests.length,3,'initial read, one write, one reconciliation read')
    assert.equal(requests[1].retry,false)
    assert.equal(editor(tree).props.cohort.revision,2)
    assert.equal(text(find(tree,p=>p.role==='alert')),'تعارض مؤقت')
    mode='unknown'
    assert.equal(await send(tree),false)
    tree=render()
    assert.equal(requests.length,5);assert.equal(requests[3].retry,false)
    assert.match(text(find(tree,p=>p.role==='alert')),/تعذر تأكيد/)
    mode='validation'
    assert.equal(await send(tree),false)
    tree=render()
    assert.equal(requests.length,7)
    assert.equal(text(find(tree,p=>p.role==='alert')),'تغير المبلغ والعملة')
    mode='malformed'
    assert.equal(await send(tree),false)
    tree=render()
    assert.equal(requests.length,9)
    assert.match(text(find(tree,p=>p.role==='alert')),/تعذر تأكيد/)
    mode='saved'
    assert.equal(await send(tree),true)
    tree=render()
    assert.equal(requests.length,11)
    assert.match(text(find(tree,p=>p.role==='status')),/تم تسجيل طلب الاسترداد/)
    assert.match(text(find(tree,p=>p.role==='alert')),/تعذر تحديث السجل/)
    assert.equal(editor(tree).props.busy,true)
    mode='deny'
    await find(tree,p=>p.children==='تحديث الدفعات').props.onClick()
    tree=render()
    assert.equal(editor(tree),undefined)
    assert.equal(text(find(tree,p=>p.role==='alert')),'انتهت الصلاحية')
    assert.equal(find(tree,p=>p.role==='status'),undefined)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('in-cohort refund cannot resubmit a draft when the refreshed record no longer allows it',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useCallback:f=>f,useEffect:()=>{}}))
    mock.module('@/lib/store',()=>({api:async()=>{throw new Error('Unexpected request')}}))
    const {CohortEditor}=await import('./src/components/aact/LearningCohortsWorkspace')
    let allowed=true,actions=[]
    const render=()=>{at=0;return CohortEditor({programId:'qa',cohort:{id:'c',title:'QA',revision:4,planRevision:1,status:'COLLECTING',startPolicy:'MANUAL',minimumStudents:null,maximumStudents:null,plannedStartAt:null,scheduledStartAt:null,activatedAt:null,stalePlan:false,eligibleCount:0,members:[],waiting:[{admissionId:'a',name:'QA',eligible:true,canRequestRefund:allowed}]},otherMemberCohorts:[],otherWaitingCohorts:[],admin:true,planApproved:true,candidates:[],waitingCandidates:[],deferred:true,busy:false,save:async body=>{actions.push(body);return false},launch:async()=>false})}
    const nodes=(node)=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const find=(tree,f)=>nodes(tree).find(n=>f(n.props??{}))
    let tree=render()
    find(tree,p=>p.children==='طلب استرداد').props.onClick()
    tree=render()
    find(tree,p=>p.maxLength===500&&p.value==='').props.onChange({target:{value:'سبب اصطناعي'}})
    tree=render()
    const button=tree=>find(tree,p=>p.children==='تأكيد تسجيل طلب الاسترداد')
    assert.equal(button(tree).props.disabled,false)
    allowed=false
    tree=render()
    assert.ok(!button(tree)||button(tree).props.disabled,'refreshed eligibility must prevent another mutation')
    const form=find(tree,p=>p.onSubmit&&nodes(p.children).some(n=>n.props?.children==='تأكيد تسجيل طلب الاسترداد'))
    if(form)await form.props.onSubmit({preventDefault(){}})
    assert.equal(actions.length,0)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('cohort history applies one current row for both pages and reconciles using the latest revision',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useCallback:f=>f,useEffect:f=>{if(!mounted)effects.push(f)}}))
    let revision=4,refundTotal=52,corruptPage=false,requests=[]
    const make=(id,r=1,w=1)=>({id,title:id,revision:id==='c'?revision:1,planRevision:1,status:'COLLECTING',startPolicy:'MANUAL',minimumStudents:null,maximumStudents:null,plannedStartAt:null,scheduledStartAt:null,stalePlan:false,eligibleCount:0,members:[],waiting:[],activatedAt:null,refundHistory:{page:corruptPage?99:r,total:refundTotal,pageSize:50},waitingHistoryPage:{page:w,total:52,pageSize:50},releasedWaiting:[{admissionId:'p'+w,name:'QA',releasedAt:'2026-12-26',canRequestRefund:true}]})
    mock.module('@/lib/store',()=>({api:async(url,o)=>{
      const q=new URL(url,'http://synthetic.test').searchParams
      requests.push({method:o?.method??'GET',retry:o?.retry,ref:q.get('refundPage'),wait:q.get('waitingPage'),id:q.get('historyCohortId'),body:o?.body?JSON.parse(o.body):null})
      if(o?.method==='PATCH'){revision++;throw Object.assign(new Error('تعارض مؤقت'),{status:409})}
      const id=q.get('historyCohortId')
      return {cohorts:id?[make(id,Number(q.get('refundPage')),Number(q.get('waitingPage')))]:[make('c'),make('other')]}
    }}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {LearningCohortsWorkspace,CohortEditor}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const result=LearningCohortsWorkspace({programId:'qa',admin:true,planApproved:true});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=(node)=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const editor=(tree,id)=>nodes(tree).find(n=>n.type===CohortEditor&&n.props.cohort.id===id)
    const readPage=(tree,r,w)=>editor(tree,'c').props.onHistoryPage({cohortId:'c',refundPage:r,waitingPage:w})
    const submit=tree=>{const c=editor(tree,'c').props;return c.save({cohortId:'c',revision:c.cohort.revision,action:'refund',admissionId:'p2',reason:'QA'},{cohortId:'c',refundPage:c.cohort.refundHistory.page,waitingPage:c.cohort.waitingHistoryPage.page})}
    render();await flush()
    let tree=render()
    await readPage(tree,2,1)
    tree=render()
    assert.equal(editor(tree,'c').props.cohort.refundHistory.page,2)
    assert.equal(editor(tree,'c').props.cohort.waitingHistoryPage.page,1)
    assert.equal(editor(tree,'other').props.cohort.id,'other')
    await readPage(tree,2,2)
    tree=render()
    assert.equal(editor(tree,'c').props.cohort.waitingHistoryPage.page,2)
    assert.equal(editor(tree,'c').props.cohort.releasedWaiting[0].admissionId,'p2')
    assert.equal(await submit(tree),false)
    tree=render()
    assert.equal(editor(tree,'c').props.cohort.revision,5)
    assert.equal(editor(tree,'c').props.cohort.refundHistory.page,2)
    assert.equal(editor(tree,'c').props.cohort.waitingHistoryPage.page,2)
    assert.equal(editor(tree,'other').props.busy,true)
    assert.equal(requests.length,5)
    assert.deepEqual(requests[4],{method:'GET',retry:false,ref:'2',wait:'2',id:'c',body:null})
    refundTotal=1
    assert.equal(await submit(tree),false)
    tree=render()
    assert.equal(requests.length,8)
    assert.equal(requests[5].body.revision,5)
    assert.deepEqual(requests[7],{method:'GET',retry:false,ref:'1',wait:'2',id:'c',body:null})
    assert.equal(editor(tree,'c').props.cohort.refundHistory.page,1)
    assert.equal(editor(tree,'c').props.cohort.waitingHistoryPage.page,2)
    corruptPage=true
    await readPage(tree,1,1)
    tree=render()
    assert.equal(editor(tree,'c').props.busy,true)
    assert.equal(editor(tree,'c').props.cohort.waitingHistoryPage.page,2)
    assert.equal(await submit(tree),false)
    assert.equal(requests.length,9)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('pre-cohort changes reconcile all roster cards and retain both current history pages without a write',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false,blocked=false,failScoped=false,requests=[]
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useCallback:f=>f,useEffect:f=>{if(!mounted)effects.push(f)}}))
    const make=(id,r=1,w=1)=>({id,title:id,revision:4,planRevision:1,status:'COLLECTING',startPolicy:'MANUAL',minimumStudents:1,maximumStudents:null,plannedStartAt:null,scheduledStartAt:null,stalePlan:false,eligibleCount:0,members:[],waiting:[{admissionId:'a',name:'QA',eligible:!blocked,canRequestRefund:!blocked}],activatedAt:null,refundHistory:{page:r,total:52,pageSize:50},waitingHistoryPage:{page:w,total:52,pageSize:50}})
    mock.module('@/lib/store',()=>({api:async(url,o)=>{const q=new URL(url,'http://synthetic.test').searchParams,id=q.get('historyCohortId');requests.push([o?.method??'GET',id,q.get('refundPage'),q.get('waitingPage')]);if(id&&failScoped)throw new Error('تعذر سجل الصفحة');return {cohorts:id?[make(id,Number(q.get('refundPage')),Number(q.get('waitingPage')))]:[make('c'),make('other')],waitingCandidates:blocked?[]:[{admissionId:'a',name:'QA'}]}}}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {LearningCohortsWorkspace,CohortEditor,PreCohortRefundsPanel}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const result=LearningCohortsWorkspace({programId:'qa',admin:true,planApproved:true});mounted=true;return result}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=(node)=>Array.isArray(node)?node.flatMap(nodes):node&&typeof node==='object'?[node,...nodes(node.props?.children)]:[]
    const editor=(tree,id)=>nodes(tree).find(n=>n.type===CohortEditor&&n.props.cohort.id===id)
    const panel=tree=>nodes(tree).find(n=>n.type===PreCohortRefundsPanel).props
    render();await flush();let tree=render()
    await editor(tree,'c').props.onHistoryPage({cohortId:'c',refundPage:2,waitingPage:2})
    tree=render();assert.equal(editor(tree,'c').props.cohort.refundHistory.page,2)
    const before=panel(tree);blocked=true;before.onFinancialChange();tree=render()
    assert.equal(editor(tree,'c').props.busy,true);assert.equal(editor(tree,'other').props.busy,true)
    await before.onFinancialReconciled();tree=render()
    assert.equal(editor(tree,'c').props.cohort.refundHistory.page,2);assert.equal(editor(tree,'c').props.cohort.waitingHistoryPage.page,2)
    assert.equal(editor(tree,'c').props.cohort.waiting[0].eligible,false);assert.equal(editor(tree,'other').props.cohort.waiting[0].canRequestRefund,false)
    assert.equal(editor(tree,'c').props.waitingCandidates.length,0);assert.equal(editor(tree,'c').props.busy,false)
    assert.deepEqual(requests,[['GET',null,null,null],['GET','c','2','2'],['GET',null,null,null],['GET','c','2','2']])
    const next=panel(tree);blocked=false;failScoped=true;next.onFinancialChange();await next.onFinancialReconciled();tree=render()
    assert.equal(editor(tree,'c').props.cohort.refundHistory.page,2);assert.equal(editor(tree,'c').props.busy,true);assert.equal(editor(tree,'c').props.cohort.waiting[0].eligible,false)
    assert.equal(editor(tree,'other').props.busy,true)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('one shared UI lease covers both financial mutation and counterpart readback',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const react={...await import('react')}
    let slots=[],at=0,effects=[],mounted=false,writes=0,reads=0,releaseWrite,releasePanel,invalidations=0,failRead=false
    mock.module('react',()=>({...react,useState:v=>{const i=at++;if(!(i in slots))slots[i]=typeof v==='function'?v():v;return [slots[i],x=>{slots[i]=typeof x==='function'?x(slots[i]):x}]},useRef:v=>{const i=at++;if(!(i in slots))slots[i]={current:v};return slots[i]},useCallback:f=>f,useEffect:f=>{if(!mounted)effects.push(f)}}))
    const cohort={id:'c',title:'QA',revision:4,planRevision:1,status:'COLLECTING',startPolicy:'MANUAL',minimumStudents:null,maximumStudents:null,plannedStartAt:null,scheduledStartAt:null,stalePlan:false,eligibleCount:0,members:[],waiting:[],activatedAt:null}
    mock.module('@/lib/store',()=>({api:async(_,o)=>{if(o?.method==='PATCH'){writes++;await new Promise(r=>releaseWrite=r);return {cohort:{id:'c'},refund:{id:'r',dueCents:0,currency:'USD',status:'REQUESTED'}}}reads++;if(failRead)throw new Error('فقدت قراءة السجل');return {cohorts:[cohort]}}}))
    globalThis.window={setTimeout(fn){effects.push(fn);return 0},clearTimeout(){}}
    const {LearningCohortsWorkspace,CohortEditor,PreCohortRefundsPanel}=await import('./src/components/aact/LearningCohortsWorkspace')
    const render=()=>{at=0;const r=LearningCohortsWorkspace({programId:'qa',admin:true,planApproved:true});mounted=true;return r}
    const flush=async()=>{while(effects.length){effects.shift()();await new Promise(r=>setImmediate(r))}}
    const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n&&typeof n==='object'?[n,...nodes(n.props?.children)]:[]
    const parts=t=>({panel:nodes(t).find(n=>n.type===PreCohortRefundsPanel).props,editor:nodes(t).find(n=>n.type===CohortEditor).props})
    const action={cohortId:'c',revision:4,action:'refund',admissionId:'synthetic',reason:'QA'}
    render();await flush();let {panel,editor}=parts(render())
    assert.equal(panel.beginOperation(),true);assert.equal(panel.beginOperation(),false)
    assert.equal(await editor.save(action),false);assert.equal(writes,0)
    panel.endOperation();({panel,editor}=parts(render()))
    panel.registerControls({refresh:()=>new Promise(r=>releasePanel=r),revoke:()=>{},invalidate:()=>invalidations++})
    const writing=editor.save(action);assert.equal(writes,1);assert.equal(panel.beginOperation(),false)
    assert.equal(await editor.save(action),false);assert.equal(writes,1)
    releaseWrite();await new Promise(r=>setImmediate(r))
    assert.equal(invalidations,1);assert.equal(reads,2);assert.equal(panel.beginOperation(),false)
    releasePanel();assert.equal(await writing,true)
    ;({panel,editor}=parts(render()));assert.equal(panel.beginOperation(),true);panel.endOperation()
    ;({panel,editor}=parts(render()));failRead=true
    const failedRead=editor.save(action);releaseWrite();assert.equal(await failedRead,true)
    assert.equal(invalidations,2);assert.equal(reads,3);assert.equal(parts(render()).editor.busy,true)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
