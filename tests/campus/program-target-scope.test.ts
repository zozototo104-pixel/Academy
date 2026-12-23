import { expect,test } from 'bun:test'
import {campusProgramReferences} from '../../src/lib/campus-program-targets'

test('a private record cannot silently use a different selected programme, and public targets are independent',()=>{
  const p=Bun.spawnSync([process.execPath,'-e',String.raw`
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    const programs=[{id:'p1',title:'القيادة الإدارية',state:'active'},
      {id:'p2',title:'إدارة المشاريع',state:'active'}, {id:'p3',title:'إدارة الجودة',state:'active'}]
    const cards=programs.flatMap((p,i)=>[
      {desk:'admissions-officer',programId:p.id,title:p.title,label:'فتح طلب الالتحاق',href:'/apply?program='+p.id,detail:'برنامج منشور'},
      ...(i<2?[{desk:'finance-scholarships',programId:p.id,title:i?'عرض مشاريع منشور':'عرض قيادة منشور',label:'مراجعة المنحة',href:'/apply?program='+p.id,detail:p.title+' · عرض متاح'}]:[]),
    ])
    cards.push({desk:'admissions-officer',programId:'p4',title:'علوم الحاسوب',label:'فتح طلب الالتحاق',href:'/apply?program=p4',detail:'برنامج منشور'})
    const context={role:'STUDENT',name:'QA',programs,cards,grantStatus:'verified'}
    let reads=0,calls=0
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_r,q,prev)=>{
      const {answerCampusQuestion}=await import('./src/lib/campus-talk')
      return {context,reply:answerCampusQuestion(q,context,prev)}
    }}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async programId=>{
      reads++;return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'QA',programId,purpose:'TUITION',paymentStatus:'UNPAID',proofStatus:null,amountCents:programId==='p1'?12300:45600,currency:'USD',refundStatus:null}]}
    }}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      calls++;const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);return 'من المصدر '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,programId='p1')=>{const res=await POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',question,programId})}));assert.equal(res.status,200);return res.json()}
    for(const question of ['كم قيمة فاتورتي في إدارة المشاريع؟','كم فاتورتي في القيادة الإدارية وكم فاتورتي في إدارة المشاريع؟','كم فاتورتي في علوم الحاسوب؟','كم فاتورتي في برنامج إدارة المشاريع الرقمية؟','كم فاتورتي في إدارة المشاريع الرقمية؟','كم فاتورتي في البرنامج الثاني؟','كم فاتورتي لبرنامج المحاسبة؟','شو كشف علاماتي في برنامج البرمجة؟','شو تقدمي في برنامج القيادة الرقمية؟']){
      reads=0;calls=0;const out=await ask(question)
      assert.equal(out.outcome,'clarify',out.answer);assert.equal(reads,0);assert.equal(calls,0)
      assert.doesNotMatch(out.answer,/123|456/)
    }
    reads=0;calls=0
    const notSelected=await ask('كم فاتورتي في إدارة المشاريع؟',null)
    assert.equal(notSelected.outcome,'clarify');assert.equal(reads,0);assert.equal(calls,0)
    const matched=await ask('كم قيمة فاتورتي في إدارة المشاريع؟','p2')
    assert.equal(matched.source,'ai');assert.match(matched.answer,/456\.00/);assert.doesNotMatch(matched.answer,/123/)
    const selected=await ask('كم فاتورتي في البرنامج الحالي؟','p2')
    assert.match(selected.answer,/456\.00/)
    const unknownPublic=await ask('شو عروض المنح في برنامج إدارة المشاريع الرقمية؟')
    assert.equal(unknownPublic.outcome,'clarify',unknownPublic.answer)
    assert.doesNotMatch(unknownPublic.answer,/عرض قيادة|عرض مشاريع/)
    const partial=await ask('شو عروض المنح في برنامج القيادة الإدارية وعروض المنح في برنامج المحاسبة؟')
    assert.match(partial.answer,/عرض قيادة منشور/)
    assert.doesNotMatch(partial.answer,/عرض مشاريع منشور/)
    assert.ok(partial.parts?.some(p=>p.outcome==='clarify'),JSON.stringify(partial))
    const publicResult=await ask('شو عروض المنح في القيادة الإدارية وعروض المنح في إدارة المشاريع؟')
    assert.equal(publicResult.source,'ai');assert.match(publicResult.answer,/عرض قيادة منشور/);assert.match(publicResult.answer,/عرض مشاريع منشور/)
    assert.doesNotMatch(publicResult.answer,/456|123|إدارة الجودة/)
    const missing=await ask('شو عروض المنح في القيادة الإدارية وعروض المنح في إدارة الجودة؟')
    assert.equal(missing.source,'ai');assert.match(missing.answer,/عرض قيادة منشور/);assert.match(missing.answer,/لا تظهر منح.*إدارة الجودة/)
    assert.doesNotMatch(missing.answer,/عرض مشاريع منشور/)
    for(let i=0;i<9;i++)cards.push({desk:'finance-scholarships',programId:'p1',title:'عرض قيادة إضافي '+i,label:'مراجعة المنحة',href:'/apply?program=p1',detail:'القيادة الإدارية · متاح'})
    const capped=await ask('شو عروض المنح في القيادة الإدارية وعروض المنح في إدارة المشاريع؟')
    assert.match(capped.answer,/عرض مشاريع منشور/)
    assert.match(capped.answer,/ليست|ليس القائمة كاملة/)

  `],{cwd:process.cwd(),stderr:'pipe'})
  if(p.exitCode)throw new Error(p.stderr.toString())
  expect(p.exitCode).toBe(0)
})

test('programme references preserve complete official labels, explicit ambiguity and selected-default independently',()=>{
  const targets=[{id:'p1',title:'برنامج قيادة'},{id:'p2',title:'التعليم عن بعد'},{id:'p3',title:'إدارة المشاريع'}]
  const ids=(text:string)=>campusProgramReferences(text,targets).map(reference=>reference.kind==='resolved'?reference.targets.map(target=>target.id):'unresolved')
  expect(ids('في برنامج قيادة')).toEqual([['p1']])
  expect(ids('في برنامج قيادة رقمية')).toEqual(['unresolved'])
  expect(ids('في برنامج التعليم عن بعد')).toEqual([['p2']])
  expect(ids('في إدارة المشاريع اليوم')).toEqual([['p3']])
  expect(ids('في إدارة المشاريع والتعليم عن بعد')).toEqual([['p3'],['p2']])
  expect(ids('في البرنامج')).toEqual([])
  expect(ids('في البرنامج الحالي')).toEqual([])
  expect(ids('في البرنامج الثالث')).toEqual(['unresolved'])
  expect(ids('في برنامج غير معروف')).toEqual(['unresolved'])
})
