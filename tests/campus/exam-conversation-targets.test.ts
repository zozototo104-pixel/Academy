import { expect, test } from 'bun:test'
import { makeCampusExamListSnapshot, resolveCampusExamTargets } from '../../src/lib/campus-exam-conversation'
import type { StudentExamFact } from '../../src/lib/student-exam-summary'

const scope = { actorId: 'student-a', sessionId: 'session-a', programId: 'program-a', conversationId: 'thread-a', desk: 'exams-appeals' }
const now = 10000
const exam = (examId: string, remaining: number, extra: Partial<StudentExamFact> = {}): StudentExamFact => ({
  examId, programId: 'program-a', title: 'Synthetic '+examId, unitId: 'unit-'+examId, kind: 'UNIT', semester: 1,
  attempts: { completed: 4 - remaining, maximum: 4, remaining }, gradeReviewPending: false, status: 'AVAILABLE', ...extra,
})
const a = exam('A', 2)
const b = exam('B', 1, { status: 'BLOCKED', actionHint: 'appeal', blockedBy: 'UNIT_WINDOW_ENDED' })
const c = exam('C', 3)
const shown = makeCampusExamListSnapshot(scope, [a,b,c], now)!
const attempts = { name: 'exams.attempts', ordinal: 2 } as const
const appeal = { name: 'exams.appeal_eligibility', ordinal: 3 } as const

test('ordinal maps to the actual displayed identity and reads its current fact', () => {
  const refreshed = exam('B', 0, { status: 'EXHAUSTED' })
  const [answer] = resolveCampusExamTargets(scope, shown, [c,refreshed], [attempts], now+100)
  expect(answer.facts).toEqual([refreshed])
  expect(answer.status).toBe('ok')
})

test('compound requests choose an independent ordinal for each tool', () => {
  const result = resolveCampusExamTargets(scope, shown, [b,c,a], [attempts,appeal], now+100)
  expect(result.map(x => [x.tool.name, x.facts.map(e=>e.examId)])).toEqual([[attempts.name,['B']],[appeal.name,['C']]])
})

test('missing target, no list, different account/session/program/desk/thread or expired list asks instead of substituting', () => {
  for (const different of [
    { actorId:'b' }, { sessionId:'later' }, { programId:'program-b' }, { desk:'reception' }, { conversationId:'thread-b' },
  ]) {
    expect(resolveCampusExamTargets({...scope,...different}, shown, [a,b,c], [attempts], now+100)[0].status).toBe('needs_target')
  }
  for (const [snapshot, current, at] of [
    [shown,[a,c],now+100], [null,[a,b,c],now+100], [shown,[a,b,c],now+901000],
    [shown,[a,{...b,programId:'program-b'},c],now+100], [shown,[a,{...b,kind:'SEMESTER'},c],now+100],
  ] as const) {
    expect(resolveCampusExamTargets(scope, snapshot, current, [attempts], at)[0]).toMatchObject({status:'needs_target', facts:[]})
  }
})

test('snapshot preserves displayed order without titles, results or attempts; untargeted reads see only current own-program records', () => {
  expect(makeCampusExamListSnapshot(scope, [c,{...b,programId:'program-b'},a], now)).toBeNull()
  expect(makeCampusExamListSnapshot(scope, [c,a,c], now)).toBeNull()
  const ordered = makeCampusExamListSnapshot(scope, [c,a], now)!
  expect(ordered.references).toEqual([{key:'C',kind:'UNIT'},{key:'A',kind:'UNIT'}])
  expect(JSON.stringify(ordered)).not.toMatch(/attempts|Synthetic|unit-A|actionHint/)
  const [fresh] = resolveCampusExamTargets(scope, null, [c,{...b,programId:'program-b'},a], [{name:'exams.list'}], now)
  expect(fresh.facts).toEqual([c,a])
  expect(resolveCampusExamTargets(scope, ordered, [a,c], [{...attempts,ordinal:0}], now)[0].status).toBe('needs_target')
})

test('the displayed order wins even when retrieval and composer ordering differ', () => {
  const retrieved = [a,b,c]
  const displayed = [retrieved[1],retrieved[0],retrieved[2]]
  const differentOrder = makeCampusExamListSnapshot(scope, displayed, now)!
  const next = [exam('A', 0, { status: 'EXHAUSTED' }), c, b]
  const [result] = resolveCampusExamTargets(scope, differentOrder, next, [attempts], now+1)
  expect(result.status).toBe('ok')
  expect(result.facts.map(fact => [fact.examId,fact.attempts.remaining])).toEqual([['A',0]])
})
