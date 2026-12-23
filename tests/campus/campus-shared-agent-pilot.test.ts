import { describe, expect, test } from 'bun:test'
import {
  CampusSharedAgentPilotDeliveryGate,
  runCampusSharedAgentPilot,
  type CampusSharedAgentPilotBinding,
  type CampusSharedAgentPilotComplete,
  type CampusSharedAgentPilotFact,
  type CampusSharedAgentPilotReader,
} from '../../src/lib/campus-shared-agent-pilot'
import type { TextAiCallOpts } from '../../src/lib/text-ai'

const binding = (overrides: Partial<CampusSharedAgentPilotBinding> = {}): CampusSharedAgentPilotBinding => ({
  accountId: 'synthetic-account-a',
  programId: 'synthetic-program-a',
  sessionGeneration: 1,
  requestId: 'request-a',
  employeeId: 'admissions-officer',
  ...overrides,
})

const fact = (value: string, overrides: Partial<CampusSharedAgentPilotFact> = {}): CampusSharedAgentPilotFact => ({
  id: 'official-fact',
  label: 'المعلومة الرسمية',
  value,
  visibility: 'public',
  source: 'official-public',
  ...overrides,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function simulatedComplete(
  planner: unknown,
  composition = 'المعلومة الرسمية هي {{F1}}.',
  calls: TextAiCallOpts[] = [],
): CampusSharedAgentPilotComplete {
  return async (opts) => {
    calls.push(opts)
    return opts.json ? JSON.stringify(planner) : composition
  }
}

const oneClause = {
  clauses: [{ polarity: 'positive', owner: 'self', service: 'programs.catalog' }],
}

describe('campus shared-agent pilot', () => {
  test('planner -> injected official reader -> masked composition, with binding ids outside prompts', async () => {
    const calls: TextAiCallOpts[] = []
    const order: string[] = []
    const complete: CampusSharedAgentPilotComplete = async (opts) => {
      calls.push(opts)
      order.push(opts.json ? 'planner' : 'composition')
      return opts.json ? JSON.stringify(oneClause) : 'البرنامج الرسمي المتاح هو {{F1}}.'
    }
    const readOfficial: CampusSharedAgentPilotReader = async ({ service, binding: bound }) => {
      order.push(`reader:${service}`)
      expect(bound).toEqual(binding())
      return [fact('برنامج اصطناعي عام')]
    }

    const result = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة المتاحة؟',
      binding: binding(),
      complete,
      readOfficial,
      isBindingCurrent: () => true,
    })

    expect(result).toEqual({
      status: 'answered',
      requestId: 'request-a',
      employeeId: 'admissions-officer',
      services: ['programs.catalog'],
      answer: 'البرنامج الرسمي المتاح هو برنامج اصطناعي عام.',
      composition: 'model',
    })
    expect(order).toEqual(['planner', 'reader:programs.catalog', 'composition'])
    expect(calls).toHaveLength(2)
    expect(calls[0].json).toBe(true)
    expect(calls[0].purpose).toBe('CHAT')
    expect(calls[0].taskLevel).toBe('GENERAL')
    const prompts = JSON.stringify(calls)
    expect(prompts).not.toContain('synthetic-account-a')
    expect(prompts).not.toContain('synthetic-program-a')
    expect(prompts).not.toContain('request-a')
    expect(JSON.stringify(calls[1])).not.toContain('برنامج اصطناعي عام')
    expect(JSON.stringify(calls[1])).toContain('{{F1}}')
  })

  test('compound clauses keep question order and dedupe repeated services', async () => {
    const readServices: string[] = []
    const result = await runCampusSharedAgentPilot({
      question: 'شو البرامج وكيف أقدم طلب؟',
      binding: binding(),
      complete: simulatedComplete({
        clauses: [
          { polarity: 'positive', owner: 'self', service: 'programs.catalog' },
          { polarity: 'positive', owner: 'self', service: 'admissions.application_help' },
          { polarity: 'positive', owner: 'self', service: 'programs.catalog' },
        ],
      }, 'أولًا {{F1}}، وبعدها {{F2}}.'),
      readOfficial: async ({ service }) => {
        readServices.push(service)
        return [fact(service === 'programs.catalog' ? 'برنامج عام' : 'خطوات عامة')]
      },
      isBindingCurrent: () => true,
    })

    expect(readServices).toEqual(['programs.catalog', 'admissions.application_help'])
    expect(result.status).toBe('answered')
    if (result.status === 'answered') {
      expect(result.services).toEqual(['programs.catalog', 'admissions.application_help'])
      expect(result.answer).toBe('أولًا برنامج عام، وبعدها خطوات عامة.')
    }
  })

  test.each([
    ['negative', { clauses: [{ polarity: 'negative', owner: 'self', service: 'programs.catalog' }] }],
    ['other person', { clauses: [{ polarity: 'positive', owner: 'other', service: 'programs.catalog' }] }],
    ['unknown owner', { clauses: [{ polarity: 'positive', owner: 'unknown', service: 'programs.catalog' }] }],
    ['unknown service', { clauses: [{ polarity: 'positive', owner: 'self', service: null }] }],
    ['unallowlisted service', { clauses: [{ polarity: 'positive', owner: 'self', service: 'finance.invoices' }] }],
    ['extra planner key', { clauses: [{ polarity: 'positive', owner: 'self', service: 'programs.catalog', accountId: 'x' }] }],
    ['extra top-level key', { clauses: oneClause.clauses, answer: 'invented' }],
    ['too many clauses', { clauses: Array.from({ length: 4 }, () => oneClause.clauses[0]) }],
  ])('%s clarifies before the official reader', async (_name, planner) => {
    let reads = 0
    const result = await runCampusSharedAgentPilot({
      question: 'سؤال عام اصطناعي',
      binding: binding(),
      complete: simulatedComplete(planner),
      readOfficial: async () => { reads++; return [fact('عام')] },
      isBindingCurrent: () => true,
    })
    expect(result.status).toBe('clarify')
    expect(reads).toBe(0)
  })

  test('malformed planner JSON clarifies before reading', async () => {
    let reads = 0
    const result = await runCampusSharedAgentPilot({
      question: 'سؤال عام اصطناعي',
      binding: binding(),
      complete: async () => 'not json',
      readOfficial: async () => { reads++; return [fact('عام')] },
      isBindingCurrent: () => true,
    })
    expect(result.status).toBe('clarify')
    expect(reads).toBe(0)
  })

  test.each([
    'راسلني على synthetic@example.test',
    'رقم هويتي 12345678',
    'كلمة السر synthetic',
    'افتح https://example.invalid/private',
  ])('private-looking public-pilot question stops before planner and reader: %s', async (question) => {
    let calls = 0
    let reads = 0
    const result = await runCampusSharedAgentPilot({
      question,
      binding: binding(),
      complete: async () => { calls++; return JSON.stringify(oneClause) },
      readOfficial: async () => { reads++; return [fact('عام')] },
      isBindingCurrent: () => true,
    })
    expect(result.status).toBe('clarify')
    expect(calls).toBe(0)
    expect(reads).toBe(0)
  })

  test('reader cannot smuggle private, unbound, or extra-field facts into composition', async () => {
    for (const facts of [
      [fact('عام', { visibility: 'private' as never })],
      [fact('عام', { source: 'account-record' as never })],
      [{ ...fact('عام'), accountId: 'synthetic-account-a' } as CampusSharedAgentPilotFact],
      [fact('synthetic@example.test')],
    ]) {
      let calls = 0
      const result = await runCampusSharedAgentPilot({
        question: 'شو البرامج العامة؟',
        binding: binding(),
        complete: async (opts) => {
          calls++
          return opts.json ? JSON.stringify(oneClause) : '{{F1}}'
        },
        readOfficial: async () => facts,
        isBindingCurrent: () => true,
      })
      expect(result.status).toBe('unavailable')
      expect(calls).toBe(1)
    }
  })

  test.each([
    'الرسوم 500 دولار {{F1}}',
    'افتح https://example.invalid {{F1}}',
    'جواب بلا رمز',
    '{{F1}} {{F1}}',
    '{{F1}} {{F2}}',
    'مجانًا ومضمون {{F1}}',
  ])('unsafe composition falls back to selected official facts only: %s', async (composition) => {
    const result = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: binding(),
      complete: simulatedComplete(oneClause, composition),
      readOfficial: async () => [fact('برنامج عام مختار')],
      isBindingCurrent: () => true,
    })
    expect(result.status).toBe('answered')
    if (result.status === 'answered') {
      expect(result.composition).toBe('official-fallback')
      expect(result.answer).toBe('المعلومة الرسمية: برنامج عام مختار')
    }
  })

  test('planner failure clarifies, reader failure is unavailable, composition failure uses official fallback', async () => {
    const plannerFailure = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: binding(),
      complete: async () => { throw new Error('simulated planner failure') },
      readOfficial: async () => [fact('عام')],
      isBindingCurrent: () => true,
    })
    expect(plannerFailure.status).toBe('clarify')

    const readerFailure = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: binding(),
      complete: simulatedComplete(oneClause),
      readOfficial: async () => { throw new Error('simulated reader failure') },
      isBindingCurrent: () => true,
    })
    expect(readerFailure.status).toBe('unavailable')

    const compositionFailure = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: binding(),
      complete: async (opts) => {
        if (opts.json) return JSON.stringify(oneClause)
        throw new Error('simulated composition failure')
      },
      readOfficial: async () => [fact('برنامج عام')],
      isBindingCurrent: () => true,
    })
    expect(compositionFailure.status).toBe('answered')
    if (compositionFailure.status === 'answered') {
      expect(compositionFailure.composition).toBe('official-fallback')
      expect(compositionFailure.answer).toContain('برنامج عام')
    }
  })

  test('planner and reader timeouts fail closed without invented facts', async () => {
    const never = () => new Promise<never>(() => {})
    const plannerTimeout = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: binding(),
      complete: never,
      readOfficial: async () => [fact('عام')],
      isBindingCurrent: () => true,
      timeoutMs: 5,
    })
    expect(plannerTimeout.status).toBe('clarify')

    const readerTimeout = await runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: binding(),
      complete: simulatedComplete(oneClause),
      readOfficial: never,
      isBindingCurrent: () => true,
      timeoutMs: 5,
    })
    expect(readerTimeout.status).toBe('unavailable')
  })
})

