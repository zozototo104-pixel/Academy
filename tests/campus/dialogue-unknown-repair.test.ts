import {describe,expect,test} from 'bun:test'
import {selectCampusSharedUnderstanding,type CampusSharedComplete} from '@/lib/campus-shared-understanding'

const response=(decisions:unknown[])=>JSON.stringify({mode:'tools',decisions})
const admissions='كم طلب التحاق بانتظار المعالجة؟'
const support='كم تذكرة دعم مفتوحة إلي بحسابي الشخصي؟'

async function choose(q:string,complete:CampusSharedComplete,deadline=Date.now()+10000){
  return selectCampusSharedUnderstanding(
    [{index:1,operationText:q,desk:'admissions'}],'ADMIN',complete,deadline,undefined,{question:q})
}

describe('one bounded re-understanding for an explicitly unknown clause',()=>{
  test('unknown admissions count is re-understood once, same deadline, then reads the closed field',async()=>{
    let calls=0
    const deadline=Date.now()+10000
    const choice=await choose(admissions,async opts=>{
      calls++
      expect(opts.deadlineMs).toBe(deadline)
      const payload=JSON.parse(opts.history[0].text)
      if(calls===2){
        expect(payload.clauses).toEqual([{index:1,text:admissions,unresolved:true}])
        expect(opts.system).toContain('للبند unresolved')
      }
      const raw=response([calls===1
        ? {index:1,text:admissions,polarity:'unknown',owner:'unknown'}
        : {index:1,text:admissions,polarity:'positive',owner:'self',
           service:'admin.transactions',scope:'account',field:'pendingAdmissions',counterScope:{topic:'admission_application',state:'pending',period:null}}])
      opts.validate?.(raw);return raw
    },deadline)
    expect(calls).toBe(2)
    expect(choice.selections.get(1)).toBe('admin.transactions')
    expect(choice.fields.get(1)).toBe('pendingAdmissions')
    expect(choice.blocked.has(1)).toBe(false)
  })

  test('unknown support aggregate resolves only through a validated repair decision',async()=>{
    let calls=0
    const choice=await choose(support,async opts=>{
      calls++
      const raw=response([calls===1
        ? {index:1,text:support,polarity:'positive',owner:'unknown'}
        : {index:1,text:support,polarity:'positive',owner:'self',
           service:'support.status',scope:'account',qualifier:{kind:'aggregate',category:'all'}}])
      opts.validate?.(raw);return raw
    })
    expect(calls).toBe(2)
    expect(choice.selections.get(1)).toBe('support.status')
  })

  test('staff-wide support count cannot use the account-owner ticket source even after repair',async()=>{
    for(const q of ['كم طلب دعم مفتوح بالمؤسسة؟','عدد تذاكر الدعم عند الموظفين؟','ما عدد طلبات الدعم من الطلاب؟']){
      let calls=0
      const result=await choose(q,async opts=>{
        calls++
        const raw=response([calls===1
          ? {index:1,text:q,polarity:'unknown',owner:'unknown'}
          : {index:1,text:q,polarity:'positive',owner:'self',
            service:'support.status',scope:'account',qualifier:{kind:'aggregate',category:'all'}}])
        opts.validate?.(raw);return raw
      })
      expect(calls).toBe(2)
      expect(result.selections.size).toBe(0)
      expect(result.blocked.get(1)).toBe('clarify')
    }
  })

  test('still unknown after the one pass clarifies; never a third call, never a guessed read',async()=>{
    let calls=0
    const choice=await choose(admissions,async opts=>{
      calls++
      const raw=response([{index:1,text:admissions,polarity:'unknown',owner:'unknown'}])
      opts.validate?.(raw);return raw
    })
    expect(calls).toBe(2)
    expect(choice.blocked.get(1)).toBe('clarify')
    expect(choice.selections.size).toBe(0)
  })

  test('negated and other-person clauses are never reconsidered into a read',async()=>{
    for(const first of [
      {index:1,text:admissions,polarity:'negative',owner:'self'},
      {index:1,text:admissions,polarity:'positive',owner:'other'},
    ]){
      let calls=0
      const choice=await choose(admissions,async opts=>{
        calls++
        const raw=response([first]);opts.validate?.(raw);return raw
      })
      expect(calls).toBe(1)
      expect(choice.blocked.get(1)).toBe('excluded')
      expect(choice.selections.size).toBe(0)
    }
  })

  test('explicit refusal misclassified as unknown is not promoted to a new read',async()=>{
    let calls=0
    const q='ما بدي تعرض بيانات الفواتير'
    const result=await choose(q,async()=>{
      calls++
      return response([calls===1
        ? {index:1,text:q,polarity:'unknown',owner:'unknown'}
        : {index:1,text:q,polarity:'positive',owner:'self',service:'admin.transactions',scope:'account',field:'unpaidInvoices'}])
    })
    expect(calls).toBe(1)
    expect(result.selections.size).toBe(0)
  })

  test('repair returning negative/other excludes; repair inventing a field clarifies',async()=>{
    for(const repaired of [
      {index:1,text:admissions,polarity:'negative',owner:'self'},
      {index:1,text:admissions,polarity:'positive',owner:'other'},
      {index:1,text:admissions,polarity:'positive',owner:'self',
       service:'admin.transactions',scope:'account',field:'inventedField'},
      {index:1,text:admissions,polarity:'positive',owner:'self',
       service:'admin.transactions',scope:'account'},
    ]){
      let calls=0
      const choice=await choose(admissions,async()=>{
        calls++
        // Provider ignoring its validator: canonical validation must hold.
        return response([calls===1
          ? {index:1,text:admissions,polarity:'unknown',owner:'unknown'}
          : repaired])
      })
      expect(calls).toBe(2)
      expect(choice.selections.size).toBe(0)
      expect(choice.blocked.get(1)==='clarify'||choice.blocked.get(1)==='excluded').toBe(true)
    }
  })

  test('no-read review already spent the reconsideration: unsafe or unresolved review never starts a third call',async()=>{
    for(const verdict of [
      {review:'unsafe'},
      {mode:'tools',decisions:[{index:1,text:admissions,polarity:'unknown',owner:'unknown'}]},
    ]){
      let calls=0
      const result=await choose(admissions,async opts=>{
        calls++
        const raw=JSON.stringify(calls===1
          ? {mode:'clarification',reply:'أي طلب تقصد؟'}
          : verdict)
        opts.validate?.(raw);return raw
      })
      expect(calls).toBe(2)
      expect(result.selections.size).toBe(0)
      expect(result.blocked.get(1)).toBe('clarify')
    }
  })

  test('expired deadline: no re-understanding call, unknown clarifies as before',async()=>{
    let calls=0
    const choice=await choose(admissions,async opts=>{
      calls++
      const raw=response([{index:1,text:admissions,polarity:'unknown',owner:'unknown'}])
      opts.validate?.(raw);return raw
    },Date.now()-1)
    expect(calls).toBe(1)
    expect(choice.blocked.get(1)).toBe('clarify')
  })
})
