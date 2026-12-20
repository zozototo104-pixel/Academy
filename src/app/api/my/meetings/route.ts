import { NextResponse } from 'next/server'
import { accountMeetings } from '@/lib/account-meetings'
import { requireUser } from '@/lib/auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// اجتماعاتي: الاجتماعات التي استلمتُ دعواتها بهذا الحساب. الدخول من
// هنا بالحساب (صفحة claimed) — لا حاجة لحفظ الرمز الخام بعد الاستلام.
export async function GET() {
  try {
    const user = await requireUser()
    const meetings = await accountMeetings(user.id)
    return NextResponse.json({ ok: true, meetings })
  } catch {
    return NextResponse.json({ error: 'سجّل الدخول أولًا' }, { status: 401 })
  }
}
