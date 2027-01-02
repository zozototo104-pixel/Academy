import { test, expect } from 'bun:test'
import {
  CAMPUS_COMPOSITION_RESERVE_MS,
  CAMPUS_DIALOGUE_REQUEST_TIMEOUT_MS,
  CAMPUS_REPLY_CLIENT_TIMEOUT_MS,
  CAMPUS_REPLY_COMPOSE_TIMEOUT_MS,
  campusUnderstandingDeadlineMs,
} from '../../src/lib/campus-reply-timeout'
import { __testEmptyOrOversizedLikeForTests } from '../../src/lib/text-ai'

test('understanding budget reserves one composition attempt from the shared deadline', () => {
  const deadlineMs = 1_000_000 + CAMPUS_DIALOGUE_REQUEST_TIMEOUT_MS
  expect(CAMPUS_DIALOGUE_REQUEST_TIMEOUT_MS).toBe(100_000)
  expect(CAMPUS_REPLY_CLIENT_TIMEOUT_MS).toBe(110_000)
  expect(CAMPUS_REPLY_COMPOSE_TIMEOUT_MS).toBe(52_000)
  expect(CAMPUS_COMPOSITION_RESERVE_MS).toBe(20_000)
  expect(campusUnderstandingDeadlineMs(deadlineMs)).toBe(deadlineMs - 20_000)
})

test('empty/oversized classifier covers Groq actual reduce-length text', () => {
  expect(__testEmptyOrOversizedLikeForTests(new Error('GROQ_EMPTY_RESPONSE'))).toBe(true)
  expect(__testEmptyOrOversizedLikeForTests(Object.assign(new Error('payload too large'), { status: 413 }))).toBe(true)
  expect(__testEmptyOrOversizedLikeForTests(new Error('Please reduce the length of the messages or completion.'))).toBe(true)
  expect(__testEmptyOrOversizedLikeForTests(new Error('reduce length of messages/completion'))).toBe(true)
  expect(__testEmptyOrOversizedLikeForTests(new Error('rate limit exceeded'))).toBe(false)
  expect(__testEmptyOrOversizedLikeForTests(new Error('invalid api key'))).toBe(false)
})

// Real talk route path: understanding must receive the reserved deadline
// (shared 100s minus the 20s composition reserve) and the campus-only
// skip option, while composition keeps the full shared deadline. An
// understanding timeout fails closed with no record read and no
// local-plan fallback.
test('talk route caps understanding deadline, keeps composition reserve, fails closed', () => {
  const result = Bun.spawnSync([process.execPath, '-e', `
    import {mock} from 'bun:test'
    import assert from 'node:assert/strict'
    mock.module('next/server', () => ({ NextResponse:Response, NextRequest:Request }))
    mock.module('@/lib/campus-hub', () => ({
      deskProfile: async () => ({ ai:true, voice:false, instructions:'', faq:[] }),
      countCampus: async () => null,
    }))
    mock.module('@/lib/campus-rate-limit', () => ({ campusRateLimitResponse: async () => null }))
    mock.module('@/lib/auth', () => ({ getSessionUserForStatus: async () => null, getCurrentUser: async () => null }))
    let recordReads = 0
    mock.module('@/lib/supervisor-records', () => ({ supervisorRecords: async () => {
      recordReads++
      return { context:{name:null,role:'GUEST',programs:[],cards:[]}, reply:{desk:'reception',intent:'unknown',answer:'',actions:[]} }
    }}))
    mock.module('@/lib/campus-minimal-binding', () => ({ readCampusMinimalBinding: async () => {
      recordReads++
      return { context:{name:null,role:'GUEST',programs:[],cards:[]},
        binding:{actorId:null,role:'GUEST',publicProgramIds:[],enrolled:[],admissions:[]}, minimalBinding:true }
    }}))
    mock.module('@/lib/campus-context', () => ({ readCampusContext: async () => ({name:null,role:'GUEST',programs:[],cards:[]}) }))
    mock.module('@/lib/platform-agent', () => ({
      buildCampusPublicKnowledge: async () => 'OFFICIAL',
      buildPlatformAgentSystem: (role, data) => role + ' ' + data,
    }))
    const calls = []
    let understandingFails = false
    mock.module('@/lib/text-ai', () => ({ textAiComplete: async input => {
      calls.push({ at: Date.now(), deadlineMs: input.deadlineMs,
        skip: input.skipModelOnEmptyOrOversized, understanding: input.system.includes('عقل فهم واحد') })
      if (input.system.includes('عقل فهم واحد')) {
        if (understandingFails) throw Object.assign(new Error('AI_DEADLINE_EXCEEDED'), { status: 504 })
        const q = JSON.parse(input.history[0].text).question
        return (await import('./tests/campus/dialogue-model-fixtures.ts')).fixtureDialogue({
          selectedProgrammePresent: false,
          decisions: [{ index:1, text:q, polarity:'positive', owner:'public',
            service:'admissions.application_help', confidence:0.95 }],
        })
      }
      const frames = [...input.history[0].text.matchAll(/(\\[\\[C([A-Za-z0-9]+):(\\d+)\\]\\])([\\s\\S]*?)(\\[\\[\\/C\\2:\\3\\]\\])/g)]
      if (frames.length) return JSON.stringify({ nonce: frames[0][2], parts: frames.map(f => ({
        index: Number(f[3]),
        text: 'يمكنك متابعة الخطوات عبر مكتب القبول. ' + [...f[4].matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m => m[0]).join(' '),
      })) })
      const tokens = [...input.history[0].text.matchAll(/\\{\\{F\\d+\\}\\}/g)].map(m => m[0])
      return 'يمكنك متابعة الخطوات عبر مكتب القبول.' + (tokens.length ? ' ' + tokens.join(' ') : '')
    }}))
    const { POST } = await import('./src/app/api/campus/talk/route')
    const ask = () => POST(new Request('https://campus.invalid/api/campus/talk', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ desk:'admissions-officer', question:'كيف أختار التخصص المناسب إلي؟' }),
    })).then(r => r.json())

    const ok = await ask()
    assert.equal(ok.source, 'ai')
    const understanding = calls.filter(c => c.understanding)
    const composition = calls.filter(c => !c.understanding)
    assert.ok(understanding.length >= 1)
    assert.ok(composition.length >= 1)
    for (const c of calls) assert.equal(c.skip, true)
    // Understanding budget: ~80s from the request start (100s shared
    // minus the 20s composition reserve), never the full 100s.
    const uBudget = understanding[0].deadlineMs - understanding[0].at
    assert.ok(uBudget <= 80_000 && uBudget > 73_000, 'understanding budget ' + uBudget)
    // Composition keeps the full shared deadline, ~20s beyond understanding.
    const cBudget = composition[0].deadlineMs - composition[0].at
    assert.ok(cBudget > uBudget + 15_000, 'composition budget ' + cBudget)

    understandingFails = true
    const readsBefore = recordReads
    const failed = await ask()
    assert.equal(failed.outcome, 'unavailable')
    assert.equal(failed.reason, 'understanding_timeout')
    assert.equal(recordReads, readsBefore)
  `], { cwd: process.cwd(), stderr: 'pipe' })
  if (result.exitCode) throw new Error(result.stderr.toString())
  expect(result.exitCode).toBe(0)
})
