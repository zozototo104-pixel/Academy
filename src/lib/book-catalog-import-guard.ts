import type { Book, BookKnowledgeItem, Prisma } from '@prisma/client'

export class CatalogBookSourceConflict extends Error {
  constructor() {
    super('لا يمكن تعديل مصدر كتاب مرتبط بالتعليم المرن أو عناصر معرفته عبر استيراد الكتالوج. استخدم تحديث مصدر الكتاب ثم أعد التحليل.')
  }
}

const sourceFields = [
  'programId', 'fileName', 'mimeType', 'size', 'data', 'storageProvider', 'storageKey',
  'fileUrl', 'link', 'textContent', 'linkReadStatus', 'linkReadNote',
] as const
type BookSourceInput = Pick<Book, (typeof sourceFields)[number]>

const knowledgeFields = [
  'programId', 'bookId', 'semester', 'category', 'title', 'summary', 'excerpt', 'keywords', 'importance', 'sourceNote',
] as const
type KnowledgeInput = Pick<BookKnowledgeItem, (typeof knowledgeFields)[number]> & { createdAt?: Date }

export function createCatalogBookGuard(tx: Prisma.TransactionClient, omitted: { text: boolean; legacyData: boolean }) {
  async function lockBook(id: string) {
    // Same Book lock as upload/replace; re-read after acquiring it.
    await tx.$queryRaw`SELECT id FROM "Book" WHERE id = ${id} FOR UPDATE`
    return tx.book.findUnique({
      where: { id },
      select: {
        id: true, programId: true, fileName: true, mimeType: true, size: true, data: true,
        storageProvider: true, storageKey: true, fileUrl: true, link: true, textContent: true,
        linkReadStatus: true, linkReadNote: true, progressiveSourceRevision: true,
        learningMilestones: { where: { status: { in: ['RECEIVED', 'CONFIRMED'] } }, take: 1, select: { id: true } },
      },
    })
  }
  type Locked = Awaited<ReturnType<typeof lockBook>>
  const checked = new Map<string, Locked>()
  async function bookFor(id: string) {
    if (checked.has(id)) return checked.get(id) ?? null
    const book = await lockBook(id)
    checked.set(id, book)
    return book
  }
  const isProtected = (book: Locked) => Boolean(book && (book.progressiveSourceRevision || book.learningMilestones.length))

  return {
    async bookUpdate<T extends BookSourceInput>(id: string, input: T) {
      const prior = await bookFor(id)
      if (!prior) return { exists: false, data: input }
      if (!isProtected(prior)) return { exists: true, data: input }
      const data = { ...input }
      // The ordinary catalogue export omits large fields. Empty stand-ins
      // from that format are not requests to replace current bytes or text.
      if (omitted.text && data.textContent === null) data.textContent = prior.textContent
      if (omitted.legacyData && data.data === null) data.data = prior.data
      if (sourceFields.some(field => prior[field] !== data[field])) throw new CatalogBookSourceConflict()
      return { exists: true, data }
    },

    async preserveExactKnowledge(id: string, input: KnowledgeInput) {
      const before = await tx.bookKnowledgeItem.findUnique({ where: { id }, select: { bookId: true } })
      const ids = [...new Set([before?.bookId, input.bookId].filter((bookId): bookId is string => Boolean(bookId)))].sort()
      let protectedBook = false
      for (const bookId of ids) if (isProtected(await bookFor(bookId))) protectedBook = true
      if (!protectedBook) return false
      await tx.$queryRaw`SELECT id FROM "BookKnowledgeItem" WHERE id = ${id} FOR UPDATE`
      const previous = await tx.bookKnowledgeItem.findUnique({ where: { id } })
      if (!previous || previous.bookId !== before?.bookId ||
        knowledgeFields.some(field => previous[field] !== input[field]) ||
        (input.createdAt && previous.createdAt.getTime() !== input.createdAt.getTime())) {
        throw new CatalogBookSourceConflict()
      }
      // An exact replay must not update the row, retag historical knowledge
      // or recreate it without the source revision used by the reading job.
      return true
    },
  }
}
