import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { clientIpFromHeaders } from '@/lib/rate-limit'

const WINDOW_MS = 60_000
const LIMITS = { office: 60, context: 60, talk: 60, library: 60, access: 60, hub: 30, presence: 40, board: 45, study: 40 } as const

// The existing KeyRateWindow compound key is shared by all replicas. Campus
// never falls back to an in-memory allowance if its rate store is unreachable.
export async function campusRateLimitResponse(
  request: Request,
  scope: keyof typeof LIMITS,
  headers: Record<string, string>,
  actor?:string,
) {
  const now = Date.now()
  const start = Math.floor(now / WINDOW_MS) * WINDOW_MS
  const windowStart = new Date(start)
  const window = String(WINDOW_MS)
  const keyHash = createHash('sha256')
    .update('academy-campus:' + scope + ':' + (actor || clientIpFromHeaders(request.headers)))
    .digest('hex')
  try {
    // Align retention with the academy's existing rate-window cleanup.
    if (Math.random() < 0.05) {
      await db.keyRateWindow.deleteMany({
        where: { window, windowStart: { lt: new Date(now - WINDOW_MS * 4) } },
      }).catch(() => null)
    }
    const { count } = await db.keyRateWindow.upsert({
      where: { keyHash_window_windowStart: { keyHash, window, windowStart } },
      create: { keyHash, window, windowStart, count: 1 },
      update: { count: { increment: 1 } },
      select: { count: true },
    })
    if (count <= LIMITS[scope]) return null
    return NextResponse.json({ error: 'طلبات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.' }, {
      status: 429,
      headers: { ...headers, 'Retry-After': String(Math.max(1, Math.ceil((start + WINDOW_MS - now) / 1000))) },
    })
  } catch {
    return NextResponse.json({ error: 'خدمات المقر غير متاحة مؤقتًا. يمكنك متابعة الجولة أو فتح الخدمة مباشرة.' }, {
      status: 503, headers: { ...headers, 'Retry-After': '15' },
    })
  }
}
