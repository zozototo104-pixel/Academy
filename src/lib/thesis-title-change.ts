import { Prisma, type ThesisSubmission } from '@prisma/client'
import { matchesUploadedTitleChange } from '@/lib/thesis-title-change-policy'

type Change = { id: string; proposedTitle: string; changeFromThesisId: string | null; changeFromFileVersion: number | null; changeFromTitle: string | null }

// The caller holds both admission and research row locks. Preserve the
// original binary by its existing protected storage key; invalidate the
// worker lease and upload generation in the same transaction.
export async function archiveUploadedThesisForTitleChange(tx: Prisma.TransactionClient, thesis: ThesisSubmission, change: Change, note: string, now: Date) {
  if (!matchesUploadedTitleChange(thesis, change) || thesis.title === change.proposedTitle || !thesis.fileStorageKey ||
      await tx.defenseSession.findFirst({ where: { thesisId: thesis.id }, select: { id: true } })) throw new Error('THESIS_TITLE_SCOPE_CONFLICT')
  const summaries = await tx.thesisChunk.findMany({
    where: { thesisId: thesis.id }, orderBy: { index: 'asc' },
    select: { index: true, pageStart: true, pageEnd: true, status: true, summary: true, attempts: true },
  })
  await tx.thesisFileVersion.create({ data: {
    thesisId: thesis.id, storageKey: thesis.fileStorageKey, version: thesis.fileVersion,
    fileName: thesis.fileName, uploadedAt: thesis.fileUploadedAt, extractionStatus: thesis.extractionStatus,
    extractionError: thesis.extractionError, digest: thesis.digest ?? Prisma.DbNull,
    archivedTitle: thesis.title, archivedAbstract: thesis.abstract, titleChangeRequestId: change.id,
    researchSnapshot: {
      status: thesis.status, fileNote: thesis.fileNote, reviewNote: thesis.reviewNote, reviewedAt: thesis.reviewedAt?.toISOString() ?? null,
      fileMime: thesis.fileMime, fileSize: thesis.fileSize, fileStorageProvider: thesis.fileStorageProvider,
      pageCount: thesis.pageCount, wordCount: thesis.wordCount, extractionPagesDone: thesis.extractionPagesDone,
      extractionTotalPages: thesis.extractionTotalPages, extractedAt: thesis.extractedAt?.toISOString() ?? null,
      extractionCoverage: thesis.extractionCoverage, revisionRequestedVersion: thesis.revisionRequestedVersion,
      supervisorReadyVersion: thesis.supervisorReadyVersion, summaries,
    } as Prisma.InputJsonObject,
  } })
  const changed = await tx.thesisSubmission.updateMany({
    where: { id: thesis.id, userId: thesis.userId, admissionId: thesis.admissionId, title: thesis.title,
      status: thesis.status, fileVersion: thesis.fileVersion, fileStorageKey: thesis.fileStorageKey, updatedAt: thesis.updatedAt },
    data: {
      title: change.proposedTitle, abstract: '', fileNote: null, status: 'PLAN_NEEDS_REVISION', reviewNote: note, reviewedAt: now,
      fileStorageProvider: null, fileStorageKey: null, fileUrl: null, fileName: null, fileMime: null, fileSize: null,
      fileUploadedAt: null, fileVersion: { increment: 1 }, titleRevision: { increment: 1 },
      extractionStatus: null, extractionError: null, extractionCoverage: Prisma.DbNull, extractionPagesDone: 0,
      extractionTotalPages: null, extractionLockedUntil: null, extractionLockToken: null, pageCount: null,
      wordCount: null, digest: Prisma.DbNull, extractedAt: null, revisionRequestedVersion: null, supervisorReadyVersion: null,
    },
  })
  if (changed.count !== 1) throw new Error('THESIS_TITLE_SCOPE_CONFLICT')
  await tx.thesisChunk.deleteMany({ where: { thesisId: thesis.id } })
  await tx.thesisUploadChunk.deleteMany({ where: { thesisId: thesis.id, userId: thesis.userId } })
}
