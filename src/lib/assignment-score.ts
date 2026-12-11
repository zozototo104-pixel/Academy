/** Missing scores may accompany a revision request. Invalid values fail the caller's numeric validation. */
export function parseAssignmentScore(value: unknown): number | null {
  if (value == null) return null
  if (typeof value === 'number') return value
  if (typeof value !== 'string') return NaN
  return value.trim() ? Number(value) : null
}
