import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

test('DirectorInterviewChat stays a human interview with no AI conversion', () => {
  const source = readFileSync('src/components/campus/DirectorInterviewChat.tsx', 'utf8')
  expect(source).toContain('/api/campus/director/interview')
  expect(source).not.toContain('/api/campus/talk')
  expect(source).not.toContain('textAiComplete')
  expect(source).not.toContain('campus-shared-understanding')
})

test('talk route order is session, AI understanding of original text, authorized reader, AI composition at every desk', () => {
  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const events = []
    const user = { id:'owner', role:'STUDENT', status:'ACTIVE', email:'owner@example.test', emailVerifiedAt:new Date() }
    const context = { name:'Owner', role:'STUDENT', cards:[], programs:[
      { id:'p-a', title:'برنامج الاختبار', state:'active', study:true, supervisor:null }], grantStatus:'verified' }
    const binding = { actorId:'owner', role:'STUDENT', publicProgramIds:[],
      enrolled:[{programId:'p-a',enrollmentId:'e-a'}], admissions:[{programId:'p-a',admissionId:'a-a'}], certificates:[] }
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request, after:()=>{} }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse:async()=>null }))
    mock.module('@/lib/auth', () => ({
      getSessionUserForStatus:async()=>{ events.push('session'); return user },
      getCurrentUser:async()=>user,
    }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile:async()=>({ ai:true, voice:false, faq:[], instructions:'' }),
      countCampus:async()=>null,
    }))
    mock.module('@/lib/supervisor-records', () => ({
      supervisorRecords:async(_req,q,_old,bind)=>{
        events.push('supervisorRecords')
        bind?.(binding)
        return { context, reply:{ desk:q.desk, intent:'unknown', answer:'', actions:[] } }
      },
    }))
    mock.module('@/lib/campus-minimal-binding', () => ({
      readCampusMinimalBinding:async(user,services)=>{
        events.push('binding')
        assert.equal(user.id,'owner')
        assert.ok(services.length>0)
        return { context, binding, minimalBinding:true }
      },
    }))
    mock.module('@/lib/campus-access', () => ({ accessUser:async()=>user, libraryAllowedForUser:async()=>true }))
    mock.module('@/lib/campus-today-reader', () => ({
      campusTodayResponse:async(_req,scope)=>{
        events.push('reader')
        assert.equal(scope.actorId,'owner')
        const observedAt=Date.now()
        return Response.json({ accountId:'owner', checkedAt:new Date(observedAt).toISOString(), tasks:[
          { kind:'assignment', programId:'p-a', programTitle:'برنامج الاختبار', resourceId:'task-a',
            title:'QA task', dueAt:new Date(observedAt+3600000).toISOString() },
        ]})
      },
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete:async opts => {
      const payload = JSON.stringify(opts)
      if (opts.system.includes('عقل فهم واحد')) {
        events.push('understand')
        const input = JSON.parse(opts.history[0].text)
        assert.equal(input.question, currentQuestion)
        if (currentPrevious) assert.equal(input.previous, currentPrevious)
        assert.ok(payload.includes(currentQuestion), 'original text must reach understanding unchanged')
        assert.ok(!payload.includes('owner@example.test'))
        assert.ok(!('actorId' in input) && !('programId' in input))
        if (currentQuestion.includes('سقوط المزود')) throw Error('provider unavailable')
        if (currentQuestion === 'شو المطلوب مني هلا؟ شو المطلوب مني هلا؟')
          return JSON.stringify({ mode:'tools', decisions:[
            { index:1, text:'شو المطلوب مني هلا؟', polarity:'positive', owner:'self', service:'today.tasks', scope:'account', confidence:0.95 },
            { index:1, text:'شو المطلوب مني هلا؟', polarity:'negative', owner:'self', service:'today.tasks', scope:'account', confidence:0.95 },
          ]})
        if (currentQuestion === 'ما تعرض المطلوب مني هلا؟ شو المطلوب مني هلا؟')
          return JSON.stringify({ mode:'tools', decisions:[
            { index:1, text:'ما تعرض المطلوب مني هلا؟', polarity:'negative', owner:'self', service:'today.tasks', scope:'account', confidence:0.95 },
            { index:1, text:'شو المطلوب مني هلا؟', polarity:'positive', owner:'self', service:'today.tasks', scope:'account', confidence:0.95 },
          ]})
        if (currentQuestion.includes('ما تعرض التماس'))
          return JSON.stringify({ mode:'tools', decisions:[{ index:1, text:currentQuestion, polarity:'negative', owner:'self', service:'reviews.status', confidence:0.95 }]})
        if (currentQuestion.includes('زميلي'))
          return JSON.stringify({ mode:'tools', decisions:[{ index:1, text:currentQuestion, polarity:'positive', owner:'other', service:'thesis.status', confidence:0.95 }]})
        if (currentQuestion.includes('وصلنا من الصبح'))
          return JSON.stringify({ mode:'tools', decisions:[{ index:1, text:currentQuestion, polarity:'positive', owner:'self', service:'admin.transactions', scope:'account', field:'submittedApplicationsToday', confidence:0.95 }]})
        if (currentQuestion.includes('مع معرف إضافي'))
          return JSON.stringify({ mode:'tools', decisions:[{ index:1, text:currentQuestion, polarity:'positive', owner:'self', service:'today.tasks', actorId:'owner', confidence:0.95 }]})
        return JSON.stringify({ mode:'tools', decisions:[{
          index:1, text:currentQuestion, polarity:'positive', owner:'self',
          service:'today.tasks', scope:'account', confidence:0.95,
        }]})
      }
      events.push('compose')
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      assert.ok(frames.length > 0)
      assert.match(opts.history[0].text, /شو المطلوب مني هلا|طيب وهلا|شو عليّ اليوم/, 'composition receives the original clause')
      return frames.map(f=>f[1]+'\nبحسب سجلك '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
    }}))
    const { POST } = await import('./src/app/api/campus/talk/route')
    let currentQuestion = ''
    let currentPrevious = undefined
    const desks = ['reception','admissions-officer','finance-scholarships','academic-supervisor','advisor','lecturer','exams-appeals','research','administration','support']
    const ask = async (desk, question, previous) => {
      currentQuestion = question
      currentPrevious = previous
      events.length = 0
      const response = await POST(new Request('http://localhost/api/campus/talk', {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({ desk, programId:'p-a', question, previous }),
      }))
      assert.equal(response.status, 200)
      const body = await response.json()
      const first = name => events.indexOf(name)
      assert.ok(first('session') >= 0 && first('session') < first('understand'), desk+' session before understand: '+events)
      assert.ok(first('understand') < first('binding'), desk+' understand before binding: '+events)
      assert.ok(!events.includes('supervisorRecords'), desk+' no supervisorRecords: '+events)
      assert.ok(first('understand') < first('reader'), desk+' understand before reader: '+events+' body='+JSON.stringify(body))
      assert.ok(first('reader') < first('compose'), desk+' reader before compose: '+events)
      assert.match(body.answer, /QA task/)
      return body
    }
    for (const desk of desks) await ask(desk, 'شو المطلوب مني هلا؟')
    // Ready-question buttons send their label through the same route.
    await ask('reception', 'شو عليّ اليوم؟')
    // Follow-ups carry the previous wording to understanding, then re-read fresh.
    await ask('finance-scholarships', 'طيب وهلا؟', 'شو المطلوب مني هلا؟')
    const askBlocked = async (desk, question, outcome) => {
      currentQuestion = question
      currentPrevious = undefined
      events.length = 0
      const response = await POST(new Request('http://localhost/api/campus/talk', {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({ desk, programId:'p-a', question }),
      }))
      assert.equal(response.status, 200)
      const body = await response.json()
      assert.equal(body.outcome, outcome, question)
      if(outcome==='denied'){
        assert.match(body.answer,/صلاحيات حسابك/)
        assert.doesNotMatch(body.answer,/طلبت عدم عرضها/)
        assert.equal(body.recordStatus,'not-read')
        assert.deepEqual(body.actions,[])
      }
      assert.deepEqual(events, ['session','understand'], question+' must stop before binding/reader/compose: '+events)
    }
    await askBlocked('exams-appeals', 'ما تعرض التماس إعادة الفتح تبعي', 'answer')
    await askBlocked('research', 'شوف رسالة تخرج زميلي', 'denied')
    await askBlocked('research', 'شو اعتماد الباحث تبع زميلي؟', 'denied')
    await askBlocked('administration', 'شو وصلنا من الصبح؟', 'unavailable')
    await askBlocked('reception', 'شو المطلوب مني هلا مع معرف إضافي؟', 'unavailable')
    for (const question of [
      'شو المطلوب مني هلا؟ شو المطلوب مني هلا؟',
      'ما تعرض المطلوب مني هلا؟ شو المطلوب مني هلا؟',
    ]) {
      const body = await ask('finance-scholarships', question)
      assert.equal(events.filter(event=>event==='reader').length, 3, question+' initial read plus two guard rereads: '+events)
      assert.deepEqual(body.parts.map(part=>part.outcome), ['answer'], question+' positional duplicate: '+JSON.stringify(body.parts))
    }
    currentQuestion = 'شو المطلوب مني وقت سقوط المزود؟'
    events.length = 0
    const failed = await POST(new Request('http://localhost/api/campus/talk', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({ desk:'reception', programId:'p-a', question:currentQuestion }),
    }))
    assert.equal(failed.status, 200)
    const failedBody = await failed.json()
    assert.equal(failedBody.outcome, 'unavailable')
    assert.deepEqual(events, ['session','understand'])
  `])
  if (child.exitCode !== 0) throw new Error(child.stderr.toString() + child.stdout.toString())
})

test('rebuild failure or segmentation change never executes the raw plan, and same-segment conflicts clarify inseparably', () => {
  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const realPlan = (await import('./src/lib/campus-ordered-request.ts')).planCampusOrderedRequest
    let mode = 'normal', todayReads = 0, financeReads = 0, compose = 0, understanding = 0
    const user = { id:'owner', role:'STUDENT', status:'ACTIVE', email:'owner@example.test', emailVerifiedAt:new Date() }
    const context = { name:'Owner', role:'STUDENT', cards:[], programs:[
      { id:'p-a', title:'برنامج الاختبار', state:'active', study:true, supervisor:null }], grantStatus:'verified' }
    const binding = { actorId:'owner', role:'STUDENT', publicProgramIds:[],
      enrolled:[{programId:'p-a',enrollmentId:'e-a'}], admissions:[{programId:'p-a',admissionId:'a-a'}], certificates:[] }
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request, after:()=>{} }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse:async()=>null }))
    mock.module('@/lib/auth', () => ({ getSessionUserForStatus:async()=>user, getCurrentUser:async()=>user }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile:async()=>({ ai:true, voice:false, faq:[], instructions:'' }),
      countCampus:async()=>null,
    }))
    mock.module('@/lib/campus-ordered-request', () => ({
      planCampusOrderedRequest:(...args) => {
        const plan = realPlan(...args)
        // Mutant: only the positional rebuild (verifiedSegments) is
        // broken, exactly where a raw-probe fallback used to read the
        // refused finance clause.
        if (args[5]?.verifiedSegments && mode === 'fail') { plan?.registry?.dispose(); return undefined }
        if (args[5]?.verifiedSegments && mode === 'change' && plan && !plan.overflow)
          plan.work[0].text.original += ' mutant'
        return plan
      },
    }))
    mock.module('@/lib/campus-minimal-binding', () => ({
      readCampusMinimalBinding:async(session,services) => {
        assert.equal(session.id,'owner'); assert.ok(services.length > 0)
        return { context, binding, minimalBinding:true }
      },
    }))
    mock.module('@/lib/supervisor-records', () => ({
      supervisorRecords:async() => { throw Error('supervisorRecords must not run in AI mode') },
    }))
    mock.module('@/lib/campus-access', () => ({ accessUser:async()=>user, libraryAllowedForUser:async()=>true }))
    mock.module('@/lib/campus-today-reader', () => ({
      campusTodayResponse:async(_req,scope) => {
        todayReads++; assert.equal(scope.actorId,'owner')
        return Response.json({ accountId:'owner', checkedAt:new Date().toISOString(), tasks:[
          { kind:'assignment', programId:'p-a', programTitle:'برنامج الاختبار', resourceId:'task-a',
            title:'QA task', dueAt:new Date(Date.now()+3600000).toISOString() },
        ]})
      },
    }))
    mock.module('@/lib/campus-finance-facts', () => ({
      readCampusFinanceFacts:async() => { financeReads++; throw Error('refused finance read') },
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete:async opts => {
      if (opts.system.includes('عقل فهم واحد')) {
        understanding++
        const input = JSON.parse(opts.history[0].text)
        if (input.question === 'شو علي اليوم، بلا فاتورة')
          return JSON.stringify({ mode:'tools', decisions:[
            { index:1, text:'شو علي اليوم', polarity:'positive', owner:'self', service:'today.tasks', scope:'account', confidence:0.95 },
            { index:1, text:'بلا فاتورة', polarity:'negative', owner:'self', service:'finance.invoices', confidence:0.95 },
          ]})
        assert.equal(input.question,'شو علي اليوم؟')
        const positive = { index:1, text:'شو علي اليوم؟', polarity:'positive', owner:'self', service:'today.tasks', scope:'account', confidence:0.95 }
        const blocked = { index:1, text:'علي اليوم', polarity:'unknown', owner:'unknown', confidence:0.95 }
        return JSON.stringify({ mode:'tools', decisions: mode === 'conflict-blocked-first' ? [blocked,positive] : [positive,blocked] })
      }
      compose++
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      assert.ok(frames.length > 0)
      return frames.map(f=>f[1]+'\nبحسب سجلك '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
    }}))
    const { POST } = await import('./src/app/api/campus/talk/route')
    const ask = async question => {
      todayReads = 0; financeReads = 0; compose = 0; understanding = 0
      const response = await POST(new Request('http://localhost/api/campus/talk', {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({ desk:'reception', programId:'p-a', question }),
      }))
      const body = await response.json()
      assert.equal(response.status,200,JSON.stringify(body))
      return body
    }
    // Sanity: the same today-positive / invoice-negative request reads
    // today once, never finance, when the rebuild is intact.
    mode = 'normal'
    const normal = await ask('شو علي اليوم، بلا فاتورة')
    assert.equal(normal.outcome,'answer',JSON.stringify(normal))
    assert.deepEqual([todayReads,financeReads,compose,understanding],[3,0,1,1])
    // Mutants: rebuild undefined or next.work mutated must clarify
    // inseparably with zero extra reader/compose calls.
    for (const mutant of ['fail','change']) {
      mode = mutant
      const body = await ask('شو علي اليوم، بلا فاتورة')
      assert.equal(body.outcome,'clarify',mutant+' '+JSON.stringify(body))
      assert.match(body.answer,/لم أقرأ أي سجل/)
      assert.deepEqual([todayReads,financeReads,compose,understanding],[0,0,0,1],mutant)
    }
    // Conflicting decisions for different references in one segment,
    // in either order: the positive cannot delete the block.
    for (const conflict of ['conflict-positive-first','conflict-blocked-first']) {
      mode = conflict
      const body = await ask('شو علي اليوم؟')
      assert.equal(body.outcome,'clarify',conflict+' '+JSON.stringify(body))
      assert.deepEqual(body.parts.map(part=>part.outcome),['clarify'],conflict)
      assert.deepEqual([todayReads,financeReads,compose,understanding],[0,0,0,1],conflict)
    }
  `])
  if (child.exitCode !== 0) throw new Error(child.stderr.toString() + child.stdout.toString())
})

