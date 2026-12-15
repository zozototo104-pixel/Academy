import { notify, notifyAdmins } from '@/lib/notify'
import { db } from '@/lib/db'
import { assignmentAdmissionOrder } from '@/lib/supervisor-assignment-roster'

// إشعارات نتائج الامتحانات: الطالب يعرف فورًا أن نتيجته تحتاج مراجعة
// المشرف أو أنها اعتُمدت، والإدارة والمشرف البشري يعرفان بالنتيجتين
// (المعتمدة والعالقة) بدل اكتشافهما من القوائم لاحقًا.
// كل الدوال دفاعية بالكامل: فشل أي إشعار لا يكسر تصحيحًا ولا اعتمادًا.

export interface PreliminaryGrade {
  gradedPoints: number
  gradedMaxPoints: number
  pendingCount: number
}

async function notifyAssignedSupervisor(studentId: string, programId: string | null, title: string, body: string) {
  if (!programId) return
  try {
    // Resolve the latest admission for the exam's own program first. A
    // current unassigned record must not fall back to an older supervisor.
    const current = await db.admissionApplication.findFirst({
      where: { userId: studentId, programId },
      orderBy: assignmentAdmissionOrder,
      select: { supervisor: { select: { id: true, role: true, status: true } } },
    })
    const supervisor = current?.supervisor
    if (supervisor?.role === 'SUPERVISOR' && supervisor.status === 'ACTIVE') {
      await notify(supervisor.id, 'GENERAL', title, body)
    }
  } catch {
    // الإشعار لا يعطّل العمل الأصلي أبدًا.
  }
}

export async function notifyAttemptNeedsReview(input: {
  studentId: string
  programId: string | null
  studentName?: string | null
  examTitle: string
  preliminary?: PreliminaryGrade | null
}) {
  // كل جهة معزولة بشبكة أمانها الخاصة: فشل إشعار أي جهة لا يمنع وصول
  // البقية — حتى لو تغيّر عقد الأمان الداخلي لدوال الإرسال مستقبلًا.
  const studentBody = input.preliminary
    ? `درجتك في «${input.examTitle}» أولية حتى الآن: حصلت على ${input.preliminary.gradedPoints} من ${input.preliminary.gradedMaxPoints} نقطة في الأسئلة المصححة، وهناك ${input.preliminary.pendingCount} سؤال بانتظار تأكيد المشرف. لا يمكنك بدء محاولة جديدة قبل اعتماد النتيجة، وسيصلك إشعار عند اعتمادها.`
    : `إجاباتك في «${input.examTitle}» محفوظة، ونتيجتك بانتظار مراجعة المشرف قبل اعتمادها. لا يمكنك بدء محاولة جديدة قبل الاعتماد، وسيصلك إشعار عند اعتماد النتيجة.`
  try {
    await notify(input.studentId, 'GENERAL', 'نتيجتك بانتظار مراجعة المشرف', studentBody, '/?view=dashboard')
  } catch {
    // إشعار الطالب لا تعطّل التصحيح ولا بقية الإشعارات أبدًا.
  }
  const humansBody = `محاولة ${input.studentName || 'طالب'} في «${input.examTitle}» بانتظار تأكيد التصحيح — الطالب لا يستطيع بدء محاولة جديدة حتى الاعتماد.`
  try {
    await notifyAdmins('GENERAL', 'محاولة بانتظار تأكيد التصحيح', humansBody, '/?view=admin&tab=grading-review')
  } catch {
    // إشعار الإدارة لا تعطّل التصحيح ولا بقية الإشعارات أبدًا.
  }
  await notifyAssignedSupervisor(input.studentId, input.programId, 'محاولة بانتظار تأكيدك', humansBody)
}

export async function notifyAttemptGraded(input: {
  studentId: string
  programId: string | null
  studentName?: string | null
  examTitle: string
  score: number
}) {
  const body = `اعتُمدت نتيجة ${input.studentName || 'طالب'} في «${input.examTitle}»: ${input.score}% — الدرجة معتمدة، ويمكن إعادة تصحيحها من مراجعة التصحيح إن لزم.`
  try {
    await notifyAdmins('GENERAL', 'نتيجة امتحان معتمدة', body, '/?view=admin&tab=grading-review')
  } catch {
    // إشعار الإدارة لا تعطّل التصحيح ولا بقية الإشعارات أبدًا.
  }
  await notifyAssignedSupervisor(input.studentId, input.programId, 'نتيجة امتحان معتمدة لطالبك', body)
}

export async function notifyStudentReviewResolved(input: {
  studentId: string
  examTitle: string
  score: number
}) {
  try {
    await notify(
      input.studentId,
      'GENERAL',
      'تمت مراجعة نتيجتك واعتمادها',
      `راجعت الإدارة تصحيح «${input.examTitle}» واعتمدت درجتك النهائية: ${input.score}%.`,
      '/?view=dashboard'
    )
  } catch {
    // الإشعارات لا تعطّل الاعتماد أبدًا.
  }
}
