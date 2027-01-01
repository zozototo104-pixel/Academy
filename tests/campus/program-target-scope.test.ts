import { expect,test } from 'bun:test'
import {campusProgramReferences} from '../../src/lib/campus-program-targets'
import {resolveCampusStudentProgrammeScope} from '../../src/lib/campus-dialogue-programme-scope'

test('a private record uses only its explicitly named bound programme, and public targets are independent',()=>{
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
    let reads=0,calls=0,grantReads=0,revokeGrantDuringComposition=false,failGrantDuringComposition=false,catalogOpen=true,closeCatalogDuringComposition=false,catalogReads=0
    mock.module('next/server',()=>({NextRequest:Request,NextResponse:Response}))
    mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
    mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[]}),countCampus:async()=>{}}))
    mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async(_r,q,prev)=>{
      const {answerCampusQuestion}=await import('./src/lib/campus-talk')
      return {context,reply:answerCampusQuestion(q,context,prev)}
    }}))
    mock.module('@/lib/auth',()=>{const user={id:'student-qa',role:'STUDENT',status:'ACTIVE',
      email:'student@example.test',emailVerifiedAt:new Date()}
      return {getSessionUserForStatus:async()=>user,getCurrentUser:async()=>user}})
    mock.module('@/lib/campus-access',()=>({accessUser:async()=>({id:'student-qa',role:'STUDENT',status:'ACTIVE'}),
      libraryAllowedForUser:async()=>true}))
    mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
      assert.equal(user.id,'student-qa');assert.ok(services.length>0)
      if(services.includes('scholarships.offers'))grantReads++
      return {context:{...context,programs:programs.map(pr=>({...pr,study:true,supervisor:null})),staffFacts:{}},
        binding:{actorId:'student-qa',role:'STUDENT',publicProgramIds:['p1','p2','p3','p4'],
          enrolled:programs.map(pr=>({programId:pr.id,enrollmentId:'e-'+pr.id})),
          admissions:programs.map(pr=>({programId:pr.id,admissionId:'a-'+pr.id})),certificates:[]},
        minimalBinding:true}}}))
    mock.module('@/lib/campus-catalog-facts',()=>({readCampusCatalogFacts:async options=>{
      catalogReads++
      assert.equal(options.focusProgramId,'p1')
      return {status:'ok',truncated:false,programs:catalogOpen?[{title:'القيادة الإدارية',category:'DIPLOMA',publishedPriceUsd:100}]:[]}
    }}))
    mock.module('@/lib/campus-finance-facts',()=>({readCampusFinanceFacts:async programId=>{
      reads++;return {status:'ok',scope:'program',truncated:false,invoices:[{invoiceNo:'QA',programId,purpose:'TUITION',paymentStatus:'UNPAID',proofStatus:null,amountCents:programId==='p1'?12300:45600,currency:'USD',refundStatus:null}]}
    }}))
    mock.module('@/lib/platform-agent',()=>({buildCampusPublicKnowledge:async()=>'',buildPlatformAgentSystem:()=>'نظام'}))
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      if(opts.system.includes('عقل فهم واحد')){
        const input=JSON.parse(opts.history[0].text),q=input.question
        const d=(text,service,owner='self')=>({index:1,text,polarity:'positive',owner,service,confidence:0.95})
        let decisions
        if(q.includes('عروض المنح')){
          const parts=q.split(' وعروض المنح ')
          decisions=parts.map((part,i)=>d(i===0?part:'عروض المنح '+part,'scholarships.offers','public'))
        }else if(q.includes('الرسوم المنشورة'))decisions=[{...d(q,'programs.catalog','public'),parameters:{aspect:'fees',searchTitles:['القيادة الإدارية']}}]
        else if(q.includes('كشف علاماتي'))decisions=[d(q,'academic-record.transcript')]
        else if(q.includes('تقدمي'))decisions=[d(q,'program.progress')]
        else{
          const parts=q.split(' وكم فاتورتي ')
          decisions=parts.map((part,i)=>({...d(i===0?part:'كم فاتورتي '+part,'finance.invoices'),parameters:{field:'current_invoice',programmeRef:part.includes('البرنامج الحالي')?'selected':'named'}}))
        }
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions})
      }
      calls++
      if(revokeGrantDuringComposition){
        revokeGrantDuringComposition=false
        const index=cards.findIndex(card=>card.programId==='p1'&&card.label==='مراجعة المنحة')
        if(index>=0)cards.splice(index,1)
      }
      if(failGrantDuringComposition){failGrantDuringComposition=false;context.grantStatus='unverified'}
      if(closeCatalogDuringComposition){closeCatalogDuringComposition=false;catalogOpen=false}
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      if(frames.length)return JSON.stringify({nonce:frames[0][2],parts:frames.map(f=>({index:Number(f[3]),
        text:'من المصدر '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join('؛ ')}))})
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]);return 'من المصدر '+tokens.join('؛ ')
    }}))
    const {POST}=await import('./src/app/api/campus/talk/route')
    const ask=async(question,programId='p1')=>{const res=await POST(new Request('https://campus.invalid/api/campus/talk',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'finance-scholarships',question,programId})}));assert.equal(res.status,200);return res.json()}
    // An explicitly named bound programme is its own target even when
    // another programme is selected; it never silently reads the
    // selected programme's record instead.
    reads=0;calls=0
    const named=await ask('كم قيمة فاتورتي في إدارة المشاريع؟')
    assert.equal(named.source,'ai');assert.match(named.answer,/456\.00/);assert.doesNotMatch(named.answer,/123/)
    assert.equal(reads,3);assert.equal(calls,1)
    const bothNamed=await ask('كم فاتورتي في القيادة الإدارية وكم فاتورتي في إدارة المشاريع؟')
    assert.deepEqual(bothNamed.parts.map(part=>part.outcome),['answer','answer'])
    assert.match(bothNamed.parts[0].answer,/123\.00/);assert.doesNotMatch(bothNamed.parts[0].answer,/456/)
    assert.match(bothNamed.parts[1].answer,/456\.00/);assert.doesNotMatch(bothNamed.parts[1].answer,/123/)
    reads=0;calls=0
    const notEnrolled=await ask('كم فاتورتي في علوم الحاسوب؟')
    assert.equal(notEnrolled.outcome,'denied',notEnrolled.answer);assert.equal(reads,0);assert.equal(calls,0)
    assert.doesNotMatch(notEnrolled.answer,/123|456/)
    for(const question of ['كم فاتورتي في برنامج إدارة المشاريع الرقمية؟','كم فاتورتي في إدارة المشاريع الرقمية؟','كم فاتورتي في البرنامج الثاني؟','كم فاتورتي لبرنامج المحاسبة؟','شو كشف علاماتي في برنامج البرمجة؟','شو تقدمي في برنامج القيادة الرقمية؟']){
      reads=0;calls=0;const out=await ask(question)
      assert.equal(out.outcome,'clarify',out.answer);assert.equal(reads,0);assert.equal(calls,0)
      assert.doesNotMatch(out.answer,/123|456/)
    }
    reads=0;calls=0
    const notSelected=await ask('كم فاتورتي في إدارة المشاريع؟',null)
    assert.equal(notSelected.source,'ai');assert.match(notSelected.answer,/456\.00/)
    assert.doesNotMatch(notSelected.answer,/123/);assert.equal(reads,3);assert.equal(calls,1)
    const matched=await ask('كم قيمة فاتورتي في إدارة المشاريع؟','p2')
    assert.equal(matched.source,'ai');assert.match(matched.answer,/456\.00/);assert.doesNotMatch(matched.answer,/123/)
    const selected=await ask('كم فاتورتي في البرنامج الحالي؟','p2')
    assert.match(selected.answer,/456\.00/)
    const unknownPublic=await ask('شو عروض المنح في برنامج إدارة المشاريع الرقمية؟')
    assert.equal(unknownPublic.outcome,'clarify',unknownPublic.answer)
    assert.doesNotMatch(unknownPublic.answer,/عرض قيادة|عرض مشاريع/)
    const partial=await ask('شو عروض المنح في برنامج المحاسبة وعروض المنح في القيادة الإدارية؟')
    assert.match(partial.answer,/عرض قيادة منشور/)
    assert.doesNotMatch(partial.answer,/عرض مشاريع منشور/)
    assert.ok(partial.parts?.some(p=>p.outcome==='clarify'),JSON.stringify(partial))
    const publicResult=await ask('شو عروض المنح في القيادة الإدارية وعروض المنح في إدارة المشاريع؟')
    assert.equal(publicResult.source,'ai');assert.match(publicResult.answer,/عرض قيادة منشور/);assert.match(publicResult.answer,/عرض مشاريع منشور/)
    assert.doesNotMatch(publicResult.answer,/456|123|إدارة الجودة/)
    const missing=await ask('شو عروض المنح في القيادة الإدارية وعروض المنح في إدارة الجودة؟')
    assert.equal(missing.source,'ai');assert.match(missing.answer,/عرض قيادة منشور/);assert.match(missing.answer,/لا تظهر منح.*إدارة الجودة/)
    assert.doesNotMatch(missing.answer,/عرض مشاريع منشور/)
    const beforeRecheck=grantReads
    revokeGrantDuringComposition=true
    const stale=await ask('شو عروض المنح في القيادة الإدارية وعروض المنح في إدارة المشاريع؟')
    assert.equal(stale.parts[0].outcome,'unavailable',JSON.stringify(stale))
    assert.doesNotMatch(stale.parts[0].answer,/عرض قيادة منشور/)
    assert.deepEqual(stale.parts[0].actions,[])
    assert.equal(stale.parts[1].outcome,'answer')
    assert.match(stale.parts[1].answer,/عرض مشاريع منشور/)
    assert.ok(grantReads>beforeRecheck+1,'final recheck must reread the official binding after composition')
    cards.push({desk:'finance-scholarships',programId:'p1',title:'عرض قيادة منشور',label:'مراجعة المنحة',href:'/apply?program=p1',detail:'القيادة الإدارية · عرض متاح'})
    failGrantDuringComposition=true
    const unknown=await ask('شو عروض المنح في القيادة الإدارية؟')
    assert.equal(unknown.parts[0].outcome,'unavailable',JSON.stringify(unknown))
    assert.match(unknown.answer,/تعذّر التحقق/)
    assert.doesNotMatch(unknown.answer,/ممتلئة|لا تظهر منح|عرض قيادة منشور/)
    assert.deepEqual(unknown.parts[0].actions,[])
    context.grantStatus='verified'
    const stableCatalog=await ask('كم الرسوم المنشورة لبرنامج القيادة الإدارية؟')
    assert.equal(stableCatalog.outcome,'answer',JSON.stringify(stableCatalog))
    assert.ok(stableCatalog.parts[0].actions.some(a=>a.href==='/apply?program=p1'),JSON.stringify(stableCatalog))
    assert.equal(catalogReads,3)
    closeCatalogDuringComposition=true
    const closedCatalog=await ask('كم الرسوم المنشورة لبرنامج القيادة الإدارية؟')
    assert.equal(closedCatalog.outcome,'unavailable',JSON.stringify(closedCatalog))
    assert.deepEqual(closedCatalog.parts[0].actions,[])
    assert.doesNotMatch(closedCatalog.answer,/100|برنامج مفتوح/)
    const emptyCatalog=await ask('كم الرسوم المنشورة لبرنامج القيادة الإدارية؟')
    assert.deepEqual(emptyCatalog.parts[0].actions??[],[])
    catalogOpen=true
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


