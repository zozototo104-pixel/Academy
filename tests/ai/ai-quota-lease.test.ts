import { describe, expect, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import {
  createPostgresQuotaLeaseStore,
  newQuotaLeaseId,
  quotaCounterKey,
  readQuotaCounterObservations,
  createQuotaLeaseService,
  type QuotaLeaseClaim,
  type QuotaLeaseStore,
  type QuotaLeaseTransaction,
} from '../../src/lib/ai-quota-lease'

const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const now = 1000
const rpm = (scopeId = a, limit = 3, amount = 1, start = 0, end = 60_000): QuotaLeaseClaim =>
  ({ scopeId, dimension: 'RPM', amount, limit, windowStartMs: start, windowEndMs: end })
const concurrency = (scopeId = a, limit = 1): QuotaLeaseClaim =>
  ({ scopeId, dimension: 'CONCURRENCY', amount: 1, limit })
const request = (claims: QuotaLeaseClaim[], id: string | undefined = undefined, at = now, expiry = at + 500) =>
  ({ id: id ?? newQuotaLeaseId(at), claims, nowMs: at, reservedUntilMs: expiry })
const counterKey = (scopeId: string, dimension: string) =>
  'AI_QUOTA_COUNTER_V1:' + createHash('sha256').update(JSON.stringify([scopeId, dimension])).digest('hex')

// A serializing transactional fake: records locks, rolls back all writes
// on thrown errors and can lose a response AFTER commit. This is deliberately
// not a PostgreSQL integration test.
class MemoryQuotaStore implements QuotaLeaseStore {
  rows = new Map<string, string>()
  history: string[][] = []
  transactions = 0
  loseNextAck = false
  failWriteAt = 0
  readFailure = false
  counterReads = 0
  private queue: Promise<void> = Promise.resolve()
  async transaction<T>(fn: (tx: QuotaLeaseTransaction) => Promise<T>): Promise<T> {
    const previous = this.queue
    let unlock!: () => void
    this.queue = new Promise<void>(resolve => { unlock = resolve })
    await previous
    const newRows = new Map(this.rows)
    const locks: string[] = []
    this.history.push(locks)
    this.transactions++
    let writes = 0
    try {
      const result = await fn({
        async lock(key, create) {
          locks.push(key)
          if (!newRows.has(key) && create) newRows.set(key, '')
          return newRows.get(key) ?? null
        },
        set: async (key, value) => {
          if (!locks.includes(key) || !newRows.has(key)) throw new Error('unlocked write')
          if (++writes === this.failWriteAt) throw new Error('failed write')
          newRows.set(key, value)
        },
        delete: async key => {
          if (!locks.includes(key) || !newRows.has(key)) throw new Error('unlocked delete')
          newRows.delete(key)
        },
      })
      this.rows = newRows
      if (this.loseNextAck) {
        this.loseNextAck = false
        throw new Error('lost commit acknowledgement')
      }
      return result
    } finally { unlock() }
  }
  async readCounters(keys: readonly string[]) {
    this.counterReads++
    if (this.readFailure) throw new Error('lost read')
    return Object.fromEntries(keys.filter(key => this.rows.has(key)).map(key => [key, this.rows.get(key)!]))
  }
  async scanLeaseRows(mode: 'active' | 'terminal', cursor: string | null, limit: number) {
    const states = mode === 'active' ? ['reserved', 'dispatched'] : ['released', 'settled']
    return [...this.rows.entries()]
      .filter(([key, value]) => key.startsWith('AI_QUOTA_LEASE_V1:') && (!cursor || key > cursor) &&
        states.some(state => value.includes(`"state":"${state}"`)))
      .sort(([x], [y]) => x.localeCompare(y))
      .slice(0, limit).map(([key, value]) => ({ key, value }))
  }
  consumed(scopeId: string, dim: string) {
    return JSON.parse(this.rows.get(counterKey(scopeId, dim)) || '{"used":0}').used
  }
}

function fixture() {
  const store = new MemoryQuotaStore()
  let clock = now
  const svc = createQuotaLeaseService(store, () => clock)
  return { store, svc, setClock: (value: number) => { clock = value } }
}

describe('B3 atomic explicit quota admission (transactional model tests)', () => {
  test('unknown/unconfigured limits do not touch database or fabricate cap', async () => {
    const { store, svc } = fixture()
    expect(await svc.reserve(request([]))).toEqual({ status: 'unlimited' })
    expect(store.transactions).toBe(0)
    expect(store.rows.size).toBe(0)
  })

  test('all scopes acquired or none; denied reservation rolls back earlier locked scope', async () => {
    const { store, svc } = fixture()
    const claims = [rpm(a), rpm(b)].sort((x, y) => counterKey(x.scopeId, 'RPM').localeCompare(counterKey(y.scopeId, 'RPM')))
    const first = claims[0].scopeId, second = claims[1].scopeId
    await svc.reserve(request([rpm(second, 1)]))
    const denied = await svc.reserve(request([rpm(first), rpm(second, 1)]))
    expect(denied).toMatchObject({ status: 'blocked', dimension: 'RPM' })
    expect(store.consumed(first, 'RPM')).toBe(0)
    expect(store.consumed(second, 'RPM')).toBe(1)
    expect(store.history.at(-1)).toEqual([
      expect.stringMatching(/^AI_QUOTA_LEASE_V1:/), counterKey(first, 'RPM'), counterKey(second, 'RPM'),
    ])
  })

  test('concurrent workers cannot exceed either shared account or model limit', async () => {
    const { store, svc } = fixture()
    const attempts = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      svc.reserve(request([rpm(a, 5), rpm(b, 3)].sort(() => i % 2 ? -1 : 1)))))
    expect(attempts.filter(x => x.status === 'reserved')).toHaveLength(3)
    expect(attempts.filter(x => x.status === 'blocked')).toHaveLength(27)
    expect(store.consumed(a, 'RPM')).toBe(3)
    expect(store.consumed(b, 'RPM')).toBe(3)
  })

  test('lock order is stable across reversed scope/dimension inputs', async () => {
    const { store, svc } = fixture()
    const claims = [rpm(a), rpm(b), concurrency(a, 3)]
    await svc.reserve(request(claims))
    await svc.reserve(request([...claims].reverse()))
    const one = store.history[0].slice(1), two = store.history[1].slice(1)
    expect(one).toEqual(two)
    expect(one).toEqual([...one].sort())
  })

  test('rollback on storage failure cannot partially consume in another scope', async () => {
    const { store, svc } = fixture()
    store.failWriteAt = 2
    await expect(svc.reserve(request([rpm(a), rpm(b)]))).rejects.toThrow('failed write')
    expect(store.rows.size).toBe(0)
  })

  test('lost reserve ACK: repeated ID is inspection only, does not reserve twice', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    store.loseNextAck = true
    await expect(svc.reserve(input)).rejects.toThrow('lost commit acknowledgement')
    expect(await svc.reserve(input)).toEqual({ status: 'existing', state: 'reserved', id: input.id })
    expect(store.consumed(a, 'RPM')).toBe(1)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(1)
    expect(await svc.markDispatched(input.id, now, now + 1000)).toBe(true)
    expect(await svc.markDispatched(input.id, now, now + 1000)).toBe(false)
  })

  test('lost mark-dispatch ACK never returns another dispatch permit or unsafe refund', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    store.loseNextAck = true
    await expect(svc.markDispatched(input.id, now, now + 1000)).rejects.toThrow('lost commit acknowledgement')
    expect(await svc.markDispatched(input.id, now, now + 1000)).toBe(false)
    expect(await svc.releaseReserved(input.id)).toBe(false)
    expect(await svc.recover(input.id, now + 1001)).toBe('unknown')
    expect(store.consumed(a, 'RPM')).toBe(1)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(1)
    expect(await svc.reserve(request([concurrency()]))).toMatchObject({ status: 'blocked', dimension: 'CONCURRENCY' })
  })

  test('an expired unmarked reservation refunds both dimensions exactly once', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    expect(await svc.recover(input.id, input.reservedUntilMs)).toBe('released')
    expect(await svc.recover(input.id, input.reservedUntilMs + 10)).toBe('released')
    expect(await svc.markDispatched(input.id, now, now + 1000)).toBe(false)
    expect(await svc.releaseReserved(input.id)).toBe(false)
    expect(store.consumed(a, 'RPM')).toBe(0)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
  })

  test('clock advancing while awaiting DB lock prevents dispatch of expired reservations', async () => {
    const { store, svc, setClock } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    setClock(input.reservedUntilMs + 1)
    expect(await svc.markDispatched(input.id, now, now + 1000)).toBe(false)
    expect(store.consumed(a, 'RPM')).toBe(0)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
  })

  test('definite terminal rejection conservatively keeps window usage and returns only in-flight slot', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    await svc.markDispatched(input.id, now, now + 1000)
    expect(await svc.settle(input.id, 'rejected')).toBe(true)
    expect(await svc.settle(input.id, 'rejected')).toBe(false)
    expect(store.consumed(a, 'RPM')).toBe(1)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
  })

  test('timeout marks unknown, explicit later terminal evidence may release concurrency only', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    await svc.markDispatched(input.id, now, now + 1000)
    expect(await svc.settle(input.id, 'unknown')).toBe(true)
    expect(await svc.settle(input.id, 'unknown')).toBe(false)
    expect(await svc.releaseReserved(input.id)).toBe(false)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(1)
    expect(await svc.settle(input.id, 'completed')).toBe(true)
    expect(await svc.settle(input.id, 'completed')).toBe(false)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
    expect(store.consumed(a, 'RPM')).toBe(1)
  })

  test('late release from previous fixed window cannot decrement fresh counter', async () => {
    const { store, svc } = fixture()
    const old = request([rpm(a, 3, 1, 0, 1200)], newQuotaLeaseId(now), now, now + 3000)
    await svc.reserve(old)
    const fresh = request([rpm(a, 3, 1, 1200, 2400)], newQuotaLeaseId(1201), 1201, 1800)
    await svc.reserve(fresh)
    expect(store.consumed(a, 'RPM')).toBe(1)
    expect(await svc.recover(old.id, 1201)).toBe('released')
    expect(store.consumed(a, 'RPM')).toBe(1)
    // A stale worker cannot roll the durable counter backwards.
    await expect(svc.reserve(request([rpm(a, 3, 1, 0, 1200)]))).rejects.toThrow('WINDOW_CONFLICT')
  })

  test('new overlapping window alignment cannot erase current usage', async () => {
    const { store, svc } = fixture()
    await svc.reserve(request([rpm(a, 3, 1, 0, 2000)]))
    await expect(svc.reserve(request([rpm(a, 3, 1, 500, 2500)]))).rejects.toThrow('WINDOW_CONFLICT')
    expect(store.consumed(a, 'RPM')).toBe(1)
  })

  test('reserve expiry clamped to first fixed-window end; bounded sweeper discovers all workers', async () => {
    const { store, svc } = fixture()
    const old = request([rpm(a, 4, 1, 0, 1200), concurrency(a, 3)], newQuotaLeaseId(now), now, 2000)
    const dispatched = request([concurrency(b, 3)], newQuotaLeaseId(now), now, 2000)
    await svc.reserve(old)
    await svc.reserve(dispatched)
    expect(await svc.markDispatched(dispatched.id, now, 1300)).toBe(true)
    expect(await svc.recoverExpired(1400, 1)).toBe(1)
    expect(await svc.recoverExpired(1400, 5)).toBe(1)
    expect(await svc.recoverExpired(1400, 5)).toBe(0)
    expect(await svc.recover(old.id, 1400)).toBe('released')
    expect(await svc.recover(dispatched.id, 1400)).toBe('unknown')
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
    expect(store.consumed(b, 'CONCURRENCY')).toBe(1)
  })

  test('invalid or duplicate claims fail before storing; opaque IDs not persisted in counter keys/lease', async () => {
    const { store, svc } = fixture()
    await expect(svc.reserve(request([rpm('sk-fake-secret')]))).rejects.toThrow('INVALID_SCOPE')
    await expect(svc.reserve(request([rpm(a, 0)]))).rejects.toThrow('INVALID_CLAIM')
    await expect(svc.reserve(request([rpm(a, 3, 1.5)]))).rejects.toThrow('INVALID_CLAIM')
    await expect(svc.reserve(request([rpm(a), rpm(a)]))).rejects.toThrow('DUPLICATE_CLAIM')
    await expect(svc.reserve(request([rpm(a, 3, 1, 0, 500)]))).rejects.toThrow('INVALID_WINDOW')
    await expect(svc.reserve(request([{ ...concurrency(), windowStartMs: 0, windowEndMs: 2000 }]))).rejects.toThrow('INVALID_WINDOW')
    expect(store.rows.size).toBe(0)
    await svc.reserve(request([rpm(a)]))
    expect(JSON.stringify([...store.rows.entries()])).not.toContain(a)
  })

  test('reused operation ID with a different claim set cannot replace original lease', async () => {
    const { store, svc } = fixture()
    const input = request([rpm()])
    await svc.reserve(input)
    await expect(svc.reserve({ ...input, claims: [rpm(b)] })).rejects.toThrow('ID_CONFLICT')
    expect(store.consumed(a, 'RPM')).toBe(1)
    expect(store.consumed(b, 'RPM')).toBe(0)
  })

  test('missing/corrupt counter fails closed and cannot hide a leaked reservation', async () => {
    const { store, svc } = fixture()
    const input = request([rpm()])
    await svc.reserve(input)
    store.rows.delete(counterKey(a, 'RPM'))
    await expect(svc.releaseReserved(input.id)).rejects.toThrow('COUNTER_MISSING')
    expect(await svc.recover(input.id, now)).toBe('reserved')
    store.rows.set(counterKey(a, 'RPM'), '{"used":-1}')
    await expect(svc.reserve(request([rpm()]))).rejects.toThrow('COUNTER_INVALID')
  })
})

