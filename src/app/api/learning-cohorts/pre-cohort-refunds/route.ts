import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { cohortRefundBlockedUsers, readLegacyPayoutEvidence, refundPayoutReferenceConflict, lockRefundActivationScope, tryRefundActivationScope, lockRefundPayoutReference, refundSettlementAdminStillAuthorized } from '@/lib/learning-cohort-refund-claims'
import {
  readAdmissionFinance,
  refundDueBy,
  refundDueCents,
  verifiedPaidTuitionCents,
} from '@/lib/learning-cohort-finance-rules'
import { STUDENT_STUDY_MODES } from '@/lib/study-mode-choice'

export const dynamic = 'force-dynamic'

const idSchema = z.string().trim().min(1).max(100)
const reasonSchema = z.string().trim().min(1).max(500)

const postSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('refund'),
    programId: idSchema,
    admissionId: idSchema,
    reason: reasonSchema,
  }).strict(),
  z.object({
    action: z.literal('settleRefund'),
    programId: idSchema,
    refundId: idSchema,
    decision: z.enum(['APPROVED', 'REJECTED', 'PAID']),
    reason: reasonSchema,
    payoutReference: z.string().trim().min(1).max(160).optional(),
    paidCents: z.number().int().nonnegative().optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  }).strict(),
])

const refundAfterStudyError = 'لا يوجد استرداد بعد تفعيل التسجيل في البرنامج'

class PreCohortRefundError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status })
}

const PRE_COHORT_REFUND_ELIGIBLE_STATUSES = [
  'AWAITING_FEE',
  'UNDER_REVIEW',
  'DOCUMENTS_NEED_REPLACEMENT',
  'AWAITING_TUITION',
] as const
const PRE_COHORT_REFUND_STATUS_SET = new Set<string>(PRE_COHORT_REFUND_ELIGIBLE_STATUSES)