test('explicit deadline follow-up after a known programme preserves its full title and ownership boundaries',()=>{
  const targets=[{id:'p-a',title:'التدريب والقيادة'},{id:'p-b',title:'إدارة المشاريع والقيادة'},{id:'p-long',title:'التدريب والقيادة المتقدمة'}]
  const prefix='ما مواعيد تسليم واجباتي من 1 إلى 7 يناير 2027 في برنامج '
  const tail=' مع أقرب موعد بعد النطاق عند خلوه'
  const question=prefix+targets[0].title+tail
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'}],admissions:[]}
  const ids=(text:string,programs=targets)=>campusProgramReferences(text,programs).map(r=>r.kind==='resolved'?r.targets.map(t=>t.id):'unresolved')
  expect(ids(question)).toEqual([['p-a']])
  expect(ids(prefix+targets[0].title+' مع أقرب موعد للتسليم بعد هذه الفترة')).toEqual([['p-a']])
  expect(ids(prefix+targets[0].title+' وأقرب موعد بعد هذا النطاق')).toEqual([['p-a']])
  expect(ids(prefix+targets[2].title+tail)).toEqual([['p-long']])
  expect(ids(question,[...targets,{id:'p-full-title',title:targets[0].title+tail}])).toEqual([['p-full-title']])
  expect(ids(prefix+'التدريب والقيادة الرقمية'+tail)).toEqual(['unresolved'])
  expect(ids(prefix+'مجهول'+tail)).toEqual(['unresolved'])
  expect(ids(prefix+targets[0].title+' مع الإدارة')).toEqual(['unresolved'])
  expect(ids(prefix+targets[0].title+' مع أقرب موعد بعد النطاق الدولي')).toEqual(['unresolved'])
  expect(ids('ما تفاصيل برنامج '+targets[0].title+tail)).toEqual(['unresolved'])
  const duplicate=[...targets,{id:'p-duplicate',title:targets[0].title}]
  expect(ids(question,duplicate)).toEqual([['p-a','p-duplicate']])
  expect(resolveCampusStudentProgrammeScope('programme','named',binding,targets,question,undefined,'p-a')).toEqual({kind:'programme',programId:'p-a'})
  expect(resolveCampusStudentProgrammeScope('programme','named',binding,duplicate,question,undefined,'p-a')).toEqual({kind:'clarify'})
  expect(resolveCampusStudentProgrammeScope('programme','named',binding,targets,prefix+targets[1].title+tail,undefined,'p-a')).toEqual({kind:'denied'})
})

