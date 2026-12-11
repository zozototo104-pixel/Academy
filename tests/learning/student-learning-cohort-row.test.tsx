import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { StudentLearningCohortRow } from '@/components/aact/StudentLearningCohorts'

const row = {
  enrollmentId: 'test', programId: 'demo', programTitle: 'برنامج', title: 'دفعة',
  scheduledStartAt: '2026-03-02T12:00:00.000Z',
}
test('waiting cohort reports current financial eligibility independently of its approved calendar date', () => {
  const waiting = { ...row, status: 'SCHEDULE_APPROVED' as const, waiting: true, activatedAt: null }
  const pending = renderToStaticMarkup(<StudentLearningCohortRow cohort={{...waiting, financiallyEligible:false}} />)
  expect(pending).toContain('المتطلبات المالية غير مستوفاة حاليًا')
  expect(pending).toContain('الموعد المعتمد')
  expect(pending).toContain('لا تُحتسب مدة الانتظار')
  expect(pending).not.toContain('بداية الدراسة الفعلية')
  const paid = renderToStaticMarkup(<StudentLearningCohortRow cohort={{...waiting, financiallyEligible:true}} />)
  expect(paid).toContain('المتطلبات المالية مستوفاة')
  expect(paid).not.toContain('غير مستوفاة')
})
test('actual start is rendered from activation, never inferred from scheduled start', () => {
  const activatedAt = '2026-03-09T15:30:00.000Z'
  const started = renderToStaticMarkup(<StudentLearningCohortRow cohort={{...row, status:'STARTED', activatedAt}} />)
  expect(started).toContain('بداية الدراسة الفعلية')
  expect(started).toContain(activatedAt)
  expect(started).not.toContain('لا تُحتسب مدة الانتظار')
  const withoutActual = renderToStaticMarkup(<StudentLearningCohortRow cohort={{...row, status:'STARTED'}} />)
  expect(withoutActual).not.toContain('بداية الدراسة الفعلية')
  expect(withoutActual).not.toContain('نمط الدراسة المعتمد')
})
test('renders approved study mode on the student card only when present', () => {
  for (const [teachingMode, label] of [
    ['SELF_STUDY', 'التعليم الذاتي'],
    ['HUMAN_LED', 'التعليم بمحاضر بشري'],
    ['HYBRID', 'التعليم المدمج'],
  ] as const) {
    const html = renderToStaticMarkup(<StudentLearningCohortRow cohort={{ ...row, status: 'STARTED', teachingMode }} />)
    expect(html).toContain(`نمط الدراسة المعتمد: ${label}`)
  }
  const unapproved = renderToStaticMarkup(<StudentLearningCohortRow cohort={{ ...row, status: 'UNDER_REVIEW', teachingMode: null }} />)
  expect(unapproved).not.toContain('نمط الدراسة المعتمد')
})
