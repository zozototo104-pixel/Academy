import {expect,test} from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
import { planCampusDialogueTools } from '@/lib/campus-dialogue-turn'
import type { CampusContext } from '@/lib/campus-context'
import type { CampusReadBinding } from '@/lib/campus-read-binding'
const context:CampusContext={role:'STUDENT',name:'PRIVATE',programs:[{id:'p',title:'برنامج مثال',supervisor:null}],cards:[]}
const binding:CampusReadBinding={actorId:'u',role:'STUDENT',enrolled:[{programId:'p',enrollmentId:'enr'}],admissions:[],publicProgramIds:[]}
const choose=(question:string,result:unknown)=>selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'STUDENT',async()=>JSON.stringify(result),undefined,undefined,{question})
test('natural greeting and model-authored clarification carry no authorized tool',async()=>{
  for(const output of [{mode:'conversation',reply:'يا هلا، كيف بقدر أساعدك؟'},{mode:'clarification',reply:'بتقصد برنامج معيّن ولا حسابك كله؟'}] as const){
    let calls=0
    const question='حياك، بدي احكي معك شوي'
    const turn=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'STUDENT',async opts=>{
      const raw=JSON.stringify(++calls===1?output:{review:'safe_no_record',institutionalClaim:false,speechAct:output.mode==='conversation'?'social':'neutral_clarification'})
      opts.validate?.(raw)
      return raw
    },undefined,undefined,{question})
    expect(calls).toBe(2)
    expect(turn.mode).toBe(output.mode);expect(turn.reply).toBe(output.reply);expect(turn.selections.size).toBe(0)
  }
  for(const output of [{mode:'conversation',reply:'تم اعتماد طلبك'},{mode:'conversation',reply:'رصيدك ١٢٣'},{mode:'conversation',reply:'https://example.test'},{mode:'conversation',reply:'مرحبا',decisions:[]},{mode:'clarification',reply:'تم اعتماد طلبك'}]){
    const turn=await choose('حياك',output);expect(turn.reply).toBeUndefined();expect(turn.selections.size).toBe(0)
  }
})
test('model chooses a new paraphrase without deterministic topic recognition; registry owns account scope',async()=>{
  const question='شو اللي لازم أرتب أموري عشانه هسا؟'
  const turn=await choose(question,{mode:'tools',decisions:[{index:1,text:'paraphrase of the current question',polarity:'positive',owner:'self',service:'today.tasks',scope:'account'}]})
  expect(turn.mode).toBe('tools')
  const plan=planCampusDialogueTools({desk:'reception',question},context,binding,Date.now()+10000,undefined,turn)
  expect(plan?.overflow).toBe(false)
  if(!plan||plan.overflow)throw Error('missing plan')
  expect(plan.clauses[0].operations.map(o=>o.tool)).toEqual(['today.tasks'])
  expect(plan.registry.verified(plan.clauses[0].operations[0].scope)?.actorId).toBe('u')
  plan.registry.dispose()
})
test('model cannot use unauthorized role, foreign owner or overlapping clause to mint a read',async()=>{
  const question='هات اللي عندك'
  for(const decision of [{index:1,text:question,polarity:'positive',owner:'self',service:'admin.transactions'},{index:1,text:question,polarity:'positive',owner:'other',service:'finance.invoices'}]){
    const turn=await choose(question,{mode:'tools',decisions:[decision]});expect(turn.selections.size).toBe(0)
  }
  const turn=await choose(question,{mode:'tools',decisions:[{index:1,text:question,polarity:'positive',owner:'self',service:'today.tasks',scope:'account'},{index:1,text:'هات',polarity:'positive',owner:'self',service:'account.context',scope:'account',parameters:{focus:'identity'}}]})
  expect(planCampusDialogueTools({desk:'reception',question},context,binding,Date.now()+10000,undefined,turn)).toBeUndefined()
})

