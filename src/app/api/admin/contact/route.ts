import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { audit } from '@/lib/notify'
import { LEARNING_WAITING_REQUEST_SOURCE, LEARNING_WAITING_REVIEW_ACTION, LEARNING_WAITING_REVIEW_ENTITY,
  learningWaitingRequestLockKey, parseWaitingReview, waitingReviewFromAudit } from '@/lib/learning-waiting-request-types'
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
      select: { id: true, contactMessageId: true },
    }) : []
    const decisions = tickets.length ? await db.auditLog.findMany({
      where: { action: LEARNING_WAITING_REVIEW_ACTION, entity: LEARNING_WAITING_REVIEW_ENTITY, entityId: { in: tickets.map(t => t.id) } },
      select: { entityId: true, details: true },
    }) : []
    const reviewed = new Map(decisions.map(d => [d.entityId, waitingReviewFromAudit(d.details)] as const))
    const byMessage = new Map(tickets.map(t => [t.contactMessageId, t.id] as const))
    return NextResponse.json({ messages: messages.map(message => {
      const requestId = byMessage.get(message.id)
      return requestId ? { ...message, waitingRequest: { review: reviewed.get(requestId) ?? null } } : message
    }), total, pagination: adminPaginationMeta(page, pageSize, total) })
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
