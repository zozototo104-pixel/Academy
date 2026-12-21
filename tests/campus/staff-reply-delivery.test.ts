import { expect, test } from 'bun:test'

test('staff reply emergency names AI failure instead of delivering a ready fact', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    let role = 'ADMIN'
    let fact = ''
    mock.module('@/lib/campus-hub', () => ({
      countCampus: async () => null,
      deskProfile: async () => ({ ai: true, faq: [] }),
    }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/supervisor-records', () => ({
      supervisorRecords: async () => ({
        context: { role, name: 'Synthetic actor', programs: [{ title: 'عنوان البرنامج' }], staffFacts: { requests: fact } },
        reply: { desk: 'administration', intent: 'staff', answer: fact, actions: [] },
      }),
    }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => '',
      buildPlatformAgentSystem: () => '',
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async () => { throw Error('Synthetic provider unavailable') } }))
    const { POST } = await import('./src/app/api/campus/talk/route')
    const ask = async () => {
      const response = await POST(new Request('https://campus.invalid/api/campus/talk', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ desk: 'administration', question: 'ما عدد الطلبات المفتوحة؟' }),
      }))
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
  `], { cwd: process.cwd() })
  const stderr = run.stderr.toString()
  expect(run.exitCode).toBe(0)
  expect(stderr).toContain('[campus-reply] phrasing_failed')
  expect(stderr).toContain('provider_error')
  expect(stderr).not.toMatch(/Synthetic|ما عدد الطلبات|طلبات المراجعة|عنوان البرنامج/)
})
