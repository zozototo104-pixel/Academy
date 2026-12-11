import type { Book, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { deleteStoredFile } from '@/lib/storage'

type Source = Pick<Book, 'id' | 'storageKey' | 'fileUrl' | 'link' | 'textContent' | 'progressiveSourceRevision' | 'progressiveSourceKind'>
type Actor = { id: string; name: string }

export class BookSourceConflict extends Error {}
export function bookSourceConflictMessage(e: unknown): string | null {
  if (e instanceof BookSourceConflict) return e.message
  if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'P2034')
    return 'تغير مصدر الكتاب أو حالة المادة أثناء الحفظ. حدّث الصفحة وأعد المحاولة.'
  return null
}

// storeFileBuffer creates a fresh UUID-based key. Never delete a previous key
// or a key whose transaction may have committed but lost its acknowledgement.
export class StagedBookSource {
  private key: string | null = null
  private phase: 'unpublished' | 'awaitingCommit' | 'committed' = 'unpublished'

  track(key: string, previousKey: string | null) {
    this.key = key && key !== previousKey ? key : null
  }

  // Last statement in the transaction callback: from here Prisma may COMMIT.
  async readyToCommit<T>(update: PromiseLike<T>): Promise<T> {
    const result = await update
    this.phase = 'awaitingCommit'
    return result
  }

  didCommit() { this.phase = 'committed' }

  async discardIfRolledBack(error: unknown) {
    if (!this.key || this.phase === 'committed') return
    const knownAbort = typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034'
    if (this.phase === 'awaitingCommit' && !knownAbort) return
    await deleteStoredFile(this.key).catch(() => false)
  }
}

// Call inside the SAME transaction that updates the book. A request can spend a
// long time staging an upload; do not let it overwrite a source replaced meanwhile.
export async function prepareBookSourceUpdate(
  tx: Prisma.TransactionClient, previous: Source, actor: Actor,
  options: { changed: boolean; replacingFile: boolean; kind: 'FILE' | 'LINK'; extractedText: string | null },
) {
  await tx.$queryRaw`SELECT id FROM "Book" WHERE id = ${previous.id} FOR UPDATE`
  const current = await tx.book.findUnique({
    where: { id: previous.id }, select: { storageKey: true, fileUrl: true, link: true, textContent: true, progressiveSourceRevision: true, progressiveSourceKind: true },
  })
  if (!current || current.storageKey !== previous.storageKey || current.fileUrl !== previous.fileUrl ||
      current.link !== previous.link || current.textContent !== previous.textContent ||
      current.progressiveSourceRevision !== previous.progressiveSourceRevision || current.progressiveSourceKind !== previous.progressiveSourceKind)
    throw new BookSourceConflict('تغير مصدر الكتاب أثناء الحفظ. حدّث الصفحة وأعد المحاولة.')
  if (!options.changed) return {}
  if (options.replacingFile && await tx.unit.count({ where: { sourceBookId: previous.id } }) > 0)
    throw new BookSourceConflict('الكتاب مربوط بوحدات')

  const rows = await tx.learningMaterialMilestone.findMany({
    where: { bookId: previous.id, status: { in: ['RECEIVED', 'CONFIRMED'] } },
    select: { id: true, status: true, revision: true, releaseCohortId: true, releasedAt: true },
    orderBy: { id: 'asc' },
  })
  // Keep ordinary books unchanged; once tracked, an unlinked book still
  // must not revive a prior source on its next edit.
  if (!rows.length && !previous.progressiveSourceRevision) return {}
  if (rows.length) {
    const result = await tx.learningMaterialMilestone.updateMany({
      where: { bookId: previous.id, OR: rows.map(({ id, revision, status }) => ({ id, revision, status })) },
      data: { status: 'RECEIVED', releasedAt: null, releaseCohortId: null, revision: { increment: 1 } },
    })
    if (result.count !== rows.length)
      throw new BookSourceConflict('تغيرت حالة المادة أثناء الحفظ. حدّث الصفحة وأعد المحاولة.')
    await tx.auditLog.createMany({ data: rows.map(({ id, ...before }) => ({
      actorId: actor.id, actorName: actor.name, action: 'LEARNING_MATERIAL_UPDATED',
      entity: 'LearningMaterialMilestone', entityId: id,
      details: JSON.stringify({ action: 'bookSourceReplaced', bookId: previous.id, before,
        after: { status: 'RECEIVED', revision: before.revision + 1, releasedAt: null, releaseCohortId: null } }),
    })) })
  }
  const progressiveSourceRevision = randomUUID()
  // Older manually derived knowledge remains available as historical data,
  // but may not be treated as current ingest after this revision.
  await tx.bookKnowledgeItem.updateMany({
    where: { bookId: previous.id, kbVersion: 1, progressiveArchivedByRevision: null },
    data: { progressiveArchivedByRevision: progressiveSourceRevision },
  })

  if (previous.textContent) {
    await tx.bookSourceTextArchive.create({ data: {
      bookId: previous.id, previousRevision: previous.progressiveSourceRevision, previousSourceKind: previous.progressiveSourceKind,
      replacedByRevision: progressiveSourceRevision, textContent: previous.textContent,
    } })
  }
  // Consumers use the active cache as before; archive bytes are never used
  // for an active study request, even if the same material is released again.
  return { progressiveSourceRevision, progressiveSourceKind: options.kind, textContent: options.extractedText }
}
