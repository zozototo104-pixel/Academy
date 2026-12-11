import { expect, test } from 'bun:test'
import { waitingRequestAttempt } from '../../src/lib/learning-waiting-request-types'

test('waiting request reuses a key on transport retry but not for a revised payload', () => {
  let count = 0
  const createKey = () => 'attempt-' + ++count
  const first = waitingRequestAttempt(null, 'admission-a', 'DEFER', ' سبب ', createKey)
  expect(waitingRequestAttempt(first, 'admission-a', 'DEFER', 'سبب', createKey)).toBe(first)
  expect(waitingRequestAttempt(first, 'admission-a', 'DEFER', 'سبب مختلف', createKey).key).toBe('attempt-2')
  expect(waitingRequestAttempt(first, 'admission-a', 'CANCEL', 'سبب', createKey).key).toBe('attempt-3')
  expect(waitingRequestAttempt(first, 'admission-b', 'DEFER', 'سبب', createKey).key).toBe('attempt-4')
})
