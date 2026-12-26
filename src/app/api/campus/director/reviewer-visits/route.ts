import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {campusRateLimitResponse} from '@/lib/campus-rate-limit'
import {directorRecommendationConfig} from '@/lib/campus-director-recommendations'
import {readDirectorReviewerVisits} from '@/lib/campus-director-reviewer-visits'

export const dynamic='force-dynamic'
const headers={'Cache-Control':'private, no-store',Vary:'Cookie, Authorization'}
const send=(body:unknown,status=200)=>NextResponse.json(body,{headers,status})

export async function GET(request:NextRequest){
  const config=directorRecommendationConfig(process.env)
  if(!config)return send({code:'DIRECTOR_DISABLED'},404)
  try{
    const actor=await getCurrentUser()
    if(!actor)return send({code:'SIGN_IN_REQUIRED'},401)
    if(actor.role!=='ADMIN'||actor.status!=='ACTIVE'||actor.id!==config.author)return send({code:'DIRECTOR_SCOPE_UNAVAILABLE'},403)
    const limited=await campusRateLimitResponse(request,'office',headers,'director-author-visits:'+actor.id)
    if(limited)return limited
    return send({visits:await readDirectorReviewerVisits(actor.id,new Date())})
  }catch{return send({code:'DIRECTOR_CHECK_UNAVAILABLE'},503)}
}
