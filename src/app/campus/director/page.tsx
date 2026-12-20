import {notFound} from 'next/navigation'
import {getCurrentUser} from '@/lib/auth'
import {isVerifiedStudent} from '@/lib/student-record-ownership'
import {directorPreviewEnabled} from '@/lib/campus-director-eligibility'
import {directorRecommendationConfig} from '@/lib/campus-director-recommendations'
import {DirectorBookingRoom} from '@/components/campus/DirectorBookingRoom'

export const dynamic='force-dynamic'

export default async function DirectorBookingPage(){
  if(!directorPreviewEnabled({VERCEL_ENV:process.env.VERCEL_ENV,AACT_CAMPUS_DIRECTOR_QA:process.env.AACT_CAMPUS_DIRECTOR_QA}))notFound()
  const actor=await getCurrentUser()
  if(!actor||actor.status!=='ACTIVE'||!isVerifiedStudent(actor))notFound()
  return <DirectorBookingRoom viewerId={actor.id} recommendationsEnabled={Boolean(directorRecommendationConfig(process.env))}/>
}
