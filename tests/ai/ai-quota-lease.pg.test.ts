import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { createDeclaredQuotaDispatch, localQuotaClaims, LocalQuotaAdmissionDenied } from '../../src/lib/ai-quota-admission'
import { quotaCredential, type QuotaGroup } from '../../src/lib/ai-quota-identity'
import {
  createPostgresQuotaLeaseStore, createQuotaLeaseService, newQuotaLeaseId, quotaCounterKey,
  readQuotaCounterObservations, type QuotaLeaseStore, type QuotaLeaseTransaction,
} from '../../src/lib/ai-quota-lease'

// Only the disposable, migrated research database. Reject alternate host/socket options.
const url = process.env.RESEARCH_TEST_DB
const parsed = url && url === process.env.DATABASE_URL ? new URL(url) : null
const isolated = parsed && ['postgresql:', 'postgres:'].includes(parsed.protocol) &&
  parsed.hostname === '127.0.0.1' && parsed.pathname === '/research_ci' &&
  [...parsed.searchParams.keys()].every(k => ['schema', 'connection_limit', 'pool_timeout', 'connect_timeout'].includes(k)) &&
  parsed.searchParams.getAll('schema').every(s => s === 'public')
const pgTest = isolated ? test : test.skip
const now = Math.floor(Date.now() / 60_000) * 60_000 + 5000
const clock = () => now
const target = { provider: 'OPENAI', base: 'https://fixture.invalid', key: 'synthetic', keyIndex: 0, model: 'fixture' }

function groupsFor(dimension: 'CONCURRENCY' | 'RPM', bottleneck: QuotaGroup['scope'], credential = '0'.repeat(64)) {
  return (['account', 'project', 'model'] as const).map((scope): QuotaGroup => ({
    id: randomUUID(), label: scope, scope, provenance: 'declared', provider: target.provider,
    credentialIds: [credential], ...(scope === 'model' ? { model: target.model } : {}),
    limits: { [dimension]: scope === bottleneck ? 2 : 100 },
  }))
}

async function withDatabase(run: (store: QuotaLeaseStore, snapshot: () => Promise<unknown[]>) => Promise<void>) {
  if (!isolated || !url || url !== process.env.DATABASE_URL || url !== process.env.RESEARCH_TEST_DB) throw Error('Not isolated')
  const db = new PrismaClient({ datasources: { db: { url } } })
  const keys = new Set<string>()
  const snapshot = () => db.setting.findMany({ where: { key: { in: [...keys] } }, orderBy: { key: 'asc' } })
  try {
    const identity = await db.$queryRaw`SELECT current_database() AS name`
    expect(identity).toEqual([{ name: 'research_ci' }])
    const pg = createPostgresQuotaLeaseStore(db)
    await run({
      ...pg,
      transaction<T>(fn: (tx: QuotaLeaseTransaction) => Promise<T>) {
        return pg.transaction(tx => fn({
          ...tx,
          lock(key, create) {
            if (create) keys.add(key)
            return tx.lock(key, create)
          },
        }))
      },
      readCounters(requested) {
        for (const key of requested) keys.add(key)
        return pg.readCounters(requested)
      },
    }, snapshot)
  } finally {
    try {
      if (keys.size) await db.setting.deleteMany({ where: { key: { in: [...keys] } } })
    } finally { await db.$disconnect() }
  }
}

function request(groups: QuotaGroup[], id = newQuotaLeaseId(now)) {
  return { id, claims: localQuotaClaims(groups, now, 1), nowMs: now, reservedUntilMs: now + 10_000 }
}

for (const [dimension, scope] of [['CONCURRENCY', 'account'], ['RPM', 'project'], ['CONCURRENCY', 'model']] as const) {
  pgTest('PostgreSQL: 24 contenders for final ' + scope + ' ' + dimension + ' slot', () => withDatabase(async (store, snapshot) => {
    const groups = groupsFor(dimension, scope)
    const service = createQuotaLeaseService(store, clock)
    const seed = request(groups)
    expect((await service.reserve(seed)).status).toBe('reserved')
    const attempts = Array.from({ length: 24 }, (_, i) => request(i % 2 ? [...groups].reverse() : groups))
    const results = await Promise.allSettled(attempts.map(input => service.reserve(input)))
    const values = results.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    expect(values.filter(v => v.status === 'reserved')).toHaveLength(1)
    const blocked = values.filter(v => v.status === 'blocked')
    expect(blocked).toHaveLength(23)
    const counterKey = quotaCounterKey(groups.find(g => g.scope === scope)!.id, dimension)
    for (const value of blocked) expect(value).toEqual({ status: 'blocked', dimension, counterKey })
    expect((await readQuotaCounterObservations(store, seed.claims, now)).map(o => o.used)).toEqual([2, 2, 2])
    expect(await snapshot()).toHaveLength(5) // three counters, two leases, no loser placeholders
  }), 60_000)
}

