import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { hashPassword } from '@/lib/password'
import {
  QaCampusResetError,
  getQaCampusResetStatus,
  resetQaCampusPasswords,
} from '@/lib/qa-campus-reset'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const noStore = { 'Cache-Control': 'no-store' }

function failure(error: unknown) {
  if (error instanceof QaCampusResetError) {
    return NextResponse.json({ ok: false, error: error.message, code: error.code }, { status: error.status, headers: noStore })
  }
  console.error('qa campus reset failed')
  return NextResponse.json({ ok: false, error: 'تعذر تنفيذ مسار QA المؤقت' }, { status: 500, headers: noStore })
}

export async function GET() {
  try {
    const status = await getQaCampusResetStatus({ db, env: process.env })
    return NextResponse.json({ ok: true, ...status }, { headers: noStore })
  } catch (error) {
    return failure(error)
  }
}

export async function POST(req: NextRequest) {
  try {
    const origin = req.headers.get('origin')
    if (origin && new URL(origin).host !== req.nextUrl.host) {
      return NextResponse.json({ ok: false, error: 'طلب غير صالح' }, { status: 403, headers: noStore })
    }
    const body = await req.json().catch(() => ({}))
    const password = typeof body?.password === 'string' ? body.password : ''
    const authorizationCode = typeof body?.authorizationCode === 'string' ? body.authorizationCode : ''
    const result = await resetQaCampusPasswords({ db, env: process.env, password, authorizationCode, hashPassword })
    return NextResponse.json(result, { headers: noStore })
  } catch (error) {
    return failure(error)
  }
}
