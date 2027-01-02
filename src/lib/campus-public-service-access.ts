// Canonical public eligibility guidance. The caller must authorize the
// navigation; this helper never reads a record or interprets the question.
export function campusPublicServiceAccessReply(desk:'advisor'|'lecturer') {
  const advisor=desk==='advisor'
  const publicAccessCondition=advisor
    ? 'يظهر اسم المشرف بعد القبول والتعيين.'
    : 'تظهر محاضرات الدفعة بعد تفعيل الدراسة بمحاضر بشري.'
  return {desk,intent:advisor?'contact':'lecture',publicAccessCondition,
    answer:publicAccessCondition + (advisor
      ? ' يمكنك زيارة مكتب مشرف البرنامج للتعرّف على الخدمة.'
      : ' يحدّد جدول البرنامج مواعيدها.'),
    actions:[{label:'البرامج والتقديم',href:'/apply'}]}
}
