import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { directorReminderQaIdentity, runDirectorReminderQa } from '@/lib/campus-director-reminder-qa'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

export async function POST(request: NextRequest) {
  const env = process.env
  if (!directorReminderQaIdentity(env)) return NextResponse.json({ ok: false }, { status: 404, headers })
  const secret = env.CRON_SECRET
  const provided = Buffer.from(request.headers.get('authorization') ?? '')
  const expected = secret ? Buffer.from('Bearer ' + secret) : null
  if (!expected || provided.length !== expected.length || !timingSafeEqual(provided, expected))
    return NextResponse.json({ ok: false }, { status: 401, headers })

  try {
    const result = await db.$transaction(
      tx => runDirectorReminderQa(tx, env),
      { isolationLevel: 'Serializable', timeout: 15_000 },
    )
    if (!result) return NextResponse.json({ ok: false }, { status: 503, headers })
    return NextResponse.json({ ok: true, ...result }, { headers })
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers })
  }
}
