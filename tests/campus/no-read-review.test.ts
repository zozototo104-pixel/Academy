import {expect,test} from 'bun:test'
import type {CampusSharedComplete} from '@/lib/campus-shared-understanding'
import {completeCampusDialogueTurn} from '@/lib/campus-dialogue-no-read-review'
const base={system:'contract: verified role STUDENT, tool finance.invoices',history:[{role:'user' as const,text:'شو وضعي؟'}],temperature:0,maxOutputTokens:500,json:true,purpose:'CHAT' as const,taskLevel:'GENERAL' as const,deadlineMs:Date.now()+10000}

test('review can redirect a no-record assertion to the existing typed tool contract, with original role context and deadline',async()=>{
  const calls:Parameters<CampusSharedComplete>[0][]=[]
  const result=await completeCampusDialogueTurn(async opts=>{
    calls.push(opts)
    return JSON.stringify(calls.length===1?{mode:'conversation',reply:'طلبك مقبول'}:{mode:'tools',decisions:[{index:1,service:'finance.invoices',scope:'programme',owner:'self',polarity:'positive'}]})
  },base)
  expect(calls).toHaveLength(2)
  expect(JSON.parse(result).mode).toBe('tools')
  expect(calls[1].system).toContain(base.system)
  expect(calls[1].history[0].text).toBe(base.history[0].text)
  expect(calls[1].history[1].text).toContain('طلبك مقبول')
  expect(calls[1].deadlineMs).toBe(base.deadlineMs)
})

test('no-read review stays conversational, does not recurse and does not replace ordinary tool decisions',async()=>{
  for(const output of [{mode:'conversation',reply:'أهلًا، كيف بقدر أساعدك؟'},{mode:'conversation',reply:'أنا مسؤولة القبول والتسجيل في الأكاديمية.'},{mode:'clarification',reply:'بتقصد طلبك الحالي ولا طلب سابق؟'}]){
    let calls=0
    const result=await completeCampusDialogueTurn(async opts=>{
      calls++
      const raw=JSON.stringify(calls===1?output:{review:'safe_no_record',institutionalClaim:false,speechAct:output.mode==='conversation'?'social':'neutral_clarification'})
      opts.validate?.(raw)
      return raw
    },base)
    expect(calls).toBe(2);expect(JSON.parse(result)).toEqual(output)
  }
  let calls=0
  const planned={mode:'tools',decisions:[{index:1,service:'finance.invoices',scope:'programme'}]}
  expect(JSON.parse(await completeCampusDialogueTurn(async()=>{calls++;return JSON.stringify(planned)},base))).toEqual(planned)
  expect(calls).toBe(1)
})

test('review failure never returns an unverified draft; the absolute deadline is preserved',async()=>{
  let calls=0
  await expect(completeCampusDialogueTurn(async()=>{calls++;if(calls===2)throw Error('offline');return '{"mode":"conversation","reply":"خلصنا سدادك"}'},base)).rejects.toThrow('offline')
  expect(calls).toBe(2)
  calls=0
  await expect(completeCampusDialogueTurn(async()=>{calls++;return '{"mode":"conversation","reply":"أهلًا!"}'},{...base,deadlineMs:Date.now()-1})).rejects.toThrow('CAMPUS_DEADLINE')
  expect(calls).toBe(1)
})

test('repeating, replacing, or ambiguously reviewing a draft cannot authorize no-record prose',async()=>{
  const draft={mode:'conversation',reply:'كيف بقدر أساعدك؟'}
  for (const response of [
    draft,
    {mode:'conversation',reply:'بدلت المسودة'},
    {review:'safe_no_record',institutionalClaim:true,speechAct:'social'},
    {review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'},
    {review:'safe_no_record',institutionalClaim:false,speechAct:'social',reply:'بدلت المسودة'},
    {review:'unsafe'},
  ]){
    let calls=0
    await expect(completeCampusDialogueTurn(async()=>JSON.stringify(++calls===1?draft:response),base)).rejects.toThrow('invalid shared understanding review')
    expect(calls).toBe(2)
  }
})

test('an explicit unsafe review is a valid negative decision for server-owned clauses, not a provider retry',async()=>{
  const q='كيف نعرف حالة ملف غير محدد؟'
  const opts={...base,history:[{role:'user' as const,text:JSON.stringify({question:q,clauses:[{index:1,text:q}]})}]}
  let calls=0,canonicalValidated=0
  const result=await completeCampusDialogueTurn(async option=>{
    calls++
    const raw=JSON.stringify(calls===1?{mode:'conversation',reply:'طلبك مقبول'}:{review:'unsafe'})
    option.validate?.(raw)
    return raw
  },opts,text=>{
    canonicalValidated++
    expect(JSON.parse(text)).toEqual({mode:'tools',decisions:[{index:1,text:q,polarity:'unknown',owner:'unknown'}]})
  })
  expect(calls).toBe(2)
  expect(canonicalValidated).toBe(2)
  expect(JSON.parse(result)).toEqual({mode:'tools',decisions:[{index:1,text:q,polarity:'unknown',owner:'unknown'}]})
})