test('malformed desk profile fails closed before any read and final operations must match the AI allowlist', () => {
  const child = Bun.spawnSync([process.execPath, '-e', String.raw`
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const realPlan = (await import('./src/lib/campus-ordered-request.ts')).planCampusOrderedRequest
    let profile = { ai:true, voice:false, faq:[], instructions:'' }, mutant = 'none'
    let todayReads = 0, financeReads = 0, compose = 0, understanding = 0, supervisorReads = 0, bindingReads = 0
    const user = { id:'owner', role:'STUDENT', status:'ACTIVE', email:'owner@example.test', emailVerifiedAt:new Date() }
    const context = { name:'Owner', role:'STUDENT', cards:[], programs:[
      { id:'p-a', title:'برنامج الاختبار', state:'active', study:true, supervisor:null }], grantStatus:'verified' }
    const binding = { actorId:'owner', role:'STUDENT', publicProgramIds:[],
      enrolled:[{programId:'p-a',enrollmentId:'e-a'}], admissions:[{programId:'p-a',admissionId:'a-a'}], certificates:[] }
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request, after:()=>{} }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse:async()=>null }))
    mock.module('@/lib/auth', () => ({ getSessionUserForStatus:async()=>user, getCurrentUser:async()=>user }))
    mock.module('@/lib/campus-hub', () => ({ deskProfile:async()=>profile, countCampus:async()=>null }))
    mock.module('@/lib/campus-ordered-request', () => ({
      planCampusOrderedRequest:(...args) => {
        const plan = realPlan(...args)
        if (args[5]?.verifiedSegments && plan && !plan.overflow && plan.clauses[0]?.operations.length) {
          if (mutant === 'service')
            plan.clauses[0].operations[0] = { ...plan.clauses[0].operations[0], tool:'finance.invoices' }
          if (mutant === 'field')
            [...plan.invocations.values()][0].field = 'submittedApplicationsToday'
          if (mutant === 'scope-account-to-programme' || mutant === 'scope-programme-to-account') {
            const operation = plan.clauses[0].operations[0]
            const invocation = plan.invocations.get(JSON.stringify(operation))
            plan.invocations.delete(JSON.stringify(operation))
            operation.scope = mutant === 'scope-account-to-programme'
              ? plan.registry.scope({ kind:'programme', programId:'p-a' })
              : plan.registry.scope({ kind:'account' })
            invocation.operation = operation
            plan.invocations.set(JSON.stringify(operation), invocation)
          }
        }
        return plan
      },
    }))
    mock.module('@/lib/campus-minimal-binding', () => ({
      readCampusMinimalBinding:async(session,services) => {
        bindingReads++; assert.equal(session.id,'owner'); assert.deepEqual(services,['today.tasks'])
        return { context, binding, minimalBinding:true }
      },
    }))
    mock.module('@/lib/supervisor-records', () => ({
      supervisorRecords:async(_req,q,_old,bind) => {
        supervisorReads++; bind?.(binding)
        return { context, reply:{ desk:q.desk, intent:'unknown', answer:'', actions:[] } }
      },
    }))
    mock.module('@/lib/campus-access', () => ({ accessUser:async()=>user, libraryAllowedForUser:async()=>true }))
    mock.module('@/lib/campus-today-reader', () => ({
      campusTodayResponse:async() => {
        todayReads++
        return Response.json({ accountId:'owner', checkedAt:new Date().toISOString(), tasks:[
          { kind:'assignment', programId:'p-a', programTitle:'برنامج الاختبار', resourceId:'task-a',
            title:'QA task', dueAt:new Date(Date.now()+3600000).toISOString() },
        ]})
      },
    }))
    mock.module('@/lib/campus-finance-facts', () => ({
      readCampusFinanceFacts:async() => { financeReads++; throw Error('mismatched finance read') },
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete:async opts => {
      if (opts.system.includes('عقل فهم واحد')) {
        understanding++
        const input = JSON.parse(opts.history[0].text)
        return JSON.stringify({ mode:'tools', decisions:[
          { index:1, text:input.question, polarity:'positive', owner:'self', service:'today.tasks',
            scope:mutant === 'scope-programme-to-account' ? 'programme' : 'account', confidence:0.95 },
        ]})
      }
      compose++
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      assert.ok(frames.length > 0)
      return frames.map(f=>f[1]+'\nبحسب سجلك '+[...f[4].matchAll(/\{\{F\d+\}\}/g)].map(m=>m[0]).join(' و')+'\n'+f[5]).join('\n')
    }}))
    const { POST } = await import('./src/app/api/campus/talk/route')
    const ask = async question => {
      todayReads = 0; financeReads = 0; compose = 0; understanding = 0; supervisorReads = 0; bindingReads = 0
      const response = await POST(new Request('http://localhost/api/campus/talk', {
        method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({ desk:'reception', programId:'p-a', question }),
      }))
      const body = await response.json()
      assert.equal(response.status,200,JSON.stringify(body))
      return body
    }
    // Malformed profiles fail closed before understanding, context or
    // any reader, even for a negated appeal request. Only explicit
    // ai===false may enter the legacy supervisorRecords path.
    for (const bad of [{}, { ai:'true' }, { ai:null }, null]) {
      profile = bad; mutant = 'none'
      const body = await ask('لا تعرض التماس الامتحان')
      assert.equal(body.outcome,'unavailable',JSON.stringify(bad)+' '+JSON.stringify(body))
      assert.match(body.answer,/لم أقرأ أي سجل/)
      assert.deepEqual([understanding,supervisorReads,bindingReads,todayReads,financeReads,compose],[0,0,0,0,0,0],JSON.stringify(bad))
    }
    profile = { ai:false, voice:false, faq:[], instructions:'' }
    const legacy = await ask('شو علي اليوم؟')
    assert.notEqual(legacy.outcome,'answer',JSON.stringify(legacy))
    assert.deepEqual([understanding,supervisorReads,bindingReads,todayReads,financeReads,compose],[0,1,0,0,0,0])
    // Final-operation allowlist: a rebuilt plan whose operation service
    // or field differs from the AI decision at that sourceIndex must
    // clarify with zero reader/compose calls, not execute on the
    // strength of the rebuild alone.
    profile = { ai:true, voice:false, faq:[], instructions:'' }
    for (const next of ['service','field','scope-account-to-programme','scope-programme-to-account']) {
      mutant = next
      const body = await ask('شو علي اليوم؟')
      assert.equal(body.outcome,'clarify',next+' '+JSON.stringify(body))
      assert.match(body.answer,/حدّد/); assert.match(body.answer,/لم أقرأ أي سجل/)
      assert.deepEqual([understanding,supervisorReads,bindingReads,todayReads,financeReads,compose],[1,0,1,0,0,0],next)
    }
    mutant = 'none'
    const normal = await ask('شو علي اليوم؟')
    assert.equal(normal.outcome,'answer',JSON.stringify(normal))
    assert.deepEqual([understanding,supervisorReads,bindingReads,todayReads,financeReads,compose],[1,0,1,3,0,1])
  `])
  if (child.exitCode !== 0) throw new Error(child.stderr.toString() + child.stdout.toString())
})
