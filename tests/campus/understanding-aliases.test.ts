/// <reference types="bun-types" />
import {test,expect} from 'bun:test'
import {selectCampusSharedUnderstanding} from '../../src/lib/campus-shared-understanding'

const day='كم عملية دفع مسددة اليوم؟'
const base={index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',field:'paymentsSettledToday',counterScope:{topic:'payment',state:'settled',period:'today'}}

async function runRaw(raw:string,question=day,role='ADMIN'){
 let system=''
 const r=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'finance-scholarships'}],role,async opts=>{
  system=opts.system
  opts.validate?.(raw)
  return raw
 },Date.now()+5000,undefined,{question})
 return {r,system}
}
const run=(decisions:unknown[],question=day,role='ADMIN')=>runRaw(JSON.stringify({mode:'tools',decisions}),question,role)
const reason=(r:any)=>({fr:r.failureReason,cd:r.clauseDecisions.map((c:any)=>({text:c.text,blocked:c.blocked,excluded:c.excludedReason}))})

test('the canonical counter decision still selects its field',async()=>{
 const {r}=await run([base])
 expect(r.failureReason).toBeUndefined()
 expect(r.fields.get(1)).toBe('paymentsSettledToday')
})

test('a documented field name written as a string reaches the same counter guard',async()=>{
 const {r}=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday'}])
 expect(r.failureReason).toBeUndefined()
 expect(r.fields.size).toBe(0)
 expect((r.clauseDecisions[0] as any).clarification?.dimension).toBe('counter')
})

test('a catalogue field map is not a decision and stays rejected',async()=>{
 for(const fields of [{paymentsSettledToday:['payment','settled','today']},{paidTransactions:'payment'},['paymentsSettledToday']]){
  const {r}=await run([{...base,field:undefined,counterScope:undefined,fields}])
  expect(r.failureReason).toBe('understanding_invalid')
  expect(r.fields.size).toBe(0)
 }
})

test('one documented counterScopes entry converts to field plus counterScope',async()=>{
 const {r}=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',counterScopes:{paymentsSettledToday:['payment','settled','today']}}])
 expect(r.failureReason).toBeUndefined()
 expect(r.fields.get(1)).toBe('paymentsSettledToday')
})

test('fields beside an explicit canonical counterScope converts exactly like field',async()=>{
 const canonical=await run([base])
 const alias=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday',counterScope:{topic:'payment',state:'settled',period:'today'}}])
 expect(alias.r.failureReason).toBeUndefined()
 expect(alias.r.fields.get(1)).toBe('paymentsSettledToday')
 expect(alias.r.selections.get(1)).toBe('admin.transactions')
 expect(reason(alias.r)).toEqual(reason(canonical.r))
 const q='كم طالب حالي عندي؟'
 const sup={index:1,text:q,owner:'self',scope:'account',polarity:'positive',service:'supervisor.students',counterScope:{topic:'student',state:'current',period:'all'}}
 const supCanonical=await run([{...sup,field:'currentStudents'}],q,'SUPERVISOR')
 const supAlias=await run([{...sup,fields:'currentStudents'}],q,'SUPERVISOR')
 expect(supAlias.r.failureReason).toBeUndefined()
 expect([...supAlias.r.fields.entries()]).toEqual([...supCanonical.r.fields.entries()])
 expect([...supAlias.r.selections.entries()]).toEqual([...supCanonical.r.selections.entries()])
})

test('fields with an inconsistent counterScope reaches the same counter guard as field',async()=>{
 for(const counterScope of [
  {topic:'payment',state:'unpaid',period:'today'},
  {topic:'invoice',state:'settled',period:'today'},
  {topic:'payment',state:'settled',period:'all'},
 ]){
  const canonical=await run([{...base,counterScope}])
  const alias=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday',counterScope}])
  expect(alias.r.fields.size).toBe(0)
  expect(alias.r.selections.size).toBe(0)
  expect(reason(alias.r)).toEqual(reason(canonical.r))
  expect((alias.r.clauseDecisions[0] as any)?.clarification?.dimension)
   .toBe((canonical.r.clauseDecisions[0] as any)?.clarification?.dimension)
 }
})

