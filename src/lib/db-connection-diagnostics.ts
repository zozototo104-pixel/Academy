import { createConnection } from 'node:net'

export function dbTcpTarget(url: string | undefined) {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname ||
        parsed.searchParams.has('host') || parsed.searchParams.has('port')) return null
    return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port || 5432) }
  } catch {
    return null
  }
}

type TcpResult = { outcome: 'connected' | 'error' | 'timeout'; ms: number }

// A fresh TCP connect measures DNS + TCP only. It sends neither PostgreSQL
// credentials nor statements and is not a measure of TLS/auth or query time.
export function probeDbTcp(target: { host: string; port: number }, timeoutMs = 750): Promise<TcpResult> {
  return new Promise(resolve => {
    const started = performance.now()
    const socket = createConnection(target)
    let finished = false
    const finish = (outcome: TcpResult['outcome']) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      socket.destroy()
      resolve({ outcome, ms: Math.round(performance.now() - started) })
    }
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    socket.once('connect', () => finish('connected'))
    socket.once('error', () => finish('error'))
  })
}

type Metric = { key: string; value: number }
type Metrics = {
  counters: Metric[]
  gauges: Metric[]
  histograms: { key: string; value: { count: number; sum: number } }[]
}

function scalar(metrics: Metric[], key: string) {
  const value = metrics.find(row => row.key === key)?.value
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function prismaPoolSnapshot(snapshot: Metrics) {
  const wait = snapshot.histograms.find(row => row.key === 'prisma_client_queries_wait_histogram_ms')?.value
  return {
    open: scalar(snapshot.gauges, 'prisma_pool_connections_open'),
    busy: scalar(snapshot.gauges, 'prisma_pool_connections_busy'),
    idle: scalar(snapshot.gauges, 'prisma_pool_connections_idle'),
    waiting: scalar(snapshot.gauges, 'prisma_client_queries_wait'),
    openedSinceStart: scalar(snapshot.counters, 'prisma_pool_connections_opened_total'),
    // These aren't timings for one failing request; they're cumulative since
    // this client started, independently of the fresh TCP probe timing.
    acquisitionWaitCountSinceStart: wait?.count ?? null,
    acquisitionWaitTotalMsSinceStart: wait?.sum ?? null,
  }
}

function classifyEngineLog(message: string) {
  if (/^Timed out fetching a new connection from the connection pool\./m.test(message)) {
    const config = /Current connection pool timeout: (\d+), connection limit: (\d+)/.exec(message)
    return { kind: 'pool_wait_timeout' as const, waitLimitMs: config ? Number(config[1]) * 1000 : null, connectionLimit: config ? Number(config[2]) : null }
  }
  if (/^Can't reach database server at `[^`\r\n]+`[\t ]*$/m.test(message) ||
      /^The database server at `[^`\r\n]+` was reached but timed out\./m.test(message) ||
      /^Server has closed the connection\.?[\t ]*$/m.test(message)) {
    return { kind: 'connection_error' as const }
  }
  return null
}

type Dependencies = {
  metrics: () => Promise<Metrics>
  probe?: () => Promise<TcpResult>
  defer: (work: () => Promise<void>) => void
  log: (record: Record<string, unknown>) => void
  now?: () => number
}

export function makeDbConnectionDiagnostics({ metrics, probe, defer, log, now = Date.now }: Dependencies) {
  const lastScheduledSample = new Map<string, number>()
  return (message: string) => {
    const event = classifyEngineLog(message)
    if (!event) return
    const at = now()
    const observedAt = new Date(at).toISOString()
    const region = process.env.VERCEL_REGION || null
    const context = { ...event, observedAt, region }
    // Keep every classified engine event visible, independently of sampling.
    log(context)
    const previous = lastScheduledSample.get(event.kind)
    if (previous !== undefined && at - previous < 60_000) return
    if (event.kind === 'connection_error' && !probe) return
    try {
      if (event.kind === 'pool_wait_timeout') {
        // Never create a probe connection while the application pool times out.
        let snapshot: Promise<Metrics | null> = Promise.resolve(null)
        defer(async () => {
          const sampled = await snapshot
          if (sampled) log({ ...context, sample: 'prisma_pool', ...prismaPoolSnapshot(sampled) })
          else log({ ...context, sample: 'prisma_pool', outcome: 'unavailable' })
        })
        // Capture near the event, while a connection may still be busy, but
        // never await this in the request. Only emit after the response.
        snapshot = Promise.resolve().then(metrics).catch(() => null)
      } else if (probe) {
        defer(async () => {
          try { log({ ...context, sample: 'db_tcp_open', ...await probe() }) }
          catch { log({ ...context, sample: 'db_tcp_open', outcome: 'unavailable' }) }
        })
      }
      // A rejected after() registration must not suppress a later eligible sample.
      lastScheduledSample.set(event.kind, at)
    } catch {
      // No Next.js request context (for example a build script). Don't block
      // the application or run diagnostics outside its request lifecycle.
    }
  }
}
