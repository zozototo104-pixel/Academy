import type { CampusContext } from './campus-context'
import type { CampusTypedFact } from './campus-agent'

/** This consumes the same owner-verified reservation read used by modeCards.
 * Never borrow a public/catalogue date or infer a duration from status. */
export function campusCohortLaunchFact(
  context: Pick<CampusContext, 'role' | 'programs'>, programId?: string,
): CampusTypedFact {
  const fact = (value: string): CampusTypedFact => ({
    type: 'admission_cohort_launch', source: 'official-cohort-reservation', value,
  })
  if (context.role !== 'STUDENT')
    return fact('موعد دفعتك الشخصية غير متاح من هذا الحساب.')
  const program = programId ? context.programs.find(p => p.id === programId)
    : context.programs.length === 1 ? context.programs[0] : undefined
  if (!program) return fact('لا أستطيع تحديد دفعة دون اختيار برنامج مرتبط بحسابك.')
  if (program.state !== 'waiting')
    return fact('لا يظهر حجز انتظار لإطلاق دفعة في البرنامج المختار من سجلك الحالي.')
  if (program.cohortLaunch?.status === 'ambiguous')
    return fact('يظهر أكثر من طلب انتظار لهذا البرنامج؛ حدّد الطلب المقصود حتى لا أنسب لك موعد طلب آخر.')
  if (program.cohortLaunch?.status === 'none')
    return fact('لا يظهر موعد إطلاق معتمد لدفعتك في طلبك الحالي.')
  if (program.cohortLaunch?.status !== 'approved')
    return fact('تعذّر التحقق من موعد إطلاق دفعتك من السجل الرسمي الآن.')
  const date = new Date(program.cohortLaunch.startsAt)
  if (!Number.isFinite(date.getTime()))
    return fact('تعذّر التحقق من موعد إطلاق دفعتك من السجل الرسمي الآن.')
  const rendered = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeZone: 'Asia/Gaza' }).format(date)
  return fact('موعد إطلاق دفعتك المعتمد في حجزك الحالي: ' + rendered + ' بتوقيت غزة.')
}
