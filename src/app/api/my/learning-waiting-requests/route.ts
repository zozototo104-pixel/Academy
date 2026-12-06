import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { LEARNING_WAITING_REQUEST_SOURCE as source, learningWaitingRequestLabels, learningWaitingRequestLockKey, LEARNING_WAITING_REVIEW_ACTION, LEARNING_WAITING_REVIEW_ENTITY,
  waitingReviewFromAudit, type LearningWaitingRequestKind } from '@/lib/learning-waiting-request-types'

export const dynamic = 'force-dynamic'
const admissionIdSchema = z.string().trim().min(1).max(100)
const kindSchema = z.enum(['DEFER', 'TRANSFER', 'CANCEL'])
const submission = z.object({
  admissionId: admissionIdSchema,
  kind: kindSchema,
  requestKey: z.string().uuid(),
  reason: z.string().trim().min(1).max(1200),
}).strict()
const subject = (kind: LearningWaitingRequestKind) => `طلب بشأن انتظار الدفعة: ${learningWaitingRequestLabels[kind]}`
const kinds = Object.keys(learningWaitingRequestLabels) as LearningWaitingRequestKind[]
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
function fail(error: unknown) {
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return json({ error: 'يجب تسجيل الدخول' }, 401)
  console.error('student waiting request operation failed')
  return json({ error: 'تعذر معالجة الطلب' }, 500)
}

function ownAdmission(tx: Pick<Prisma.TransactionClient, 'admissionApplication'>, admissionId: string, userId: string) {
  return tx.admissionApplication.findFirst({
    where: { id: admissionId, userId },
    select: { id: true, reference: true, programId: true, program: true, status: true },
  })
}

