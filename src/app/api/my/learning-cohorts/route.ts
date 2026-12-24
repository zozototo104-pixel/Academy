import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { cohortRefundBlockedUsers, eligibleAiSelfStudyAdmissions, eligibleWaitingAdmissions, readLegacyStudyChoiceAdmissions } from '@/lib/learning-waiting-registration'
import { approvedTeachingMode } from '@/lib/learning-plan-policy'
import { STUDENT_STUDY_MODES } from '@/lib/study-mode-choice'
import { LEARNING_WAITING_REQUEST_SOURCE } from '@/lib/learning-waiting-request-types'

export const dynamic = 'force-dynamic'

// Only the authenticated student's own current roster memberships.
// Never expose other students, internal plan drafts, or proposed dates.
export async function GET() {
  try {
    const actor = await requireUser()
    if (actor.role !== 'STUDENT') return NextResponse.json({ error: 'غير مصرح' }, { status: 403 })
    const [members, allEnrollments, waitingRequestHistory] = await Promise.all([
      db.learningCohortMember.findMany({
        where: { releasedAt: null, enrollment: { userId: actor.id }, cohort: { status: { not: 'CANCELLED' } } },
        select: {
          enrollmentId: true,
          enrollment: { select: { programId: true, status: true, admissionId: true, academicStartedAt: true } },
          cohort: {
            select: {
              id: true,
              title: true,
              programId: true,
              status: true,
              planRevision: true,
              scheduledStartAt: true,
              activatedAt: true,
              plan: {
                select: {
                  revision: true,
                  status: true,
                  teachingMode: true,
                  program: { select: { titleAr: true, active: true } },
                  supervisor: { select: { role: true, status: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      db.enrollment.findMany({
        where: { userId: actor.id },
        select: { programId: true, status: true, admissionId: true, academicStartedAt: true },
      }),
      // The active waiting rows already show their own receipts. Keep prior
      // receipts discoverable when the reservation ends, even after activation.
      db.$queryRaw<Array<{ admissionId: string; reference: string; programTitle: string }>>`
        SELECT a.id AS "admissionId", a.reference, COALESCE(p."titleAr", a.program) AS "programTitle"
        FROM "AdmissionApplication" a LEFT JOIN "Program" p ON p.id = a."programId"
        WHERE a."userId" = ${actor.id}
          AND EXISTS (
            SELECT 1 FROM "HumanHandoffRequest" h
            WHERE h."requesterId" = a."userId" AND h."sourceRef" = a.id
              AND h.source = ${LEARNING_WAITING_REQUEST_SOURCE}
          )
          AND NOT EXISTS (
            SELECT 1 FROM "LearningWaitingRegistration" w
            WHERE w."admissionId" = a.id AND w."userId" = a."userId" AND w."programId" = a."programId"
              AND w."releasedAt" IS NULL AND w."activatedAt" IS NULL AND a.status = 'AWAITING_TUITION'
              AND a."studyModeChoice" IS DISTINCT FROM ${STUDENT_STUDY_MODES.AI_SELF_STUDY}
          )
        ORDER BY a."createdAt" DESC, a.id DESC
        LIMIT 30
      `,
    ])
    // A recovered WAITING enrollment is not an active enrollment: it must not
    // hide its own pre-plan waiting row, nor appear in the active cohort list.
    const enrolledProgramIds = new Set(allEnrollments.filter((e) => e.status !== 'WAITING_HUMAN_COHORT').map((e) => e.programId))

    const cohorts = members
      .filter((m) => m.enrollment.programId === m.cohort.programId && m.enrollment.status !== 'WAITING_HUMAN_COHORT')
      .map((m) => {
        const c = m.cohort
        const current =
          c.plan.status === 'APPROVED' &&
          c.plan.revision === c.planRevision &&
          c.plan.program.active &&
          c.plan.supervisor.role === 'SUPERVISOR' &&
          c.plan.supervisor.status === 'ACTIVE'
        const status = c.activatedAt ? 'STARTED' : current ? c.status : 'UNDER_REVIEW'
        return {
          enrollmentId: m.enrollmentId,
          admissionId: null as string | null,
          programId: c.programId,
          programTitle: c.plan.program.titleAr,
          title: c.title,
          status,
          teachingMode: approvedTeachingMode(c.plan),
          studyModeChoice: STUDENT_STUDY_MODES.HUMAN_LECTURER,
          canSwitchToAiSelfStudy: false,
          refundBlocked: false,
          activatedAt: c.activatedAt,
          scheduledStartAt: status === 'SCHEDULE_APPROVED' || status === 'STARTED' ? c.scheduledStartAt : null,
        }
      })

    const waiting = await db.learningWaitingRegistration.findMany({
      where: {
        userId: actor.id,
        activatedAt: null,
        releasedAt: null,
        admission: {
          userId: actor.id,
          status: 'AWAITING_TUITION',
          OR: [{ studyModeChoice: null }, { studyModeChoice: { not: STUDENT_STUDY_MODES.AI_SELF_STUDY } }],
        },
      },
      select: {
        admissionId: true,
        programId: true,
        admission: { select: { programId: true, studyModeChoice: true } },
        plan: {
          select: {
            revision: true,
            status: true,
            teachingMode: true,
            program: { select: { titleAr: true, active: true } },
            supervisor: { select: { role: true, status: true } },
          },
        },
        cohort: { select: { programId: true, title: true, status: true, scheduledStartAt: true, planRevision: true, activatedAt: true } },
      },
      orderBy: { reservedAt: 'desc' },
    })

    const ownWaiting = waiting.filter((w) => w.admission.programId === w.programId)
    const waitingAdmissionIds = new Set(ownWaiting.map((w) => w.admissionId))

    // Also include explicit HUMAN_LECTURER admissions awaiting program preparation
    // (no LearningWaitingRegistration row yet because no plan/cohort exists yet).
    const prePlanHumanApps = await db.admissionApplication.findMany({
      where: {
        userId: actor.id,
        studyModeChoice: STUDENT_STUDY_MODES.HUMAN_LECTURER,
        status: { in: ['AWAITING_FEE', 'UNDER_REVIEW', 'DOCUMENTS_NEED_REPLACEMENT', 'AWAITING_TUITION'] },
        programId: { not: null },
        learningWaitingRegistration: null,
      },
      select: {
        id: true,
        programId: true,
        program: true,
        status: true,
        studyModeChoice: true,
        programRef: {
          select: {
            titleAr: true,
            active: true,
            learningPlan: {
              select: {
                status: true,
                teachingMode: true,
                deferredEnrollmentEnabled: true,
                supervisor: { select: { role: true, status: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })
    const activePrePlan = prePlanHumanApps.filter(
      (a): a is typeof a & { programId: string } =>
        Boolean(a.programId && !waitingAdmissionIds.has(a.id) && !enrolledProgramIds.has(a.programId)),
    )

    // Also include recently switched-to-AI admissions that are still in AWAITING_TUITION
    // without an activated enrollment (e.g. if post-switch finalization hit a transient fault)
    // so reloading never loses visibility of the saved AI mode or the resume-activation action.
    const switchedPendingApps = await db.admissionApplication.findMany({
      where: {
        userId: actor.id,
        studyModeChoice: STUDENT_STUDY_MODES.AI_SELF_STUDY,
        initialStudyModeChoice: STUDENT_STUDY_MODES.HUMAN_LECTURER,
        studyModeSwitchedAt: { not: null },
        status: 'AWAITING_TUITION',
        programId: { not: null },
      },
      select: {
        id: true,
        programId: true,
        program: true,
        programRef: { select: { titleAr: true } },
      },
      orderBy: { studyModeSwitchedAt: 'desc' },
    })
    const activeSwitchedPending = switchedPendingApps.filter(
      (a): a is typeof a & { programId: string } =>
        Boolean(a.programId && !waitingAdmissionIds.has(a.id) && !enrolledProgramIds.has(a.programId)),
    )

    // Reuse canonical financial eligibility strictly within the authenticated student's own scope:
    // - Human/legacy waiting registrations use eligibleWaitingAdmissions (human-only waitlist rules)
    // - Switched-to-AI admissions awaiting activation use eligibleAiSelfStudyAdmissions (never enters waitlist/launch)
    const eligibleIds = new Set<string>()
    const aiEligibleIds = new Set<string>()
    const refundBlockedProgramIds = new Set<string>()
    const humanWaitingItems = [
      ...ownWaiting.map((w) => ({ admissionId: w.admissionId, userId: actor.id, programId: w.programId })),
      ...activePrePlan.map((a) => ({ admissionId: a.id, userId: actor.id, programId: a.programId })),
    ]
    const aiPendingItems = activeSwitchedPending.map((a) => ({ admissionId: a.id, userId: actor.id, programId: a.programId }))
    const programIds = [...new Set([...humanWaitingItems, ...aiPendingItems].map((w) => w.programId))]
    for (const pid of programIds) {
      const scopedHuman = humanWaitingItems.filter((w) => w.programId === pid)
      const scopedAi = aiPendingItems.filter((w) => w.programId === pid)
      const [eligibleHuman, eligibleAi, blocked] = await Promise.all([
        scopedHuman.length ? eligibleWaitingAdmissions(db, pid, scopedHuman) : new Map(),
        scopedAi.length ? eligibleAiSelfStudyAdmissions(db, pid, scopedAi) : new Map(),
        cohortRefundBlockedUsers(db, pid, [actor.id]),
      ])
      for (const admissionId of eligibleHuman.keys()) eligibleIds.add(admissionId)
      for (const admissionId of eligibleAi.keys()) aiEligibleIds.add(admissionId)
      if (blocked.has(actor.id)) refundBlockedProgramIds.add(pid)
    }

    const reservations = ownWaiting.map((w) => {
      const c = w.cohort?.programId === w.programId ? w.cohort : null
      const current =
        w.plan.status === 'APPROVED' &&
        w.plan.program.active &&
        w.plan.supervisor.role === 'SUPERVISOR' &&
        w.plan.supervisor.status === 'ACTIVE' &&
        (!c || c.planRevision === w.plan.revision)
      const status = !current ? 'UNDER_REVIEW' : !c || c.status === 'CANCELLED' ? 'WAITING' : c.status
      const financiallyEligible = eligibleIds.has(w.admissionId)
      const refundBlocked = refundBlockedProgramIds.has(w.programId)
      // No false button: mirror the switch endpoint — explicit human OR a
      // documented legacy waiting row (this row, matching user/program,
      // unreleased/unactivated by query), no launched cohort, no blocking
      // enrollment (a same-admission WAITING enrollment is allowed), and
      // no refund block.
      const canSwitchToAiSelfStudy =
        (w.admission.studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER ||
          w.admission.studyModeChoice === null) &&
        !c?.activatedAt &&
        !enrolledProgramIds.has(w.programId) &&
        !refundBlocked
      return {
        financiallyEligible,
        activatedAt: null,
        teachingMode: approvedTeachingMode(w.plan),
        enrollmentId: 'waiting:' + w.admissionId,
        admissionId: w.admissionId,
        studyModeChoice: w.admission.studyModeChoice || null,
        canSwitchToAiSelfStudy,
        canResumeAiActivation: false,
        refundBlocked,
        programId: w.programId,
        programTitle: w.plan.program.titleAr,
        title: c && c.status !== 'CANCELLED' ? c.title : 'قائمة انتظار الدفعة',
        status,
        scheduledStartAt: status === 'SCHEDULE_APPROVED' ? c?.scheduledStartAt ?? null : null,
        waiting: true,
      }
    })

    const prePlanReservations = activePrePlan.map((a) => {
      const plan = a.programRef?.learningPlan
      const planReady = Boolean(
        plan &&
          plan.status === 'APPROVED' &&
          plan.teachingMode !== 'SELF_STUDY' &&
          plan.deferredEnrollmentEnabled &&
          plan.supervisor.role === 'SUPERVISOR' &&
          plan.supervisor.status === 'ACTIVE',
      )
      const refundBlocked = refundBlockedProgramIds.has(a.programId)
      return {
        financiallyEligible: eligibleIds.has(a.id),
        activatedAt: null,
        teachingMode: planReady && plan ? approvedTeachingMode(plan) : null,
        enrollmentId: 'waiting:' + a.id,
        admissionId: a.id,
        studyModeChoice: STUDENT_STUDY_MODES.HUMAN_LECTURER,
        canSwitchToAiSelfStudy: !refundBlocked,
        canResumeAiActivation: false,
        refundBlocked,
        programId: a.programId,
        programTitle: a.programRef?.titleAr || a.program,
        title: planReady ? 'قائمة انتظار الدفعة' : 'بانتظار تجهيز المسار البشري',
        status: planReady ? 'WAITING' : 'WAITING_PREPARATION',
        scheduledStartAt: null,
        waiting: true,
      }
    })

    const switchedPendingReservations = activeSwitchedPending.map((a) => {
      const refundBlocked = refundBlockedProgramIds.has(a.programId)
      const financiallyEligible = aiEligibleIds.has(a.id)
      return {
        financiallyEligible,
        activatedAt: null,
        teachingMode: null,
        enrollmentId: 'switched:' + a.id,
        admissionId: a.id,
        studyModeChoice: STUDENT_STUDY_MODES.AI_SELF_STUDY,
        canSwitchToAiSelfStudy: false,
        canResumeAiActivation: financiallyEligible && !refundBlocked,
        refundBlocked,
        programId: a.programId,
        programTitle: a.programRef?.titleAr || a.program,
        title: 'تم التحويل للدراسة بالذكاء الاصطناعي — بانتظار التفعيل',
        status: 'SWITCHED_ACTIVATION_PENDING',
        scheduledStartAt: null,
        waiting: false,
      }
    })

    // Empty-choice clarification on a human/minimum program: visible as its
    // own waiting state, with no seat/waiting row and no invented choice.
    const clarificationApps = await db.admissionApplication.findMany({
      where: {
        userId: actor.id, studyModeChoice: null, status: 'AWAITING_TUITION',
        programId: { not: null }, learningWaitingRegistration: null,
        programRef: { is: { learningPlan: { is: { teachingMode: { in: ['HUMAN_LED', 'HYBRID'] }, startPolicy: 'MINIMUM' } } } },
      },
      select: { id: true, programId: true, program: true, programRef: { select: { titleAr: true } } },
      orderBy: { createdAt: 'desc' },
    })
    const clarificationReservations = clarificationApps
      .filter((a): a is typeof a & { programId: string } => Boolean(a.programId && !enrolledProgramIds.has(a.programId)))
      .map((a) => ({
        financiallyEligible: false, activatedAt: null, teachingMode: null,
        enrollmentId: 'clarification:' + a.id, admissionId: a.id, studyModeChoice: null,
        canSwitchToAiSelfStudy: false, canResumeAiActivation: false, refundBlocked: false,
        programId: a.programId, programTitle: a.programRef?.titleAr || a.program,
        title: 'بانتظار تحديد نمط الدراسة', status: 'WAITING_CLARIFICATION',
        scheduledStartAt: null, waiting: true,
      }))
    const legacyStudyChoices = await readLegacyStudyChoiceAdmissions(db, actor.id)
    return NextResponse.json(
      { cohorts: [...cohorts, ...reservations, ...prePlanReservations, ...switchedPendingReservations, ...clarificationReservations], legacyStudyChoices, waitingRequestHistory },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'غير مصرح' }, { status: 401 })
    console.error('student learning cohorts', error)
    return NextResponse.json({ error: 'تعذر تحميل الدفعات' }, { status: 500 })
  }
}
