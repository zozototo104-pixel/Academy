import {describe,expect,test} from 'bun:test'
import {selectCampusSharedUnderstanding,type CampusSharedComplete} from '@/lib/campus-shared-understanding'
import {planCampusDialogueTools} from '@/lib/campus-dialogue-turn'
import type {CampusReadBinding} from '@/lib/campus-read-binding'
import type {CampusContext} from '@/lib/campus-context'

const wrong=(text:string,index=1)=>({index,text,polarity:'positive',owner:'self',service:'support.status',scope:'account',qualifier:{kind:'aggregate',category:'all'}})
const corrected=(text:string,index=1)=>({index,text,polarity:'positive',owner:'public',service:'support.access_help',scope:'public'})
const other=(text:string,index=1)=>({index,text,polarity:'positive',owner:'self',service:'finance.invoices',scope:'programme',parameters:{field:'current_invoice',programmeRef:'only'}})
const response=(decisions:unknown[])=>JSON.stringify({mode:'tools',decisions})
const question='كيف أسترجع كلمة السر للدخول؟'
const binding:CampusReadBinding={role:'STUDENT',actorId:'synthetic',enrolled:[{programId:'p',enrollmentId:'e'}],admissions:[],publicProgramIds:[]}
const ctx:CampusContext={role:'STUDENT',name:null,programs:[{id:'p',title:'التصوير الرقمي',state:'active',study:true,supervisor:null}],cards:[]}

async function choose(q:string,complete:CampusSharedComplete,deadline=Date.now()+10000){
 return selectCampusSharedUnderstanding([{index:1,operationText:q,desk:'reception'}],'STUDENT',complete,deadline,undefined,{question:q})
}
function planned(q:string,choice:Awaited<ReturnType<typeof choose>>){
 const plan=planCampusDialogueTools({desk:'reception',question:q},ctx,binding,Date.now()+10000,undefined,choice)
 if(!plan||plan.overflow)throw Error('no plan')
 const reads=[...plan.invocations.values()].map(i=>({service:i.tool.name,scope:plan.registry.verified(i.operation.scope)?.kind}))
 plan.registry.dispose()
 return reads
}

