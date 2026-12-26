import { expect,test } from 'bun:test'
import { campusRequestPlan } from '../../src/lib/campus-request-plan'

test('public inventory and personal entitlement remain independent when conjunctions and scope phrasing vary',()=>{
  const publicRequests=['أي منح متوفرة عندكم','شو في منح مفتوحة هالفترة','عروض المنح الحالية']
  const personalRequests=['منحتي بتغطي الفصل القادم','شو وضع إعفائي']
  for(const a of publicRequests) for(const b of personalRequests){
    for(const parts of [[a,b],[b,a]]){
      const result=campusRequestPlan(parts.join(' و')+'؟')
      expect(result.complete).toBeTrue()
      expect(result.clauses.map(c=>c.operation)).toEqual(parts[0]===a?['offers','status']:['status','offers'])
    }
  }
})

// A coordinated noun inherits the request, not the other noun's scope.
// Test all sibling operations in both directions, without repeating the
// interrogative; these are source-selection checks, not scripted replies.
test('coordinated record nouns preserve independent operations and order',()=>{
  const pairs = [
    [{noun:'فاتورتي',operation:'invoice'}, {noun:'قسطي',operation:'installments'}],
    [{noun:'تقدمي',operation:'progress'}, {noun:'وحداتي',operation:'units'}],
    [{noun:'إعفائي',operation:'status'}, {noun:'عروض المنح',operation:'offers'}],
  ] as const
  for(const pair of pairs) for(const [left,right] of [pair,[pair[1],pair[0]]]){
    for(const prefix of ['شو','بدي أعرف']){
      const result=campusRequestPlan(`${prefix} ${left.noun} و${right.noun}؟`)
      expect(result.clauses.map(c=>c.operation)).toEqual([left.operation,right.operation])
      expect(result.complete).toBeTrue()
    }
  }
})

test('coordinated siblings reach both official readers before the one AI call',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++
      assert.doesNotMatch(opts.system,/مخطط دلالي/)
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
      return 'من السجل: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const pairs=[
      [{noun:'فاتورتي',tool:'finance.invoices',type:'invoice_status',value:'حقيقة فاتورة مؤكدة'},
       {noun:'قسطي',tool:'finance.installments',type:'installment_status',value:'حقيقة قسط مؤكدة'}],
      [{noun:'تقدمي',tool:'program.progress',type:'program_progress',value:'حقيقة تقدم مؤكدة'},
       {noun:'وحداتي',tool:'program.units',type:'program_units',value:'حقيقة وحدات مؤكدة'}],
      [{noun:'إعفائي',tool:'scholarships.status',type:'scholarship_status',value:'حقيقة إعفاء مؤكدة'},
       {noun:'عروض المنح',tool:'scholarships.offers',type:'scholarship_offer',value:'حقيقة عرض مؤكدة'}],
    ]
    for(const pair of pairs)for(const [left,right] of [pair,[pair[1],pair[0]]]){
      calls=0;let reads=0
      const question='شو '+left.noun+' و'+right.noun+'؟'
      const desk=left.tool.startsWith('program')?'academic-supervisor':'finance-scholarships'
      const reply=await composeCampusReply({desk,question},{desk,intent:'unknown',answer:'',actions:[]},undefined,{
        serverFirst:true,askerRole:'STUDENT',toolExecutor:async plan=>{
          reads++;assert.equal(calls,0)
          assert.deepEqual(plan.tools.map(t=>t.name),[left.tool,right.tool],question)
          return [left,right].map(item=>({type:item.type,source:'official-record',value:item.value}))
        }})
      assert.equal(calls,1,question);assert.equal(reads,1,question);assert.equal(reply.source,'ai',question)
      assert.ok(reply.answer.includes(left.value)&&reply.answer.includes(right.value),question)
    }
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect({exit:result.exitCode,error:result.stderr.toString()}).toEqual({exit:0,error:''})
})
