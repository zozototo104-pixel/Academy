import { describe, expect, test } from 'bun:test'
import { loadVerdicts, readinessKey, readinessKeyScope, saveVerdict, verdict } from '../../src/lib/ai-auto-readiness'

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

  test('readinessKeyScope is order-insensitive and ignores blank entries', () => {
    const scopeA = readinessKeyScope(['key-b', 'key-a', '  '])
    const scopeB = readinessKeyScope(['key-a', 'key-b', 'key-a'])
    expect(scopeA).toBe(scopeB)
    expect(readinessKeyScope(['', '   '])).toBeUndefined()
  })
})
