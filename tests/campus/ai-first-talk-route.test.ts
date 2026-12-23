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
        events.push('context')
        bind?.(binding)
        return { context, reply:{ desk:q.desk, intent:'unknown', answer:'', actions:[] } }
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
        return JSON.stringify({ decisions:[{
          index:1, text:currentQuestion, polarity:'positive', owner:'self',
          service:'today.tasks', confidence:0.95,
        }]})
      }
      events.push('compose')
      const frames=[...opts.history[0].text.matchAll(/(\[\[C([A-Za-z0-9]+):(\d+)\]\])([\s\S]*?)(\[\[\/C\2:\3\]\])/g)]
      assert.ok(frames.length > 0)
      assert.ok(opts.history[0].text.includes(currentQuestion), 'composition receives the original clause')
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
      assert.ok(first('understand') < first('context'), desk+' understand before context: '+events)
      assert.ok(first('understand') < first('reader'), desk+' understand before reader: '+events)
      assert.ok(first('reader') < first('compose'), desk+' reader before compose: '+events)
      assert.match(body.answer, /QA task/)
      return body
    }
    for (const desk of desks) await ask(desk, 'شو المطلوب مني هلا؟')
    // Ready-question buttons send their label through the same route.
    await ask('reception', 'شو عليّ اليوم؟')
    // Follow-ups carry the previous wording to understanding, then re-read fresh.
    await ask('finance-scholarships', 'طيب وهلا؟', 'شو المطلوب مني هلا؟')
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
