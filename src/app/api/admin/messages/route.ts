import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { db } from '@/lib/db'
import { requireAdmin } from '@/lib/auth'
import { adminPaginationMeta, cleanAdminQuery, parseAdminPagination } from '@/lib/admin-query'

// GET /api/admin/messages — قائمة محادثات رسائل الإدارة (مراسلة الادارة).
// Audience: admissions only (any status), excluding legacy userId-null rows, which
// have no account to message in-platform. Threads are admin scope only.
export async function GET(req: NextRequest) {
  try {
    const admin = await requireAdmin()
    const sp = req.nextUrl.searchParams
    const { page, pageSize, skip, take } = parseAdminPagination(sp, { pageSize: 25, maxPageSize: 100 })
    const search = cleanAdminQuery(sp.get('search'))
    // Rank the whole matching set before OFFSET/LIMIT, not just the admissions
    // on the current page. Keep applicants without a message available below it.
    const pattern = `%${search}%`
    const searchFilter = search ? Prisma.sql`AND (
      a."fullName" ILIKE ${pattern} OR a."email" ILIKE ${pattern}
      OR a."reference" ILIKE ${pattern} OR a."program" ILIKE ${pattern}
    )` : Prisma.empty
    const where = Prisma.sql`WHERE a."userId" IS NOT NULL ${searchFilter}`
    type Row = {
      id: string; reference: string; fullName: string; email: string
      program: string; status: string; createdAt: Date
      lastId: string | null; lastSenderRole: string | null; lastContent: string | null; lastCreatedAt: Date | null
    }
    const [rows, [count]] = await Promise.all([
      db.$queryRaw<Row[]>`
        SELECT a.id, a.reference, a."fullName", a.email, a.program, a.status, a."createdAt",
          m.id AS "lastId", m."senderRole" AS "lastSenderRole", m.content AS "lastContent", m."createdAt" AS "lastCreatedAt"
        FROM "AdmissionApplication" a
        LEFT JOIN LATERAL (
          SELECT msg.id, msg."senderRole", msg.content, msg."createdAt"
          FROM "SupervisorChannelMessage" msg
          WHERE msg."admissionId" = a.id AND msg.scope = 'ADMIN'
          ORDER BY msg."createdAt" DESC, msg.id DESC
          LIMIT 1
        ) m ON true
        ${where}
        ORDER BY m."createdAt" DESC NULLS LAST, a."createdAt" DESC, a.id DESC
        LIMIT ${take} OFFSET ${skip}
      `,
      db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM "AdmissionApplication" a ${where}`,
    ])
    const total = count?.total ?? 0
    const ids = rows.map(a => a.id)
    const unreadNotes = ids.length ? await db.notification.findMany({
      where: { userId: admin.id, type: 'ADMIN_MESSAGE', read: false, link: { in: ids.map(id => `admin-messages:${id}`) } },
      select: { link: true },
    }) : []
    const unreadByAdmission = new Map<string, number>()
    for (const n of unreadNotes as any[]) {
      const admissionId = String(n.link || '').replace('admin-messages:', '')
      if (admissionId) unreadByAdmission.set(admissionId, (unreadByAdmission.get(admissionId) || 0) + 1)
    }
    const conversations = rows.map(({ lastId, lastSenderRole, lastContent, lastCreatedAt, ...admission }) => ({
      admission,
      lastMessage: lastId ? { id: lastId, senderRole: lastSenderRole, content: lastContent, createdAt: lastCreatedAt } : null,
      unread: unreadByAdmission.get(admission.id) || 0,
    }))
    return NextResponse.json({ conversations, total, pagination: adminPaginationMeta(page, pageSize, total) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (e: any) {
    if (e?.message === 'UNAUTHORIZED') return NextResponse.json({ error: 'صلاحيات الإدارة مطلوبة' }, { status: 403 })
    console.error('admin messages GET error:', e)
    return NextResponse.json({ error: 'تعذر تحميل محادثات الإدارة' }, { status: 500 })
  }
}
