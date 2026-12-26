import { expect,test } from 'bun:test'
test('refusing one operation does not exclude a requested sibling reader in the same domain',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>''}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      assert.doesNotMatch(opts.system,/مخطط دلالي/)
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
      return 'الجواب من السجل: '+tokens.join('؛ ')
    }}))
    const {composeCampusReply}=await import('./src/lib/campus-agent')
    for(const [q,wants,banned] of [
      ['بس بدي إعفائي الحالي، بلا عروض المنح','scholarships.status','scholarships.offers'],
      ['ما بدي منحتي الشخصية، شو المنح المفتوحة؟','scholarships.offers','scholarships.status'],
      ['كم قيمة فاتورتي؟ بلا اقساط','finance.invoices','finance.installments'],
      ['ما بدي الفاتورة، كم باقي من التقسيط؟','finance.installments','finance.invoices'],
      ['بدي إعفائي بلا عروض المنح','scholarships.status','scholarships.offers'],
      ['كم فاتورتي بدون اقساط','finance.invoices','finance.installments'],
      ['كم تقدمي بدون الوحدات','program.progress','program.units'],
      ['بدي الوحدات بلا التقدم','program.units','program.progress'],
      ['ما بدي التقسيط بس بدي فاتورتي','finance.invoices','finance.installments'],
    ]){
      let plan
      const result=await composeCampusReply({desk:wants.startsWith('program.')?'academic-supervisor':'finance-scholarships',question:q},
        {desk:'finance-scholarships',intent:'unknown',answer:'',actions:[]},undefined,
        {askerRole:'STUDENT',serverFirst:true,toolExecutor:async p=>{
          plan=p;return [{type:wants==='scholarships.offers'?'scholarship_offer':wants==='scholarships.status'?'scholarship_status':wants==='finance.invoices'?'invoice_status':wants==='finance.installments'?'installment_status':wants==='program.progress'?'program_progress':'program_units',
            source:'official-record',value:'سجل مسموح ومميز'}]
        }})
      assert.ok(plan?.tools.some(t=>t.name===wants),q+' '+JSON.stringify(plan))
      assert.ok(!plan.tools.some(t=>t.name===banned),q+' '+JSON.stringify(plan))
      assert.equal(result.source,'ai',q)
    }
  `],{cwd:process.cwd(),stderr:'pipe'})
  expect({exit:p.exitCode,error:p.stderr.toString()}).toEqual({exit:0,error:''})
})
