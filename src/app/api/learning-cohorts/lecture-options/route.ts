import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { activatedCohortWhere, prelaunchCohortWhere } from '@/lib/lectures/cohort-audience'
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(!['ADMIN','SUPERVISOR'].includes(actor.role))return NextResponse.json({error:'غير مصرح'},{status:403})
    const programId=req.nextUrl.searchParams.get('programId')
    if(!programId||programId.length>100)return NextResponse.json({error:'معرف البرنامج مطلوب'},{status:400})
    const assigned=actor.role==='ADMIN'?{}:{supervisorId:actor.id}
    const plan=req.nextUrl.searchParams.get('kind')==='series'?await db.programLearningPlan.findFirst({where:{programId,...assigned},select:{revision:true}}):null
    const cohorts=await db.learningCohort.findMany({where:{OR:[activatedCohortWhere(programId),...(plan?[prelaunchCohortWhere(programId,plan.revision)]:[])],plan:assigned},select:{id:true,programId:true,title:true,activatedAt:true},orderBy:{title:'asc'}})
    return NextResponse.json({cohorts},{headers:{'Cache-Control':'private, no-store'}})
  }catch(e){
    return NextResponse.json({error:e instanceof Error&&e.message==='UNAUTHORIZED'?'غير مصرح':'تعذر تحميل الدفعات'},{status:e instanceof Error&&e.message==='UNAUTHORIZED'?401:500})
  }
}
