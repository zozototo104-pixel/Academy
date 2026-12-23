import type { AdmissionDocumentOption } from './admission-required-documents'

type UploadRecord = { docType: string; createdAt?: Date | string | null }
type Replacement = { docTypes: string[]; requestedAt: string }
type UploadActor = { id: string; role: string; email?: string | null; emailVerifiedAt?: Date | string | null }
type UploadApplication = { userId?: string | null; email?: string | null }

export function isInitialAdmissionUpload(status: string) {
  return status === 'UPLOADING_DOCUMENTS' || status === 'STAGED'
}

export function admissionUploadSessionAllowed(actor: UploadActor | null | undefined, app: UploadApplication) {
  return !!actor && (
    actor.role === 'ADMIN' || actor.role === 'STAFF' ||
    (actor.role === 'STUDENT' && !!app.userId && app.userId === actor.id)
  )
}

/** A signed-in viewer cannot use a bearer token to change another user's
 * record. Verified guest tracking still supports replacement, and an
 * authenticated owner keeps the existing session-based upload path. */
export function admissionUploadAllowed(actor: UploadActor | null | undefined, app: UploadApplication, tokenAllowed: boolean) {
  return admissionUploadSessionAllowed(actor, app) || (!actor && tokenAllowed)
}

/** Same list for the official tracking response and finalization.
 * Saved required files need not be uploaded again; requested replacements
 * count only if saved since the request, respecting the existing tolerance. */
export function pendingAdmissionUploadDocuments(
  missing: AdmissionDocumentOption[],
  allKnown: AdmissionDocumentOption[],
  files: UploadRecord[],
  replacement?: Replacement | null,
): AdmissionDocumentOption[] {
  const pending = new Map(missing.map(doc => [doc.type, doc]))
  if (replacement) {
    const requestedAt = new Date(replacement.requestedAt).getTime()
    for (const type of replacement.docTypes) {
      const fresh = Number.isFinite(requestedAt) && files.some(file =>
        file.docType === type && !!file.createdAt &&
        new Date(file.createdAt).getTime() + 1000 >= requestedAt)
      if (!fresh && !pending.has(type)) {
        pending.set(type, allKnown.find(doc => doc.type === type) || { type, label: type })
      }
    }
  }
  return [...pending.values()]
}