describe('B3 Prisma adapter SQL contract (no DB connection)', () => {
  test('SQL is parameterized; create-lock-write inside same interactive transaction; bounded recovery prefix', async () => {
    const sql: Array<{ text: string; params: unknown[]; transaction: boolean }> = []
    const capture = (query: TemplateStringsArray, vals: unknown[], transaction: boolean) =>
      sql.push({ text: query.join('?').replace(/\s+/g, ' ').trim(), params: vals, transaction })
    const fakeTx = {
      $executeRaw: async (query: TemplateStringsArray, ...params: unknown[]) => {
        capture(query, params, true); return 1
      },
      $queryRaw: async (query: TemplateStringsArray, ...params: unknown[]) => {
        capture(query, params, true); return [{ value: 'locked' }]
      },
    }
    const fake = {
      $transaction: async (fn: (transaction: typeof fakeTx) => Promise<unknown>) => fn(fakeTx),
      $queryRaw: async (query: TemplateStringsArray, ...params: unknown[]) => {
        capture(query, params, false); return [{ key: 'lease-key', value: 'lease-value' }]
      },
    } as unknown as PrismaClient
    const store = createPostgresQuotaLeaseStore(fake)
    await store.transaction(async tx => {
      expect(await tx.lock("test' ;", true)).toBe('locked')
      await tx.set("test' ;", '{"used":1}')
    })
    expect(await store.scanLeaseRows('active', null, 3)).toEqual([{ key: 'lease-key', value: 'lease-value' }])
    expect(sql[0].text).toContain('ON CONFLICT ("key") DO NOTHING')
    expect(sql[1].text).toContain('FOR UPDATE')
    expect(sql.slice(0, 3).every(x => x.transaction)).toBe(true)
    expect(sql.slice(0, 3).every(x => !x.text.includes("test' ;"))).toBe(true)
    expect(sql[2].params).toEqual(['{"used":1}', "test' ;"])
    expect(sql[3].transaction).toBe(false)
    expect(sql[3].text).toContain('starts_with("key", ?)')
    expect(sql[3].text).toContain('strpos("value", ?)')
    expect(sql[3].text).not.toContain('::jsonb')
    expect(sql[3].params.at(-1)).toBe(3)
  })
})

