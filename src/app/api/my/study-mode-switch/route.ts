import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { cohortRefundBlockedUsers, paidRefundClaimPaymentIds, projectWithoutPaidRefundClaims } from '@/lib/learning-cohort-refund-claims'
import { activateSameWaitingEnrollmentForAi, finalizeAdmissionAfterSettlement, initializeAcademicEnrollment } from '@/lib/settle-payment'
import { STUDENT_STUDY_MODES, studyModeLabelAr } from '@/lib/study-mode-choice'
import { readLegacyStudyChoiceAdmissions, waitingFinanceReady } from '@/lib/learning-waiting-registration'
import { inferTotalTuition } from '@/lib/tuition-installments'
import { readExplicitAdmissionLedger, ExplicitLedgerIdentityError } from '@/lib/explicit-admission-ledger'

export const dynamic = 'force-dynamic'

const switchSchema = z.object({
  admissionId: z.string().trim().min(1).max(100),
  targetMode: z.enum([STUDENT_STUDY_MODES.AI_SELF_STUDY, STUDENT_STUDY_MODES.HUMAN_LECTURER]).default(STUDENT_STUDY_MODES.AI_SELF_STUDY),
  reason: z.string().trim().max(500).optional(),
  legacyChoice: z.literal(true).optional(),
  confirmed: z.literal(true).optional(),
}).strict()

const PRE_LAUNCH_STATUSES = new Set([
  'AWAITING_FEE',
  'UNDER_REVIEW',
  'DOCUMENTS_NEED_REPLACEMENT',
  'AWAITING_TUITION',
])