pgTest('PostgreSQL: last lock blocks after earlier updates and insert, entire reservation rolls back', () => withDatabase(async (store, snapshot) => {
  const service = createQuotaLeaseService(store, clock)
  const key = (group: QuotaGroup) => quotaCounterKey(group.id, 'RPM')
  const groups = groupsFor('RPM', 'project').sort((a, b) => key(a) < key(b) ? -1 : 1)
  groups[2].limits = { RPM: 1 }
  expect((await service.reserve(request([groups[0], groups[2]]))).status).toBe('reserved')
  const before = await snapshot()
  expect(before).toHaveLength(3)
  expect(await service.reserve(request(groups))).toEqual({ status: 'blocked', dimension: 'RPM', counterKey: key(groups[2]) })
  expect(await snapshot()).toEqual(before)
  expect((await readQuotaCounterObservations(store, request(groups).claims, now)).map(o => o.used)).toEqual([1, null, 1])
}), 30_000)

pgTest('PostgreSQL: concurrent marks grant exactly one acknowledged dispatch permit', () => withDatabase(async store => {
  const service = createQuotaLeaseService(store, clock)
  const input = request(groupsFor('CONCURRENCY', 'model'))
  expect((await service.reserve(input)).status).toBe('reserved')
  const marks = await Promise.allSettled(Array.from({ length: 24 }, () =>
    service.markDispatched(input.id, now, now + 1000)))
  expect(marks.filter(m => m.status === 'fulfilled' && m.value)).toHaveLength(1)
  expect(marks.filter(m => m.status === 'fulfilled' && !m.value)).toHaveLength(23)
  expect(await service.releaseReserved(input.id)).toBe(false)
  expect(await service.reserve(input)).toEqual({ status: 'existing', state: 'dispatched', id: input.id })
}), 60_000)

for (const phase of ['reserved', 'dispatched'] as const) {
  pgTest('PostgreSQL: lost ' + phase + ' ACK never permits transport or replay', () => withDatabase(async store => {
    const previous = process.env.AUTH_SECRET
    process.env.AUTH_SECRET = randomUUID()
    try {
      const credential = quotaCredential(target.provider, target.base, target.key, target.keyIndex)
      const groups = groupsFor('RPM', 'project', credential.id)
      let lostId = ''
      let calls = 0
      const lossy: QuotaLeaseStore = {
        ...store,
        async transaction<T>(fn: (tx: QuotaLeaseTransaction) => Promise<T>) {
          let candidate = ''
          const result = await store.transaction(tx => fn({
            ...tx,
            async set(key, value) {
              await tx.set(key, value)
              const row = JSON.parse(value)
              if (row.state === phase) candidate = row.id
            },
          }))
          // Inject only after Prisma acknowledged COMMIT, never inside its callback.
          if (candidate && !lostId) {
            lostId = candidate
            throw Error('synthetic lost commit ACK')
          }
          return result
        },
      }
      const dispatch = createDeclaredQuotaDispatch({ ...target, registry: { version: 1, groups }, store: lossy, clock })
      if (!dispatch) throw Error('Missing quota binding')
      const failure = await dispatch(async () => { calls++ }, { system: 'fixture', history: [] }).catch(error => error)
      expect(failure).toBeInstanceOf(LocalQuotaAdmissionDenied)
      expect(failure.reason).toBe('state_unavailable')
      expect(failure.cause.message).toBe('synthetic lost commit ACK')
      expect(calls).toBe(0)
      expect(lostId).not.toBe('')
      const service = createQuotaLeaseService(store, clock)
      const replay = request(groups, lostId)
      expect(await service.reserve(replay)).toEqual({ status: 'existing', id: lostId, state: phase === 'reserved' ? 'released' : 'dispatched' })
      expect(await service.markDispatched(lostId, now, now + 1000)).toBe(false)
      expect(await service.releaseReserved(lostId)).toBe(false)
      const used = phase === 'reserved' ? 0 : 1
      expect((await readQuotaCounterObservations(store, replay.claims, now)).map(o => o.used)).toEqual([used, used, used])
    } finally {
      if (previous === undefined) delete process.env.AUTH_SECRET
      else process.env.AUTH_SECRET = previous
    }
  }), 30_000)
}

pgTest('PostgreSQL: observations never create missing rows or rotate expired counters', () => withDatabase(async (store, snapshot) => {
  const groups = groupsFor('RPM', 'account')
  expect((await createQuotaLeaseService(store, clock).reserve(request(groups.slice(0, 2)))).status).toBe('reserved')
  const before = await snapshot()
  const observe = async (at: number) => (await readQuotaCounterObservations(store, localQuotaClaims(groups, at, 1), at)).map(o => o.used)
  expect(await observe(now)).toEqual([1, 1, null])
  expect(await observe(now + 60_000)).toEqual([null, null, null])
  expect(await snapshot()).toEqual(before)
}), 30_000)