describe('additional lease fencing', () => {
  test('many concurrent mark attempts return exactly one transport permit', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    const permissions = await Promise.all(Array.from({ length: 20 }, () =>
      svc.markDispatched(input.id, now, now + 1000)))
    expect(permissions.filter(Boolean)).toHaveLength(1)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(1)
  })

  test('lost settlement ACK and retry cannot refund twice', async () => {
    const { store, svc } = fixture()
    const input = request([rpm(), concurrency()])
    await svc.reserve(input)
    await svc.markDispatched(input.id, now, now + 1000)
    store.loseNextAck = true
    await expect(svc.settle(input.id, 'completed')).rejects.toThrow('lost commit acknowledgement')
    expect(await svc.settle(input.id, 'completed')).toBe(false)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
    expect(store.consumed(a, 'RPM')).toBe(1)
  })
})

describe('B4 read-only quota observations', () => {
  test('counter key deterministic; exact local window reports consumed, never writes; missing/expired neutral', async () => {
    const { store, svc } = fixture()
    expect(quotaCounterKey(a, 'RPM')).toBe(counterKey(a, 'RPM'))
    expect(quotaCounterKey(a, 'RPM')).not.toBe(quotaCounterKey(b, 'RPM'))
    expect(quotaCounterKey(a, 'RPM')).not.toBe(quotaCounterKey(a, 'CONCURRENCY'))
    await svc.reserve(request([rpm(a, 3, 2), concurrency()]))
    const before = new Map(store.rows)
    const count = store.transactions
    const readings = await readQuotaCounterObservations(store, [rpm(a), rpm(a), rpm(b), concurrency()], now)
    expect(readings.map(x => x.used)).toEqual([2, 2, null, 1])
    expect(store.counterReads).toBe(1)
    expect(store.transactions).toBe(count)
    expect(store.rows).toEqual(before)
    expect((await readQuotaCounterObservations(store, [rpm(a, 3, 1, 60_000, 120_000)], 60_001))[0].used).toBeNull()
  })
  test('corrupt/unavailable read stays unknown, not zero or falsely positive headroom', async () => {
    const { store, svc } = fixture()
    await svc.reserve(request([rpm()]))
    store.rows.set(counterKey(a, 'RPM'), 'bad json')
    expect((await readQuotaCounterObservations(store, [rpm()], now))[0].used).toBeNull()
    store.readFailure = true
    expect((await readQuotaCounterObservations(store, [rpm()], now))[0].used).toBeNull()
  })
})