class SwitchError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message)
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'STUDENT') {
      return NextResponse.json({ error: 'التحويل بين مسارات الدراسة متاح لحساب الطالب صاحب الطلب فقط', code: 'FORBIDDEN' }, { status: 403 })
    }

    const parsed = switchSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'بيانات التحويل غير صالحة', code: 'INVALID_INPUT' }, { status: 400 })
    }
    const { admissionId, targetMode, reason, legacyChoice, confirmed } = parsed.data

    if (legacyChoice) {
      // First explicit choice of a pre-choice, not-yet-activated application.
      // Payment first, admission second: the same lock order as settlement
      // and waiver processing. Serializable conflicts retry from fresh state.
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const saved = await db.$transaction(async tx => {
            await tx.$queryRaw`SELECT id FROM "Payment" WHERE "admissionId" = ${admissionId} ORDER BY id FOR UPDATE`
            await tx.$queryRaw`SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE`
            const owned = await tx.admissionApplication.findFirst({
              where: { id: admissionId, userId: actor.id },
              select: { id: true, programId: true, status: true, studyModeChoice: true, initialStudyModeChoice: true, studyModeSwitchedAt: true, studyModeSwitchReason: true },
            })
            if (!owned) throw new SwitchError('طلب الالتحاق غير موجود', 404, 'ADMISSION_NOT_FOUND')
            if (owned.studyModeSwitchReason === 'LEGACY_INITIAL_CHOICE' && owned.studyModeSwitchedAt) {
              if (owned.studyModeChoice === targetMode && owned.initialStudyModeChoice === targetMode) {
                return { ...owned, alreadySelected: true }
              }
              const savedMode = studyModeLabelAr(owned.studyModeChoice)
              throw new SwitchError(
                savedMode ? `سبق حفظ اختيارك: ${savedMode}. حدّث الصفحة للاطلاع على الحالة الحالية.`
                  : 'سبق حفظ اختيار آلية الدراسة لهذا الطلب. حدّث الصفحة للاطلاع على الحالة الحالية.',
                409, 'LEGACY_CHOICE_ALREADY_SELECTED',
              )
            }
            const [eligible] = await readLegacyStudyChoiceAdmissions(tx, actor.id, admissionId)
            if (!eligible) throw new SwitchError('لا يتاح إعادة اختيار آلية الدراسة لهذا الطلب؛ ربما بدأ التسجيل أو تغيرت حالته المالية.', 409, 'LEGACY_CHOICE_NOT_ELIGIBLE')
            const changed = await tx.admissionApplication.updateMany({
              where: { id: admissionId, userId: actor.id, studyModeChoice: null, initialStudyModeChoice: null,
                studyModeSwitchedAt: null, deferredStudyProgramId: null, status: owned.status },
              data: {
                studyModeChoice: targetMode,
                initialStudyModeChoice: targetMode,
                studyModeSwitchedAt: new Date(),
                studyModeSwitchReason: 'LEGACY_INITIAL_CHOICE',
                deferredStudyProgramId: targetMode === STUDENT_STUDY_MODES.HUMAN_LECTURER ? eligible.programId : null,
              },
            })
            if (changed.count !== 1) throw new SwitchError('تغيرت حالة الطلب؛ حدّث الصفحة.', 409, 'ADMISSION_STATE_CONFLICT')
            await tx.auditLog.create({ data: { actorId: actor.id, actorName: actor.name,
              action: 'LEGACY_STUDY_MODE_SELECTED', entity: 'AdmissionApplication', entityId: admissionId,
              details: JSON.stringify({ programId: eligible.programId, to: targetMode, feeCents: 0 }),
            } })
            return { ...owned, studyModeChoice: targetMode, alreadySelected: false }
          }, { isolationLevel: 'Serializable' })
          // Do not call settlement here. This action saves a choice only.
          // The existing payment/waiver finalizer decides when study can begin.
          return NextResponse.json({
            ok: true, admissionId: saved.id, programId: saved.programId, status: saved.status,
            studyModeChoice: saved.studyModeChoice, alreadySelected: saved.alreadySelected, feeCents: 0,
          })
        } catch (err: any) {
          // Prisma reports serialization failures from raw FOR UPDATE as
          // P2010 with PostgreSQL SQLSTATE 40001, not only P2034.
          const retryable = err?.code === 'P2034' ||
            (err?.code === 'P2010' && ['40001', '40P01'].includes(String(err?.meta?.code)))
          if (!retryable) throw err
          if (attempt < 3) continue
          throw new SwitchError('تعارض أثناء حفظ الاختيار؛ حدّث الصفحة للتحقق من الاختيار المحفوظ.', 409, 'CONFLICT')
        }
      }
      throw new SwitchError('تعارض أثناء حفظ الاختيار؛ حدّث الصفحة وحاول مجدداً.', 409, 'CONFLICT')
    }

    if (!confirmed) {
      return NextResponse.json(
        { error: 'يلزم تأكيد صريح للتحويل المجاني قبل تنفيذه.', code: 'CONFIRMATION_REQUIRED' },
        { status: 400 },
      )
    }
    if (targetMode !== STUDENT_STUDY_MODES.AI_SELF_STUDY) {
      return NextResponse.json(
        { error: 'لا يمكن التحويل العكسي من الدراسة بالذكاء الاصطناعي إلى المحاضر البشري.', code: 'REVERSE_SWITCH_NOT_ALLOWED' },
        { status: 409 },
      )
    }

    let outcome: {
      alreadySwitched: boolean
      admissionId: string
      programId: string
      status: string
      previousCohortId: string | null
      shouldFinalize: boolean
    } | null = null

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        outcome = await db.$transaction(async (tx) => {
          // Lock the admission application first to serialize concurrent switch attempts
          // and coordinate cleanly with cohort launch.
          const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM "AdmissionApplication" WHERE id = ${admissionId} FOR UPDATE
          `
          if (!lockedRows.length) {
            throw new SwitchError('طلب الالتحاق غير موجود', 404, 'ADMISSION_NOT_FOUND')
          }

          const app = await tx.admissionApplication.findUnique({
            where: { id: admissionId },
            select: {
              id: true,
              userId: true,
              programId: true,
              status: true,
              studyModeChoice: true,
              initialStudyModeChoice: true,
              studyModeSwitchedAt: true,
              supervisorId: true,
              learningWaitingRegistration: {
                select: {
                  admissionId: true,
                  userId: true,
                  programId: true,
                  cohortId: true,
                  activatedAt: true,
                  releasedAt: true,
                },
              },
            },
          })

          if (!app || app.userId !== actor.id || !app.programId) {
            throw new SwitchError('طلب الالتحاق غير موجود أو لا يخص هذا الحساب', 404, 'ADMISSION_NOT_FOUND')
          }

          // Idempotent retry: already switched from HUMAN_LECTURER to AI_SELF_STUDY.
          if (
            app.studyModeChoice === STUDENT_STUDY_MODES.AI_SELF_STUDY &&
            app.studyModeSwitchedAt !== null &&
            app.initialStudyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER
          ) {
            return {
              alreadySwitched: true,
              admissionId: app.id,
              programId: app.programId,
              status: app.status,
              previousCohortId: null,
              shouldFinalize: app.status === 'AWAITING_TUITION',
              activated: false,
            }
          }

          const documentedLegacyWaiting = app.studyModeChoice === null &&
            app.learningWaitingRegistration?.admissionId === app.id &&
            app.learningWaitingRegistration?.userId === actor.id &&
            app.learningWaitingRegistration?.programId === app.programId &&
            app.learningWaitingRegistration?.releasedAt === null &&
            app.learningWaitingRegistration?.activatedAt === null
          if (app.studyModeChoice !== STUDENT_STUDY_MODES.HUMAN_LECTURER && !documentedLegacyWaiting) {
            throw new SwitchError(
              'التحويل المجاني إلى الدراسة بالذكاء الاصطناعي متاح فقط لطلبات مسار المحاضر البشري قبل بدء الدراسة.',
              409,
              'SWITCH_NOT_ELIGIBLE',
            )
          }

          if (!PRE_LAUNCH_STATUSES.has(app.status)) {
            throw new SwitchError(
              'لا يمكن تغيير مسار الدراسة بعد بدء الدراسة أو إغلاق الطلب.',
              409,
              'ALREADY_STARTED_OR_CLOSED',
            )
          }

          const waiting = app.learningWaitingRegistration
          if (waiting?.activatedAt) {
            throw new SwitchError(
              'تم إطلاق الدفعة وتفعيل تسجيلك بالفعل؛ لا يمكن تغيير مسار الدراسة بعد الإطلاق.',
              409,
              'COHORT_ALREADY_LAUNCHED',
            )
          }

          let previousCohortId: string | null = null
          if (waiting && waiting.releasedAt === null && waiting.cohortId) {
            previousCohortId = waiting.cohortId
            // Lock the cohort row so a concurrent admin launch and this student switch
            // strictly serialize in PostgreSQL and only one can win.
            await tx.$queryRaw`SELECT id FROM "LearningCohort" WHERE id = ${waiting.cohortId} FOR UPDATE`
            const cohort = await tx.learningCohort.findUnique({
              where: { id: waiting.cohortId },
              select: { id: true, activatedAt: true, revision: true },
            })
            if (cohort?.activatedAt) {
              throw new SwitchError(
                'تم إطلاق الدفعة بالفعل؛ لا يمكن تغيير مسار الدراسة بعد بدء الدفعة.',
                409,
                'COHORT_ALREADY_LAUNCHED',
              )
            }
          }

          await tx.$queryRaw`SELECT id FROM "Enrollment"
            WHERE "userId" = ${actor.id} AND "programId" = ${app.programId} FOR UPDATE`
          const existingEnrollment = await tx.enrollment.findUnique({
            where: { userId_programId: { userId: actor.id, programId: app.programId } },
            select: { id: true, status: true, admissionId: true, academicStartedAt: true },
          })
          const sameWaitingEnrollment = existingEnrollment?.status === 'WAITING_HUMAN_COHORT' && existingEnrollment.admissionId === app.id && !existingEnrollment.academicStartedAt
          if (existingEnrollment && !sameWaitingEnrollment) {
            throw new SwitchError(
              'تم تفعيل تسجيلك في البرنامج بالفعل؛ لا يمكن التحويل بعد بدء الدراسة.',
              409,
              'ENROLLMENT_ALREADY_EXISTS',
            )
          }

          const blocked = await cohortRefundBlockedUsers(tx, app.programId, [actor.id])
          if (blocked.has(actor.id)) {
            throw new SwitchError(
              'يوجد طلب استرداد قائم لهذا البرنامج؛ لا يمكن تغيير مسار الدراسة قبل تسوية طلب الاسترداد.',
              409,
              'REFUND_PENDING',
            )
          }

          const now = new Date()

          if (waiting && waiting.releasedAt === null) {
            const released = await tx.learningWaitingRegistration.updateMany({
              where: { admissionId: app.id, activatedAt: null, releasedAt: null },
              data: { cohortId: null, releasedAt: now },
            })
            if (released.count !== 1) {
              throw new SwitchError(
                'تغيرت حالة حجز الدفعة بالتزامن؛ حدّث الصفحة للتحقق من الحالة الحالية.',
                409,
                'WAITING_STATE_CONFLICT',
              )
            }
            if (previousCohortId) {
              await tx.learningCohortWaitingHistory.upsert({
                where: { cohortId_admissionId: { cohortId: previousCohortId, admissionId: app.id } },
                create: { cohortId: previousCohortId, admissionId: app.id, releasedAt: now },
                update: { releasedAt: now },
              })
              await tx.learningCohort.updateMany({
                where: { id: previousCohortId, activatedAt: null },
                data: { revision: { increment: 1 } },
              })
            }
          }

          const switched = await tx.admissionApplication.updateMany({
            where: {
              id: app.id,
              userId: actor.id,
              studyModeChoice: app.studyModeChoice,
              status: app.status,
            },
            data: {
              studyModeChoice: STUDENT_STUDY_MODES.AI_SELF_STUDY,
              initialStudyModeChoice: app.initialStudyModeChoice || STUDENT_STUDY_MODES.HUMAN_LECTURER,
              studyModeSwitchedAt: now,
              studyModeSwitchReason: reason || null,
              deferredStudyProgramId: null,
            },
          })
          if (switched.count !== 1) {
            throw new SwitchError(
              'تغيرت حالة الطلب بالتزامن؛ حدّث الصفحة.',
              409,
              'ADMISSION_STATE_CONFLICT',
            )
          }

          await tx.auditLog.create({
            data: {
              actorId: actor.id,
              actorName: actor.name,
              action: 'STUDY_MODE_SWITCHED_TO_AI',
              entity: 'AdmissionApplication',
              entityId: app.id,
              details: JSON.stringify({
                admissionId: app.id,
                enrollmentId: existingEnrollment?.id ?? null,
                userId: actor.id,
                programId: app.programId,
                from: app.studyModeChoice || 'DOCUMENTED_LEGACY_WAITING',
                to: STUDENT_STUDY_MODES.AI_SELF_STUDY,
                previousCohortId,
                feeCents: 0,
                reason: reason || null,
              }),
            },
          })

          // seq2238: switch CAS + audit + activation (enrollment CAS,
          // thesis rebase, snapshot, window rebase) commit in this ONE
          // transaction when finance is already ready; identity/choice
          // were re-verified under the admission+enrollment locks above
          // and again inside activateSameWaitingEnrollmentForAi.
          let activated = false
          let finalStatus = app.status
          if (app.status === 'AWAITING_TUITION') {
            // seq2289/2292: explicit ledger read under the admission +
            // enrollment locks above; a different-identity payment aborts
            // the switch with the choice unchanged.
            let payments
            try {
              payments = await readExplicitAdmissionLedger(tx, {
                admissionId: app.id, enrollmentId: existingEnrollment?.id ?? null,
              })
            } catch (error) {
              if (error instanceof ExplicitLedgerIdentityError) {
                throw new SwitchError(
                  'تعذر إثبات هوية الدفعات المرتبطة بهذا الطلب؛ لم يتغير اختيارك.',
                  409, 'PAYMENT_IDENTITY_CONFLICT')
              }
              throw error
            }
            const [appeal, program] = await Promise.all([
              tx.tuitionInstallmentAppeal.findFirst({
                where: { admissionId: app.id, status: { in: ['PENDING', 'APPROVED'] } },
                orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                select: { status: true, approvedInitialAmount: true },
              }),
              tx.program.findUnique({ where: { id: app.programId }, select: { price: true } }),
            ])
            const refundedIds = await paidRefundClaimPaymentIds(tx, payments)
            const financeReady = waitingFinanceReady(
              projectWithoutPaidRefundClaims(payments, refundedIds),
              inferTotalTuition(payments, program?.price ?? 0), appeal)
            if (financeReady) {
              if (sameWaitingEnrollment && existingEnrollment) {
                const switchedEnrollment = await activateSameWaitingEnrollmentForAi(tx, existingEnrollment,
                  { id: app.id, userId: actor.id, programId: app.programId })
                if (!switchedEnrollment) {
                  throw new SwitchError(
                    'تعذر إثبات سجل الانتظار الأصلي لتفعيل الدراسة الذاتية؛ لم يتغير اختيارك.',
                    409, 'WAITING_EVIDENCE_INCOMPLETE')
                }
              } else {
                const created = await tx.enrollment.create({
                  data: { userId: actor.id, programId: app.programId, admissionId: app.id,
                    status: 'ACTIVE', studyMode: STUDENT_STUDY_MODES.AI_SELF_STUDY, legacyBookAccess: true },
                })
                await initializeAcademicEnrollment(tx, created)
              }
              finalStatus = app.supervisorId ? 'THESIS' : 'SUPERVISOR_ASSIGNED'
              const moved = await tx.admissionApplication.updateMany({
                where: { id: app.id, userId: actor.id, status: 'AWAITING_TUITION',
                  studyModeChoice: STUDENT_STUDY_MODES.AI_SELF_STUDY },
                data: { status: finalStatus },
              })
              if (moved.count !== 1) {
                throw new SwitchError('تغيرت حالة الطلب بالتزامن؛ حدّث الصفحة.', 409, 'ADMISSION_STATE_CONFLICT')
              }
              activated = true
            }
          }
          return {
            alreadySwitched: false,
            admissionId: app.id,
            programId: app.programId,
            status: finalStatus,
            previousCohortId,
            shouldFinalize: app.status === 'AWAITING_TUITION' && !activated,
            activated,
          }
        }, { isolationLevel: 'Serializable' })
        break
      } catch (err: any) {
        if (err instanceof SwitchError) throw err
        if (err && typeof err === 'object' && String(err.code) === 'P2034' && attempt < 3) {
          continue
        }
        throw err
      }
    }

    if (!outcome) {
      return NextResponse.json({ error: 'تعارض متزامن أثناء التحويل؛ حدّث الصفحة وحاول مجدداً.', code: 'CONFLICT' }, { status: 409 })
    }

    // If the student was already in AWAITING_TUITION with settled tuition / approved installment / full grant,
    // activate AI self-study enrollment automatically through the canonical settlement finalizer.
    // Unpaid or refunded students remain cleanly in AWAITING_TUITION without premature activation.
    // If post-commit activation encounters a transient fault, NEVER mask the already-committed switch
    // with a generic 500: truthfully report saved AI mode, activationPending=true, and resume path.
    let activationError: string | null = null
    const pendingMessage = 'تم حفظ التحويل للدراسة بالذكاء الاصطناعي، لكن تعذر التحقق من التفعيل الآن. حدّث الصفحة للتحقق أو أعد محاولة التفعيل دون أي رسوم.'
    if (outcome.shouldFinalize) {
      try {
        const blockedNow = await cohortRefundBlockedUsers(db, outcome.programId, [actor.id])
        if (!blockedNow.has(actor.id)) {
          await finalizeAdmissionAfterSettlement(db, outcome.admissionId, {
            source: 'PAYMENT',
            resume: true,
            actor: { id: actor.id, name: actor.name },
          })
        }
      } catch (err) {
        console.error('study-mode-switch post-commit finalization failed:', err)
        activationError = pendingMessage
      }
    }

    const [finalApp, finalEnrollment] = await Promise.all([
      db.admissionApplication.findUnique({
        where: { id: outcome.admissionId },
        select: { status: true, studyModeChoice: true, initialStudyModeChoice: true, studyModeSwitchedAt: true },
      }),
      db.enrollment.findUnique({
        where: { userId_programId: { userId: actor.id, programId: outcome.programId } },
        select: { id: true, status: true, studyMode: true },
      }),
    ]).catch((err) => {
      console.error('study-mode-switch post-commit read failed:', err)
      activationError = pendingMessage
      return [null, null] as const
    })

    const activated = Boolean(finalEnrollment && ['ACTIVE', 'COMPLETED'].includes(finalEnrollment.status))
    const activationPending = Boolean(outcome.shouldFinalize && !activated && (finalApp?.status || outcome.status) === 'AWAITING_TUITION')

    return NextResponse.json({
      ok: true,
      alreadySwitched: outcome.alreadySwitched,
      feeCents: 0,
      admissionId: outcome.admissionId,
      programId: outcome.programId,
      studyModeChoice: finalApp?.studyModeChoice || STUDENT_STUDY_MODES.AI_SELF_STUDY,
      initialStudyModeChoice: finalApp?.initialStudyModeChoice || STUDENT_STUDY_MODES.HUMAN_LECTURER,
      studyModeSwitchedAt: finalApp?.studyModeSwitchedAt || null,
      status: finalApp?.status || outcome.status,
      activated,
      activationPending,
      canResumeActivation: activationPending,
      activationError,
      enrollmentId: finalEnrollment?.id || null,
      enrollmentStudyMode: finalEnrollment?.studyMode || null,
    })
  } catch (error: any) {
    if (error instanceof SwitchError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    }
    if (error instanceof Error && error.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'غير مصرح' }, { status: 401 })
    }
    if (error && typeof error === 'object' && ['P2002', 'P2034'].includes(String(error.code))) {
      return NextResponse.json({ error: 'تعارض متزامن مع عملية أخرى؛ حدّث الصفحة للتحقق من الحالة الحالية.', code: 'CONFLICT' }, { status: 409 })
    }
    console.error('study-mode-switch POST error:', error)
    return NextResponse.json({ error: 'تعذر تنفيذ التحويل حالياً' }, { status: 500 })
  }
}
