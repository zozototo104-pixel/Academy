import { NextRequest, NextResponse } from 'next/server'
import { directory } from '@/components/campus/campus-data'
import { accessUser } from '@/lib/campus-access'
import { month } from '@/lib/campus-hub'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { campusMetricEvents, readCampusMetricRows } from '@/lib/campus-metrics-view'
import { db } from '@/lib/db'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' }
export async function GET(request: NextRequest) {
  try {
    const limited = await campusRateLimitResponse(request, 'hub', headers)
    if (limited) return limited
    const user = await accessUser()
    if (user?.role !== 'ADMIN') return NextResponse.json({ error: 'هذا العرض متاح للإدارة فقط.' }, { status:403,headers })
    const period = month()
    const offices = [...directory.map(({ id, role })=>({ id,label:role })),{ id:'faculty-exams',label:'مكتب الامتحانات في الطابق الأكاديمي' }]
    const keys = offices.flatMap(({ id })=>campusMetricEvents.map(event=>'CAMPUS_TOTAL_'+period+'_'+id+'_'+event))
    const rows = await db.setting.findMany({ where:{ key:{ in:keys } }, select:{ key:true,value:true } })
    return NextResponse.json(readCampusMetricRows(period,offices,rows),{ headers })
  } catch {
    return NextResponse.json({ error:'تعذّر قراءة قياسات المقر.' },{ status:503,headers })
  }
}
