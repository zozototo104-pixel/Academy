import { expect, test } from 'bun:test'
import { campusRequestPlan, campusRequestParts, type CampusRequestOperation } from '../../src/lib/campus-request-plan'
import { campusFinanceFocus } from '../../src/lib/campus-intents'

test('independent requests preserve the same official sources in either order', () => {
  const independentlyUnderstood: {q: string; operation: CampusRequestOperation}[] = [
    { q: 'فاتورتي كم', operation: 'invoice' },
    { q: 'امتى موعد انطلاق دفعتي', operation: 'cohort-launch' },
    { q: 'وثائقي ناقصة', operation: 'status' },
    { q: 'نسيت كلمة المرور', operation: 'access-guidance' },
    { q: 'كيف أسجل', operation: 'application-guidance' },
    { q: 'شو المنح المتاحة', operation: 'offers' },
    { q: 'متى محاضرتي', operation: 'schedule' },
    { q: 'كم باقي من خطة الدراسة', operation: 'progress' },
  ]
  for (const left of independentlyUnderstood) {
    for (const right of independentlyUnderstood) {
      if (left.operation === right.operation) continue
      const question = left.q + ' و' + right.q + '؟'
      const expected = [left.operation, right.operation]
      expect(campusRequestPlan(question).clauses.map(c => c.operation), question).toEqual(expected)
      expect(campusRequestPlan(question).complete, question).toBeTrue()
      if (expected.includes('invoice'))
        expect(campusFinanceFocus(question, undefined, false), question).toBeUndefined()
    }
  }
})


test('clause policy preserves reference nouns, explicit refusal and a genuinely unknown part', () => {
  expect(campusRequestParts('هل وثائقي ناقصة؟')).toEqual(['هل وثائقي ناقصه'])
  expect(campusRequestPlan('مش الفاتورة، بدي أعرف المنح المتاحة').clauses.map(c => c.operation))
    .toEqual(['excluded','offers'])
  expect(campusRequestPlan('فاتورتي كم ومتى موعد انطلاق دفعتي وكيف أسجل؟').clauses.map(c => c.operation))
    .toEqual(['invoice','cohort-launch','application-guidance'])
  expect(campusRequestPlan('فاتورتي كم وهل عندي امتحان؟').complete).toBeFalse()
  expect(campusFinanceFocus('كم قيمة الفاتورة، بدون تفاصيل ثانية؟', undefined, true)).toBe('invoice')
})
