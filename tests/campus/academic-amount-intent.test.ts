import { expect, test } from 'bun:test'
import { suggest } from '@/lib/campus-intents'

test('counting exams and assignments does not add a payment topic', () => {
  for (const question of ['كم علي امتحان؟', 'قديش علي واجبات؟', 'كم علي من المحاولات؟', 'قدّيش عليّ قراءة هالأسبوع؟']) {
    expect(suggest(question).some(intent => intent.id === 'pay')).toBe(false)
  }
  expect(suggest('كم علي امتحان؟')[0]?.id).toBe('appeal')
})

test('bare balance follow-ups and actual finance words keep their payment topic', () => {
  for (const question of ['كم علي؟', 'قديش علي بالضبط؟', 'قديش علي من الرسوم؟', 'كم علي امتحان وكم مبلغ الفاتورة؟']) {
    expect(suggest(question).some(intent => intent.id === 'pay')).toBe(true)
  }
})
