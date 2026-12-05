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
})
