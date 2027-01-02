import { expect, test } from 'bun:test'

// Exercise real handlers in a child runtime so no mock persists in other
// tests. Two AI stages are mocked separately: understanding first (closed
// service choice only), then composition from authorized reader facts.
test('campus endpoints ignore identity hints, isolate consecutive sessions and fail closed', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { NextRequest } from 'next/server'
    let actor = ''
    let contextReads = 0, bindingReads = 0, todayReads = 0
    let supervisionReads = 0, understandReads = 0, legacyReads = 0
    const user = () => actor ? {
      id: actor, role: 'STUDENT', status: 'ACTIVE',
      email: actor + '@example.test', emailVerifiedAt: new Date(),
    } : null
    const context = () => actor ? {
      role: 'STUDENT', name: actor, grantStatus: 'verified', cards: [],
      programs: [{ id: actor, title: 'Course-' + actor, state: 'active', study: true,
        supervisor: 'advisor-' + actor }],
    } : { role: 'GUEST', name: null, programs: [], cards: [], grantStatus: 'verified' }
    mock.module('@/lib/db', () => ({ db: { keyRateWindow: {
      upsert: async () => ({ count: 1 }), deleteMany: async () => ({ count: 0 }),
    } } }))
    mock.module('@/lib/auth', () => ({
      getSessionUserForStatus: async () => {
        if (actor === 'error') throw Error('private connection error')
        return user()
      },
      getCurrentUser: async () => user(),
    }))
    mock.module('@/lib/campus-context', () => ({
      readCampusContext: async () => {
        contextReads++
        if (actor === 'error') throw Error('private connection error')
        return context()
      },
      readCampusExamFacts: async () => ({ status: 'unavailable' }),
    }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => ({ ai: true, voice: false, faq: [] }),
      countCampus: async () => null,
    }))
    mock.module('@/lib/campus-access', () => ({
      accessUser: async () => user(), libraryAllowedForUser: async () => true,
      voicePermission: async () => 'member',
    }))
    mock.module('@/lib/supervisor-records', () => ({
      supervisorRecords: async () => { legacyReads++; throw Error('legacy path must not run') },
    }))
    mock.module('@/lib/campus-minimal-binding', () => ({
      readCampusMinimalBinding: async (session, services) => {
        bindingReads++
        assert.ok(services.length > 0)
        assert.equal(session?.id ?? null, actor || null)
        return {
          context: context(), minimalBinding: true,
          binding: {
            actorId: actor || null, role: actor ? 'STUDENT' : 'GUEST', publicProgramIds: [],
            enrolled: actor ? [{ programId: actor, enrollmentId: 'enr-' + actor }] : [],
            admissions: actor ? [{ programId: actor, admissionId: 'adm-' + actor }] : [],
            certificates: [],
          },
        }
      },
    }))
    mock.module('@/lib/campus-today-reader', () => ({
      campusTodayResponse: async (_request, scope) => {
        todayReads++
        // A this-programme agenda must reach the reader restricted to the
        // owned specified programme, never as an account-wide fallback.
        assert.equal(scope.kind, 'programme')
        assert.equal(scope.programId, actor)
        assert.equal(scope.actorId, actor)
        const now = Date.now()
        const task = (programId, title) => ({ kind: 'assignment', programId,
          programTitle: 'Course-' + programId, resourceId: 'task-' + programId,
          title, dueAt: new Date(now + 3600000).toISOString() })
        return Response.json({ accountId: actor, checkedAt: new Date(now).toISOString(), tasks: [
          task(actor, 'مهمة ' + actor),
          { kind: 'meeting', scope: 'general', resourceId: 'invite',
            title: 'دعوة شخصية', dueAt: new Date(now + 600000).toISOString() },
          task('other', 'مهمة أخرى'),
        ] })
      },
    }))
    const readSupervision = async (programId, scope) => {
        supervisionReads++
        assert.equal(scope.kind, 'programme')
        assert.equal(scope.programId, actor)
        assert.equal(programId, actor)
        return { status: 'ok', scope: 'program', truncated: false, supervision: [{
          programTitle: 'Course-' + actor, scopeState: 'verified', mode: 'HUMAN',
          supervisor: { state: 'verified', name: 'advisor-' + actor, messages: 1 },
          visibleResearchMessages: 0,
        }] }
    }
    mock.module('@/lib/campus-supervision-facts', () => ({
      readCampusSupervisionFacts: readSupervision,
      verifyCampusSupervisionFacts: async (snapshot, programId, scope) => {
        const fresh = await readSupervision(programId, scope)
        if (fresh.status === 'not_accessible') return 'denied'
        if (fresh.status !== 'ok') return 'unavailable'
        return JSON.stringify(fresh.supervision) === snapshot ? 'ok' : 'changed'
      },
    }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => '',
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async opts => {
      if (opts.system.includes('مراجعة دلالية أخيرة')) {
        const review = JSON.parse(opts.history.at(-1).text).unverifiedDraft
        assert.equal(review.mode, 'clarification')
        return JSON.stringify({review:'safe_no_record',institutionalClaim:false,speechAct:'neutral_clarification'})
      }
      if (opts.system.includes('عقل فهم واحد')) {
        understandReads++
        const input = JSON.parse(opts.history[0].text)
        assert.ok(!('actorId' in input) && !('programId' in input) && !('userId' in input))
        const service = input.question.includes('اليوم') ? 'today.tasks' : 'supervisor.notes'
        if(input.askerRole==='GUEST'&&service==='today.tasks')return JSON.stringify({mode:'clarification',reply:'بتقصد كيف تتابع مهام حسابك؟'})
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions: [{ index: 1, text: input.question,
          polarity: 'positive', owner: 'self', service, ...(service==='today.tasks'?{scope:/بهذا البرنامج|هالبرنامج|برنامجي/.test(input.question)?'programme':'account'}:{}), confidence: 0.95 }] })
      }
      const frames = [...opts.history[0].text.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      if (frames.length) return frames.map(frame => frame[1] + '\\nبحسب سجلك ' +
        [...frame[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(match => match[0]).join(' و') +
        '\\n' + frame[5]).join('\\n')
      return 'بحسب سجلك ' + [...opts.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)]
        .map(match => match[0]).join(' و')
    } }))
    const { GET } = await import('./src/app/api/campus/context/route')
    const { POST } = await import('./src/app/api/campus/talk/route')
    const check = async (response, status) => {
      assert.equal(response.status, status)
      assert.match(response.headers.get('cache-control'), /no-store/)
      assert.match(response.headers.get('vary'), /Cookie/i)
      assert.match(response.headers.get('vary'), /Authorization/i)
      return response.json()
    }
    const get = () => GET(new NextRequest('https://campus.invalid/api/campus/context?userId=alpha&programId=alpha', {
      headers: { 'x-user-id': 'alpha' },
    }))
    const ask = (programId, site = 'same-origin', question = 'من مشرفي؟') => POST(new NextRequest('https://campus.invalid/api/campus/talk?userId=alpha', {
      method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': site, 'x-user-id': 'alpha' },
      body: JSON.stringify({ desk: 'advisor', question, userId: 'alpha', programId,
        context: { name: 'injected' }, supervisor: 'injected', answer: 'injected' }),
    }))
    // A rejected explicit programme is an HTTP 403 or a denied/clarify
    // clause outcome, and in both forms no reader may run for it.
    const rejected = async (programId, question) => {
      const before = { todayReads, supervisionReads }
      const response = await ask(programId, 'same-origin', question)
      const body = await check(response, response.status)
      assert.ok(response.status === 403 ||
        (response.status === 200 && ['denied', 'clarify'].includes(body.outcome)),
        question + ' programId=' + programId + ' -> ' + response.status + ' ' + JSON.stringify(body))
      assert.equal(todayReads, before.todayReads, 'today reader must not run')
      assert.equal(supervisionReads, before.supervisionReads, 'supervision reader must not run')
      assert.ok(!JSON.stringify(body).includes('injected'))
      return body
    }
    await check(await ask('alpha', 'cross-site'), 400)
    assert.deepEqual([contextReads, bindingReads, todayReads, supervisionReads, understandReads],
      [0, 0, 0, 0, 0], 'cross-site request reads nothing')
    for (actor of ['alpha', 'beta', '']) {
      const own = actor || null
      const other = actor === 'alpha' ? 'beta' : 'alpha'
      const seenContext = await check(await get(), 200)
      assert.equal(seenContext.name, own)
      assert.deepEqual(seenContext.programs.map(program => program.id), actor ? [actor] : [])
      const beforeSupervision = supervisionReads
      const reply = await check(await ask(undefined), 200)
      assert.ok(!reply.answer.includes('injected'))
      if (actor) {
        assert.equal(reply.outcome, 'answer')
        assert.ok(reply.answer.includes('advisor-' + actor), reply.answer)
        assert.equal(supervisionReads, beforeSupervision + 3) // initial + guard re-reads
      } else {
        assert.ok(['denied', 'clarify'].includes(reply.outcome), JSON.stringify(reply))
        assert.equal(supervisionReads, beforeSupervision)
      }
      if (actor !== 'alpha') {
        assert.ok(!JSON.stringify({ seenContext, reply }).includes('advisor-alpha'))
        assert.ok(!JSON.stringify({ seenContext, reply }).includes('مهمة alpha'))
      }
      // Explicit unowned programme: rejected/clarified before any reader,
      // for a programme record and for a this-programme today agenda.
      // No fallback to the asker's own account programme or its tasks.
      const deniedSupervisor = await rejected(other, 'من مشرفي؟')
      assert.ok(!JSON.stringify(deniedSupervisor).includes('advisor-' + other))
      const deniedToday = await rejected(other, 'شو علي اليوم بهذا البرنامج؟')
      if (actor) assert.ok(!deniedToday.answer.includes('مهمة ' + actor), deniedToday.answer)
      assert.ok(!deniedToday.answer.includes('دعوة شخصية'), deniedToday.answer)
      const deniedSecond = await rejected(actor || other, 'شو علي اليوم في برنامجي الثاني؟')
      if (actor) assert.ok(!deniedSecond.answer.includes('مهمة ' + actor), deniedSecond.answer)
      if (actor) {
        // Owned specified programme: reader restricted to it, so only its
        // task is composed, not the personal invite or another programme.
        const beforeToday = todayReads
        const today = await check(await ask(actor, 'same-origin', 'شو علي اليوم بهذا البرنامج؟'), 200)
        assert.equal(today.outcome, 'answer', JSON.stringify(today))
        assert.ok(today.answer.includes('مهمة ' + actor), today.answer)
        assert.ok(!today.answer.includes('دعوة شخصية'), today.answer)
        assert.ok(!today.answer.includes('مهمة أخرى'), today.answer)
        assert.equal(todayReads, beforeToday + 3) // initial + guard re-reads
      }
    }
    assert.equal(legacyReads, 0, 'AI mode never enters the legacy record path')
    actor = 'error'
    for (const response of [await get(), await ask('alpha')]) {
      const body = await check(response, 503)
      assert.ok(!JSON.stringify(body).includes('private connection error'))
    }
  `], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' })
  if (result.exitCode !== 0) throw Error(result.stderr.toString() + result.stdout.toString())
  expect(result.exitCode).toBe(0)
})
