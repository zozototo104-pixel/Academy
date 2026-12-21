import { expect, test } from 'bun:test'

// M-STAFF vertical slice: semantic plan -> allowlisted tools -> typed facts
// -> AI composition. Examples are tests, never answer templates.
test('exam follow-up plans tools, honours ordinal and invoice negation, composes typed facts in logical order', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const sent=[]
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++; sent.push(JSON.stringify(opts))
      if(calls===1) return JSON.stringify({tools:[
        {name:'exams.list'},{name:'exams.attempts',ordinal:2},{name:'exams.appeal_eligibility',ordinal:2},
        {name:'finance.invoices'},{name:'admin.delete_everything'}],excluded:['finance']})
      const tokens=[...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m=>m[0])
      // Logical reorder + punctuation change must not be rejected.
      return 'الثاني مقفل لهذا السبب: '+tokens[1]+'؛ والمحاولات: '+tokens[0]+'. والالتماس: '+tokens[2]+'!'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const executed=[]
    const out=await composeCampusReply(
      {desk:'exams-appeals',question:'الثاني ليش مقفل؟ وكيف ألتمس؟ ما بدي الفواتير'},
      {desk:'exams-appeals',intent:'appeal',actions:[],answer:'نص جاهز لا يجب أن يظهر'},
      'كم محاولة عندي؟',
      {history:['امتحاناتي','كم محاولة عندي؟'],
       toolExecutor:async plan=>{executed.push(plan);return [
         {type:'exam_attempts',value:'المحاولة المتبقية واحدة',source:'exam-record',ref:'exam-2'},
         {type:'exam_lock_reason',value:'ينتظر اعتماد نتيجة الفصل الأول',source:'exam-record',ref:'exam-2'},
         {type:'appeal_eligibility',value:'الالتماس متاح من بطاقة الامتحان',source:'appeal-record',ref:'exam-2'},
         {type:'invoice',value:'فاتورة سرية 999',source:'finance',ref:'inv-1'},
       ]}})
    assert.equal(out.source,'ai')
    assert.match(out.answer,/المحاولة المتبقية واحدة/)
    assert.match(out.answer,/ينتظر اعتماد نتيجة الفصل الأول/)
    assert.doesNotMatch(out.answer,/نص جاهز|فاتورة سرية|999/)
    assert.deepEqual(executed[0].tools.map(t=>t.name),['exams.list','exams.attempts','exams.appeal_eligibility'])
    assert.equal(executed[0].tools[1].ordinal,2)
    assert.doesNotMatch(sent.join('\\n'),/الثاني ليش مقفل|فاتورة سرية|999|نص جاهز/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('invented value in generated prose is rejected and emergency is not labelled ai', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    let calls=0
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async()=>{
      calls++
      if(calls===1) return JSON.stringify({tools:[{name:'exams.attempts'}],excluded:[]})
      return 'عندك 9 محاولات {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const out=await composeCampusReply({desk:'exams-appeals',question:'كم محاولة؟'},
      {desk:'exams-appeals',intent:'attempts',actions:[],answer:'جاهز'},undefined,
      {toolExecutor:async()=>[{type:'exam_attempts',value:'المتبقي محاولة واحدة',source:'exam-record'}]})
    assert.equal(out.source,'records')
    assert.doesNotMatch(out.answer,/9 محاولات/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('dialects, typos, library explanation and one deadline share the semantic path', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const plans=[]; const deadlines=[]
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      deadlines.push(opts.deadlineMs)
      if(opts.system.includes('مخطط دلالي')){
        plans.push(opts.history[0].text)
        return JSON.stringify({tools:[{name:'library.explain'}],excluded:[]})
      }
      return 'الشرح من المقطع المصرح: {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const deadlineMs=Date.now()+45000
    const phrases=['شو علي؟','وين وصلت؟','ليش ما فتح؟','بقدر أخلص هالفصل؟','شو مانع تخرجي؟',
      'الدكتور رد؟','دفعت ومش شايف شي تغير','خلصت كل شي ليش ما طلعت الشهادة؟',
      'ما بدي فواتير بدي امتحاناتي بس','اشرحلي المصطلح ده من الكتاب']
    for(const question of phrases){
      const out=await composeCampusReply({desk:'research',question},
        {desk:'research',intent:'research',actions:[],answer:'جاهز'},undefined,
        {deadlineMs,toolExecutor:async()=>[{type:'library_excerpt',value:'تعريف مصرح من صفحة محددة',source:'library'}]})
      assert.equal(out.source,'ai',question)
    }
    assert.equal(plans.length,phrases.length)
    assert.ok(deadlines.every(d=>d===deadlineMs))
    assert.doesNotMatch(plans.join('\\n'),/شو مانع تخرجي|الدكتور رد|تعريف مصرح/)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
