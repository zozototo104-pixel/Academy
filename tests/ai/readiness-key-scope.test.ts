import { describe, expect, test } from 'bun:test'
import { failureReason, failureState, loadVerdicts, readinessKey, readinessKeyScope, readinessForTask, readVerdict, saveVerdict, verdict } from '../../src/lib/ai-auto-readiness'

function createMemoryStore() {
  const map = new Map<string, string>()
  return {
    map,
    async read(keys: string[]) {
      const out: Record<string, string> = {}
      for (const k of keys) {
        const v = map.get(k)
        if (v !== undefined) out[k] = v
      }
      return out
    },
    async write(key: string, value: string) {
      map.set(key, value)
    },
    async compareAndSet(key: string, expected: string, value: string) {
      if ((map.get(key) || '') !== expected) return false
      map.set(key, value)
      return true
    },
  }
}

describe('AI auto-readiness key-set scoping', () => {
  test('readinessKeyScope isolates a fresh healthy key from a previous failed key verdict', async () => {
    const store = createMemoryStore()
    const badScope = readinessKeyScope(['sk-old-bad-key-1'])
    const goodScope = readinessKeyScope(['sk-fresh-working-key-2'])
    expect(badScope).toBeDefined()
    expect(goodScope).toBeDefined()
    expect(badScope).not.toBe(goodScope)

    const now = Date.now()
    await saveVerdict(store, { provider: 'GROQ', model: 'llama-3.3-70b-versatile', keyScope: badScope }, verdict('UNAVAILABLE', 'task', now))

    // Old key set sees UNAVAILABLE block
    const oldRecords = await loadVerdicts(store, [{ provider: 'GROQ', model: 'llama-3.3-70b-versatile', keyScope: badScope }], now + 1000)
    expect(oldRecords.get(readinessKey({ provider: 'GROQ', model: 'llama-3.3-70b-versatile', keyScope: badScope }))?.state).toBe('UNAVAILABLE')

    // New key set is completely unblocked!
    const newRecords = await loadVerdicts(store, [{ provider: 'GROQ', model: 'llama-3.3-70b-versatile', keyScope: goodScope }], now + 1000)
    expect(newRecords.size).toBe(0)
  })

  test('403 carries a fixed reason and HTTP status, and permission denial is distinct', async () => {
    const denied = verdict('UNAVAILABLE', 'task', Date.now(), undefined, undefined,
      { status: 403, detail: 'model_not_allowed: this key does not have access' })
    expect(denied).toMatchObject({ state: 'UNAVAILABLE', httpStatus: 403, reason: 'PERMISSION_DENIED' })
    // A bare/WAF 403 is not proof the key lacks permission.
    expect(failureReason('UNAVAILABLE', 403, '403 Forbidden')).toBe('FORBIDDEN')
    expect(failureReason('UNAVAILABLE', 401, 'invalid key')).toBe('AUTH_REJECTED')
    // Payment classification still wins over the 403 shape.
    const paidState = failureState(403, 'requires a paid plan')!
    expect(failureReason(paidState, 403, 'requires a paid plan')).toBe('PAYMENT_REQUIRED')
    // Blocking duration is unchanged by diagnostics.
    expect(denied.until - denied.at).toBe(5 * 60_000)
    // The vendor string itself is never stored.
    expect(JSON.stringify(denied)).not.toContain('model_not_allowed')

    const store = createMemoryStore()
    await saveVerdict(store, { provider: 'GROQ', model: 'm' }, denied)
    const loaded = await loadVerdicts(store, [{ provider: 'GROQ', model: 'm' }])
    expect(loaded.get(readinessKey({ provider: 'GROQ', model: 'm' }))).toMatchObject({ httpStatus: 403, reason: 'PERMISSION_DENIED' })
  })

  test('stored diagnostics are allowlisted and READY carries none', () => {
    const now = Date.now()
    const raw = JSON.stringify({ state: 'UNAVAILABLE', source: 'task', at: now, until: now + 60_000, httpStatus: 9999, reason: 'vendor-free-text' })
    const parsed = readVerdict(raw, now + 1)
    expect(parsed?.httpStatus).toBeUndefined()
    expect(parsed?.reason).toBeUndefined()
    expect(verdict('READY', 'task', now, undefined, undefined, { status: 403, detail: 'permission' }).reason).toBeUndefined()
  })

  test('evidence is exact-purpose, scoped and independently expires; a health ping never extends it', async () => {
    const store = createMemoryStore()
    const keyScope = readinessKeyScope(['synthetic-current'])!
    const id = { provider: 'GROQ', model: 'm', keyScope }
    const now = Date.now()
    const at = now - 86_399_000
    await saveVerdict(store, id, { ...verdict('READY', 'probe', at), checks: { CHAT: at } })
    await saveVerdict(store, id, verdict('READY', 'health', now - 10))
    const record = readVerdict(store.map.get(readinessKey(id)), now, keyScope)
    expect(readinessForTask(record, 'CHAT', now)?.until).toBe(at + 86_400_000)
    expect(readinessForTask(record, 'ANALYSIS', now)).toBeUndefined()
    expect(readinessForTask(record, 'CHAT', now + 1001)).toBeUndefined()
    const rotated = { ...id, keyScope: readinessKeyScope(['synthetic-new']) }
    await saveVerdict(store, rotated, verdict('READY', 'health', now))
    expect(readinessForTask(readVerdict(store.map.get(readinessKey(rotated)), now, rotated.keyScope), 'CHAT', now)).toBeUndefined()
    expect(readVerdict(store.map.get(readinessKey(id)), now, keyScope)).toBeUndefined()
  })

  for (const block of ['PAYMENT_REQUIRED', 'QUOTA'] as const) test('active ' + block + ' cannot be overwritten by delayed task, health, or mismatched proof', async () => {
    const store = createMemoryStore()
    const keyScope = readinessKeyScope(['synthetic-current'])!
    const id = { provider: 'GROQ', model: 'm', keyScope }
    const now = Date.now()
    const started = now - 2000
    await saveVerdict(store, id, { ...verdict('READY', 'probe', started), checks: { CHAT: started } })
    await saveVerdict(store, id, verdict(block, 'task', now - 1000))
    await saveVerdict(store, id, { ...verdict('READY', 'task', started), checks: { CHAT: started } })
    await saveVerdict(store, id, verdict('READY', 'health', now))
    const record = readVerdict(store.map.get(readinessKey(id)), now, keyScope)!
    expect(record.state).toBe(block)
    expect(record.checks).toBeUndefined()
    expect(readinessForTask(record, 'CHAT', now)?.state).toBe(block)
    // After expiry, a genuine scoped recheck proves only its own task.
    const later = record.until + 1
    await saveVerdict(store, id, { ...verdict('READY', 'probe', later), checks: { REVIEW: later } })
    const fresh = readVerdict(store.map.get(readinessKey(id)), later, keyScope)
    expect(readinessForTask(fresh, 'CHAT', later)).toBeUndefined()
    expect(readinessForTask(fresh, 'REVIEW', later)?.state).toBe('READY')
  })

  test('CAS contention never replaces a newly persisted 429 with stale positive', async () => {
    const store = createMemoryStore()
    const keyScope = readinessKeyScope(['synthetic-current'])!
    const id = { provider: 'GROQ', model: 'm', keyScope }
    const now = Date.now()
    const key = readinessKey(id)
    const original = store.compareAndSet
    let races = 0
    const blocking = JSON.stringify(verdict('QUOTA', 'task', now - 100, undefined, keyScope))
    store.compareAndSet = async (name, expected, value) => {
      if (races++ === 0) store.map.set(key, blocking)
      return original(name, expected, value)
    }
    await saveVerdict(store, id, { ...verdict('READY', 'probe', now - 1000), checks: { CHAT: now - 1000 } })
    expect(store.map.get(key)).toBe(blocking)
    expect(races).toBe(1)
  })

  test('CAS retries merge concurrent independent checks without extending original timestamps', async () => {
    const store = createMemoryStore()
    const keyScope = readinessKeyScope(['synthetic-current'])!
    const id = { provider: 'GROQ', model: 'm', keyScope }
    const at = Date.now() - 100
    await Promise.all([
      saveVerdict(store, id, { ...verdict('READY', 'probe', at), checks: { CHAT: at } }),
      saveVerdict(store, id, { ...verdict('READY', 'probe', at), checks: { VISION: at } }),
    ])
    expect(readVerdict(store.map.get(readinessKey(id)), Date.now(), keyScope)?.checks).toEqual({ CHAT: at, VISION: at })
  })

  test('readinessKeyScope is order-insensitive and ignores blank entries', () => {
    const scopeA = readinessKeyScope(['key-b', 'key-a', '  '])
    const scopeB = readinessKeyScope(['key-a', 'key-b', 'key-a'])
    expect(scopeA).toBe(scopeB)
    expect(readinessKeyScope(['', '   '])).toBeUndefined()
  })
})
