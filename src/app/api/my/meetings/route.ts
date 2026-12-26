import { NextResponse } from 'next/server'
import { accountMeetings } from '@/lib/account-meetings'
import { requireUser } from '@/lib/auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// اجتماعاتي: الاجتماعات التي استلمتُ دعواتها بهذا الحساب. الدخول من
// هنا بالحساب (صفحة claimed) — لا حاجة لحفظ الرمز الخام بعد الاستلام.
export async function GET() {
  const headers={'Cache-Control':'private, no-store'}
  const user=await requireUser().catch(()=>null)
  if(!user)return NextResponse.json({error:'سجّل الدخول أولًا'},{status:401,headers})
  const stale=()=>NextResponse.json({error:'تغيّرت دعوة الاجتماع أو موعده؛ أعد المحاولة',code:'MEETING_SCOPE_CHANGED'},{status:503,headers})
  try {
    const now=new Date()
    const meetings=await accountMeetings(user.id,now)
    const fresh=await accountMeetings(user.id,now)
    const current=await requireUser().catch(()=>null)
    if(!current||current.id!==user.id||current.role!==user.role||JSON.stringify(meetings)!==JSON.stringify(fresh))return stale()
    return NextResponse.json({ok:true,meetings},{headers})
  } catch {
    return stale()
  }
}
