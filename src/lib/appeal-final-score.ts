// An explicit final score is a finite number or a non-empty numeric
// string. JavaScript Number(null/false/[]/'') silently yields zero;
// none of those values is an academic decision.
export function parseAppealFinalScore(value: unknown): number | null {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : NaN
  return Number.isFinite(parsed) ? parsed : null
}
