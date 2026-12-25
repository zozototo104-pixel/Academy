import { expect, test } from 'bun:test'

test('staff reply emergency names AI failure instead of delivering a ready fact', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let role = 'ADMIN'
    let fact = ''
    let limited = 0
    let understandFails = false
    const reads = { session: 0, profile: 0, binding: 0, reader: 0, understand: 0, compose: 0 }
    const resetReads = () => { for (const key of Object.keys(reads)) reads[key] = 0 }
    mock.module('@/lib/campus-hub', () => ({
      countCampus: async () => null,
      deskProfile: async () => { reads.profile++; return { ai: true, faq: [] } },
    }))
    mock.module('@/lib/campus-rate-limit', () => ({
      campusRateLimitResponse: async () => limited
        ? Response.json({ error: 'rate limited' }, { status: limited, headers: { 'Retry-After': '15' } })
        : null,
    }))
    mock.module('@/lib/supervisor-records', () => ({
      supervisorRecords: async () => { reads.reader++; return {
        context: { role, name: 'Synthetic actor', programs: [{ title: 'عنوان البرنامج' }], staffFacts: { requests: fact } },
        reply: { desk: 'administration', intent: 'staff', answer: fact, actions: [] },
      } },
    }))
    mock.module('@/lib/auth', () => {
      const user = () => ({ id: 'staff-qa', role, status: 'ACTIVE', email: 'staff@example.test', emailVerifiedAt: new Date() })
      return {
        getSessionUserForStatus: async () => { reads.session++; return user() },
        getCurrentUser: async () => user(),
      }
    })
    mock.module('@/lib/campus-access', () => ({
      accessUser: async () => ({ id: 'staff-qa', role, status: 'ACTIVE' }),
      libraryAllowedForUser: async () => true,
    }))
    mock.module('@/lib/campus-minimal-binding', () => ({
      readCampusMinimalBinding: async (user, services) => {
        reads.binding++
        assert.equal(user.role, role); assert.ok(services.length > 0)
        return {
          context: { role, name: 'Synthetic actor', programs: [{ id: 'p', title: 'عنوان البرنامج', state: 'active', supervisor: null }],
            cards: [], staffFacts: { requests: fact }, grantStatus: 'verified' },
          binding: { actorId: 'staff-qa', role, publicProgramIds: [], enrolled: [], admissions: [], certificates: [],
            supervisorRosterDigest: 'qa-digest', supervisorPrograms: [{ id: 'p', title: 'عنوان البرنامج' }] },
          minimalBinding: true,
        }
      },
    }))
    mock.module('@/lib/campus-admin-facts', () => ({
      readCampusAdminFields: async (fields, scope) => {
        reads.reader++
        assert.equal(scope.actorId, 'staff-qa')
        return { status: 'ok', counts: Object.fromEntries(fields.map(f => [f, Number(fact.match(/\d+/)?.[0] ?? 0)])) }
      },
      readCampusAdminFacts: async () => { throw Error('must read the selected field only') },
    }))
    mock.module('@/lib/campus-supervisor-facts', () => ({
      readCampusSupervisorFields: async (fields, scope) => {
        reads.reader++
        assert.equal(scope.actorId, 'staff-qa')
        return { status: 'ok', counts: Object.fromEntries(fields.map(f => [f, Number(fact.match(/\d+/)?.[0] ?? 0)])) }
      },
      readCampusSupervisorFacts: async () => { throw Error('must read the selected field only') },
      campusSupervisorRosterMatches: async () => true,
    }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => '',
      buildPlatformAgentSystem: () => '',
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async opts => {
      if (opts.system.includes('عقل فهم واحد')) {
        reads.understand++
        if (understandFails) throw Error('Synthetic provider unavailable')
        const input = JSON.parse(opts.history[0].text)
        const decision = role === 'ADMIN'
          ? { service: 'admin.transactions', field: 'pendingAdmissions' }
          : { service: 'supervisor.students', field: 'pendingOfficeRequests' }
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({decisions: [{ index: 1, text: input.question, polarity: 'positive',
          owner: 'self', ...decision, confidence: 0.95 }] })
      }
      reads.compose++
      throw Error('Synthetic provider unavailable')
    } }))
    const { POST } = await import('./src/app/api/campus/talk/route')
    const askRaw = () => POST(new Request('https://campus.invalid/api/campus/talk', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ desk: 'administration', question: 'ما عدد الطلبات المفتوحة؟' }),
    }))
    const ask = async () => {
      const response = await askRaw()
      assert.equal(response.status, 200)
      return response.json()
    }
    for (const currentRole of ['ADMIN', 'SUPERVISOR']) {
      role = currentRole
      for (const count of [2, 7]) {
        fact = 'طلبات المراجعة المفتوحة من السجل: ' + count
        const reply = await ask()
        assert.equal(reply.source, 'records')
        assert.match(reply.answer, /تعذّر/)
        assert.ok(!reply.answer.includes(fact))
      }
    }
    fact = 'عنوان البرنامج'
    assert.match((await ask()).answer, /تعذّر/)
    // Understanding-stage failure: unavailable before binding/reader/compose,
    // with only a safe diagnostic class on stderr (asserted below).
    role = 'ADMIN'
    fact = 'طلبات المراجعة المفتوحة من السجل: 7'
    resetReads()
    understandFails = true
    const misunderstood = await ask()
    understandFails = false
    assert.equal(misunderstood.outcome, 'unavailable')
    assert.match(misunderstood.answer, /تعذّر فهم/)
    assert.ok(!misunderstood.answer.includes(fact))
    assert.equal(reads.understand, 1)
    assert.deepEqual([reads.binding, reads.reader, reads.compose], [0, 0, 0])
    // Rate limiting (429 over-limit, 503 store unavailable) stops the
    // request before session, profile, understanding or any record read.
    for (const status of [429, 503]) {
      resetReads()
      limited = status
      const response = await askRaw()
      limited = 0
      assert.equal(response.status, status)
      assert.equal(response.headers.get('retry-after'), '15')
      assert.ok(!(await response.text()).includes(fact))
      assert.deepEqual(reads, { session: 0, profile: 0, binding: 0, reader: 0, understand: 0, compose: 0 })
    }
  `], { cwd: process.cwd() })
  const stderr = run.stderr.toString()
  expect(run.exitCode).toBe(0)
  expect(stderr).toContain('[campus-reply] phrasing_failed')
  expect(stderr).toContain('[campus-reply] understanding_failed')
  expect(stderr).toContain('provider_error')
  expect(stderr).not.toMatch(/Synthetic|ما عدد الطلبات|طلبات المراجعة|عنوان البرنامج/)
})
