export const submissionChangedMessage = 'تغيّر تسليم الواجب. أعد فتحه لمراجعة آخر نسخة.'

export class SubmissionChangedError extends Error {
  readonly status = 409
  constructor() { super('SUBMISSION_CHANGED') }
}

// Older clients omit the display timestamp. The conditional write still
// protects the version the server read while checking the submission.
export function reviewedSubmissionWhere(row: { id: string; submittedAt: Date; updatedAt: Date }, expectedSubmittedAt?: unknown) {
  if (expectedSubmittedAt !== undefined && expectedSubmittedAt !== row.submittedAt.toISOString()) {
    throw new SubmissionChangedError()
  }
  return { id: row.id, submittedAt: row.submittedAt, updatedAt: row.updatedAt }
}

export function prismaWriteCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}
