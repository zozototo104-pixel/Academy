import { expect, test } from 'bun:test'
import { createServer } from 'node:net'
import { dbTcpTarget, makeDbConnectionDiagnostics, probeDbTcp } from '../../src/lib/db-connection-diagnostics'

test('distinguishes pool wait from a new TCP sample, with no raw log or credentials', async () => {
  const records: Record<string, unknown>[] = []
  const pending: Array<() => Promise<void>> = []
  let probes = 0
  let clock = 10000
  const report = makeDbConnectionDiagnostics({
    now: () => clock, defer: work => { pending.push(work) }, log: record => { records.push(record) },
    metrics: async () => ({
      gauges: [{ key: 'prisma_pool_connections_busy', value: 5 }, { key: 'prisma_client_queries_wait', value: 2 }],
      counters: [{ key: 'prisma_pool_connections_opened_total', value: 8 }],
      histograms: [{ key: 'prisma_client_queries_wait_histogram_ms', value: { count: 7, sum: 10045 } }],
    }),
    probe: async () => { probes++; return { outcome: 'connected', ms: 22 } },
  })
  const pool = 'Timed out fetching a new connection from the connection pool. (Current connection pool timeout: 10, connection limit: 5)'
  const network = "Can't reach database server at `private-db.example:5432`"
  report('Invalid query SELECT sensitive_text')
  report(pool)
  report(pool)
  await pending.shift()?.()
  expect(probes).toBe(0)
  expect(records).toMatchObject([
    { kind: 'pool_wait_timeout', waitLimitMs: 10000, connectionLimit: 5 },
    { sample: 'prisma_pool', busy: 5, waiting: 2, acquisitionWaitCountSinceStart: 7, acquisitionWaitTotalMsSinceStart: 10045 },
  ])
  report(network)
  report(network)
  await pending.shift()?.()
  expect(records.at(-1)).toMatchObject({ kind: 'connection_error', sample: 'db_tcp_open', outcome: 'connected', ms: 22 })
  expect(probes).toBe(1)
  expect(JSON.stringify(records)).not.toContain('private-db.example')
  expect(JSON.stringify(records)).not.toContain('sensitive_text')
  clock += 60000
  report(network)
  expect(pending).toHaveLength(1)
})

test('does not use a non-Postgres URL, hostname overrides, or the URL credentials', () => {
  expect(dbTcpTarget('postgresql://test:unused@127.0.0.1:1234/database')).toEqual({ host: '127.0.0.1', port: 1234 })
  expect(dbTcpTarget('postgresql://test@127.0.0.1/database?host=/var/run')).toBeNull()
  expect(dbTcpTarget('https://example.test')).toBeNull()
})

test('the bounded TCP probe establishes a local socket without sending any payload', async () => {
  let bytes = 0
  const server = createServer(socket => { socket.on('data', data => { bytes += data.length }); socket.resume() })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a local port')
  try {
    const result = await probeDbTcp({ host: '127.0.0.1', port: address.port })
    expect(result.outcome).toBe('connected')
    expect(result.ms).toBeGreaterThanOrEqual(0)
    expect(bytes).toBe(0)
  } finally { await new Promise<void>(done => server.close(() => done())) }
  expect((await probeDbTcp({ host: '127.0.0.1', port: address.port })).outcome).toBe('error')
})