async function receipts(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, admissionId: string, userId: string) {
  // Keep unresolved requests visible even if an older ticket was reopened
  // after many newer ones were handled. The same ordering guards intake.
  const records = await tx.$queryRaw<Array<{ id: string; subject: string; createdAt: Date; handled: boolean }>>`
    SELECT h.id, h.subject, h."createdAt", COALESCE(c.handled, FALSE) AS handled
    FROM "HumanHandoffRequest" h
    LEFT JOIN "ContactMessage" c ON c.id = h."contactMessageId"
    WHERE h.source = ${source} AND h."sourceRef" = ${admissionId} AND h."requesterId" = ${userId}
      AND h.subject IN (${Prisma.join(kinds.map(subject))})
    ORDER BY COALESCE(c.handled, FALSE) ASC, COALESCE((
      SELECT MAX(l."createdAt") FROM "AuditLog" l
      WHERE l.action = ${LEARNING_WAITING_REVIEW_ACTION}
        AND l.entity = ${LEARNING_WAITING_REVIEW_ENTITY} AND l."entityId" = h.id
    ), h."createdAt") DESC, h.id DESC
    LIMIT 30
  `
  return records.flatMap(row => {
    const kind = kinds.find(candidate => subject(candidate) === row.subject)
    if (!kind) return []
    return [{
      id: row.id, kind, createdAt: row.createdAt,
      status: row.handled ? 'HANDLED' as const : 'SUBMITTED' as const,
    }]
  })
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'STUDENT') return json({ error: 'غير مصرح' }, 403)
    const parsed = admissionIdSchema.safeParse(req.nextUrl.searchParams.get('admissionId'))
    if (!parsed.success) return json({ error: 'مرجع التسجيل مطلوب' }, 400)
    const app = await ownAdmission(db, parsed.data, actor.id)
    if (!app) return json({ error: 'التسجيل غير موجود' }, 404)
    const rows = await receipts(db, app.id, actor.id)
    const reviewedIds = rows.filter(row => row.status === 'HANDLED').map(row => row.id)
    const decisions = reviewedIds.length ? await db.auditLog.findMany({
      where: { action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY, entityId: { in: reviewedIds } },
      select: { entityId: true, details: true },
    }) : []
    const byId = new Map(decisions.map(row => [row.entityId, waitingReviewFromAudit(row.details)] as const))
    return json({ requests: rows.map(row => {
      const review = byId.get(row.id)
      return review ? { ...row, review } : row
    }) })
  } catch (error) {
    return fail(error)
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireUser()
    if (actor.role !== 'STUDENT') return json({ error: 'غير مصرح' }, 403)
    const parsed = submission.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return json({ error: 'اختر نوع الطلب وأدخل سببًا لا يتجاوز ١٢٠٠ حرفًا' }, 400)
    const { admissionId, kind, reason, requestKey } = parsed.data
    const ticketId = 'learning-' + createHash('sha256').update(JSON.stringify([actor.id, admissionId, requestKey])).digest('hex')
    return await db.$transaction(async tx => {
      // Serializes double-clicks and legitimate retries. Lock the reservation along
      // with the request scope so launch cannot mutate it during request intake.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${learningWaitingRequestLockKey(admissionId)}))::text`
      const app = await ownAdmission(tx, admissionId, actor.id)
      if (!app) return json({ error: 'التسجيل غير موجود' }, 404)
      const replay = await tx.humanHandoffRequest.findUnique({
        where: { id: ticketId, requesterId: actor.id, source, sourceRef: admissionId },
        select: { id: true, subject: true, message: true, contactMessageId: true, createdAt: true },
      })
      if (replay) {
        if (replay.subject !== subject(kind) || replay.message !== reason) return json({ error: 'مرجع الإرسال مستخدم لطلب مختلف' }, 409)
        const contact = replay.contactMessageId ? await tx.contactMessage.findUnique({
          where: { id: replay.contactMessageId }, select: { handled: true },
        }) : null
        const decision = contact?.handled ? await tx.auditLog.findFirst({
          where: { action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY, entityId: replay.id },
          select: { details: true },
        }) : null
        const review = waitingReviewFromAudit(decision?.details ?? null)
        return json({ request: { id: replay.id, kind, createdAt: replay.createdAt,
          status: contact?.handled ? 'HANDLED' : 'SUBMITTED', ...(review ? { review } : {}) } })
      }
      const reserved = await tx.$queryRaw<{ admissionId: string }[]>`
        SELECT "admissionId" FROM "LearningWaitingRegistration"
        WHERE "admissionId" = ${admissionId} AND "userId" = ${actor.id} AND "programId" = ${app.programId} AND "activatedAt" IS NULL
        FOR UPDATE
      `
      if (!reserved.length || app.status !== 'AWAITING_TUITION') return json({ error: 'التسجيل ليس في قائمة انتظار الدفعة حاليًا' }, 409)

      const prior = await receipts(tx, admissionId, actor.id)
      if (prior.some(row => row.status === 'SUBMITTED')) {
        return json({ error: 'لديك طلب ينتظر معالجة الإدارة لهذا التسجيل' }, 409)
      }

      const label = subject(kind)
      const name = actor.name.slice(0, 120)
      const email = actor.email.slice(0, 160)
      const message = await tx.contactMessage.create({
        data: {
          name, email, subject: label,
          message: `مرجع الالتحاق: ${app.reference}\nالبرنامج: ${app.program}\nطلب للمراجعة فقط، لا يعدّل التسجيل أو الرسوم تلقائيًا.\n\nالسبب:\n${reason}`,
        },
        select: { id: true },
      })
      const request = await tx.humanHandoffRequest.create({
        data: { id: ticketId, requesterId: actor.id, source, sourceRef: admissionId, contactMessageId: message.id, name, email, subject: label, message: reason },
        select: { id: true, createdAt: true },
      })
      await tx.auditLog.create({ data: {
        actorId: actor.id, actorName: name, action: 'LEARNING_WAITING_REQUEST_SUBMITTED',
        entity: 'AdmissionApplication', entityId: admissionId, details: JSON.stringify({ requestId: request.id, contactMessageId: message.id, kind }),
      } })
      return json({ request: { ...request, kind, status: 'SUBMITTED' } }, 201)
    })
  } catch (error) {
    return fail(error)
  }
}