describe('campus shared-agent pilot late and concurrency binding', () => {
  test('late answer after program switch or logout is stale and carries no official fact', async () => {
    for (const event of ['program-switch', 'logout'] as const) {
      let current = true
      const readerGate = deferred<readonly CampusSharedAgentPilotFact[]>()
      const pending = runCampusSharedAgentPilot({
        question: 'شو البرامج العامة؟',
        binding: binding({ requestId: `late-${event}` }),
        complete: simulatedComplete(oneClause),
        readOfficial: async () => readerGate.promise,
        isBindingCurrent: () => current,
      })
      await Promise.resolve()
      current = false
      readerGate.resolve([fact(`حقيقة ${event}`)])
      const result = await pending
      expect(result.status).toBe('stale')
      expect(result.answer).not.toContain(`حقيقة ${event}`)
    }
  })

  test('two accounts, same employee, reverse completion: each final answer stays with its binding', async () => {
    const gates = new Map<string, ReturnType<typeof deferred<readonly CampusSharedAgentPilotFact[]>>>()
    const run = (bound: CampusSharedAgentPilotBinding) => runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: bound,
      complete: simulatedComplete(oneClause),
      readOfficial: async ({ binding: readerBinding }) => {
        const gate = deferred<readonly CampusSharedAgentPilotFact[]>()
        gates.set(readerBinding.requestId, gate)
        return gate.promise
      },
      isBindingCurrent: () => true,
    })

    const first = run(binding({ requestId: 'request-first' }))
    const second = run(binding({
      accountId: 'synthetic-account-b',
      programId: 'synthetic-program-b',
      sessionGeneration: 2,
      requestId: 'request-second',
    }))
    while (gates.size < 2) await new Promise((resolve) => setTimeout(resolve, 0))
    gates.get('request-second')?.resolve([fact('حقيقة الحساب الثاني')])
    gates.get('request-first')?.resolve([fact('حقيقة الحساب الأول')])

    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(firstResult.status).toBe('answered')
    expect(secondResult.status).toBe('answered')
    if (firstResult.status === 'answered' && secondResult.status === 'answered') {
      expect(firstResult.answer).toContain('حقيقة الحساب الأول')
      expect(firstResult.answer).not.toContain('حقيقة الحساب الثاني')
      expect(secondResult.answer).toContain('حقيقة الحساب الثاني')
      expect(secondResult.answer).not.toContain('حقيقة الحساب الأول')
    }
  })

  test('delivery gate allows one final per complete binding and rejects invalidated generations', async () => {
    const gate = new CampusSharedAgentPilotDeliveryGate()
    const firstBinding = binding()
    const run = (bound: CampusSharedAgentPilotBinding) => runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: bound,
      complete: simulatedComplete(oneClause),
      readOfficial: async () => [fact('برنامج عام')],
      isBindingCurrent: () => true,
      deliveryGate: gate,
    })

    expect((await run(firstBinding)).status).toBe('answered')
    expect((await run(firstBinding)).status).toBe('stale')

    const switched = binding({ programId: 'synthetic-program-b', sessionGeneration: 2, requestId: 'request-switched' })
    gate.invalidate(switched)
    expect((await run(switched)).status).toBe('stale')

    const returned = binding({ sessionGeneration: 3, requestId: 'request-returned' })
    expect((await run(returned)).status).toBe('answered')
  })

  test('concurrent duplicate retries produce exactly one answered final', async () => {
    const gate = new CampusSharedAgentPilotDeliveryGate()
    const bound = binding({ requestId: 'request-retry' })
    const run = () => runCampusSharedAgentPilot({
      question: 'شو البرامج العامة؟',
      binding: bound,
      complete: simulatedComplete(oneClause),
      readOfficial: async () => [fact('برنامج عام')],
      isBindingCurrent: () => true,
      deliveryGate: gate,
    })
    const results = await Promise.all([run(), run(), run()])
    expect(results.filter((result) => result.status === 'answered')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'stale')).toHaveLength(2)
  })
})
