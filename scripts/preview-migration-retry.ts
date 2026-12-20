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

// Probe only the read-only identity query. Never repeat a migration here.
export async function readPreviewIdentity<T>(
  probe: () => Promise<T>,
  pause: (ms: number) => Promise<unknown>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await probe()
    } catch (error) {
      const e = error as { errorCode?: unknown; code?: unknown } | null
      const code = e?.errorCode ?? e?.code
      if (code !== 'P1001' && code !== 'P1002' && code !== 'P1017') {
        console.error('QA identity query failed. Check connection configuration and permissions.')
        throw error
      }
      if (attempt >= delays.length) {
        console.error('QA identity connection unavailable after retries.')
        throw error
      }
      console.warn('QA identity connection interrupted. Retrying read-only check.')
      await pause(delays[attempt])
    }
  }
}


const identityPrismaCodes = new Set(['P1000','P1001','P1002','P1003','P1010','P1011','P1013','P1017','P2010','P2024'])
const identitySqlStates = new Set(['08001','08003','08004','08006','08P01','28000','28P01','3D000','42501','53300','55000','57014','57P01','57P02','57P03'])

// A preview build log must not contain credentials, DSNs, query text,
// error messages, endpoint labels, or an arbitrary provider error code.
export function previewIdentityFailureDiagnostic(
  stage: 'runtime' | 'migration' | 'shared', elapsedMs: number, error: unknown,
) {
  const e = error as { errorCode?: unknown; code?: unknown; meta?: { code?: unknown } } | null
  const code = [e?.errorCode, e?.code].find(value => typeof value === 'string' && identityPrismaCodes.has(value))
  const sql = [e?.meta?.code, e?.code].find(value => typeof value === 'string' && identitySqlStates.has(value))
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0
  return `QA_IDENTITY_QUERY_DIAGNOSTIC stage=${stage} elapsedMs=${elapsed} prisma=${code ?? 'unknown'} sqlstate=${sql ?? 'unknown'}`
}
