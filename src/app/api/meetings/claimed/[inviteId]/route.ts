import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { getCurrentUser } from '@/lib/auth'
import { meetingAction, meetingState } from '@/lib/meeting-entry'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
const unavailable = () => NextResponse.json({ error: 'تعذّر التحقق من الدعوة مؤقتًا', code: 'MEETING_VERIFY_UNAVAILABLE' }, { status: 503, headers })

// دخول بالحساب بعد استلام الدعوة: الحق مشتق من صف الدعوة المستلَمة
// (claimedByUserId = المستخدم الحالي) لا من الرمز ولا من الدور.
async function resolve(req: NextRequest, inviteId: string) {
  const user = await getCurrentUser({ propagateLookupFailure: true })
  if (!user) return { user: null, invite: null }
  const invite = await (db as any).adminMeetingInvite.findUnique({
    where: { id: inviteId },
    include: { meeting: true },
  })
  if (!invite || (invite.claimedByUserId !== user.id && user.role !== 'ADMIN')) return { user, invite: null }
  return { user, invite }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ inviteId: string }> }) {
  try {
    const { inviteId } = await params
    const { user, invite } = await resolve(req, inviteId)
    if (!invite) return NextResponse.json({ ok: true, level: 'NONE', problem: 'NOT_FOUND' }, { headers })
    const res = await meetingState(db as any, invite, user as any)
    return NextResponse.json(res.body, { status: res.status, headers })
  } catch { return unavailable() }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ inviteId: string }> }) {
  try {
    const { inviteId } = await params
    const { user, invite } = await resolve(req, inviteId)
    if (!invite || !user) return NextResponse.json({ error: 'الدعوة غير موجودة لهذا الحساب', code: 'NOT_FOUND' }, { status: 404, headers })
    const body = await req.json().catch(() => null)
    const action = String(body?.action || '')
    const res = await meetingAction(db as any, invite, user, action, body || {})
    // Bind the actual issuance response, not a later GET which could belong
    // to a restored account after an A → B → A session switch.
    const bound = action === 'join' && res.status === 200
      ? { ...res.body, viewerUserId: user.id }
      : res.body
    return NextResponse.json(bound, { status: res.status, headers })
  } catch { return unavailable() }
}
