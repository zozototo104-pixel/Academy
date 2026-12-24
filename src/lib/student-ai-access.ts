import { db } from '@/lib/db'

import { enrollmentArchiveMode, studyPeriodFields, WAITING_HUMAN_ENROLLMENT_STATUS } from './enrollment-status'

type AdmissionForAiAccess = {
  id: string
  status: string
  supervisionMode: string
  supervisorAt: Date | null
  payments: Array<{ purpose: string; status: string }>
}

const AI_ENABLED_STATUSES = new Set(['AWAITING_TUITION', 'SUPERVISOR_ASSIGNED', 'THESIS', 'SCHEDULED', 'RESULT_APPROVED'])
const AI_SUPERVISION_MODES = new Set(['AI', 'HYBRID'])

function applicationFeePaid(app: AdmissionForAiAccess) {
  return app.payments.some((p) => p.purpose === 'APPLICATION_FEE' && p.status === 'PAID')
}

function reasonForBlockedStudentAi(app?: AdmissionForAiAccess | null): string {
  if (!app) return 'لا يوجد طلب دراسة مفعل لربط المشرف الذكي به.'
  if (!applicationFeePaid(app)) return 'يتاح المشرف الذكي بعد تأكيد الإدارة لسداد رسوم التقديم وحجز المقعد.'
  if (!AI_ENABLED_STATUSES.has(app.status)) return 'يتاح المشرف الذكي بعد قبول الإدارة للطلب وتفعيل مسار الإشراف الأكاديمي.'
  if (!app.supervisorAt) return 'يتاح المشرف الذكي بعد أن تضبط الإدارة نوع الإشراف لهذا الطالب.'
  if (!AI_SUPERVISION_MODES.has(app.supervisionMode)) return 'المشرف الذكي غير مفعل لهذا الطلب حالياً؛ راجع الإدارة إذا كنت تحتاج تفعيله.'
  return 'المشرف الذكي غير متاح حالياً لهذا الحساب.'
}

export async function getStudentAiSupervisorAccess(userId: string, programId?: string | null): Promise<{ allowed: boolean; reason: string | null; admissionId: string | null }> {
  const academicEnrollments = await db.enrollment.findMany({
    where: {
      userId,
      ...(programId ? { programId } : {}),
      status: { in: ['ACTIVE', 'COMPLETED', 'CERTIFIED', 'EXPIRED'] },
      program: { is: { category: { not: 'SERVICE' } } },
    },
    select: { id: true, programId: true, status: true, certificateNo: true, createdAt: true, academicStartedAt: true, extensionDays: true, renewedUntil: true, program: { select: { titleAr: true, ...studyPeriodFields } } },
  })
  if (academicEnrollments.some((enrollment) => enrollment.status === 'ACTIVE' && !enrollmentArchiveMode(enrollment))) return { allowed: true, reason: null, admissionId: null }

  const completedAcademicEnrollments = academicEnrollments.filter((enrollment) => enrollment.status === 'COMPLETED' && !enrollmentArchiveMode(enrollment))
  if (completedAcademicEnrollments.length) {
    const completedIds = completedAcademicEnrollments.map((enrollment) => enrollment.id)
    const completedProgramTitles = completedAcademicEnrollments.map((enrollment) => enrollment.program.titleAr).filter(Boolean)
    const issuedCertificates = await db.certificate.findMany({
      where: {
        userId,
        type: 'PROGRAM_COMPLETION',
        OR: [
          { enrollmentId: { in: completedIds } },
          ...(completedProgramTitles.length ? [{ program: { in: completedProgramTitles } }] : []),
        ],
      },
      select: { enrollmentId: true, program: true },
    })
    const completedWithoutCertificate = completedAcademicEnrollments.some((enrollment) => !issuedCertificates.some((certificate) => (
      certificate.enrollmentId === enrollment.id || (!certificate.enrollmentId && certificate.program === enrollment.program.titleAr)
    )))
    if (completedWithoutCertificate) return { allowed: true, reason: null, admissionId: null }
  }

  // Waiting for a human cohort: no academic AI fallback through the
  // admission, however supervision was configured before recovery.
  const waitingEnrollments = await db.enrollment.findMany({
    where: { userId, ...(programId ? { programId } : {}), status: WAITING_HUMAN_ENROLLMENT_STATUS },
    select: { id: true, programId: true },
  })
  // Waiting blocks only its own program; another legitimate program's
  // admission fallback stays reachable when no program was specified.
  if (programId && waitingEnrollments.length) return { allowed: false, reason: 'أنت بانتظار إطلاق دفعة المحاضر البشري — لم تبدأ الدراسة بعد.', admissionId: null }
  const waitingProgramIds = waitingEnrollments.map((e) => e.programId)
  const archivedIds = academicEnrollments.map(e => e.programId)
  if (programId && archivedIds.includes(programId)) {
    return { allowed: false, reason: 'أُغلق الإشراف لهذا التسجيل بعد التخرج أو انتهاء مدة البرنامج.', admissionId: null }
  }
  const app = await db.admissionApplication.findFirst({
    where: {
      userId,
      ...(programId ? { programId } : {}),
      ...((archivedIds.length || waitingProgramIds.length) ? { AND: [{ programId: { notIn: [...archivedIds, ...waitingProgramIds] } }] } : {}),
      status: { notIn: ['REJECTED', 'CERTIFIED'] },
      OR: [{ programRef: { is: null } }, { programRef: { is: { category: { not: 'SERVICE' } } } }],
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      supervisionMode: true,
      supervisorAt: true,
      payments: { select: { purpose: true, status: true } },
    },
  })
  if (!app) return { allowed: false, reason: archivedIds.length ? 'أُغلق الإشراف بعد التخرج أو انتهاء مدة البرنامج.' : reasonForBlockedStudentAi(null), admissionId: null }
  const allowed = applicationFeePaid(app)
    && AI_ENABLED_STATUSES.has(app.status)
    && !!app.supervisorAt
    && AI_SUPERVISION_MODES.has(app.supervisionMode)
  return { allowed, reason: allowed ? null : reasonForBlockedStudentAi(app), admissionId: app.id }
}

export async function requireStudentAiSupervisorAccess(user: { id: string; role: string }, programId?: string | null) {
  // الزائر ليس طالبًا ولا طاقمًا: لا يمر من بوابة المشرف الذكي أبدًا
  // (الفحص القديم كان يسمح لأي دور غير STUDENT بالمرور افتراضيًا).
  if (user.role === 'VISITOR') return { allowed: false, reason: 'حساب زائر — لا يصل إلى المشرف الذكي', admissionId: null }
  if (user.role !== 'STUDENT') return { allowed: true, reason: null, admissionId: null }
  const access = await getStudentAiSupervisorAccess(user.id, programId)
  if (!access.allowed) {
    const err: any = new Error('AI_SUPERVISOR_LOCKED')
    err.code = 'AI_SUPERVISOR_LOCKED'
    err.status = 403
    err.reason = access.reason
    throw err
  }
  return access
}
