import { NextRequest, NextResponse } from 'next/server'
import { campusRateLimitResponse } from '@/lib/campus-rate-limit'
import { readCampusStudyPlan } from '@/lib/campus-study-plan'

const headers = { 'Cache-Control':'private, no-store', Vary:'Cookie, Authorization' }
export async function GET(request:NextRequest) {
  const limited = await campusRateLimitResponse(request,'context',headers)
  if (limited) return limited
  const id = request.nextUrl.searchParams.get('programId')
  if (!id || id.length>128) return NextResponse.json({error:'حدّد برنامج الدراسة.'},{status:400,headers})
  try {
    const plan = await readCampusStudyPlan(id)
    if (!plan) return NextResponse.json({error:'لا يوجد تسجيل نشط متاح للمذاكرة لهذا البرنامج. حدّث المقر لمراجعة حالة الحساب.'},{status:403,headers})
    return NextResponse.json(plan,{headers})
  } catch {
    return NextResponse.json({error:'تعذّر تحديث خطة المذاكرة. حاول مرة أخرى.'},{status:503,headers})
  }
}
