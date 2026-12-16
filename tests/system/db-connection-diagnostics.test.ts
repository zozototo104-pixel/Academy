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

const schedulingCases = [
  { kind: 'pool_wait_timeout', sample: 'prisma_pool', message: 'Timed out fetching a new connection from the connection pool.' },
  { kind: 'connection_error', sample: 'db_tcp_open', message: 'Server has closed the connection.' },
] as const

for (const { kind, sample, message } of schedulingCases) {
  test(`${kind}: rejected scheduling leaves the next sample eligible and all events visible`, async () => {
    const records: Record<string, unknown>[] = []
    const pending: Array<() => Promise<void>> = []
    let clock = 0
    let canSchedule = false
    let metricsCalls = 0
    let probeCalls = 0
    const report = makeDbConnectionDiagnostics({
      now: () => clock,
      defer: work => {
        if (!canSchedule) throw new Error('No request context')
        pending.push(work)
      },
      log: record => { records.push(record) },
      metrics: async () => { metricsCalls++; return { counters: [], gauges: [], histograms: [] } },
      probe: async () => { probeCalls++; return { outcome: 'connected', ms: 10 } },
    })

    report(message)
    await Promise.resolve()
    expect(records).toHaveLength(1)
    expect(pending).toHaveLength(0)
    expect(metricsCalls + probeCalls).toBe(0)

    canSchedule = true
    clock = 1000
    report(message)
    clock = 60999
    report(message)
    expect(records).toHaveLength(3)
    expect(records.every(record => record.kind === kind && !record.sample)).toBe(true)
    expect(pending).toHaveLength(1)
    await pending.shift()?.()
    expect(records.at(-1)).toMatchObject({ kind, sample })
    expect(metricsCalls).toBe(kind === 'pool_wait_timeout' ? 1 : 0)
    expect(probeCalls).toBe(kind === 'connection_error' ? 1 : 0)

    clock = 61000
    report(message)
    expect(pending).toHaveLength(1)
    await pending.shift()?.()
    expect(records.filter(record => record.sample === sample)).toHaveLength(2)
    expect(records.filter(record => !record.sample)).toHaveLength(4)
  })
}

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
