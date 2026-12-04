import { getStorageDownloadPathForKey } from '@/lib/storage'

export const thesisHistorySelect = {
  orderBy: { version: 'desc' }, select: { version: true, fileName: true, uploadedAt: true, archivedAt: true,
    extractionStatus: true, extractionError: true, digest: true, storageKey: true, archivedTitle: true, archivedAbstract: true, titleChangeRequestId: true },
} as const

export function thesisHistoryLinks<T extends { storageKey: string }>(versions: T[]) {
  return versions.map(({ storageKey, ...version }) => ({ ...version, downloadUrl: getStorageDownloadPathForKey(storageKey) }))
}
