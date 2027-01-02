import { expect, test } from 'bun:test'

test('campus distinguishes an unavailable signed-in session lookup from a true guest', () => {
  const run = Bun.spawnSync([process.execPath, '-e', `
    import { mock } from 'bun:test'
    import assert from 'node:assert/strict'
    import { NextRequest } from 'next/server'
    let mode = 'guest', modelCalls = 0, officeCalls = 0, studentReads = 0
    const empty = { findMany: async () => [], findFirst: async () => null, findUnique: async () => null,
      count: async () => 0, groupBy: async () => [] }
    mock.module('next/headers', () => ({
      headers: async () => new Headers(),
      cookies: async () => ({
        get: key => key === 'aact_session' && mode !== 'guest' ? { value: 'qa-session-fixture' } : undefined,
        set: () => {},
      }),
    }))
    mock.module('@/lib/db', () => ({ db: new Proxy({
      session: {
        findFirst: async () => {
          if (mode === 'unavailable') throw Error('synthetic private database issue')
          if (mode === 'missing') return null
          return {
            id: 'synthetic-session', userId: 'synthetic-account', expiresAt: new Date(Date.now() + 60_000),
            user: { id: 'synthetic-account', name: 'Synthetic Account', lastActivityAt: new Date(),
              email: 'qa@example.invalid', emailVerifiedAt: mode === 'unverified' ? null : new Date(),
              role: mode === 'visitor' ? 'VISITOR' : 'STUDENT',
              status: mode === 'disabled' ? 'SUSPENDED' : 'ACTIVE' },
          }
        },
        deleteMany: async () => ({ count: 1 }),
      },
      payment: { ...empty, findMany: async () => { studentReads++; return [] } },
    }, { get: (target, key) => Reflect.get(target, key) ?? empty }) }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => { officeCalls++; return { ai: true, voice: false, faq: [] } },
      countCampus: async () => {},
    }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => '', buildPlatformAgentSystem: () => 'Synthetic fixture',
    }))
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async () => { modelCalls++; return null } }))
    const { getSessionUserForStatus } = await import('./src/lib/auth')
    const { GET } = await import('./src/app/api/campus/context/route')
    const { POST } = await import('./src/app/api/campus/talk/route')
    const context = () => GET(new NextRequest('https://campus.invalid/api/campus/context'))
    const talk = () => POST(new NextRequest('https://campus.invalid/api/campus/talk', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ desk: 'finance-scholarships', question: 'شو حالة فواتيري؟' }),
    }))
    for (const [fixture, role] of [
      ['guest', 'GUEST'], ['missing', 'GUEST'], ['visitor', 'VISITOR'], ['student', 'STUDENT'],
      ['unverified', 'UNVERIFIED'], ['disabled', 'DISABLED'],
    ]) {
      mode = fixture
      const response = await context()
      assert.equal(response.status, 200, fixture)
      assert.equal((await response.json()).role, role, fixture)
    }
    assert.ok(studentReads > 0, 'verified student must consult the private-reader fixture')
    mode = 'unavailable'
    studentReads = 0
    assert.equal(await getSessionUserForStatus(), null, 'other status callers keep the default contract')
    const responses = await Promise.all([context(), talk()])
    assert.deepEqual(responses.map(response => response.status), [503, 503])
    for (const response of responses) {
      assert.match(response.headers.get('cache-control') ?? '', /no-store/)
      const body = await response.json()
      assert.match(body.error, /تعذّر/)
      assert.doesNotMatch(JSON.stringify(body), /synthetic|GUEST|answer/)
    }
    assert.equal(modelCalls, 0)
    assert.equal(officeCalls, 0)
    assert.equal(studentReads, 0)
    mode = 'student'
    assert.equal((await (await context()).json()).role, 'STUDENT')
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (run.exitCode) throw Error(run.stderr.toString())
  expect(run.exitCode).toBe(0)
})
