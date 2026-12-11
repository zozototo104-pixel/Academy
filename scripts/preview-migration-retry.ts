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

// Neon transaction pooling is suitable for the app, not for the session lock
// acquired by Prisma Migrate. Derive only the canonical direct Neon endpoint;
// the launcher must still attest it independently before any migration.
export function directNeonPreviewMigrationUrl(connection: string): string {
  let endpoint: URL
  try { endpoint = new URL(connection) } catch { return connection }
  if (endpoint.protocol !== 'postgresql:' && endpoint.protocol !== 'postgres:') return connection
  const match = /^(ep-[a-z0-9-]+)-pooler(\.[a-z0-9.-]+\.neon\.tech)$/.exec(endpoint.hostname)
  if (!match) return connection
  endpoint.hostname = match[1] + match[2]
  endpoint.searchParams.delete('pgbouncer')
  return endpoint.toString()
}
