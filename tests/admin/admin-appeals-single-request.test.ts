import { expect, test } from 'bun:test'
import { api } from '@/lib/store'

test('explicit one-shot appeal mutation does not resend on a lost fetch response', async () => {
  const originalFetch = globalThis.fetch
  const attempts: RequestInit[] = []
  try {
    globalThis.fetch = (async (_url: string | URL | Request, options?: RequestInit) => {
      attempts.push(options ?? {})
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(api('/api/admin/appeals', { method: 'PATCH', retry: false, body: JSON.stringify({ attemptId: 'qa-appeal', kind: 'UNIT', finalScore: 0, response: 'QA' }) })).rejects.toThrow('Failed to fetch')
    expect(attempts).toHaveLength(1)
    expect(attempts[0].method).toBe('PATCH')
    expect(attempts[0].cache).toBe('no-store')
    expect(attempts[0]).not.toHaveProperty('retry')
    expect(JSON.parse(String(attempts[0].body)).finalScore).toBe(0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('ordinary read retains existing transient retry behavior', async () => {
  const originalFetch = globalThis.fetch
  let attempts = 0
  try {
    globalThis.fetch = (async () => {
      if (++attempts === 1) throw new TypeError('Failed to fetch')
      return Response.json({ appeal: { id: 'qa-appeal' } })
    }) as unknown as typeof fetch
    expect(await api<{ appeal: { id: string } }>('/api/admin/appeals?attemptId=qa-appeal&kind=UNIT')).toEqual({ appeal: { id: 'qa-appeal' } })
    expect(attempts).toBe(2)
  } finally {
    globalThis.fetch = originalFetch
  }
})