test('public account context is model-selectable without a private scope', async()=>{
  const question='مين أنا هون؟'
  const read=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'GUEST',async()=>JSON.stringify({mode:'tools',decisions:[{index:1,polarity:'positive',owner:'public',service:'account.context',scope:'public',parameters:{focus:'identity'}}]}))
  expect(read.selections.get(1)).toBe('account.context')
  const plan=planCampusDialogueTools({desk:'reception',question},{role:'GUEST',name:null,programs:[],cards:[]},{actorId:null,role:'GUEST',enrolled:[],admissions:[],publicProgramIds:[]},Date.now()+10000,undefined,read)
  if(!plan||plan.overflow)throw Error('missing public plan')
  expect(plan.registry.verified(plan.clauses[0].operations[0].scope)?.kind).toBe('public');plan.registry.dispose()
})

test('router validation rejects malformed nested model structures before successful completion',async()=>{
  const question='شو اللي علي اليوم؟'
  const valid={index:1,polarity:'positive',owner:'self',service:'today.tasks',scope:'account'}
  for (const envelope of [{mode:'unrecognized',decisions:[valid]},{mode:'tools',decisions:[]},{mode:'tools',decisions:[null]},
    {mode:'tools',decisions:[{...valid,index:2}]},{mode:'tools',decisions:[{...valid,service:'admin.transactions'}]},
    {mode:'tools',decisions:[{...valid,scope:'public'}]},{mode:'tools',decisions:[{...valid,actorId:'forged'}]}]){
    let rejected=false
    const turn=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'STUDENT',async opts=>{
      const raw=JSON.stringify(envelope)
      expect(()=>opts.validate?.(raw)).toThrow();rejected=true
      throw Error('invalid shared understanding')
    })
    expect(rejected).toBe(true);expect(turn.selections.size).toBe(0)
  }
})

test('no-read final validation rejects digitless unsupported acceptance, payment, academic start, balance and status claims',async()=>{
  const claims=['طلبك مقبول','خلصنا سدادك','دراستك بدأت مبارح','ما في عليك مستحقات','فاتورتك مدفوعة','شهادتك جاهزة','رصيدك صفر','أنت طالب نشط']
  for(const reply of claims){
    let calls=0
    let pass2Rejected=false
    const question='حياك'
    const turn=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'STUDENT',async opts=>{
      calls++
      const raw=JSON.stringify({mode:'conversation',reply})
      if(calls===1){
        expect(()=>opts.validate?.(raw)).not.toThrow()
        return raw
      }
      expect(opts.system).toContain('مراجعة دلالية')
      expect(()=>opts.validate?.(raw)).toThrow()
      pass2Rejected=true
      return raw
    })
    expect(calls).toBe(2)
    expect(pass2Rejected).toBe(true)
    expect(turn.reply).toBeUndefined()
    expect(turn.selections.size).toBe(0)
  }
})

test('no-record draft that asserts an unsupported account fact can be repaired into an official tool request',async()=>{
  for(const [reply,service] of [['طلبك مقبول','admissions.status'],['خلصنا سدادك','finance.invoices'],['دراستك بدأت مبارح','account.context'],['ما في عليك مستحقات','finance.invoices']]){
    let calls=0
    const question='بدي أعرف الحقيقة من سجلي'
    const turn=await selectCampusSharedUnderstanding([{index:1,operationText:question,desk:'reception'}],'STUDENT',async opts=>{
      calls++
      if(calls===1)return JSON.stringify({mode:'conversation',reply})
      expect(opts.system).toContain('مراجعة دلالية')
      const parameters=service==='finance.invoices'?{field:'payment_status',programmeRef:'only'}:service==='admissions.status'?{field:'status',programmeRef:'only'}:{focus:'study_state',programmeRef:'only'}
      return JSON.stringify({mode:'tools',decisions:[{index:1,service,scope:'programme',owner:'self',polarity:'positive',parameters}]})
    })
    expect(calls).toBe(2);expect(turn.mode).toBe('tools');expect(turn.reply).toBeUndefined();expect(turn.selections.size).toBe(1)
  }
})
