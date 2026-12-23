import { expect, test } from 'bun:test'

test('the common request plan orders requested sources, scopes refusal and inherits only a clear topic', () => {
  const child=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const plans=[], semantic=[]
    let noisy=false
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async({system,history})=>{
      if(system.includes('مخطط دلالي')){
        semantic.push(history[0].text)
        return noisy ? JSON.stringify({tools:[{name:'programs.catalog'},{name:'finance.invoices'}],excluded:[]}) : 'planner down'
      }
      return 'من سجلك: '+[...history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    async function ask(question,previous){
      plans.length=0
      const out=await composeCampusReply({desk:'reception',question},
        {desk:'reception',intent:'unknown',answer:'ما طابقت سؤالك',actions:[]},previous,{
          askerRole:'STUDENT',toolExecutor:async plan=>{
            const tools=plan.tools.map(x=>x.name)
            plans.push(tools)
            return [
              ...(tools.includes('admissions.status')?[{type:'admission_status',source:'official-admission',value:'سجل القبول: وثيقة تحتاج تحديث'}]:[]),
              ...(tools.includes('support.status')?[{type:'support_status',source:'official-support',value:'سجل الدعم: طلب قيد المعالجة'}]:[]),
              ...(tools.includes('scholarships.offers')?[{type:'scholarship_offer',source:'official-scholarships',value:'منح عامة منشورة'}]:[]),
              ...(tools.includes('finance.invoices')?[{type:'invoice_status',source:'official-finance',value:'السجل المالي: مبلغ الفاتورة'}]:[]),
              ...(tools.includes('support.access_help')?[{type:'support_access_help',source:'official-support',value:'إجراء استعادة كلمة المرور'}]:[]),
              ...(tools.includes('admissions.application_help')?[{type:'admission_help',source:'official-admission',value:'خطوات تقديم الطلب'}]:[]),
              ...(tools.includes('program.progress')?[{type:'program_progress',source:'official-program',value:'سجل خطة الدراسة'}]:[]),
              ...(tools.includes('lectures.schedule')?[{type:'lecture_schedule',source:'official-lectures',value:'سجل موعد المحاضرة'}]:[]),
            ]
          }
        })
      return out.answer
    }
    for (const question of ['الورق تبعي كامل ولا في شي بدو تبديل؟','وثائقي ناقصة؟']){
      assert.match(await ask(question),/سجل القبول/)
      assert.deepEqual(plans,[['admissions.status']])
    }
    const ticket='التذكرة اللي فتحتها مبارح شو صار فيها؟'
    for (const q of [ticket,'وين وصل طلب الدعم تبعي؟']){
      assert.match(await ask(q),/سجل الدعم/)
      assert.deepEqual(plans,[['support.status']])
    }
    assert.match(await ask('شو صار فيها؟',ticket),/سجل الدعم/)
    assert.deepEqual(plans,[['support.status']])
    noisy=true
    const pair=await ask('التذكرة اللي فتحتها مبارح شو صار فيها؟ وبالنسبة لقبولي، وثائقي ناقصة؟')
    assert.deepEqual(plans,[['support.status','admissions.status']])
    assert.match(pair,/سجل الدعم.*سجل القبول/)
    await ask('وثائقي ناقصة وهل عندي امتحان؟')
    assert.ok(plans.flat().includes('exams.list'),'a recognized clause must not hide another requested domain')
    const refused=await ask('مش الفاتورة، بدي أعرف المنح المتاحة')
    assert.deepEqual(plans,[['scholarships.offers']])
    assert.match(refused,/منح عامة/)
    const helpAndBill=await ask('نسيت كلمة المرور وكم قيمة فاتورتي؟')
    assert.deepEqual(plans,[['support.access_help','finance.invoices']])
    assert.match(helpAndBill,/استعادة كلمة المرور.*مبلغ الفاتورة/)
    const offerAndApply=await ask('شو المنح المتاحة وكيف أسجل؟')
    assert.deepEqual(plans,[['scholarships.offers','admissions.application_help']])
    assert.match(offerAndApply,/منح عامة.*خطوات تقديم الطلب/)
    const billAndLecture=await ask('كم قيمة الفاتورة ومتى محاضرتي؟')
    assert.deepEqual(plans,[['finance.invoices','lectures.schedule']])
    assert.match(billAndLecture,/مبلغ الفاتورة.*موعد المحاضرة/)
    // Different clause orders must bind the very same readers even with
    // a provider plan containing unrelated catalog data.
    for (const [q, expected] of [
      ['فاتورتي كم وامتى محاضرتي؟',['finance.invoices','lectures.schedule']],
      ['امتى محاضرتي وفاتورتي كم؟',['lectures.schedule','finance.invoices']],
      ['نسيت كلمة المرور وفاتورتي كم؟',['support.access_help','finance.invoices']],
      ['فاتورتي كم ونسيت كلمة المرور؟',['finance.invoices','support.access_help']],
    ]) {
      const answer=await ask(q)
      assert.deepEqual(plans,[expected])
      assert.match(answer,/مبلغ الفاتورة/)
      assert.match(answer,expected.some(t=>t==='lectures.schedule')?/موعد المحاضرة/:/استعادة كلمة المرور/)
    }
    const study=await ask('كم باقي من خطة الدراسة؟')
    assert.deepEqual(plans,[['program.progress']])
    assert.match(study,/خطة الدراسة/)
    assert.doesNotMatch(semantic.join(' '),/التذكرة اللي فتحتها|الورق تبعي/)
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(child.exitCode) throw Error(child.stderr.toString())
  expect(child.exitCode).toBe(0)
})
