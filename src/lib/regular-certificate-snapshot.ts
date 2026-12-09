// Transported unchanged with SAVE. This is an optimistic concurrency token,
// not an authorization credential. Preserve explicit null for a first upload.
type Presentation = {
  holderName: string; uploadedFileKey?: string | null; stampedFileKey?: string | null
  qrPosition?: string | null; qrSize?: string | null
}

export function regularCertificateSnapshot(certificate: Presentation) {
  return JSON.stringify([
    certificate.holderName, certificate.uploadedFileKey ?? null, certificate.stampedFileKey ?? null,
    certificate.qrPosition ?? null, certificate.qrSize ?? null,
  ])
}
