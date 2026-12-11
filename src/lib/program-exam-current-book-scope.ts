import { Prisma } from '@prisma/client'
import { currentBookKnowledgeForStudy } from '@/lib/book-knowledge-source-scope'

export async function lockProgramExamAssembly(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, examId: string) {
  await tx.$queryRaw`SELECT 1 AS acquired FROM pg_advisory_xact_lock(472918, hashtext(${examId}))`
}

export function programExamBankId(value: string | null | undefined) {
  try {
    const flags: unknown = JSON.parse(value || '[]')
    if (Array.isArray(flags)) {
      return flags.map(String).find(flag => flag.startsWith('QUESTION_BANK_ITEM_ID:'))
        ?.slice('QUESTION_BANK_ITEM_ID:'.length) || null
    }
  } catch { /* Older data can have absent or invalid flag JSON. */ }
  return null
}

type DraftSourceQuestion = { qualityFlags: string | null; knowledgeItemId: string | null }

export async function staleDraftQuestionSourceCount(
  tx: Prisma.TransactionClient, programId: string, semester: number, active: DraftSourceQuestion[],
  newBookIds: string[] = [], eligibleSourceIds?: ReadonlySet<string>,
) {
  const marked = active.flatMap(question => {
    const bankId = programExamBankId(question.qualityFlags)
    return bankId ? [{ ...question, bankId }] : []
  })
  if (!marked.length) return 0
  const bank = await tx.questionBankItem.findMany({
    where: { programId, id: { in: [...new Set(marked.map(question => question.bankId))] } },
    select: { id: true, knowledgeItemId: true, bookId: true },
  })
  const bankById = new Map(bank.map(item => [item.id, item]))
  const knowledgeIds = [...new Set([...marked, ...bank].flatMap(row => row.knowledgeItemId ? [row.knowledgeItemId] : []))]
  const knowledge = await tx.bookKnowledgeItem.findMany({
    where: { programId, id: { in: knowledgeIds } }, select: { id: true, bookId: true },
  })
  const knowledgeById = new Map(knowledge.map(row => [row.id, row.bookId]))
  const previousBookIds = [...new Set([...knowledge, ...bank].flatMap(row => row.bookId ? [row.bookId] : []))]
  if (!previousBookIds.length) return 0
  const bookIds = [...new Set([...previousBookIds, ...newBookIds])].sort()
  // Match replacement's row locks and acquire all sources in one order
  // before testing either the kept questions or the new insertions.
  await tx.$queryRaw`SELECT id FROM "Book" WHERE id IN (${Prisma.join(bookIds)}) ORDER BY id FOR SHARE`
  const tracked = await tx.book.findMany({
    where: { programId, id: { in: previousBookIds }, progressiveSourceRevision: { not: null } }, select: { id: true },
  })
  if (!tracked.length) return 0
  const trackedIds = new Set(tracked.map(book => book.id))
  const current = await tx.bookKnowledgeItem.findMany({
    where: { programId, bookId: { in: [...trackedIds] }, kbVersion: 2, id: { in: knowledgeIds },
      AND: [currentBookKnowledgeForStudy], category: { notIn: ['QUESTION_SEED', 'LEGACY'] } },
    select: { id: true, bookId: true, chunkId: true },
  })
  let allowed = eligibleSourceIds
  if (!allowed) {
    const ids = [...new Set(current.flatMap(row => row.chunkId ? [row.chunkId] : []))]
    const [chunks, units] = await Promise.all([
      tx.bookChunk.findMany({ where: { id: { in: ids }, programId, status: { not: 'FAILED' } },
        select: { id: true, bookId: true, index: true } }),
      tx.unit.findMany({ where: { programId, ...(semester === 3 ? {} : { semester }), sourceBookId: { in: [...trackedIds] } },
        select: { sourceBookId: true, chunkStartIndex: true, chunkEndIndex: true } }),
    ])
    const byChunkId = new Map(chunks.map(chunk => [chunk.id, chunk]))
    allowed = new Set(current.filter(row => {
      const chunk = row.chunkId ? byChunkId.get(row.chunkId) : null
      return chunk && row.bookId === chunk.bookId && units.some(unit => unit.sourceBookId === chunk.bookId &&
        unit.chunkStartIndex !== null && unit.chunkEndIndex !== null &&
        unit.chunkStartIndex <= chunk.index && chunk.index <= unit.chunkEndIndex)
    }).map(row => row.id))
  }
  const currentById = new Map(current.map(row => [row.id, row.bookId]))
  return marked.filter(question => {
    const bankItem = bankById.get(question.bankId)
    const sourceId = question.knowledgeItemId
    const sourceBookId = sourceId ? knowledgeById.get(sourceId) : null
    const bankBookId = bankItem?.bookId
    // Do not re-evaluate traditional books or historical unscoped reference
    // markers under the new policy. A scoped question needs positive proof.
    if (!((sourceBookId && trackedIds.has(sourceBookId)) || (bankBookId && trackedIds.has(bankBookId)))) return false
    return !sourceId || !bankBookId || bankItem?.knowledgeItemId !== sourceId ||
      !allowed.has(sourceId) || currentById.get(sourceId) !== bankBookId
  }).length
}

