// Durable, opt-in local admission control for explicitly configured AI quotas.
// Limits are NOT discovered from the provider or inferred from model names.
// A lease is deliberately conservative: after a dispatch marker, a lost
// acknowledgement must never authorize another dispatch or refund window usage.
import { createHash, randomBytes } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'

const LEASE_PREFIX = 'AI_QUOTA_LEASE_V1:'
const COUNTER_PREFIX = 'AI_QUOTA_COUNTER_V1:'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const OPAQUE_ID = /^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
const MAX_ISSUED_AGE_MS = 24 * 60 * 60 * 1000
const TERMINAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const DIMENSIONS = ['RPM', 'RPD', 'TPM', 'TPD', 'CONCURRENCY'] as const
export type QuotaLeaseDimension = typeof DIMENSIONS[number]
export type QuotaLeaseState = 'reserved' | 'dispatched' | 'settled' | 'released' | 'unknown'

export type QuotaLeaseClaim = {
  // Internal opaque group identifier (UUID or SHA-256); NEVER an API key,
  // URL, human label, or raw provider account/project identifier.
  scopeId: string
  dimension: QuotaLeaseDimension
  limit: number
  amount: number
  windowStartMs?: number
  windowEndMs?: number
}

export type QuotaLeaseReservation = {
  id: string // new internal UUID for each physical provider dispatch
  claims: readonly QuotaLeaseClaim[]
  nowMs: number
  reservedUntilMs: number
}
type CounterClaim = Omit<QuotaLeaseClaim, 'scopeId'> & { key: string }
type Counter = { used: number; windowStartMs?: number; windowEndMs?: number }
type Lease = {
  id: string
  fingerprint: string
  state: QuotaLeaseState
  claims: CounterClaim[]
  reservedUntilMs: number
  dispatchUntilMs?: number
  terminalAtMs?: number
}
export type QuotaLeaseTransaction = {
  // Must acquire an exclusive transactional row lock before returning. A
  // create lock initializes an absent row to '', atomically. Locks last
  // until commit/rollback; writes must only target a locked existing row.
  lock(key: string, create: boolean): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}
