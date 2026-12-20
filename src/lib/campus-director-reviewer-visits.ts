import {directorBrief} from './campus-director-brief'
import {db} from './db'
import {canFileDirectorRecommendation,directorRecommendationFollowupMs} from './campus-director-recommendations'

export async function readDirectorReviewerVisits(authorId:string,now:Date) {
  const cutoff=new Date(now.getTime()-directorRecommendationFollowupMs)
  const visits=await db.campusDirectorBooking.findMany({
    where:{enteredAt:{not:null},startsAt:{lte:now},endsAt:{gt:cutoff},OR:[
      {state:'IN_SESSION',closedAt:null},{state:'ENDED',closedAt:{gt:cutoff}},
    ]},
    select:{id:true,caseId:true,caseType:true,ownerId:true,caseDecidedAt:true,summary:true,startsAt:true,endsAt:true,enteredAt:true,closedAt:true,state:true},
    orderBy:[{startsAt:'desc'},{id:'desc'}],take:50,
  })
  const eligible=visits.filter(visit=>canFileDirectorRecommendation(visit,now))
  const filed=eligible.length?await db.campusDirectorRecommendation.findMany({
    where:{authorId,bookingId:{in:eligible.map(visit=>visit.id)}},select:{bookingId:true},
  }):[]
  const seen=new Set(filed.map(item=>item.bookingId))
  return Promise.all(eligible.flatMap(visit=>{
    const live=visit.state==='IN_SESSION'&&visit.endsAt>now
    const canRecommend=!seen.has(visit.id)
    return live||canRecommend?[directorBrief(visit).then(brief=>({brief,id:visit.id,summary:visit.summary,startsAt:visit.startsAt.toISOString(),
      endsAt:visit.endsAt.toISOString(),live,canRecommend}))]:[]
  }))
}
