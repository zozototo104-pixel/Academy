import { expect, test } from 'bun:test'

test('model prose cannot confirm an unverified action, even alongside the correct record', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let claim, calls
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async () => {
      calls++
      return claim + ' {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const query={desk:'finance-scholarships',question:'شو صار بالإثبات؟'}
    const reply={desk:query.desk,intent:'pay',actions:[],answer:'الإثبات قيد المراجعة.'}
    for (claim of ['تم سداد الفاتورة.', 'تـمّ اعتماد الطلب.', 'تم الدفع.', 'فاتورتك مدفوعة.', 'طلبك مقبول.', 'راجع /dashboard']) {
      calls=0
      const out=await composeCampusReply(query,reply)
      assert.equal(out.source,'records',claim)
      assert.equal(calls,2)
      assert.ok(!out.answer.includes(claim))
    }
    claim='آخر تحديث للفواتير'
    reply.answer='تم سداد الفاتورة بقيمة 120 دولار.'
    const out=await composeCampusReply(query,reply)
    assert.equal(out.source,'ai')
    assert.ok(out.answer.includes(reply.answer))
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})

test('same topic retains distinct and compound questions verbatim while record values stay masked', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let prompt
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async options=>{
      prompt=options.history[0].text
      return 'بحسب سجلك {{F1}}'
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    const reply={desk:'finance-scholarships',intent:'pay',actions:[],answer:'قيمة خاصة'}
    for (const [q,amount,time,reason] of [
      ['كم بقي من الفاتورة؟',true,false,false],
      ['متى تستحق الفاتورة؟',false,true,false],
      ['ليش تأخرت الفاتورة؟',false,false,true],
      ['قديش بقي ومتى أدفع الفاتورة؟',true,true,false],
    ]) {
      await composeCampusReply({desk:reply.desk,question:q+' تفاصيل سرية'},reply)
      // AI-first: composition receives the asker's full original
      // question, so amount/time/reason dimensions (incl. compound)
      // are retained in his own words; the authorized record value
      // itself stays behind its masked token.
      assert.ok(prompt.includes(q+' تفاصيل سرية'),q)
      assert.equal(/كم بقي|قديش بقي/.test(prompt),amount)
      assert.equal(/متى تستحق|متى أدفع/.test(prompt),time)
      assert.equal(prompt.includes('ليش تأخرت'),reason)
      assert.doesNotMatch(prompt,/قيمة خاصة/)
      assert.match(prompt,/\{\{F1\}\}/)
    }
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
