import { NextRequest } from 'next/server'
import { metricPath } from '@/lib/metric-path'
import { enforceApiRateLimit } from '@/lib/rate-limit'

const DIRECTIVES = new Set(['script-src', 'script-src-elem', 'script-src-attr', 'object-src', 'base-uri'])

function sourceCategory(input: unknown): string {
  if (input === 'inline' || input === 'eval') return input
  try {
    const url = new URL(String(input))
    if (url.protocol === 'blob:' || url.protocol === 'data:') return url.protocol.slice(0, -1)
    if (url.hostname === 'source.zoom.us') return 'zoom'
    if (['www.youtube.com', 's.ytimg.com'].includes(url.hostname)) return 'youtube'
    return 'other'
  } catch { return 'other' }
}

export async function POST(request: NextRequest) {
  const limited = enforceApiRateLimit(request, 'monitoring:csp', 30, 60_000)
  if (limited) return limited
  const reader = request.body?.getReader()
  if (!reader) return new Response(null, { status: 400 })
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > 8_192) {
      await reader.cancel()
      return new Response(null, { status: 413 })
    }
    chunks.push(value)
  }
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const report = payload?.['csp-report']
    if (!report || typeof report !== 'object') return new Response(null, { status: 400 })
    const directive = String(report['effective-directive'] || '').split(' ')[0]
    console.warn('CSP report-only violation', {
      route: metricPath(report['document-uri']),
      directive: DIRECTIVES.has(directive) ? directive : 'other',
      source: sourceCategory(report['blocked-uri']),
    })
    return new Response(null, { status: 204 })
  } catch {
    return new Response(null, { status: 400 })
  }
}