test('current programme keeps read-only lecture fallback separate from its explicit marker',()=>{
  const targets=[{id:'p-a',title:'التدريب والقيادة'},{id:'p-b',title:'التدريب والقيادة الرقمية'}]
  const binding={actorId:'owner',role:'STUDENT',publicProgramIds:[],enrolled:[{programId:'p-a',enrollmentId:'e-a'}],admissions:[]}
  const first='هل عندي محاضرة اليوم أو بكرة في البرنامج المحدد؟'
  const fallback='وإذا ما في، شو أقرب محاضرة قادمة؟'
  const grouped=first+' '+fallback
  expect(campusProgramReferences(grouped,targets)).toEqual([])
  expect(campusProgramReferences(first,targets)).toEqual([])
  expect(campusProgramReferences(fallback,targets)).toEqual([])
  expect(resolveCampusStudentProgrammeScope('programme','selected',binding,targets,grouped,undefined,'p-a')).toEqual({kind:'programme',programId:'p-a'})
  expect(resolveCampusStudentProgrammeScope('programme','selected',binding,targets,first,undefined,'p-a')).toEqual({kind:'programme',programId:'p-a'})
  expect(resolveCampusStudentProgrammeScope('programme','selected',binding,targets,grouped,undefined,'p-b')).toEqual({kind:'denied'})
  expect(campusProgramReferences('هل عندي محاضرة في البرنامج المحدد الرقمي؟',targets)).toEqual([{kind:'unresolved'}])
  expect(campusProgramReferences('هل عندي محاضرة في برنامج التدريب والقيادة الرقمية؟',targets)).toEqual([{kind:'resolved',targets:[targets[1]]}])
  expect(campusProgramReferences('هل عندي محاضرة في البرنامج المحدد؟ وإذا ما في، افتح خدمة أخرى',targets)).toEqual([{kind:'unresolved'}])
  const exact={id:'p-long',title:'المحدد وإذا ما في شو أقرب محاضرة قادمة'}
  expect(campusProgramReferences(grouped,[...targets,exact])).toEqual([{kind:'resolved',targets:[exact]}])
})
