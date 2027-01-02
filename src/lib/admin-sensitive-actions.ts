export type AdminDecisionDialog = {
  title: string
  description: string
  confirmLabel: string
  tone: 'warning' | 'danger'
}

export function admissionDecisionDialog(app: { fullName: string; reference: string; program: string; isStudyProgram?: boolean }, status: string): AdminDecisionDialog {
  const action = status === 'AWAITING_TUITION' ? ['الإقرار بالقبول', 'سيُغيّر الطلب إلى مقبول بانتظار الرسوم، ويُصدر فاتورة الرسوم الدراسية عند الحاجة ويرسل الإشعار الرسمي.']
    : status === 'RESULT_APPROVED' ? ['اعتماد الطلب', app.isStudyProgram === false ? 'سيُعتمد طلب الخدمة، وتُصدر فاتورة الخدمة عند الحاجة وفق المسار الرسمي.' : 'سيُعتمد قرار النتيجة وفق المسار الرسمي.']
    : status === 'CERTIFIED' ? ['إصدار الشهادة الدراسية', 'سيُطلب إصدار الشهادة الرسمية إذا استوفى الطلب شروط الخادم.']
    : status === 'UNDER_REVIEW' ? ['إعادة الطلب للمراجعة', 'سيُعاد الطلب إلى المراجعة وفق مساره الرسمي.']
    : ['رفض/إغلاق الطلب', 'سيُغيّر الطلب إلى مرفوض وفق المسار الرسمي.']
  return { title: action[0], description: `الاسم: ${app.fullName}\nمعرّف الطلب: ${app.reference}\nالبرنامج/الخدمة: ${app.program}\n\n${action[1]}`, confirmLabel: `تأكيد ${action[0]}`, tone: status === 'REJECTED' ? 'danger' : 'warning' }
}

export function agentDecisionDialog(app: { orgName: string; repName: string; email: string; kind: string; accreditationType?: string | null }, action: 'APPROVED' | 'REJECTED' | 'ISSUE_CERTIFICATE'): AdminDecisionDialog {
  const label = action === 'ISSUE_CERTIFICATE' ? 'إصدار شهادة اعتماد' : action === 'APPROVED' ? 'قبول الطلب' : 'رفض/إغلاق الطلب'
  const effect = action === 'ISSUE_CERTIFICATE' ? 'سيُطلب إصدار شهادة رسمية إذا تحققت شروط إصدارها وتسوية الرسوم.' : action === 'APPROVED' ? 'سيُعتمد الطلب وفق المسار الرسمي، وقد يصدر عقد أو فاتورة أو شهادة بحسب نوعه وشروطه.' : 'سيُغيّر الطلب إلى مرفوض وفق المسار الرسمي.'
  const kind = app.kind === 'AGENCY' ? 'وكالة' : 'اعتماد'
  return { title: label, description: `الجهة: ${app.orgName}\nالممثل: ${app.repName}\nالبريد: ${app.email}\nالنوع: ${kind}${app.accreditationType ? ` (${app.accreditationType})` : ''}\n\n${effect}`, confirmLabel: `تأكيد ${label}`, tone: action === 'REJECTED' ? 'danger' : 'warning' }
}

// Hold a synchronous lock from the first click through the confirmation and
// request. Do not reuse a confirmation after the visible target/session changes.
export async function runAdminSensitiveAction(lock: { current: boolean }, action: {
  isCurrent: () => boolean
  confirm: () => Promise<boolean>
  execute: () => Promise<void>
}): Promise<'busy' | 'stale' | 'cancelled' | 'executed'> {
  if (lock.current) return 'busy'
  if (!action.isCurrent()) return 'stale'
  lock.current = true
  try {
    if (await action.confirm() !== true) return 'cancelled'
    if (!action.isCurrent()) return 'stale'
    await action.execute()
    return 'executed'
  } finally {
    lock.current = false
  }
}
