import { describe, expect, test } from 'bun:test'
import { failureReason, failureState, loadVerdicts, readinessKey, readinessKeyScope, readVerdict, saveVerdict, verdict } from '../../src/lib/ai-auto-readiness'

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

  test('readinessKeyScope is order-insensitive and ignores blank entries', () => {
    const scopeA = readinessKeyScope(['key-b', 'key-a', '  '])
    const scopeB = readinessKeyScope(['key-a', 'key-b', 'key-a'])
    expect(scopeA).toBe(scopeB)
    expect(readinessKeyScope(['', '   '])).toBeUndefined()
  })
})
