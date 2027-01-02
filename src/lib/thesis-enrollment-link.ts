// A non-null official Enrollment.admissionId is an authoritative identity,
// not a hint. Legacy null links retain the existing ambiguity checks.
export function researchEnrollmentLinkConflict(
  enrollment: { admissionId?: string | null } | null | undefined,
  admissionId: string | null,
): boolean {
  return enrollment?.admissionId != null && enrollment.admissionId !== admissionId
}