// GET /api/learning-cohorts/pre-cohort-refunds?programId=...
// Admin-only view of pre-plan / pre-cohort waiting students and their refund requests
// (stored in the same LearningCohortRefundRequest table with cohortId = null).
export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN') return fail('استرداد ما قبل الدفعة من صلاحيات الإدارة فقط', 403)
    const parsedProgram = idSchema.safeParse(req.nextUrl.searchParams.get('programId'))
    if (!parsedProgram.success) return fail('معرف البرنامج مطلوب', 400)
    const programId = parsedProgram.data

    const [program, humanWaitingApps, preCohortRefunds] = await Promise.all([
      db.program.findUnique({ where: { id: programId }, select: { id: true, titleAr: true } }),
      db.admissionApplication.findMany({
        where: {
          programId,
          userId: { not: null },
          status: { in: [...PRE_COHORT_REFUND_ELIGIBLE_STATUSES] },
          OR: [
            { studyModeChoice: STUDENT_STUDY_MODES.HUMAN_LECTURER },
            { studyModeChoice: null, deferredStudyProgramId: programId },
          ],
        },
        select: {
          id: true,
          reference: true,
          fullName: true,
          userId: true,
          status: true,
          studyModeChoice: true,
          createdAt: true,
          learningWaitingRegistration: { select: { admissionId: true, userId: true, programId: true, cohortId: true, activatedAt: true, releasedAt: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      db.learningCohortRefundRequest.findMany({
        where: { programId, cohortId: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
        select: {
          id: true,
          cohortId: true,
          programId: true,
          userId: true,
          enrollmentId: true,
          admissionId: true,
          dueCents: true,
          currency: true,
          dueBy: true,
          status: true,
          payoutReference: true,
          reason: true,
          createdAt: true,
        },
      }),
    ])

    if (!program) return fail('البرنامج غير موجود', 404)

    const userIds = Array.from(
      new Set([
        ...humanWaitingApps.map((a) => a.userId).filter((v): v is string => Boolean(v)),
        ...preCohortRefunds.map((r) => r.userId).filter(Boolean),
      ]),
    )
    const legacyPayouts = new Map(preCohortRefunds.filter(r => r.status === 'PAID' && !r.payoutReference).map(r => [r.id, r]))
    const [enrollments, blockedUsers, refundUsers, refundAdmissions, payoutLogs] = await Promise.all([
      userIds.length
        ? db.enrollment.findMany({
            where: { programId, userId: { in: userIds }, status: { not: 'PENDING_PAYMENT' } },
            select: { userId: true, status: true, admissionId: true, academicStartedAt: true },
          })
        : [],
      userIds.length ? cohortRefundBlockedUsers(db, programId, userIds) : new Set<string>(),
      userIds.length
        ? db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [],
      preCohortRefunds.some((r) => r.admissionId)
        ? db.admissionApplication.findMany({
            where: { id: { in: preCohortRefunds.map((r) => r.admissionId).filter((v): v is string => Boolean(v)) } },
            select: { id: true, reference: true },
          })
        : [],
      legacyPayouts.size
        ? db.auditLog.findMany({
            where: {
              entity: 'LearningCohortRefundRequest',
              action: 'LEARNING_COHORT_REFUND_PAID',
              entityId: { in: [...legacyPayouts.keys()] },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: { entityId: true, details: true },
          })
        : [],
    ])

    // seq2210: exact held FK waiting row, not launched, is pre-launch —
    // refundable per policy; any other non-pending enrollment is studying.
    const heldAdmissionByUser = new Map(humanWaitingApps.filter(a => a.userId
      && a.learningWaitingRegistration?.admissionId === a.id
      && a.learningWaitingRegistration?.userId === a.userId
      && a.learningWaitingRegistration?.programId === programId
      && !a.learningWaitingRegistration?.activatedAt
      && a.learningWaitingRegistration?.releasedAt === null).map(a => [a.userId as string, a.id]))
    const startedUsers = new Set(enrollments.filter(e => !(e.status === 'WAITING_HUMAN_COHORT'
      && !e.academicStartedAt && heldAdmissionByUser.get(e.userId) === e.admissionId)).map((e) => e.userId))
    const userNames = new Map<string, string>(refundUsers.map((u) => [u.id, u.name] as const))
    const admissionRefs = new Map<string, string>(refundAdmissions.map((a) => [a.id, a.reference] as const))
    const payoutRefs = new Map<string, string>()
    for (const log of payoutLogs) {
      if (!log.entityId || payoutRefs.has(log.entityId) || !log.details) continue
      const refund = legacyPayouts.get(log.entityId)
      const reference = refund && readLegacyPayoutEvidence(log.details, refund)
      if (reference) payoutRefs.set(log.entityId, reference)
    }

    const waitingCandidates: Array<{
      admissionId: string
      reference: string
      studentName: string
      status: string
      studyModeChoice: string | null
      refundableCents: number
      currency: string
      hasPaidRefund: boolean
      refundBlocked: boolean
      canRequestRefund: boolean
    }> = []
    for (const app of humanWaitingApps) {
      if (!app.userId) continue
      if (app.learningWaitingRegistration?.activatedAt) continue
      const studying = startedUsers.has(app.userId)
      const finance = await readAdmissionFinance(db, { admissionId: app.id, userId: app.userId, programId })
      const paid = finance ? verifiedPaidTuitionCents(finance.availablePayments) : null
      const refundableCents = paid?.ok ? paid.cents : 0
      const currency = paid?.ok ? paid.currency : 'USD'
      waitingCandidates.push({
        admissionId: app.id,
        reference: app.reference,
        studentName: userNames.get(app.userId) || app.fullName,
        status: app.status,
        studyModeChoice: app.studyModeChoice,
        refundableCents,
        currency,
        hasPaidRefund: Boolean(finance?.hasPaidRefundClaims),
        refundBlocked: blockedUsers.has(app.userId),
        canRequestRefund: !studying && !blockedUsers.has(app.userId) && Boolean(paid?.ok && (paid.paidRows.length > 0 || !finance?.hasPaidRefundClaims)),
      })
    }

    const refundRequests = preCohortRefunds.map(({ userId, payoutReference, ...item }) => ({
      ...item,
      studentName: userNames.get(userId) ?? null,
      admissionReference: item.admissionId ? (admissionRefs.get(item.admissionId) ?? null) : null,
      payoutReference: item.status === 'PAID' ? (payoutReference ?? payoutRefs.get(item.id) ?? null) : null,
    }))

    return NextResponse.json(
      { program, waitingCandidates, refundRequests },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return fail('غير مصرح', 401)
    console.error('pre-cohort-refunds GET error:', error)
    return fail('تعذر تحميل استردادات ما قبل الدفعة', 500)
  }
}

// POST /api/learning-cohorts/pre-cohort-refunds
// Admin-only pre-plan / pre-cohort refund request & settlement using the exact same
// LearningCohortRefundRequest + LearningCohortRefundPaymentClaim (@unique paymentId) ledger.
export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'ADMIN') return fail('استرداد ما قبل الدفعة من صلاحيات الإدارة فقط', 403)
    const parsed = postSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return fail('بيانات غير صالحة', 400)
    const input = parsed.data

    if (input.action === 'settleRefund') {
      // The preliminary read chooses a lock, never a settlement decision.
      const identity = await db.learningCohortRefundRequest.findFirst({
        where: { id: input.refundId, programId: input.programId, cohortId: null },
        select: { id: true, programId: true, userId: true, cohortId: true },
      })
      if (!identity) throw new PreCohortRefundError('طلب الاسترداد غير موجود', 404)
      const settled = await db.$transaction(async (tx) => {
        await lockRefundActivationScope(tx, identity.programId, identity.userId)
        if (input.decision === 'PAID' && input.payoutReference) await lockRefundPayoutReference(tx, input.payoutReference)
        if (!await refundSettlementAdminStillAuthorized(tx, actor.id)) throw new PreCohortRefundError('استرداد ما قبل الدفعة من صلاحيات الإدارة فقط', 403)
        const row = await tx.learningCohortRefundRequest.findFirst({
          where: { id: input.refundId, programId: input.programId, cohortId: null },
          include: { claims: true },
        })
        if (!row) throw new PreCohortRefundError('طلب الاسترداد غير موجود', 404)
        if (row.userId !== identity.userId || row.programId !== identity.programId || row.cohortId !== identity.cohortId) {
          throw new PreCohortRefundError('تغيرت حالة الطلب؛ حدّث الصفحة', 409)
        }
        const allowed = row.status === 'REQUESTED' ? ['APPROVED', 'REJECTED'] : row.status === 'APPROVED' ? ['PAID', 'REJECTED'] : []
        if (!allowed.includes(input.decision)) throw new PreCohortRefundError('انتقال حالة الاسترداد غير مسموح أو سبق البت فيه', 409)
        let payoutReference: string | undefined
        if (input.decision === 'PAID') {
          if (!input.payoutReference || input.paidCents !== row.dueCents || input.currency !== row.currency) {
            throw new PreCohortRefundError('وثّق مرجع الصرف الفعلي والمبلغ والعملة المطابقين للطلب', 400)
          }
          if (
            row.claims.some((claim) => claim.currency !== row.currency) ||
            row.claims.reduce((sum, claim) => sum + claim.amountCents, 0) !== row.dueCents
          ) {
            throw new PreCohortRefundError('أصول مبلغ الاسترداد غير مطابقة؛ راجع السجل المالي', 409)
          }
          const conflict = await refundPayoutReferenceConflict(tx, input.payoutReference, row.id)
          if (conflict === 'RECONCILE') throw new PreCohortRefundError('مرجع الصرف مرتبط بسجل مصروف لا يتطابق مبلغه أو عملته؛ راجع السجل المالي قبل التوثيق', 409)
          if (conflict === 'USED') throw new PreCohortRefundError('مرجع الصرف موثّق لطلب استرداد آخر', 409)
          payoutReference = input.payoutReference
        } else if (input.payoutReference !== undefined || input.paidCents !== undefined || input.currency !== undefined) {
          throw new PreCohortRefundError('بيانات الصرف تخص توثيق الصرف فقط', 400)
        }
        const changed = await tx.learningCohortRefundRequest.updateMany({
          where: { id: row.id, status: row.status, programId: identity.programId, userId: identity.userId, cohortId: null },
          data: { status: input.decision, ...(payoutReference ? { payoutReference } : {}), ...(input.decision === 'REJECTED' ? { zeroClaimKey: null } : {}) },
        })
        if (changed.count !== 1) throw new PreCohortRefundError('تغيرت حالة الطلب؛ حدّث الصفحة', 409)
        if (input.decision === 'REJECTED') {
          await tx.learningCohortRefundPaymentClaim.deleteMany({ where: { refundRequestId: row.id } })
        }
        await tx.auditLog.create({
          data: {
            actorId: actor.id,
            actorName: actor.name,
            action: 'LEARNING_COHORT_REFUND_' + input.decision,
            entity: 'LearningCohortRefundRequest',
            entityId: row.id,
            details: JSON.stringify({
              cohortId: null,
              preCohort: true,
              programId: row.programId,
              admissionId: row.admissionId,
              previousStatus: row.status,
              nextStatus: input.decision,
              reason: input.reason,
              dueCents: row.dueCents,
              currency: row.currency,
              claims: row.claims.map((claim) => ({ paymentId: claim.paymentId, amountCents: claim.amountCents, currency: claim.currency })),
              ...(input.decision === 'PAID' ? { payoutReference: input.payoutReference, paidCents: input.paidCents } : {}),
            }),
          },
        })
        return {
          id: row.id,
          cohortId: null,
          programId: row.programId,
          admissionId: row.admissionId,
          status: input.decision,
          dueCents: row.dueCents,
          currency: row.currency,
        }
      }, { isolationLevel: 'ReadCommitted' })

      return NextResponse.json({ ok: true, refund: settled })
    }

    // Identity hint only; all decisions remain in the original Serializable
    // transaction. Nonblocking acquisition preserves its existing SSI checks.
    const identity = await db.admissionApplication.findFirst({
      where: { id: input.admissionId, programId: input.programId }, select: { id: true, userId: true, programId: true },
    })
    if (!identity?.userId || !identity.programId) throw new PreCohortRefundError('طلب القبول غير موجود في هذا البرنامج', 404)
    const scopeUser = identity.userId, scopeProgram = identity.programId
    const created = await db.$transaction(async (tx) => {
      if (!await tryRefundActivationScope(tx, scopeProgram, scopeUser)) throw new PreCohortRefundError('تعارض مع تعديل آخر؛ حدّث الصفحة', 409)
      // Do not filter by current status: a PENDING row that B activated
      // after this transaction's snapshot must cause serialization failure.
      await tx.$queryRaw`SELECT id FROM "Enrollment" WHERE "userId" = ${scopeUser} AND "programId" = ${scopeProgram} FOR UPDATE NOWAIT`
      if (!await refundSettlementAdminStillAuthorized(tx, actor.id)) throw new PreCohortRefundError('استرداد ما قبل الدفعة من صلاحيات الإدارة فقط', 403)
      const app = await tx.admissionApplication.findFirst({
        where: { id: input.admissionId, programId: input.programId },
        select: {
          id: true,
          userId: true,
          programId: true,
          status: true,
          studyModeChoice: true,
          deferredStudyProgramId: true,
          learningWaitingRegistration: { select: { admissionId: true, userId: true, programId: true, activatedAt: true, cohortId: true, releasedAt: true } },
        },
      })
      if (!app || !app.userId || !app.programId) {
        throw new PreCohortRefundError('طلب القبول غير موجود في هذا البرنامج', 404)
      }
      if (app.userId !== scopeUser || app.programId !== scopeProgram) throw new PreCohortRefundError('تغير ربط طلب القبول؛ حدّث الصفحة', 409)
      if (app.learningWaitingRegistration?.activatedAt) {
        throw new PreCohortRefundError(refundAfterStudyError, 409)
      }
      const enrollments = await tx.enrollment.findMany({
        where: { userId: app.userId, programId: app.programId, status: { not: 'PENDING_PAYMENT' } },
        select: { id: true, status: true, admissionId: true, academicStartedAt: true },
      })
      const exactHeld = enrollments.length === 1 && enrollments[0].status === 'WAITING_HUMAN_COHORT'
        && enrollments[0].admissionId === app.id && !enrollments[0].academicStartedAt
        && app.learningWaitingRegistration?.admissionId === app.id
        && app.learningWaitingRegistration?.userId === app.userId
        && app.learningWaitingRegistration?.programId === app.programId
        && !app.learningWaitingRegistration?.activatedAt
        && app.learningWaitingRegistration?.releasedAt === null
      if (enrollments.length && !exactHeld) {
        throw new PreCohortRefundError(refundAfterStudyError, 409)
      }
      const isEligibleHumanTrack =
        app.studyModeChoice === STUDENT_STUDY_MODES.HUMAN_LECTURER ||
        (app.studyModeChoice === null && app.deferredStudyProgramId === app.programId)
      if (!isEligibleHumanTrack) {
        throw new PreCohortRefundError('استرداد ما قبل الدفعة متاح فقط لطلبات انتظار المسار البشري غير المفعّلة', 409)
      }
      if (!PRE_COHORT_REFUND_STATUS_SET.has(app.status)) {
        throw new PreCohortRefundError('حالة طلب القبول مغلقة أو غير مؤهلة لاسترداد ما قبل الدفعة', 409)
      }
      if (
        app.learningWaitingRegistration &&
        app.learningWaitingRegistration.releasedAt === null &&
        app.learningWaitingRegistration.cohortId !== null && !exactHeld
      ) {
        throw new PreCohortRefundError('هذا الطالب مرتبط بدفعة قائمة؛ يرجى تنفيذ الاسترداد من ملف الدفعة نفسها', 409)
      }

      // Match the official candidate list: a pending request blocks another
      // request for this program and student, even if a new receipt appeared
      // after a zero-claim request. Keep the existing serializable snapshot.
      if ((await cohortRefundBlockedUsers(tx, app.programId, [app.userId])).has(app.userId)) {
        throw new PreCohortRefundError('يوجد طلب استرداد سارٍ لهذا الطالب في البرنامج؛ سوِّه أولًا', 409)
      }

      const finance = await readAdmissionFinance(tx, {
        admissionId: app.id,
        userId: app.userId,
        programId: app.programId,
      })
      if (!finance) throw new PreCohortRefundError('طلب القبول غير موجود', 404)

      const paid = verifiedPaidTuitionCents(finance.availablePayments)
      if (paid.ok && paid.paidRows.length === 0 && finance.hasPaidRefundClaims) {
        throw new PreCohortRefundError('لا توجد مدفوعات جديدة قابلة للاسترداد', 409)
      }
      if (!paid.ok) {
        throw new PreCohortRefundError(`تعذر تأكيد مبلغ الاسترداد: المدفوعات غير موثّقة (${paid.reason})`, 409)
      }

      const now = new Date()
      const dueCents = refundDueCents({ cohortStarted: false, paidTuitionCents: paid.cents })
      const dueByDate = dueCents > 0 ? refundDueBy(now) : null
      const paymentIds = paid.paidRows.map((row) => row.id)

      if (paymentIds.length > 0) {
        const sortedIds = [...paymentIds].sort()
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id IN (${Prisma.join(sortedIds)}) ORDER BY id ASC FOR UPDATE`
        const claimed = await tx.learningCohortRefundPaymentClaim.findFirst({
          where: { paymentId: { in: sortedIds } },
          select: { paymentId: true },
        })
        if (claimed) {
          throw new PreCohortRefundError('سبق تسجيل طلب استرداد لأصل الدفع نفسه؛ لا يجوز تكرار الاسترداد', 409)
        }
      }

      const zeroClaimKey = paymentIds.length === 0
        ? `zero:precohort:${app.programId}:${app.id}`
        : null
      if (zeroClaimKey) {
        const existingZero = await tx.learningCohortRefundRequest.findUnique({
          where: { zeroClaimKey },
          select: { id: true },
        })
        if (existingZero) {
          throw new PreCohortRefundError('سبق تسجيل طلب استرداد لهذا الطلب قبل تشكيل الدفعة', 409)
        }
      }

      const refundRow = await tx.learningCohortRefundRequest.create({
        data: {
          cohortId: null,
          programId: app.programId,
          userId: app.userId,
          enrollmentId: null,
          admissionId: app.id,
          dueCents,
          currency: paid.currency,
          dueBy: dueByDate,
          status: 'REQUESTED',
          reason: input.reason,
          requestedById: actor.id,
          zeroClaimKey,
        },
        select: { id: true, status: true },
      })

      if (paid.paidRows.length > 0) {
        await tx.learningCohortRefundPaymentClaim.createMany({
          data: paid.paidRows.map((row) => ({
            refundRequestId: refundRow.id,
            paymentId: row.id,
            amountCents: row.amountCents,
            currency: row.currency,
          })),
        })
      }

      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          actorName: actor.name,
          action: 'LEARNING_PRE_COHORT_REFUND_REQUESTED',
          entity: 'LearningCohortRefundRequest',
          entityId: refundRow.id,
          details: JSON.stringify({
            cohortId: null,
            programId: app.programId,
            admissionId: app.id,
            paymentIds,
            dueCents,
            currency: paid.currency,
            ...(dueByDate ? { dueBy: dueByDate.toISOString() } : {}),
            reason: input.reason,
          }),
        },
      })

      return {
        id: refundRow.id,
        cohortId: null,
        programId: app.programId,
        admissionId: app.id,
        dueCents,
        currency: paid.currency,
        ...(dueByDate ? { dueBy: dueByDate.toISOString() } : {}),
        status: refundRow.status,
        paymentIds,
      }
    }, { isolationLevel: 'Serializable' })

    return NextResponse.json({ ok: true, refund: created }, { status: 201 })
  } catch (error: any) {
    if (error instanceof PreCohortRefundError) return fail(error.message, error.status)
    if (error instanceof Error && error.message === 'UNAUTHORIZED') return fail('غير مصرح', 401)
    if (error?.code === 'P2010' && ['55P03', '40P01', '40001'].includes(String(error?.meta?.code))) return fail('تعارض مع تعديل آخر؛ حدّث الصفحة', 409)
    if (error && typeof error === 'object' && ['P2002', 'P2034'].includes(String(error.code))) {
      return fail('تعارض مع تعديل آخر أو طلب استرداد مسجّل مسبقًا؛ حدّث الصفحة', 409)
    }
    console.error('pre-cohort-refunds POST error:', error)
    return fail('تعذر تنفيذ عملية الاسترداد', 500)
  }
}
