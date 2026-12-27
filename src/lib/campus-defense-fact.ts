// Official defence appointment/state from the bound session only; the
// date value stays local behind the fact token like other record values,
// and is shown to the student in Gaza time, named as such. A past
// scheduling record (PAST_SCHEDULED) proves neither that the session
// took place nor entry permission.
export type CampusDefenseFact =
  | { state: 'SCHEDULED' | 'PAST_SCHEDULED' | 'CANCELLED' | 'POSTPONED' | 'COMPLETED'; scheduledAt: string }
  | { state: 'NONE' | 'UNKNOWN' }

const defenseStates = ['SCHEDULED', 'CANCELLED', 'POSTPONED', 'COMPLETED'] as const
export function campusDefenseFact(
  session: { state: string; scheduledAt: Date; admissionId: string | null } | null,
  defenseDate: Date | null,
  admissionId: string,
  now: Date = new Date(),
): CampusDefenseFact {
  if (!session) return defenseDate ? { state: 'UNKNOWN' } : { state: 'NONE' }
  if (session.admissionId !== admissionId) return { state: 'UNKNOWN' }
  const state = defenseStates.find(value => value === session.state)
  const scheduledAt = session.scheduledAt?.getTime()
  if (!state || !Number.isFinite(scheduledAt)) return { state: 'UNKNOWN' }
  if (state === 'SCHEDULED' || state === 'COMPLETED') {
    if (defenseDate?.getTime() !== scheduledAt) return { state: 'UNKNOWN' }
  } else if (defenseDate) return { state: 'UNKNOWN' }
  if (state === 'SCHEDULED' && scheduledAt <= now.getTime())
    return { state: 'PAST_SCHEDULED', scheduledAt: session.scheduledAt.toISOString() }
  return { state, scheduledAt: session.scheduledAt.toISOString() }
}

export function describeCampusDefense(defense: CampusDefenseFact | undefined): string {
  if (!defense) return ''
  const at = 'scheduledAt' in defense ? new Date(defense.scheduledAt) : null
  if (at && !Number.isFinite(at.getTime()))
    return '؛ حالة موعد المناقشة غير متحقق منها هنا، فلا أسمّيها ولا أخمّنها'
  const when = at ? new Intl.DateTimeFormat('ar',
    { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Gaza' }).format(at) +
    ' بتوقيت غزة' : ''
  switch (defense.state) {
    case 'SCHEDULED':
      return '؛ موعد مناقشة مجدول في السجل الرسمي في ' + when +
        '، وهذا لا يعني إمكان الدخول الآن'
    case 'PAST_SCHEDULED':
      return '؛ يوجد سجل جدولة مناقشة مضى موعده في ' + when +
        '، ولا يثبت ذلك انعقاد الجلسة أو إمكان الدخول'
    case 'CANCELLED':
      return '؛ أُلغي موعد المناقشة المسجل في ' + when +
        '، فلا يوجد موعد نافذ من هذا السجل'
    case 'POSTPONED':
      return '؛ أُجّل موعد المناقشة المسجل في ' + when +
        '، فلا يوجد موعد نافذ من هذا السجل حتى يحدد موعد جديد'
    case 'COMPLETED':
      return '؛ اكتملت جلسة المناقشة المسجلة في ' + when
    case 'NONE':
      return '؛ لا يظهر سجل موعد مناقشة لهذا البحث'
    case 'UNKNOWN':
      return '؛ حالة موعد المناقشة غير متحقق منها هنا، فلا أسمّيها ولا أخمّنها'
  }
}
