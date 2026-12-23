import { describe, expect, test } from 'bun:test'
import { selectCampusSharedUnderstanding } from '@/lib/campus-shared-understanding'
const completeWith = (decisions: unknown, seen?: string[]) => async (opts: any) => {
  seen?.push(opts.system + '\n' + opts.history[0].text)
  return JSON.stringify({ decisions })
}
describe('shared campus understanding brain', () => {
  test('fresh student wording selects one bound service without private values in prompt', async () => {
    const seen: string[] = []
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟', desk: 'finance-scholarships' }],
      'STUDENT', ['أحمد', 'برنامج سري'],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence: 0.9 }], seen),
    )
    expect(result.selections.get(1)).toBe('assignments.list')
    expect(seen[0]).not.toContain('أحمد')
    expect(seen[0]).not.toContain('برنامج سري')
    expect(seen[0]).not.toContain('شو الشغل')
  })
  test('negation, other person and unknown target never select a reader', async () => {
    const result = await selectCampusSharedUnderstanding(
      [
        { index: 1, operationText: 'ما تعرض فاتورتي' },
        { index: 2, operationText: 'شوف فاتورة زميلي' },
        { index: 3, operationText: 'شو وضع الشي اللي هناك؟' },
      ], 'STUDENT', [],
      completeWith([
        { index: 1, polarity: 'negative', owner: 'self', service: 'finance.invoices' },
        { index: 2, polarity: 'positive', owner: 'other', service: 'finance.invoices' },
        { index: 3, polarity: 'unknown', owner: 'unknown' },
      ]),
    )
    expect(result.selections.size).toBe(0)
  })
  test('role allowlist rejects admin service for a student', async () => {
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو وصلنا من الصبح؟' }], 'STUDENT', [],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'admin.transactions', field: 'submittedApplicationsToday' }]),
    )
    expect(result.selections.size).toBe(0)
  })
  test('admin and supervisor decisions must carry a closed official field', async () => {
    const admin = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو طلبات اليوم؟', desk: 'administration' }], 'ADMIN', [],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'admin.transactions', field: 'resubmittedDocumentsToday' }]),
    )
    expect(admin.fields.get(1)).toBe('resubmittedDocumentsToday')
    const supervisor = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو واجباتي اليوم؟', desk: 'advisor' }], 'SUPERVISOR', [],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'supervisor.students', field: 'pendingAssignments' }]),
    )
    expect(supervisor.fields.get(1)).toBe('pendingAssignments')
  })
  test('malformed provider output and duplicate decisions fail closed', async () => {
    const malformed = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'من وين أبلش؟' }], 'VISITOR', [], async () => 'not json',
    )
    expect(malformed.selections.size).toBe(0)
    const duplicate = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'من وين أبلش؟' }], 'VISITOR', [],
      completeWith([
        { index: 1, polarity: 'positive', owner: 'public', service: 'admissions.application_help' },
        { index: 1, polarity: 'positive', owner: 'public', service: 'programs.catalog' },
      ]),
    )
    expect(duplicate.selections.size).toBe(0)
  })
  test('provider receives closed symbols only, never raw private wording', async () => {
    const seen: string[] = []
    await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }],
      'STUDENT', ['أحمد محمد علي'],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence: 0.9 }], seen),
    )
    expect(seen[0]).not.toContain('أحمد')
    expect(seen[0]).not.toContain('شو الشغل')
    let calls = 0
    await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: "شو الشغل اللي عليّ أخلصه ٠٥٩٩ و500 و'سر خاص'؟" }],
      'STUDENT', [], async () => { calls++; return '{"decisions":[]}' },
    )
    expect(calls).toBe(0)
  })
  test('prototype field names fail closed and identical clauses bind by position', async () => {
    const field = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو وصلنا من الصبح؟' }], 'ADMIN', [],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'admin.transactions', field: 'toString', confidence: 0.9 }]),
    )
    expect(field.selections.size).toBe(0)
    const duplicate = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }, { index: 2, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }],
      'STUDENT', [],
      completeWith([
        { index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence: 0.9 },
        { index: 2, polarity: 'positive', owner: 'self', service: 'today.tasks', confidence: 0.9 },
      ]),
    )
    expect(duplicate.selections.get(1)).toBe('assignments.list')
    expect(duplicate.selections.get(2)).toBe('today.tasks')
  })
  test('identifier-like clause is never sent to provider', async () => {
    let calls = 0
    const result = await selectCampusSharedUnderstanding(
      [{ index: 1, operationText: 'شوف طلبي abcdefghijklmnop123456' }], 'STUDENT', [],
      async () => { calls++; return '{"decisions":[]}' },
    )
    expect(calls).toBe(0)
    expect(result.selections.size).toBe(0)
  })

  test('confidence, when present, must be a finite number in 0..1', async () => {
    const request = [{ index: 1, operationText: 'شو الشغل اللي عليّ أخلصه هلا؟' }]
    for (const confidence of [2, -0.1, 0, 0.54, '0.9', null, true]) {
      const result = await selectCampusSharedUnderstanding(request, 'STUDENT', [],
        completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence }]))
      expect(result.selections.size).toBe(0)
    }
    // 1e999 parses to Infinity; NaN cannot appear in JSON at all.
    const infinite = await selectCampusSharedUnderstanding(request, 'STUDENT', [],
      async () => '{"decisions":[{"index":1,"polarity":"positive","owner":"self","service":"assignments.list","confidence":1e999}]}')
    expect(infinite.selections.size).toBe(0)
    for (const confidence of [0.55, 1, undefined]) {
      const result = await selectCampusSharedUnderstanding(request, 'STUDENT', [],
        completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', confidence }]))
      expect(result.selections.get(1)).toBe('assignments.list')
    }
    // A field on a service without closed fields fails closed.
    const strayField = await selectCampusSharedUnderstanding(request, 'STUDENT', [],
      completeWith([{ index: 1, polarity: 'positive', owner: 'self', service: 'assignments.list', field: 'pendingAssignments', confidence: 0.9 }]))
    expect(strayField.selections.size).toBe(0)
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
