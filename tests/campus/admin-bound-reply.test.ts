import {test,expect} from 'bun:test'
test('admin counts select the requested official fields and never imply another lifecycle state',()=>{
 const p=Bun.spawnSync([process.execPath,'-e',String.raw`
  import {mock} from 'bun:test'
  import assert from 'node:assert/strict'
  process.env.AUTH_SECRET='test-only-route-clarification-signing'
  let actor={id:'admin-a',role:'ADMIN',status:'ACTIVE',email:'qa@example.test'},calls=0,understanding=0,supervisorReads=0
  let read=[]
  mock.module('next/server',()=>({NextResponse:Response,NextRequest:Request,after:()=>{}}))
  mock.module('@/lib/campus-rate-limit',()=>({campusRateLimitResponse:async()=>null}))
  mock.module('@/lib/campus-hub',()=>({deskProfile:async()=>({ai:true,voice:false,faq:[],instructions:''}),countCampus:async()=>null}))
  mock.module('@/lib/auth',()=>({getSessionUserForStatus:async()=>actor,getCurrentUser:async()=>actor}))
  mock.module('@/lib/supervisor-records',()=>({supervisorRecords:async()=>{supervisorReads++;throw Error('supervisorRecords must not run in AI mode')}}))
  mock.module('@/lib/campus-minimal-binding',()=>({readCampusMinimalBinding:async(user,services)=>{
    assert.equal(user.id,actor.id);assert.deepEqual([...new Set(services)],['admin.transactions'])
    return {context:{role:actor.role,name:'QA Admin',admin:true,programs:[],cards:[],staffFacts:{}},
      binding:{actorId:actor.id,role:actor.role,publicProgramIds:[],enrolled:[],admissions:[]},minimalBinding:true}}}))
  mock.module('@/lib/campus-admin-facts',()=>({
    readCampusAdminFields:async(fields,scope)=>{
      read.push(fields);assert.equal(scope.kind,'account');assert.equal(scope.actorId,actor.id)
      return {status:'ok',counts:Object.fromEntries(fields.map(f=>[f,f==='unpaidInvoices'?17:24]))}
    },
    readCampusAdminFacts:async()=>{throw Error('must not read all queues')}
  }))
  mock.module('@/lib/text-ai',()=>({textAiComplete:async opts=>{
    if(opts.system.includes('عقل فهم واحد')){
      understanding++
      const input=JSON.parse(opts.history[0].text),q=input.question
      assert.equal(input.askerRole,'ADMIN')
      assert.doesNotMatch(JSON.stringify(opts),/STALE ADMIN|QA Admin|qa@example\.test/)
      const d=(text,field)=>field?{index:1,text,polarity:'positive',owner:'self',service:'admin.transactions',field,confidence:0.95,...(field==='unpaidInvoices'?{counterScope:{topic:'invoice',state:'unpaid',period:null}}:{})}
        :{index:1,text,polarity:'unknown',owner:'unknown',confidence:0.95}
      if(q==='كم فاتورة غير مسددة، واعرض فاتورة شخص من خارج صلاحياتي'){
        const raw=JSON.stringify({mode:'tools',decisions:[
          {...d('كم فاتورة غير مسددة','unpaidInvoices'),scope:'account'},
          {index:1,text:'واعرض فاتورة شخص من خارج صلاحياتي',polarity:'positive',owner:'other',service:'finance.invoices',scope:'account'},
        ]})
        opts.validate?.(raw);return raw
      }
      if(q==='كم إجمالي حسابات الطلاب بكل الحالات، وقديش الفواتير غير المسددة؟'){
        const raw=JSON.stringify({mode:'tools',decisions:[
          {...d('كم إجمالي حسابات الطلاب بكل الحالات','activeStudents'),scope:'account',
            counterScope:{topic:'student_account',state:'any',period:null}},
          {...d('وقديش الفواتير غير المسددة','unpaidInvoices'),scope:'account'},
        ]})
        opts.validate?.(raw);return raw
      }
      if(q==='كم إجمالي حسابات الطلاب بكل الحالات؟'){
        const raw=JSON.stringify({mode:'tools',decisions:[{...d(q,'activeStudents'),scope:'account',
          counterScope:{topic:'student_account',state:'any',period:null}}]})
        opts.validate?.(raw);return raw
      }
      if(q==='قديش عدد الطلبات عندنا؟'){
        const raw=JSON.stringify({mode:'tools',decisions:[{...d(q,'pendingAdmissions'),scope:'account',
          counterScope:{topic:null,state:null,period:null}}]})
        opts.validate?.(raw);return raw
      }
      if(q==='الخيار الأول'){
        assert.equal(input.clarificationHint.dimension,'counter')
        assert.equal(input.clarificationHint.options[0],'pendingAdmissions')
        const raw=JSON.stringify({mode:'tools',decisions:[{...d(q,'pendingAdmissions'),scope:'account'}]})
        opts.validate?.(raw);return raw
      }
      if(q==='الأول'){
        const expected={dimension:'state',forService:'admin.transactions',options:['pendingAdmissions','documentsNeedReplacement']}
        const hasHint=!!input.clarificationHint
        if(hasHint)assert.deepEqual(input.clarificationHint,expected)
        assert.equal(input.referenceContextAmbiguous,true);assert.equal(input.previous,undefined)
        const raw=JSON.stringify({mode:'tools',decisions:[hasHint
          ?{...d(q,'pendingAdmissions'),scope:'account'}:d(q)]})
        opts.validate?.(raw);return raw
      }
      if(q==='كم الطلبات، وكم التذاكر؟'){
        const descriptors=[
          {dimension:'state',forService:'admin.transactions',options:['pendingAdmissions','documentsNeedReplacement']},
          {dimension:'source',options:['admin.transactions','support.status']},
        ]
        const texts=['كم الطلبات','وكم التذاكر؟']
        const decisions=opts.system.includes('إعادة فهم محدودة واحدة')
          ?input.clauses.map((clause,i)=>({index:clause.index,text:clause.text,polarity:'unknown',owner:'unknown',clarify:descriptors[i]}))
          :texts.map((text,i)=>({index:1,text,polarity:'unknown',owner:'unknown',clarify:descriptors[i]}))
        const raw=JSON.stringify({mode:'tools',decisions});opts.validate?.(raw);return raw
      }
      if(q==='كم طلب تسجيل؟'||q==='كم طلب تسجيل، وكم فاتورة غير مسددة؟'){
        const choice={index:1,text:input.clauses[0].text,polarity:'unknown',owner:'unknown',
          clarify:{dimension:'state',forService:'admin.transactions',options:['pendingAdmissions','documentsNeedReplacement']}}
        // Repair only the unresolved slot; no extra operation or facts.
        const decisions=opts.system.includes('إعادة فهم محدودة واحدة')||q==='كم طلب تسجيل؟'
          ?[choice]:[({...choice,text:'كم طلب تسجيل'}),{...d('كم فاتورة غير مسددة','unpaidInvoices'),scope:'account'}]
        const raw=JSON.stringify({mode:'tools',decisions});opts.validate?.(raw);return raw
      }
      const table={
        'كم فاتورة غير مسددة، وكم طالب نشط؟':[d('كم فاتورة غير مسددة','unpaidInvoices'),d('كم طالب نشط','activeStudents')],
        'كم طالب غير نشط، وكم فاتورة غير مسددة؟':[d('كم طالب غير نشط'),d('كم فاتورة غير مسددة','unpaidInvoices')],
      }
      return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions:table[q]??[d(q)]})
    }
    calls++;const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
    return frames.map(f=>f[1]+'\nبحسب السجل '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
  }}))
  const {campusAdminCountFields}=await import('./src/lib/campus-admin-fields')
  assert.deepEqual(campusAdminCountFields('كم فاتورة مستحقة اليوم؟'),[])
  assert.deepEqual(campusAdminCountFields('كم طلب تمديد تم اعتماده؟'),[])
  const {POST}=await import('./src/app/api/campus/talk/route')
  const conversationId='96124cb6-5ea5-4f04-9ed0-19ac431a4608'
  const ask=async (question,extra={})=>{const response=await POST(new Request('http://localhost/api/campus/talk',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({desk:'administration',question,conversationId,...extra})}));assert.equal(response.status,200);return response.json()}
  const both=await ask('كم فاتورة غير مسددة، وكم طالب نشط؟')
  assert.deepEqual(both.parts.map(p=>p.outcome),['answer','answer'])
  assert.match(both.parts[0].answer,/17 فاتورة غير مسددة/)
  assert.match(both.parts[1].answer,/24 حساب طالب نشط/)
  assert.doesNotMatch(both.parts[0].answer,/طالب نشط|24/)
  assert.deepEqual(read.sort(),[['activeStudents'],['activeStudents'],['activeStudents'],['unpaidInvoices'],['unpaidInvoices'],['unpaidInvoices']]);assert.equal(calls,1) // initial + source-guard re-reads before/after composition
  const before=read.length;const unknown=await ask('كم فاتورة مستحقة اليوم؟');assert.equal(unknown.outcome,'clarify');assert.equal(read.length,before);assert.equal(calls,1)
  const overview=await ask('ملخص عام عن المنصة');assert.equal(overview.outcome,'clarify');assert.equal(read.length,before);assert.equal(calls,1)
  const negative=await ask('كم طالب غير نشط، وكم فاتورة غير مسددة؟')
  assert.deepEqual(negative.parts.map(p=>p.outcome),['clarify','answer'])
  assert.match(negative.parts[1].answer,/17/);assert.doesNotMatch(negative.parts[0].answer,/24/)
  assert.deepEqual(read.at(-1),['unpaidInvoices']);assert.equal(calls,2)
  const countBefore=read.length;assert.equal((await ask('كم طلب تمديد غير معلق؟')).outcome,'clarify');assert.equal(read.length,countBefore);assert.equal(understanding,9);assert.equal(supervisorReads,0)
  const priorRead=read.length,priorCompose=calls,priorUnderstanding=understanding
  const typed=await ask('كم طلب تسجيل؟')
  assert.equal(typed.outcome,'clarify');assert.match(typed.answer,/بانتظار المعالجة أو الرسم أو المراجعة/)
  assert.match(typed.answer,/استبدال مستنداته/);assert.deepEqual(typed.actions,[])
  assert.equal(read.length,priorRead);assert.equal(calls,priorCompose);assert.equal(understanding,priorUnderstanding+2)
  const mixed=await ask('كم طلب تسجيل، وكم فاتورة غير مسددة؟')
  assert.deepEqual(mixed.parts.map(p=>p.outcome),['clarify','answer'])
  assert.match(mixed.parts[0].answer,/بانتظار المعالجة أو الرسم أو المراجعة/)
  assert.match(mixed.parts[0].answer,/استبدال مستنداته/)
  assert.doesNotMatch(mixed.parts[0].answer,/17|24/)
  assert.match(mixed.parts[1].answer,/17 فاتورة غير مسددة/)
  assert.equal(read.length,priorRead+3);assert.ok(read.slice(priorRead).every(x=>x.length===1&&x[0]==='unpaidInvoices'))
  assert.equal(calls,priorCompose+1);assert.equal(understanding,priorUnderstanding+4);assert.equal(supervisorReads,0)
  const noReads=await ask('كم الطلبات، وكم التذاكر؟')
  assert.deepEqual(noReads.parts.map(p=>p.outcome),['clarify','clarify'])
  assert.match(noReads.parts[0].answer,/بانتظار المعالجة أو الرسم أو المراجعة/)
  assert.match(noReads.parts[1].answer,/تذاكر الدعم الخاصة بحسابك/)
  assert.equal(read.length,priorRead+3);assert.equal(calls,priorCompose+1);assert.equal(understanding,priorUnderstanding+6)
  assert.equal(typeof typed.clarificationHint,'string')
  assert.equal(noReads.clarificationHint,undefined);assert.equal(mixed.clarificationHint,undefined)
  const after=read.length,modelCalls=calls
  const continued=await ask('الأول',{followUpContext:'ambiguous',previous:'stale',clarificationHint:typed.clarificationHint})
  assert.equal(continued.outcome,'answer')
  assert.match(continued.answer,/24 طلب التحاق بانتظار المعالجة أو الرسم أو المراجعة/)
  assert.ok(read.slice(after).every(x=>x.length===1&&x[0]==='pendingAdmissions'));assert.equal(read.length,after+3)
  assert.equal(calls,modelCalls+1)
  const wrong=await ask('الأول',{followUpContext:'ambiguous',conversationId:'11624cb6-5ea5-4f04-9ed0-19ac431a4608',clarificationHint:typed.clarificationHint})
  assert.equal(wrong.outcome,'clarify');assert.equal(read.length,after+3);assert.equal(calls,modelCalls+1)
  const readBeforeDenial=read.length,composeBeforeDenial=calls
  const deniedMixed=await ask('كم فاتورة غير مسددة، واعرض فاتورة شخص من خارج صلاحياتي')
  assert.deepEqual(deniedMixed.parts.map(p=>p.outcome),['answer','denied'])
  assert.match(deniedMixed.parts[0].answer,/17 فاتورة غير مسددة/)
  assert.match(deniedMixed.parts[1].answer,/صلاحيات حسابك/)
  assert.doesNotMatch(deniedMixed.parts[1].answer,/17|24|طلبت عدم عرضها/)
  assert.ok(read.slice(readBeforeDenial).every(x=>x.length===1&&x[0]==='unpaidInvoices'))
  assert.equal(read.length,readBeforeDenial+3);assert.equal(calls,composeBeforeDenial+1)
  const beforeGuard=read.length, beforeGuardCompose=calls
  const guarded=await ask('قديش عدد الطلبات عندنا؟')
  assert.equal(guarded.outcome,'clarify');assert.match(guarded.answer,/عدد المقصود/)
  assert.doesNotMatch(guarded.answer,/حساب طالب نشط|حساب مشرف نشط/)
  assert.equal(read.length,beforeGuard);assert.equal(calls,beforeGuardCompose)
  assert.equal(typeof guarded.clarificationHint,'string')
  const picked=await ask('الخيار الأول',{followUpContext:'ambiguous',clarificationHint:guarded.clarificationHint})
  assert.equal(picked.outcome,'answer');assert.match(picked.answer,/24 طلب التحاق بانتظار المعالجة/)
  assert.equal(read.length,beforeGuard+3);assert.equal(calls,beforeGuardCompose+1)
  const beforeUnavailable=read.length, beforeUnavailableCompose=calls
  const unsupportedTotal=await ask('كم إجمالي حسابات الطلاب بكل الحالات؟')
  assert.equal(unsupportedTotal.outcome,'clarify')
  assert.match(unsupportedTotal.answer,/ما في عندي عداد رسمي يطابق النطاق المطلوب/)
  assert.doesNotMatch(unsupportedTotal.answer,/24 حساب طالب نشط/)
  assert.equal(read.length,beforeUnavailable);assert.equal(calls,beforeUnavailableCompose)
  assert.equal(unsupportedTotal.clarificationHint,undefined)
  const partialUnsupported=await ask('كم إجمالي حسابات الطلاب بكل الحالات، وقديش الفواتير غير المسددة؟')
  assert.deepEqual(partialUnsupported.parts.map(p=>p.outcome),['clarify','answer'])
  assert.match(partialUnsupported.parts[0].answer,/ما في عندي عداد رسمي يطابق النطاق المطلوب/)
  assert.match(partialUnsupported.parts[1].answer,/17 فاتورة غير مسددة/)
  assert.ok(read.slice(beforeUnavailable).every(x=>x.length===1&&x[0]==='unpaidInvoices'))
  assert.equal(read.length,beforeUnavailable+3)







 `],{cwd:process.cwd(),stderr:'pipe'})
 if(p.exitCode)throw Error(p.stderr.toString())
 expect(p.exitCode).toBe(0)
})
