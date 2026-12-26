import { NextRequest, NextResponse } from 'next/server'
import { readCampusContext } from '@/lib/campus-context'

import { campusRateLimitResponse } from '@/lib/campus-rate-limit'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

// No user, program or cohort identifier is accepted from the browser.
export async function GET(request: NextRequest) {
  const limited = await campusRateLimitResponse(request, 'context', headers)
  if (limited) return limited
  try {
    // Bind even A → B → A reads to the session used by the context query.
    const resultHeaders = new Headers(headers)
    const context = await readCampusContext(undefined, false, false, "", false, undefined, undefined, undefined,
      (id, role) => resultHeaders.set("X-Campus-Viewer", JSON.stringify([id, role])))
    return NextResponse.json(context, { headers: resultHeaders })
  } catch {
    return NextResponse.json({ error: 'تعذّر تحديث خدمات المقر. يمكنك متابعة الجولة والمحاولة مجددًا.' }, { status: 503, headers })
  }
}