describe('B3 replay-fenced maintenance', () => {
  test('new admissions require fresh UUIDv7; random v4 and stale timestamp rejected', async () => {
    const { store, svc, setClock } = fixture()
    await expect(svc.reserve(request([rpm()], randomUUID()))).rejects.toThrow('ID_EXPIRED_OR_NOT_ISSUED')
    const id = newQuotaLeaseId(now)
    expect(id[14]).toBe('7')
    expect(id[19]).toMatch(/[89ab]/)
    const later = now + 86_400_001
    setClock(later)
    await expect(svc.reserve(request([concurrency()], id, later))).rejects.toThrow('ID_EXPIRED_OR_NOT_ISSUED')
    expect(store.rows.size).toBe(0)
  })
  test('terminal records pruned only after retention; replay still impossible; unknown never pruned', async () => {
    const { store, svc, setClock } = fixture()
    const terminal = request([rpm(), concurrency(a, 3)])
    const unknown = request([rpm(), concurrency(a, 3)])
    const released = request([concurrency(b, 3)])
    await svc.reserve(terminal)
    await svc.markDispatched(terminal.id, now, 2000)
    await svc.settle(terminal.id, 'completed')
    await svc.reserve(unknown)
    await svc.markDispatched(unknown.id, now, 2000)
    await svc.settle(unknown.id, 'unknown')
    await svc.reserve(released)
    await svc.releaseReserved(released.id)
    // A caller trying to advance time cannot defeat local authoritative clock.
    expect((await svc.pruneTerminalPage(now + 8 * 86_400_000)).processed).toBe(0)
    setClock(now + 6 * 86_400_000)
    expect((await svc.pruneTerminalPage(now + 6 * 86_400_000)).processed).toBe(0)
    const later = now + 8 * 86_400_000
    setClock(later)
    const report = await svc.pruneTerminalPage(later)
    expect(report.processed).toBe(2)
    expect(await svc.recover(terminal.id, later)).toBeNull()
    expect(await svc.recover(released.id, later)).toBeNull()
    expect(await svc.recover(unknown.id, later)).toBe('unknown')
    expect(store.consumed(a, 'CONCURRENCY')).toBe(1)
    expect(store.consumed(a, 'RPM')).toBe(2)
    await expect(svc.reserve(request([concurrency(a, 3)], terminal.id, later))).rejects.toThrow('ID_EXPIRED_OR_NOT_ISSUED')
  })
  test('keyset pages move past malformed JSON without refund or pruning it', async () => {
    const { store, svc, setClock } = fixture()
    const earlyKey = 'AI_QUOTA_LEASE_V1:' + '0'.repeat(64)
    const malformed = '{"state":"reserved", broken'
    store.rows.set(earlyKey, malformed)
    const expired = request([rpm(), concurrency()])
    await svc.reserve(expired)
    let result = await svc.recoverExpiredPage(now + 1000, null, 1)
    expect(result.malformed).toBe(1)
    expect(result.nextCursor).toBe(earlyKey)
    expect(store.rows.get(earlyKey)).toBe(malformed)
    result = await svc.recoverExpiredPage(now + 1000, result.nextCursor, 1)
    expect(result.processed).toBe(1)
    expect(store.consumed(a, 'CONCURRENCY')).toBe(0)
    expect(store.consumed(a, 'RPM')).toBe(0)
    const later = now + 8 * 86_400_000
    setClock(later)
    store.rows.set(earlyKey, '{"state":"settled", broken')
    const page = await svc.pruneTerminalPage(later, null, 1)
    expect(page.malformed).toBe(1)
    expect(page.processed).toBe(0)
    expect((await svc.pruneTerminalPage(later, page.nextCursor, 1)).processed).toBe(1)
    expect(store.rows.get(earlyKey)).toBe('{"state":"settled", broken')
  })
})

