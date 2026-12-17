import { NextResponse } from 'next/server'
import { readCampusContext } from '@/lib/campus-context'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }

// No user, program or cohort identifier is accepted from the browser.
export async function GET() {
  try {
    return NextResponse.json(await readCampusContext(), { headers })
  } catch {
    return NextResponse.json({ error: 'تعذّر تحديث خدمات المقر. يمكنك متابعة الجولة والمحاولة مجددًا.' }, { status: 503, headers })
  }
}
