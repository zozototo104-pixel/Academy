import { Prisma } from '@prisma/client'
import { BookKnowledgeSourceChanged } from '@/lib/book-knowledge-source-pin'

// File replacement deletes the previous v2 job and its active file-derived
// rows atomically; switching only the reading link preserves those rows but
// they are no longer a source for the new link.
export const currentBookChunkSource = {
  OR: [{ progressiveSourceRevision: null }, { progressiveSourceKind: 'FILE' }],
} satisfies Prisma.BookWhereInput

// For a tracked book, v1 knowledge must come from a pinned, non-retired
// rebuild. The old rows remain for history; do not reinterpret old approved
// work or program-level material when no replacement has been tracked.
export const currentBookKnowledgeForStudy = {
  OR: [
    { bookId: null },
    { book: { progressiveSourceRevision: null } },
    { kbVersion: 1, progressiveSourceRevision: { not: null }, progressiveArchivedByRevision: null },
    { kbVersion: 2, book: currentBookChunkSource },
  ],
} satisfies Prisma.BookKnowledgeItemWhereInput


type SourceRef = { knowledgeItemId: string; bookId: string | null }
export async function assertCurrentBookKnowledgeSources(
  tx: Pick<Prisma.TransactionClient, '$queryRaw' | 'bookKnowledgeItem'>,
  programId: string,
  sources: readonly SourceRef[],
) {
  const expected = new Map<string, string | null>()
  for (const ref of sources) {
    if (expected.has(ref.knowledgeItemId) && expected.get(ref.knowledgeItemId) !== ref.bookId) throw new BookKnowledgeSourceChanged()
    expected.set(ref.knowledgeItemId, ref.bookId)
  }
  if (!expected.size) return
  const bookIds = [...new Set(sources.map(source => source.bookId).filter((id): id is string => Boolean(id)))].sort()
  // Same row lock protocol as replacement. Keep the source stationary until
  // the caller commits; this must be invoked inside its publication transaction.
  if (bookIds.length) await tx.$queryRaw`SELECT id FROM "Book" WHERE id IN (${Prisma.join(bookIds)}) ORDER BY id FOR SHARE`
  const current = await tx.bookKnowledgeItem.findMany({
    where: { programId, id: { in: [...expected.keys()] }, AND: [currentBookKnowledgeForStudy] },
    select: { id: true, bookId: true },
  })
  if (current.length !== expected.size || current.some(row => expected.get(row.id) !== row.bookId)) throw new BookKnowledgeSourceChanged()
}

type UnitBankScopeReader = Pick<Prisma.TransactionClient, '$queryRaw' | 'unit' | 'book' | 'bookChunk' | 'bookKnowledgeItem'>

// Only the active generation queue/form uses this projection. Previously
// approved questions and exam attempts are not rewritten or re-evaluated.
export async function currentScopedUnitKnowledgeIds(
  client: UnitBankScopeReader, programId: string, unitId: string, lock = false,
): Promise<string[] | null> {
  if (lock) await client.$queryRaw`SELECT id FROM "Unit" WHERE id = ${unitId} AND "programId" = ${programId} FOR SHARE`
  const unit = await client.unit.findFirst({
    where: { id: unitId, programId },
    select: { sourceBookId: true, chunkStartIndex: true, chunkEndIndex: true },
  })
  if (!unit?.sourceBookId) return null
  const bookId = unit.sourceBookId
  if (lock) await client.$queryRaw`SELECT id FROM "Book" WHERE id = ${bookId} AND "programId" = ${programId} FOR SHARE`
  const book = await client.book.findFirst({
    where: { id: bookId, programId },
    select: { progressiveSourceRevision: true },
  })
  if (!book?.progressiveSourceRevision) return null
  if (unit.chunkStartIndex === null || unit.chunkEndIndex === null) return []

  const chunks = await client.bookChunk.findMany({
    where: { bookId, programId, book: currentBookChunkSource, status: { not: 'FAILED' },
      index: { gte: unit.chunkStartIndex, lte: unit.chunkEndIndex } },
    select: { id: true },
  })
  if (!chunks.length) return []
  const knowledge = await client.bookKnowledgeItem.findMany({
    where: { bookId, programId, kbVersion: 2, AND: [currentBookKnowledgeForStudy],
      chunkId: { in: chunks.map(chunk => chunk.id) }, category: { notIn: ['QUESTION_SEED', 'LEGACY'] } },
    select: { id: true },
  })
  return knowledge.map(row => row.id)
}
