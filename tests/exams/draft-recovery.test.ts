import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { differentAnswers, readScopedAnswers, localDraftKey } from '../../src/lib/exam-draft-scope'

const scope = { ownerId: 'a', programId: 'p', examType: 'UNIT' as const, examId: 'e', attemptId: '1', startedAtMs: '10' }
const answers = [{ questionId: 'q', selectedOption: 0 }, { questionId: 'q2', answerText: 'س' }]
const copy = { ...scope, answers, current: 1, pending: true }

test('only a complete matching attempt can supply a local alternative', () => {
  expect(readScopedAnswers(scope, copy)).toEqual(copy)
  for (const field of Object.keys(scope)) {
    const other = { ...copy, [field]: 'other' }
    expect(readScopedAnswers(scope, other)).toBeNull()
    expect(localDraftKey(other)).not.toEqual(localDraftKey(scope))
  }
  for (const invalid of [{ answers }, { ...copy, answers: [null] }, { ...copy, current: -1 }])
    expect(readScopedAnswers(scope, invalid)).toBeNull()
})

test('answer changes include clearing an essay and selecting option zero', () => {
  expect(differentAnswers(answers, [...answers].reverse())).toBe(false)
  expect(differentAnswers(answers, [answers[0], { questionId: 'q2', answerText: '' }])).toBe(true)
  expect(differentAnswers(answers, [{ questionId: 'q' }, answers[1]])).toBe(true)
})

test('opening an attempt neither reads nor deletes an unscoped browser backup', () => {
  const view = readFileSync(new URL('../../src/components/aact/ExamView.tsx', import.meta.url), 'utf8')
  expect(view).not.toMatch(/localStorage\.(?:getItem|removeItem|setItem)\(\s*[`'"]aact-exam-draft:/)
  expect(view).toContain('localDraftKey(scope)')
})
