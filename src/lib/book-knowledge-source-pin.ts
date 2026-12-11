import type { Prisma } from '@prisma/client'

const sourceFields = {
  id: true,
  programId: true,
  storageProvider: true,
  storageKey: true,
  fileUrl: true,
  fileName: true,
  mimeType: true,
  data: true,
  link: true,
  linkReadStatus: true,
  progressiveSourceRevision: true,
  progressiveSourceKind: true,
  textContent: true,
} as const
type BookSource = Prisma.BookGetPayload<{ select: typeof sourceFields }>
type Transaction = Pick<Prisma.TransactionClient, 'book' | '$queryRaw'>

export class BookKnowledgeSourceChanged extends Error {
  constructor() {
    super('تغيّر مصدر الكتاب أثناء التحليل. أعد التحليل على النسخة الحالية.')
  }
}

// Capture before any provider call. The app's replacement routes take the
// same Book lock, so a derived write holds its source until it commits.
export function pinBookKnowledgeSource(book: BookSource): BookSource {
  const { id, programId, storageProvider, storageKey, fileUrl, fileName, mimeType, data, link,
    linkReadStatus, progressiveSourceRevision, progressiveSourceKind, textContent } = book
  return { id, programId, storageProvider, storageKey, fileUrl, fileName, mimeType, data, link, linkReadStatus,
    progressiveSourceRevision, progressiveSourceKind, textContent }
}
export type BookKnowledgePin = ReturnType<typeof pinBookKnowledgeSource>

export async function assertBookKnowledgeSource(tx: Transaction, pinned: BookKnowledgePin) {
  await tx.$queryRaw`SELECT id FROM "Book" WHERE id = ${pinned.id} FOR UPDATE`
  const now = await tx.book.findUnique({ where: { id: pinned.id }, select: sourceFields })
  if (!now || (Object.keys(sourceFields) as Array<keyof BookSource>).some(key => now[key] !== pinned[key])) {
    throw new BookKnowledgeSourceChanged()
  }
}