export type QuotaLeaseStore = {
  transaction<T>(fn: (tx: QuotaLeaseTransaction) => Promise<T>): Promise<T>
  readCounters(keys: readonly string[]): Promise<Record<string, string>>
  // Prefix-scoped, bounded keyset page; no unchecked JSON SQL casts.
  scanLeaseRows(mode: 'active' | 'terminal', afterKey: string | null, limit: number): Promise<Array<{ key: string; value: string }>>
}
export type QuotaLeaseCounterObservation = {
  scopeId: string
  dimension: QuotaLeaseDimension
  limit: number
  used: number | null
  windowStartMs?: number
  windowEndMs?: number
}
export type QuotaLeaseMaintenancePage = {
  scanned: number
  processed: number
  malformed: number
  nextCursor: string | null
}
export type QuotaReservationResult =
  | { status: 'unlimited' }
  | { status: 'reserved'; id: string }
  | { status: 'existing'; state: QuotaLeaseState; id: string }
  | { status: 'blocked'; dimension: QuotaLeaseDimension; counterKey: string }

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}
function validInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function nonzero(value: unknown): value is number {
  return validInteger(value) && value > 0
}
// UUIDv7 records are safely purgeable only because their timestamp fences
// ALL future admission attempts once a much shorter accepted age expires.
export function newQuotaLeaseId(nowMs = Date.now()): string {
  requireTime(nowMs)
  if (nowMs >= 2 ** 48) throw new Error('AI_QUOTA_LEASE_INVALID_TIME')
  const timeHex = nowMs.toString(16).padStart(12, '0')
  const random = randomBytes(10).toString('hex')
  const variant = ((parseInt(random[3], 16) & 3) | 8).toString(16)
  return `${timeHex.slice(0, 8)}-${timeHex.slice(8)}-7${random.slice(0, 3)}-${variant}${random.slice(4, 7)}-${random.slice(7, 19)}`
}
function issuedAtMs(id: string): number | null {
  if (!UUID.test(id) || id[14] !== '7' || !/[89ab]/.test(id[19])) return null
  return parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
}
function requireFreshIssuedId(id: string, at: number) {
  const issued = issuedAtMs(id)
  if (issued === null || issued > at || at - issued >= MAX_ISSUED_AGE_MS) {
    throw new Error('AI_QUOTA_LEASE_ID_EXPIRED_OR_NOT_ISSUED')
  }
}
function requireTime(value: number) {
  if (!validInteger(value)) throw new Error('AI_QUOTA_LEASE_INVALID_TIME')
}
function leaseKey(id: string) {
  if (!UUID.test(id)) throw new Error('AI_QUOTA_LEASE_INVALID_ID')
  return LEASE_PREFIX + hash(id)
}
export function quotaCounterKey(scopeId: string, dimension: QuotaLeaseDimension): string {
  if (!OPAQUE_ID.test(scopeId)) throw new Error('AI_QUOTA_LEASE_INVALID_SCOPE')
  if (!DIMENSIONS.includes(dimension)) throw new Error('AI_QUOTA_LEASE_INVALID_CLAIM')
  return COUNTER_PREFIX + hash(JSON.stringify([scopeId, dimension]))
}
function assertBounds(claim: Omit<QuotaLeaseClaim, 'scopeId'>, nowMs?: number) {
  if (!DIMENSIONS.includes(claim.dimension) || !nonzero(claim.limit) || !nonzero(claim.amount)) {
    throw new Error('AI_QUOTA_LEASE_INVALID_CLAIM')
  }
  if (claim.dimension === 'CONCURRENCY') {
    if (claim.windowStartMs !== undefined || claim.windowEndMs !== undefined) {
      throw new Error('AI_QUOTA_LEASE_INVALID_WINDOW')
    }
  } else {
    const start = claim.windowStartMs, end = claim.windowEndMs
    if (!validInteger(start) || !validInteger(end) || start >= end ||
      (nowMs !== undefined && (nowMs < start || nowMs >= end))) {
      throw new Error('AI_QUOTA_LEASE_INVALID_WINDOW')
    }
  }
}
function canonicalClaims(claims: readonly QuotaLeaseClaim[], nowMs: number): CounterClaim[] {
  // Reject duplicates; summing potentially duplicated policy scopes would
  // silently alter the configured budget/limit. Caller resolves identity first.
  const seen = new Set<string>()
  const result = claims.map(claim => {
    if (!OPAQUE_ID.test(claim.scopeId)) throw new Error('AI_QUOTA_LEASE_INVALID_SCOPE')
    assertBounds(claim, nowMs)
    const key = quotaCounterKey(claim.scopeId, claim.dimension)
    if (seen.has(key)) throw new Error('AI_QUOTA_LEASE_DUPLICATE_CLAIM')
    seen.add(key)
    return {
      key, dimension: claim.dimension, limit: claim.limit, amount: claim.amount,
      ...(claim.windowStartMs !== undefined ? { windowStartMs: claim.windowStartMs, windowEndMs: claim.windowEndMs } : {}),
    }
  })
  return result.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
}
function decodeCounter(raw: string | null): Counter | null {
  if (raw === '') return null
  // Missing/corrupt existing data is never treated as zero by a release.
  if (raw === null) throw new Error('AI_QUOTA_LEASE_COUNTER_MISSING')
  const counter = JSON.parse(raw) as Counter
  if (!counter || !validInteger(counter.used) ||
    ((counter.windowStartMs !== undefined || counter.windowEndMs !== undefined) &&
      (!validInteger(counter.windowStartMs) || !validInteger(counter.windowEndMs) ||
        counter.windowStartMs >= counter.windowEndMs))) {
    throw new Error('AI_QUOTA_LEASE_COUNTER_INVALID')
  }
  return counter
}
function decodeLease(raw: string | null, id: string): Lease | null {
  if (raw === null || raw === '') return null
  const lease = JSON.parse(raw) as Lease
  if (!lease || lease.id !== id || !validInteger(lease.reservedUntilMs) ||
    !['reserved', 'dispatched', 'settled', 'released', 'unknown'].includes(lease.state) ||
    !Array.isArray(lease.claims) || !lease.claims.length ||
    (['dispatched', 'unknown', 'settled'].includes(lease.state) && !validInteger(lease.dispatchUntilMs)) ||
    (lease.dispatchUntilMs !== undefined && !validInteger(lease.dispatchUntilMs)) ||
    (lease.terminalAtMs !== undefined && !validInteger(lease.terminalAtMs))) {
    throw new Error('AI_QUOTA_LEASE_RECORD_INVALID')
  }
  const keys = lease.claims.map(claim => {
    if (!/^AI_QUOTA_COUNTER_V1:[0-9a-f]{64}$/.test(claim.key)) throw new Error('AI_QUOTA_LEASE_RECORD_INVALID')
    assertBounds(claim)
    return claim.key
  })
  if (keys.some((key, i) => i > 0 && key <= keys[i - 1]) ||
    lease.fingerprint !== hash(JSON.stringify(lease.claims))) {
    throw new Error('AI_QUOTA_LEASE_RECORD_INVALID')
  }
  return lease
}
// A read-only current-window observation cannot create a row, reset a
// window, or infer an upstream allowance from missing/stale local state.
// Query each opaque counter at most once, keeping caller's claim order.
export async function readQuotaCounterObservations(
  store: Pick<QuotaLeaseStore, 'readCounters'>,
  claims: readonly QuotaLeaseClaim[],
  nowMs: number,
): Promise<QuotaLeaseCounterObservation[]> {
  requireTime(nowMs)
  const keyed = claims.map(claim => {
    assertBounds(claim, nowMs)
    return { claim, key: quotaCounterKey(claim.scopeId, claim.dimension) }
  })
  let rows: Record<string, string> = {}
  if (keyed.length) {
    try { rows = await store.readCounters([...new Set(keyed.map(x => x.key))]) }
    catch { /* unavailable observation is genuinely unknown, not zero */ }
  }
  return keyed.map(({ claim, key }) => {
    let used: number | null = null
    try {
      const counter = Object.hasOwn(rows, key) ? decodeCounter(rows[key]) : null
      if (counter && sameWindow(counter, { ...claim, key })) used = counter.used
    } catch { /* malformed/unreadable observation remains unknown */ }
    return {
      scopeId: claim.scopeId, dimension: claim.dimension, limit: claim.limit, used,
      ...(claim.windowStartMs !== undefined ? { windowStartMs: claim.windowStartMs, windowEndMs: claim.windowEndMs } : {}),
    }
  })
}
function sameWindow(counter: Counter, claim: CounterClaim) {
  return counter.windowStartMs === claim.windowStartMs && counter.windowEndMs === claim.windowEndMs
}
function maintenanceLease(row: { key: string; value: string }): Lease | null {
  try {
    const candidate = JSON.parse(row.value) as { id?: unknown }
    if (typeof candidate?.id !== 'string' || leaseKey(candidate.id) !== row.key) return null
    return decodeLease(row.value, candidate.id)
  } catch {
    return null
  }
}
function validateMaintenancePage(nowMs: number, cursor: string | null, limit: number) {
  requireTime(nowMs)
  if (cursor !== null && !/^AI_QUOTA_LEASE_V1:[0-9a-f]{64}$/.test(cursor)) {
    throw new Error('AI_QUOTA_LEASE_INVALID_CURSOR')
  }
  if (!nonzero(limit) || limit > 500) throw new Error('AI_QUOTA_LEASE_INVALID_RECOVERY_LIMIT')
}
function expiredLease(lease: Lease, nowMs: number) {
  return (lease.state === 'reserved' && nowMs >= lease.reservedUntilMs) ||
    (lease.state === 'dispatched' && lease.dispatchUntilMs !== undefined && nowMs >= lease.dispatchUntilMs)
}
function pruneableLease(lease: Lease, nowMs: number) {
  const issued = issuedAtMs(lease.id)
  return (lease.state === 'released' || lease.state === 'settled') &&
    issued !== null && nowMs - issued >= MAX_ISSUED_AGE_MS &&
    lease.terminalAtMs !== undefined && nowMs - lease.terminalAtMs >= TERMINAL_RETENTION_MS
}
function releaseCounter(counter: Counter | null, claim: CounterClaim): Counter | null {
  if (!counter) throw new Error('AI_QUOTA_LEASE_COUNTER_MISSING')
  if (!sameWindow(counter, claim)) {
    // A verified newer fixed window supersedes an old reservation. Never
    // subtract old usage from the new window, and don't assume missing data.
    if (claim.windowEndMs !== undefined && counter.windowStartMs !== undefined &&
      counter.windowStartMs >= claim.windowEndMs) return null
    throw new Error('AI_QUOTA_LEASE_COUNTER_WINDOW_CONFLICT')
  }
  if (counter.used < claim.amount) throw new Error('AI_QUOTA_LEASE_COUNTER_UNDERFLOW')
  return { ...counter, used: counter.used - claim.amount }
}
class ReservationBlocked extends Error {
  constructor(readonly dimension: QuotaLeaseDimension, readonly counterKey: string) { super('AI_QUOTA_LEASE_LIMIT') }
}
async function releaseClaims(tx: QuotaLeaseTransaction, lease: Lease, scope: 'all' | 'concurrency') {
  // The lease row is always locked first, then all counters in common key
  // order. A failed multi-scope write rolls back every update.
  for (const claim of lease.claims) {
    if (scope === 'concurrency' && claim.dimension !== 'CONCURRENCY') continue
    const next = releaseCounter(decodeCounter(await tx.lock(claim.key, false)), claim)
    if (next) await tx.set(claim.key, JSON.stringify(next))
  }
}
export function createQuotaLeaseService(store: QuotaLeaseStore, clock = Date.now) {
  const service = {
    // Unconfigured/unknown scopes must not create quota claims. Passing no
    // claims is a no-DB fast path; malformed known claims fail closed.
    async reserve(input: QuotaLeaseReservation): Promise<QuotaReservationResult> {
      requireTime(input.nowMs)
      requireTime(input.reservedUntilMs)
      const key = leaseKey(input.id)
      requireFreshIssuedId(input.id, Math.max(input.nowMs, clock()))
      if (input.reservedUntilMs <= input.nowMs) throw new Error('AI_QUOTA_LEASE_EXPIRED_RESERVATION')
      const claims = canonicalClaims(input.claims, input.nowMs)
      if (!claims.length) return { status: 'unlimited' }
      const fingerprint = hash(JSON.stringify(claims))
      try {
        return await store.transaction(async tx => {
          const prior = decodeLease(await tx.lock(key, true), input.id)
          if (prior) {
            if (prior.fingerprint !== fingerprint) throw new Error('AI_QUOTA_LEASE_ID_CONFLICT')
            // A retry can inspect state, but never grants the right to send.
            return { status: 'existing', state: prior.state, id: prior.id }
          }
          for (const claim of claims) {
            const priorCounter = decodeCounter(await tx.lock(claim.key, true))
            let counter: Counter = priorCounter ?? {
              used: 0,
              ...(claim.windowStartMs !== undefined ? { windowStartMs: claim.windowStartMs, windowEndMs: claim.windowEndMs } : {}),
            }
            if (priorCounter && !sameWindow(priorCounter, claim)) {
              // Never let a stale or differently aligned window erase
              // usage in a still-active or newer window.
              if (priorCounter.windowEndMs === undefined || claim.windowStartMs === undefined ||
                claim.windowStartMs < priorCounter.windowEndMs || input.nowMs < priorCounter.windowEndMs) {
                throw new Error('AI_QUOTA_LEASE_COUNTER_WINDOW_CONFLICT')
              }
              counter = { used: 0, windowStartMs: claim.windowStartMs, windowEndMs: claim.windowEndMs }
            }
            // Subtraction avoids integer overflow in the limit comparison.
            if (claim.amount > claim.limit || counter.used > claim.limit - claim.amount) {
              throw new ReservationBlocked(claim.dimension, claim.key)
            }
            await tx.set(claim.key, JSON.stringify({ ...counter, used: counter.used + claim.amount }))
          }
          const reservedUntilMs = Math.min(input.reservedUntilMs, ...claims.map(c => c.windowEndMs ?? input.reservedUntilMs))
          const checkedAt = Math.max(input.nowMs, clock())
          requireFreshIssuedId(input.id, checkedAt)
          if (checkedAt >= reservedUntilMs) throw new Error('AI_QUOTA_LEASE_EXPIRED_RESERVATION')
          const lease: Lease = { id: input.id, fingerprint, state: 'reserved', claims, reservedUntilMs }
          await tx.set(key, JSON.stringify(lease))
          return { status: 'reserved', id: input.id }
        })
      } catch (error) {
        if (error instanceof ReservationBlocked) return { status: 'blocked', dimension: error.dimension, counterKey: error.counterKey }
        throw error
      }
    },
    // The ONLY permit to send is a true, acknowledged first transition.
    // false/throw/lost ACK forbids sending or retrying the dispatch with
    // this lease ID, even if the operation actually committed.
    async markDispatched(id: string, nowMs: number, unknownAfterMs: number): Promise<boolean> {
      requireTime(nowMs)
      requireTime(unknownAfterMs)
      if (unknownAfterMs <= nowMs) throw new Error('AI_QUOTA_LEASE_INVALID_DISPATCH_EXPIRY')
      const key = leaseKey(id)
      return store.transaction(async tx => {
        const lease = decodeLease(await tx.lock(key, false), id)
        if (!lease || lease.state !== 'reserved') return false
        // A request cannot use a reservation belonging to an expired fixed
        // window even if the local reservedUntil time has not elapsed.
        const observedNow = Math.max(nowMs, clock())
        if (observedNow >= lease.reservedUntilMs ||
          lease.claims.some(c => c.windowEndMs !== undefined && observedNow >= c.windowEndMs)) {
          await releaseClaims(tx, lease, 'all')
          await tx.set(key, JSON.stringify({ ...lease, state: 'released', terminalAtMs: observedNow }))
          return false
        }
        if (observedNow >= unknownAfterMs || lease.claims.some(c => c.windowStartMs !== undefined && observedNow < c.windowStartMs)) return false
        await tx.set(key, JSON.stringify({ ...lease, state: 'dispatched', dispatchUntilMs: unknownAfterMs }))
        return true
      })
    },
    // Release only a still-reserved (unmarked, definitively unsent) lease.
    async releaseReserved(id: string): Promise<boolean> {
      const key = leaseKey(id)
      return store.transaction(async tx => {
        const lease = decodeLease(await tx.lock(key, false), id)
        if (!lease || lease.state !== 'reserved') return false
        await releaseClaims(tx, lease, 'all')
        await tx.set(key, JSON.stringify({ ...lease, state: 'released', terminalAtMs: clock() }))
        return true
      })
    },
    // Completed/rejected means a terminal upstream response was actually
    // observed. BOTH retain window usage: 429/rejection may consume quota.
    // Unknown means timeout/lost transport/no durable terminal evidence;
    // do not release anything until explicit terminal reconciliation.
    async settle(id: string, status: 'completed' | 'rejected' | 'unknown'): Promise<boolean> {
      const key = leaseKey(id)
      if (!['completed', 'rejected', 'unknown'].includes(status)) throw new Error('AI_QUOTA_LEASE_INVALID_SETTLEMENT')
      return store.transaction(async tx => {
        const lease = decodeLease(await tx.lock(key, false), id)
        if (!lease || (lease.state !== 'dispatched' && lease.state !== 'unknown')) return false
        if (status === 'unknown') {
          if (lease.state === 'unknown') return false
          await tx.set(key, JSON.stringify({ ...lease, state: 'unknown' }))
          return true
        }
        await releaseClaims(tx, lease, 'concurrency')
        await tx.set(key, JSON.stringify({ ...lease, state: 'settled', terminalAtMs: clock() }))
        return true
      })
    },
    // Expiry is not proof that a dispatched operation finished. Only
    // expiry BEFORE the dispatch marker can safely refund every dimension.
    async recover(id: string, nowMs: number): Promise<QuotaLeaseState | null> {
      requireTime(nowMs)
      const key = leaseKey(id)
      return store.transaction(async tx => {
        const lease = decodeLease(await tx.lock(key, false), id)
        if (!lease) return null
        if (lease.state === 'reserved' && (nowMs >= lease.reservedUntilMs ||
          lease.claims.some(c => c.windowEndMs !== undefined && nowMs >= c.windowEndMs))) {
          await releaseClaims(tx, lease, 'all')
          await tx.set(key, JSON.stringify({ ...lease, state: 'released', terminalAtMs: Math.max(nowMs, clock()) }))
          return 'released'
        }
        if (lease.state === 'dispatched' && lease.dispatchUntilMs !== undefined && nowMs >= lease.dispatchUntilMs) {
          await tx.set(key, JSON.stringify({ ...lease, state: 'unknown' }))
          return 'unknown'
        }
        return lease.state
      })
    },
    // One bounded keyset page. Invalid persisted rows are retained and
    // reported as malformed; a cursor allows progress past them.
    async recoverExpiredPage(nowMs: number, cursor: string | null = null, limit = 100, deadlineMs=Number.MAX_SAFE_INTEGER): Promise<QuotaLeaseMaintenancePage> {
      validateMaintenancePage(nowMs, cursor, limit)
      const rows = await store.scanLeaseRows('active', cursor, limit)
      let processed = 0, malformed = 0, scanned=0
      for (const row of rows) {
        if (clock()>=deadlineMs) break
        scanned++
        const lease = maintenanceLease(row)
        if (!lease) { malformed++; continue }
        if (expiredLease(lease, nowMs)) {
          try { await service.recover(lease.id, nowMs); processed++ }
          catch(error) {
            // Known corrupt persisted state is retained, never refunded or
            // deleted. A connection/transaction failure aborts the page.
            if(error instanceof SyntaxError || error instanceof Error&&/^AI_QUOTA_LEASE_(?:COUNTER_(?:MISSING|INVALID|WINDOW_CONFLICT|UNDERFLOW)|RECORD_INVALID)$/.test(error.message))malformed++
            else throw error
          }
        }
      }
      return { scanned, processed, malformed, nextCursor: scanned<rows.length||rows.length===limit ? (scanned?rows[scanned-1].key:cursor) : null }
    },
    // Keep a bounded compatibility convenience. For a periodic sweeper,
    // use recoverExpiredPage and persist/advance its nextCursor.
    async recoverExpired(nowMs: number, limit = 100): Promise<number> {
      return (await service.recoverExpiredPage(nowMs, null, limit)).processed
    },
    // Garbage collection is replay-safe: only terminal rows aged seven
    // days AND whose UUIDv7 issuance predates the 24h admission fence.
    // Unknown/dispatched records and legacy UUIDv4s are never pruned.
    async pruneTerminalPage(nowMs: number, cursor: string | null = null, limit = 100, deadlineMs=Number.MAX_SAFE_INTEGER): Promise<QuotaLeaseMaintenancePage> {
      validateMaintenancePage(nowMs, cursor, limit)
      const checkedAt = Math.min(nowMs, clock())
      const rows = await store.scanLeaseRows('terminal', cursor, limit)
      let processed = 0, malformed = 0, scanned=0
      for (const row of rows) {
        if(clock()>=deadlineMs)break
        scanned++
        const lease = maintenanceLease(row)
        if (!lease) { malformed++; continue }
        if (!pruneableLease(lease, checkedAt)) continue
        try {
          const deleted = await store.transaction(async tx => {
            const fresh = decodeLease(await tx.lock(row.key, false), lease.id)
            if (!fresh || !pruneableLease(fresh, checkedAt)) return false
            await tx.delete(row.key)
            return true
          })
          if (deleted) processed++
        } catch(error) {
          if(error instanceof SyntaxError||error instanceof Error&&error.message==='AI_QUOTA_LEASE_RECORD_INVALID')malformed++
          else throw error
        }
      }
      return { scanned, processed, malformed, nextCursor: scanned<rows.length||rows.length===limit ? (scanned?rows[scanned-1].key:cursor) : null }
    },
  }
  return service
}

