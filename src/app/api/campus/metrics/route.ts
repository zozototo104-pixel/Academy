import { NextRequest, NextResponse } from 'next/server'
import { directory } from '@/components/campus/campus-data'
import { accessUser } from '@/lib/campus-access'
import { month } from '@/lib/campus-hub'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { diagnosticEvents, readReplyDiagnostics, campusMetricEvents, readCampusMetricRows } from '@/lib/campus-metrics-view'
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
    const offices = directory.map(({ id, role })=>({ id,label:role }))
    const detailed = new URL(request.url).searchParams.get('diagnostics') === '1'
    // Count the month's persisted handoffs, never client-side clicks. A
    // merged request has one row, including after repeated submissions.
    const ids = offices.map(office=>office.id)
    const events = detailed ? [...campusMetricEvents,...diagnosticEvents] : [...campusMetricEvents]
    const keys = offices.flatMap(({ id })=>events.map(event=>'CAMPUS_TOTAL_'+period+'_'+id+'_'+event))
    const rows = await db.setting.findMany({ where:{ key:{ in:keys } }, select:{ key:true,value:true } })
    const snapshot = readCampusMetricRows(period,offices,rows)
    if (!detailed) return NextResponse.json(snapshot,{headers})
    const start = new Date(period+'-01T00:00:00.000Z')
    const end = new Date(start)
    end.setUTCMonth(end.getUTCMonth()+1)
    const tickets = await db.humanHandoffRequest.groupBy({
      by:['sourceRef','status'],
      where:{source:'CAMPUS',sourceRef:{in:ids},createdAt:{gte:start,lt:end}},
      _count:{_all:true},
    }).catch(()=>null)
    return NextResponse.json({...snapshot,
      tickets:tickets && ids.map(id=>{
        const officeTickets = tickets.filter(row=>row.sourceRef===id)
        return {id,created:officeTickets.reduce((sum,row)=>sum+row._count._all,0),
          closed:officeTickets.find(row=>row.status==='CLOSED')?._count._all ?? 0}
      }),
      diagnostics:readReplyDiagnostics(period,ids,rows),
    },{headers})
  } catch {
    return NextResponse.json({ error:'تعذّر قراءة قياسات المقر.' },{ status:503,headers })
  }
}
