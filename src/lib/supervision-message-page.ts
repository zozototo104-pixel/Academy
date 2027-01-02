import { db } from '@/lib/db'
import type { Prisma } from '@prisma/client'

const PAGE_SIZE = 100

/** Call only after authorizing the admission; never use a cursor from another thread. */
export async function supervisionMessagePage(admissionId: string, before?: string) {
  const thread = { admissionId, scope: 'SUPERVISION' }
  let where: Prisma.SupervisorChannelMessageWhereInput = thread
  if (before !== undefined) {
    if (!before || before.length > 128) return null
    const anchor = await db.supervisorChannelMessage.findFirst({
      where: { ...thread, id: before },
      select: { id: true, createdAt: true },
    })
    if (!anchor) return null
    where = { ...thread, OR: [
      { createdAt: { lt: anchor.createdAt } },
      { createdAt: anchor.createdAt, id: { lt: anchor.id } },
    ] }
  }
  const rows = await db.supervisorChannelMessage.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
  })
  return {
    olderMessagesBefore: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1].id : null,
    messages: rows.slice(0, PAGE_SIZE).reverse(),
  }
}
