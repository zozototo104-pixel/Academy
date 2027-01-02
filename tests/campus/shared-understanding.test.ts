import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
const completeWith = (decisions: unknown, seen?: string[]) => async (opts: any) => {
  seen?.push(opts.system + '\n' + opts.history[0].text)
  // Synthetic model decisions must use the same versioned turn contract as production.
  return JSON.stringify({ mode:'tools', decisions:Array.isArray(decisions)?decisions.map(d=>({scope:d.owner==='public'?'public':d.service==='admin.transactions'||d.service==='supervisor.students'?'account':'programme',...d})):decisions })
}
describe('shared campus understanding brain', () => {
  test('fresh student wording selects one bound service from the full original text', async () => {
    const seen: string[] = []
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟', desk: 'finance-scholarships' }],
      'STUDENT',
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence: 0.9 }], seen),
    )
    expect(result.selections.get(1)).toBe('assignments.list')
    expect(seen[0]).toContain('شو الشغل اللي عليّ أخلصه هلا؟')
  })
  test('negation, other person and unknown target never select a reader', async () => {
    const result = await selectCampusSharedUnderstanding(
      [
        { index: 1, operationText: 'ما تعرض فاتورتي' },
        { index: 2, operationText: 'شوف فاتورة زميلي' },
        { index: 3, operationText: 'شو وضع الشي اللي هناك؟' },
      ], 'STUDENT',
      completeWith([
        { index: 1, polarity: 'negative', owner: 'self', service: 'finance.invoices' },
        { index: 2, polarity: 'positive', owner: 'other', service: 'finance.invoices' },
        { index: 3, polarity: 'unknown', owner: 'unknown' },
      ]),
    )
    expect(result.selections.size).toBe(0)
    expect(result.blocked.get(1)).toBe('excluded')
    expect(result.blocked.get(2)).toBe('excluded')
    expect(result.blocked.get(3)).toBe('clarify')
    expect(result.clauseDecisions.map(d=>d.excludedReason)).toEqual(['refusal','foreign_owner',undefined])
  })
  test('role allowlist rejects admin service for a student', async () => {
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو وصلنا من الصبح؟' }], 'STUDENT',
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'admin.transactions', field: 'submittedApplicationsToday' }]),
    )
    expect(result.selections.size).toBe(0)
  })
  test('admin and supervisor decisions must carry a closed official field', async () => {
    const admin = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'كم طلب أُعيد تقديم مرفقاته اليوم؟', desk: 'administration' }], 'ADMIN',
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'admin.transactions', field: 'resubmittedDocumentsToday',counterScope:{topic:'admission_application',state:'documents_resubmitted',period:'today'} }]),
    )
    expect(admin.fields.get(1)).toBe('resubmittedDocumentsToday')
    const supervisor = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'كم واجب طلابي بانتظار التصحيح؟', desk: 'advisor' }], 'SUPERVISOR',
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'supervisor.students', field: 'pendingAssignments',counterScope:{topic:'assignment',state:'pending',period:null} }]),
    )
    expect(supervisor.fields.get(1)).toBe('pendingAssignments')
  })
  test('malformed provider output and duplicate decisions fail closed', async () => {
    const malformed = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'من وين أبلش؟' }], 'VISITOR', async () => 'not json',
    )
    expect(malformed.selections.size).toBe(0)
    const duplicate = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'من وين أبلش؟' }], 'VISITOR',
      completeWith([
        { index: 1, polarity: 'positive', owner: 'public', service: 'admissions.application_help' },
        { index: 1, polarity: 'positive', owner: 'public', service: 'programs.catalog' },
      ]),
    )
    expect(duplicate.selections.size).toBe(0)
  })
  test('provider receives the full original wording with no deletion or masking', async () => {
    const seen: string[] = []
    const question = "أنا أحمد، شو الشغل اللي عليّ أخلصه ٠٥٩٩ و500 و'سر خاص'؟"
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: question }],
      'STUDENT',
      completeWith([{ index: 1, text: question, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence: 0.9 }], seen),
      undefined, undefined, { question },
    )
    expect(result.selections.get(1)).toBe('assignments.list')
    expect(seen[0]).toContain(question)
    expect(seen[0]).toContain('أحمد')
    expect(seen[0]).toContain('٠٥٩٩')
    expect(seen[0]).not.toContain('UNKNOWN')
  })
  test('prototype field names fail closed and identical clauses bind by position', async () => {
    const field = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو وصلنا من الصبح؟' }], 'ADMIN',
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'admin.transactions', field: 'toString', confidence: 0.9 }]),
    )
    expect(field.selections.size).toBe(0)
    const duplicate = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }, { index: 2, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }],
      'STUDENT',
      completeWith([
        { index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence: 0.9 },
        { index: 2, polarity: 'positive', owner: 'self', service: 'today.tasks', scope:'account', confidence: 0.9 },
      ]),
    )
    expect(duplicate.selections.get(1)).toBe('assignments.list')
    expect(duplicate.selections.get(2)).toBe('today.tasks')
  })
  test('identifier-like wording is understood from the original text, never as authority', async () => {
    const seen: string[] = []
    const question = 'شوف طلبي abcdefghijklmnop123456'
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: question }], 'STUDENT',
      completeWith([{ index: 1, text: question, polarity: 'positive', owner: 'self', service: 'admissions.status', parameters:{field:'status',programmeRef:'only'}, confidence: 0.9 }], seen),
      undefined, undefined, { question },
    )
    expect(seen[0]).toContain(question)
    expect(result.selections.get(1)).toBe('admissions.status')
    expect(result.clauseDecisions[0]).not.toHaveProperty('programId')
    expect(result.clauseDecisions[0]).not.toHaveProperty('actorId')
  })

  test('confidence, when present, must be a finite number in 0..1', async () => {
    const request = [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }]
    for (const confidence of [2, -0.1, 0, 0.54, '0.9', null, true]) {
      const result = await selectCampusSharedUnderstanding(request, 'STUDENT',
        completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence }]))
      expect(result.selections.size).toBe(0)
    }
    // 1e999 parses to Infinity; NaN cannot appear in JSON at all.
    const infinite = await selectCampusSharedUnderstanding(request, 'STUDENT',
      async () => '{"mode":"tools","decisions":[{"index":1,"polarity":"positive","owner":"self","service":"assignments.list","scope":"programme","confidence":1e999}]}')
    expect(infinite.selections.size).toBe(0)
    for (const confidence of [0.55, 1, undefined]) {
      const result = await selectCampusSharedUnderstanding(request, 'STUDENT',
        completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence }]))
      expect(result.selections.get(1)).toBe('assignments.list')
    }
    // A field on a service without closed fields fails closed.
    const strayField = await selectCampusSharedUnderstanding(request, 'STUDENT',
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', field: 'pendingAssignments', confidence: 0.9 }]))
    expect(strayField.selections.size).toBe(0)
  })
  test('one full compound question returns ordered clause decisions with exact text', async () => {
    const question = 'شو المطلوب مني هلا، وكم فاتورتي؟'
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: question }], 'STUDENT',
      completeWith([
        { index: 1, text: 'شو المطلوب مني هلا', polarity: 'positive', owner: 'self', service: 'today.tasks', scope:'account', confidence: 0.9 },
        { index: 1, text: 'كم فاتورتي؟', polarity: 'positive', owner: 'self', service: 'finance.invoices', parameters:{field:'current_invoice',programmeRef:'only'}, confidence: 0.9 },
      ]),
      undefined, undefined, { question },
    )
    expect(result.clauseDecisions.map(d => [d.text, d.service])).toEqual([
      ['شو المطلوب مني هلا', 'today.tasks'],
      ['كم فاتورتي؟', 'finance.invoices'],
    ])
  })
  test('explicit student services are in the AI catalog and selectable', async () => {
    for (const [service, parameters] of [
      ['exams.attempts', undefined],
      ['exams.appeal_eligibility', undefined],
      ['training.plan', { section: 'all', programmeRef: 'only' }],
      ['academic-record.transcript', { focus: 'summary', programmeRef: 'only' }],
    ] as const) {
      const seen: string[] = []
      const result = await selectCampusSharedUnderstanding(
        [{ index: 1, operationText: 'شو وضعي؟' }], 'STUDENT',
        completeWith([{ index: 1, text: 'شو وضعي؟', polarity: 'positive', owner: 'self', service, ...(parameters ? { parameters } : {}), confidence: 0.9 }], seen),
      )
      expect(seen[0]).toContain(service)
      expect(result.selections.get(1)).toBe(service as never)
    }
  })
  test('AI selection cannot override a deterministic excluded or ambiguous segment', async () => {
    const { planCampusOrderedRequest } = await import('@/lib/campus-ordered-request')
    const question = 'ما تعرض فاتورتي'
    const context: Parameters<typeof planCampusOrderedRequest>[1] = { role: 'STUDENT', name: null, programs: [], cards: [] }
    const binding = { actorId: 'owner', role: 'STUDENT', enrolled: [], admissions: [], publicProgramIds: [] }
    for (const state of ['excluded', 'clarify'] as const) {
      const plan = planCampusOrderedRequest({ desk: 'finance-scholarships', question }, context, binding, Date.now() + 10000, undefined, {
        indexSelectionLists: new Map([[1, ['finance.invoices']]]),
        verifiedSegments: [{ index: 0, start: 0, end: question.length, state, evidence: [state === 'excluded' ? 'refusal' : 'ambiguous-target'] }],
      })
      if (!plan || plan.overflow) throw new Error('no plan')
      expect(plan.clauses[0].state).toBe(state === 'excluded' ? 'excluded' : 'clarify')
      expect(plan.invocations.size).toBe(0)
      plan.registry.dispose()
    }
  })
  test('merged unresolved run keeps sourceIndex so two selected fields stay with their clauses', async () => {
    const { planCampusOrderedRequest } = await import('@/lib/campus-ordered-request')
    const parts = ['لو أنا جديد', 'وين أبلش؟', 'شو وصلنا من الصبح؟', 'شو رجع من الورق اليوم؟']
    const question = parts.join('، ')
    let at = 0
    const verifiedSegments = parts.map((part, index) => {
      const start = question.indexOf(part, at); at = start + part.length
      return { index, start, end: start + part.length, state: 'clarify' as const, evidence: ['unresolved'] }
    })
    const context: Parameters<typeof planCampusOrderedRequest>[1] = { role: 'ADMIN', name: null, programs: [], cards: [] }
    const binding = { actorId: 'admin', role: 'ADMIN', enrolled: [], admissions: [], publicProgramIds: [] }
    const plan = planCampusOrderedRequest({ desk: 'administration', question }, context, binding, Date.now() + 10000, undefined, {
      indexSelections: new Map([[3, 'admin.transactions'], [4, 'admin.transactions']]),
      indexFields: new Map([[3, 'submittedApplicationsToday'], [4, 'resubmittedDocumentsToday']]),
      aiIndexSelections: new Set([3, 4]),
      verifiedSegments,
    })
    if (!plan || plan.overflow) throw new Error('no bound plan')
    // First two unresolved segments merge into one clause; the selected
    // clauses renumber to positions 2 and 3 but keep sourceIndex 2 and 3
    // (0-based), so their different fields cannot shift onto each other.
    expect(plan.work).toHaveLength(3)
    expect(plan.work.map(w => [w.segment.index, w.segment.sourceIndex])).toEqual([[0, 0], [1, 2], [2, 3]])
    expect(plan.clauses.map(c => [c.index, c.state])).toEqual([[1, 'clarify'], [2, 'resolved'], [3, 'resolved']])
    expect([...plan.invocations.values()].map(invocation => invocation.field))
      .toEqual(['submittedApplicationsToday', 'resubmittedDocumentsToday'])
    plan.registry.dispose()
  })
})

