import { expect,test } from 'bun:test'

test('procedure verbatim natural, bound fee/duration and admin counts cannot swap, invention fails but button survives',()=>{
  const result=Bun.spawnSync([process.execPath,'-e',String.raw`
    import assert from 'node:assert/strict'
    import {mock} from 'bun:test'
    let mode='natural'
    // The random clause nonce and request deadline are transport metadata, not facts.
    // Ignore only exact frame lines, the system JSON example and numeric deadline;
    // a matching number elsewhere in the payload must still be detected.
    function payloadWithoutFrameNonce(opts,nonce){
      const frame=new RegExp('^\\[\\[/?C'+nonce+':(?:[1-9]|1[0-2])\\]\\]$','gm')
      const {deadlineMs,...modelInput}=opts
      assert.ok(deadlineMs===undefined||typeof deadlineMs==='number','numeric internal deadline only')
      return JSON.stringify({...modelInput,
        system:opts.system.replace('{"nonce":"'+nonce+'","parts":','{"nonce":"[frame]","parts":'),
        history:opts.history.map(item=>({...item,text:item.text.replace(frame,'[clause frame]')})),
      })
    }
    const collision='7004506123abcdefabcd'
    const metadata={deadlineMs:1798054704506,system:'أعد كائن JSON فقط: {"nonce":"'+collision+'","parts":[]}',history:[{role:'user',text:'[[C'+collision+':1]]\nإجراء عام\n[[/C'+collision+':1]]'}]}
    for(const value of ['700','450','6123']) assert.ok(!payloadWithoutFrameNonce(metadata,collision).includes(value))
    for(const value of ['700','450','6123','PRIVATE-INVOICE-77']) {
      const leak={...metadata,history:[{...metadata.history[0],text:metadata.history[0].text+'\n'+value}]}
      assert.ok(payloadWithoutFrameNonce(leak,collision).includes(value),'real content still scanned: '+value)
    }
    mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
      const nonce=opts.history[0].text.match(/\[\[C([A-Za-z0-9]+):/)[1]
      const payload=payloadWithoutFrameNonce(opts,nonce)
      // Published procedure verbatim; bound units and personal record masked.
      assert.ok(payload.includes('خطوات التسجيل الرسمية'), 'procedure verbatim')
      assert.ok(!payload.includes('PRIVATE-INVOICE-77'), 'private masked')
      assert.ok(!payload.includes('6123'), 'private amount masked')
      assert.ok(!payload.includes('700'), 'bound fee never free in payload')
      assert.ok(!payload.includes('450'), 'bound fee never free in payload')
      assert.ok(!payload.includes('برنامج ألفا'), 'bound program masked with its value')
      assert.ok(!payload.includes('طلبات اليوم الواردة: 7'), 'admin count masked with its scope')
      assert.ok(!payload.includes('طلبات الالتحاق بانتظار المعالجة: 13'), 'admin count masked with its type')
      if(mode==='visitor'){
        assert.ok(payload.includes('سجّل الدخول'), 'visitor procedure login step verbatim')
        return JSON.stringify({nonce,parts:[{index:1,
          text:'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: '+[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)][0][0]}]})
      }
      const tokens=[...opts.history[0].text.matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0])
      assert.equal(tokens.length,6,'procedure + invoice + two bound programs + two bound admin units, ungrouped')
      const [procedure,invoice,alpha,beta,today,admissions]=tokens
      const bound='هاي تفاصيل البرنامجين كما هي من المصدر: '+alpha+' وكمان '+beta
      const admin='شفت لك السجلين ضمن صلاحيتك: '+today+'، وبرضه '+admissions
      const parts={
        natural:[
          'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,bound,admin],
        invent:[
          'التسجيل في 99 خطوة ورسومه 5000 دولار.',
          'فاتورتك '+invoice,bound,admin],
        currencyFirst:[
          'التسجيل بالدولار ومجانا ومضمون: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,bound,admin],
        financialStepNumber:[
          'رسوم التسجيل 3: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,bound,admin],
        repeatSteps:[
          'إنشاء الحساب وتأكيد البريد، ثم اختيار البرنامج وتقديم الطلب: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,bound,admin],
        swapPrograms:[
          'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,
          'الأول رسومه 450 دولار والثاني رسومه 700 دولار: '+alpha+' '+beta,admin],
        swapFeeDuration:[
          'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,
          'الرسوم 6 دولار والمدة 700 شهر: '+alpha+' '+beta,admin],
        swapAdmin:[
          'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,bound,
          'طلبات اليوم 13 وطلبات الالتحاق 7: '+today+' '+admissions],
        reverseBound:[
          'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: '+procedure,
          'وبالنسبة لفاتورتك، هي '+invoice,
          'هاي تفاصيل البرنامجين: '+beta+' وكمان '+alpha,admin],
      }[mode]
      return JSON.stringify({nonce,parts:parts.map((text,i)=>({index:i+1,text}))})
    }}))
    const {composeCampusVerifiedClauses,campusFactSensitivity,campusFactComposition,validateCampusMaskedProse}=await import('./src/lib/campus-agent')
    // Currency validation must not stop at the first sourced word and
    // strip the rest: every financial/free/guaranteed claim in free
    // prose is rejected, even when the procedure source contains it,
    // and a sourced step digit never licenses a fee number.
    const proseBase={signedIn:false,hasIdentity:false,identityPrograms:[],privateValues:[],wide:false,
      requireLessonClarification:false,publicProcedure:true,
      sourcedText:'خطوات التسجيل الرسمية في 3 خطوات: إنشاء الحساب وتأكيد البريد، ثم سجّل الدخول واختر البرنامج وقدّم الطلب. الرسوم بالدولار ومجانا ومضمون'}
    for(const bad of [
      'التسجيل بالدولار ومجانا ومضمون {{F1}}',
      'التسجيل مجانًا ومضمونة {{F1}}',
      'رسومه 3 {{F1}}',
      'الخصم 3 بالمئة {{F1}}',
      'إنشاء الحساب وتأكيد البريد، ثم سجّل الدخول واختر البرنامج وقدّم الطلب: {{F1}}',
    ]) assert.equal(validateCampusMaskedProse(bad,proseBase).valid,false,bad)
    assert.equal(validateCampusMaskedProse(
      'أهلًا فيك، التسجيل بسيط وخطواته الرسمية هي: {{F1}}',proseBase).valid,true,'natural short intro passes')
    // Classification by official source only, fail-closed otherwise.
    assert.equal(campusFactComposition({type:'admission_help',source:'official-admission-procedure'}),'public-procedure')
    assert.equal(campusFactComposition({type:'support_access_help',source:'official-account-procedure'}),'public-procedure')
    assert.equal(campusFactComposition({type:'program_catalog',source:'official-public-catalog'}),'bound-source-unit')
    assert.equal(campusFactComposition({type:'scholarship_offer',source:'official-public-scholarships'}),'bound-source-unit')
    assert.equal(campusFactComposition({type:'admin_transactions',source:'official-admin-record'}),'bound-source-unit')
    assert.equal(campusFactComposition({type:'supervisor_students',source:'official-supervision-record'}),'bound-source-unit')
    assert.equal(campusFactComposition({type:'admission_help',source:'authorized-campus-record'}),'private')
    assert.equal(campusFactComposition({type:'program_catalog',source:'official-public-catalog',sensitivity:'private'}),'private')
    // Bound admin record is never public sensitivity.
    assert.equal(campusFactSensitivity({type:'admin_transactions',source:'official-admin-record'}),'private')
    assert.equal(campusFactSensitivity({type:'program_catalog',source:'official-public-catalog'}),'public')
    const action={href:'/apply',label:'نموذج التسجيل'}
    const clauses=[
      {index:1,question:'كيف بدي اقدم طلب؟',outcome:'answer',actions:[action],identityPrograms:[],
       facts:[{type:'admission_help',source:'official-admission-procedure',tool:{name:'admissions.application_help'},
         value:'خطوات التسجيل الرسمية في 3 خطوات: إنشاء الحساب وتأكيد البريد، ثم اختيار البرنامج وتقديم الطلب.'}]},
      {index:2,question:'وفاتورتي؟',outcome:'answer',actions:[],identityPrograms:[{state:'active'}],
       facts:[{type:'invoice_status',source:'official-finance-record',value:'PRIVATE-INVOICE-77 بمبلغ 6123'}]},
      {index:3,question:'شو رسوم البرنامجين ومدتهما؟',outcome:'answer',actions:[],identityPrograms:[],
       facts:[
         {type:'program_catalog',source:'official-public-catalog',
          value:'برنامج مفتوح للتسجيل حاليًا: «برنامج ألفا»؛ الرسوم المنشورة 700 دولار؛ مدة الدراسة المعلنة 6 أشهر'},
         {type:'program_catalog',source:'official-public-catalog',
          value:'برنامج مفتوح للتسجيل حاليًا: «برنامج بيتا»؛ الرسوم المنشورة 450 دولار؛ مدة الدراسة المعلنة 12 شهرًا'}]},
      {index:4,question:'شو في طلبات اليوم وشو في طلبات التحاق؟',outcome:'answer',actions:[],identityPrograms:[],
       facts:[
         {type:'admin_transactions',source:'official-admin-record',
          value:'طلبات اليوم الواردة: 7 طلبات بتاريخ اليوم ضمن صلاحية الإدارة'},
         {type:'admin_transactions',source:'official-admin-record',
          value:'طلبات الالتحاق بانتظار المعالجة: 13 طلبًا ضمن صلاحية الإدارة'}]},
    ]
    const options={askerRole:'ADMIN',privateValues:[],deadlineMs:Date.now()+10000}
    const ask=()=>composeCampusVerifiedClauses({desk:'admissions-officer',question:'كيف اقدم وفاتورتي ورسوم البرنامجين وطلبات اليوم والالتحاق؟'},clauses,options)
    const good=await ask()
    assert.equal(good.source,'ai')
    assert.deepEqual(good.parts.map(p=>p.outcome),['answer','answer','answer','answer'])
    assert.match(good.parts[0].answer,/التسجيل بسيط/)
    assert.ok(good.parts[0].answer.includes('خطوات التسجيل الرسمية'))
    assert.deepEqual(good.parts[0].actions,[action])
    assert.ok(good.parts[1].answer.includes('PRIVATE-INVOICE-77'))
    // Each bound unit restored intact: program+value+currency+duration.
    assert.ok(good.parts[2].answer.includes('«برنامج ألفا»؛ الرسوم المنشورة 700 دولار؛ مدة الدراسة المعلنة 6 أشهر'))
    assert.ok(good.parts[2].answer.includes('«برنامج بيتا»؛ الرسوم المنشورة 450 دولار؛ مدة الدراسة المعلنة 12 شهرًا'))
    assert.ok(good.parts[2].answer.indexOf('برنامج ألفا')<good.parts[2].answer.indexOf('برنامج بيتا'))
    // Admin counts restored with their own type/date scope, unmixed.
    assert.ok(good.parts[3].answer.includes('طلبات اليوم الواردة: 7'))
    assert.ok(good.parts[3].answer.includes('طلبات الالتحاق بانتظار المعالجة: 13'))
    for(const [next,part,forbidden] of [
      ['invent',0,'5000'],
      ['currencyFirst',0,'مجانا ومضمون'],
      ['financialStepNumber',0,'رسوم التسجيل 3'],
      ['repeatSteps',0,'إنشاء الحساب وتأكيد البريد، ثم اختيار البرنامج وتقديم الطلب: خطوات التسجيل الرسمية'],
      ['swapPrograms',2,'الأول رسومه 450'],
      ['swapFeeDuration',2,'الرسوم 6 دولار'],
      ['swapAdmin',3,'طلبات اليوم 13'],
      ['reverseBound',2,'هاي تفاصيل البرنامجين: برنامج مفتوح للتسجيل حاليًا: «برنامج بيتا»'],
    ]){
      mode=next
      const bad=await ask()
      assert.equal(bad.parts[part].outcome,'unavailable',next+' rejected')
      assert.ok(!bad.parts[part].answer.includes(forbidden),next+' swapped claim absent')
      // Official units survive as explicit record fallback, still bound.
      if(part===2){
        assert.ok(bad.parts[2].answer.includes('«برنامج ألفا»؛ الرسوم المنشورة 700 دولار'))
        assert.ok(bad.parts[2].answer.includes('«برنامج بيتا»؛ الرسوم المنشورة 450 دولار'))
      }
      if(part===3){
        assert.ok(bad.parts[3].answer.includes('طلبات اليوم الواردة: 7'))
        assert.ok(bad.parts[3].answer.includes('طلبات الالتحاق بانتظار المعالجة: 13'))
      }
      if(part===0){
        assert.ok(bad.parts[0].answer.includes('خطوات التسجيل الرسمية'))
        assert.deepEqual(bad.parts[0].actions,[action])
      }
    }
    // Visitor general procedure still answers naturally with its login step.
    mode='visitor'
    const visitor=await composeCampusVerifiedClauses({desk:'admissions-officer',question:'كيف بدي اقدم طلب؟'},
      [{index:1,question:'كيف بدي اقدم طلب؟',outcome:'answer',actions:[action],identityPrograms:[],
        facts:[{type:'admission_help',source:'official-admission-procedure',tool:{name:'admissions.application_help'},
          value:'خطوات التسجيل الرسمية في 3 خطوات: إنشاء الحساب وتأكيد البريد، ثم سجّل الدخول واختر البرنامج وقدّم الطلب.'}]}],
      {askerRole:null,privateValues:[],deadlineMs:Date.now()+10000})
    assert.equal(visitor.parts[0].outcome,'answer')
    assert.match(visitor.parts[0].answer,/سجّل الدخول/)
    // Natural short intro + source steps restored exactly once + button.
    assert.equal(visitor.parts[0].answer.split('إنشاء الحساب وتأكيد البريد').length-1,1)
    assert.ok(visitor.parts[0].answer.startsWith('أهلًا فيك، التسجيل بسيط'))
    assert.deepEqual(visitor.parts[0].actions,[action])
  `],{cwd:process.cwd(),stderr:'pipe'})
  if(result.exitCode)throw Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