// Reuse existing Setting rows, no schema change. SELECT ... FOR UPDATE is
// protected by the unique Setting.key index. Creation and the subsequent
// row lock are inside the same transaction, in globally sorted counter
// order. Never hold any transaction open across a network/provider call.
export function createPostgresQuotaLeaseStore(client: Pick<PrismaClient, '$transaction' | '$queryRaw' | 'setting'>): QuotaLeaseStore {
  return {
    async transaction<T>(fn: (tx: QuotaLeaseTransaction) => Promise<T>): Promise<T> {
      return client.$transaction(async (tx: Prisma.TransactionClient) => fn({
        async lock(key, create) {
          if (create) await tx.$executeRaw`
            INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES (${key}, '', NOW())
            ON CONFLICT ("key") DO NOTHING
          `
          const rows = await tx.$queryRaw<Array<{ value: string }>>`
            SELECT "value" FROM "Setting" WHERE "key" = ${key} FOR UPDATE
          `
          return rows[0]?.value ?? null
        },
        async set(key, value) {
          const changed = await tx.$executeRaw`
            UPDATE "Setting" SET "value" = ${value}, "updatedAt" = NOW() WHERE "key" = ${key}
          `
          if (changed !== 1) throw new Error('AI_QUOTA_LEASE_WRITE_FAILED')
        },
        async delete(key) {
          const changed = await tx.$executeRaw`DELETE FROM "Setting" WHERE "key" = ${key}`
          if (changed !== 1) throw new Error('AI_QUOTA_LEASE_DELETE_FAILED')
        },
      }))
    },
    async readCounters(keys) {
      if (!keys.length) return {}
      const rows = await client.setting.findMany({
        where: { key: { in: [...keys] } }, select: { key: true, value: true },
      })
      return Object.fromEntries(rows.map(row => [row.key, row.value]))
    },
    async scanLeaseRows(mode, cursor, limit) {
      // Only our canonical state strings are selected; JSON interpretation
      // is JS-side under try/catch. Never cast an unchecked Setting.value
      // in SQL, which could abort recovery of every valid row.
      const states = mode === 'active' ? ['reserved', 'dispatched'] : ['released', 'settled']
      return client.$queryRaw<Array<{ key: string; value: string }>>`
        SELECT "key", "value" FROM "Setting"
        WHERE starts_with("key", ${LEASE_PREFIX}) AND "key" > ${cursor || ''}
          AND (strpos("value", ${`"state":"${states[0]}"`}) > 0 OR strpos("value", ${`"state":"${states[1]}"`}) > 0)
        ORDER BY "key" LIMIT ${limit}
      `
    },
  }
}