test('guest catalog guide alone describes required aspect and optional filters', async () => {
  const seen: string[] = []
  const run = (parameters: Record<string, unknown>) => selectCampusSharedUnderstanding(
    [{ index: 1, operationText: 'ما شروط القبول المنشورة للبرامج؟' }],
    'GUEST',
    completeWith([{ index: 1, polarity: 'positive', owner: 'public', service: 'programs.catalog', parameters }], seen),
  )
  const valid = await run({ aspect: 'requirements' })
  expect(valid.selections.get(1)).toBe('programs.catalog')
  const missing = await run({})
  expect(missing.failureReason).toBe('understanding_invalid')
  expect(missing.selections.size).toBe(0)

  const lines = seen[0].split('\n')
  const prefix = 'قائمة الخدمات: '
  const catalog = JSON.parse(lines.find(line => line.startsWith(prefix))!.slice(prefix.length))
  const guide = catalog.find((entry: { service: string }) => entry.service === 'programs.catalog').parameters
  expect(guide.required.aspect).toContain('requirements')
  expect(Object.keys(guide.optional).sort()).toEqual(['categories', 'searchTitles'])
  expect(lines.filter(line => !line.startsWith(prefix)).join('\n')).not.toMatch(/\b(?:aspect|categories|searchTitles)\b/)
})
