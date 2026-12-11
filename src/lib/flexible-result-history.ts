// An issued flexible-program result is historical, including a revoked certificate.
// An enrollment marked merely COMPLETED may still be awaiting issuance.
export const issuedResultEvidence = {
  status: true, certificateNo: true,
  certificates: { where: { type: 'PROGRAM_COMPLETION' }, take: 1, select: { id: true } },
} as const

export function hasIssuedResultEvidence(enrollment: {
  status?: string | null
  certificateNo?: string | null
  certificates?: ReadonlyArray<{ id: string }>
}): boolean {
  return Boolean(enrollment.certificateNo?.trim() || enrollment.status === 'CERTIFIED' || enrollment.certificates?.length)
}
