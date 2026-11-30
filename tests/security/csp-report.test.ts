import { expect, mock, test } from 'bun:test'
import { NextRequest } from 'next/server'
mock.module('@/lib/rate-limit', () => ({ enforceApiRateLimit: () => null }))
const { POST } = await import('../../src/app/api/monitoring/csp/route')

test('CSP telemetry cannot log reset tokens, file identifiers or script samples', async () => {
  const original = console.warn
  const logs: unknown[][] = []
  console.warn = (...args) => { logs.push(args) }
  try {
    const res = await POST(new NextRequest('https://academy.example.test/api/monitoring/csp', {
      method: 'POST', body: JSON.stringify({ 'csp-report': {
        'document-uri': 'https://academy.example.test/reset-password?token=SECRET-RESET',
        'blocked-uri': 'https://external.example.test/private/SECRET-FILE?token=SECRET-RESET',
        'effective-directive': 'script-src-elem', 'script-sample': 'SECRET-SCRIPT',
      } }),
    }))
    expect(res.status).toBe(204)
    expect(logs[0][1]).toEqual({ route: '/reset-password', directive: 'script-src-elem', source: 'other' })
    expect(JSON.stringify(logs)).not.toContain('SECRET')
  } finally { console.warn = original }
})

test('oversized reports are rejected before parsing or logging', async () => {
  const res = await POST(new NextRequest('https://academy.example.test/api/monitoring/csp', {
    method: 'POST', body: 'x'.repeat(8_193),
  }))
  expect(res.status).toBe(413)
})
