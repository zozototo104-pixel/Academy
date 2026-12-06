import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { readLearningAcademicMonitor } from '@/lib/learning-academic-monitor-read'
import { readLatestLearningMonitorSnapshot } from '@/lib/learning-monitor-report-scan'

export const dynamic='force-dynamic'
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return NextResponse.json({error:'غير مصرح'},{status:403})
    const programId=req.nextUrl.searchParams.get('programId')?.trim()
    if(!programId||programId.length>100)return NextResponse.json({error:'معرف البرنامج مطلوب'},{status:400})
    const report=await db.$transaction(async tx=>{
      const live=await readLearningAcademicMonitor(tx, programId, {
        supervisorId: actor.role==='SUPERVISOR' ? actor.id : undefined,
      })
      if(!live)return null
      const snapshot=live.planStatus==='APPROVED' ? await readLatestLearningMonitorSnapshot(tx,programId,live.revision) : null
      return {...live,snapshot}
    },{isolationLevel:'RepeatableRead'})
    if(!report)return NextResponse.json({error:'الخطة غير موجودة'},{status:404})
    return NextResponse.json(report,{headers:{'Cache-Control':'private, no-store'}})
  }catch(e){
    if(e instanceof Error&&e.message==='UNAUTHORIZED')return NextResponse.json({error:'غير مصرح'},{status:401})
    console.error('learning academic monitor',e)
    return NextResponse.json({error:'تعذر تحميل الرقابة الأكاديمية'},{status:500})
  }
}
