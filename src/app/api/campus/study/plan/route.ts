import { NextRequest, NextResponse } from 'next/server'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { readCampusStudyPlanResult } from '@/lib/campus-study-plan'
import { parseOptionalProgramScope } from '@/lib/program-scope'

const headers = { 'Cache-Control':'private, no-store', Vary:'Cookie, Authorization' }
export async function GET(request:NextRequest) {
  const limited = await campusRateLimitResponse(request,'context',headers)
  if (limited) return limited
  const scope=parseOptionalProgramScope(request.nextUrl.searchParams)
  if (scope.kind!=='program') return NextResponse.json({error:'حدّد برنامج الدراسة.'},{status:400,headers})
  const id=scope.programId
  try {
    const result = await readCampusStudyPlanResult(id)
    if(result.status==='denied')return NextResponse.json({error:'خطة الدراسة غير متاحة من صلاحية حسابك الحالية.',outcome:'denied'},{status:403,headers})
    if(result.status==='empty')return NextResponse.json({error:'لا تظهر خطة دراسة نشطة متاحة لهذا التسجيل حاليًا.',outcome:'empty'},{status:404,headers})
    if(result.status!=='ok')return NextResponse.json({error:'تعذّر تحديث خطة المذاكرة. حاول مرة أخرى.',outcome:'unavailable'},{status:503,headers})
    return NextResponse.json(result.plan,{headers})
  } catch {
    return NextResponse.json({error:'تعذّر تحديث خطة المذاكرة. حاول مرة أخرى.',outcome:'unavailable'},{status:503,headers})
  }
}
