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
    return NextResponse.json(await readCampusContext(), { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر تحديث خدمات المقر. يمكنك متابعة الجولة والمحاولة مجددًا.' }, { status: 503, headers })
  }
}
