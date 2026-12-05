import { NextRequest,NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { requireUser } from '@/lib/auth'
import { overviewQuery } from '@/lib/learning-overview-policy'
import { readSharedOverview } from '@/lib/learning-shared-overview'

export const dynamic='force-dynamic'
const reply=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'private, no-store'}})
export async function GET(req:NextRequest){
  try{
    const actor=await requireUser()
    if(actor.role!=='ADMIN'&&actor.role!=='SUPERVISOR')return reply({error:'غير مصرح'},403)
    const q=overviewQuery(req.nextUrl.searchParams)
    const view=await db.$transaction(tx=>readSharedOverview(tx,actor,q),{isolationLevel:'RepeatableRead',timeout:30000})
    return view?reply(view):reply({error:'ملف المتابعة غير موجود'},404)
  }catch(e){
    if(e instanceof Error&&e.message==='UNAUTHORIZED')return reply({error:'غير مصرح'},401)
    if(e instanceof Error&&e.message==='FILTER')return reply({error:'معايير التصفية غير صالحة'},400)
    return reply({error:'تعذر تحميل ملف المتابعة'},500)
  }
}
