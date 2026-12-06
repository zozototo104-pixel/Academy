export type MigrationAttempt = { status: number | null; output: string }
const delays = [2_000, 4_000] as const

function isAdvisoryLockTimeout(attempt: MigrationAttempt) {
  return attempt.status === 1 &&
    /(?:^|\n)Error:\s*P1002\b/.test(attempt.output) &&
    /timed out trying to acquire a postgres advisory lock/i.test(attempt.output) &&
    /pg_advisory_lock\(/i.test(attempt.output)
}

// Only the isolated preview launcher calls this after attesting both
// database connections. The advisory lock still guards each Prisma attempt.
export async function retryPreviewMigration(
  migrate: () => MigrationAttempt,
  pause: (ms: number) => Promise<unknown>,
  onRetry: (delay: number) => void,
): Promise<MigrationAttempt> {
  for (const delay of delays) {
    const result = migrate()
    if (!isAdvisoryLockTimeout(result)) return result
    onRetry(delay)
    await pause(delay)
  }
  return migrate()
}
