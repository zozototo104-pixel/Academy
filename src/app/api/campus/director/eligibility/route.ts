import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { directorPreviewEnabled } from '@/lib/campus-director-eligibility'
import { readDirectorCases } from '@/lib/campus-director-read'
import { isVerifiedStudent } from '@/lib/student-record-ownership'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const result = (body: unknown, status = 200) => NextResponse.json(body, { status, headers })

export async function GET(request: NextRequest) {
  if (!directorPreviewEnabled({ VERCEL_ENV: process.env.VERCEL_ENV, AACT_CAMPUS_DIRECTOR_QA: process.env.AACT_CAMPUS_DIRECTOR_QA })) {
    return result({ code: 'DIRECTOR_DISABLED' }, 404)
  }

  try {
    const actor = await getCurrentUser()
    if (!actor) return result({ code: 'SIGN_IN_REQUIRED' }, 401)
    // Applicants with a verified account use the STUDENT role even before enrollment.
    // Do not treat a supervised student's case as a case authored by the supervisor.
    if (actor.status !== 'ACTIVE' || !isVerifiedStudent(actor)) return result({ code: 'DIRECTOR_SCOPE_UNAVAILABLE' }, 403)
    const limited = await campusRateLimitResponse(request, 'office', headers, 'director:' + actor.id)
    if (limited) return limited

    const cases = await readDirectorCases(actor)
    // A case being selectable is not a booking, an approval, or a video token.
    return result({ code: cases.length ? 'DOCUMENTED_CASE_FOUND' : 'NO_DOCUMENTED_CASE', cases })
  } catch {
    return result({ code: 'DIRECTOR_CHECK_UNAVAILABLE' }, 503)
  }
}
