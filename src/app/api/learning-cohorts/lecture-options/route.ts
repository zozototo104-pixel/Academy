import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { activatedCohortWhere } from '@/lib/lectures/cohort-audience'
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return NextResponse.json({error:'غير مصرح'},{status:403})
    const programId=req.nextUrl.searchParams.get('programId')
    if(!programId||programId.length>100)return NextResponse.json({error:'معرف البرنامج مطلوب'},{status:400})
    const cohorts=await db.learningCohort.findMany({where:{...activatedCohortWhere(programId),...(actor.role==='ADMIN'?{}:{plan:{supervisorId:actor.id}})},select:{id:true,programId:true,title:true},orderBy:{title:'asc'}})
    return NextResponse.json({cohorts},{headers:{'Cache-Control':'private, no-store'}})
  }catch(e){
    return NextResponse.json({error:e instanceof Error&&e.message==='UNAUTHORIZED'?'غير مصرح':'تعذر تحميل الدفعات'},{status:e instanceof Error&&e.message==='UNAUTHORIZED'?401:500})
  }
}
