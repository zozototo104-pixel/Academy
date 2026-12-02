import assert from 'node:assert/strict'
import { __resetTextAiStateForTests, textAiComplete, textAiCompleteJson, textAiDiagnostics } from '../src/lib/text-ai'
import { scientificGroupResponseJsonSchema, parseScientificOutput } from '../src/lib/thesis-scientific-report'

type FetchCall = { url: string; init?: RequestInit }

const originalFetch = globalThis.fetch
const originalEnv = { ...process.env }

function resetEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key]
  }
  Object.assign(process.env, originalEnv)
}

async function withMockFetch(handler: (call: FetchCall) => Response | Promise<Response>, run: (calls: FetchCall[]) => Promise<void>) {
  __resetTextAiStateForTests()
  const calls: FetchCall[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = originalFetch
    resetEnv()
  }
}

async function criticalGeminiFailureFallsThroughToUnoRouter() {
  process.env.GEMINI_API_KEY = 'mock-gemini-key'
  process.env.UNOROUTER_API_KEY = 'mock-uno-key'
  process.env.OPENROUTER_API_KEY = 'mock-openrouter-key'
  process.env.TOPTOOLS_API_KEY = 'mock-toptools-key'
  process.env.RELAYROUTER_API_KEY = 'mock-relay-key'

  await withMockFetch(
    (call) => {
      if (call.url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ error: { message: 'quota exhausted' } }), { status: 429, headers: { 'content-type': 'application/json' } })
      }
      if (call.url.includes('api.unorouter.com') && call.url.includes('/api/pricing/catalog')) {
        return new Response(JSON.stringify({ data: [{ id: 'gpt-oss-120b', is_free: true, online: true, type: 'text' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (call.url.includes('api.unorouter.com') && call.url.includes('/chat/completions')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: 'academic-ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ error: { message: 'unexpected provider call' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    },
    async (calls) => {
      const result = await textAiComplete({ system: 'test', history: [{ role: 'user', text: 'test' }], taskLevel: 'ACADEMIC_CRITICAL' })
      assert.equal(result, 'academic-ok')
      assert.ok(calls.some((call) => call.url.includes('generativelanguage.googleapis.com')), 'Critical routing should try Gemini first')
      assert.ok(calls.some((call) => call.url.includes('api.unorouter.com') && call.url.includes('/chat/completions')), 'Critical routing should fall through to UnoRouter after Gemini quota failure')
      assert.equal(calls.filter((call) => call.url.includes('openrouter.ai') && call.url.includes('/chat/completions')).length, 0, 'Routing should stop once UnoRouter succeeds')
      assert.equal(calls.filter((call) => call.url.includes('top-tools-ai.com') && call.url.includes('/chat/completions')).length, 0, 'Routing should stop once UnoRouter succeeds')
      assert.equal(calls.filter((call) => call.url.includes('relayrouter.io') && call.url.includes('/chat/completions')).length, 0, 'Routing should stop once UnoRouter succeeds')
    }
  )
}

async function generalKeepsExistingGatewayBehavior() {
  process.env.AI_TEXT_PROVIDER = 'UNOROUTER'
  process.env.UNOROUTER_API_KEY = 'mock-uno-key'
  process.env.UNOROUTER_TEXT_MODEL = 'gpt-oss-120b:free'

  await withMockFetch(
    (call) => {
      if (call.url.includes('/api/pricing/catalog') || /\/models(?:\?|$)/.test(call.url)) {
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (calls) => {
      const result = await textAiComplete({ system: 'test', history: [{ role: 'user', text: 'test' }], taskLevel: 'GENERAL' })
      assert.equal(result, 'ok')
      assert.ok(calls.some((call) => call.url.includes('api.unorouter.com')), 'General routing should retain configured gateway behavior')
    }
  )
}

async function invalidAcademicAllowlistIsRejected() {
  process.env.GEMINI_API_KEY = 'mock-gemini-key'
  process.env.AI_ACADEMIC_ALLOWLIST = 'OPENROUTER:auto,UNOROUTER:gpt-oss-120b:free'

  await withMockFetch(
    () => new Response('{}', { status: 500 }),
    async (calls) => {
      await assert.rejects(
        () => textAiComplete({ system: 'test', history: [{ role: 'user', text: 'test' }], taskLevel: 'ACADEMIC_CRITICAL' }),
        (error: any) => error?.code === 'AI_ACADEMIC_PROVIDER_UNAVAILABLE'
      )
      assert.ok(calls.some((call) => call.url.includes('generativelanguage.googleapis.com')), 'Invalid allowlist entries must not disable the academic fallback chain')
      assert.equal(calls.filter((call) => call.url.includes('openrouter.ai') && String(call.init?.body || '').includes('"model":"auto"')).length, 0, 'Academic routing must never call OpenRouter with model auto')
    }
  )
}

async function validationRejectionFallsThroughToNextModel() {
  process.env.GEMINI_API_KEY = 'mock-gemini-key'
  process.env.AI_ACADEMIC_ALLOWLIST = 'GEMINI:gemini-3.8-flash,GEMINI:gemini-3.5-flash'
  process.env.GEMINI_TEXT_MODEL = 'gemini-3.8-flash'

  await withMockFetch(
    (call) => {
      if (!call.url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ error: { message: 'unexpected provider call' } }), { status: 500, headers: { 'content-type': 'application/json' } })
      }
      const model = decodeURIComponent(call.url.match(/\/models\/([^:]+):generateContent/)?.[1] || '')
      const content = model === 'gemini-3.8-flash' ? 'weak-output' : 'validated-output'
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: content }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (calls) => {
      const result = await textAiComplete({
        system: 'test',
        history: [{ role: 'user', text: 'test' }],
        taskLevel: 'ACADEMIC_CRITICAL',
        validate: (text) => {
          if (text === 'weak-output') {
            const error: any = new Error('VALIDATION_REJECTED')
            error.code = 'VALIDATION_REJECTED'
            throw error
          }
        },
      })
      assert.equal(result, 'validated-output')
      const geminiCalls = calls.filter((call) => call.url.includes('generativelanguage.googleapis.com'))
      assert.ok(geminiCalls.length >= 2, 'Validation rejection must make the router try another model')
      assert.ok(geminiCalls.some((call) => !call.url.includes('gemini-3.8-flash')), 'A different Gemini model should be attempted after validation rejection')
    }
  )
}

async function draftValidationRejectionFallsThroughToNextModel() {
  process.env.GEMINI_API_KEY = 'mock-gemini-key'
  process.env.AI_ACADEMIC_ALLOWLIST = 'GEMINI:gemini-3.8-flash,GEMINI:gemini-3.5-flash'
  process.env.GEMINI_TEXT_MODEL = 'gemini-3.8-flash'

  await withMockFetch(
    (call) => {
      if (!call.url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ error: { message: 'unexpected provider call' } }), { status: 500, headers: { 'content-type': 'application/json' } })
      }
      const model = decodeURIComponent(call.url.match(/\/models\/([^:]+):generateContent/)?.[1] || '')
      const content = model === 'gemini-3.8-flash' ? 'draft-rejected' : 'draft-validated'
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: content }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    async (calls) => {
      const result = await textAiComplete({
        system: 'test',
        history: [{ role: 'user', text: 'test' }],
        taskLevel: 'ACADEMIC_DRAFT',
        validate: (text) => {
          if (text === 'draft-rejected') {
            const error: any = new Error('VALIDATION_REJECTED')
            error.code = 'VALIDATION_REJECTED'
            throw error
          }
        },
      })
      assert.equal(result, 'draft-validated')
      assert.ok(calls.filter((call) => call.url.includes('generativelanguage.googleapis.com')).length >= 2, 'Draft validation rejection must try the next model')
      const diagnostics = await textAiDiagnostics()
      assert.equal(diagnostics.cooldowns.some((item) => item.provider === 'GEMINI'), false, 'Validation rejection must not place a healthy Gemini key into cooldown')
    }
  )
}

async function runCase(name: string, test: () => Promise<void>) {
  console.log(`▶ ${name}`)
  try {
    await test()
  } catch (error) {
    console.error(`✖ ${name}`)
    try {
      const diagnostics = await textAiDiagnostics()
      console.error('recentAttempts:', JSON.stringify(diagnostics.recentAttempts, null, 2))
    } catch (diagnosticsError) {
      console.error('diagnostics unavailable:', diagnosticsError)
    }
    throw error
  }
}

async function scientificReportStructuredTransport() {
  process.env.GEMINI_API_KEY = 'mock-gemini-key'
  process.env.AI_TEXT_PROVIDER = 'GEMINI'
  process.env.AI_AUTO_MODE_ENABLED = 'false'
  process.env.AI_ACADEMIC_ALLOWLIST_STRICT = 'false'
  process.env.AI_ACADEMIC_ALLOWLIST = 'GEMINI:gemini-3.8-flash,GEMINI:gemini-3.5-flash-lite'
  process.env.GEMINI_TEXT_MODEL = 'gemini-3.8-flash'
  const finding = { assessment: 'Synthetic observation', evidence: [] }
  const report = {
    executiveSummary: finding, methodologySuitability: finding, literatureEvaluation: finding,
    resultsAlignment: finding, titleConsistency: finding, citationQuality: finding,
    strengths: [], weaknesses: [], readiness: { ...finding, level: 'INSUFFICIENT_EVIDENCE' },
  }
  const accepted = new Set(['gemini-3.8-flash', 'gemini-3.5-flash-lite'])
  const attempts: string[] = []
  await withMockFetch(
    call => {
      if (/\/models\?/.test(call.url) && !call.url.includes(':generateContent')) {
        return Response.json({ models: [...accepted, 'gemini-2.5-pro', 'gemini-computer-use-preview'].map(name => ({
          name: 'models/' + name, supportedGenerationMethods: ['generateContent'],
        })) })
      }
      const model = decodeURIComponent(call.url.match(/\/models\/([^:]+):generateContent/)?.[1] || '')
      assert.ok(accepted.has(model), 'Unapproved model reached the report transport: ' + model)
      const body = JSON.parse(String(call.init?.body))
      assert.equal(body.generationConfig.responseMimeType, 'application/json')
      assert.deepEqual(body.generationConfig.responseJsonSchema, scientificGroupResponseJsonSchema)
      attempts.push(model)
      const output = attempts.length === 1 ? JSON.stringify([report]) : JSON.stringify(report)
      return Response.json({ candidates: [{ content: { parts: [{ text: output }] } }] })
    },
    async () => {
      const raw = await textAiCompleteJson({
        system: 'Return one scientific group object', history: [{ role: 'user', text: 'Synthetic source' }],
        taskLevel: 'ACADEMIC_CRITICAL', purpose: 'ANALYSIS', taskType: 'THESIS_DIGEST',
        geminiResponseJsonSchema: scientificGroupResponseJsonSchema,
        validate: text => { parseScientificOutput(text) },
      })
      assert.deepEqual(parseScientificOutput(raw), report)
      assert.equal(attempts.length, 2)
      assert.equal(new Set(attempts).size, 2, 'Array response must fall through to another approved model')
    },
  )
}

async function main() {
  await runCase('scientificReportStructuredTransport', scientificReportStructuredTransport)
  await runCase('criticalGeminiFailureFallsThroughToUnoRouter', criticalGeminiFailureFallsThroughToUnoRouter)
  await runCase('generalKeepsExistingGatewayBehavior', generalKeepsExistingGatewayBehavior)
  await runCase('invalidAcademicAllowlistIsRejected', invalidAcademicAllowlistIsRejected)
  await runCase('validationRejectionFallsThroughToNextModel', validationRejectionFallsThroughToNextModel)
  await runCase('draftValidationRejectionFallsThroughToNextModel', draftValidationRejectionFallsThroughToNextModel)
  console.log('academic AI router guardrails: ok')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  globalThis.fetch = originalFetch
  resetEnv()
})
