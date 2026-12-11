import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { LEARNING_WAITING_REQUEST_SOURCE, LEARNING_WAITING_REVIEW_ACTION, LEARNING_WAITING_REVIEW_ENTITY,
  learningWaitingRequestLockKey, parseWaitingReview, waitingReviewFromAudit, type WaitingRequestSettlementObservation } from '@/lib/learning-waiting-request-types'
import { adminPaginationMeta, cleanAdminQuery, parseAdminPagination } from '@/lib/admin-query'

// GET /api/admin/contact — رسائل التواصل الواردة
export async function GET(req: NextRequest) {
  try {
    await requireAdmin()
    const sp = req.nextUrl.searchParams
    const { page, pageSize, skip, take } = parseAdminPagination(sp, { pageSize: 25, maxPageSize: 100 })
    const search = cleanAdminQuery(sp.get('search'))
    const status = cleanAdminQuery(sp.get('status'))
    const where: any = {
      ...(status === 'OPEN' ? { handled: false } : status === 'HANDLED' ? { handled: true } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
              { subject: { contains: search, mode: 'insensitive' } },
              { message: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    }

    const [messages, total] = await Promise.all([
      db.contactMessage.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      db.contactMessage.count({ where }),
    ])
    const tickets = messages.length ? await db.humanHandoffRequest.findMany({
      where: { source: LEARNING_WAITING_REQUEST_SOURCE, contactMessageId: { in: messages.map(m => m.id) } },
      select: { id: true, contactMessageId: true, sourceRef: true, requesterId: true },
    }) : []
    const decisions = tickets.length ? await db.auditLog.findMany({
      where: { action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY, entityId: { in: tickets.map(t => t.id) } },
      select: { entityId: true, details: true },
    }) : []
    const reviewed = new Map(decisions.map(d => [d.entityId, waitingReviewFromAudit(d.details)] as const))
    const byMessage = new Map(tickets.map(t => [t.contactMessageId, t.id] as const))
    const handledMessages = new Set(messages.filter(message => message.handled).map(message => message.id))
    const duplicateLinks = new Set<string>()
    const seenLinks = new Set<string>()
    for (const { contactMessageId } of tickets) {
      if (!contactMessageId) continue
      if (seenLinks.has(contactMessageId)) duplicateLinks.add(contactMessageId)
      seenLinks.add(contactMessageId)
    }
    const candidates = tickets.flatMap(ticket => {
      const { id, contactMessageId, requesterId, sourceRef } = ticket
      if (!contactMessageId || !requesterId || !sourceRef || duplicateLinks.has(contactMessageId)
        || !handledMessages.has(contactMessageId) || reviewed.get(id)?.outcome !== 'ACCEPT_FOR_PROCESSING') return []
      // The intake writes this exact audit payload once. Match the original
      // recorded kind, not a subject, message, review reason, or client parameter.
      const intakeDetails = (kind: 'DEFER' | 'TRANSFER' | 'CANCEL') => JSON.stringify({ requestId: id, contactMessageId, kind })
      return [Prisma.sql`(${id}::text, ${requesterId}::text, ${sourceRef}::text,
        ${intakeDetails('DEFER')}::text, ${intakeDetails('TRANSFER')}::text, ${intakeDetails('CANCEL')}::text)`]
    })
    // Only a read-only observation of current records. A PAID receipt does
    // not establish a refundable balance (partial reversals and allocations
    // are not reconciled here). Do not select amounts or provider identifiers.
    const evidence = candidates.length ? await db.$queryRaw<{ requestId: string; hasPaidReceipt: boolean }[]>`
      SELECT t.request_id AS "requestId", EXISTS (
        SELECT 1 FROM "Payment" p
        WHERE p."admissionId" = a.id AND p."userId" = a."userId" AND p."enrollmentId" IS NULL
          AND p.purpose IN ('TUITION', 'TUITION_INSTALLMENT') AND p.status = 'PAID'
          AND COALESCE(BTRIM(p."receiptNo"), '') <> '' AND p."paidAt" IS NOT NULL
          AND COALESCE(UPPER(BTRIM(p.provider)), '') <> 'SANDBOX'
          AND COALESCE(UPPER(BTRIM(p.method)), '') NOT IN ('', 'SANDBOX', 'WAIVER')
          AND (p."amountCents" > 0 OR (p."amountCents" IS NULL AND p.amount > 0 AND p.amount < 'Infinity'::double precision))
      ) AS "hasPaidReceipt"
      FROM (VALUES ${Prisma.join(candidates)}) AS t(request_id, requester_id, admission_id, defer_details, transfer_details, cancel_details)
      JOIN "AdmissionApplication" a ON a.id = t.admission_id AND a."userId" = t.requester_id AND a.status = 'AWAITING_TUITION'
      JOIN "LearningWaitingRegistration" w ON w."admissionId" = a.id AND w."userId" = a."userId"
        AND w."programId" = a."programId" AND w."activatedAt" IS NULL AND w."releasedAt" IS NULL
      WHERE NOT EXISTS (
        SELECT 1 FROM "Enrollment" e WHERE e."userId" = a."userId" AND e."programId" = a."programId"
      ) AND (
        SELECT COUNT(DISTINCT l.details) = 1 AND COALESCE(BOOL_OR(l.details IN (t.transfer_details, t.cancel_details)), FALSE)
        FROM "AuditLog" l
        WHERE l.action = 'LEARNING_WAITING_REQUEST_SUBMITTED' AND l.entity = 'AdmissionApplication'
          AND l."entityId" = a.id AND l."actorId" = a."userId"
          AND l.details IN (t.defer_details, t.transfer_details, t.cancel_details)
      )
    ` : []
    const settlement = new Map<string, WaitingRequestSettlementObservation>(evidence.map(row => [
      row.requestId, row.hasPaidReceipt ? 'PAID_RECORD_PRESENT' : 'NO_PAID_RECORD_OBSERVED',
    ]))
    return NextResponse.json({ messages: messages.map(message => {
      const requestId = byMessage.get(message.id)
      if (!requestId) return message
      const observation = settlement.get(requestId)
      return { ...message, waitingRequest: { review: reviewed.get(requestId) ?? null, ...(observation && { settlement: observation }) } }
    }), total, pagination: adminPaginationMeta(page, pageSize, total) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin contact GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل الرسائل' }, { status: 500 })
  }
}

// PATCH /api/admin/contact — تعليم رسالة كمعالجة
export async function PATCH(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const payload = await req.json().catch(() => null)
    const id = payload?.id
    const hasReview = !!payload && Object.hasOwn(payload, 'review')
    const review = parseWaitingReview(payload?.review)
    const handled = hasReview ? true : payload?.handled
    if (typeof id !== 'string' || !id || typeof handled !== 'boolean' || (hasReview && (!review || Object.hasOwn(payload, 'handled')))) {
      return NextResponse.json({ error: 'بيانات حالة الرسالة غير صالحة' }, { status: 400 })
    }
    const waiting = await db.humanHandoffRequest.findFirst({
      where: { contactMessageId: id, source: LEARNING_WAITING_REQUEST_SOURCE },
      select: { id: true, sourceRef: true, requesterId: true },
    })
    if (waiting) {
      if (!waiting.sourceRef || !waiting.requesterId) return NextResponse.json({ error: 'مرجع طلب الانتظار غير مكتمل' }, { status: 409 })
      const admissionId = waiting.sourceRef
      return await db.$transaction(async tx => {
        // Use the same lock as student intake so two tickets cannot become open at once.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${learningWaitingRequestLockKey(admissionId)}))::text`
        const contact = await tx.contactMessage.findUnique({ where: { id }, select: { handled: true } })
        if (!contact) return NextResponse.json({ error: 'الرسالة غير موجودة' }, { status: 404 })
        const prior = await tx.auditLog.findFirst({
          where: { action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY, entityId: waiting.id },
          select: { details: true },
        })
        if (prior) {
          const saved = waitingReviewFromAudit(prior.details)
          if (review && saved?.outcome === review.outcome && saved.reason === review.reason) return NextResponse.json({ ok: true, review: saved })
          if (!review && handled) return NextResponse.json({ ok: true })
          return NextResponse.json({ error: 'لهذا الطلب قرار موثّق لا يُعدّل من صندوق الرسائل' }, { status: 409 })
        }
        if (review && contact.handled) return NextResponse.json({ error: 'أعد فتح الطلب قبل تسجيل قرار المراجعة' }, { status: 409 })
        if (contact.handled === handled) return NextResponse.json({ ok: true })
        if (!handled) {
          const open = await tx.$queryRaw<{ id: string }[]>`
            SELECT h.id
            FROM "HumanHandoffRequest" h
            LEFT JOIN "ContactMessage" c ON c.id = h."contactMessageId"
            WHERE h.source = ${LEARNING_WAITING_REQUEST_SOURCE} AND h."sourceRef" = ${admissionId}
              AND h."requesterId" = ${waiting.requesterId} AND h.id <> ${waiting.id}
              AND COALESCE(c.handled, FALSE) = FALSE
            LIMIT 1
          `
          if (open.length) return NextResponse.json({ error: 'لهذا التسجيل طلب آخر قيد المعالجة' }, { status: 409 })
        }
        const now = new Date()
        await tx.contactMessage.update({ where: { id }, data: { handled } })
        await tx.humanHandoffRequest.update({
          where: { id: waiting.id },
          // Inbox triage never proves that the student was contacted or that the request was approved.
          data: { status: handled ? 'CLOSED' : 'NEW', assignedToId: handled ? admin.id : null,
            assignedAt: handled ? now : null, contactedAt: null, closedAt: handled ? now : null },
        })
        if (review) {
          // This records the decision on the request, not a transfer, refund, or admission mutation.
          await tx.auditLog.create({ data: { actorId: admin.id, actorName: admin.name,
            action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY,
            entityId: waiting.id, details: JSON.stringify(review),
          } })
          return NextResponse.json({ ok: true, review })
        }
        await tx.auditLog.create({ data: {
          actorId: admin.id, actorName: admin.name, action: 'LEARNING_WAITING_REQUEST_TRIAGED',
          entity: 'AdmissionApplication', entityId: admissionId,
          details: JSON.stringify({ requestId: waiting.id, from: contact.handled ? 'HANDLED' : 'SUBMITTED', to: handled ? 'HANDLED' : 'SUBMITTED' }),
        } })
        return NextResponse.json({ ok: true })
      })
    }
    if (review) return NextResponse.json({ error: 'الرسالة ليست طلب انتظار دفعة' }, { status: 404 })
    const message = await db.contactMessage.update({ where: { id }, data: { handled: !!handled } })
    await db.humanHandoffRequest.updateMany({
      where: { contactMessageId: id },
      data: handled
        ? { status: 'CONTACTED', assignedToId: admin.id, assignedAt: new Date(), contactedAt: new Date() }
        : { status: 'NEW', assignedToId: null, assignedAt: null, contactedAt: null, closedAt: null },
    }).catch(() => {})
    if (!handled && message.subject === 'طلب تواصل بشري من الوكيل الذكي') {
      await db.humanHandoffRequest.updateMany({
        where: { contactMessageId: null, subject: message.subject, message: { contains: message.message.slice(-200) } },
        data: { status: 'NEW', assignedToId: null, assignedAt: null, contactedAt: null, closedAt: null },
      }).catch(() => {})
    }
    await audit(admin, 'RESOLVE_MESSAGE', 'ContactMessage', id, handled ? 'معالجة' : 'إعادة فتح')
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') {
      return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    }
    console.error('admin contact PATCH error:', e)
    return NextResponse.json({ error: 'تعذر التحديث' }, { status: 500 })
  }
}
