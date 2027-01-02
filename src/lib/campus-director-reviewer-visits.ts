import {directorBrief} from './campus-director-brief'
import {db} from './db'
import {canFileDirectorRecommendation,directorRecommendationFollowupMs} from './campus-director-recommendations'

export async function readDirectorReviewerVisits(authorId:string,now:Date) {
  const cutoff=new Date(now.getTime()-directorRecommendationFollowupMs)
  const visits=await db.campusDirectorBooking.findMany({
    where:{OR:[
      {state:'IN_SESSION',closedAt:null,enteredAt:{not:null},startsAt:{lte:now},endsAt:{gt:cutoff}},
      {state:'ENDED',closedAt:{gt:cutoff},enteredAt:{not:null},startsAt:{lte:now},endsAt:{gt:cutoff}},
      {state:'BOOKED',closedAt:null,enteredAt:null,startsAt:{lte:new Date(+now+30*60_000)},endsAt:{gt:now}},
    ]},
    select:{id:true,caseId:true,caseType:true,ownerId:true,caseDecidedAt:true,summary:true,startsAt:true,endsAt:true,enteredAt:true,closedAt:true,state:true},
    orderBy:[{startsAt:'desc'},{id:'desc'}],take:50,
  })
  const eligible=visits.filter(visit=>canFileDirectorRecommendation(visit,now))
  const filed=eligible.length?await db.campusDirectorRecommendation.findMany({
    where:{authorId,bookingId:{in:eligible.map(visit=>visit.id)}},select:{bookingId:true},
  }):[]
  const seen=new Set(filed.map(item=>item.bookingId))
  const allowed=new Set(eligible.map(visit=>visit.id))
  const result=await Promise.all(visits.map(async visit=>{
    const preparing=visit.state==='BOOKED'&&!visit.enteredAt&&!visit.closedAt&&visit.endsAt>now&&+visit.startsAt<=+now+30*60_000
    const live=allowed.has(visit.id)&&visit.state==='IN_SESSION'&&visit.endsAt>now
    const canRecommend=allowed.has(visit.id)&&!seen.has(visit.id)
    if(!preparing&&!live&&!canRecommend)return null
    const brief=await directorBrief(visit)
    // A booked slot does not entitle a reviewer to a stale or unmatched case.
    if(preparing&&!brief)return null
    return {brief,id:visit.id,summary:visit.summary,startsAt:visit.startsAt.toISOString(),
      endsAt:visit.endsAt.toISOString(),live,canRecommend,...(preparing?{preparing:true as const}:{})}
  }))
  return result.flatMap(visit=>visit?[visit]:[])
}