test('B3 bounded maintenance does not advance past unexamined rows on time budget',async()=>{const {svc,setClock,store}=fixture();const lease=request([rpm()]);expect((await svc.reserve(lease)).status).toBe('reserved');setClock(now+1000);const page=await svc.recoverExpiredPage(now+1000,null,10,now+1000);expect(page.scanned).toBe(0);expect(page.nextCursor).toBeNull();expect(store.consumed(a,'RPM')).toBe(1);const next=await svc.recoverExpiredPage(now+1000,page.nextCursor,10,now+2000);expect(next.processed).toBe(1);expect(store.consumed(a,'RPM')).toBe(0)})
test('B3 corrupt expired counter is retained without blocking recovery of unrelated valid lease',async()=>{const {svc,setClock,store}=fixture();const first=request([rpm(a)]),second=request([rpm(b)]);expect((await svc.reserve(first)).status).toBe('reserved');expect((await svc.reserve(second)).status).toBe('reserved');store.rows.set(quotaCounterKey(a,'RPM'),'bad json');setClock(now+1000);const page=await svc.recoverExpiredPage(now+1000,null,10,now+2000);expect(page.malformed).toBe(1);expect(page.processed).toBe(1);expect(store.rows.get(quotaCounterKey(a,'RPM'))).toBe('bad json');expect(store.consumed(b,'RPM')).toBe(0)})
