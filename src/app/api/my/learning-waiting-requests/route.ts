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
// An unverified program name for the inbox, not a selectable program or a transfer instruction.
const destinationSchema = z.string().trim().min(1).max(160).regex(/^[^\r\n\u2028\u2029]+$/u).refine(name => !name.includes('\0'))
const requestFields = {
  admissionId: admissionIdSchema,
  requestKey: z.string().uuid(),
  reason: z.string().trim().min(1).max(1200),
}
const submission = z.discriminatedUnion('kind', [
  z.object({ ...requestFields, kind: z.enum(['DEFER', 'TRANSFER', 'CANCEL']) }).strict(),
  z.object({ ...requestFields, kind: z.literal('TRANSFER_PROGRAM'), destinationProgramName: destinationSchema }).strict(),
])
const intakeAction = 'LEARNING_WAITING_REQUEST_SUBMITTED'
const intakeAuditPrefix = 'waiting-intake:'
const intakeAuditId = (requestId: string) => intakeAuditPrefix + requestId
function recordedDestination(details: string | null, requestId: string, contactMessageId: string | null) {
  if (!details || !contactMessageId) return undefined
  try {
    const data: unknown = JSON.parse(details)
    if (!data || typeof data !== 'object' || !('kind' in data) || data.kind !== 'TRANSFER_PROGRAM'
      || !('requestId' in data) || data.requestId !== requestId || !('contactMessageId' in data)
      || data.contactMessageId !== contactMessageId || !('destinationProgramName' in data)) return undefined
    const parsed = destinationSchema.safeParse(data.destinationProgramName)
    return parsed.success ? parsed.data : undefined
  } catch { return undefined }
}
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
  const records = await tx.$queryRaw<Array<{ id: string; subject: string; createdAt: Date; handled: boolean;
    contactMessageId: string | null; intakeDetails: string | null }>>`
    SELECT h.id, h.subject, h."createdAt", COALESCE(c.handled, FALSE) AS handled, c.id AS "contactMessageId",
      i.details AS "intakeDetails"
    FROM "HumanHandoffRequest" h
    LEFT JOIN "ContactMessage" c ON c.id = h."contactMessageId"
    LEFT JOIN "AuditLog" i ON h.subject = ${subject('TRANSFER_PROGRAM')} AND i.id = ${intakeAuditPrefix} || h.id
      AND i.action = ${intakeAction} AND i.entity = 'AdmissionApplication'
      AND i."actorId" = h."requesterId" AND i."entityId" = h."sourceRef"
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
    const destinationProgramName = kind === 'TRANSFER_PROGRAM'
      ? recordedDestination(row.intakeDetails, row.id, row.contactMessageId) : undefined
    return [{
      id: row.id, kind, createdAt: row.createdAt, ...(destinationProgramName ? { destinationProgramName } : {}),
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
    if (!parsed.success) return json({ error: 'أدخل نوع الطلب وسببه (حتى ١٢٠٠ حرف)، واسم البرنامج المطلوب عند الانتقال إلى برنامج آخر (حتى ١٦٠ حرفًا)' }, 400)
    const { admissionId, kind, reason, requestKey } = parsed.data
    const destination = parsed.data.kind === 'TRANSFER_PROGRAM' ? { destinationProgramName: parsed.data.destinationProgramName } : {}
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
        if (destination.destinationProgramName) {
          const intake = await tx.auditLog.findUnique({
            where: { id: intakeAuditId(replay.id), action: intakeAction, entity: 'AdmissionApplication', actorId: actor.id, entityId: admissionId },
            select: { details: true },
          })
          if (recordedDestination(intake?.details ?? null, replay.id, replay.contactMessageId) !== destination.destinationProgramName) {
            return json({ error: 'مرجع الإرسال مستخدم لطلب مختلف' }, 409)
          }
        }
        const contact = replay.contactMessageId ? await tx.contactMessage.findUnique({
          where: { id: replay.contactMessageId }, select: { handled: true },
        }) : null
        const decision = contact?.handled ? await tx.auditLog.findFirst({
          where: { action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY, entityId: replay.id },
          select: { details: true },
        }) : null
        const review = waitingReviewFromAudit(decision?.details ?? null)
        return json({ request: { id: replay.id, kind, createdAt: replay.createdAt, ...destination,
          status: contact?.handled ? 'HANDLED' : 'SUBMITTED', ...(review ? { review } : {}) } })
      }
      const reserved = await tx.$queryRaw<{ admissionId: string }[]>`
        SELECT "admissionId" FROM "LearningWaitingRegistration"
        WHERE "admissionId" = ${admissionId} AND "userId" = ${actor.id} AND "programId" = ${app.programId} AND "activatedAt" IS NULL AND "releasedAt" IS NULL
        FOR UPDATE
      `
      if (!reserved.length || app.status !== 'AWAITING_TUITION') return json({ error: 'التسجيل ليس في قائمة انتظار الدفعة حاليًا' }, 409)

      const prior = await receipts(tx, admissionId, actor.id)
      if (prior.some(row => row.status === 'SUBMITTED')) {
        return json({ error: 'لديك طلب ينتظر معالجة الإدارة لهذا التسجيل' }, 409)
      }

      const label = subject(kind)
      const destinationLine = destination.destinationProgramName ? `البرنامج المطلوب (كما كتبه الطالب): ${destination.destinationProgramName}\n` : ''
      const name = actor.name.slice(0, 120)
      const email = actor.email.slice(0, 160)
      const message = await tx.contactMessage.create({
        data: {
          name, email, subject: label,
          message: `مرجع الالتحاق: ${app.reference}\nالبرنامج: ${app.program}\n${destinationLine}طلب للمراجعة فقط، لا يعدّل التسجيل أو الرسوم تلقائيًا.\n\nالسبب:\n${reason}`,
        },
        select: { id: true },
      })
      const request = await tx.humanHandoffRequest.create({
        data: { id: ticketId, requesterId: actor.id, source, sourceRef: admissionId, contactMessageId: message.id, name, email, subject: label, message: reason },
        select: { id: true, createdAt: true },
      })
      await tx.auditLog.create({ data: {
        ...(destination.destinationProgramName ? { id: intakeAuditId(request.id) } : {}),
        actorId: actor.id, actorName: name, action: intakeAction,
        entity: 'AdmissionApplication', entityId: admissionId, details: JSON.stringify({ requestId: request.id, contactMessageId: message.id, kind, ...destination }),
      } })
      return json({ request: { ...request, kind, ...destination, status: 'SUBMITTED' } }, 201)
    })
  } catch (error) {
    return fail(error)
  }
}