test('fields with a partial counterScope is equivalent to field, never more permissive',async()=>{
 const counterScope={topic:'payment',state:null,period:'today'}
 const canonical=await run([{...base,counterScope}])
 const alias=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday',counterScope}])
 expect([...alias.r.fields.entries()]).toEqual([...canonical.r.fields.entries()])
 expect([...alias.r.selections.entries()]).toEqual([...canonical.r.selections.entries()])
 expect(reason(alias.r)).toEqual(reason(canonical.r))
})

test('fields conversion never overrides a canonical field or the plural alias family',async()=>{
 for(const decision of [
  {...base,fields:'paymentsSettledToday'},
  {...base,fields:'paidTransactions'},
  {index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday',counterScope:{topic:'payment',state:'settled',period:'today'},counterScopes:{paymentsSettledToday:['payment','settled','today']}},
  {index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'notADocumentedCounter',counterScope:{topic:'payment',state:'settled',period:'today'}},
  {index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:{paymentsSettledToday:['payment','settled','today']},counterScope:{topic:'payment',state:'settled',period:'today'}},
 ]){
  const {r}=await run([decision])
  expect(r.failureReason).toBe('understanding_invalid')
  expect(r.fields.size).toBe(0)
  expect(r.selections.size).toBe(0)
 }
})

test('two alias families in one decision stay rejected even when they agree',async()=>{
 const together=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday',counterScopes:{paymentsSettledToday:['payment','settled','today']}}])
 expect(together.r.failureReason).toBe('understanding_invalid')
 const conflicting=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paidTransactions',counterScopes:{paymentsSettledToday:['payment','settled','today']}}])
 expect(conflicting.r.failureReason).toBe('understanding_invalid')
})

test('the plural alias beside a canonical key stays rejected',async()=>{
 const countersAndField=await run([{...base,counterScopes:{paymentsSettledToday:['payment','settled','today']}}])
 expect(countersAndField.r.failureReason).toBe('understanding_invalid')
 const plural=await run([{index:1,text:day,owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',counterScopes:{paymentsSettledToday:['payment','settled','today'],paidTransactions:['payment','settled']}}])
 expect(plural.r.failureReason).toBe('understanding_invalid')
})

test('an action kind written as a string is the same documented kind',async()=>{
 const q='بدي أفتح المدفوعات'
 const mk=(action:unknown)=>JSON.stringify({mode:'tools',decisions:[{index:1,text:q,owner:'self',scope:'account',polarity:'positive',action}]})
 const canonical=await runRaw(mk({kind:'open_payments'}),q,'STUDENT')
 const alias=await runRaw(mk('open_payments'),q,'STUDENT')
 expect(canonical.r.failureReason).toBeUndefined()
 expect(alias.r.failureReason).toBeUndefined()
 expect(reason(alias.r)).toEqual(reason(canonical.r))
 const unknown=await runRaw(mk('open_everything'),q,'STUDENT')
 expect(unknown.r.failureReason).toBe('understanding_invalid')
})

test('a role-forbidden action keeps its veto through the alias',async()=>{
 const q='بدي أفتح المدفوعات'
 const mk=(action:unknown,owner='self',scope='account')=>JSON.stringify({mode:'tools',decisions:[{index:1,text:q,owner,scope,polarity:'positive',action}]})
 for(const [kind,owner,scope] of [['open_admin_campus','self','account'],['open_supervisor_desk','self','account'],['open_payments','other','account']] as const){
  const canonical=await runRaw(mk({kind},owner,scope),q,'STUDENT')
  const alias=await runRaw(mk(kind,owner,scope),q,'STUDENT')
  expect(reason(alias.r)).toEqual(reason(canonical.r))
 }
})

test('a mixed read, action, negation or owner turn passes each guard or fails whole',async()=>{
 const q='بدي أشوف الوحدات وبدي أفتح المدفوعات'
 const read={index:1,text:'بدي أشوف الوحدات',owner:'self',scope:'account',polarity:'positive',action:'open_units'}
 const act={index:1,text:'بدي أفتح المدفوعات',owner:'self',scope:'account',polarity:'positive',action:'open_payments'}
 const canonical=await run([{...read,action:{kind:'open_units'}},{...act,action:{kind:'open_payments'}}],q,'STUDENT')
 const alias=await run([read,act],q,'STUDENT')
 expect(reason(alias.r)).toEqual(reason(canonical.r))
 const negated=await run([read,{...act,polarity:'negative'}],q,'STUDENT')
 const canonicalNegated=await run([{...read,action:{kind:'open_units'}},{...act,polarity:'negative',action:{kind:'open_payments'}}],q,'STUDENT')
 expect(reason(negated.r)).toEqual(reason(canonicalNegated.r))
 const foreign=await run([read,{...act,owner:'other'}],q,'STUDENT')
 const canonicalForeign=await run([{...read,action:{kind:'open_units'}},{...act,owner:'other',action:{kind:'open_payments'}}],q,'STUDENT')
 expect(reason(foreign.r)).toEqual(reason(canonicalForeign.r))
})

test('index zero converts only for one decision on the literal clause',async()=>{
 const literal=await run([{...base,index:0}])
 expect(literal.r.fields.get(1)).toBe('paymentsSettledToday')
 const respaced=await run([{...base,index:0,text:'كم عملية دفع مسددة  اليوم ؟'}])
 expect(respaced.r.fields.size).toBe(0)
 const pair=await run([{...base,index:0},{...base,index:0,field:'paidTransactions',counterScope:{topic:'payment',state:'settled',period:'all'}}],'كم عملية دفع مسددة اليوم؟ وكم عملية مدفوعة هسا؟')
 expect(pair.r.fields.size).toBe(0)
 const absent=await run([{...base,index:undefined,text:'كم عملية دفع مسددة  اليوم ؟'}])
 expect(absent.r.fields.size).toBe(0)
})

test('only an exact understanding wrapper is unwrapped',async()=>{
 const ok=await runRaw(JSON.stringify({understanding:{mode:'tools',decisions:[base]}}))
 expect(ok.r.fields.get(1)).toBe('paymentsSettledToday')
 for(const raw of [
  JSON.stringify({understanding:{mode:'tools',decisions:[base]},note:'x'}),
  JSON.stringify({understanding:{mode:'tools',decisions:[base],scopes:['account']}}),
  JSON.stringify({envelope:{mode:'tools',decisions:[base]}}),
 ]){
  const bad=await runRaw(raw)
  expect(bad.r.failureReason).toBe('understanding_invalid')
 }
})

test('unknown extras and negations keep their own guards',async()=>{
 const extra=await run([{...base,scopes:['account']}])
 expect(extra.r.failureReason).toBe('understanding_invalid')
 const negative=await run([{...base,polarity:'negative'}])
 expect(negative.r.blocked.get(1)).toBe('excluded')
})

test('the prompt derives its closed key list and separates catalogue metadata',async()=>{
 const {system}=await run([base])
 for(const key of ['index','text','polarity','owner','service','action','scope','field','confidence','ordinal','ordinals','qualifier','parameters','clarify','counterScope'])
  expect(system).toContain(key)
 expect(system).toContain('مفاتيح القرار المغلقة تمامًا')
 expect(system).not.toContain('مثال قرار عدّاد: {"mode":"tools","decisions":[{"index":1,"text":"<')
})

test('the prompt shows each role only its own catalogue, and its examples run',async()=>{
 for(const role of ['GUEST','STUDENT','ADMIN','SUPERVISOR']){
  const {system}=await run([base],day,role)
  const listed=system.includes('"service":"admin.transactions"')
  const counter=system.split('مثال قرار عدّاد: ')[1]?.split('\n')[0]
  if(listed){
   expect(counter).toBeDefined()
   const parsed=JSON.parse(counter!)
   const back=await runRaw(counter!,parsed.decisions[0].text,role)
   expect(back.r.failureReason).toBeUndefined()
   expect(back.r.fields.get(1)).toBe('paymentsSettledToday')
  } else {
   expect(counter).toBeUndefined()
   expect(system).not.toContain('admin.transactions')
  }
  const action=system.split('مثال قرار إجراء: ')[1]?.split('\n')[0]
  expect(action).toBeDefined()
  const parsed=JSON.parse(action!)
  const back=await runRaw(action!,parsed.decisions[0].text,role)
  expect(back.r.failureReason).toBeUndefined()
  expect(back.r.blocked.get(1)).toBeUndefined()
 }
})

const shape=(r:any)=>({fr:r.failureReason,fields:[...r.fields.entries()],selections:[...r.selections.entries()],
 cd:r.clauseDecisions.map((c:any)=>({text:c.text,blocked:c.blocked,excluded:c.excludedReason,clarified:!!c.clarification}))})
const mixedQuestion='كم عملية دفع مسددة اليوم؟ وبدي أفتح طلبات المقر'
const readClause={index:1,text:'كم عملية دفع مسددة اليوم؟',owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',field:'paymentsSettledToday',counterScope:{topic:'payment',state:'settled',period:'today'}}
const readAliasClause={index:1,text:'كم عملية دفع مسددة اليوم؟',owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',counterScopes:{paymentsSettledToday:['payment','settled','today']}}
const actionWithSection={index:1,text:'بدي أفتح طلبات المقر',owner:'self',scope:'account',polarity:'positive',action:{kind:'open_admin_campus',section:'requests'}}
const actionNoSection={index:1,text:'بدي أفتح طلبات المقر',owner:'self',scope:'account',polarity:'positive',action:{kind:'open_admin_campus'}}
const actionStringAlias={index:1,text:'بدي أفتح طلبات المقر',owner:'self',scope:'account',polarity:'positive',action:'open_admin_campus'}

test('a mixed counter read plus a section action keeps both decisions under the alias',async()=>{
 const canonical=await run([readClause,actionWithSection],mixedQuestion,'ADMIN')
 const alias=await run([readAliasClause,actionWithSection],mixedQuestion,'ADMIN')
 expect(canonical.r.failureReason).toBeUndefined()
 expect(canonical.r.fields.get(1)).toBe('paymentsSettledToday')
 expect(canonical.r.selections.get(1)).toBe('admin.transactions')
 expect(canonical.r.blocked.size).toBe(0)
 expect(shape(alias.r)).toEqual(shape(canonical.r))
})

test('the action alias cannot supply a section the canonical form had to name',async()=>{
 const withSection=await run([readClause,actionWithSection],mixedQuestion,'ADMIN')
 const noSection=await run([readClause,actionNoSection],mixedQuestion,'ADMIN')
 const alias=await run([readClause,actionStringAlias],mixedQuestion,'ADMIN')
 expect(noSection.r.clauseDecisions[1].blocked).toBe('clarify')
 expect(shape(alias.r)).toEqual(shape(noSection.r))
 expect(shape(alias.r)).not.toEqual(shape(withSection.r))
})

test('a negated action does not take the authorized read with it',async()=>{
 const negated=await run([readClause,{...actionWithSection,polarity:'negative'}],mixedQuestion,'ADMIN')
 expect(negated.r.fields.get(1)).toBe('paymentsSettledToday')
 expect(negated.r.clauseDecisions[1].excludedReason).toBe('refusal')
})

test('an alias conflict rejects the whole turn and yields no read',async()=>{
 const conflict=await run([{index:1,text:'كم عملية دفع مسددة اليوم؟',owner:'self',scope:'account',polarity:'positive',service:'admin.transactions',fields:'paymentsSettledToday',counterScopes:{paymentsSettledToday:['payment','settled','today']}},actionWithSection],mixedQuestion,'ADMIN')
 expect(conflict.r.failureReason).toBe('understanding_invalid')
 expect(conflict.r.selections.size).toBe(0)
 expect(conflict.r.fields.size).toBe(0)
})

test('a programme action keeps its reference requirement through the alias',async()=>{
 const q='بدي أقدم على برنامج الهندسة'
 const mk=(action:unknown)=>JSON.stringify({mode:'tools',decisions:[{index:1,text:q,owner:'self',scope:'programme',polarity:'positive',action}]})
 const named=await runRaw(mk({kind:'apply_program',programmeRef:'named'}),q,'STUDENT')
 const missing=await runRaw(mk({kind:'apply_program'}),q,'STUDENT')
 const alias=await runRaw(mk('apply_program'),q,'STUDENT')
 expect(shape(alias.r)).toEqual(shape(missing.r))
 expect(shape(missing.r)).toEqual(shape(named.r))
 expect(named.r.failureReason).toBe('understanding_invalid')
})
