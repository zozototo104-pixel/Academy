// This is a projection of known facts, not an eligibility decision. The
// official exam endpoint still decides when an attempt can start or resume.
export type UnitExamListState = 'UNPUBLISHED' | 'REVIEW' | 'PASSED' | 'GRADING' | 'STARTED' | 'UNCONFIRMED'

export function unitExamListState(
  status: string,
  attempts: readonly { status: string; passed: boolean | null }[],
): UnitExamListState {
  if (status !== 'READY') return 'UNPUBLISHED'
  if (attempts.some(a => a.status === 'NEEDS_REVIEW')) return 'REVIEW'
  if (attempts.some(a => a.status === 'GRADED' && a.passed === true)) return 'PASSED'
  if (attempts.some(a => a.status === 'SUBMITTED')) return 'GRADING'
  if (attempts.some(a => a.status === 'STARTED')) return 'STARTED'
  return 'UNCONFIRMED'
}

export function unitExamListCopy(state: UnitExamListState | null | undefined, progressionOpen: boolean | undefined) {
  switch (state) {
    case 'UNPUBLISHED': return { status: 'الاختبار غير منشور حاليًا.', action: null }
    case 'REVIEW': return { status: 'بانتظار المراجعة البشرية.', action: 'عرض حالة المراجعة' }
    case 'PASSED': return { status: 'اجتزت الاختبار.', action: 'عرض نتيجة الاختبار' }
    case 'GRADING': return { status: 'سُلّمت الإجابات وهي قيد التصحيح.', action: 'عرض حالة التصحيح' }
    case 'STARTED': return { status: 'عندك محاولة بدأت ولم تُسلّم.', action: 'متابعة المحاولة' }
    default: return {
      status: progressionOpen === false ? 'الفصل غير مفتوح حاليًا؛ صفحة الاختبار توضّح السبب والإجراءات المتاحة.' : '',
      action: 'التحقق من إتاحة الاختبار',
    }
  }
}
