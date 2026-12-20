type Decision = { id: string; status: string; decidedAt: Date | null }

export type InstallmentDecision = Decision & { admissionId: string; programId: string | null }
export type ReopenDecision = Decision & { enrollmentId: string; programId: string; semester: number; unitId: string | null }

export function directorPreviewEnabled(env: { VERCEL_ENV?: string; AACT_CAMPUS_DIRECTOR_QA?: string }) {
  return env.VERCEL_ENV === 'preview' && env.AACT_CAMPUS_DIRECTOR_QA === 'true'
}

// Sources are ordered newest first within the signed-in account. A new
// pending/approved record supersedes an old rejection in the same scope.
export function directorCases(
  installments: InstallmentDecision[],
  appeals: ReopenDecision[],
  admissions: { id: string; programId: string | null }[],
  enrollments: { id: string; programId: string }[],
) {
  const ownedAdmissions = new Map(admissions.map(row => [row.id, row.programId]))
  const ownedEnrollments = new Map(enrollments.map(row => [row.id, row.programId]))
  const eligible = (row: Decision) => row.status === 'REJECTED' && !!row.decidedAt
  const seen = new Set<string>()
  function latest<T>(rows: T[], key: (row: T) => string) {
    return rows.filter(row => {
      const value = key(row)
      if (seen.has(value)) return false
      seen.add(value)
      return true
    })
  }

  return [
    ...latest(installments, row => 'installment:' + row.admissionId)
      .filter(row => ownedAdmissions.has(row.admissionId) && ownedAdmissions.get(row.admissionId) === row.programId && eligible(row))
      .map(row => ({ caseId: row.id, type: 'INSTALLMENT_REJECTED' as const, programId: row.programId, decidedAt: row.decidedAt!.toISOString() })),
    ...latest(appeals, row => JSON.stringify([row.enrollmentId, row.semester, row.unitId]))
      .filter(row => ownedEnrollments.get(row.enrollmentId) === row.programId && eligible(row))
      .map(row => ({ caseId: row.id, type: 'REOPEN_REJECTED' as const, programId: row.programId, semester: row.semester, decidedAt: row.decidedAt!.toISOString() })),
  ].sort((a, b) => b.decidedAt.localeCompare(a.decidedAt)).slice(0, 25)
}