describe('one bounded semantic repair before clarification; no extra official read',()=>{
 test('wrong source corrected once, same deadline/purpose/role, only corrected public source planned',async()=>{
   let calls=0
   const deadline=Date.now()+10000
   const choice=await choose(question,async opts=>{
     calls++
     expect(opts.deadlineMs).toBe(deadline)
     expect(opts.purpose).toBe('CHAT')
     expect(opts.taskLevel).toBe('GENERAL')
     expect(opts.json).toBe(true)
     const payload=JSON.parse(opts.history[0].text)
     expect(payload.askerRole).toBe('STUDENT')
     expect(payload.question).toBe(question)
     if(calls===2){
       expect(payload.clauses).toEqual([{index:1,text:question,rejectedService:'support.status'}])
       expect(opts.system).toContain('إعادة فهم محدودة واحدة')
     }
     const raw=response([calls===1?wrong(question):corrected(question)])
     opts.validate?.(raw);return raw
   },deadline)
   expect(calls).toBe(2)
   expect(choice.selections.get(1)).toBe('support.access_help')
   expect(planned(question,choice)).toEqual([{service:'support.access_help',scope:'public'}])
 })
 test('repeated wrong semantic proposal clarifies and never retries a third time',async()=>{
   let calls=0
   const choice=await choose(question,async opts=>{
     calls++
     const raw=response([wrong(question)])
     opts.validate?.(raw);return raw
   })
   expect(calls).toBe(2)
   expect(choice.blocked.get(1)).toBe('clarify')
   expect(planned(question,choice)).toEqual([])
 })
 test('correct sibling is preserved; only conflict appears as repair slot',async()=>{
   const good='ما قيمة الفاتورة الحالية؟',q=question+' '+good
   let calls=0
   const choice=await choose(q,async opts=>{
     calls++
     if(calls===1)return response([wrong(question),other(good)])
     const payload=JSON.parse(opts.history[0].text)
     expect(payload.clauses).toEqual([{index:1,text:question,rejectedService:'support.status'}])
     const raw=response([corrected(question)])
     opts.validate?.(raw);return raw
   })
   expect(calls).toBe(2)
   expect(choice.clauseDecisions.map(d=>[d.text,d.service])).toEqual([[question,'support.access_help'],[good,'finance.invoices']])
   expect(planned(q,choice)).toEqual([{service:'support.access_help',scope:'public'},{service:'finance.invoices',scope:'programme'}])
 })
 test('repair output cannot rewrite a sibling or inject an unauthorized service; good original still survives',async()=>{
   const good='ما قيمة الفاتورة الحالية؟',q=question+' '+good
   for(const invalid of [
     response([corrected(good)]),
     response([corrected(question,2)]),
     response([{index:1,text:question,polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',field:'activeStudents'}]),
     JSON.stringify({mode:'conversation',reply:'تم إصلاح حسابك'}),
     response([{index:1,text:question,polarity:'positive',owner:'self',scope:'account',action:'open_extension_request'}]),
   ]){
     let calls=0
     const choice=await choose(q,async opts=>{
       calls++
       if(calls===1)return response([wrong(question),other(good)])
       // Simulate a provider ignoring the optional validator.
       return invalid
     })
     expect(calls).toBe(2)
     expect(choice.clauseDecisions.map(d=>[d.text,d.service??d.blocked])).toEqual([[question,'clarify'],[good,'finance.invoices']])
     expect(planned(q,choice)).toEqual([{service:'finance.invoices',scope:'programme'}])
   }
 })
 test('repair failure or deadline expiry never erases a valid sibling',async()=>{
   const good='ما قيمة الفاتورة الحالية؟',q=question+' '+good
   let calls=0
   const first=await choose(q,async()=>{
     calls++
     if(calls===1)return response([wrong(question),other(good)])
     throw Error('unavailable')
   })
   expect(calls).toBe(2)
   expect(planned(q,first)).toEqual([{service:'finance.invoices',scope:'programme'}])
   calls=0
   const second=await choose(q,async()=>{calls++;return response([wrong(question),other(good)])},Date.now()-1)
   expect(calls).toBe(1)
   expect(second.clauseDecisions.map(d=>d.service??d.blocked)).toEqual(['clarify','finance.invoices'])
 })
 test('two conflicts in a single original index receive distinct repair slots and a repeated error stays isolated',async()=>{
   const a='كيف أستعيد كلمة مرور الحساب؟'
   const b='كيف أبدل الباسورد؟'
   const c='كم فواتيري الحالية؟'
   const q=[a,b,c].join('، ')
   let calls=0
   const choice=await choose(q,async opts=>{
     calls++
     if(calls===1)return response([wrong(a),wrong(b),other(c)])
     const payload=JSON.parse(opts.history[0].text)
     expect(payload.clauses.map((x:{index:number;text:string})=>[x.index,x.text])).toEqual([[1,a],[2,b]])
     // Return in reverse order as the slot mapping is server-owned.
     const raw=response([wrong(b,2),corrected(a,1)])
     opts.validate?.(raw);return raw
   })
   expect(calls).toBe(2)
   expect(choice.clauseDecisions.map(d=>[d.text,d.service??d.blocked])).toEqual([[a,'support.access_help'],[b,'clarify'],[c,'finance.invoices']])
   expect(choice.clauseDecisions.every(d=>d.index===1)).toBe(true)
 })
 test('valid decision or explicit refusal does not cost a second call; unknown gets exactly one re-understanding',async()=>{
   for(const decision of [corrected(question),{index:1,text:question,polarity:'negative',owner:'self',service:'support.status'}]){
     let calls=0
     await choose(question,async()=>{calls++;return response([decision])})
     expect(calls).toBe(1)
   }
   let calls=0
   const choice=await choose(question,async()=>{calls++;return response([{index:1,text:question,polarity:'unknown',owner:'unknown'}])})
   expect(calls).toBe(2)
   expect(choice.blocked.get(1)).toBe('clarify')
 })
})
