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

test('an active refund explains the existing switch block without pretending tuition is missing or blocking human review',()=>{
  const waiting={...row,admissionId:'qa',enrollmentId:'waiting:qa',waiting:true,status:'WAITING' as const,financiallyEligible:false,refundBlocked:true,canSwitchToAiSelfStudy:true}
  const html=renderToStaticMarkup(<StudentLearningCohortRow cohort={waiting} onRequestSwitch={()=>{}}/>)
  expect(html).toContain('يوجد طلب استرداد سارٍ لهذا البرنامج')
  expect(html).not.toContain('المتطلبات المالية غير مستوفاة حاليًا')
  expect(html).not.toContain('التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي')
  expect(html).toContain('طلب تأجيل أو انتقال أو إلغاء')
  const resumed=renderToStaticMarkup(<StudentLearningCohortRow cohort={{...waiting,refundBlocked:false,financiallyEligible:true}} onRequestSwitch={()=>{}}/>)
  expect(resumed).toContain('المتطلبات المالية مستوفاة')
  expect(resumed).toContain('التحويل مجاناً إلى الدراسة بالذكاء الاصطناعي')
  const switched=renderToStaticMarkup(<StudentLearningCohortRow cohort={{...waiting,waiting:false,status:'SWITCHED_ACTIVATION_PENDING',canResumeAiActivation:true,canSwitchToAiSelfStudy:false}} onResumeActivation={()=>{}}/>)
  expect(switched).toContain('يوجد طلب استرداد سارٍ لهذا البرنامج')
  expect(switched).not.toContain('يمكنك استكمال التفعيل مباشرة')
  expect(switched).not.toContain('استكمال تفعيل الدراسة بالذكاء الاصطناعي')
  const started=renderToStaticMarkup(<StudentLearningCohortRow cohort={{...row,status:'STARTED',activatedAt:'2026-03-09T15:30:00.000Z',refundBlocked:true}}/>)
  expect(started).toContain('بداية الدراسة الفعلية')
  expect(started).not.toContain('يوجد طلب استرداد سارٍ لهذا البرنامج')
})

test('clarification does not advertise invented financial eligibility or expose a raw status label',()=>{
  const clarification={...row,status:'WAITING_CLARIFICATION' as const,waiting:true,refundBlocked:false,financiallyEligible:false}
  const html=renderToStaticMarkup(<StudentLearningCohortRow cohort={clarification}/>)
  expect(html).toContain('بانتظار تحديد آلية الدراسة')
  expect(html).not.toContain('WAITING_CLARIFICATION')
  expect(html).not.toContain('المتطلبات المالية غير مستوفاة')
  const blocked=renderToStaticMarkup(<StudentLearningCohortRow cohort={{...clarification,refundBlocked:true}}/>)
  expect(blocked).toContain('يوجد طلب استرداد سارٍ لهذا البرنامج')
  expect(blocked).not.toContain('المتطلبات المالية غير مستوفاة')
})
